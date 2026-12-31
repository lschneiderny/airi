import type { InspectedSurface, PageLayout } from '../../../../shared/window-inspection/page-layout'
import type { createWindowHistoryConfig } from '../../../configs/window-history'
import type { FakeBrowserWindow } from '../../../libs/electron/testing/electron-host'
import type { ScreenLock } from '../../electron/screen-lock'

import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import { defineInvokeHandler } from '@moeru/eventa'
import { capabilitiesForHost } from '@proj-airi/stage-shared/host-capabilities'
import { app, BrowserWindow, ipcMain } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { windowHistoryPageReport } from '../../../../shared/eventa'
import { windowLayoutPull } from '../../../../shared/eventa/window-layout'
import { connectInspection } from '../../../diagnostics/inspection/client'
import { createPageIpc } from '../../../libs/electron/testing/window-ipc'
import { createAppContext } from '../../../libs/electron/window-context'
import { registerWindowRole, windowIdentityOf } from '../../../windows/shared/identity'
import { setupWindowHistory } from '../window-history'
import { WindowLayouts } from './layout'
import { InspectionSession } from './session'
import { makeSocketTestRoot } from './socket-root.test-helper'

vi.mock('electron', async () => (await import('../../../libs/electron/testing/electron-host')).createElectronHost())
vi.mock('@ergosphere-it/electron/main', () => ({ activeBundle: { version: '2026.12.0', releaseId: 7 } }))
vi.mock('../../electron/host-capabilities', () => ({
  getCurrentHostCapabilities: () => capabilitiesForHost('linux-wayland'),
  onHostCapabilitiesChange: () => () => {},
}))

type Role = Parameters<typeof registerWindowRole>[1]
type Destination = Extract<Parameters<typeof reportDestination>[1], string>

let root: string
let profileDir: string
let session: InspectionSession
let settingsShownIn: BrowserWindow | undefined
let disposeContext: () => void

const unlocked: ScreenLock = { locked: () => false, onChange: () => () => {} }

const layout: PageLayout = {
  viewport: { width: 800, height: 600 },
  regions: [
    { region: 'panel', state: 'measured', bounds: { x: 0, y: 0, width: 800, height: 600 }, visibility: 'visible', overflow: { x: false, y: true }, scrollable: { x: false, y: true }, stacking: 'on-top', interaction: 'not-interactive' },
    { region: 'toolbar', state: 'unmeasured' },
    { region: 'composer', state: 'absent' },
    { region: 'send', state: 'absent' },
    { region: 'recording', state: 'absent' },
  ],
}

function reportDestination(context: ReturnType<typeof createPageIpc>['context'], destination: 'stage' | 'chat' | 'developers' | 'settings' | 'other', sequence = 1): void {
  void context.emit(windowHistoryPageReport, { type: 'navigation', sequence, destination, outcome: 'succeeded' })
}

/** A window of AIRI whose page answers a pull with `answer`. The IPC between both is the one of the app. */
function openWindow(role: Role, destination: Destination | null, answer: (surface: InspectedSurface) => unknown = () => layout) {
  const window = new BrowserWindow() as unknown as FakeBrowserWindow
  const incoming = new EventEmitter()
  window.webContents.send.mockImplementation((channel: string, payload: unknown) => incoming.emit(channel, {}, payload))
  registerWindowRole(window, role)
  const { context } = createPageIpc(ipcMain, window.webContents, incoming)
  const pulled = vi.fn((request: { surface: InspectedSurface }) => answer(request.surface) as PageLayout | null)
  defineInvokeHandler(context, windowLayoutPull, pulled)
  if (destination)
    reportDestination(context, destination)
  return { window, native: window as unknown as BrowserWindow, context, pulled, id: windowIdentityOf(window).id }
}

/** Timers and the clock stand still. The sockets are real. */
const holdTime = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

