import type { MenuItemConstructorOptions, Rectangle } from 'electron'

import { capabilitiesForHost } from '@proj-airi/stage-shared/host-capabilities'
import { BrowserWindow } from 'electron'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

import { electronFullscreenExit, electronMainWindowEnterFullscreen, electronMainWindowSetFullscreenBounds } from '../../shared/eventa'
import { emitAppBeforeQuit } from '../libs/bootkit/lifecycle'
import { FakeBrowserWindow } from '../libs/electron/testing/electron-host'
import { FakeKwin } from '../services/airi/window-history/fake-kwin.test-helper'
import { RecordedHistory } from '../services/airi/window-history/recorded-history.test-helper'
import { attachLinuxCoordinates } from '../services/electron/coordinates'
import { getCurrentHostCapabilities, reportLinuxDesktop } from '../services/electron/host-capabilities'
import { setupMainWindow } from '../windows/main'
import { setupTray } from './index'

const mocks = await vi.hoisted(async () => {
  const { vi } = await import('vitest')
  // `animejs` keeps the clock that it finds when it loads. Its loop runs on immediates, which take no time on a clock
  // that only a test moves, so each one takes a millisecond here.
  vi.useFakeTimers()
  vi.stubGlobal('setImmediate', (run: () => void) => setTimeout(run, 1))
  vi.stubGlobal('clearImmediate', (timer: NodeJS.Timeout) => clearTimeout(timer))
  const { EventEmitter } = await import('node:events')
  const image = { resize: () => image, setTemplateImage: () => {} }
  class Tray extends EventEmitter {
    setContextMenu = () => {}
    setToolTip = () => {}
    destroy = () => {}
  }
  // On native Wayland, Electron says that the work area is the whole display.
  const displays = [{ x: 0, y: 0, width: 1920, height: 1080 }, { x: 1920, y: 0, width: 2560, height: 1440 }].map(bounds => ({ bounds, workArea: bounds }))
  return { displays, image, Tray, menu: [] as MenuItemConstructorOptions[], handlers: new Map<unknown, (payload?: unknown) => unknown>() }
})

vi.mock('electron', async () => ({
  ...(await import('../libs/electron/testing/electron-host')).createElectronHost({ displays: mocks.displays }),
  Menu: { buildFromTemplate: (menu: MenuItemConstructorOptions[]) => mocks.menu = menu },
  Tray: mocks.Tray,
  nativeImage: { createFromPath: () => mocks.image },
}))
// The Linux bridge reports only on Linux, and these tests simulate it on every runner.
vi.mock('node:process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:process')>()
  return { ...actual, default: { ...actual, platform: 'linux' } }
})
vi.mock('std-env', () => ({ isMacOS: false, isLinux: true }))
vi.mock('@ergosphere-it/electron/main', () => ({ activeBundle: { version: '2026.12.0', releaseId: 7 } }))
// Eventa is the IPC boundary. The test calls the handlers as the page does.
vi.mock('@moeru/eventa', async original => ({
  ...await original<typeof import('@moeru/eventa')>(),
  defineInvokeHandler: (_context: object, definition: unknown, handler: (payload?: unknown) => unknown) => {
    mocks.handlers.set(definition, handler)
    return () => {}
  },
  defineInvoke: () => async () => undefined,
}))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
vi.mock('@proj-airi/electron-screen-capture/main', () => ({ initScreenCaptureForWindow: () => {} }))
vi.mock('../../../resources/icon.png?asset', () => ({ default: 'icon.png' }))
vi.mock('../../../resources/tray-icon-macos.png?asset', () => ({ default: 'tray.png' }))
vi.mock('../libs/electron/window-context', () => ({ createWindowContext: () => ({ context: {} }), createAppContext: () => ({ context: {} }) }))
vi.mock('../libs/electron/persistence', () => ({
  createConfig: () => ({ setup: () => {}, get: () => ({ windows: [{ title: 'AIRI', tag: 'main', x: 100, y: 200, width: 450, height: 600 }] }), update: () => {} }),
}))
vi.mock('../libs/electron/location', () => ({
  baseUrl: () => 'http://localhost',
  getElectronMainDirname: () => '/main',
  getPreloadPath: () => '/main/preload/index.mjs',
  getRendererRoot: () => '/main/renderer',
  withHashRoute: (_base: string, route: string) => route,
  load: async () => {},
}))
vi.mock('../windows/shared', () => ({ protectPrivilegedWindowNavigation: () => {}, setWindowAlwaysOnTop: () => {}, transparentWindowConfig: () => ({}) }))
vi.mock('../windows/shared/app-icon', () => ({ AppIconVisibility: class { hidden = false } }))
vi.mock('../windows/main/hide-on-close', () => ({ hideOnClose: () => {} }))
vi.mock('../windows/main/rpc/index.electron', () => ({ setupMainWindowElectronInvokes: async () => {} }))
vi.mock('../windows/settings/rpc/index.electron', () => ({ setupSettingsPageInvokes: () => {} }))

