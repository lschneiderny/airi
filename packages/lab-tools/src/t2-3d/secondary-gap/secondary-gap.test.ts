import type { SecondaryRig } from '@proj-airi/motion-driver-humanoid/secondary-solver'

import type { TracedSubstep } from './tracer'
import type { GapFrame, GapOnset } from './verdict'

import { COLLIDER_SPHERE, SecondarySolver } from '@proj-airi/motion-driver-humanoid/secondary-solver'
import { describe, expect, it } from 'vitest'

import { cellOffset, sheetCells } from './sheet-cells'
import { colliderDistance } from './solver-view'
import { SolverGapTracer } from './tracer'
import { summarizeGap } from './verdict'

/**
 * A sheet of two hanging bones, heads 0 and 1 held by the skeleton, ends 2 and 3 free, with links across the heads and
 * the ends. Each bone has an end and a middle sample; sample 0 may touch the sphere collider, the others may not. The
 * collider sits far below unless a test moves it.
 */
function sheet(): { rig: SecondaryRig, rest: Float64Array } {
  const rest = Float64Array.of(0, 0, 0, 1, 0, 0, 1, -1, 0, 0, -1, 0)
  const samples = [
    { a: 3, b: 3, t: 0, colliders: [0] },
    { a: 0, b: 3, t: 0.5, colliders: [0] },
    { a: 2, b: 2, t: 0, colliders: [0] },
    { a: 1, b: 2, t: 0.5, colliders: [0] },
  ]
  const entries = samples.flatMap(sample => sample.colliders)
  const rig: SecondaryRig = {
    particleCount: 4,
    inverseMass: Float64Array.of(0, 0, 1, 1),
    damping: Float64Array.of(0.5, 0.5, 0.5, 0.5),
    segments: {
      count: 2,
      from: Int32Array.of(0, 1),
      to: Int32Array.of(3, 2),
      parent: Int32Array.of(-1, -1),
      restLength: Float64Array.of(1, 1),
      limit: Float64Array.of(Math.PI, Math.PI),
      restoreCompliance: Float64Array.of(Infinity, Infinity),
      endOnly: Uint8Array.of(0, 0),
    },
    links: { count: 2, a: Int32Array.of(0, 3), b: Int32Array.of(1, 2), rest: Float64Array.of(1, 1), shorten: Float64Array.of(0, 0), lengthen: Float64Array.of(0, 0), compliance: Float64Array.of(0, 0) },
    bends: { count: 0, a: new Int32Array(0), b: new Int32Array(0), c: new Int32Array(0), segment: new Int32Array(0), low: new Float64Array(0), high: new Float64Array(0) },
    samples: {
      count: samples.length,
      a: Int32Array.from(samples, sample => sample.a),
      b: Int32Array.from(samples, sample => sample.b),
      t: Float64Array.from(samples, sample => sample.t),
      radius: Float64Array.from(samples, (_, s) => s < 2 ? 0.1 : 0.2),
      carrier: Int32Array.from(samples, () => -1),
      candidateStart: Int32Array.from(samples, (_, s) => s),
      candidateCount: Int32Array.from(samples, sample => sample.colliders.length),
      candidates: Int32Array.from(entries),
      allowance: Float64Array.from(entries, (_, k) => k === 2 ? 0.05 : 0),
      hangsFrom: new Uint8Array(entries.length),
      ringSide: new Int8Array(entries.length),
      group: new Int32Array(samples.length),
      collisionGroups: Int32Array.from(samples, () => 1),
      collisionMask: Int32Array.from(samples, () => -1),
      rest: Float64Array.from(samples.flatMap(sample => [0, 1, 2].map(k => rest[sample.a * 3 + k] + (rest[sample.b * 3 + k] - rest[sample.a * 3 + k]) * sample.t))),
    },
    colliders: { count: 1, kind: Uint8Array.of(COLLIDER_SPHERE), radius: Float64Array.of(0.3), halfExtents: new Float64Array(3), boundRadius: Float64Array.of(0.3) },
  }
  return { rig, rest }
}

function pose(solver: SecondarySolver, rest: Float64Array, collider: readonly [number, number, number]): void {
  solver.basePosition.set(rest)
  solver.colliderA.set(collider)
  solver.colliderB.set(collider)
  solver.colliderQuaternion.set([0, 0, 0, 1])
}

describe('sheet cells', () => {
  it('finds the cell two linked bones span', () => {
    expect(sheetCells(sheet().rig, new Set([3]))).toEqual([{ segments: [0, 1], corners: [0, 1, 2, 3] }])
  })

  it('measures a point off a tapered cell only where the cell lies under it', () => {
    const tapered = [[0, 0, 0], [1, 0, 0], [0.6, -1, 0], [0.4, -1, 0]] as const
    expect(Math.abs(cellOffset(tapered, [0.5, -0.5, 0.3])!)).toBeCloseTo(0.3)
    // Inside the parallelogram of the first three corners, outside the narrowing cell.
    expect(cellOffset(tapered, [0.9, -0.9, 0.3])).toBeNull()
  })
})

describe('collider distance', () => {
  it('measures a sphere from its surface, negative inside', () => {
    const { rig } = sheet()
    expect(colliderDistance(rig, [0, 0, 0], [0, 0, 0], new Float64Array(9), 0, 1, 0, 0)).toBeCloseTo(0.7)
    expect(colliderDistance(rig, [0, 0, 0], [0, 0, 0], new Float64Array(9), 0, 0.1, 0, 0)).toBeCloseTo(-0.2)
  })
})

