import type { LinuxCoordinateBridge } from '../../electron/coordinates'
import type { WindowObservation } from './windows'

import { EventEmitter } from 'node:events'

import { capabilitiesForHost } from '@proj-airi/stage-shared/host-capabilities'
import { app, BrowserWindow, screen } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { encodeWindowHistoryRecord, parseWindowHistoryRecord } from '../../../../shared/window-history/recording'
import { electronHost, FakeBrowserWindow } from '../../../libs/electron/testing/electron-host'
import { registerWindowRole } from '../../../windows/shared/identity'
import { attachLinuxCoordinates, requestKeepAbove } from '../../electron/coordinates'
import { getCurrentHostCapabilities, reportLinuxDesktop } from '../../electron/host-capabilities'
import { WindowHistorySession } from './session'
import { WindowObservations } from './windows'

/** Stands for private text and hardware identity. No record may hold it. */
const CANARY = 'violet-heron-monitor'
const DISPLAY_ID_CANARY = 90210777

const electronDisplays = [
  { id: DISPLAY_ID_CANARY, label: CANARY, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 25, width: 1920, height: 1055 }, scaleFactor: 1 },
  { id: DISPLAY_ID_CANARY + 1, label: CANARY, bounds: { x: 1920, y: 0, width: 1280, height: 720 }, workArea: { x: 1920, y: 0, width: 1280, height: 720 }, scaleFactor: 1.5 },
]

vi.mock('electron', async () => (await import('../../../libs/electron/testing/electron-host')).createElectronHost())
// The Linux bridge reports only on Linux, and these tests simulate it on every runner.
vi.mock('node:process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:process')>()
  return { ...actual, default: { ...actual, platform: 'linux' } }
})
vi.mock('@ergosphere-it/electron/main', () => ({ activeBundle: { version: '2026.12.0', releaseId: 7 } }))

type OwnWindow = NonNullable<ReturnType<LinuxCoordinateBridge['ownWindows']>>[number]
type State = Parameters<Parameters<LinuxCoordinateBridge['onState']>[0]>[0]

/** KWin as the bridge reports it. A test pushes what the compositor would. */
class FakeKwin implements LinuxCoordinateBridge {
  readonly backend = 'kwin'
  readonly #events = new EventEmitter()
  #state: State = 'ready'
  #own: OwnWindow[] | null = []
  #outputs: ReturnType<LinuxCoordinateBridge['outputs']> = [
    { name: CANARY, x: 0, y: 500, width: 1920, height: 1080, scale: 1 },
    { name: CANARY, x: 1920, y: 0, width: 1280, height: 720, scale: 1.5 },
  ]

  ready = () => this.#state === 'ready'
  cursor = () => null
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
    const id = `{${CANARY}-${window.id}}`
    let caption = CANARY
    this.push([...this.#own ?? [], { id, pid: 1, keepAbove: false, outputScale: 1, caption, ...rect }])
    Object.assign(window, {
      getTitle: () => caption,
      setTitle: (title: string) => {
        caption = title
        this.change(id, { caption })
      },
    })
    app.emit('browser-window-created', {}, window)
    registerWindowRole(window, role)
    window.show()
    return { window, id }
  }

  change(id: string, change: Partial<OwnWindow>) {
    this.push((this.#own ?? []).map(entry => entry.id === id ? { ...entry, ...change } : entry))
  }

  push(own: OwnWindow[] | null) {
    this.#own = own
    this.#events.emit('own', own)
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

  #on<Value>(event: string, listener: (value: Value) => void) {
    this.#events.on(event, listener)
    return () => {
      this.#events.off(event, listener)
    }
  }
}

let observations: WindowObservations
let observed: WindowObservation[]
let detach: (() => void) | undefined

function record() {
  observations.start(observation => observed.push(observation))
}

function useHost(host: 'linux-x11' | 'macos') {
  Object.assign(getCurrentHostCapabilities(), capabilitiesForHost(host))
}

function startKwin() {
  const kwin = new FakeKwin()
  reportLinuxDesktop({ backend: 'kwin', bridge: 'ready' })
  detach = attachLinuxCoordinates(kwin)
  return kwin
}

function open(role: Parameters<typeof registerWindowRole>[1], bounds: ConstructorParameters<typeof FakeBrowserWindow>[0]) {
  const window = new FakeBrowserWindow(bounds)
  app.emit('browser-window-created', {}, window)
  registerWindowRole(window, role)
  return window
}

/** Every observation as a reader of the file gets it, without the fields that each record has. */
function decoded() {
  return observed.map((observation, index) => {
    const { seq: _seq, at: _at, elapsedMs: _elapsedMs, ...facts } = parseWindowHistoryRecord(JSON.parse(encodeWindowHistoryRecord({ ...observation, seq: index + 1 })))!
    return facts
  })
}

function snapshot() {
  const record = parseWindowHistoryRecord(JSON.parse(encodeWindowHistoryRecord({ type: 'baseline', seq: 1, ...observations.snapshot() })))
  if (record?.type !== 'baseline')
    throw new Error('The snapshot did not decode as a baseline.')
  return record
}

/** Lets a finished compositor handshake or request reach its owner. */
const settled = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-28T09:00:00.000Z') })
  vi.stubEnv('WAYLAND_DISPLAY', 'wayland-0')
  vi.stubEnv('XDG_SESSION_TYPE', 'wayland')
  getCurrentHostCapabilities()
  reportLinuxDesktop({ backend: 'none', bridge: 'starting', geometryVerified: false, cursorVerified: false, keepAboveVerified: false })
  electronHost().displays.splice(0, Infinity, ...electronDisplays as never[])
  observed = []
  observations = new WindowObservations(new WindowHistorySession({ stageMode: 'window' }))
})

