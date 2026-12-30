import type { WindowOperation, WindowOperationRequest } from '../../../windows/shared/window-operation'

import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'

import { capabilitiesForHost } from '@proj-airi/stage-shared/host-capabilities'
import { app, BrowserWindow, screen } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { electronHost, FakeBrowserWindow } from '../../../libs/electron/testing/electron-host'
import { registerWindowRole } from '../../../windows/shared/identity'
import { requestPin } from '../../../windows/shared/pin'
import { placeWindow, requestPlacement, requestSize } from '../../../windows/shared/placement'
import { resizeWindowByDelta } from '../../../windows/shared/window'
import { beginWindowOperation } from '../../../windows/shared/window-operation'
import { defaultStageConfig } from '../../../windows/stage/config'
import { bindStageWindowToDisplay } from '../../../windows/stage/displays'
import { acceptCurrentPlace, attachLinuxCoordinates, onCompositorWindowRect, placeOwnWindow, readDisplays, readPrimaryDisplay, readWindowRect, recordPointerSample, requestKeepAbove, setSizeBeforePlacement } from '../../electron/coordinates'
import { getCurrentHostCapabilities, reportLinuxDesktop } from '../../electron/host-capabilities'
import { DISPLAY_ID_CANARY, electronDisplays, FakeKwin, KWIN_CANARY } from './fake-kwin.test-helper'
import { afterBusy, RecordedHistory } from './recorded-history.test-helper'

vi.mock('electron', async () => (await import('../../../libs/electron/testing/electron-host')).createElectronHost())
// The Linux bridge reports only on Linux, and these tests simulate it on every runner.
vi.mock('node:process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:process')>()
  return { ...actual, default: { ...actual, platform: 'linux' } }
})
// The barrel loads native modules that a resize does not use.
vi.mock('../../electron', () => ({}))
vi.mock('@ergosphere-it/electron/main', () => ({ activeBundle: { version: '2026.12.0', releaseId: 7 } }))

const home = { x: 100, y: 100, width: 640, height: 480 }
const away = { x: 900, y: 300, width: 700, height: 500 }

let history: RecordedHistory
let detach: (() => void) | undefined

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

/**
 * Says twice that the pointer is elsewhere in `window`, at {@link home}, than KWin shows it. That ends the proof of every
 * window. The next focus proves them again, and KWin still shows the same windows.
 */
function contradictKwin(kwin: FakeKwin, window: FakeBrowserWindow) {
  kwin.moveCursor({ x: home.x + 100, y: home.y + 80 })
  for (let sample = 0; sample < 2; sample += 1)
    recordPointerSample(window, { clientX: 200, clientY: 80, atMs: Date.now() })
}

const operations = () => history.operations()
const ends = () => history.ends()

const bounds = (rect: typeof home) => ({ property: 'bounds', ...rect })
const pinned = (enabled: boolean) => ({ property: 'always-on-top', enabled })

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-28T09:00:00.000Z') })
  vi.stubEnv('WAYLAND_DISPLAY', 'wayland-0')
  vi.stubEnv('XDG_SESSION_TYPE', 'wayland')
  getCurrentHostCapabilities()
  reportLinuxDesktop({ backend: 'none', bridge: 'starting', geometryVerified: false, cursorVerified: false, keepAboveVerified: false })
  electronHost().displays.splice(0, Infinity, ...electronDisplays as never[])
  history = new RecordedHistory()
})

