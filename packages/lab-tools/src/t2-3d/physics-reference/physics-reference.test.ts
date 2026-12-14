import type { ContactFixture, PendulumFixture } from './fixtures'

import { SECONDARY_SUBSTEP } from '@proj-airi/motion-driver-humanoid/secondary-solver'
import { describe, expect, it } from 'vitest'

import { fixtures } from './fixtures'
import { simulateReference } from './reference'
import { buildPhysicsReferenceReport } from './report'
import { detectBetweenStepMisses, particleTrack, runSolver } from './sweep'

const states = (...points: [number, number, number][]): Float64Array[] => points.map(p => Float64Array.from(p))

describe('detectBetweenStepMisses', () => {
  it('finds a crossing whose two end states are clear, with its entry and exit', () => {
    // An injected miss: the collider jumps from x = -2 to x = 2 past a sample at the origin, 0.5 off its path.
    const reading = detectBetweenStepMisses([0, 1], states([0, 0, 0], [0, 0, 0]), states([-2, 0, 0.5], [2, 0, 0.5]), 1)
    expect(reading.overlappingStates).toBe(0)
    expect(reading.betweenStepMisses).toHaveLength(1)
    const [miss] = reading.betweenStepMisses
    const half = Math.sqrt(1 - 0.25) / 4
    expect(miss.enter).toBeCloseTo(0.5 - half, 12)
    expect(miss.exit).toBeCloseTo(0.5 + half, 12)
    expect(miss.depth).toBeCloseTo(0.5, 12)
  })

  it('spares a near miss and a crossing a state already touches', () => {
    expect(detectBetweenStepMisses([0, 1], states([0, 0, 0], [0, 0, 0]), states([-2, 0, 1.05], [2, 0, 1.05]), 1).betweenStepMisses).toEqual([])
    const touching = detectBetweenStepMisses([0, 1, 2], states([0, 0, 0], [0, 0, 0], [0, 0, 0]), states([-2, 0, 0.5], [-1, 0, 0], [2, 0, 0.5]), 1)
    expect(touching.overlappingStates).toBe(1)
    expect(touching.betweenStepMisses).toEqual([])
  })
})

describe('simulateReference', () => {
  it('follows the closed-form damped pendulum and converges as its step shrinks', () => {
    const fixture = fixtures().find(f => f.kind === 'pendulum') as PendulumFixture
    const rate = -Math.log(1 - 0.9)
    const omegaD = Math.sqrt(98 / fixture.length - rate * rate / 4)
    const theta = (t: number): number => fixture.startAngle * Math.exp(-rate * t / 2) * (Math.cos(omegaD * t) + rate / (2 * omegaD) * Math.sin(omegaD * t))
    const run = (r: number) => simulateReference(fixture.model, fixture.inputs, { dt: SECONDARY_SUBSTEP / r, duration: 1, recordEvery: r * 4 })
    const coarse = run(2)
    const fine = run(8)
    const angle = (state: Float64Array): number => Math.atan2(state[3], -state[4])
    const error = Math.max(...fine.times.map((t, k) => Math.abs(angle(fine.positions[k]) - theta(t))))
    // Within the closed form's own small-angle error, about theta0^3 / 16 per radian of phase.
    expect(error).toBeLessThan(1e-4)
    const refinement = Math.max(...fine.times.map((_t, k) => Math.abs(angle(fine.positions[k]) - angle(coarse.positions[k]))))
    expect(refinement).toBeLessThan(1e-7)
    expect(fine.worstConstraintError).toBeLessThan(1e-10)
  })

  it('finds the fast crossing at the closed-form entry, and never tests an excluded pair', () => {
    const all = fixtures()
    const fast = all.find(f => f.id === 'garment-fast-crossing') as ContactFixture
    const dt = SECONDARY_SUBSTEP / 8
    const run = simulateReference(fast.model, fast.inputs, { dt, duration: 0.3, recordEvery: 8 })
    const enter = fast.crossing - Math.sqrt(1 - fast.offset ** 2) / fast.speed
    const [first] = run.contacts[0].intervals
    expect(first[0]).toBeLessThanOrEqual(enter)
    expect(first[0] + dt).toBeGreaterThanOrEqual(enter)

    const excluded = all.find(f => f.id === 'garment-excluded') as ContactFixture
    // One step per substep jumps the same crossing: the hit is found along the path but left unanswered, and said so.
    const coarse = simulateReference(fast.model, fast.inputs, { dt: SECONDARY_SUBSTEP, duration: 0.3, recordEvery: 1 })
    expect(coarse.contacts[0].unanswered).toEqual(coarse.contacts[0].intervals)
    expect(coarse.contacts[0].intervals).toHaveLength(1)

    const still = simulateReference(excluded.model, excluded.inputs, { dt, duration: 0.3, recordEvery: 8 })
    expect(still.contacts).toEqual([])
    expect(Math.max(...particleTrack(still.positions, 1).map(p => Math.abs(p[0]) + Math.abs(p[2])))).toBe(0)
  })
})

describe('runSolver', () => {
  it('leaves a sample untouched when its collider jumps over it between substeps', () => {
    const fast = fixtures().find(f => f.id === 'garment-fast-crossing') as ContactFixture
    const run = runSolver(fast.model, fast.inputs, 60, 0.5)
    expect(run.substeps.slice(1).every(count => count === 4)).toBe(true)
    expect(Math.max(...particleTrack(run.positions, 1).map(p => Math.hypot(p[0], p[1] + 4, p[2])))).toBeLessThan(1e-9)
  })
})

describe('buildPhysicsReferenceReport', () => {
  it('reports the hair tip difference with two resolutions and leaves the convergence order unknown', () => {
    const [hair] = buildPhysicsReferenceReport({ only: ['hair-abrupt-turn'], resolutions: [2, 4] }).fixtures
    if (hair.kind !== 'chain')
      throw new Error('Expected the hair chain')
    expect(hair.numerical.observedOrder).toBeNull()
    expect(hair.numerical.uncertainty).toBe(hair.numerical.convergence[0].maxTipDifference)
  })

  it('classifies each contact control as it was built, with the same digest on a repeat', () => {
    const only = ['garment-fast-crossing', 'garment-slow-crossing', 'garment-near-miss', 'garment-excluded']
    const first = buildPhysicsReferenceReport({ only, resolutions: [2, 4] })
    const contacts = first.fixtures.filter(f => f.kind === 'contact')
    expect(contacts.map(f => [f.id, f.classification, f.geometricCrossing, f.solverResponse])).toEqual([
      ['garment-fast-crossing', 'between-step-miss', true, false],
      ['garment-slow-crossing', 'caught', true, true],
      ['garment-near-miss', 'clear', false, false],
      ['garment-excluded', 'excluded', false, false],
    ])
    expect(buildPhysicsReferenceReport({ only, resolutions: [2, 4] }).digest).toBe(first.digest)
    expect(() => buildPhysicsReferenceReport({ only, resolutions: [2, 2] })).toThrow(/distinct/)
  })
})
