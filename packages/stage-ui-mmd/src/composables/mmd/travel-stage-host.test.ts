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

function host(debugGoal: () => { seq: number, x: number, urgency: number } | null = () => null) {
  const travelHost = new TravelStageHost({
    roamMode: () => 'stay',
    debugGoal,
    directorClockOffsetMs: () => 0,
    reportIdle: () => {},
    reportBody: () => {},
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
    const travelHost = host(() => goal)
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
    // A new request is held until the current goal has had its minimum dwell.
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
})
