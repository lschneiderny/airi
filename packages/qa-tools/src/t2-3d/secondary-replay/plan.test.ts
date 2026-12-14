import { SECONDARY_MAX_SUBSTEPS, SECONDARY_SUBSTEP } from '@proj-airi/motion-driver-humanoid/secondary-solver'
import { describe, expect, it } from 'vitest'

import { carryStep, LEAD_SECONDS, planReplay, RECOVERY_SECONDS, REPLAY_RATES, REPLAY_RECIPES, SAMPLES_PER_SECOND, TRANSITION_AT } from './plan'
import { commonSamples } from './report'

const WARMUP = 10
const AT = WARMUP + TRANSITION_AT

describe('planReplay', () => {
  it('puts the event at the same elapsed time at every rate, and every common sample on an update', () => {
    for (const recipe of REPLAY_RECIPES) {
      for (const rate of REPLAY_RATES) {
        const plan = planReplay(recipe, rate, WARMUP)
        const { updates } = plan
        expect(updates[0]).toEqual({ wall: 0, interval: 1 / rate, event: null })
        // Each update's interval is the time since the one before.
        for (let k = 1; k < updates.length; k++) {
          if (recipe !== 'pause' || k !== plan.zeroUpdate)
            expect(updates[k].wall - updates[k - 1].wall).toBeCloseTo(updates[k].interval, 12)
        }
        expect(updates.at(-1)!.wall - updates[plan.zeroUpdate].wall).toBeCloseTo(RECOVERY_SECONDS, 9)
        const samples = commonSamples(updates.map(update => update.wall), plan)
        expect(samples).toHaveLength((LEAD_SECONDS + RECOVERY_SECONDS) * SAMPLES_PER_SECOND + 1)
        // A pause leaves no gap among the samples: they count back from its last update.
        expect(samples.filter(sample => sample.update === null)).toEqual([])
      }
    }
  })

  it('stalls once for 100 ms: live playback plays on 50 ms, the direct stall 100 ms', () => {
    for (const rate of REPLAY_RATES) {
      for (const recipe of ['stall-live', 'stall-direct'] as const) {
        const plan = planReplay(recipe, rate, WARMUP)
        const stall = plan.updates[plan.zeroUpdate]
        expect(plan.before).toEqual({ update: plan.zeroUpdate - 1, pose: AT })
        expect(plan.updates[plan.zeroUpdate - 1].wall).toBeCloseTo(AT, 12)
        expect(stall).toEqual({ wall: AT + 0.1, interval: 0.1, event: { kind: recipe } })
        expect(plan.updates.filter(update => update.interval > 1 / rate + 1e-12)).toEqual([stall])
        expect(plan.destination.pose).toBeCloseTo(AT + (recipe === 'stall-live' ? 0.05 : 0.1), 12)
      }
    }
  })

  it('pauses for one second without an update and resumes with an ordinary interval', () => {
    const plan = planReplay('pause', 144, WARMUP)
    expect(plan.zeroUpdate).toBe(plan.eventUpdate + 1)
    expect(plan.updates[plan.zeroUpdate].wall - plan.updates[plan.eventUpdate].wall).toBeCloseTo(1, 12)
    expect(plan.updates[plan.zeroUpdate]).toMatchObject({ interval: 1 / 144, event: { kind: 'resume' } })
  })

  it('jumps the pose and the root as each recipe names', () => {
    const event = (recipe: typeof REPLAY_RECIPES[number]) => planReplay(recipe, 60, WARMUP).updates.find(update => update.event)?.event
    expect(event('seek-forward')).toEqual({ kind: 'jump', reason: 'seek', pose: AT + 1, root: AT + 1 })
    expect(event('seek-backward')).toEqual({ kind: 'jump', reason: 'seek', pose: AT - 1, root: AT - 1 })
    expect(event('cut')).toEqual({ kind: 'jump', reason: 'cut', pose: AT + 0.5, root: AT })
    expect(event('wrap')).toEqual({ kind: 'jump', reason: 'wrap', pose: WARMUP, root: AT })
    expect(event('teleport')).toEqual({ kind: 'teleport', reset: true })
    expect(event('teleport-no-reset')).toEqual({ kind: 'teleport', reset: false })
    expect(event('none')).toBeUndefined()
  })

  it('carries time into the constructed teleport at every rate', () => {
    for (const rate of REPLAY_RATES) {
      const plan = planReplay('carry-teleport', rate, WARMUP)
      let carry = 0
      for (let k = 1; k < plan.eventUpdate; k++)
        carry = carryStep(carry, plan.updates[k].interval).carry
      expect(carry, `${rate} Hz`).toBeGreaterThan(SECONDARY_SUBSTEP / 4)
    }
  })
})

describe('carryStep', () => {
  it('counts whole substeps, carries the rest, and drops the rest of a capped update', () => {
    expect(carryStep(0, 1 / 60)).toEqual({ substeps: 4, capped: false, carry: expect.closeTo(0, 12) })
    const stalled = carryStep(0.001, 2 / 65)
    expect(stalled.substeps).toBe(7)
    expect(stalled.carry).toBeCloseTo(0.001 + 2 / 65 - 7 * SECONDARY_SUBSTEP, 12)
    expect(carryStep(0.003, 0.1)).toEqual({ substeps: SECONDARY_MAX_SUBSTEPS, capped: true, carry: 0 })
    expect(carryStep(0.002, 0)).toEqual({ substeps: 0, capped: false, carry: 0.002 })
  })
})
