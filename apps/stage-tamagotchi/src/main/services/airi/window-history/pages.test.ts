import type { ElectronMainContextExtensions, ElectronMainEmitOptions } from '@moeru/eventa/adapters/electron/main'

import type { WindowRole } from '../../../../shared/window-history/recording'

import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { createContext, defineInvoke } from '@moeru/eventa'
import { capabilitiesForHost } from '@proj-airi/stage-shared/host-capabilities'
import { app, BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'

import { setupWindowHistory } from '.'
import { installPageReports } from '../../../../renderer/bridges/window-history'
import { windowHistoryMarkers, windowHistoryPageReport, windowHistorySetEnabled, windowReportPreview, windowReportSave } from '../../../../shared/eventa'
import { createWindowHistoryConfig } from '../../../configs/window-history'
import { runCommand, temporaryDirectory } from '../../../diagnostics/command.test-helper'
import { FakeBrowserWindow, messageFrom } from '../../../libs/electron/testing/electron-host'
import { registerWindowRole } from '../../../windows/shared/identity'

const showSaveDialog = vi.hoisted(() => vi.fn())
vi.mock('electron', async () => ({
  ...(await import('../../../libs/electron/testing/electron-host')).createElectronHost(),
  dialog: { showSaveDialog },
}))
vi.mock('../../electron/host-capabilities', () => ({
  getCurrentHostCapabilities: () => capabilitiesForHost('linux-x11'),
  onHostCapabilitiesChange: () => () => {},
}))
vi.mock('@ergosphere-it/electron/main', () => ({ activeBundle: { version: '2026.12.0', releaseId: 7 } }))

/** Stands for anything private that a page knows. It must reach neither the history nor the command. */
const CANARY = 'canary-7f3a'

let profile: string
let airi: ReturnType<typeof startApp>

function startApp() {
  const context = createContext<ElectronMainContextExtensions, ElectronMainEmitOptions>()
  const service = setupWindowHistory({ context, config: createWindowHistoryConfig(), stageMode: 'window', settingsShownIn: () => undefined, beforeErase: () => {} })
  service.restore()
  return { context, service, setEnabled: (enabled: boolean) => defineInvoke(context, windowHistorySetEnabled)({ enabled }) }
}

/** Hands a message of `window` to main. */
function sendFrom(window: FakeBrowserWindow, body: unknown, senderFrame?: unknown): void {
  // The channel carries whatever a page sends, so the test passes over the type of the contract.
  void airi.context.emit(windowHistoryPageReport, structuredClone(body) as never, messageFrom(window, senderFrame))
}

function openWindow(role?: Exclude<WindowRole, 'unknown'>): FakeBrowserWindow {
  const window = new FakeBrowserWindow()
  if (role)
    registerWindowRole(window, role)
  return window
}

/** Loads the app's page in `window`: the real router with the real reports, over the message channel. */
function loadPage(window: FakeBrowserWindow) {
  window.webContents.emit('did-navigate')
  const context = createContext()
  context.on(windowHistoryPageReport, event => sendFrom(window, event.body))
  const page = { template: '' }
  const router = createRouter({
    history: createMemoryHistory(),
    routes: ['/', '/stage', '/chat', '/chat-floating', '/workspace', '/settings', '/settings/airi-card/:cardId/edit', '/settings/system/developer', '/devtools/io-tracer', '/editor', '/onboarding', '/about']
      .map(path => ({ path, component: page })),
  })
  return { router, dialogs: installPageReports(context, router) }
}

/** Turns recording off, so that everything is on disk, and reads the history with the command. */
async function history(args: string[] = []) {
  await airi.setEnabled(false)
  const json = await runCommand(['history', '--profile', profile, '--json', ...args], { nowMs: Date.now() })
  const text = await runCommand(['history', '--profile', profile, ...args], { nowMs: Date.now() })
  expect(json.stdout + text.stdout).not.toContain(CANARY)
  const { entries }: { entries: { record: Record<string, unknown> }[] } = JSON.parse(json.stdout)
  return { records: entries.map(entry => entry.record), text: text.stdout }
}

/** The navigations of the history, in short. */
async function navigations() {
  return (await history()).records.filter(record => record.type === 'navigation').map(({ window, destination, outcome }) => ({ window, destination, outcome }))
}

async function baselineWindows() {
  const baseline = (await history()).records.findLast(record => record.type === 'baseline')!
  return (baseline.windows as { role: WindowRole, destination: string, dialogs: unknown }[]).map(({ role, destination, dialogs }) => ({ role, destination, dialogs }))
}

beforeEach(async () => {
  profile = await temporaryDirectory()
  vi.mocked(app.getPath).mockReturnValue(profile)
  airi = startApp()
})

afterEach(async () => {
  await airi.service.shutdown()
  for (const window of BrowserWindow.getAllWindows())
    window.close()
  await rm(profile, { recursive: true, force: true })
})

describe('navigation in window history', () => {
  // Catches a route that maps to the wrong place, and a parameter, a query or an unknown path that gets out.
  it('records the fixed destination of each matched route and nothing else of it', async () => {
    const settings = openWindow('settings')
    await airi.setEnabled(true)
    const { router } = loadPage(settings)
    for (const path of ['/', '/chat', '/chat-floating', '/workspace', '/settings', `/settings/airi-card/${CANARY}/edit?q=${CANARY}#${CANARY}`, '/settings/system/developer', '/devtools/io-tracer', '/editor', '/onboarding', '/about', `/${CANARY}`])
      await router.push(path)

    const recorded = await navigations()
    expect(recorded.map(({ destination }) => destination)).toEqual(['stage', 'chat', 'chat', 'workspace', 'settings', 'settings', 'developers', 'developers', 'editor', 'onboarding', 'other', 'other'])
    expect(recorded.every(({ window, outcome }) => (window as { role: string }).role === 'settings' && outcome === 'succeeded')).toBe(true)
    expect((await history()).text).toMatch(/settings.* navigation to developers succeeded/)
  })

  // Catches a guard, a newer navigation or an error that passes as a success, and a new parameter that counts as a place.
  it('tells how a navigation ended, and skips one that stays on the same page', async () => {
    const settings = openWindow('settings')
    await airi.setEnabled(true)
    const { router } = loadPage(settings)
    await router.push('/settings/airi-card/one/edit')
    await router.push('/settings/airi-card/two/edit')

    const allow = router.beforeEach(() => false)
    await router.push('/chat')
    allow()
    const slow = router.push('/editor')
    await router.push('/about')
    await slow
    const recover = router.beforeEach(() => {
      throw new Error(CANARY)
    })
    await router.push('/onboarding').catch(() => {})
    recover()

    expect((await navigations()).map(({ destination, outcome }) => [destination, outcome])).toEqual([
      ['settings', 'succeeded'],
      ['chat', 'cancelled'],
      ['editor', 'superseded'],
      ['other', 'succeeded'],
      ['onboarding', 'failed'],
    ])
  })

  // Catches records while history is off, and a baseline that does not know the page of a window that was open before.
  it('records nothing while history is off, and starts with the page that each window shows', async () => {
    const settings = openWindow('settings')
    openWindow('notice')
    const { router } = loadPage(settings)
    await router.push('/settings/system/developer')
    router.beforeEach(() => false)
    await router.push('/chat')
    await airi.setEnabled(true)
    await airi.setEnabled(false)
    router.push('/about')

    expect(await navigations()).toEqual([])
    expect(await baselineWindows()).toEqual([
      { role: 'settings', destination: 'developers', dialogs: [] },
      { role: 'notice', destination: 'unavailable', dialogs: 'unavailable' },
    ])
  })

  // Catches a page that is gone and still counts, and a new document whose first report counts as a replay.
  it.each([
    ['loads another document', (window: FakeBrowserWindow) => window.webContents.emit('did-navigate')],
    ['crashes', (window: FakeBrowserWindow) => window.webContents.emit('render-process-gone', {}, { reason: 'crashed' })],
    ['cannot load', (window: FakeBrowserWindow) => window.webContents.emit('did-fail-load', {}, -105, CANARY, CANARY, true)],
  ])('forgets the page when the window %s', async (_, end) => {
    const settings = openWindow('settings')
    await loadPage(settings).router.push('/settings')
    end(settings)
    await airi.setEnabled(true)
    await loadPage(settings).router.push('/chat')

    expect(await baselineWindows()).toEqual([{ role: 'settings', destination: 'unavailable', dialogs: 'unavailable' }])
    expect((await navigations()).map(({ destination }) => destination)).toEqual(['chat'])
  })
})

describe('dialogs in window history', () => {
  const dialogsOf = async () => (await history()).records.filter(record => record.type === 'dialog').map(({ dialog, change }) => `${dialog} ${change}`)

  // Catches a close that never comes, and a second dialog of a kind that ends the first one.
  it('records when a kind of dialog opens and closes, and keeps the open ones for the next baseline', async () => {
    const settings = openWindow('settings')
    await airi.setEnabled(true)
    const { router, dialogs } = loadPage(settings)
    await router.push('/settings')
    const closeDelete = dialogs.opened('delete-confirmation')
    const closeBug = dialogs.opened('bug-report')
    const closeOtherBug = dialogs.opened('bug-report')
    closeBug()
    closeBug()
    expect((await history()).text).toMatch(/settings.* dialog bug-report opened/)
    expect(await dialogsOf()).toEqual(['delete-confirmation opened', 'bug-report opened'])

    await airi.setEnabled(true)
    closeOtherBug()
    closeDelete()
    expect(await baselineWindows()).toEqual([{ role: 'settings', destination: 'settings', dialogs: ['delete-confirmation', 'bug-report'] }])
    expect((await dialogsOf()).slice(2)).toEqual(['bug-report closed', 'delete-confirmation closed'])
  })

  // Catches a page that is wrong about its own dialogs, and a dialog that outlives its document.
  it('refuses a dialog that is open already or not at all, and forgets the open ones with their page', async () => {
    const settings = openWindow('settings')
    await airi.setEnabled(true)
    const dialog = { type: 'dialog', dialog: 'unsaved-changes' }
    sendFrom(settings, { ...dialog, sequence: 1, change: 'closed' })
    sendFrom(settings, { ...dialog, sequence: 2, change: 'opened' })
    sendFrom(settings, { ...dialog, sequence: 3, change: 'opened' })
    settings.webContents.emit('did-navigate')
    sendFrom(settings, { ...dialog, sequence: 1, change: 'closed' })
    expect(await dialogsOf()).toEqual(['unsaved-changes opened'])

    await airi.setEnabled(true)
    expect(await baselineWindows()).toEqual([{ role: 'settings', destination: 'unavailable', dialogs: [] }])
  })
})

describe('page reports that main refuses', () => {
  // Catches a report that is taken at its word: another frame, a window that main did not open, a replay, or free text.
  it('takes only a new, exact report from the main frame of a window that it opened', async () => {
    const settings = openWindow('settings')
    const stranger = openWindow()
    const preview = openWindow('capture-preview')
    const closed = openWindow('about')
    closed.close()
    await airi.setEnabled(true)
    const report = { sequence: 5, type: 'navigation', destination: 'settings', outcome: 'succeeded' }

    sendFrom(settings, report, {})
    sendFrom(settings, report, null)
    for (const window of [stranger, preview, closed])
      sendFrom(window, report)
    void airi.context.emit(windowHistoryPageReport, report as never)
    for (const body of [
      undefined,
      CANARY,
      { ...report, note: CANARY },
      { ...report, destination: CANARY },
      { ...report, destination: 'unavailable' },
      { ...report, outcome: CANARY },
      // The format has these outcomes, but a page never ends a navigation with one.
      { ...report, destination: 'chat', outcome: 'timed-out' },
      { ...report, destination: 'chat', outcome: 'unverifiable' },
      { ...report, type: CANARY },
      { ...report, sequence: 0 },
      { ...report, sequence: 1.5 },
      { ...report, window: { id: 1, role: 'main' } },
      { sequence: 5, type: 'dialog', dialog: CANARY, change: 'opened' },
      { sequence: 5, type: 'dialog', dialog: 'bug-report', change: 'opened', text: CANARY },
    ])
      sendFrom(settings, body)

    sendFrom(settings, report)
    sendFrom(settings, report)
    sendFrom(settings, { ...report, sequence: 4, destination: 'chat' })
    expect((await navigations()).map(({ destination }) => destination)).toEqual(['settings'])
  })
})

describe('markers in window history', () => {
  // Catches a marker that lacks what the page reported while history was off, takes in what it reports after the press,
  // or cannot be read beside the records of the pages.
  it('hold the page and the open dialogs of the press, while history is off and on', async () => {
    const settings = openWindow('settings')
    const { router, dialogs } = loadPage(settings)
    await router.push(`/settings/airi-card/${CANARY}/edit?q=${CANARY}`)
    const closeUnsaved = dialogs.opened('unsaved-changes')
    sendFrom(settings, { sequence: 9, type: 'dialog', dialog: CANARY, change: 'opened' })
    const whileOff = airi.service.markers.mark('tray')
    closeUnsaved()
    await router.push('/settings/system/developer')
    expect(await whileOff).toBe(true)

    const closeBug = dialogs.opened('bug-report')
    await airi.setEnabled(true)
    const whileOn = airi.service.markers.mark('developers')
    closeBug()
    await router.push('/chat')
    expect(await whileOn).toBe(true)

    const { records, text } = await history()
    expect(records.map(({ type }) => type)).toEqual(['header', 'marker', 'header', 'baseline', 'marker', 'dialog', 'navigation', 'recording-stopped'])
    expect(records.filter(({ type }) => type === 'marker')).toMatchObject([
      { source: 'tray', windows: [{ role: 'settings', destination: 'settings', dialogs: ['unsaved-changes'] }] },
      { source: 'developers', windows: [{ role: 'settings', destination: 'developers', dialogs: ['bug-report'] }] },
    ])
    expect(text).toMatch(/marked problem from tray\n.* showing settings, dialog unsaved-changes\n/)

    const { code, stdout } = await runCommand(['markers', '--profile', profile, '--json'], { nowMs: Date.now() })
    expect(code).toBe(0)
    const listed = await defineInvoke(airi.context, windowHistoryMarkers)()
    expect(listed).toMatchObject({ total: 2, incomplete: false })
    expect(JSON.parse(stdout).markers.map(({ id }: { id: string }) => id)).toEqual(listed!.markers.map(({ id }) => id).toReversed())
  })

  // Catches a report that lacks what the pages said, takes in what they say after the preview, or lets anything else of them out.
  it('lead a report with the page and the dialogs until the preview, and to the file that the user saves', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-20T10:00:00.000Z') })
    onTestFinished(() => void vi.useRealTimers())
    const at = (time: string) => vi.setSystemTime(`2026-12-20T10:${time}.000Z`)
    const settings = openWindow('settings')
    const { router, dialogs } = loadPage(settings)
    await airi.setEnabled(true)
    at('00:01')
    await router.push(`/settings/airi-card/${CANARY}/edit?q=${CANARY}#${CANARY}`)
    at('00:02')
    const closeUnsaved = dialogs.opened('unsaved-changes')
    at('00:03')
    await airi.service.markers.mark('tray')
    at('00:04')
    closeUnsaved()
    sendFrom(settings, { sequence: 9, type: 'dialog', dialog: CANARY, change: 'opened' })

    at('00:05')
    const { markers } = (await defineInvoke(airi.context, windowHistoryMarkers)())!
    const asked = defineInvoke(airi.context, windowReportPreview)({ marker: markers[0]!.id, minutes: 5, utc: false }, messageFrom(settings))
    at('00:06')
    dialogs.opened('bug-report')
    await router.push('/chat')
    const preview = await asked
    if (preview.status !== 'ready')
      throw new Error(`The preview is ${preview.status}.`)

    const file = join(profile, 'report.json')
    showSaveDialog.mockResolvedValue({ canceled: false, filePath: file })
    expect(await defineInvoke(airi.context, windowReportSave)({ id: preview.id, files: [] }, messageFrom(settings))).toEqual({ status: 'saved', files: [] })
    const saved = await readFile(file, 'utf8')
    expect(saved).toBe(preview.json)
    expect(saved).not.toContain(CANARY)

    const report = JSON.parse(saved)
    expect(report.snapshot).toMatchObject({ taken: 'at-marker', windows: [{ role: 'settings', destination: 'settings', dialogs: ['unsaved-changes'] }] })
    expect(report.sessions).toHaveLength(1)
    const window = { id: expect.any(Number), role: 'settings' }
    expect(report.sessions[0].events.slice(2)).toEqual([
      { type: 'navigation', offsetMs: -2000, elapsedMs: expect.any(Number), window, destination: 'settings', outcome: 'succeeded' },
      { type: 'dialog', offsetMs: -1000, elapsedMs: expect.any(Number), window, dialog: 'unsaved-changes', change: 'opened' },
      { type: 'dialog', offsetMs: 1000, elapsedMs: expect.any(Number), window, dialog: 'unsaved-changes', change: 'closed' },
    ])
    expect(report).toMatchObject({ unrecorded: [], problems: [] })
  })
})
