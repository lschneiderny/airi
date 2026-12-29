import type { HostId, LinuxDesktopFacts } from '@proj-airi/stage-shared/host-capabilities'

import type { ElectronGodotStageStatus } from '../../../../shared/eventa'
import type { WindowRole } from '../../../../shared/window-history/recording'
import type { ExternalStageSource, WindowObservation } from './windows'

import { capabilitiesForHost } from '@proj-airi/stage-shared/host-capabilities'
import { app, BrowserWindow } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { encodeWindowHistoryRecord, parseWindowHistoryRecord } from '../../../../shared/window-history/recording'
import { load as loadPage } from '../../../libs/electron/location'
import { FakeBrowserWindow } from '../../../libs/electron/testing/electron-host'
import { registerWindowRole } from '../../../windows/shared/identity'
import { getCurrentHostCapabilities } from '../../electron/host-capabilities'
import { WindowHistorySession } from './session'
import { WindowObservations } from './windows'

const mocks = vi.hoisted(() => ({ host: 'linux-x11' as HostId, desktop: undefined as LinuxDesktopFacts | undefined }))

vi.mock('electron', async () => (await import('../../../libs/electron/testing/electron-host')).createElectronHost())
vi.mock('../../electron/host-capabilities', () => ({
  getCurrentHostCapabilities: () => capabilitiesForHost(mocks.host, mocks.desktop),
  onHostCapabilitiesChange: () => () => {},
}))
vi.mock('@ergosphere-it/electron/main', () => ({ activeBundle: { version: '2026.12.0', releaseId: 7 } }))

/** Stands for any private text. No record may hold it. */
const CANARY = 'violet-heron-ledger'

/** KWin with a proven way to keep a window above, which makes `alwaysOnTop` live although Electron cannot read it back. */
const kwinKeepsAbove: LinuxDesktopFacts = {
  backend: 'kwin',
  bridge: 'ready',
  foregroundVerified: true,
  cursorVerified: true,
  geometryVerified: true,
  keepAboveVerified: true,
  lockSource: null,
  portalShortcuts: 'absent',
  bridgeFailure: null,
  clickThroughToggle: false,
  systemAudioVerified: false,
}

/** What an open window reports after a load, apart from its identity. */
const openWindow = {
  visible: true,
  focused: false,
  minimized: false,
  maximized: false,
  fullscreen: false,
  alwaysOnTop: false,
  responsive: 'unavailable',
  load: 'unavailable',
  size: { width: 800, height: 600 },
  position: { x: 0, y: 0 },
  destination: 'unavailable',
  dialogs: 'unavailable',
}

let observations: WindowObservations
let observed: WindowObservation[]

/** Constructs a window as Electron does: the app hears of it before the constructor returns, and so before its role. */
function construct(options?: ConstructorParameters<typeof FakeBrowserWindow>[0]): FakeBrowserWindow {
  const window = new FakeBrowserWindow(options)
  app.emit('browser-window-created', {}, window)
  return window
}

function open(role: Exclude<WindowRole, 'unknown'>, options?: ConstructorParameters<typeof FakeBrowserWindow>[0]): FakeBrowserWindow {
  const window = construct(options)
  registerWindowRole(window, role)
  return window
}

/** Every observation as a reader of the file gets it, without the fields that each record has. */
function decoded(): unknown[] {
  return observed.map((observation, index) => {
    const record = parseWindowHistoryRecord(JSON.parse(encodeWindowHistoryRecord({ ...observation, seq: index + 1 })))!
    const { seq: _seq, at: _at, elapsedMs: _elapsedMs, ...facts } = record
    return facts
  })
}

/** The snapshot as the baseline of a segment gives it to a reader. */
function decodedSnapshot() {
  const record = parseWindowHistoryRecord(JSON.parse(encodeWindowHistoryRecord({ type: 'baseline', seq: 1, ...observations.snapshot() })))
  if (record?.type !== 'baseline')
    throw new Error('The snapshot did not decode as a baseline.')
  return record
}

