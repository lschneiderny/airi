import type { SecondaryRig } from '@proj-airi/motion-driver-humanoid/secondary-solver'

import type { SweepSubstep } from './sweep-tracer'

import { COLLIDER_BOX, COLLIDER_CAPSULE, COLLIDER_SPHERE, SecondarySolver } from '@proj-airi/motion-driver-humanoid/secondary-solver'
import { describe, expect, it } from 'vitest'

import { SweepCensus } from './census'
import { SweepTracer } from './sweep-tracer'
import { sampledMinimum, sweptMinimum, SweptPair, sweptPairDistance } from './swept'
import { judgeSweep, readTarget } from './target'

type Vec3 = [number, number, number]

/** A pair with a still point sample at the origin's side and a collider moving from `from` to `to`. */
function moving(kind: number, from: { a: Vec3, b?: Vec3 }, to: { a: Vec3, b?: Vec3 }, start: Vec3, end: Vec3, radius = 0.1): SweptPair {
  const pair = new SweptPair()
  pair.shape = { kind, radius, half: [0.1, 0.1, 0.1] }
  pair.from.a.set(from.a)
  pair.from.b.set(from.b ?? from.a)
  pair.to.a.set(to.a)
  pair.to.b.set(to.b ?? to.a)
  pair.from.axes.set([1, 0, 0, 0, 1, 0, 0, 0, 1])
  pair.to.axes.set([1, 0, 0, 0, 1, 0, 0, 0, 1])
  pair.start.set(start)
  pair.end.set(end)
  pair.reach = 0.05
  return pair
}

function minimumOf(pair: SweptPair) {
  return sweptMinimum(share => pair.clearance(share), pair.lipschitz(), pair.clearance(0), pair.clearance(1))
}

describe('swept clearance', () => {
  it('finds a sample that moves through a still sphere between two clear ends', () => {
    const pair = moving(COLLIDER_SPHERE, { a: [0, 0, 0] }, { a: [0, 0, 0] }, [-1, 0, 0], [1, 0, 0])
    expect(pair.clearance(0)).toBeGreaterThan(0)
    expect(pair.clearance(1)).toBeGreaterThan(0)
    const found = minimumOf(pair)
    expect(found.minimum).toBeCloseTo(-0.15, 5)
    expect(found.share).toBeCloseTo(0.5, 5)
  })

  it('finds a capsule whose either end sweeps over a still sample', () => {
    // The capsule's first end crosses the sample; then its second end.
    const first = moving(COLLIDER_CAPSULE, { a: [-1, 0, 0], b: [-1, 2, 0] }, { a: [1, 0, 0], b: [1, 2, 0] }, [0, -0.1, 0], [0, -0.1, 0])
    expect(minimumOf(first).minimum).toBeCloseTo(-0.05, 5)
    const second = moving(COLLIDER_CAPSULE, { a: [-1, -2, 0], b: [-1, 0, 0] }, { a: [1, -2, 0], b: [1, 0, 0] }, [0, 0.1, 0], [0, 0.1, 0])
    expect(minimumOf(second).minimum).toBeCloseTo(-0.05, 5)
  })

  it('finds a graze shallower than any even step would show', () => {
    // The closest approach is 0.1495 from the centre against a contact at 0.15: a dip of 0.0005 around share 0.53,
    // in contact for a share of 0.012 only.
    const pair = moving(COLLIDER_SPHERE, { a: [0, 0, 0] }, { a: [0, 0, 0] }, [-1.06, 0.1495, 0], [0.94, 0.1495, 0])
    expect(sampledMinimum(share => pair.clearance(share), 8)).toBeGreaterThan(0)
    expect(minimumOf(pair).minimum).toBeCloseTo(-0.0005, 6)
  })

  it('finds no dip on a clear pass, and stops early without searching for the minimum', () => {
    const pair = moving(COLLIDER_BOX, { a: [0, 0, 0] }, { a: [0, 0, 0] }, [-1, 0.5, 0], [1, 0.5, 0])
    pair.evaluations = 0
    const found = minimumOf(pair)
    expect(pair.evaluations).toBeLessThan(40)
    expect(found.minimum).toBeGreaterThan(0)
    expect(found.exhausted).toBe(false)
    expect(sampledMinimum(share => pair.clearance(share), 256)).toBeGreaterThan(0.3)
  })

  it('bounds the dip it could not rule out on a sample sliding along a face', () => {
    // A face at y = 0.1 and a sample 1e-8 clear of it, sliding a whole unit along it: no dip, but none can be ruled out
    // by the bound until the steps are tiny.
    const pair = moving(COLLIDER_BOX, { a: [0, 0, 0] }, { a: [0, 0, 0] }, [-0.05, 0.15 + 1e-8, 0], [0.05, 0.15 + 1e-8, 0])
    pair.from.axes.set([1, 0, 0, 0, 1, 0, 0, 0, 1])
    const found = minimumOf(pair)
    expect(found.exhausted).toBe(true)
    expect(found.minimum).toBeGreaterThan(0)
    expect(found.floor).toBeLessThan(0)
    expect(found.floor).toBeGreaterThan(-1e-4)
  })

  it('measures two samples passing each other by their relative path', () => {
    const passing = sweptPairDistance([-1, 0, 0], [1, 0, 0], [1, 0.1, 0], [-1, 0.1, 0])
    expect(passing.distance).toBeCloseTo(0.1, 9)
    expect(passing.share).toBeCloseTo(0.5, 9)
    // Moving together, they stay apart.
    expect(sweptPairDistance([0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0]).distance).toBeCloseTo(1, 9)
  })
})

