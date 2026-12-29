import type { ElectronMainEmitOptions } from '@moeru/eventa/adapters/electron/main'
import type { BrowserWindowConstructorOptions, Display, Point, ProcessMetric, Rectangle } from 'electron'

import { EventEmitter } from 'node:events'

import { vi } from 'vitest'

export interface ElectronHostOptions {
  /** Values that `app.commandLine.getSwitchValue` returns. An absent switch reads `''`, as in Electron. */
  switches?: Record<string, string>
  /**
   * The displays of `screen`, the first one primary. Each entry fills the fields it leaves out from the default
   * display. Default: one 1920×1080 display whose work area starts below a 25 px menu bar.
   */
  displays?: Partial<Display>[]
  /** Values that `app.getPath` returns. An absent name reads `/home/user/<name>`. */
  paths?: Record<string, string>
}

interface ElectronHostState {
  windows: FakeBrowserWindow[]
  displays: Display[]
  switches: Record<string, string>
}

/** The host that the `electron` mock of the current test file installed. Each test file loads this module anew. */
let current: ElectronHostState | undefined

function installedHost() {
  if (!current)
    throw new Error('No fake Electron host is installed. Install one with vi.mock(\'electron\', ...) and createElectronHost().')
  return current
}

let nextWindowId = 1

/**
 * A `BrowserWindow` with the members that the main process calls, each a `vi.fn` spy.
 *
 * It follows Electron's order: `show`, `hide`, `minimize`, `restore` and `focus` emit their event; `close` marks the
 * window destroyed and then emits `closed`; `setBounds`, `setSize` and `setPosition` emit `move` and `resize` only
 * when the value changes. Bounds start from the constructor options. `webContents` stays readable after destroy.
 *
 * A test whose window needs another behaviour subclasses it and passes the subclass as the `BrowserWindow` override.
 */
export class FakeBrowserWindow extends EventEmitter {
  static getAllWindows = vi.fn(() => installedHost().windows.filter(window => !window.destroyed))
  static fromWebContents = vi.fn((contents: unknown) => installedHost().windows.find(window => window.webContents === contents) ?? null)

  readonly id = nextWindowId++
  bounds: Rectangle
  visible: boolean
  minimized = false
  maximized = false
  fullscreen = false
  focused = false
  alwaysOnTop: boolean
  destroyed = false

  readonly #webContents = Object.assign(new EventEmitter(), {
    id: this.id,
    mainFrame: {},
    getURL: vi.fn(() => 'http://localhost/'),
    send: vi.fn(),
    focus: vi.fn(),
    openDevTools: vi.fn(),
    setWindowOpenHandler: vi.fn(),
    isDestroyed: vi.fn(() => this.destroyed),
    isCrashed: vi.fn(() => false),
    isLoadingMainFrame: vi.fn(() => false),
  })

  constructor(options: BrowserWindowConstructorOptions = {}) {
    super()
    this.bounds = { x: options.x ?? 0, y: options.y ?? 0, width: options.width ?? 800, height: options.height ?? 600 }
    this.visible = options.show ?? true
    this.alwaysOnTop = options.alwaysOnTop ?? false
    installedHost().windows.push(this)
  }

  get webContents() {
    return this.#webContents
  }

  getBounds = vi.fn(() => ({ ...this.bounds }))
  setBounds = vi.fn((bounds: Partial<Rectangle>) => this.moveTo({ ...this.bounds, ...bounds }))
  setSize = vi.fn((width: number, height: number) => this.moveTo({ ...this.bounds, width, height }))
  setPosition = vi.fn((x: number, y: number) => this.moveTo({ ...this.bounds, x, y }))

  isVisible = vi.fn(() => this.visible && !this.minimized)
  isMinimized = vi.fn(() => this.minimized)
  isMaximized = vi.fn(() => this.maximized)
  isFullScreen = vi.fn(() => this.fullscreen)
  isFocused = vi.fn(() => this.focused)
  isAlwaysOnTop = vi.fn(() => this.alwaysOnTop)
  isDestroyed = vi.fn(() => this.destroyed)

  show = vi.fn(() => {
    this.visible = true
    this.emit('show')
  })

  showInactive = vi.fn(() => this.show())
  hide = vi.fn(() => {
    this.visible = false
    this.emit('hide')
  })

  minimize = vi.fn(() => {
    this.minimized = true
    this.emit('minimize')
  })

  restore = vi.fn(() => {
    this.minimized = false
    this.emit('restore')
  })

  focus = vi.fn(() => {
    this.focused = true
    this.emit('focus')
  })

  close = vi.fn(() => {
    if (this.destroyed)
      return
    this.destroyed = true
    this.visible = false
    this.emit('closed')
  })

  destroy = vi.fn(() => this.close())
  setAlwaysOnTop = vi.fn((flag: boolean) => {
    this.alwaysOnTop = flag
  })

  moveTop = vi.fn()
  setParentWindow = vi.fn()
  setIgnoreMouseEvents = vi.fn()
  setFullScreenable = vi.fn()
  setVisibleOnAllWorkspaces = vi.fn()
  setWindowButtonVisibility = vi.fn()

  private moveTo(next: Rectangle) {
    const moved = next.x !== this.bounds.x || next.y !== this.bounds.y
    const resized = next.width !== this.bounds.width || next.height !== this.bounds.height
    this.bounds = next
    if (moved)
      this.emit('move')
    if (resized)
      this.emit('resize')
  }
}

