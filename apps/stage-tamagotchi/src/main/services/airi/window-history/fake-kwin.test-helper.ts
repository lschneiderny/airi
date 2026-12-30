import type { LinuxCoordinateBridge } from '../../electron/coordinates'

import { EventEmitter } from 'node:events'

import { app } from 'electron'
import { vi } from 'vitest'

import { FakeBrowserWindow } from '../../../libs/electron/testing/electron-host'
import { registerWindowRole } from '../../../windows/shared/identity'
import { reportLinuxDesktop } from '../../electron/host-capabilities'

/** Stands for private text that the compositor knows. No record may hold it. */
export const KWIN_CANARY = 'violet-heron-monitor'

/** Stands for hardware identity, as `KWIN_CANARY` does for private text. No record may hold either. */
export const DISPLAY_ID_CANARY = 90210777

/** What Electron says about the outputs of {@link FakeKwin}. It gets the arrangement wrong. */
export const electronDisplays = [
  { id: DISPLAY_ID_CANARY, label: KWIN_CANARY, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 25, width: 1920, height: 1055 }, scaleFactor: 1 },
  { id: DISPLAY_ID_CANARY + 1, label: KWIN_CANARY, bounds: { x: 1920, y: 0, width: 1280, height: 720 }, workArea: { x: 1920, y: 0, width: 1280, height: 720 }, scaleFactor: 1.5 },
]

type OwnWindow = NonNullable<ReturnType<LinuxCoordinateBridge['ownWindows']>>[number]
type State = Parameters<Parameters<LinuxCoordinateBridge['onState']>[0]>[0]

/** KWin as the bridge reports it. A test pushes what the compositor would. */
export class FakeKwin implements LinuxCoordinateBridge {
  readonly backend = 'kwin'
  readonly #events = new EventEmitter()
  #state: State = 'ready'
  #own: OwnWindow[] | null = []
  #outputs: ReturnType<LinuxCoordinateBridge['outputs']> = [
    { name: KWIN_CANARY, x: 0, y: 500, width: 1920, height: 1080, scale: 1 },
    { name: KWIN_CANARY, x: 1920, y: 0, width: 1280, height: 720, scale: 1.5 },
  ]

  #cursor: ReturnType<LinuxCoordinateBridge['cursor']> = null

  /** How many KWin windows there were. */
  #shown = 0
  readonly #titles = new WeakMap<FakeBrowserWindow, string>()
  readonly #surfaces = new WeakMap<FakeBrowserWindow, string>()

  ready = () => this.#state === 'ready'
  cursor = () => this.#cursor
  cursorAt = () => null
  ownWindows = () => this.#own
  outputs = () => this.#outputs
  onCursor = (listener: Parameters<LinuxCoordinateBridge['onCursor']>[0]) => this.#on('cursor', listener)
  onOwnWindows = (listener: Parameters<LinuxCoordinateBridge['onOwnWindows']>[0]) => this.#on('own', listener)
  onOutputs = (listener: Parameters<LinuxCoordinateBridge['onOutputs']>[0]) => this.#on('outputs', listener)
  onState = (listener: Parameters<LinuxCoordinateBridge['onState']>[0]) => this.#on('state', listener)
  setCursorStreaming = async () => {}
  requestCursor = async () => {}
  setKeepAbove = vi.fn(async (_id: string, _on: boolean) => {})
  placeWindow = vi.fn(async () => {})

  /** Opens an AIRI window that KWin shows at `rect`. Electron reports the size, and an origin that means nothing. */
  open(role: Parameters<typeof registerWindowRole>[1], rect: { x: number, y: number, width: number, height: number }) {
    const window = new FakeBrowserWindow({ x: 77777, y: 77777, width: rect.width, height: rect.height, show: false })
    const id = this.adopt(window, rect)
    app.emit('browser-window-created', {}, window)
    registerWindowRole(window, role)
    window.show()
    return { window, id }
  }

  /**
   * Shows a window that the app opened itself at `rect`. Attach the bridge after it, so that the window is found. After
   * {@link unmap}, KWin shows it again as a new window of its own.
   */
  adopt(window: FakeBrowserWindow, rect: { x: number, y: number, width: number, height: number }): string {
    const id = `{${KWIN_CANARY}-${this.#shown += 1}}`
    this.#surfaces.set(window, id)
    this.push([...this.#own ?? [], { id, pid: 1, keepAbove: false, outputScale: 1, caption: this.#titleOf(window), ...rect }])
    Object.assign(window, {
      getTitle: () => this.#titleOf(window),
      setTitle: (title: string) => {
        this.#titles.set(window, title)
        const surface = this.#surfaces.get(window)
        if (surface)
          this.change(surface, { caption: title })
      },
    })
    return id
  }

  /** Ends the KWin window of a hidden window. Like the real one, KWin goes on listing it until something changes the list. */
  unmap(window: FakeBrowserWindow) {
    this.#surfaces.delete(window)
  }

  change(id: string, change: Partial<OwnWindow>) {
    this.push((this.#own ?? []).map(entry => entry.id === id ? { ...entry, ...change } : entry))
  }

  push(own: OwnWindow[] | null) {
    this.#own = own
    this.#events.emit('own', own)
  }

  moveCursor(point: NonNullable<ReturnType<LinuxCoordinateBridge['cursor']>>) {
    this.#cursor = point
    this.#events.emit('cursor', point)
  }

  /** Changes the outputs, in the order of {@link electronDisplays}. */
  rearrange(outputs: { x: number, y: number, width: number, height: number, scale?: number }[]) {
    this.#outputs = (this.#outputs ?? []).map((output, index) => ({ ...output, ...outputs[index] }))
    this.#events.emit('outputs', this.#outputs)
  }

  /** The order in which the real bridge withdraws its readings. */
  fail() {
    this.push(null)
    this.#outputs = null
    this.#events.emit('outputs', null)
    reportLinuxDesktop({ bridge: 'failed', geometryVerified: false, keepAboveVerified: false })
    this.#state = 'failed'
    this.#events.emit('state', 'failed')
  }

  /** Starts it again after {@link fail}, with the windows and outputs from before. */
  recover(own: OwnWindow[], outputs: NonNullable<ReturnType<LinuxCoordinateBridge['outputs']>>) {
    this.#state = 'ready'
    this.#outputs = outputs
    this.push(own)
    reportLinuxDesktop({ bridge: 'ready' })
    this.#events.emit('state', 'ready')
  }

  #titleOf(window: FakeBrowserWindow): string {
    return this.#titles.get(window) ?? KWIN_CANARY
  }

  #on<Value>(event: string, listener: (value: Value) => void) {
    this.#events.on(event, listener)
    return () => {
      this.#events.off(event, listener)
    }
  }
}