afterEach(() => {
  observations.stop()
  for (const window of BrowserWindow.getAllWindows())
    window.close()
  detach?.()
  detach = undefined
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('what a snapshot says about places', () => {
  it('gives trusted positions and displays session numbers only', () => {
    useHost('linux-x11')
    open('settings', { x: 2000, y: 40, width: 640, height: 480 })

    const { windows, displays } = snapshot()
    expect(windows).toMatchObject([{ role: 'settings', size: { width: 640, height: 480 }, position: { x: 2000, y: 40 } }])
    expect(displays).toEqual([
      { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 25, width: 1920, height: 1055 }, scale: 1 },
      { id: 2, bounds: { x: 1920, y: 0, width: 1280, height: 720 }, workArea: { x: 1920, y: 0, width: 1280, height: 720 }, scale: 1.5 },
    ])
    expect(JSON.stringify([windows, displays])).not.toMatch(new RegExp(`${CANARY}|${DISPLAY_ID_CANARY}`))
  })

  it('keeps the size and withholds the position and the displays while the host hides origins', () => {
    open('settings', { x: 2000, y: 40, width: 640, height: 480 })

    expect(snapshot()).toMatchObject({
      windows: [{ size: { width: 640, height: 480 }, position: 'unavailable', alwaysOnTop: 'unavailable' }],
      displays: 'unavailable',
    })
  })

  it('takes places from KWin once a window proved its identity, and leaves out the work area that only Electron claims', async () => {
    const kwin = startKwin()
    kwin.open('main', { x: 300, y: 620, width: 640, height: 480 })
    expect(snapshot().windows).toMatchObject([{ size: { width: 640, height: 480 }, position: 'unavailable' }])
    await settled()

    const bound = snapshot()
    expect(bound.windows).toMatchObject([{ size: { width: 640, height: 480 }, position: { x: 300, y: 620 } }])
    expect(bound.displays).toEqual([
      { id: 1, bounds: { x: 0, y: 500, width: 1920, height: 1080 }, workArea: 'unavailable', scale: 1 },
      { id: 2, bounds: { x: 1920, y: 0, width: 1280, height: 720 }, workArea: 'unavailable', scale: 1.5 },
    ])

    kwin.fail()
    expect(snapshot()).toMatchObject({ windows: [{ position: 'unavailable' }], displays: 'unavailable' })
  })
})

it('records the displays when they change, with the same number for a display that stays', () => {
  useHost('macos')
  record()
  screen.emit('display-metrics-changed')
  expect(observed).toEqual([])

  electronHost().displays.shift()
  screen.emit('display-removed')
  screen.emit('display-metrics-changed')
  expect(decoded()).toEqual([{ type: 'displays-changed', displays: [expect.objectContaining({ id: 2, scale: 1.5 })] }])

  observations.stop()
  screen.emit('display-added')
  expect(observed).toHaveLength(1)
  expect(screen.eventNames()).toEqual([])
})

it('records a pin on native Wayland only when KWin shows it for that window', async () => {
  const kwin = startKwin()
  const { window, id } = kwin.open('main', { x: 300, y: 620, width: 640, height: 480 })
  const other = kwin.open('chat', { x: 900, y: 620, width: 400, height: 300 })
  await settled()
  record()
  const pins = () => decoded().filter(fact => fact.type === 'window-changed').map(({ window, change }) => `${window.role} ${change}`)

  // Electron repeats the request at once, before KWin did anything.
  window.setAlwaysOnTop(true)
  window.emit('always-on-top-changed', {}, true)
  requestKeepAbove(window, true)
  await settled()
  expect(pins()).toEqual([])
  expect(snapshot().windows).toMatchObject([{ alwaysOnTop: 'unavailable' }, { alwaysOnTop: 'unavailable' }])

  kwin.change(id, { keepAbove: true })
  expect(pins()).toEqual(['main always-on-top-enabled', 'chat always-on-top-disabled'])
  expect(snapshot().windows).toMatchObject([{ alwaysOnTop: true }, { alwaysOnTop: false }])

  // The user pins the other window in KWin's own menu. AIRI did not ask for it.
  kwin.change(other.id, { keepAbove: true })
  expect(pins().slice(2)).toEqual(['chat always-on-top-enabled'])

  kwin.fail()
  expect(snapshot().windows).toMatchObject([{ alwaysOnTop: 'unavailable' }, { alwaysOnTop: 'unavailable' }])
  expect(pins()).toHaveLength(3)
  expect(JSON.stringify(decoded())).not.toMatch(new RegExp(`${CANARY}|77777|kwin`))
})
