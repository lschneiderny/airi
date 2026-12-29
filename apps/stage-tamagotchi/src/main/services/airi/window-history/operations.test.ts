import type { WindowObservation } from './windows'

import { capabilitiesForHost } from '@proj-airi/stage-shared/host-capabilities'
import { app, BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { encodeWindowHistoryRecord, parseWindowHistoryRecord } from '../../../../shared/window-history/recording'
import { electronHost, FakeBrowserWindow } from '../../../libs/electron/testing/electron-host'
import { registerWindowRole } from '../../../windows/shared/identity'
import { requestPin } from '../../../windows/shared/pin'
import { requestPlacement } from '../../../windows/shared/placement'
import { attachLinuxCoordinates } from '../../electron/coordinates'
import { getCurrentHostCapabilities, reportLinuxDesktop } from '../../electron/host-capabilities'
import { electronDisplays, FakeKwin, KWIN_CANARY } from './fake-kwin.test-helper'
import { WindowHistorySession } from './session'
import { WindowObservations } from './windows'

vi.mock('electron', async () => (await import('../../../libs/electron/testing/electron-host')).createElectronHost())
// The Linux bridge reports only on Linux, and these tests simulate it on every runner.
vi.mock('node:process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:process')>()
  return { ...actual, default: { ...actual, platform: 'linux' } }
})
vi.mock('@ergosphere-it/electron/main', () => ({ activeBundle: { version: '2026.12.0', releaseId: 7 } }))

const home = { x: 100, y: 100, width: 640, height: 480 }
const away = { x: 900, y: 300, width: 700, height: 500 }

let observations: WindowObservations
let observed: WindowObservation[]
let detach: (() => void) | undefined

function record() {
  observations.start(observation => observed.push(observation))
}

function useHost(host: 'linux-x11' | 'macos' | 'linux-wayland') {
  Object.assign(getCurrentHostCapabilities(), capabilitiesForHost(host))
}

/** Lets a finished compositor handshake or request reach its owner. */
const settled = () => vi.advanceTimersByTimeAsync(0)

async function openInKwin(role: Parameters<FakeKwin['open']>[0], rect = home) {
  const kwin = new FakeKwin()
  reportLinuxDesktop({ backend: 'kwin', bridge: 'ready' })
  detach = attachLinuxCoordinates(kwin)
  const opened = kwin.open(role, rect)
  await settled()
  return { kwin, ...opened }
}

function open(role: Parameters<typeof registerWindowRole>[1], bounds = home) {
  const window = new FakeBrowserWindow(bounds)
  app.emit('browser-window-created', {}, window)
  registerWindowRole(window, role)
  return window
}

/** Every observation as a reader of the file gets it. */
function decoded() {
  return observed.map((observation, index) => parseWindowHistoryRecord(JSON.parse(encodeWindowHistoryRecord({ ...observation, seq: index + 1 })))!)
}

interface Short {
  asked?: number
  ended?: number
  moved?: number | null
  [fact: string]: unknown
}

/** The operations in short, numbered from 1, because the numbers count on through the session. */
function operations(): Short[] {
  const numbers = new Map<number, number>()
  const short = (operation: number) => numbers.get(operation) ?? numbers.set(operation, numbers.size + 1).size
  return decoded().flatMap((fact): Short[] => {
    if (fact.type === 'operation-requested')
      return [{ asked: short(fact.operation), action: fact.action, target: fact.target }]
    if (fact.type === 'operation-finished')
      return [{ ended: short(fact.operation), action: fact.action, outcome: fact.outcome, observed: fact.observed, durationMs: fact.durationMs }]
    if (fact.type === 'geometry-changed')
      return [{ moved: fact.operation === null ? null : short(fact.operation), outcome: fact.outcome, to: fact.to.position }]
    return []
  })
}

const bounds = (rect: typeof home) => ({ property: 'bounds', ...rect })
const pinned = (enabled: boolean) => ({ property: 'always-on-top', enabled })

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

