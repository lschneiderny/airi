import type { ElectronMainContextExtensions, ElectronMainEmitOptions } from '@moeru/eventa/adapters/electron/main'
import type { HostId } from '@proj-airi/stage-shared/host-capabilities'
import type { BrowserWindow } from 'electron'

import type { PageReport } from '../../../../shared/window-history/page-report'

import { Buffer } from 'node:buffer'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createConnection } from 'node:net'
import { join } from 'node:path'

import { createContext, defineInvoke } from '@moeru/eventa'
import { createContext as createSocketContext } from '@moeru/eventa/adapters/unix-socket'
import { capabilitiesForHost } from '@proj-airi/stage-shared/host-capabilities'
import { app } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { windowHistoryGet, windowHistoryPageReport, windowHistorySetEnabled, windowInspectionChanged, windowInspectionClearSelection, windowInspectionGet, windowInspectionRenew, windowInspectionSelect, windowInspectionShowReview, windowInspectionStart, windowInspectionStop } from '../../../../shared/eventa'
import { inspectionAuthenticate, inspectionCallEvent } from '../../../../shared/eventa/window-inspection'
import { createWindowHistoryConfig } from '../../../configs/window-history'
import { connectInspection } from '../../../diagnostics/inspection/client'
import { FakeBrowserWindow, messageFrom } from '../../../libs/electron/testing/electron-host'
import { registerWindowRole, windowIdentityOf } from '../../../windows/shared/identity'
import { setupWindowHistory } from '../window-history'
import { setupInspectionControls } from './controls'
import { InspectionSession } from './session'
import { makeSocketTestRoot } from './socket-root.test-helper'

vi.mock('electron', async () => (await import('../../../libs/electron/testing/electron-host')).createElectronHost())
vi.mock('@ergosphere-it/electron/main', () => ({ activeBundle: { version: '2026.12.0', releaseId: 7 } }))
const desktop = vi.hoisted(() => ({ host: 'linux-wayland' as HostId }))
vi.mock('../../electron/host-capabilities', () => ({
  getCurrentHostCapabilities: () => capabilitiesForHost(desktop.host),
  onHostCapabilitiesChange: () => () => {},
}))

const DEVELOPERS = '/settings/system/developer'

let root: string
let profileDir: string
let runtimeDir: string
let settings: FakeBrowserWindow
/** The window that shows settings now, where the fullscreen mode puts them. */
let settingsShownIn: FakeBrowserWindow | undefined
let running: ReturnType<typeof startApp>
let sequence = 0
/** Brings the review of a screenshot to the front. */
const showPreview = vi.fn()

/** The owners that `src/main/index.ts` connects. The screen lock is simulated. */
function startApp() {
  let locked = false
  const context = createContext<ElectronMainContextExtensions, ElectronMainEmitOptions>()
  const history = setupWindowHistory({ context, config: createWindowHistoryConfig(), stageMode: 'window', settingsShownIn: () => settingsShownIn as BrowserWindow | undefined, beforeErase: () => {} })
  history.restore()
  const session = new InspectionSession({
    profileDir,
    socketBase: () => runtimeDir,
    source: { ...history.inspected, layout: async () => ({ ok: false, code: 'layout-unavailable' }) },
    openPreview: () => ({ show: showPreview, close: () => {} }),
    screenLock: { locked: () => locked, onChange: () => () => {} },
  })
  setupInspectionControls({ context, session, showsDevelopers: history.showsDevelopers })
  const start = defineInvoke(context, windowInspectionStart)
  const renew = defineInvoke(context, windowInspectionRenew)
  const stop = defineInvoke(context, windowInspectionStop)
  const select = defineInvoke(context, windowInspectionSelect)
  const clearSelection = defineInvoke(context, windowInspectionClearSelection)
  const pageOf = (target: FakeBrowserWindow) => session.state().captureWindows.find(({ id }) => id === windowIdentityOf(target).id)?.page ?? 0
  const showReview = defineInvoke(context, windowInspectionShowReview)
  return {
    context,
    history,
    session,
    lock: () => locked = true,
    get: () => defineInvoke(context, windowInspectionGet)(undefined, messageFrom(settings)),
    start: (window = settings, frame?: unknown) => start(undefined, messageFrom(window, frame)),
    renew: (window = settings, frame?: unknown) => renew(undefined, messageFrom(window, frame)),
    stop: (window = settings, frame?: unknown) => stop(undefined, messageFrom(window, frame)),
    pageOf,
    select: (target: FakeBrowserWindow, selected: boolean, window = settings, frame?: unknown, page = pageOf(target)) => select({ window: windowIdentityOf(target).id, page, selected }, messageFrom(window, frame)),
    clearSelection: (window = settings, frame?: unknown) => clearSelection(undefined, messageFrom(window, frame)),
    showReview: (window = settings, frame?: unknown) => showReview(undefined, messageFrom(window, frame)),
  }
}