afterEach(() => {
  history.observations.stop()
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
    history.start()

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
    history.start()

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
    expect(ends().slice(1)).toEqual([
      { ended: 2, action: 'place', outcome: 'succeeded', observed: bounds(home), durationMs: 40 },
    ])
  })

  it('fails when KWin refuses it, without the error', async () => {
    const { kwin, window } = await openInKwin('main')
    history.start()
    kwin.placeWindow.mockRejectedValueOnce(new Error(KWIN_CANARY))

    requestPlacement(window, away)
    await settled()
    await vi.advanceTimersByTimeAsync(1000)

    expect(operations()).toEqual([
      { asked: 1, action: 'place', target: bounds(away) },
      { ended: 1, action: 'place', outcome: 'failed', observed: bounds(home), durationMs: 0 },
    ])
    expect(JSON.stringify(history.records())).not.toMatch(new RegExp(KWIN_CANARY))
  })

  it.each([
    { and: 'KWin never shows it', shows: [], outcome: 'unverifiable', durationMs: 1000 },
    { and: 'KWin still goes there', shows: [away], outcome: 'timed-out', durationMs: 1000 },
    { and: 'KWin shows it on the way back', shows: [away, home], outcome: 'succeeded', durationMs: 30 },
  ])('can still show after KWin refused it, so the way back ends as $outcome when $and', async ({ shows, outcome, durationMs }) => {
    const { kwin, window, id } = await openInKwin('main')
    history.start()
    const answer = Promise.withResolvers<void>()
    kwin.placeWindow.mockReturnValueOnce(answer.promise)

    requestPlacement(window, away)
    await vi.advanceTimersByTimeAsync(980)
    // The script of a placement can move the window, and then KWin can fail to unload it.
    answer.reject(new Error(KWIN_CANARY))
    await settled()
    expect(ends()).toEqual([{ ended: 1, action: 'place', outcome: 'failed', observed: bounds(home), durationMs: 980 }])
    await vi.advanceTimersByTimeAsync(40)
    requestPlacement(window, home)
    await vi.advanceTimersByTimeAsync(30)
    for (const rect of shows)
      kwin.change(id, rect)
    await vi.advanceTimersByTimeAsync(1000)

    expect(ends().slice(1)).toEqual([{ ended: 2, action: 'place', outcome, observed: bounds(shows.at(-1) ?? home), durationMs }])
  })

  it('does not wait for a place that KWin showed before it refused it', async () => {
    const { kwin, window, id } = await openInKwin('main')
    history.start()
    const answer = Promise.withResolvers<void>()
    kwin.placeWindow.mockReturnValueOnce(answer.promise)

    requestPlacement(window, away)
    await settled()
    kwin.change(id, away)
    answer.reject(new Error(KWIN_CANARY))
    await settled()
    requestSize(window, 720, 520)
    kwin.change(id, { width: 720, height: 520 })

    expect(ends()).toMatchObject([{ ended: 1, outcome: 'failed' }, { ended: 2, outcome: 'succeeded', durationMs: 0 }])
  })

  it.each([
    { late: 'answer', outcome: 'unverifiable', observed: away },
    { late: 'refusal', outcome: 'timed-out', observed: home },
    { late: 'place', outcome: 'unverifiable', observed: away },
  ])('ends as $outcome when a busy process hears the $late after the time was up, before its timer runs', async ({ late, outcome, observed }) => {
    const { kwin, window, id } = await openInKwin('main')
    history.start()
    const answer = Promise.withResolvers<void>()
    kwin.placeWindow.mockReturnValueOnce(answer.promise)

    requestPlacement(window, away)
    await vi.advanceTimersByTimeAsync(10)
    if (late === 'answer')
      kwin.change(id, away)
    if (late === 'place')
      answer.resolve()
    await settled()
    expect(ends()).toEqual([])
    await afterBusy(991, async () => {
      if (late === 'answer')
        answer.resolve()
      else if (late === 'refusal')
        answer.reject(new Error(KWIN_CANARY))
      else
        kwin.change(id, away)
      await settled()
    })

    expect(ends()).toEqual([{ ended: 1, action: 'place', outcome, observed: bounds(observed), durationMs: 1001 }])
  })

  it.each([
    { by: 'a newer one', interrupt: (window: FakeBrowserWindow) => requestPlacement(window, home) },
    { by: 'the end of the recording', interrupt: () => history.observations.cutMovements() },
  ])('ends by its deadline when $by comes after it, before the timer of a busy process runs', async ({ interrupt }) => {
    const { window } = await openInKwin('main')
    history.start()

    requestPlacement(window, away)
    await settled()
    await afterBusy(1001, async () => {
      interrupt(window)
      await settled()
    })

    expect(ends()[0]).toEqual({ ended: 1, action: 'place', outcome: 'timed-out', observed: bounds(home), durationMs: 1001 })
  })

  it('lasts exactly as long as its two records are apart, in the order of the records, while the clock runs on between reads', async () => {
    const { kwin, window, id } = await openInKwin('main')
    history.start()
    const read = performance.now.bind(performance)
    let spent = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => {
      vi.setSystemTime(Date.now() + 1)
      return read() + (spent += 1)
    })

    try {
      // This movement is under way, so the request ends it and its record comes first.
      kwin.change(id, { ...home, x: 300 })
      requestPlacement(window, away)
      await vi.advanceTimersByTimeAsync(1100)
      requestPlacement(window, home)
      await settled()
      kwin.change(id, home)
    }
    finally {
      clock.mockRestore()
    }

    expect(operations()).toMatchObject([
      { moved: null },
      { asked: 1 },
      { ended: 1, outcome: 'timed-out' },
      { asked: 2 },
      { ended: 2, outcome: 'succeeded' },
      { moved: 2 },
    ])
    const records = history.records()
    const elapsed = records.map(record => record.elapsedMs)
    expect(elapsed).toEqual(elapsed.toSorted((a, b) => a - b))
    const requests = records.filter(record => record.type === 'operation-requested')
    const finishes = records.filter(record => record.type === 'operation-finished')
    const durations = finishes.map(record => record.durationMs)
    expect(finishes.map((record, index) => record.elapsedMs - requests[index].elapsedMs)).toEqual(durations)
    expect(finishes.map((record, index) => Date.parse(record.at) - Date.parse(requests[index].at))).toEqual(durations)
    expect(durations[0]).toBeGreaterThanOrEqual(1000)
  })

  it('gives way to a newer one, whose outcome a late answer to the older one does not touch', async () => {
    const { kwin, window, id } = await openInKwin('main')
    history.start()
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
    expect(ends().slice(1)).toEqual([
      { ended: 2, action: 'place', outcome: 'succeeded', observed: bounds(home), durationMs: 0 },
    ])
  })

  it('can still show after its time was up, when KWin got it only shortly before', async () => {
    const { kwin, window, id } = await openInKwin('main')
    history.start()
    const first = Promise.withResolvers<void>()
    kwin.placeWindow.mockReturnValueOnce(first.promise)

    requestPlacement(window, { ...away, width: 800 })
    requestPlacement(window, away)
    await vi.advanceTimersByTimeAsync(900)
    first.resolve()
    await vi.advanceTimersByTimeAsync(100)
    requestPlacement(window, home)
    await settled()
    expect(ends()).toMatchObject([{ ended: 1, outcome: 'superseded' }, { ended: 2, outcome: 'timed-out' }])

    kwin.change(id, away)
    await vi.advanceTimersByTimeAsync(30)
    kwin.change(id, home)
    expect(ends().slice(2)).toMatchObject([{ ended: 3, outcome: 'succeeded', observed: bounds(home), durationMs: 30 }])
  })

  it.each([
    { from: 'where the window is', first: [], back: home },
    { from: 'where the window is, for its position alone', first: [], back: { x: home.x, y: home.y } },
    { from: 'where KWin shows it on the way', first: [{ ...home, x: 300 }], back: { ...home, x: 300 } },
  ])('waits for KWin when an earlier one changes the size and leaves from $from, though the size that Electron sets for it completes the target', async ({ first, back }) => {
    const { kwin, window, id } = await openInKwin('floating-chat')
    setSizeBeforePlacement(window)
    history.start()
    const { width, height } = away
    const target = 'width' in back ? { ...back, width, height } : back

    for (const place of [...first, away, target]) {
      requestPlacement(window, place)
      await settled()
    }
    kwin.change(id, { width, height })
    kwin.change(id, { x: back.x })
    await vi.advanceTimersByTimeAsync(10)
    expect(ends()).toHaveLength(first.length + 1)
    kwin.change(id, away)
    kwin.change(id, { x: back.x, y: back.y })

    expect(ends().slice(first.length)).toMatchObject([{ outcome: 'superseded' }, { outcome: 'succeeded', observed: target, durationMs: 10 }])
  })

  it('takes a size alone from KWin, also when the window asks Electron for it', async () => {
    const { kwin, window, id } = await openInKwin('devtools')
    history.start()

    requestPlacement(window, { width: 700 })
    expect(operations()).toEqual([{ asked: 1, action: 'resize', target: { property: 'size', width: 700, height: 480 } }])
    kwin.change(id, { width: 700 })

    expect(operations().at(1)).toMatchObject({ ended: 1, outcome: 'succeeded', observed: { property: 'size', width: 700, height: 480 } })
    expect(kwin.placeWindow).not.toHaveBeenCalled()
  })

  it('is unverifiable where nobody can vouch for a position, and never shows the one that Electron makes up', async () => {
    useHost('linux-wayland')
    const window = open('settings')
    history.start()

    requestPlacement(window, away)
    await vi.advanceTimersByTimeAsync(1000)

    expect(operations().slice(0, 1)).toEqual([{ asked: 1, action: 'place', target: bounds(away) }])
    expect(operations().at(-1)).toEqual({ ended: 1, action: 'place', outcome: 'unverifiable', observed: 'unavailable', durationMs: 1000 })
  })

  it('is cancelled when its window closes or a clear cuts it, and leaves nothing behind after a stop', async () => {
    const { kwin, window } = await openInKwin('main')
    const other = kwin.open('chat', home)
    await settled()
    history.start()
    const answers = [Promise.withResolvers<void>(), Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    for (const { promise } of answers)
      kwin.placeWindow.mockReturnValueOnce(promise)

    requestPlacement(window, away)
    window.close()
    requestPlacement(other.window, away)
    await vi.advanceTimersByTimeAsync(10)
    history.observations.cutMovements()
    expect(operations()).toEqual([
      { asked: 1, action: 'place', target: bounds(away) },
      { ended: 1, action: 'place', outcome: 'cancelled', observed: 'unavailable', durationMs: 0 },
      { asked: 2, action: 'place', target: bounds(away) },
      { ended: 2, action: 'place', outcome: 'cancelled', observed: bounds(home), durationMs: 10 },
    ])

    const count = history.observed.length
    for (const { resolve } of answers)
      resolve()
    await vi.advanceTimersByTimeAsync(1000)
    expect(history.observed).toHaveLength(count)

    requestPlacement(other.window, away)
    history.observations.stop()
    kwin.change(other.id, away)
    await vi.advanceTimersByTimeAsync(1000)
    expect(history.observed.slice(count).map(({ type }) => type)).toEqual(['operation-requested'])

    history.start()
    requestPlacement(other.window, { x: Number.NaN, y: 0, width: 1, height: 1 })
    expect(history.observed).toHaveLength(count + 1)
  })
})