/** The Eventa options of an IPC message from `window`, sent by the frame of its page or by another `senderFrame`. */
export function messageFrom(window: FakeBrowserWindow, senderFrame: unknown = window.webContents.mainFrame): ElectronMainEmitOptions {
  const ipcMainEvent: unknown = { sender: window.webContents, senderFrame }
  return { raw: { ipcMainEvent, event: null } } as ElectronMainEmitOptions
}

const defaultDisplay: Display = {
  id: 1,
  label: '',
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 25, width: 1920, height: 1055 },
  size: { width: 1920, height: 1080 },
  workAreaSize: { width: 1920, height: 1055 },
  scaleFactor: 1,
  rotation: 0,
  internal: false,
  detected: true,
  monochrome: false,
  colorDepth: 24,
  colorSpace: '',
  depthPerComponent: 8,
  displayFrequency: 60,
  accelerometerSupport: 'unknown',
  touchSupport: 'unknown',
  maximumCursorSize: { width: 0, height: 0 },
  nativeOrigin: { x: 0, y: 0 },
}

function toDisplay(display: Partial<Display>, index: number): Display {
  const bounds = display.bounds ?? defaultDisplay.bounds
  const workArea = display.workArea ?? defaultDisplay.workArea
  return {
    ...defaultDisplay,
    id: index + 1,
    size: { width: bounds.width, height: bounds.height },
    workAreaSize: { width: workArea.width, height: workArea.height },
    ...display,
  }
}

function overlapArea(a: Rectangle, b: Rectangle) {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return Math.max(0, width) * Math.max(0, height)
}

function distanceTo(rect: Rectangle, point: Point) {
  const dx = Math.max(rect.x - point.x, 0, point.x - (rect.x + rect.width))
  const dy = Math.max(rect.y - point.y, 0, point.y - (rect.y + rect.height))
  return Math.hypot(dx, dy)
}

function nearestDisplay(displays: Display[], point: Point) {
  return displays.reduce((nearest, display) => distanceTo(display.bounds, point) < distanceTo(nearest.bounds, point) ? display : nearest)
}

/**
 * Builds a fake `electron` module for a `vi.mock` factory, with `app`, `BrowserWindow`, `screen`, `ipcMain` and
 * `powerMonitor`. It replaces the host that an earlier call installed, and `electronHost()` returns the new one.
 *
 * The factory must import this module with `await import(...)`. A factory that names a statically imported binding
 * fails with a `ReferenceError` whenever the module under test is imported first, and import sorting decides that
 * order. A test that needs another export spreads the host and adds it in the same factory.
 *
 * @example
 * vi.mock('electron', async () => (await import('../../libs/electron/testing/electron-host')).createElectronHost({
 *   switches: { 'ozone-platform': 'x11' },
 * }))
 *
 * await setupSomeWindow()
 * const window = electronHost().lastWindow()
 * window.setBounds({ x: 40 })
 * expect(window.setBounds).toHaveBeenCalledOnce()
 */
export function createElectronHost(options: ElectronHostOptions = {}) {
  const host: ElectronHostState = {
    windows: [],
    displays: (options.displays ?? [{}]).map(toDisplay),
    switches: { ...options.switches },
  }
  current = host
  const paths = options.paths ?? {}

  const app = Object.assign(new EventEmitter(), {
    isPackaged: false as boolean,
    isReady: vi.fn(() => true),
    getPath: vi.fn((name: string) => paths[name] ?? `/home/user/${name}`),
    getAppMetrics: vi.fn((): Pick<ProcessMetric, 'pid'>[] => []),
    commandLine: { getSwitchValue: vi.fn((name: string) => host.switches[name] ?? '') },
  })

  const primary = () => host.displays[0]!
  const screen = Object.assign(new EventEmitter(), {
    getAllDisplays: vi.fn(() => host.displays),
    getPrimaryDisplay: vi.fn(primary),
    getDisplayNearestPoint: vi.fn((point: Point) => nearestDisplay(host.displays, point)),
    getDisplayMatching: vi.fn((rect: Rectangle) => {
      const covering = host.displays.reduce((best, display) => overlapArea(display.bounds, rect) > overlapArea(best.bounds, rect) ? display : best)
      if (overlapArea(covering.bounds, rect) > 0)
        return covering
      return nearestDisplay(host.displays, { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 })
    }),
    getCursorScreenPoint: vi.fn((): Point => ({ x: 0, y: 0 })),
  })

  return {
    app,
    BrowserWindow: FakeBrowserWindow,
    screen,
    ipcMain: new EventEmitter(),
    powerMonitor: new EventEmitter(),
  }
}

/**
 * The host that the `electron` mock of the current test file installed: the windows that were constructed, the last
 * one, the displays, and the switch record that `app.commandLine.getSwitchValue` reads at call time.
 */
export function electronHost() {
  const host = installedHost()
  return {
    windows: host.windows,
    lastWindow() {
      const window = host.windows.at(-1)
      if (!window)
        throw new Error('No window was constructed.')
      return window
    },
    displays: host.displays,
    switches: host.switches,
  }
}