/** One free particle under a held one, carrying one sample that may touch a sphere collider. No gravity. */
function pendulum(): { rig: SecondaryRig, rest: Float64Array } {
  const rest = Float64Array.of(0, 1, 0, 0, 0, 0)
  const rig: SecondaryRig = {
    particleCount: 2,
    inverseMass: Float64Array.of(0, 1),
    damping: Float64Array.of(1, 1),
    segments: { count: 1, from: Int32Array.of(0), to: Int32Array.of(1), parent: Int32Array.of(-1), restLength: Float64Array.of(1), limit: Float64Array.of(Math.PI), restoreCompliance: Float64Array.of(Infinity), endOnly: Uint8Array.of(0) },
    links: { count: 0, a: new Int32Array(0), b: new Int32Array(0), rest: new Float64Array(0), shorten: new Float64Array(0), lengthen: new Float64Array(0), compliance: new Float64Array(0) },
    bends: { count: 0, a: new Int32Array(0), b: new Int32Array(0), c: new Int32Array(0), segment: new Int32Array(0), low: new Float64Array(0), high: new Float64Array(0) },
    samples: {
      count: 1,
      a: Int32Array.of(1),
      b: Int32Array.of(1),
      t: Float64Array.of(0),
      radius: Float64Array.of(0.05),
      carrier: Int32Array.of(-1),
      candidateStart: Int32Array.of(0),
      candidateCount: Int32Array.of(1),
      candidates: Int32Array.of(0),
      allowance: Float64Array.of(0),
      hangsFrom: new Uint8Array(1),
      ringSide: new Int8Array(1),
      group: Int32Array.of(0),
      collisionGroups: Int32Array.of(1),
      collisionMask: Int32Array.of(-1),
      rest: Float64Array.of(0, 0, 0),
    },
    colliders: { count: 1, kind: Uint8Array.of(COLLIDER_SPHERE), radius: Float64Array.of(0.1), halfExtents: new Float64Array(3), boundRadius: Float64Array.of(0.1) },
  }
  return { rig, rest }
}

/** Runs the pendulum for `frames` 60 Hz updates while a sphere moves along x by `speed` per frame, from x = `from`. */
function run(speed: number, from: number, frames: number, traced: boolean) {
  const { rig, rest } = pendulum()
  const solver = new SecondarySolver(rig, { gravity: [0, 0, 0] })
  const census = new SweepCensus(rig, () => 'all')
  const readings: ReturnType<typeof readTarget>[] = []
  const items = [{ kind: 'collider' as const, sample: 0, entry: 0, collider: 0 }]
  const tracer = traced ? new SweepTracer(solver) : null
  tracer?.listen(census.onSubstep)
  tracer?.listen((substep: SweepSubstep) => readings.push(readTarget(substep, items)))
  for (let frame = 0; frame < frames; frame++) {
    solver.basePosition.set(rest)
    const x = from + speed * frame
    solver.colliderA.set([x, 0, 0])
    solver.colliderB.set([x, 0, 0])
    solver.step(1 / 60)
  }
  tracer?.detach()
  return { solver, census, readings, items }
}

describe('sweep census on a constructed rig', () => {
  it('counts a body that jumps a still sample between substeps as a missed impact, apart from missed candidates', () => {
    // 0.4 a substep against a contact span of 0.3: every tested instant is clear, the path crosses the sample.
    const { census, readings, items } = run(1.6, -2.2, 4, true)
    const counts = census.buckets.get('all')!
    expect(counts.collider.missedImpact).toBe(1)
    expect(counts.collider.missedCandidate).toBe(0)
    expect(counts.collider.caught).toBe(0)
    expect(census.events[0]).toMatchObject({ kind: 'missed-impact', reach: 0.05 })
    expect(census.depths.get('all')!['missed-impact']).toMatchObject({ count: 1, pastHalf: 1 })
    expect(judgeSweep(readings, items).verdict).toBe('missed-impact')
  })

  it('counts a slow body as caught, with no missed impact', () => {
    const { census, readings, items } = run(0.2, -0.8, 8, true)
    const counts = census.buckets.get('all')!
    expect(counts.collider.caught).toBeGreaterThan(0)
    expect(counts.collider.missedImpact).toBe(0)
    expect(judgeSweep(readings, items).verdict).toBe('caught')
  })

  it('counts a body passing clear of the sample as clear', () => {
    const { census, readings, items } = run(0.2, 0.5, 8, true)
    expect(census.buckets.get('all')!.collider.swept).toBe(0)
    expect(judgeSweep(readings, items).verdict).toBe('clear')
  })

  it('leaves the solver output bit-identical', () => {
    const plain = run(0.2, -0.8, 8, false).solver
    const traced = run(0.2, -0.8, 8, true).solver
    expect(Array.from(traced.position)).toEqual(Array.from(plain.position))
    expect(Array.from(traced.swing)).toEqual(Array.from(plain.swing))
  })
})