/** A Godot stage that repeats its current status to a new subscriber during the `subscribe` call, as the real one does. */
function fakeExternalStage() {
  const listeners = new Set<(status: ElectronGodotStageStatus) => void>()
  let status: ElectronGodotStageStatus = { state: 'stopped', pid: null, updatedAt: 1 }
  const publish = (state: ElectronGodotStageStatus['state']) => {
    status = { state, pid: 40404, lastError: CANARY, updatedAt: 2 }
    for (const listener of listeners)
      listener(status)
  }
  const stage: ExternalStageSource = {
    getStatus: () => status,
    subscribe(callback) {
      listeners.add(callback)
      callback(status)
      return () => listeners.delete(callback)
    },
  }
  return { stage, listeners, publish }
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-28T09:00:00.000Z') })
  mocks.host = 'linux-x11'
  mocks.desktop = undefined
  observed = []
  observations = new WindowObservations(new WindowHistorySession({ stageMode: 'window' }))
})

afterEach(() => {
  observations.stop()
  for (const window of BrowserWindow.getAllWindows())
    window.close()
  vi.useRealTimers()
})

it('names a window whose creation arrives before its role, and tells it from the next window with the same role', () => {
  observations.start(observation => observed.push(observation))

  const first = open('widget')
  first.close()
  const second = open('widget')
  second.focus()

  const [created] = observed
  const id = created?.type === 'window-created' ? created.window.id : 0
  expect(decoded()).toEqual([
    { type: 'window-created', window: { ...openWindow, id, role: 'widget' } },
    { type: 'window-changed', window: { id, role: 'widget' }, change: 'closed' },
    { type: 'window-created', window: { ...openWindow, id: id + 1, role: 'widget' } },
    { type: 'window-changed', window: { id: id + 1, role: 'widget' }, change: 'focused' },
  ])
})

it('listens to nothing while off, and still describes the open windows for a marker', () => {
  const chat = open('floating-chat')
  const unregistered = construct({ show: false })
  chat.focus()
  chat.maximized = true

  expect(app.listenerCount('browser-window-created')).toBe(0)
  expect(chat.eventNames()).toEqual([])
  expect(chat.webContents.eventNames()).toEqual([])
  expect(decodedSnapshot()).toMatchObject({
    windows: [
      { ...openWindow, id: expect.any(Number), role: 'floating-chat', focused: true, maximized: true },
      { ...openWindow, id: expect.any(Number), role: 'unknown', visible: false },
    ],
    displays: [{ id: 1, scale: 1 }],
    externalStage: 'unavailable',
  })

  observations.start(observation => observed.push(observation))
  chat.hide()
  observations.stop()
  chat.show()
  unregistered.close()

  expect(decoded()).toMatchObject([{ change: 'hidden' }])
  expect(app.listenerCount('browser-window-created')).toBe(0)
  expect(chat.eventNames().filter(name => name !== 'closed')).toEqual([])
  expect(chat.webContents.eventNames()).toEqual([])
})

it('records a window that no constructor registered as unknown, and leaves it out of a snapshot until then', async () => {
  observations.start(observation => observed.push(observation))
  construct()

  expect(decodedSnapshot().windows).toEqual([])
  await vi.runAllTimersAsync()

  expect(decoded()).toMatchObject([{ type: 'window-created', window: { role: 'unknown' } }])
  expect(decodedSnapshot().windows).toHaveLength(1)
})

it('records each state change of a window with the time at which it happened', () => {
  observations.start(observation => observed.push(observation))
  const window = open('main', { show: false })
  observed.length = 0

  vi.advanceTimersByTime(1500)
  const before = performance.now()
  window.show()
  window.emit('blur')
  window.minimize()
  window.restore()
  window.emit('maximize')
  window.emit('unmaximize')
  window.emit('enter-full-screen')
  window.emit('leave-full-screen')
  window.alwaysOnTop = true
  window.emit('always-on-top-changed', {}, true)
  window.alwaysOnTop = false
  window.emit('always-on-top-changed', {}, false)
  window.emit('unresponsive')
  expect(decodedSnapshot().windows).toMatchObject([{ responsive: false }])
  window.emit('responsive')
  expect(decodedSnapshot().windows).toMatchObject([{ responsive: true }])

  expect(observed[0]).toMatchObject({ at: '2026-12-28T09:00:01.500Z', elapsedMs: before })
  expect(decoded().map(fact => (fact as { change: string }).change)).toEqual([
    'shown',
    'blurred',
    'minimized',
    'restored',
    'maximized',
    'unmaximized',
    'fullscreen-entered',
    'fullscreen-left',
    'always-on-top-enabled',
    'always-on-top-disabled',
    'unresponsive',
    'responsive',
  ])
})