/** The page of `window` arrives at `route`, as Electron and the page itself say it. */
function arrive(window: FakeBrowserWindow, route: string, destination: Extract<PageReport, { type: 'navigation' }>['destination']) {
  window.webContents.getURL.mockReturnValue(`http://localhost/index.html?synced-leader=false#${route}`)
  sequence += 1
  void running.context.emit(windowHistoryPageReport, { sequence, type: 'navigation', destination, outcome: 'succeeded' }, messageFrom(window))
}

const accessIsOpen = () => existsSync(join(profileDir, 'window-inspection.json')) || readdirSync(runtimeDir).length > 0

beforeEach(() => {
  desktop.host = 'linux-wayland'
  showPreview.mockClear()
  root = makeSocketTestRoot()
  profileDir = join(root, 'profile')
  runtimeDir = join(root, 'run')
  mkdirSync(profileDir, { mode: 0o700 })
  mkdirSync(runtimeDir, { mode: 0o700 })
  vi.mocked(app.getPath).mockReturnValue(profileDir)
  settings = new FakeBrowserWindow()
  registerWindowRole(settings, 'settings')
  settingsShownIn = settings
  running = startApp()
  arrive(settings, DEVELOPERS, 'developers')
})

afterEach(async () => {
  chmodSync(profileDir, 0o700)
  running.session.dispose()
  await running.history.shutdown()
  for (const window of FakeBrowserWindow.getAllWindows())
    window.close()
  rmSync(root, { recursive: true, force: true })
})

