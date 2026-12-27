import type { CursorReport } from '@proj-airi/motion-driver-natural/cursor-notice'
import type { StageWorld } from '@proj-airi/stage-shared/stage-world'

import type { TravelStageInputs, TravelStageState } from './travel-stage-host'

import { calibrateCamera, groundLineOf } from '@proj-airi/stage-shared/stage-world'
import { describe, expect, it } from 'vitest'

import { TravelStageHost } from './travel-stage-host'

const workArea = { width: 1920, height: 1080 }
const calibration = calibrateCamera({ workArea, modelHeight: 1.6, characterHeightDip: 600, floorRowDip: 1040 })
const world: StageWorld = { workArea, calibration, ground: groundLineOf(workArea, calibration, 0.2), homeX: 0 }
const inputs: TravelStageInputs = {
  world,
  performance: { mode: 'idle', attention: 'camera', away: false },
  speaking: false,
  cursor: null,
  chat: null,
  screen: null,
  placement: null,
  dragging: false,
  clientWidth: workArea.width,
}

function host(options: { debugGoal?: () => { seq: number, x: number, urgency: number } | null, cursorAttention?: boolean, reportCursor?: (reports: readonly CursorReport[]) => void } = {}) {
  const travelHost = new TravelStageHost({
    roamMode: () => 'stay',
    debugGoal: options.debugGoal ?? (() => null),
    directorClockOffsetMs: () => 0,
    reportIdle: () => {},
    reportBody: () => {},
    reportCursor: options.reportCursor ?? (() => {}),
    cursorAttention: () => options.cursorAttention ?? true,
  })
  travelHost.load('model')
  return travelHost
}