const display = mocks.displays[0]!.bounds
const center = { x: 735, y: 240, width: 450, height: 600 }
const corner = { x: 0, y: 0, width: 450, height: 600 }

const kwin = new FakeKwin()
let window: FakeBrowserWindow
let id: string
let detach: () => void
let history: RecordedHistory

/** How long KWin takes to run the script of a placement, and how much later it shows the window at `corner`. */
let answerMs: number
let cornerShowsLateMs: number

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** What KWin got, in order. */
const placements = () => (kwin.placeWindow.mock.calls as unknown as [string, Rectangle][]).map(([, rect]) => rect)
const show = (rect: Partial<Rectangle>) => kwin.change(id, rect)

/** Presses an item of a submenu that the tray built last. */
function press(submenu: string, item: string) {
  const items = mocks.menu.find(({ label }) => label === submenu)?.submenu
  const click = Array.isArray(items) ? items.find(({ label }) => label === item)?.click : undefined
  if (!click)
    throw new Error(`The tray has no ${submenu} > ${item}`)
  click({} as never, {} as never, {} as never)
}

const align = (item: string) => press('align_to', item)

/** Enters the fullscreen mode with the steps of the page. KWin covers the display soon after the request. */
async function enterFullscreen() {
  const { x, y } = window.getBounds()
  mocks.handlers.get(electronMainWindowEnterFullscreen)!()
  await wait(10)
  mocks.handlers.get(electronMainWindowSetFullscreenBounds)!({ bounds: { ...display, x, y } })
  await wait(17)
  mocks.handlers.get(electronMainWindowSetFullscreenBounds)!({ bounds: display, duration: 350, curve: [0.25, 1, 0.5, 1] })
  await wait(4)
  show(display)
  await wait(3000)
}

beforeAll(async () => {
  vi.stubEnv('WAYLAND_DISPLAY', 'wayland-0')
  vi.stubEnv('XDG_SESSION_TYPE', 'wayland')
  Object.assign(getCurrentHostCapabilities(), capabilitiesForHost('linux-wayland'))
  window = Object.assign(await setupMainWindow({
    controlsMenuWindow: { prepare: async () => {} },
    inlayWindow: async () => new FakeBrowserWindow({ show: false }),
    chatWindow: { attachFullscreen: () => () => {}, setMainWindowCovered: () => {} },
  } as never) as never as FakeBrowserWindow, { setResizable: () => {} })
  window.show()
  // KWin knows only the main window here, so the inlay may not ask it for a binding.
  await wait(0)
  for (const other of BrowserWindow.getAllWindows().filter(open => open.id !== window.id))
    other.hide()
  reportLinuxDesktop({ backend: 'kwin', bridge: 'ready' })
  kwin.rearrange(mocks.displays.map(({ bounds }) => ({ ...bounds, scale: 1 })))
  id = kwin.adopt(window, center)
  detach = attachLinuxCoordinates(kwin)
  await wait(0)
  setupTray({
    liveInspection: { state: () => ({ expiresAtMs: null, ended: null, lockDetection: 'available', captureWindows: [], captureRequest: null }), onChange: () => () => {} },
    i18n: { t: (key: string) => key.split('.').at(-1), locale: () => 'en' },
  } as never).attachWindows({
    mainWindow: window,
    captionWindow: { isVisible: () => false, getIsFollowingWindow: () => true, onVisibilityChanged: () => () => {} },
  } as never)
  await wait(100)
})

beforeEach(() => {
  answerMs = 2
  cornerShowsLateMs = 0
  kwin.placeWindow.mockReset().mockImplementation((async (_id: string, rect: Rectangle) => {
    await new Promise(resolve => setTimeout(resolve, answerMs))
    setTimeout(show, rect.x === corner.x && rect.y === corner.y ? cornerShowsLateMs : 0, rect)
  }) as never)
  history = new RecordedHistory()
})

afterEach(async () => {
  history.observations.stop()
  mocks.handlers.get(electronFullscreenExit)!({ reason: 'test' })
  window.setBounds(center)
  show(center)
  // Longer than anything that a test leaves under way.
  await wait(3000)
})