describe('the controls of a live inspection', () => {
  it('give a client access from the start until the stop, and leave window history alone', async () => {
    const history = defineInvoke(running.context, windowHistoryGet)
    const before = await history()

    expect(await running.start()).toBeNull()
    const client = await connectInspection(profileDir)
    await expect(client.call('status', {})).resolves.toMatchObject({ ok: true })
    const { expiresAtMs } = await running.get()
    expect(await running.renew()).toBeNull()
    expect((await running.get()).expiresAtMs).toBeGreaterThanOrEqual(expiresAtMs!)
    expect(readdirSync(profileDir)).toEqual(['window-inspection.json'])
    expect(await history()).toEqual(before)

    await running.stop()
    expect(accessIsOpen()).toBe(false)
    await expect(client.call('status', {})).rejects.toMatchObject({ code: 'connection-lost' })
    expect(await running.get()).toEqual({ expiresAtMs: null, ended: 'stopped', lockDetection: 'available', captureWindows: [], captureRequest: null, thisWindow: windowIdentityOf(settings).id })
    expect(await running.renew()).toBe('no-session')
    expect(readdirSync(profileDir)).toEqual([])
    expect(await history()).toEqual(before)
  })

  it('get no access from recording alone, and do not end the recording', async () => {
    await defineInvoke(running.context, windowHistorySetEnabled)({ enabled: true })
    expect(accessIsOpen()).toBe(false)
    await expect(connectInspection(profileDir)).rejects.toMatchObject({ code: 'no-session' })
    await running.start()
    await running.stop()
    expect(await defineInvoke(running.context, windowHistoryGet)()).toMatchObject({ enabled: true, choice: 'saved' })
  })

  it('say why no session starts', async () => {
    chmodSync(profileDir, 0o777)
    expect(await running.start()).toBe('profile-not-private')
    chmodSync(profileDir, 0o700)
    chmodSync(runtimeDir, 0o777)
    expect(await running.start()).toBe('runtime-directory-not-private')
    chmodSync(runtimeDir, 0o700)
    running.lock()
    expect(await running.start()).toBe('screen-locked')
    expect(accessIsOpen()).toBe(false)
  })

  it('tell every window of a change, also when one of them cannot be told', async () => {
    const broken = new FakeBrowserWindow()
    vi.spyOn(broken, 'webContents', 'get').mockReturnValue(null as never)
    const other = new FakeBrowserWindow()
    running.session.start()
    await vi.waitFor(() => expect(JSON.stringify(other.webContents.send.mock.calls)).toContain(windowInspectionChanged.id))
    expect(JSON.stringify(other.webContents.send.mock.calls)).toContain(String(running.session.state().expiresAtMs))
  })

  it('select windows for screenshots and remove them, one at a time or all at once', async () => {
    const chat = new FakeBrowserWindow()
    registerWindowRole(chat, 'chat')
    const selected = async () => (await running.get()).captureWindows.filter(window => window.selected).map(({ role }) => role)
    // Without a session there is nothing to select for.
    await running.select(chat, true)
    await running.start()
    expect(await selected()).toEqual([])

    await running.select(chat, true)
    await running.select(settings, true)
    expect(await selected()).toEqual(['settings', 'chat'])
    await running.select(settings, false)
    expect(await selected()).toEqual(['chat'])
    await running.select(settings, true)
    await running.clearSelection()
    expect(await selected()).toEqual([])

    // The page changes after the press, and before main hears of it.
    const page = running.pageOf(chat)
    chat.webContents.emit('did-navigate')
    await running.select(chat, true, settings, undefined, page)
    expect(await selected()).toEqual([])
  })

  it('bring the review that waits to the front', async () => {
    const chat = new FakeBrowserWindow()
    registerWindowRole(chat, 'chat')
    const image = Buffer.alloc(64)
    image.writeUInt32BE(4, 16)
    image.writeUInt32BE(3, 20)
    Object.assign(chat.webContents, { capturePage: async () => ({ toPNG: () => image }) })
    await running.start()
    await running.select(chat, true)
    void running.session.captures?.request(windowIdentityOf(chat).id, new AbortController().signal)
    await vi.waitFor(async () => expect((await running.get()).captureRequest).toMatchObject({ state: 'review', role: 'chat' }))
    expect(showPreview).not.toHaveBeenCalled()
    await running.showReview()
    expect(showPreview).toHaveBeenCalledOnce()
  })
})