describe('solver gap tracer', () => {
  it('records a traced sample pushed out of a collider and leaves the solver\'s results unchanged', () => {
    const { rig, rest } = sheet()
    const plain = new SecondarySolver(rig)
    const traced = new SecondarySolver(rig)
    const tracer = new SolverGapTracer(traced, [{ sample: 0, entry: 0 }, { sample: 2, entry: 2 }])
    const updates: (TracedSubstep[] | null)[] = []
    let target: [number, number, number] = [0, -3, 0]
    for (let frame = 0; frame < 30; frame++) {
      // The collider swings in onto the free end of the first bone, where it hangs when the collider arrives.
      if (frame === 10)
        target = [plain.position[9] + 0.05, plain.position[10], plain.position[11]]
      const collider = frame < 10 ? [0, -3, 0] as const : target
      for (const solver of [plain, traced])
        pose(solver, rest, collider)
      tracer.armed = frame >= 10
      plain.step(1 / 60)
      traced.step(1 / 60)
      updates.push(tracer.last?.substeps ?? null)
    }
    tracer.detach()
    expect(Array.from(traced.position)).toEqual(Array.from(plain.position))
    expect(Array.from(traced.swing)).toEqual(Array.from(plain.swing))
    expect(updates.slice(0, 10).every(update => update === null)).toBe(true)
    const first = updates[10]!
    expect(first).toHaveLength(4)
    // The collider sweeps in over the update's substeps; it reaches the sample on the last one, at the update's pose.
    const last = first[3]
    expect(last.at).toBe(1)
    expect(last.active).toEqual([true, true])
    expect(last.mobile).toEqual([true, true])
    expect(last.clearance.integrated[0]).toBeLessThan(0)
    expect(last.clearance.collided[0]).toBeGreaterThan(last.clearance.integrated[0])
    // The second traced sample is a radius 0.2 sample on the other bone, clear of the collider.
    expect(last.clearance.integrated[1]).toBeGreaterThan(0)
    expect(Object.hasOwn(traced, 'step')).toBe(false)
  })
})

describe('summarizeGap', () => {
  const substep = (integrated: number, final: number, active = true, mobile = true): TracedSubstep => ({ at: 1, active: [active], mobile: [mobile], clearance: { integrated: [integrated], collided: [final], contacted: [final], final: [final] } })
  const frame = (n: number, meshDepth: number, ...substeps: TracedSubstep[]): GapFrame => ({ frame: n, meshDepth, substeps })
  const onset: GapOnset = { nearestShare: 3, eligibleDepth: 0.1, disabledDepth: null, nearestRadius: 0.3, sheetOffset: null }

  it('calls a crossing no sample reached, away from every sample, a support gap', () => {
    expect(summarizeGap([frame(1, -0.2, substep(0.4, 0.4)), frame(2, 0.1, substep(0.3, 0.3))], 1, onset).verdict).toBe('support-gap')
  })

  it('tells a mesh hanging off its sheet from a gap in the sheet', () => {
    expect(summarizeGap([frame(1, 0.1, substep(0.3, 0.3))], 1, { ...onset, sheetOffset: 0.9 }).verdict).toBe('mesh-off-sheet')
    expect(summarizeGap([frame(1, 0.1, substep(0.3, 0.3))], 1, { ...onset, sheetOffset: 0.1 }).verdict).toBe('support-gap')
  })

  it('puts a crossing deeper in a body the triangle may not touch before a sample the solver pushed out, not before its own failures', () => {
    const deeper = { ...onset, disabledDepth: 0.5 }
    expect(summarizeGap([frame(1, 0.1, substep(-0.1, 0))], 1, deeper).verdict).toBe('disabled-body')
    expect(summarizeGap([frame(1, 0.1, substep(-0.1, -0.05))], 1, deeper).verdict).toBe('unresolved-contact')
    expect(summarizeGap([frame(1, 0.1, substep(-0.1, -0.1, false))], 1, deeper).verdict).toBe('candidate-missed')
  })

  it('tells a sample the solver did not test from one it pushed out or left inside', () => {
    expect(summarizeGap([frame(1, 0.1, substep(-0.1, -0.1, false))], 1, onset).verdict).toBe('candidate-missed')
    expect(summarizeGap([frame(1, 0.1, substep(-0.1, 0))], 1, onset).verdict).toBe('held-sample-mesh-crossed')
    expect(summarizeGap([frame(1, 0.1, substep(-0.1, -0.05))], 1, onset).verdict).toBe('unresolved-contact')
  })

  it('counts a pinned sample inside a body neither as missed nor as pushed, since the solver skips it', () => {
    for (const active of [true, false]) {
      const summary = summarizeGap([frame(1, 0.1, substep(-0.1, -0.1, active, false))], 1, onset)
      expect([summary.missedTests, summary.engagedFrames.length, summary.verdict]).toEqual([0, 0, 'support-gap'])
    }
  })

  it('calls no coverage gap where the crossing lies outside every body the triangle may touch', () => {
    expect(summarizeGap([frame(1, 0.1, substep(0.3, 0.3))], 1, { ...onset, eligibleDepth: -0.05 }).verdict).toBe('outside-bodies')
  })

  it('says only that no sample reached the body when the crossing\'s place is unknown', () => {
    expect(summarizeGap([frame(1, 0.1, substep(0.3, 0.3))], 1, { ...onset, nearestShare: null, sheetOffset: null }).verdict).toBe('no-contact')
  })

  it('calls a crossing a sample covers, while no sample reached the body, a mesh off its sample', () => {
    expect(summarizeGap([frame(1, 0.1, substep(0.3, 0.3))], 1, { ...onset, nearestShare: 0.8 }).verdict).toBe('mesh-off-sample')
  })
})