beforeEach(() => {
  root = makeSocketTestRoot()
  profileDir = join(root, 'profile')
  mkdirSync(profileDir, { mode: 0o700 })
  mkdirSync(join(root, 'run'), { mode: 0o700 })
  vi.mocked(app.getPath).mockReturnValue(profileDir)
  settingsShownIn = undefined

  const { context, dispose } = createAppContext()
  disposeContext = dispose
  const config: Pick<ReturnType<typeof createWindowHistoryConfig>, 'get' | 'getDiagnostics' | 'store'> = { get: () => ({ enabled: false }), getDiagnostics: () => undefined, store: async () => {} }
  const history = setupWindowHistory({ context, config, stageMode: 'window', settingsShownIn: () => settingsShownIn, beforeErase: () => {} })
  const layouts = new WindowLayouts({ destinationOf: history.destinationOf, settingsShownIn: () => settingsShownIn })
  session = new InspectionSession({
    profileDir,
    socketBase: () => join(root, 'run'),
    source: { ...history.inspected, layout: (window, signal) => layouts.measure(window, signal) },
    openPreview: () => ({ show: () => {}, close: () => {} }),
    screenLock: unlocked,
  })
  session.start()
})

afterEach(() => {
  vi.useRealTimers()
  session.dispose()
  disposeContext()
  for (const window of BrowserWindow.getAllWindows())
    window.close()
  rmSync(root, { recursive: true, force: true })
})

describe('the layout of a window', () => {
  it.each<{ role: Role, destination: Destination, surface: InspectedSurface }>([
    { role: 'main', destination: 'stage', surface: 'stage' },
    { role: 'stage', destination: 'stage', surface: 'stage' },
    { role: 'floating-chat', destination: 'chat', surface: 'floating-chat' },
    { role: 'settings', destination: 'developers', surface: 'developers' },
    { role: 'workspace', destination: 'developers', surface: 'developers' },
  ])('comes from the page of the $role window that a client names, with recording off', async ({ role, destination, surface }) => {
    const other = openWindow('floating-chat', 'chat')
    const { id, native, pulled } = openWindow(role, destination)
    settingsShownIn = surface === 'developers' ? native : undefined
    const client = await connectInspection(profileDir)
    await expect(client.windows()).resolves.toMatchObject({ windows: [{ id: other.id }, { id, role, destination }] })
    await expect(client.call('layout', { window: id })).resolves.toEqual({ ok: true, window: id, ...layout })
    expect(pulled.mock.calls.map(([request]) => request)).toEqual([{ surface }])
    expect(other.pulled).not.toHaveBeenCalled()
    expect(existsSync(join(profileDir, 'window-history'))).toBe(false)
    client.close()
  })

  it('comes from Developers in the main window only while main shows the settings there', async () => {
    const { id, native, pulled } = openWindow('main', 'developers')
    const client = await connectInspection(profileDir)
    await client.call('layout', { window: id })
    settingsShownIn = native
    await client.call('layout', { window: id })
    expect(pulled.mock.calls).toEqual([[{ surface: 'stage' }, expect.anything()], [{ surface: 'developers' }, expect.anything()]])
    client.close()
  })

  it('is unavailable while the main window shows another settings page over the stage', async () => {
    const { id, native, pulled } = openWindow('main', 'settings')
    const client = await connectInspection(profileDir)
    await expect(client.call('layout', { window: id })).resolves.toMatchObject({ ok: true })
    settingsShownIn = native
    await expect(client.call('layout', { window: id })).resolves.toEqual({ ok: false, code: 'layout-unavailable' })
    expect(pulled).toHaveBeenCalledTimes(1)
    client.close()
  })

  it.each<{ role: Role, destination: Destination | null, name: string }>([
    { role: 'chat', destination: 'chat', name: 'of a role that has none' },
    { role: 'settings', destination: 'settings', name: 'of another settings page' },
    { role: 'workspace', destination: 'developers', name: 'that shows Chat over Developers' },
    { role: 'stage', destination: null, name: 'whose page has not arrived' },
  ])('is unavailable for a window $name, and its page is not asked', async ({ role, destination }) => {
    const { id, pulled } = openWindow(role, destination)
    const client = await connectInspection(profileDir)
    await expect(client.call('layout', { window: id })).resolves.toEqual({ ok: false, code: 'layout-unavailable' })
    expect(pulled).not.toHaveBeenCalled()
    client.close()
  })

  it('tells a window that has closed from one that never was, and hides the preview of a screenshot, open or closed', async () => {
    const { id, window } = openWindow('stage', 'stage')
    const preview = openWindow('capture-preview', 'other')
    const client = await connectInspection(profileDir)
    window.close()
    await expect(client.call('layout', { window: id })).resolves.toEqual({ ok: false, code: 'window-closed' })
    await expect(client.call('layout', { window: preview.id + 1 })).resolves.toEqual({ ok: false, code: 'window-not-found' })
    await expect(client.call('layout', { window: preview.id })).resolves.toEqual({ ok: false, code: 'window-not-found' })
    preview.window.close()
    await expect(client.call('layout', { window: preview.id })).resolves.toEqual({ ok: false, code: 'window-not-found' })
    // Window history still knows it.
    expect(windowIdentityOf(preview.window)).toEqual({ id: preview.id, role: 'capture-preview' })
    client.close()
  })

  it('is unavailable when the page does not show the surface', async () => {
    const { id } = openWindow('settings', 'developers', () => null)
    const client = await connectInspection(profileDir)
    await expect(client.call('layout', { window: id })).resolves.toEqual({ ok: false, code: 'layout-unavailable' })
    client.close()
  })

  const canary = 'canary https://example.com/?token=secret'
  it.each<{ name: string, answer: () => unknown }>([
    { name: 'a text beside the regions', answer: () => ({ ...layout, title: canary }) },
    { name: 'a text in a region', answer: () => ({ ...layout, regions: [{ ...layout.regions[0], text: canary }, ...layout.regions.slice(1)] }) },
    { name: 'an unknown code', answer: () => ({ ...layout, regions: [{ region: canary, state: 'absent' }, ...layout.regions.slice(1)] }) },
    { name: 'a number out of bounds', answer: () => ({ ...layout, viewport: { width: 1e9, height: 600 } }) },
    { name: 'a region that is missing', answer: () => ({ ...layout, regions: layout.regions.slice(1) }) },
    { name: 'a region that is there twice', answer: () => ({ ...layout, regions: [layout.regions[1], ...layout.regions.slice(1)] }) },
    { name: 'an error', answer: () => { throw new Error(canary) } },
  ])('refuses an answer with $name, and passes nothing of it on', async ({ answer }) => {
    const { id } = openWindow('stage', 'stage', answer)
    const client = await connectInspection(profileDir)
    await expect(client.call('layout', { window: id })).resolves.toEqual({ ok: false, code: 'internal-error' })
    // The connection and the window stay usable.
    await expect(client.call('status', {})).resolves.toMatchObject({ ok: true })
    client.close()
  })
})

