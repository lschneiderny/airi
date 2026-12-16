import { SECONDARY_MAX_SUBSTEPS, SECONDARY_SUBSTEP } from '@proj-airi/motion-driver-humanoid/secondary-solver'
import { describe, expect, it } from 'vitest'

import { carryStep, GRID_RECIPES, LEAD_SECONDS, PIPELINE_PHYSICS_CAP, planReplay, planScoredReplay, RECOVERY_SECONDS, REPLAY_RATES, REPLAY_RECIPES, SAMPLES_PER_SECOND, TRANSITION_AT } from './plan'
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
        // Samples before the recovery clock count back from the event's time, the same at every rate.
        expect(plan.leadWall).toBe(AT)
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

  it('pauses for one second without an update and resumes on the same recording time at every rate', () => {
    for (const rate of REPLAY_RATES) {
      const plan = planReplay('pause', rate, WARMUP)
      expect(plan.zeroUpdate).toBe(plan.eventUpdate + 1)
      expect(plan.updates[plan.eventUpdate].wall).toBeCloseTo(AT + 1 / SAMPLES_PER_SECOND - 1 / rate, 12)
      expect(plan.updates[plan.zeroUpdate].wall - plan.updates[plan.eventUpdate].wall).toBeCloseTo(1, 12)
      expect(plan.updates[plan.zeroUpdate]).toMatchObject({ interval: 1 / rate, event: { kind: 'resume' } })
      expect(plan.destination.pose).toBeCloseTo(AT + 1 / SAMPLES_PER_SECOND, 12)
    }
  })

  it('gives a step between updates before the event an update of its own, and refuses one an update spans on the times the recipe shows', () => {
    const step = 5 + 1 / 60
    const plan = planReplay('none', 30, WARMUP, [step, 5])
    const at = plan.updates.findIndex(update => Math.abs(update.wall - step) < 1e-12)
    expect(plan.updates[at].interval).toBeCloseTo(1 / 60, 12)
    expect(plan.updates[at + 1]).toMatchObject({ wall: expect.closeTo(5 + 1 / 30, 12), interval: expect.closeTo(1 / 60, 12) })
    expect(plan.updates.filter(update => Math.abs(update.wall - 5) < 1e-12)).toHaveLength(1)
    expect(planReplay('none', 30, WARMUP).updates.length).toBe(plan.updates.length - 1)
    expect(() => planReplay('none', 30, WARMUP, [AT + 1 / 60])).toThrow(RangeError)
    // On the recording's grid, but after the live stall's 50 ms the 30 Hz updates show 12.1833 s and 12.2167 s.
    expect(() => planReplay('stall-live', 30, WARMUP, [AT + 0.2])).toThrow(RangeError)
    expect(planReplay('stall-live', 60, WARMUP, [AT + 0.2]).updates).toHaveLength(planReplay('stall-live', 60, WARMUP).updates.length)
    // After a cut the root clock plays on from the event while the pose clock shows half a second later.
    expect(() => planReplay('cut', 30, WARMUP, [AT + 1 / 60])).toThrow(/root clock/)
    expect(() => planReplay('cut', 60, WARMUP, [AT + 1 / 60])).not.toThrow()
  })

  it('lists as grid recipes exactly those with an update at every frame of the rate\'s grid and none between', () => {
    for (const rate of REPLAY_RATES) {
      const onGrid = REPLAY_RECIPES.filter(recipe => planReplay(recipe, rate, WARMUP).updates.every((update, k) => Math.abs(update.wall * rate - k) < 1e-6))
      expect(onGrid).toEqual(GRID_RECIPES)
    }
  })

  it('jumps the pose and the root as each recipe names', () => {
    const event = (recipe: typeof REPLAY_RECIPES[number]) => planReplay(recipe, 60, WARMUP).updates.find(update => update.event)?.event
    expect(event('seek-forward')).toEqual({ kind: 'jump', reason: 'seek', pose: AT + 1, root: AT + 1 })
    expect(event('seek-backward')).toEqual({ kind: 'jump', reason: 'seek', pose: AT - 1, root: AT - 1 })
    expect(event('cut')).toEqual({ kind: 'jump', reason: 'cut', pose: AT + 0.5, root: AT })
    expect(event('wrap')).toEqual({ kind: 'jump', reason: 'wrap', pose: WARMUP, root: AT })
    expect(event('teleport')).toEqual({ kind: 'teleport', announced: true })
    expect(event('teleport-no-reset')).toEqual({ kind: 'teleport', announced: false })
    expect(event('none')).toBeUndefined()
  })

  it('follows the constructed teleport with an update whose substeps tell a kept carry from a cleared one, with the pipeline\'s cap and without it', () => {
    for (const rate of REPLAY_RATES) {
      for (const cap of [PIPELINE_PHYSICS_CAP, Number.POSITIVE_INFINITY]) {
        const plan = planReplay('carry-teleport', rate, WARMUP)
        const deliver = (k: number) => Math.min(plan.updates[k].interval, cap)
        let carry = 0
        for (let k = 0; k < plan.eventUpdate; k++)
          carry = carryStep(carry, deliver(k)).carry
        const e = plan.eventUpdate
        const kept = carryStep(carryStep(carry, deliver(e)).carry, deliver(e + 1)).substeps
        const cleared = carryStep(carryStep(0, deliver(e)).carry, deliver(e + 1)).substeps
        expect(kept, `${rate} Hz, cap ${cap}`).not.toBe(cleared)
        // The probe and the update after it return to the recovery clock's grid.
        expect(plan.updates[e + 2].wall - plan.updates[e].wall).toBeCloseTo(2 / rate, 12)
        expect(plan.updates[e + 1].interval).toBeLessThan(Math.min(1 / rate, PIPELINE_PHYSICS_CAP))
      }
    }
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

describe('planScoredReplay', () => {
  it('steps every rate through the whole recording and puts every common sample of the scored span on an update', () => {
    for (const rate of REPLAY_RATES) {
      const plan = planScoredReplay(rate, WARMUP, WARMUP + 5)
      expect(plan.recipe).toBe('none')
      expect(plan.updates.at(-1)!.wall).toBeCloseTo(WARMUP + 5, 9)
      expect(plan.updates[plan.zeroUpdate].wall).toBeCloseTo(WARMUP, 9)
      const samples = commonSamples(plan.updates.map(update => update.wall), plan)
      expect(samples.filter(sample => sample.update === null)).toEqual([])
    }
  })

  it('adds the recording\'s off-grid steps between the rate\'s own and keeps each interval the time since the update before', () => {
    const plan = planScoredReplay(30, WARMUP, WARMUP + 1, [WARMUP + 0.01, WARMUP + 0.5, WARMUP + 0.01])
    const walls = plan.updates.map(update => update.wall)
    expect(walls.filter(wall => Math.abs(wall - (WARMUP + 0.01)) < 1e-9)).toHaveLength(1)
    // 0.5 s is on the 30 Hz grid, so it adds no update.
    expect(walls).toHaveLength(30 * (WARMUP + 1) + 2)
    for (let k = 1; k < walls.length; k++)
      expect(plan.updates[k].interval).toBeCloseTo(walls[k] - walls[k - 1], 12)
  })

  it('refuses a recording that ends before its scored span starts', () => {
    expect(() => planScoredReplay(60, WARMUP, WARMUP)).toThrow(RangeError)
  })
})