describe('a placement of a window that is hidden while KWin still lists it', () => {
  it.each([
    { answered: 'accepted before the hide', before: true, refused: false },
    { answered: 'accepted after the next show', before: false, refused: false },
    { answered: 'refused after the next show', before: false, refused: true },
  ])('is unverifiable when KWin only $answered it for the old window, though the new one is there', async ({ before, refused }) => {
    const { kwin, window, id } = await openInKwin('chat')
    history.start()
    const answer = Promise.withResolvers<void>()
    kwin.placeWindow.mockReturnValueOnce(answer.promise)
    const answerOld = async () => {
      if (refused)
        answer.reject(new Error(KWIN_CANARY))
      else
        answer.resolve()
      await settled()
    }

    requestPlacement(window, away)
    if (before)
      await answerOld()
    window.hide()
    kwin.unmap(window)
    if (before)
      kwin.change(id, away)
    expect(history.observations.snapshot()).toMatchObject({ windows: [{ position: 'unavailable', size: { width: 640, height: 480 } }] })
    window.show()
    kwin.adopt(window, away)
    await settled()
    if (!before)
      await answerOld()
    expect(ends()).toEqual([])
    expect(history.observations.snapshot()).toMatchObject({ windows: [{ position: { x: 900, y: 300 }, size: { width: 700, height: 500 } }] })

    await vi.advanceTimersByTimeAsync(1000)
    expect(ends()).toEqual([{ ended: 1, action: 'place', outcome: 'unverifiable', observed: bounds(away), durationMs: 1000 }])
  })
})

it.each([
  { answered: 'accepted', refused: false },
  { answered: 'refused', refused: true },
])('is an unverifiable placement when KWin only $answered it on a proof that pointers ended, though the same window is there', async ({ refused }) => {
  const { kwin, window, id } = await openInKwin('main')
  history.start()
  const answer = Promise.withResolvers<void>()
  kwin.placeWindow.mockReturnValueOnce(answer.promise)

  requestPlacement(window, away)
  contradictKwin(kwin, window)
  window.focus()
  await settled()
  if (refused)
    answer.reject(new Error(KWIN_CANARY))
  else
    answer.resolve()
  await settled()
  kwin.change(id, away)
  expect(ends()).toEqual([])

  await vi.advanceTimersByTimeAsync(1000)
  expect(kwin.placeWindow).toHaveBeenCalledOnce()
  expect(ends()).toEqual([{ ended: 1, action: 'place', outcome: 'unverifiable', observed: bounds(away), durationMs: 1000 }])
})

describe('a size alone', () => {
  const size = (width: number, height: number) => ({ property: 'size', width, height })

  it('succeeds when KWin shows it, not when Electron repeats it, also while nobody vouches for the position', async () => {
    const { kwin, window, id } = await openInKwin('main')
    // An output that no display matches. KWin still tells which window is which.
    kwin.rearrange([{ x: 0, y: 0, width: 800, height: 600 }])
    history.start()

    requestSize(window, 700, 500, 'tray-layout')
    await vi.advanceTimersByTimeAsync(39)
    expect(history.observations.snapshot()).toMatchObject({ windows: [{ size: { width: 700, height: 500 }, position: 'unavailable' }] })
    expect(ends()).toEqual([])
    kwin.change(id, { width: 700, height: 500 })
    expect(ends()).toEqual([{ ended: 1, action: 'tray-layout', outcome: 'succeeded', observed: size(700, 500), durationMs: 39 }])

    // KWin keeps the window as it is.
    requestSize(window, 900, 600)
    await vi.advanceTimersByTimeAsync(1000)
    expect(ends().slice(1)).toEqual([{ ended: 2, action: 'resize', outcome: 'timed-out', observed: size(700, 500), durationMs: 1000 }])
  })

  it('is unverifiable at the deadline while no window of KWin is known to be this one, and succeeds once one is', async () => {
    useHost('linux-wayland')
    const window = open('main')
    history.start()
    requestSize(window, 700, 500)
    await vi.advanceTimersByTimeAsync(1000)
    expect(ends()).toEqual([{ ended: 1, action: 'resize', outcome: 'unverifiable', observed: 'unavailable', durationMs: 1000 }])

    requestSize(window, 720, 500)
    const kwin = new FakeKwin()
    kwin.adopt(window, { ...home, width: 720, height: 500 })
    await vi.advanceTimersByTimeAsync(60)
    reportLinuxDesktop({ backend: 'kwin', bridge: 'ready' })
    detach = attachLinuxCoordinates(kwin)
    await settled()
    expect(ends().slice(1)).toEqual([{ ended: 2, action: 'resize', outcome: 'succeeded', observed: size(720, 500), durationMs: 60 }])
  })

  it('waits for KWin to show an earlier size before it takes the one from before it for a success', async () => {
    const { kwin, window, id } = await openInKwin('main')
    history.start()

    requestSize(window, 700, 500)
    await vi.advanceTimersByTimeAsync(10)
    requestSize(window, 640, 480)
    // The window moved, and KWin has not heard of any size yet.
    kwin.change(id, { x: 120 })
    await vi.advanceTimersByTimeAsync(10)
    expect(ends()).toMatchObject([{ ended: 1, outcome: 'superseded' }])

    kwin.change(id, { width: 700, height: 500 })
    await vi.advanceTimersByTimeAsync(20)
    kwin.change(id, { width: 640, height: 480 })
    expect(ends().slice(1)).toEqual([{ ended: 2, action: 'resize', outcome: 'succeeded', observed: size(640, 480), durationMs: 30 }])
  })

  it('does not take a size that KWin shows for an earlier request for the last one', async () => {
    const { kwin, window, id } = await openInKwin('main')
    history.start()

    requestSize(window, 700, 500)
    requestSize(window, 800, 600)
    requestSize(window, 700, 500)
    kwin.change(id, { width: 700, height: 500 })
    kwin.change(id, { x: 120 })
    kwin.change(id, { width: 800, height: 600 })
    expect(ends()).toMatchObject([{ ended: 1, outcome: 'superseded' }, { ended: 2, outcome: 'superseded' }])
    kwin.change(id, { width: 700, height: 500 })
    expect(ends().slice(2)).toMatchObject([{ ended: 3, outcome: 'succeeded' }])
  })

  it('is unverifiable when KWin never shows the size in between, and succeeds at once where nothing is under way', async () => {
    const { window } = await openInKwin('main')
    history.start()

    requestSize(window, 700, 500)
    requestSize(window, 640, 480)
    await vi.advanceTimersByTimeAsync(1000)
    expect(ends().slice(1)).toEqual([{ ended: 2, action: 'resize', outcome: 'unverifiable', observed: size(640, 480), durationMs: 1000 }])

    requestSize(window, 640, 480)
    expect(ends().slice(2)).toEqual([{ ended: 3, action: 'resize', outcome: 'succeeded', observed: size(640, 480), durationMs: 0 }])
  })

  it('waits while KWin has to answer a placement from before it, because another one can wait behind that', async () => {
    const { kwin, window, id } = await openInKwin('main')
    history.start()
    const first = Promise.withResolvers<void>()
    kwin.placeWindow.mockReturnValueOnce(first.promise)

    requestPlacement(window, away)
    requestPlacement(window, { ...away, width: 800 })
    // Electron takes this one at once, before KWin gets the second.
    requestSize(window, 720, 520, 'tray-layout')
    kwin.change(id, { width: 720, height: 520 })
    await vi.advanceTimersByTimeAsync(100)
    expect(ends()).toMatchObject([{ ended: 1, outcome: 'superseded' }, { ended: 2, outcome: 'superseded' }])
    first.resolve()
    await settled()
    expect(kwin.placeWindow).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(900)
    expect(ends().slice(2)).toEqual([{ ended: 3, action: 'tray-layout', outcome: 'unverifiable', observed: size(720, 520), durationMs: 1000 }])
  })

  it('is unverifiable after more requests than history remembers, and succeeds again once their time is up', async () => {
    const { kwin, window, id } = await openInKwin('main')
    history.start()

    for (const width of [700, ...Array.from({ length: 40 }, (_, step) => 701 + step), 700])
      requestSize(window, width, 500)
    // This can be the first or the last of them.
    kwin.change(id, { width: 700, height: 500 })
    await vi.advanceTimersByTimeAsync(1000)
    requestSize(window, 700, 500)
    expect(ends().slice(-2)).toMatchObject([{ outcome: 'unverifiable', durationMs: 1000 }, { outcome: 'succeeded', durationMs: 0 }])
  })

  it('takes Electron\'s word where Electron knows its windows', () => {
    useHost('linux-x11')
    const window = open('main')
    history.start()
    requestSize(window, 700, 500)
    // Electron refuses this size without a word, and it knows at once that the window is back.
    window.setSize.mockImplementationOnce(() => {})
    requestSize(window, 100, 100)
    requestSize(window, 700, 500)
    expect(ends()).toMatchObject([
      { ended: 1, outcome: 'succeeded', observed: size(700, 500), durationMs: 0 },
      { ended: 2, outcome: 'superseded', observed: size(700, 500) },
      { ended: 3, outcome: 'succeeded', observed: size(700, 500), durationMs: 0 },
    ])
  })
})

