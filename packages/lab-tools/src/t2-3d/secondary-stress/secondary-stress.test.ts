import { SECONDARY_SUBSTEP } from '@proj-airi/motion-driver-humanoid/secondary-solver'
import { describe, expect, it } from 'vitest'

import { bodyState, COMMON_STEP, motionRecipe } from './motion'
import { buildStressReport } from './report'
import { buildRig, RIGS } from './rigs'
import { driveSolver } from './run'

const RATES = [30, 60, 144]

describe('motionRecipe', () => {
  it('draws the same movement for the same seed and a different one for another seed', () => {
    expect(motionRecipe('reversal', 2, 7)).toEqual(motionRecipe('reversal', 2, 7))
    expect(motionRecipe('reversal', 2, 8).drawn.angle.value).not.toBe(motionRecipe('reversal', 2, 7).drawn.angle.value)
  })

  it('ends on a time every rate updates at, still', () => {
    for (const kind of ['turn', 'stop', 'jump', 'crouch', 'reversal'] as const) {
      const recipe = motionRecipe(kind, 3, 1)
      expect(recipe.duration / COMMON_STEP).toBeCloseTo(Math.round(recipe.duration / COMMON_STEP), 9)
      expect(bodyState(recipe, recipe.motionEnd + 0.1)).toEqual(bodyState(recipe, recipe.duration))
    }
  })
})

describe('secondary stress', () => {
  it('builds seven rigs, of which only the free sphere-contact chains suit the offline reference', () => {
    const built = RIGS.map(buildRig)
    expect(built).toHaveLength(7)
    expect(built.filter(rig => rig.referenceGaps.length === 0).map(rig => rig.spec.id)).toEqual(['ponytail', 'hanging-ornament'])
  })

  it('leaves every rig at rest under a still body at each rate', () => {
    const { report } = buildStressReport({ seed: 1, rates: RATES, only: RIGS.map(rig => `${rig.id}/control`) })
    for (const stressCase of report.cases) {
      for (const rate of stressCase.byRate) {
        expect(rate.penetration.episodes, `${stressCase.id} ${rate.hz} Hz`).toBe(0)
        expect(Math.max(...rate.chains.map(chain => chain.peakSwingShare)), `${stressCase.id} ${rate.hz} Hz`).toBeLessThan(1e-9)
      }
    }
  })

  it('finds a dropped collider pair, with its interval and the movement behind it', () => {
    const only = ['wide-skirt/crouch/2']
    const clean = buildStressReport({ seed: 1, rates: [60], only }).report.cases[0].byRate[0].penetration
    const faulted = buildStressReport({ seed: 1, rates: [60], only, fault: 'drop-collider-pairs' }).report.cases[0].byRate[0].penetration
    expect(clean.worst!.peakDepthShareOfRadius).toBeLessThan(0.5)
    expect(faulted.worst!.peakDepthShareOfRadius).toBeGreaterThan(2)
    expect(faulted.worst!.pair).toMatch(/~ thigh-/)
    expect(faulted.first!.input.event?.name).toBe('crouch down')
  })

  it('gives every rate the same inputs at common times and reads its solver state on the substep grid', () => {
    const { report } = buildStressReport({ seed: 1, rates: RATES, only: ['twin-braids/reversal/2'] })
    for (const rate of report.cases[0].byRate.filter(entry => entry.againstBaseline))
      expect(rate.againstBaseline!.largestInputDifference).toBe(0)
    const built = buildRig(RIGS.find(rig => rig.id === 'twin-braids')!)
    const run = driveSolver(built, motionRecipe('reversal', 2, 1), 144)
    run.stateTimes.forEach((t, k) => {
      expect(t / SECONDARY_SUBSTEP).toBeCloseTo(Math.round(t / SECONDARY_SUBSTEP), 6)
      expect(run.times[k] - t).toBeGreaterThanOrEqual(-1e-12)
      expect(run.times[k] - t).toBeLessThan(SECONDARY_SUBSTEP)
    })
  })

  it('replays one case alone exactly as it ran among others, and repeats to the same digest', () => {
    const only = ['ponytail/jump/2', 'loose-sleeve/turn/2']
    const together = buildStressReport({ seed: 3, rates: RATES, only }).report
    const alone = buildStressReport({ seed: 3, rates: RATES, only: ['loose-sleeve/turn/2'] }).report
    expect(alone.cases[0]).toEqual(together.cases[1])
    expect(buildStressReport({ seed: 3, rates: RATES, only }).report.digest).toBe(together.digest)
  })

  it.each([1, 3])('compares turn %i at shared updates without stepping past the reference at 50 Hz', (level) => {
    const [turn] = buildStressReport({ seed: 1, rates: [50, 60], only: [`ponytail/turn/${level}`] }).report.cases
    const rate = turn.byRate[0]
    expect(rate.updates / rate.hz).toBeLessThanOrEqual(turn.recipe.duration)
    expect((rate.updates + 1) / rate.hz).toBeGreaterThan(turn.recipe.duration)
    expect(rate.againstBaseline!.sharedUpdates).toBeGreaterThan(1)
    expect(rate.againstBaseline!.largestInputDifference).toBe(0)
  })

  it('refuses a rate whose updates the solver would cap', () => {
    expect(() => buildStressReport({ seed: 1, rates: [24], only: ['ponytail/control'] })).toThrow(/cap/)
  })
})