it('records how each load of the page ended, and nothing about a frame inside it', () => {
  observations.start(observation => observed.push(observation))
  const { webContents } = open('settings')
  observed.length = 0
  const startLoad = (changes = {}) => webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, ...changes })
  const load = () => decodedSnapshot().windows[0]?.load

  startLoad({ isMainFrame: false })
  startLoad({ isSameDocument: true })
  webContents.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', 'https://example.com/', false)
  expect(observed).toEqual([])

  startLoad()
  expect(load()).toBe('loading')
  webContents.emit('did-finish-load')
  expect(load()).toBe('loaded')

  startLoad()
  webContents.emit('did-fail-provisional-load', {}, -102, 'ERR_CONNECTION_REFUSED', 'https://example.com/', true)
  webContents.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', 'https://example.com/', true)
  // Chromium then finishes loading its own error page.
  webContents.emit('did-finish-load')
  expect(load()).toBe('failed')

  startLoad()
  webContents.emit('did-fail-provisional-load', {}, -3, 'ERR_ABORTED', 'https://example.com/', true)
  expect(load()).toBe('unavailable')

  webContents.emit('render-process-gone', {}, { reason: 'oom', exitCode: 5 })
  expect(decodedSnapshot().windows).toMatchObject([{ load: 'crashed', responsive: 'unavailable' }])
  webContents.emit('render-process-gone', {}, { reason: 'a reason of a later Electron', exitCode: 5 })

  expect(decoded()).toMatchObject([
    { change: 'load-started' },
    { type: 'window-loaded', outcome: 'succeeded' },
    { change: 'load-started' },
    { type: 'window-loaded', outcome: 'failed' },
    { change: 'load-started' },
    { type: 'window-loaded', outcome: 'cancelled' },
    { type: 'window-crashed', reason: 'oom' },
    { type: 'window-crashed', reason: 'other' },
  ])
})

it.each([
  { first: 'succeeded', error: undefined },
  { first: 'failed', error: Object.assign(new Error('load failed'), { code: 'ERR_CONNECTION_REFUSED', errno: -102 }) },
])('records a reload after the first load of a window $first', async ({ first, error }) => {
  observations.start(observation => observed.push(observation))
  const window = open('settings')
  const { webContents } = window
  observed.length = 0
  const navigate = () => webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  Object.assign(window, {
    loadURL: async () => {
      navigate()
      if (error) {
        webContents.emit('did-fail-load', {}, error.errno, error.code, 'https://example.com/', true)
        throw error
      }
      webContents.emit('did-finish-load')
    },
  })

  // Every window of AIRI loads its page this way, while the history already observes it.
  await Promise.allSettled([loadPage(window as never, 'https://example.com/')])
  navigate()
  webContents.emit('did-finish-load')

  expect(decoded()).toMatchObject([
    { change: 'load-started' },
    { type: 'window-loaded', outcome: first },
    { change: 'load-started' },
    { type: 'window-loaded', outcome: 'succeeded' },
  ])
  expect(window.listenerCount('close')).toBe(0)
})

it('stops reporting a cancelled load as loading once loading stops, unless another load replaced it', () => {
  observations.start(observation => observed.push(observation))
  const { webContents } = open('settings')
  const load = () => decodedSnapshot().windows[0]?.load
  const start = () => {
    webContents.isLoadingMainFrame.mockReturnValue(true)
    webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  }
  const cancel = () => webContents.emit('did-fail-provisional-load', {}, -3, 'ERR_ABORTED', 'https://example.com/', true)
  const stop = () => {
    webContents.isLoadingMainFrame.mockReturnValue(false)
    webContents.emit('did-stop-loading')
  }

  start()
  cancel()
  expect(load()).toBe('loading')
  stop()
  expect(load()).toBe('unavailable')

  start()
  start()
  cancel()
  webContents.emit('did-stop-loading')
  expect(load()).toBe('loading')
  webContents.emit('did-finish-load')
  stop()
  expect(load()).toBe('loaded')

  start()
  webContents.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', 'https://example.com/', true)
  stop()
  expect(load()).toBe('failed')

  start()
  webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 5 })
  stop()
  expect(load()).toBe('crashed')
})