describe('a pin', () => {
  async function openPinned() {
    const opened = await openInKwin('chat')
    requestPin(opened.window, true, () => {})
    await settled()
    opened.kwin.change(opened.id, { keepAbove: true })
    history.start()
    return opened
  }

  it('succeeds only when KWin shows it for that window, and does not disturb a placement', async () => {
    const { kwin, window, id } = await openInKwin('main')
    history.start()

    requestPlacement(window, away)
    requestPin(window, true, () => window.setAlwaysOnTop(true))
    window.emit('always-on-top-changed', {}, true)
    await vi.advanceTimersByTimeAsync(20)
    expect(ends()).toEqual([])
    kwin.change(id, { keepAbove: true })
    kwin.change(id, away)

    expect(operations().filter(fact => fact.moved === undefined)).toEqual([
      { asked: 1, action: 'place', target: bounds(away) },
      { asked: 2, action: 'pin', target: pinned(true) },
      { ended: 2, action: 'pin', outcome: 'succeeded', observed: pinned(true), durationMs: 20 },
      { ended: 1, action: 'place', outcome: 'succeeded', observed: bounds(away), durationMs: 20 },
    ])
  })

  describe('of a window that is hidden while KWin still lists it', () => {
    function hide(kwin: FakeKwin, window: FakeBrowserWindow) {
      window.hide()
      kwin.unmap(window)
    }

    it('is unverifiable, whatever KWin still says about the old window', async () => {
      const { kwin, window, id } = await openPinned()
      const answer = Promise.withResolvers<void>()
      kwin.setKeepAbove.mockReturnValueOnce(answer.promise)

      requestPin(window, true, () => {})
      hide(kwin, window)
      requestSize(window, home.width, home.height)
      answer.resolve()
      await settled()
      kwin.change(id, { keepAbove: true })
      expect(ends()).toEqual([])
      expect(history.records().filter(({ type }) => type === 'window-changed')).toMatchObject([{ change: 'always-on-top-unavailable' }, { change: 'hidden' }])
      expect(history.observations.snapshot()).toMatchObject({ windows: [{ alwaysOnTop: 'unavailable', size: { width: 640, height: 480 } }] })

      await vi.advanceTimersByTimeAsync(1000)
      expect(ends()).toEqual([
        { ended: 1, action: 'pin', outcome: 'unverifiable', observed: 'unavailable', durationMs: 1000 },
        { ended: 2, action: 'resize', outcome: 'unverifiable', observed: 'unavailable', durationMs: 1000 },
      ])
    })

    it('succeeds after the next show only when KWin pins the new window', async () => {
      const { kwin, window, id } = await openPinned()
      hide(kwin, window)
      kwin.setKeepAbove.mockClear()

      requestPin(window, true, () => {})
      await vi.advanceTimersByTimeAsync(11)
      window.show()
      await vi.advanceTimersByTimeAsync(28)
      kwin.change(id, { keepAbove: true })
      expect(ends()).toEqual([])

      const shown = kwin.adopt(window, home)
      await vi.advanceTimersByTimeAsync(21)
      expect(kwin.setKeepAbove.mock.calls).toEqual([[shown, true]])
      expect(ends()).toEqual([])
      kwin.change(shown, { keepAbove: true })
      expect(ends()).toEqual([{ ended: 1, action: 'pin', outcome: 'succeeded', observed: pinned(true), durationMs: 60 }])
    })

    // KWin shows a new window without a pin, which is what these requests ask for. The answer to the old one still says nothing.
    it.each([
      { answered: 'accepted before the hide', before: true, refused: false },
      { answered: 'accepted after the next show', before: false, refused: false },
      { answered: 'refused after the next show', before: false, refused: true },
    ])('waits for the answer about the new window when the one about the old window was $answered', async ({ before, refused }) => {
      const { kwin, window } = await openPinned()
      const [old, next] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
      kwin.setKeepAbove.mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise)
      const answerOld = async () => {
        if (refused)
          old.reject(new Error(KWIN_CANARY))
        else
          old.resolve()
        await settled()
      }

      requestPin(window, false, () => {})
      if (before)
        await answerOld()
      hide(kwin, window)
      window.show()
      const shown = kwin.adopt(window, home)
      await settled()
      if (!before)
        await answerOld()
      expect(kwin.setKeepAbove).toHaveBeenLastCalledWith(shown, false)
      expect(ends()).toEqual([])

      next.resolve()
      await settled()
      expect(ends()).toEqual([{ ended: 1, action: 'pin', outcome: 'succeeded', observed: pinned(false), durationMs: 0 }])
    })
  })

  it('is unverifiable when contradicting pointers end the proof after the time was up, before the timer of a busy process runs', async () => {
    const { kwin, window } = await openPinned()

    requestPin(window, false, () => {})
    await settled()
    await afterBusy(1001, () => contradictKwin(kwin, window))

    expect(ends()).toEqual([{ ended: 1, action: 'pin', outcome: 'unverifiable', observed: 'unavailable', durationMs: 1001 }])
  })

  it.each([
    { answered: 'accepted', refused: false },
    { answered: 'refused', refused: true },
  ])('waits for the answer on its new proof when KWin $answered it on the one that pointers ended', async ({ refused }) => {
    const { kwin, window, id } = await openPinned()
    const [old, next] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    kwin.setKeepAbove.mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise).mockReturnValueOnce(new Promise(() => {}))
    const pins = () => history.records().flatMap(fact => fact.type === 'window-changed' && fact.change.startsWith('always-on-top') ? [fact.change] : [])

    requestPin(window, false, () => {})
    contradictKwin(kwin, window)
    window.focus()
    await settled()
    // This is what the request asks for, so only the answer is missing.
    kwin.change(id, { keepAbove: false })
    if (refused)
      old.reject(new Error(KWIN_CANARY))
    else
      old.resolve()
    await settled()
    expect(ends()).toEqual([])
    expect(pins()).toEqual(['always-on-top-unavailable', 'always-on-top-enabled', 'always-on-top-disabled'])

    // Neither displays that no longer match nor another handshake with the same KWin window ends the new proof.
    kwin.rearrange([{ x: 0, y: 500, width: 1000, height: 1080 }])
    window.show()
    await settled()
    expect(history.observations.snapshot()).toMatchObject({ windows: [{ alwaysOnTop: false, position: 'unavailable' }], displays: 'unavailable' })
    next.resolve()
    await settled()
    expect(ends()).toEqual([{ ended: 1, action: 'pin', outcome: 'succeeded', observed: pinned(false), durationMs: 0 }])
  })

  it('does not end what is known of another window when KWin never showed it on a proof that pointers ended', async () => {
    const { kwin, window } = await openPinned()
    kwin.open('main', home)
    await settled()

    requestPin(window, false, () => {})
    await settled()
    contradictKwin(kwin, window)
    await vi.advanceTimersByTimeAsync(1000)
    window.focus()
    await settled()

    expect(history.observations.snapshot()).toMatchObject({ windows: [{ role: 'chat', alwaysOnTop: true }, { role: 'main', alwaysOnTop: false }] })
  })

  it('waits for the answer of KWin when it was asked for while the connection to KWin was down', async () => {
    const { kwin, window, id } = await openInKwin('main')
    const other = kwin.open('chat', home)
    await settled()
    history.start()
    const [own, outputs] = [kwin.ownWindows()!, kwin.outputs()!]
    kwin.fail()
    const answer = Promise.withResolvers<void>()
    kwin.setKeepAbove.mockImplementation(async target => target === id ? answer.promise : undefined)

    // KWin shows no pin, which is what this asks for.
    requestPin(window, false, () => window.setAlwaysOnTop(false))
    kwin.recover(own, outputs)
    requestPin(other.window, true, () => {})
    await settled()
    kwin.change(other.id, { keepAbove: true })
    expect(history.observations.snapshot()).toMatchObject({ windows: [{ alwaysOnTop: false }, { alwaysOnTop: true }] })
    expect(ends()).toMatchObject([{ ended: 2, outcome: 'succeeded' }])

    await vi.advanceTimersByTimeAsync(30)
    answer.resolve()
    await settled()
    expect(ends().slice(1)).toEqual([{ ended: 1, action: 'pin', outcome: 'succeeded', observed: pinned(false), durationMs: 30 }])
  })

  it('takes Electron\'s word on macOS, and nobody\'s on Wayland without KWin', async () => {
    useHost('macos')
    const window = open('caption')
    history.start()
    requestPin(window, true, () => window.setAlwaysOnTop(true))
    useHost('linux-wayland')
    requestPin(window, false, () => window.setAlwaysOnTop(false))
    await vi.advanceTimersByTimeAsync(1000)

    expect(ends()).toEqual([
      { ended: 1, action: 'pin', outcome: 'succeeded', observed: pinned(true), durationMs: 0 },
      { ended: 2, action: 'pin', outcome: 'unverifiable', observed: 'unavailable', durationMs: 1000 },
    ])
  })

  it('fails when Electron throws, and the caller still gets the error', () => {
    useHost('macos')
    const window = open('caption')
    history.start()
    const refuse = () => {
      throw new Error(KWIN_CANARY)
    }

    expect(() => requestPin(window, true, refuse)).toThrow(KWIN_CANARY)
    expect(operations().at(-1)).toMatchObject({ outcome: 'failed', observed: pinned(false) })
  })
})

