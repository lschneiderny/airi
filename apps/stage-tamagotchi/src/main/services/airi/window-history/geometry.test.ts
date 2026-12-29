import type { LinuxCoordinateBridge } from '../../electron/coordinates'
import type { WindowObservation } from './windows'

import { EventEmitter } from 'node:events'

import { capabilitiesForHost } from '@proj-airi/stage-shared/host-capabilities'
import { app, BrowserWindow, screen } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { encodeWindowHistoryRecord, parseWindowHistoryRecord } from '../../../../shared/window-history/recording'
import { electronHost, FakeBrowserWindow } from '../../../libs/electron/testing/electron-host'
import { Animator } from '../../../windows/shared/animator'
import { registerWindowRole } from '../../../windows/shared/identity'
import { beginWindowMovement, endWindowMovement } from '../../../windows/shared/window-movement'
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

describe('movements', () => {
  const movements = () => decoded().filter(fact => fact.type === 'geometry-changed')
  const at = (x: number, y: number, size = { width: 640, height: 480 }) => ({ size, position: { x, y } })

  it('sums up the steps of a move as its first and last place, and ends it after 250 ms without one', () => {
    useHost('linux-x11')
    const window = open('settings', { x: 100, y: 100, width: 640, height: 480 })
    record()

    for (const x of [73101, 73102, 2100]) {
      window.setPosition(x, 140)
      vi.advanceTimersByTime(200)
    }
    expect(observed).toEqual([])
    vi.advanceTimersByTime(50)
    expect(movements()).toEqual([{
      type: 'geometry-changed',
      window: { id: expect.any(Number), role: 'settings' },
      cause: 'unattributed',
      from: at(100, 100),
      to: at(2100, 140),
      endedBy: 'quiet',
      outcome: 'succeeded',
      durationMs: 650,
      operation: null,
    }])
    expect(JSON.stringify(decoded())).not.toMatch(/7310/)

    window.setBounds({ x: 10, width: 700 })
    vi.advanceTimersByTime(250)
    expect(movements().slice(1)).toMatchObject([{ from: at(2100, 140), to: at(10, 140, { width: 700, height: 480 }) }])
    window.emit('move')
    vi.advanceTimersByTime(250)
    expect(observed).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ends a resize by hand when Electron says so, and keeps a program move apart from a drag by hand', () => {
    useHost('macos')
    const window = open('settings', { x: 100, y: 100, width: 640, height: 480 })
    record()

    for (const width of [660, 680]) {
      window.emit('will-resize')
      window.setSize(width, 480)
      vi.advanceTimersByTime(20)
    }
    window.emit('resized')
    window.setPosition(300, 100)
    vi.advanceTimersByTime(20)
    window.emit('will-move')
    window.setPosition(320, 100)
    vi.advanceTimersByTime(250)
    // A press that moves nothing leaves no record.
    window.emit('will-move')
    vi.advanceTimersByTime(250)

    expect(movements()).toMatchObject([
      { cause: 'resize', from: at(100, 100), to: at(100, 100, { width: 680, height: 480 }), endedBy: 'signal', outcome: 'succeeded', durationMs: 40 },
      { cause: 'unattributed', to: { position: { x: 300 } }, endedBy: 'signal', durationMs: 20 },
      { cause: 'drag', from: { position: { x: 300 } }, to: { position: { x: 320 } }, endedBy: 'quiet', durationMs: 250 },
    ])
  })

  it('follows KWin across displays, and records at once that a position was lost on the way', async () => {
    const kwin = startKwin()
    const rect = { x: 300, y: 620, width: 640, height: 480 }
    const { window, id } = kwin.open('main', rect)
    await settled()
    record()

    // Electron never learns an origin on native Wayland, and what it says is not one.
    window.setPosition(66666, 66666)
    kwin.change(id, { x: 1500, y: 400 })
    vi.advanceTimersByTime(100)
    kwin.change(id, { x: 2000, y: 100 })
    kwin.push([])
    expect(movements()).toMatchObject([{ from: at(300, 620), to: { size: { width: 640, height: 480 }, position: 'unavailable' }, endedBy: 'signal', outcome: 'unverifiable', durationMs: 100 }])

    window.show()
    kwin.push([{ id, pid: 1, keepAbove: false, outputScale: 1, caption: (window as unknown as { getTitle: () => string }).getTitle(), ...rect, x: 2000, y: 100 }])
    await settled()
    vi.advanceTimersByTime(250)
    expect(movements().slice(1)).toMatchObject([{ from: { position: 'unavailable' }, to: at(2000, 100), outcome: 'succeeded' }])
    expect(JSON.stringify(decoded())).not.toMatch(/66666|77777|1500/)
  })

  it('records a resize without a trusted position as unverifiable', () => {
    const window = open('settings', { x: 100, y: 100, width: 640, height: 480 })
    record()
    window.setPosition(66666, 66666)
    vi.advanceTimersByTime(250)
    expect(observed).toEqual([])

    window.setSize(700, 500)
    vi.advanceTimersByTime(250)
    expect(movements()).toMatchObject([{ to: { size: { width: 700, height: 500 }, position: 'unavailable' }, outcome: 'unverifiable' }])
  })

  it('attributes an animation of AIRI from its start to its last frame', async () => {
    // The animation library keeps the clock that it finds at import, so this test runs in real time.
    vi.useRealTimers()
    useHost('linux-x11')
    const window = open('main', { x: 100, y: 100, width: 640, height: 480 })
    const animator = new Animator(window as never)

    await new Promise<void>((resolve) => {
      observations.start((observation) => {
        observed.push(observation)
        resolve()
      })
      animator.windowBoundsAnimateTo({ x: 900, y: 300, width: 700, height: 500 }, { duration: 40 })
    })

    expect(movements()).toMatchObject([{ cause: 'animation', from: at(100, 100), to: at(900, 300, { width: 700, height: 500 }), endedBy: 'signal', outcome: 'succeeded' }])
  })

  it('waits after the end of a drag for the last place that KWin reports', async () => {
    const kwin = startKwin()
    const { window, id } = kwin.open('floating-chat', { x: 300, y: 620, width: 640, height: 480 })
    await settled()
    record()

    beginWindowMovement(window, 'drag')
    kwin.change(id, { x: 350 })
    endWindowMovement(window)
    vi.advanceTimersByTime(40)
    kwin.change(id, { x: 400 })
    expect(observed).toEqual([])
    vi.advanceTimersByTime(250)

    expect(movements()).toMatchObject([{ cause: 'drag', from: at(300, 620), to: at(400, 620), endedBy: 'signal', durationMs: 290 }])
  })

  it('records an unfinished move before its window closes, and nothing after a stop', () => {
    useHost('linux-x11')
    const window = open('settings', { x: 100, y: 100, width: 640, height: 480 })
    const other = open('chat', { x: 100, y: 100, width: 640, height: 480 })
    record()
    window.setPosition(200, 100)
    vi.advanceTimersByTime(30)
    window.close()
    expect(decoded()).toMatchObject([
      { type: 'geometry-changed', to: at(200, 100), outcome: 'cancelled', durationMs: 30 },
      { type: 'window-changed', change: 'closed' },
    ])

    other.setPosition(200, 100)
    observations.stop()
    other.setPosition(300, 100)
    vi.advanceTimersByTime(250)
    expect(observed).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)
  })
})