it('does not claim on native Wayland what the compositor keeps to itself, also when AIRI can keep a window above', () => {
  mocks.host = 'linux-wayland'
  mocks.desktop = kwinKeepsAbove
  expect(getCurrentHostCapabilities().signals.alwaysOnTop).toEqual({ kind: 'live' })
  observations.start(observation => observed.push(observation))
  const window = open('main', { alwaysOnTop: true })
  window.minimize()
  window.restore()
  window.emit('always-on-top-changed', {}, true)
  window.focus()

  expect(decoded()).toMatchObject([
    { type: 'window-created', window: { minimized: 'unavailable', alwaysOnTop: 'unavailable' } },
    { change: 'focused' },
  ])
})

it('follows only the coarse state of the external stage, from before or after it exists', () => {
  const { stage, listeners, publish } = fakeExternalStage()

  observations.start(observation => observed.push(observation))
  observations.attachExternalStage(stage)
  publish('starting')
  publish('starting')
  publish('error')

  expect(decodedSnapshot().externalStage).toBe('failed')
  expect(decoded()).toEqual(['stopped', 'starting', 'failed'].map(state => ({ type: 'external-stage-changed', state })))

  observations.stop()
  expect(listeners.size).toBe(0)

  observed.length = 0
  observations.start(observation => observed.push(observation))
  expect(observed).toEqual([])
  publish('stopped')
  expect(decoded()).toEqual([{ type: 'external-stage-changed', state: 'stopped' }])
})

it('leaves no listener on the external stage when the first state stops the recording', () => {
  const { stage, listeners, publish } = fakeExternalStage()
  const stopped: WindowObservation[] = []
  observations.start((observation) => {
    stopped.push(observation)
    observations.stop()
  })
  observations.attachExternalStage(stage)
  expect(stopped).toMatchObject([{ type: 'external-stage-changed', state: 'stopped' }])
  expect(listeners.size).toBe(0)

  observations.start(observation => observed.push(observation))
  publish('starting')
  expect(decoded()).toEqual([{ type: 'external-stage-changed', state: 'starting' }])
})

it('keeps private content out of every record', () => {
  const privateWindow = () => {
    const window = open('widget', { title: `${CANARY} title` })
    const title = { getTitle: () => `${CANARY} title`, widgetId: `${CANARY}-widget` }
    const contents = { getURL: () => `https://example.com/${CANARY}?id=${CANARY}`, getOSProcessId: () => 40404 }
    Object.assign(window, title)
    Object.assign(window.webContents, contents)
    return { window, held: () => JSON.stringify([title.getTitle(), contents.getURL(), contents.getOSProcessId()]) }
  }
  privateWindow()
  observations.start(observation => observed.push(observation))
  const { window, held } = privateWindow()
  const { webContents } = window
  webContents.emit('did-start-navigation', { url: `https://example.com/${CANARY}`, isMainFrame: true, isSameDocument: false }, `https://example.com/${CANARY}`)
  webContents.emit('did-fail-load', {}, -102, `${CANARY} refused`, `https://example.com/${CANARY}`, true)
  webContents.emit('render-process-gone', {}, { reason: CANARY, exitCode: 40404 })
  window.emit('blur', { relatedTarget: CANARY, foregroundWindow: CANARY })
  window.emit('page-title-updated', {}, CANARY)
  webContents.emit('console-message', { message: CANARY })
  webContents.emit('before-input-event', {}, { key: CANARY })

  const written = JSON.stringify([decoded(), decodedSnapshot()])
  expect(observed.length).toBeGreaterThan(4)
  expect(JSON.stringify(webContents.eventNames())).not.toMatch(/console|input|title/)
  // Positive control: the window did hold each value that the search below misses.
  for (const value of [CANARY, '40404']) {
    expect(held()).toContain(value)
    expect(written).not.toContain(value)
  }
})