describe('a pull under way', () => {
  /** A stage whose page answers the first pull when the test says so, and the next ones at once. */
  async function pullUnderWay() {
    let answer = (_layout: PageLayout) => {}
    const first = new Promise<PageLayout>(resolve => answer = resolve)
    let pulls = 0
    let askedAtMs = 0
    const page = openWindow('stage', 'stage', () => {
      if (pulls++)
        return layout
      askedAtMs = Date.now()
      return first
    })
    const client = await connectInspection(profileDir)
    const reply = client.call('layout', { window: page.id })
    await vi.waitFor(() => expect(page.pulled).toHaveBeenCalledTimes(1))
    return { ...page, client, reply, askedAtMs, answer: () => answer({ ...layout, viewport: { width: 1, height: 1 } }) }
  }

  it('is the only one of its window, and holds up no other window', async () => {
    const { id, client, reply, answer, pulled } = await pullUnderWay()
    const chat = openWindow('floating-chat', 'chat')
    const second = await connectInspection(profileDir)
    await expect(second.call('layout', { window: id })).resolves.toEqual({ ok: false, code: 'layout-busy' })
    await expect(second.call('layout', { window: chat.id })).resolves.toMatchObject({ ok: true, window: chat.id })
    expect(pulled).toHaveBeenCalledTimes(1)
    answer()
    await expect(reply).resolves.toMatchObject({ ok: true })
    await expect(second.call('layout', { window: id })).resolves.toMatchObject({ ok: true })
    client.close()
    second.close()
  })

  it('ends after one second, and its late answer is not the one of the next pull', async () => {
    holdTime()
    const { id, client, reply, answer, askedAtMs } = await pullUnderWay()
    let settled = false
    void reply.then(() => settled = true)
    // `vi.waitFor` has moved the clock already.
    vi.advanceTimersByTime(askedAtMs + 999 - Date.now())
    await expect(connectInspection(profileDir).then(other => other.call('layout', { window: id }))).resolves.toEqual({ ok: false, code: 'layout-busy' })
    expect(settled).toBe(false)
    vi.advanceTimersByTime(1)
    await expect(reply).resolves.toEqual({ ok: false, code: 'layout-timeout' })
    const next = client.call('layout', { window: id })
    answer()
    await expect(next).resolves.toMatchObject({ ok: true, viewport: layout.viewport })
    client.close()
  })

  const navigation = (isMainFrame: boolean, isSameDocument: boolean) => ({ isMainFrame, isSameDocument })
  it.each<{ name: string, code: string, end: (page: ReturnType<typeof openWindow>) => void }>([
    { name: 'a reload or another document', code: 'window-changed', end: ({ window }) => window.webContents.emit('did-start-navigation', navigation(true, false)) },
    { name: 'another page of the app', code: 'window-changed', end: ({ window }) => window.webContents.emit('did-start-navigation', navigation(true, true)) },
    { name: 'the arrival of a document that was on its way', code: 'window-changed', end: ({ window }) => window.webContents.emit('did-navigate') },
    { name: 'the arrival of a page of the app that was on its way', code: 'window-changed', end: ({ window }) => window.webContents.emit('did-navigate-in-page', {}, 'https://example.com/#/', true, 1, 1) },
    { name: 'a crash', code: 'window-changed', end: ({ window }) => window.webContents.emit('render-process-gone', {}, { reason: 'crashed' }) },
    { name: 'a close', code: 'window-closed', end: ({ window }) => window.close() },
  ])('ends at once with $name, also when the answer has just arrived', async ({ code, end }) => {
    holdTime()
    const pull = await pullUnderWay()
    end(pull)
    // Nothing answered, and the clock stands still.
    await expect(pull.reply).resolves.toEqual({ ok: false, code })

    const next = await pullUnderWay()
    // The router of the app hears the answer first, so main has it when the window changes.
    ipcMain.once('eventa-message', () => end(next))
    next.answer()
    await expect(next.reply).resolves.toEqual({ ok: false, code })
    next.client.close()
    pull.client.close()
  })

  it('goes on through the navigation of a frame in the page', async () => {
    const { window, reply, answer, client } = await pullUnderWay()
    window.webContents.emit('did-start-navigation', navigation(false, false))
    window.webContents.emit('did-navigate-in-page', {}, 'https://example.com/#frame', false, 1, 1)
    answer()
    await expect(reply).resolves.toMatchObject({ ok: true })
    client.close()
  })

  it.each<{ role: Role }>([{ role: 'main' }, { role: 'workspace' }])('has no answer once the $role window shows another surface over Developers', async ({ role }) => {
    let answer = (_layout: PageLayout) => {}
    const { id, native, pulled } = openWindow(role, 'developers', () => new Promise(resolve => answer = resolve))
    settingsShownIn = native
    const client = await connectInspection(profileDir)
    const reply = client.call('layout', { window: id })
    await vi.waitFor(() => expect(pulled).toHaveBeenCalled())
    settingsShownIn = undefined
    answer(layout)
    await expect(reply).resolves.toEqual({ ok: false, code: 'window-changed' })
    client.close()
  })

  it.each([
    { name: 'the session ends', end: () => session.end('stopped') },
    { name: 'its client leaves', end: (client: { close: () => void }) => client.close() },
  ])('stops when $name, and leaves the window free', async ({ end }) => {
    const { id, client, reply, answer, window } = await pullUnderWay()
    const outcome = expect(reply).rejects.toMatchObject({ code: 'connection-lost' })
    const listenersOf = () => ['did-start-navigation', 'did-navigate-in-page'].map(event => window.webContents.listenerCount(event))
    const [started, committed] = listenersOf()
    end(client)
    await outcome
    // The page never answered, and the second of the pull is not over.
    session.start()
    const next = await connectInspection(profileDir)
    await vi.waitFor(async () => expect(await next.call('layout', { window: id })).toMatchObject({ ok: true, viewport: layout.viewport }), { timeout: 500 })
    answer()
    expect(listenersOf()).toEqual([started! - 1, committed! - 1])
    next.close()
  })
})
