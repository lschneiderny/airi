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

function host() {
  const travelHost = new TravelStageHost({
    roamMode: () => 'stay',
    debugGoal: () => null,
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
})
