import type { ReplayUpdates } from './replay'

import { Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { carryStep, planReplay } from './plan'
import { behaviourChecks, catchUp, turnDegrees } from './report'

/** The update sequence a plan gives when the service receives `deliver(interval)` on each update, and resets and relocates where asked. */
function updatesOf(recipe: Parameters<typeof planReplay>[0], rate: number, deliver: (interval: number, k: number) => number, resetAt: (k: number) => boolean = () => false, relocatedAt: (k: number) => boolean = () => false): { plan: ReturnType<typeof planReplay>, updates: ReplayUpdates } {
  const plan = planReplay(recipe, rate, 10)
  const updates: ReplayUpdates = { wall: [], interval: [], advance: [], pose: [], root: [], offsetX: [], event: [], delta: [], reset: [], relocated: [], substeps: [], carry: [], capped: [], deflection: [], speed: [] }
  let carry = 0
  plan.updates.forEach((planned, k) => {
    const delta = deliver(planned.interval, k)
    const reset = resetAt(k)
    const step = carryStep(reset || k === 0 ? 0 : carry, delta)
    carry = step.carry
    updates.wall.push(planned.wall)
    updates.interval.push(planned.interval)
    updates.advance.push(k === 0 ? 0 : Math.min(planned.interval, 0.05))
    updates.pose.push(0)
    updates.root.push(0)
    updates.offsetX.push(0)
    updates.event.push(planned.event?.kind ?? null)
    updates.delta.push(delta)
    updates.reset.push(reset)
    updates.relocated.push(relocatedAt(k))
    updates.substeps.push(step.substeps)
    updates.carry.push(step.carry)
    updates.capped.push(step.capped)
    updates.deflection.push(0)
    updates.speed.push(0)
  })
  return { plan, updates }
}

const check = (checks: ReturnType<typeof behaviourChecks>, id: string) => checks.find(entry => entry.id === id)

describe('behaviourChecks', () => {
  it('fails a live stall whose service gets the old 2/65 s cap, and passes one that spans 50 ms in eight substeps', () => {
    const capped = updatesOf('stall-live', 60, interval => Math.min(interval, 0.05, 2 / 65))
    expect(check(behaviourChecks('stall-live', capped.plan, capped.updates), 'eight-substeps')).toMatchObject({ ok: false, saw: expect.stringContaining('7 substeps') })
    const spanned = updatesOf('stall-live', 60, interval => Math.min(interval, 0.05))
    const checks = behaviourChecks('stall-live', spanned.plan, spanned.updates)
    expect(checks.every(entry => entry.ok), JSON.stringify(checks)).toBe(true)
  })

  it('fails a direct stall whose service gets 50 ms although the pose advanced 100 ms', () => {
    const short = updatesOf('stall-direct', 60, interval => Math.min(interval, 0.05))
    short.updates.advance[short.plan.zeroUpdate] = 0.1
    const checks = behaviourChecks('stall-direct', short.plan, short.updates)
    expect(check(checks, 'eight-substeps')?.ok).toBe(true)
    expect(check(checks, 'service-delta')).toMatchObject({ ok: false, saw: '50.000 ms' })
  })

  it('finds a catch-up: an update after the stall that delivers more than its own interval', () => {
    const { plan, updates } = updatesOf('stall-direct', 60, (interval, k) => k === 0 ? interval : interval + (k === 800 ? 0.05 : 0))
    expect(catchUp(updates, plan.zeroUpdate).ok).toBe(false)
  })

  it('reports a teleport that resets as the #342 finding, and keeps a reset seek as asked', () => {
    const teleport = updatesOf('carry-teleport', 144, interval => interval, k => k === planReplay('carry-teleport', 144, 10).eventUpdate)
    const checks = behaviourChecks('carry-teleport', teleport.plan, teleport.updates)
    expect(check(checks, 'nonzero-carry')?.ok).toBe(true)
    expect(check(checks, 'rigid-relocation')?.ok).toBe(false)
    expect(check(checks, 'carry-kept')?.ok).toBe(false)
    const seek = updatesOf('seek-forward', 30, interval => interval, k => k === planReplay('seek-forward', 30, 10).eventUpdate)
    expect(behaviourChecks('seek-forward', seek.plan, seek.updates).every(entry => entry.ok)).toBe(true)
  })
})

describe('carry-kept and rigid-relocation', () => {
  it('passes a kept carry only when the substeps can tell it from a cleared one, and a relocation only when the output matches', () => {
    const e = planReplay('carry-teleport', 144, 10).eventUpdate
    const kept = updatesOf('carry-teleport', 144, interval => interval, () => false, k => k === e)
    const checks = behaviourChecks('carry-teleport', kept.plan, kept.updates, { carryBreak: null, relocation: [0, 0, 0] })
    expect(check(checks, 'carry-kept')).toMatchObject({ ok: true, saw: expect.stringContaining('the carry was kept') })
    // A solver that clears the carry at the teleport without a reset takes the cleared count at the probe.
    const dropped = updatesOf('carry-teleport', 144, interval => interval, k => k === e)
    dropped.updates.reset[e] = false
    expect(check(behaviourChecks('carry-teleport', dropped.plan, dropped.updates, { carryBreak: null, relocation: [0, 0] }), 'carry-kept')).toMatchObject({ ok: false, saw: expect.stringContaining('the carry was cleared') })
    expect(check(checks, 'rigid-relocation')?.ok).toBe(true)
    // Matching output proves nothing when the service was never told: the relocation must have reached it.
    const silent = updatesOf('carry-teleport', 144, interval => interval)
    expect(check(behaviourChecks('carry-teleport', silent.plan, silent.updates, { carryBreak: null, relocation: [0, 0] }), 'rigid-relocation')).toMatchObject({ ok: false, saw: expect.stringContaining('not relocated') })
    // A solver that dropped the carry at the teleport leaves the carry rule at some later update.
    expect(check(behaviourChecks('carry-teleport', kept.plan, kept.updates, { carryBreak: e + 1, relocation: [0, 0] }), 'carry-kept')?.ok).toBe(false)
    expect(check(behaviourChecks('carry-teleport', kept.plan, kept.updates, { carryBreak: null, relocation: [0, 0.01] }), 'rigid-relocation')?.ok).toBe(false)
    const swept = updatesOf('teleport-no-reset', 60, interval => interval)
    expect(check(behaviourChecks('teleport-no-reset', swept.plan, swept.updates, { carryBreak: null, relocation: [0.3, 0.2] }), 'sweep-detected')?.ok).toBe(true)
    expect(check(behaviourChecks('teleport-no-reset', swept.plan, swept.updates, { carryBreak: null, relocation: [0, 0] }), 'sweep-detected')?.ok).toBe(false)
  })
})

describe('turnDegrees', () => {
  it('reads a thousandth of a degree between float32 rotations', () => {
    const a = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 1)
    const b = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 1 + 0.001 * Math.PI / 180)
    expect(turnDegrees(Float32Array.from(a.toArray()), b.toArray())).toBeCloseTo(0.001, 4)
    expect(turnDegrees(a.toArray(), a.toArray().map(value => -value))).toBe(0)
  })
})