describe('an operation of a recording that stopped', () => {
  const place: WindowOperationRequest = { action: 'place', target: { property: 'bounds', ...away } }
  const pin: WindowOperationRequest = { action: 'pin', target: { property: 'always-on-top', enabled: true } }

  /** Runs in a frame of its own, so that nothing in the test keeps the request or its operation. */
  function begin(window: FakeBrowserWindow, request: WindowOperationRequest, ask: (operation: WindowOperation) => void) {
    const held = { ...request }
    ask(beginWindowOperation(window, held))
    return new WeakRef(held)
  }

  async function collectGarbage() {
    // A weak reference keeps its object until the end of the task that made or read it.
    await new Promise(resolve => setImmediate(resolve))
    setFlagsFromString('--expose-gc')
    runInNewContext('gc')()
  }

  it.each<{ holder: string, request: WindowOperationRequest, hidden?: boolean, ask: (window: FakeBrowserWindow, operation: WindowOperation) => void }>([
    { holder: 'the last placement', request: place, ask: (window, operation) => placeOwnWindow(window, away, operation) },
    { holder: 'the place that it is at already', request: place, ask: acceptCurrentPlace },
    { holder: 'the last pin', request: pin, ask: (window, operation) => requestKeepAbove(window, true, operation) },
    { holder: 'a placement that waits for the next show', request: place, hidden: true, ask: (window, operation) => placeOwnWindow(window, away, operation) },
  ])('is not kept in memory by $holder of a window that stays open', async ({ request, hidden, ask }) => {
    const { kwin, window } = await openInKwin('main')
    if (hidden) {
      kwin.push([])
      window.hide()
    }
    vi.useRealTimers()
    history.start()

    const early = begin(window, request, operation => ask(window, operation))
    await collectGarbage()
    expect(early.deref()).toBeDefined()
    history.observations.stop()
    await collectGarbage()
    expect(early.deref()).toBeUndefined()

    history.start()
    const late = begin(window, request, (operation) => {
      history.observations.stop()
      ask(window, operation)
    })
    await collectGarbage()
    expect(late.deref()).toBeUndefined()
  })
})