describe('travelStageHost', () => {
  it('refuses a pending walk tool while she cannot walk, and asks for no travel', async () => {
    const travelHost = host()
    const standing: TravelStageState = { rootX: 2, mode: 'idle', legLength: 0.8, walks: false }
    travelHost.frame(standing, inputs, 1_000)
    const result = travelHost.bodyTools.goHome()
    expect(travelHost.frame(standing, inputs, 1_100)).toBeNull()
    expect(travelHost.frame(standing, inputs, 1_200)).toBeNull()
    await expect(result).resolves.toMatchObject({ success: false })
  })

  it('walks home on request once she can walk', () => {
    const travelHost = host()
    const walking: TravelStageState = { rootX: 2, mode: 'idle', legLength: 0.8, walks: true }
    travelHost.frame(walking, inputs, 1_000)
    void travelHost.bodyTools.goHome()
    travelHost.frame(walking, inputs, 1_100)
    expect(Math.abs(travelHost.frame(walking, inputs, 1_200)?.goal?.x ?? Infinity)).toBeLessThan(walking.legLength)
  })

  it('tells an arrival from a goal that was replaced, placed away or lost when she could no longer walk', () => {
    let goal: { seq: number, x: number, urgency: number } | null = null
    const travelHost = host({ debugGoal: () => goal })
    const at = (rootX: number, mode: TravelStageState['mode'] = 'idle', walks = true): TravelStageState => ({ rootX, mode, legLength: 0.8, walks })
    travelHost.frame(at(0), inputs, 1_000)
    goal = { seq: 1, x: 1.5, urgency: 0.5 }
    travelHost.frame(at(0), inputs, 1_050)
    expect(travelHost.frame(at(0.5, 'walking'), inputs, 1_100)?.goal?.x).toBe(1.5)
    expect(travelHost.goalEnd).toBeNull()
    expect(travelHost.arrivalTolerance).toBeCloseTo(0.2)
    // Idle 0.15 short of the goal is within the 0.2 tolerance: an arrival.
    travelHost.frame(at(1.35), inputs, 1_200)
    expect(travelHost.goalEnd).toMatchObject({ goalX: 1.5, reason: 'debug', rootX: 1.35, mode: 'idle', distance: expect.closeTo(0.15), tolerance: expect.closeTo(0.2), outcome: 'arrived' })

    goal = { seq: 2, x: 3, urgency: 0.5 }
    travelHost.frame(at(1.35), inputs, 1_300)
    expect(travelHost.frame(at(1.5, 'walking'), inputs, 1_350)?.goal?.x).toBe(3)
    // A newer request from the user replaces the goal in progress at once.
    goal = { seq: 3, x: 4, urgency: 0.5 }
    travelHost.frame(at(2, 'walking'), inputs, 1_400)
    expect(travelHost.frame(at(2.5, 'walking'), inputs, 5_000)?.goal?.x).toBe(4)
    expect(travelHost.goalEnd).toMatchObject({ goalX: 3, outcome: 'replaced' })

    travelHost.placed()
    expect(travelHost.goalEnd).toMatchObject({ goalX: 4, rootX: 2.5, outcome: 'placed' })

    goal = { seq: 4, x: 1, urgency: 0.5 }
    travelHost.frame(at(3), inputs, 5_100)
    expect(travelHost.frame(at(2.8, 'walking'), inputs, 5_150)?.goal?.x).toBe(1)
    travelHost.frame(at(2.5, 'walking', false), inputs, 5_200)
    expect(travelHost.goalEnd).toMatchObject({ goalX: 1, rootX: 2.5, outcome: 'cannot-walk' })
  })

  // The second request names the same spot too: its goal repeats the one that arrived.
  for (const next of [3, 1.5]) {
    it(`reports an arrival as an arrival when a new request to ${next} lands on the same frame`, () => {
      let goal: { seq: number, x: number, urgency: number } | null = null
      const travelHost = host({ debugGoal: () => goal })
      const at = (rootX: number, mode: TravelStageState['mode'] = 'idle'): TravelStageState => ({ rootX, mode, legLength: 0.8, walks: true })
      travelHost.frame(at(0), inputs, 1_000)
      goal = { seq: 1, x: 1.5, urgency: 0.5 }
      travelHost.frame(at(0), inputs, 1_050)
      travelHost.frame(at(0.5, 'walking'), inputs, 1_100)
      goal = { seq: 2, x: next, urgency: 0.5 }
      expect(travelHost.frame(at(1.45), inputs, 1_200)?.goal?.x).toBe(next)
      expect(travelHost.goalEnd).toMatchObject({ goalX: 1.5, outcome: 'arrived', atMs: 1_200 })
    })
  }

  it('reports an arrival at the spot the moving chat gave it on that frame, with a new request on the same frame', () => {
    const screen = { windowBounds: { x: 0, y: 0, width: workArea.width, height: workArea.height } }
    const chatAt = (x: number) => ({ ...inputs, screen, chat: { bounds: { x, y: 400, width: 520, height: 640 }, visible: true, coversHome: false } })
    const at = (rootX: number, mode: TravelStageState['mode'] = 'idle'): TravelStageState => ({ rootX, mode, legLength: 0.8, walks: true })
    // The spot beside the chat once it has moved 40 DIP, as another host measures it.
    const measure = host()
    measure.frame(at(0), chatAt(1240), 1_000)
    void measure.bodyTools.comeHere()
    const moved = measure.frame(at(0), chatAt(1240), 1_100)?.goal?.x ?? Number.NaN

    let goal: { seq: number, x: number, urgency: number } | null = null
    const travelHost = host({ debugGoal: () => goal })
    travelHost.frame(at(0), chatAt(1200), 1_000)
    void travelHost.bodyTools.comeHere()
    const first = travelHost.frame(at(0), chatAt(1200), 1_100)?.goal?.x ?? Number.NaN
    travelHost.frame(at(first / 2, 'walking'), chatAt(1200), 1_200)
    goal = { seq: 1, x: -1, urgency: 0.5 }
    travelHost.frame(at(moved), chatAt(1240), 1_300)

    expect(moved).not.toBeCloseTo(first)
    expect(travelHost.goalEnd).toMatchObject({ goalX: moved, reason: 'tool', outcome: 'arrived', distance: 0, atMs: 1_300 })
  })

  it('passes the page\'s covered home to the director: she stays beside the chat until it clears', () => {
    const screen = { windowBounds: { x: 0, y: 0, width: workArea.width, height: workArea.height } }
    // Issue 431: a 520 DIP chat from 447 to 967 over home.
    const withChat = (coversHome: boolean) => ({ ...inputs, screen, chat: { bounds: { x: 447, y: 420, width: 520, height: 640 }, visible: true, coversHome } })
    const at = (rootX: number): TravelStageState => ({ rootX, mode: 'idle', legLength: 0.8, walks: true })
    const travelHost = host()
    travelHost.frame(at(0), withChat(true), 1_000)
    void travelHost.bodyTools.comeHere()
    const standX = travelHost.frame(at(0), withChat(true), 1_100)?.goal?.x ?? Number.NaN
    travelHost.frame(at(standX), withChat(true), 1_200)

    expect(travelHost.goalEnd).toMatchObject({ reason: 'tool', outcome: 'arrived' })
    expect(travelHost.frame(at(standX), withChat(true), 61_200)?.goal ?? null).toBeNull()
    expect(travelHost.frame(at(standX), withChat(false), 61_300)?.goal).not.toBeNull()
    expect(travelHost.diagnostics).toMatchObject({ reason: 'return-home' })
  })

  it('drops the walk on Stop walking at the next frame and keeps her there', () => {
    const travelHost = host()
    const walking: TravelStageState = { rootX: 2, mode: 'walking', legLength: 0.8, walks: true }
    travelHost.frame(walking, inputs, 1_000)
    void travelHost.bodyTools.goHome()
    expect(travelHost.frame(walking, inputs, 1_100)?.goal).not.toBeNull()
    travelHost.stopWalking()

    expect(travelHost.frame(walking, inputs, 1_200)?.goal).toBeNull()
    expect(travelHost.diagnostics).toMatchObject({ goalX: null, pendingGoal: null, standstill: true, lastStopWalkingSeq: 1, arrivalHold: null, goalEnd: { reason: 'tool', outcome: 'cancelled' } })
    expect(travelHost.goalEnd).toMatchObject({ reason: 'tool', rootX: 2, outcome: 'cancelled' })
    expect(travelHost.frame({ ...walking, mode: 'idle' }, inputs, 60_000)?.goal).toBeNull()
  })

  // Issue 648: a held VRM turned to the viewer under the grip.
  it('lets nothing turn her while a drag holds her, and asks for the viewer again after the release', () => {
    const travelHost = host()
    const standing: TravelStageState = { rootX: 2, mode: 'idle', legLength: 0.8, walks: true }
    expect(travelHost.frame(standing, { ...inputs, dragging: true }, 1_000)).toEqual({ goal: null, facing: null, turnToWave: false })
    expect(travelHost.frame(standing, inputs, 1_100)).toEqual({ goal: null, facing: 0, turnToWave: true })
    // A rig that cannot walk can still turn to a wave.
    expect(travelHost.frame({ ...standing, walks: false }, { ...inputs, dragging: true }, 1_200)).toEqual({ goal: null, facing: null, turnToWave: false })
  })

  it('settles her after a drag that ended between two frames', () => {
    const travelHost = host()
    const walking: TravelStageState = { rootX: 2, mode: 'walking', legLength: 0.8, walks: true }
    travelHost.frame(walking, inputs, 1_000)
    void travelHost.bodyTools.goHome()
    expect(travelHost.frame(walking, inputs, 1_100)?.goal).not.toBeNull()
    travelHost.dragEnded(3)

    expect(travelHost.frame({ ...walking, rootX: 3 }, inputs, 1_200)?.goal).toBeNull()
    expect(travelHost.diagnostics).toMatchObject({ goalX: null, pendingGoal: null, standstill: true })
  })

  it('hands Natural the cursor beside her head only with cursor attention on, and looks while Natural fixates it', () => {
    const reports: CursorReport[] = []
    const travelHost = host({ reportCursor: batch => reports.push(...batch) })
    const near: TravelStageState = { rootX: 0, mode: 'walking', legLength: 0.8, walks: true, cursor: { x: 1, y: 0 } }
    let now = 1_000
    const step = () => travelHost.frame(near, inputs, now += 1000 / 60)
    step()
    step()
    expect(reports).toEqual([{ requestId: 1, band: 'near', opportunity: 'appeared' }])
    travelHost.naturalOrders()?.cursorEpisode({ requestId: 1, episode: { band: 'near', engaging: true, span: Number.POSITIVE_INFINITY, dwell: 0.3, cooldown: 5 } })
    for (let frame = 0; frame < 60 && !travelHost.gazeOnCursor; frame++)
      step()
    expect(travelHost.gazeOnCursor).toBe(true)

    const muted: CursorReport[] = []
    const off = host({ cursorAttention: false, reportCursor: batch => muted.push(...batch) })
    for (let frame = 0; frame < 30; frame++)
      off.frame(near, inputs, 1_000 + frame * 1000 / 60)
    expect(muted).toEqual([])
    expect(off.gazeOnCursor).toBe(false)
  })
})