afterAll(async () => {
  await emitAppBeforeQuit()
  detach()
  for (const open of BrowserWindow.getAllWindows())
    open.close()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it.each([
  { replies: 'get faster than a frame', laterMs: 1 },
  { replies: 'stay slower than a frame', laterMs: 5 },
])('lets history confirm the fullscreen mode that begins within a second of an alignment when the replies $replies', async ({ laterMs }) => {
  show({ ...center, x: 1470, y: 0 })
  await wait(100)
  history.start()
  // Longer than a frame, so the next placement always waits already when an answer comes.
  answerMs = 5
  align('center')
  await wait(691)
  kwin.placeWindow.mockClear()
  align('center')
  await wait(250)
  answerMs = laterMs
  await wait(752)
  const askedAgain = placements()
  await enterFullscreen()

  expect(askedAgain).toEqual([center])
  expect(history.ends()).toMatchObject([
    { action: 'tray-layout', outcome: 'succeeded' },
    { action: 'tray-layout', outcome: 'succeeded' },
    { action: 'fullscreen', outcome: 'succeeded', observed: { property: 'fullscreen', enabled: true } },
  ])
})

it('never confirms the mode while an earlier alignment can still take the window away', async () => {
  cornerShowsLateMs = 900
  history.start()
  align('top_left')
  await wait(490)
  await enterFullscreen()

  // KWin accepted the corner long before it moved the window there.
  expect(kwin.ownWindows()).toMatchObject([corner])
  expect(history.ends().filter(({ action }) => action === 'fullscreen')).toMatchObject([{ outcome: 'unverifiable', observed: 'unavailable' }])
})

it.each([{ recording: true }, { recording: false }])('asks KWin once for each alignment to the place where the window is, with a recording: $recording', async ({ recording }) => {
  if (recording)
    history.start()
  align('center')
  await wait(500)
  align('center')
  await wait(500)

  expect(placements()).toEqual([center, center])
  expect(history.ends().map(({ outcome }) => outcome)).toEqual(recording ? ['succeeded', 'succeeded'] : [])
})

it.each([
  { when: 'KWin refused it', event: () => {}, refused: true, asked: [center, center], outcome: 'failed' },
  { when: 'something moved the window', event: () => show({ x: 700 }), asked: [center, center], outcome: 'succeeded' },
  { when: 'the size changed', event: () => window.setSize(500, 640), asked: [center, { ...center, width: 500, height: 640 }], outcome: 'succeeded' },
  { when: 'the window was hidden and shown', event: () => {
    window.hide()
    window.show()
  }, asked: [center, center], outcome: 'succeeded' },
])('asks for the arrival again after $when', async ({ event, refused, asked, outcome }) => {
  if (refused)
    kwin.placeWindow.mockRejectedValueOnce(new Error('refused'))
  history.start()
  align('center')
  await wait(100)
  event()
  await wait(500)

  expect(placements()).toEqual(asked)
  expect(kwin.ownWindows()).toMatchObject([asked.at(-1)!])
  expect(history.ends()).toMatchObject([{ action: 'tray-layout', outcome }])
})

it('asks for the arrival on the first frame that can trust the place again', async () => {
  history.start()
  align('center')
  // Two displays that nothing tells apart.
  kwin.rearrange(mocks.displays.map(() => ({ ...display, scale: 1 })))
  await wait(100)
  expect(placements()).toEqual([])
  kwin.rearrange(mocks.displays.map(({ bounds }) => ({ ...bounds, scale: 1 })))
  await wait(400)

  expect(placements()).toEqual([center])
  expect(history.ends()).toMatchObject([{ action: 'tray-layout', outcome: 'succeeded' }])
})

it('does not call a layout a success when only its size could be asked for', async () => {
  // An output that no display matches, so nobody can read the place, and KWin still vouches for the size.
  kwin.rearrange([{ x: 0, y: 0, width: 800, height: 600 }])
  // The tray builds its menu again.
  window.emit('move')
  await wait(100)
  history.start()
  const layouts = () => history.records().flatMap(record => record.type === 'action' ? [record.outcome] : [])

  press('adjust_sizes', 'recommended_size')
  show({ width: 450, height: 600 })
  await wait(1000)
  expect(layouts()).toEqual(['succeeded'])

  press('adjust_sizes', 'full_screen')
  show({ width: window.getBounds().width, height: window.getBounds().height })
  await wait(1000)
  expect(history.ends()).toMatchObject([{ outcome: 'succeeded' }, { outcome: 'succeeded', observed: { property: 'size' } }])
  expect(layouts()).toEqual(['succeeded', 'unverifiable'])

  kwin.rearrange(mocks.displays.map(({ bounds }) => ({ ...bounds, scale: 1 })))
})