describe('a resize by hand', () => {
  const step = (window: FakeBrowserWindow, deltaX: number) => resizeWindowByDelta({ window: window as never, deltaX, deltaY: 0, direction: 'e' })

  it('is one operation for its last step, which KWin has to show', async () => {
    const { kwin, window, id } = await openInKwin('chat')
    history.start()

    for (const width of [651, 662, 700]) {
      step(window, 11)
      kwin.change(id, { width })
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(operations()).toEqual([])
    await vi.advanceTimersByTimeAsync(150)
    // KWin stopped at a width that AIRI did not ask for.
    expect(operations()).toEqual([
      { asked: 1, action: 'resize', target: bounds({ ...home, width: 673 }) },
      { moved: 1, outcome: 'succeeded', to: { x: 100, y: 100 } },
    ])
    await vi.advanceTimersByTimeAsync(1000)

    expect(ends()).toEqual([{ ended: 1, action: 'resize', outcome: 'timed-out', observed: bounds({ ...home, width: 700 }), durationMs: 1000 }])
    expect(JSON.stringify(history.records())).not.toMatch(/651|662/)
  })

  it('fails when KWin refuses the last step, also without any movement', async () => {
    const { kwin, window } = await openInKwin('chat')
    history.start()
    kwin.placeWindow.mockRejectedValue(new Error(KWIN_CANARY))

    step(window, 11)
    await vi.advanceTimersByTimeAsync(250)

    expect(operations()).toEqual([
      { asked: 1, action: 'resize', target: bounds({ ...home, width: 651 }) },
      { ended: 1, action: 'resize', outcome: 'failed', observed: bounds(home), durationMs: 0 },
    ])
  })

  it('fails when KWin refuses a step before the last one, also when that answer comes after the next step', async () => {
    const { kwin, window, id } = await openInKwin('chat')
    history.start()
    const refusal = Promise.withResolvers<void>()
    kwin.placeWindow.mockReturnValueOnce(refusal.promise)

    step(window, 11)
    await vi.advanceTimersByTimeAsync(100)
    step(window, 22)
    refusal.reject(new Error(KWIN_CANARY))
    await settled()
    kwin.change(id, { width: 662 })
    await vi.advanceTimersByTimeAsync(1000)

    const there = bounds({ ...home, width: 662 })
    expect(operations().filter(fact => fact.moved === undefined)).toEqual([
      { asked: 1, action: 'resize', target: there },
      { ended: 1, action: 'resize', outcome: 'failed', observed: there, durationMs: 0 },
    ])
    expect(JSON.stringify(history.records())).not.toMatch(/651/)
  })

  it('does not take the late refusal of an earlier gesture for its own', async () => {
    const { kwin, window, id } = await openInKwin('chat')
    history.start()
    const refusal = Promise.withResolvers<void>()
    kwin.placeWindow.mockReturnValueOnce(refusal.promise)

    step(window, 11)
    await vi.advanceTimersByTimeAsync(1250)
    step(window, 22)
    refusal.reject(new Error(KWIN_CANARY))
    await settled()
    kwin.change(id, { width: 662 })
    await vi.advanceTimersByTimeAsync(250)

    expect(ends()).toMatchObject([
      { ended: 1, outcome: 'timed-out' },
      { ended: 2, outcome: 'succeeded', observed: bounds({ ...home, width: 662 }) },
    ])
  })

  it.each([
    { answers: 'refuses', answer: (first: PromiseWithResolvers<void>) => first.reject(new Error(KWIN_CANARY)), outcome: 'failed', durationMs: 350 },
    { answers: 'takes', answer: (first: PromiseWithResolvers<void>) => first.resolve(), outcome: 'unverifiable', durationMs: 1000 },
    { answers: 'takes and then shows', answer: (first: PromiseWithResolvers<void>) => first.resolve(), later: [651], outcome: 'timed-out', durationMs: 1000 },
    { answers: 'takes and shows on the way to the last size', answer: (first: PromiseWithResolvers<void>) => first.resolve(), later: [651, 662], outcome: 'succeeded', durationMs: 350 },
    { answers: 'shows and then takes', answer: (first: PromiseWithResolvers<void>) => first.resolve(), earlier: [651], outcome: 'succeeded', durationMs: 350 },
    { answers: 'never answers', answer: () => {}, outcome: 'unverifiable', durationMs: 1000 },
  ])('ends as $outcome when KWin $answers a step from before the position was lost, also when a later size already shows', async ({ answer, earlier = [], later = [], outcome, durationMs }) => {
    const { kwin, window, id } = await openInKwin('chat')
    history.start()
    const first = Promise.withResolvers<void>()
    kwin.placeWindow.mockReturnValueOnce(first.promise)

    step(window, 11)
    // An output that no display matches. Without a position, Electron sets the size alone.
    kwin.rearrange([{ x: 0, y: 0, width: 800, height: 600 }])
    step(window, 22)
    for (const width of [...earlier, 662])
      kwin.change(id, { width })
    await vi.advanceTimersByTimeAsync(600)
    // The lost position ended the first part of the resize, and the rest of it is still the same gesture.
    expect(ends()).toMatchObject([{ ended: 1, outcome: 'superseded' }])
    answer(first)
    await settled()
    // KWin can answer a placement before the window has its size.
    for (const width of later)
      kwin.change(id, { width })
    await vi.advanceTimersByTimeAsync(650)

    expect(ends().slice(1)).toEqual([{ ended: 2, action: 'resize', outcome, observed: { property: 'size', width: later.at(-1) ?? 662, height: 480 }, durationMs }])
  })

  it.each([
    { and: 'goes on to another', deltas: [11, 11], outcome: 'unverifiable', durationMs: 1000 },
    { and: 'stays there', deltas: [11], outcome: 'succeeded', durationMs: 350 },
  ])('ends as $outcome when the resize repeats the size of a step that KWin has to answer, and $and', async ({ deltas, outcome, durationMs }) => {
    const { kwin, window, id } = await openInKwin('chat')
    history.start()
    const first = Promise.withResolvers<void>()
    kwin.placeWindow.mockReturnValueOnce(first.promise)

    step(window, 11)
    kwin.rearrange([{ x: 0, y: 0, width: 800, height: 600 }])
    // Electron takes 651 again, so the 651 that KWin shows can come from either of them.
    for (const delta of deltas) {
      step(window, delta)
      kwin.change(id, { width: window.getBounds().width })
    }
    await vi.advanceTimersByTimeAsync(600)
    first.resolve()
    await vi.advanceTimersByTimeAsync(650)

    expect(ends().slice(1)).toMatchObject([{ ended: 2, outcome, observed: { width: 640 + 11 * deltas.length }, durationMs }])
  })

  it('succeeds once KWin shows the last size, when it showed the step from before the position was lost already', async () => {
    const { kwin, window, id } = await openInKwin('chat')
    history.start()

    step(window, 11)
    await settled()
    kwin.change(id, { width: 651 })
    kwin.rearrange([{ x: 0, y: 0, width: 800, height: 600 }])
    step(window, 22)
    await vi.advanceTimersByTimeAsync(300)
    kwin.change(id, { width: 662 })

    expect(ends()).toMatchObject([{ ended: 1, outcome: 'superseded' }, { ended: 2, outcome: 'succeeded', observed: { property: 'size', width: 662, height: 480 }, durationMs: 50 }])
  })

  it.each([
    { then: 'shows', width: 658, outcome: 'timed-out' },
    { then: 'never shows', width: 662, outcome: 'unverifiable' },
  ])('ends as $outcome when a step that waited for KWin goes there after the last size already showed, and KWin $then it', async ({ width, outcome }) => {
    const { kwin, window, id } = await openInKwin('chat')
    history.start()
    const first = Promise.withResolvers<void>()
    kwin.placeWindow.mockReturnValueOnce(first.promise)

    step(window, 11)
    // This one waits behind the first, and the next one replaces it, so KWin never gets it.
    step(window, 15)
    step(window, 18)
    // As above, Electron sets the last size, and KWin gets the step that waits only after it.
    kwin.rearrange([{ x: 0, y: 0, width: 800, height: 600 }])
    step(window, 22)
    kwin.change(id, { width: 662 })
    await vi.advanceTimersByTimeAsync(600)
    first.resolve()
    await settled()
    expect(kwin.placeWindow.mock.calls).toMatchObject([[id, { width: 651 }], [id, { width: 658 }]])
    expect(ends()).toMatchObject([{ ended: 1, outcome: 'superseded' }])

    kwin.change(id, { width })
    await vi.advanceTimersByTimeAsync(650)
    expect(ends().slice(1)).toEqual([{ ended: 2, action: 'resize', outcome, observed: { property: 'size', width, height: 480 }, durationMs: 1000 }])
  })

  it('is over after 250 ms without a step, also when a busy process hears the next step before its timer runs', async () => {
    const { kwin, window, id } = await openInKwin('chat')
    history.start()

    step(window, 11)
    await settled()
    kwin.change(id, { width: 651 })
    await afterBusy(251, async () => {
      step(window, 22)
      await settled()
      kwin.change(id, { width: 673 })
      await vi.advanceTimersByTimeAsync(250)
    })

    const [first, second] = [bounds({ ...home, width: 651 }), bounds({ ...home, width: 673 })]
    expect(operations()).toMatchObject([
      { asked: 1, target: first },
      { ended: 1, outcome: 'succeeded', observed: first },
      { moved: 1 },
      { asked: 2, target: second },
      { ended: 2, outcome: 'succeeded', observed: second },
      { moved: 2 },
    ])
  })

  it('waits for KWin to show the way out of a resize that ends where it began', async () => {
    const { kwin, window, id } = await openInKwin('chat')
    history.start()

    // KWin still shows the first size at each step, so the second one goes back to it.
    step(window, 11)
    step(window, 0)
    await vi.advanceTimersByTimeAsync(300)
    expect(ends()).toEqual([])
    kwin.change(id, { width: 651 })
    kwin.change(id, { width: 640 })
    expect(ends()).toMatchObject([{ ended: 1, outcome: 'succeeded', observed: bounds(home), durationMs: 50 }])
  })

  it.each([
    { by: 'a newer placement', interrupt: (window: FakeBrowserWindow) => requestPlacement(window, away), outcome: 'superseded' },
    { by: 'the end of the recording', interrupt: () => history.observations.cutMovements(), outcome: 'cancelled' },
  ])('is $outcome by $by before it ends, also when its last step already shows', ({ interrupt, outcome }) => {
    useHost('linux-x11')
    const window = open('chat')
    history.start()

    step(window, 11)
    vi.advanceTimersByTime(100)
    interrupt(window)

    const there = bounds({ ...home, width: 651 })
    expect(operations().filter(fact => fact.moved === undefined).slice(0, 2)).toEqual([
      { asked: 1, action: 'resize', target: there },
      { ended: 1, action: 'resize', outcome, observed: there, durationMs: 0 },
    ])
  })
})

describe('a display hand-off', () => {
  const [first, second] = [{ x: 0, y: 500, width: 1920, height: 1080 }, { x: 1920, y: 0, width: 1280, height: 720 }]
  const onDisplay = (display: number) => ({ property: 'display', display })

  function bindStage(window: FakeBrowserWindow) {
    const stage = bindStageWindowToDisplay({
      screen,
      displays: { getAllDisplays: readDisplays, getPrimaryDisplay: readPrimaryDisplay },
      window,
      readRect: () => readWindowRect(window),
      place: (area, operation) => placeWindow(window as never, area, operation),
      onRectChange: listener => onCompositorWindowRect(window, listener),
      getConfig: () => defaultStageConfig,
      onDisplaysChanged: () => {},
    })
    history.start()
    return stage
  }

  async function openStage(rect = first) {
    const kwin = await openInKwin('stage', rect)
    return { ...kwin, stage: bindStage(kwin.window) }
  }

  beforeEach(() => {
    // As on native Wayland, where Electron returns the whole display as its work area.
    electronHost().displays.splice(0, Infinity, ...electronDisplays.map(display => ({ ...display, workArea: display.bounds })) as never[])
  })

  it('succeeds with the number of the display that the stage covers', async () => {
    const { kwin, id, stage } = await openStage()

    const moved = stage.moveToDisplay(String(DISPLAY_ID_CANARY + 1))
    await vi.advanceTimersByTimeAsync(60)
    kwin.change(id, second)

    await expect(moved).resolves.toBe(true)
    expect(operations()).toEqual([
      { asked: 1, action: 'display-hand-off', target: onDisplay(2) },
      { ended: 1, action: 'display-hand-off', outcome: 'succeeded', observed: onDisplay(2), durationMs: 60 },
      { moved: 1, outcome: 'succeeded', to: { x: 1920, y: 0 } },
    ])
    expect(JSON.stringify(history.records())).not.toContain(String(DISPLAY_ID_CANARY))
  })

  it('times out with the limit of the stage, and the way back is one of its own', async () => {
    const { stage } = await openStage()

    const moved = stage.moveToDisplay(String(DISPLAY_ID_CANARY + 1))
    await vi.advanceTimersByTimeAsync(1500)

    await expect(moved).resolves.toBe(false)
    expect(operations()).toEqual([
      { asked: 1, action: 'display-hand-off', target: onDisplay(2) },
      { ended: 1, action: 'display-hand-off', outcome: 'timed-out', observed: onDisplay(1), durationMs: 1500 },
      { asked: 2, action: 'display-hand-off', target: onDisplay(1) },
      { ended: 2, action: 'display-hand-off', outcome: 'succeeded', observed: onDisplay(1), durationMs: 0 },
    ])
  })

  it('takes the arrival by an earlier request for no answer to a repeated one, but needs none where the stage is already', async () => {
    const { kwin, id, stage } = await openStage()
    const [older, own] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    kwin.placeWindow.mockReturnValueOnce(older.promise).mockReturnValueOnce(own.promise)

    void stage.moveToDisplay(String(DISPLAY_ID_CANARY + 1))
    const repeated = stage.moveToDisplay(String(DISPLAY_ID_CANARY + 1))
    kwin.change(id, second)
    await expect(repeated).resolves.toBe(true)
    older.resolve()
    await settled()
    expect(kwin.placeWindow).toHaveBeenCalledTimes(2)
    expect(ends()).toMatchObject([{ ended: 1, outcome: 'superseded' }])
    own.reject(new Error(KWIN_CANARY))
    await settled()
    expect(ends().slice(1)).toEqual([{ ended: 2, action: 'display-hand-off', outcome: 'failed', observed: onDisplay(2), durationMs: 0 }])

    await expect(stage.moveToDisplay(String(DISPLAY_ID_CANARY + 1))).resolves.toBe(true)
    expect(kwin.placeWindow).toHaveBeenCalledTimes(2)
    expect(ends().slice(2)).toMatchObject([{ ended: 3, outcome: 'succeeded', observed: onDisplay(2) }])
  })

  it.each([
    { hides: 'on the way there', target: 2, hidesFirst: false, asks: 1 },
    { hides: 'where it is already', target: 1, hidesFirst: true, asks: 0 },
  ])('is not confirmed by the KWin window of a stage that hides $hides, while the stage goes on', async ({ target, hidesFirst, asks }) => {
    const { kwin, window, id, stage } = await openStage()
    const hide = () => {
      window.hide()
      kwin.unmap(window)
    }

    if (hidesFirst)
      hide()
    const moved = stage.moveToDisplay(String(DISPLAY_ID_CANARY + target - 1))
    await settled()
    if (!hidesFirst)
      hide()
    kwin.change(id, target === 2 ? second : first)
    await expect(moved).resolves.toBe(true)
    expect(kwin.placeWindow).toHaveBeenCalledTimes(asks)
    expect(ends()).toEqual([])

    // The next show makes a new window, and nobody asked KWin to place that one.
    window.show()
    kwin.adopt(window, target === 2 ? second : first)
    await vi.advanceTimersByTimeAsync(1500)
    expect(ends()).toEqual([{ ended: 1, action: 'display-hand-off', outcome: 'unverifiable', observed: onDisplay(target), durationMs: 1500 }])
  })

  it('does not take the place that the stage is about to leave for the one it came back to', async () => {
    const { kwin, id, stage } = await openStage()

    void stage.moveToDisplay(String(DISPLAY_ID_CANARY + 1))
    void stage.moveToDisplay(String(DISPLAY_ID_CANARY))
    await settled()
    expect(ends()).toMatchObject([{ ended: 1, outcome: 'superseded' }])
    kwin.change(id, second)
    await vi.advanceTimersByTimeAsync(1500)
    expect(ends().slice(1)).toMatchObject([{ ended: 2, outcome: 'timed-out', observed: onDisplay(2) }])
  })

  it('does not keep the acceptance of a KWin window that is gone, also when the answer to an older move came after it', async () => {
    const { kwin, window, id, stage } = await openStage()
    const older = Promise.withResolvers<void>()
    kwin.placeWindow.mockReturnValueOnce(older.promise)

    void stage.moveToDisplay(String(DISPLAY_ID_CANARY + 1))
    // KWin still shows the stage here, so this one asks for nothing.
    void stage.moveToDisplay(String(DISPLAY_ID_CANARY))
    older.resolve()
    await settled()
    kwin.change(id, second)
    window.hide()
    kwin.unmap(window)
    window.show()
    kwin.adopt(window, first)
    await vi.advanceTimersByTimeAsync(1500)

    expect(kwin.placeWindow).toHaveBeenCalledOnce()
    expect(ends().slice(1)).toEqual([{ ended: 2, action: 'display-hand-off', outcome: 'unverifiable', observed: onDisplay(1), durationMs: 1500 }])
  })

  it('does not take the work area that Electron claims on Wayland for a display, though the stage does', async () => {
    electronHost().displays.splice(0, Infinity, ...electronDisplays as never[])
    const { kwin, id, stage } = await openStage(second)

    const moved = stage.moveToDisplay(String(DISPLAY_ID_CANARY))
    await settled()
    kwin.change(id, { x: 0, y: 525, width: 1920, height: 1055 })
    await vi.advanceTimersByTimeAsync(1500)

    await expect(moved).resolves.toBe(true)
    expect(ends()).toEqual([{ ended: 1, action: 'display-hand-off', outcome: 'unverifiable', observed: 'unavailable', durationMs: 1500 }])
  })

  it.each([
    { stands: 'one DIP short of it', place: { ...second, height: second.height - 1 }, output: second, confirmed: false },
    { stands: 'one DIP beside it', place: { ...second, x: second.x + 1 }, output: second, confirmed: false },
    { stands: 'one DIP short of what KWin shows, though it has the size that Electron reports', place: second, output: { ...second, width: second.width + 1 }, confirmed: false },
    { stands: 'one DIP over it', place: { ...second, width: second.width + 1 }, output: second, confirmed: true },
  ])('needs the whole display where the work area is unknown: the stage stands $stands', async ({ place, output, confirmed }) => {
    const { kwin, id, stage } = await openStage()
    kwin.rearrange([first, output])

    const moved = stage.moveToDisplay(String(DISPLAY_ID_CANARY + 1))
    await settled()
    kwin.change(id, place)
    await vi.advanceTimersByTimeAsync(1500)

    // The stage itself goes on with a placement that rounding can explain.
    await expect(moved).resolves.toBe(true)
    expect(ends()).toMatchObject([confirmed ? { outcome: 'succeeded', observed: onDisplay(2) } : { outcome: 'unverifiable', observed: 'unavailable' }])
  })

  it('names no display when a smaller one mirrors a part of the one that the stage covers', async () => {
    const { kwin, id, stage } = await openStage(second)
    kwin.rearrange([first, { ...second, x: first.x, y: first.y }])

    const moved = stage.moveToDisplay(String(DISPLAY_ID_CANARY))
    await settled()
    kwin.change(id, first)
    await vi.advanceTimersByTimeAsync(1500)

    await expect(moved).resolves.toBe(true)
    expect(ends()).toMatchObject([{ outcome: 'unverifiable', observed: 'unavailable' }])
  })

  it('takes a known work area with the tolerance of the stage', async () => {
    useHost('linux-x11')
    const window = open('stage', first)
    const stage = bindStage(window)
    const place = window.setBounds.getMockImplementation()!
    window.setBounds.mockImplementation(bounds => place({ ...bounds, height: bounds.height! - 1 }))

    await expect(stage.moveToDisplay(String(DISPLAY_ID_CANARY + 1))).resolves.toBe(true)

    expect(ends()).toMatchObject([{ outcome: 'succeeded', observed: onDisplay(2) }])
  })

  it('names no display while the displays do not match the outputs, also when the place of the window is known', async () => {
    const { window, stage } = await openStage(second)
    // Electron already lists a display that KWin has not reported, and no event came yet.
    electronHost().displays.push({ ...electronDisplays[1], id: DISPLAY_ID_CANARY + 2, bounds: { x: 3200, y: 0, width: 800, height: 600 } } as never)

    await expect(stage.moveToDisplay(String(DISPLAY_ID_CANARY + 1))).resolves.toBe(true)
    await vi.advanceTimersByTimeAsync(1500)

    expect(readWindowRect(window)).toEqual(second)
    expect(ends()).toEqual([{ ended: 1, action: 'display-hand-off', outcome: 'unverifiable', observed: 'unavailable', durationMs: 1500 }])
  })

  it('names no display when KWin could mean either of two monitors of the same mode, though the stage moves', async () => {
    const twin = { x: 1920, y: 0, width: first.width, height: first.height }
    const { kwin, id, stage } = await openStage()
    electronHost().displays.splice(1, 1, { ...electronDisplays[1], bounds: twin, workArea: twin, scaleFactor: 1 } as never)
    // The monitor that Electron has on the right can be the one that KWin has on the left.
    kwin.rearrange([first, { ...twin, scale: 1 }])

    const moved = stage.moveToDisplay(String(DISPLAY_ID_CANARY + 1))
    await settled()
    kwin.change(id, twin)
    await vi.advanceTimersByTimeAsync(1500)

    await expect(moved).resolves.toBe(true)
    expect(ends()).toEqual([{ ended: 1, action: 'display-hand-off', outcome: 'unverifiable', observed: 'unavailable', durationMs: 1500 }])
    expect(history.observations.snapshot()).toMatchObject({ windows: [{ position: { x: 1920, y: 0 } }], displays: 'unavailable' })
  })

  it('names no display when two of them share the place', async () => {
    useHost('linux-x11')
    electronHost().displays.splice(0, Infinity, ...[1, 2].map(id => ({ ...electronDisplays[1], id })) as never[])
    const stage = bindStage(open('stage', second))

    await expect(stage.moveToDisplay('2')).resolves.toBe(true)
    await vi.advanceTimersByTimeAsync(1500)

    expect(ends()).toEqual([{ ended: 1, action: 'display-hand-off', outcome: 'unverifiable', observed: 'unavailable', durationMs: 1500 }])
  })

  it('is superseded by a newer one, and cancelled by a change of the displays that keeps the stage where it is', async () => {
    const { stage } = await openStage()

    void stage.moveToDisplay(String(DISPLAY_ID_CANARY + 1))
    await vi.advanceTimersByTimeAsync(10)
    void stage.moveToDisplay(String(DISPLAY_ID_CANARY + 1))
    stage.recheck()

    expect(ends()).toEqual([
      { ended: 1, action: 'display-hand-off', outcome: 'superseded', observed: onDisplay(1), durationMs: 10 },
      { ended: 2, action: 'display-hand-off', outcome: 'cancelled', observed: onDisplay(1), durationMs: 0 },
    ])
  })
})