describe('a request to control a live inspection', () => {
  const other = (role: Parameters<typeof registerWindowRole>[1]) => {
    const window = new FakeBrowserWindow()
    registerWindowRole(window, role)
    arrive(window, DEVELOPERS, 'developers')
    return window
  }
  const refused: { from: string, by: () => { window: FakeBrowserWindow, frame?: unknown } }[] = [
    { from: 'a frame inside Developers', by: () => ({ window: settings, frame: {} }) },
    { from: 'a frame that is gone', by: () => ({ window: settings, frame: null }) },
    { from: 'a widget that claims to show Developers', by: () => ({ window: other('widget') }) },
    { from: 'the main window while settings show elsewhere', by: () => ({ window: other('main') }) },
    { from: 'another window of settings', by: () => ({ window: other('settings') }) },
    { from: 'a window without a role', by: () => {
      const window = new FakeBrowserWindow()
      settingsShownIn = window
      arrive(window, DEVELOPERS, 'developers')
      return { window }
    } },
    { from: 'settings on another page', by: () => {
      arrive(settings, '/settings/system', 'settings')
      return { window: settings }
    } },
    // Window history calls these pages Developers too.
    { from: 'a devtools page', by: () => {
      arrive(settings, '/devtools/plugin-host', 'developers')
      return { window: settings }
    } },
    { from: 'a page that says Developers at another address', by: () => {
      arrive(settings, '/settings/system', 'developers')
      return { window: settings }
    } },
    { from: 'a new document that has not arrived at Developers', by: () => {
      settings.webContents.emit('did-navigate')
      return { window: settings }
    } },
    { from: 'a page after its crash', by: () => {
      settings.webContents.emit('render-process-gone')
      return { window: settings }
    } },
    { from: 'settings that went behind another surface', by: () => {
      settingsShownIn = undefined
      return { window: settings }
    } },
    // The main window hides when the user closes it, and its page stays where it was.
    { from: 'a hidden window', by: () => {
      settings.hide()
      return { window: settings }
    } },
    { from: 'a minimized window', by: () => {
      desktop.host = 'linux-x11'
      settings.isVisible.mockReturnValue(true)
      settings.minimize()
      return { window: settings }
    } },
    { from: 'a closed window', by: () => {
      settings.close()
      return { window: settings }
    } },
  ]

  it.each(refused)('is refused from $from', async ({ by }) => {
    const { window, frame } = by()
    await expect(running.start(window, frame)).rejects.toThrow()
    expect(accessIsOpen()).toBe(false)

    running.session.start()
    const shown = new FakeBrowserWindow()
    registerWindowRole(shown, 'chat')
    const isSelected = () => running.session.state().captureWindows.find(({ id }) => id === windowIdentityOf(shown).id)?.selected
    await expect(running.select(shown, true, window, frame)).rejects.toThrow()
    expect(isSelected()).toBe(false)
    running.session.captures?.select(windowIdentityOf(shown).id, running.pageOf(shown))
    await expect(running.select(shown, false, window, frame)).rejects.toThrow()
    await expect(running.clearSelection(window, frame)).rejects.toThrow()
    await expect(running.showReview(window, frame)).rejects.toThrow()
    expect(isSelected()).toBe(true)

    const { expiresAtMs } = running.session.state()
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 })
    try {
      await expect(running.renew(window, frame)).rejects.toThrow()
      await expect(running.stop(window, frame)).rejects.toThrow()
      expect(running.session.state().expiresAtMs).toBe(expiresAtMs)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it.each(['main', 'workspace'] as const)('is taken from the %s window while Developers shows there', async (role) => {
    const window = other(role)
    settingsShownIn = window
    expect(await running.start(window)).toBeNull()
    await running.stop(window)
    expect(accessIsOpen()).toBe(false)
  })

  // Wayland never tells whether a window is minimized, so what Electron says there must not lock the user out.
  it('is taken on Wayland whatever Electron says about a minimized window', async () => {
    settings.isMinimized.mockReturnValue(true)
    expect(await running.start()).toBeNull()
    expect(await running.renew()).toBeNull()
    await running.stop()
    expect(accessIsOpen()).toBe(false)
  })

  it('is not taken from a client, which can only read', async () => {
    await running.start()
    const { socket, session, secret } = JSON.parse(readFileSync(join(profileDir, 'window-inspection.json'), 'utf8'))
    const { context, dispose } = createSocketContext(createConnection({ path: socket }))
    await defineInvoke(context, inspectionAuthenticate)({ protocol: 1, session, secret })
    const before = running.session.state()
    void defineInvoke(context, windowInspectionStart)().catch(() => {})
    void defineInvoke(context, windowInspectionRenew)().catch(() => {})
    void defineInvoke(context, windowInspectionStop)().catch(() => {})
    void defineInvoke(context, windowInspectionSelect)({ window: windowIdentityOf(settings).id, page: running.pageOf(settings), selected: true }).catch(() => {})
    // The socket keeps the order, so this answer comes after AIRI has read the others.
    await expect(defineInvoke(context, inspectionCallEvent('status'))({})).resolves.toMatchObject({ ok: true, expiresAt: new Date(before.expiresAtMs!).toISOString() })
    expect(running.session.state()).toEqual(before)
    dispose()
  })
})