describe('a placement', () => {
  it('succeeds once the window reads back where AIRI asked for it, and names the movement that it caused', () => {
    useHost('linux-x11')
    const window = open('settings')
    record()

    requestPlacement(window, away)
    window.setPosition(5, 5)
    vi.advanceTimersByTime(1000)

    expect(operations()).toEqual([
      { asked: 1, action: 'place', target: bounds(away) },
      { ended: 1, action: 'place', outcome: 'succeeded', observed: bounds(away), durationMs: 0 },
      { moved: 1, outcome: 'succeeded', to: { x: 900, y: 300 } },
      // Something else moved the window right after, within the quiet time of the first movement.
      { moved: null, outcome: 'succeeded', to: { x: 5, y: 5 } },
    ])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('is no success when KWin only accepts the request, and one when KWin shows the window there', async () => {
    const { kwin, window, id } = await openInKwin('main')
    record()

    requestPlacement(window, away)
    await vi.advanceTimersByTimeAsync(999)
    expect(kwin.placeWindow).toHaveBeenCalledOnce()
    expect(operations()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    kwin.change(id, away)
    expect(operations()).toEqual([
      { asked: 1, action: 'place', target: bounds(away) },
      { ended: 1, action: 'place', outcome: 'timed-out', observed: bounds(home), durationMs: 1000 },
    ])

    requestPlacement(window, home)
    await vi.advanceTimersByTimeAsync(40)
    kwin.change(id, home)
    expect(operations().filter(fact => 'ended' in fact).slice(1)).toEqual([
      { ended: 2, action: 'place', outcome: 'succeeded', observed: bounds(home), durationMs: 40 },
    ])
  })

  it('fails when KWin refuses it, without the error', async () => {
    const { kwin, window } = await openInKwin('main')
    record()
    kwin.placeWindow.mockRejectedValueOnce(new Error(KWIN_CANARY))

    requestPlacement(window, away)
    await settled()
    await vi.advanceTimersByTimeAsync(1000)

    expect(operations()).toEqual([
      { asked: 1, action: 'place', target: bounds(away) },
      { ended: 1, action: 'place', outcome: 'failed', observed: bounds(home), durationMs: 0 },
    ])
    expect(JSON.stringify(decoded())).not.toMatch(new RegExp(KWIN_CANARY))
  })

  it('gives way to a newer one, whose outcome a late answer to the older one does not touch', async () => {
    const { kwin, window, id } = await openInKwin('main')
    record()
    const older = Promise.withResolvers<void>()
    kwin.placeWindow.mockReturnValueOnce(older.promise)

    requestPlacement(window, away)
    await vi.advanceTimersByTimeAsync(30)
    // Back to where KWin still shows the window. The older request can still move it away.
    requestPlacement(window, home)
    await settled()
    expect(operations()).toEqual([
      { asked: 1, action: 'place', target: bounds(away) },
      { ended: 1, action: 'place', outcome: 'superseded', observed: bounds(home), durationMs: 30 },
      { asked: 2, action: 'place', target: bounds(home) },
    ])

    kwin.change(id, away)
    older.reject(new Error(KWIN_CANARY))
    await settled()
    kwin.change(id, home)
    expect(operations().filter(fact => 'ended' in fact).slice(1)).toEqual([
      { ended: 2, action: 'place', outcome: 'succeeded', observed: bounds(home), durationMs: 0 },
    ])
  })

  it('takes a size alone from Electron, also where KWin places the window', async () => {
    const { kwin, window, id } = await openInKwin('devtools')
    record()

    requestPlacement(window, { width: 700 })
    expect(operations()).toEqual([{ asked: 1, action: 'resize', target: { property: 'size', width: 700, height: 480 } }])
    kwin.change(id, { width: 700 })

    expect(operations().at(1)).toMatchObject({ ended: 1, outcome: 'succeeded', observed: { property: 'size', width: 700, height: 480 } })
    expect(kwin.placeWindow).not.toHaveBeenCalled()
  })

  it('is unverifiable where nobody can vouch for a position, and never shows the one that Electron makes up', async () => {
    useHost('linux-wayland')
    const window = open('settings')
    record()

    requestPlacement(window, away)
    await vi.advanceTimersByTimeAsync(1000)

    expect(operations().slice(0, 1)).toEqual([{ asked: 1, action: 'place', target: bounds(away) }])
    expect(operations().at(-1)).toEqual({ ended: 1, action: 'place', outcome: 'unverifiable', observed: { property: 'size', width: 700, height: 500 }, durationMs: 1000 })
  })

  it('is cancelled when its window closes or a clear cuts it, and leaves nothing behind after a stop', async () => {
    const { kwin, window } = await openInKwin('main')
    const other = kwin.open('chat', home)
    await settled()
    record()
    const answers = [Promise.withResolvers<void>(), Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    for (const { promise } of answers)
      kwin.placeWindow.mockReturnValueOnce(promise)

    requestPlacement(window, away)
    window.close()
    requestPlacement(other.window, away)
    await vi.advanceTimersByTimeAsync(10)
    observations.cutMovements()
    expect(operations()).toEqual([
      { asked: 1, action: 'place', target: bounds(away) },
      { ended: 1, action: 'place', outcome: 'cancelled', observed: 'unavailable', durationMs: 0 },
      { asked: 2, action: 'place', target: bounds(away) },
      { ended: 2, action: 'place', outcome: 'cancelled', observed: bounds(home), durationMs: 10 },
    ])

    const count = observed.length
    for (const { resolve } of answers)
      resolve()
    await vi.advanceTimersByTimeAsync(1000)
    expect(observed).toHaveLength(count)

    requestPlacement(other.window, away)
    observations.stop()
    kwin.change(other.id, away)
    await vi.advanceTimersByTimeAsync(1000)
    expect(observed.slice(count).map(({ type }) => type)).toEqual(['operation-requested'])

    record()
    requestPlacement(other.window, { x: Number.NaN, y: 0, width: 1, height: 1 })
    expect(observed).toHaveLength(count + 1)
  })
})

describe('a pin', () => {
  it('succeeds only when KWin shows it for that window, and does not disturb a placement', async () => {
    const { kwin, window, id } = await openInKwin('main')
    record()

    requestPlacement(window, away)
    requestPin(window, true, () => window.setAlwaysOnTop(true))
    window.emit('always-on-top-changed', {}, true)
    await vi.advanceTimersByTimeAsync(20)
    expect(operations().filter(fact => 'ended' in fact)).toEqual([])
    kwin.change(id, { keepAbove: true })
    kwin.change(id, away)

    expect(operations().filter(fact => !('moved' in fact))).toEqual([
      { asked: 1, action: 'place', target: bounds(away) },
      { asked: 2, action: 'pin', target: pinned(true) },
      { ended: 2, action: 'pin', outcome: 'succeeded', observed: pinned(true), durationMs: 20 },
      { ended: 1, action: 'place', outcome: 'succeeded', observed: bounds(away), durationMs: 20 },
    ])
  })

  it('takes Electron\'s word on macOS, and nobody\'s on Wayland without KWin', async () => {
    useHost('macos')
    const window = open('caption')
    record()
    requestPin(window, true, () => window.setAlwaysOnTop(true))
    useHost('linux-wayland')
    requestPin(window, false, () => window.setAlwaysOnTop(false))
    await vi.advanceTimersByTimeAsync(1000)

    expect(operations().filter(fact => 'ended' in fact)).toEqual([
      { ended: 1, action: 'pin', outcome: 'succeeded', observed: pinned(true), durationMs: 0 },
      { ended: 2, action: 'pin', outcome: 'unverifiable', observed: 'unavailable', durationMs: 1000 },
    ])
  })

  it('fails when Electron throws, and the caller still gets the error', () => {
    useHost('macos')
    const window = open('caption')
    record()
    const refuse = () => {
      throw new Error(KWIN_CANARY)
    }

    expect(() => requestPin(window, true, refuse)).toThrow(KWIN_CANARY)
    expect(operations().at(-1)).toMatchObject({ outcome: 'failed', observed: pinned(false) })
  })
})
