import type { SecondaryRig } from '@proj-airi/motion-driver-humanoid/secondary-solver'

import type { SolverView } from '../secondary-gap/solver-view'
import type { SweepSubstep } from './sweep-tracer'

import { COLLIDER_BOX, COLLIDER_CAPSULE, COLLIDER_SPHERE, SecondarySolver } from '@proj-airi/motion-driver-humanoid/secondary-solver'
import { describe, expect, it } from 'vitest'

import { SweepCensus } from './census'
import { SweepTracer } from './sweep-tracer'
import { placedDistance, sampledMinimum, sweptMinimum, SweptPair, sweptPairDistance } from './swept'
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

  it('turns a box rigidly along the shortest arc and bounds the dip of its sweeping end', () => {
    // A bar turning a quarter turn, about an axis tipped off z, past a still sample near its tip: the sample sits clear
    // of the bar at both ends and inside it on the way.
    const quarter = Math.SQRT1_2
    const pair = moving(COLLIDER_BOX, { a: [0, 0, 0] }, { a: [0, 0, 0] }, [0.36 * Math.cos(Math.PI / 6), 0.36 * Math.sin(Math.PI / 6), 0], [0.36 * Math.cos(Math.PI / 6), 0.36 * Math.sin(Math.PI / 6), 0])
    pair.shape = { kind: COLLIDER_BOX, radius: 0, half: [0.4, 0.05, 0.05] }
    pair.to.axes.set([0, quarter, quarter, -1, 0, 0, 0, -quarter, quarter])
    pair.turnBox()
    expect(pair.clearance(0)).toBeCloseTo(placedDistance(pair.shape, pair.from, pair.start[0], pair.start[1], pair.start[2]) - pair.reach, 9)
    expect(pair.clearance(1)).toBeCloseTo(placedDistance(pair.shape, pair.to, pair.start[0], pair.start[1], pair.start[2]) - pair.reach, 9)
    expect(pair.clearance(0)).toBeGreaterThan(0)
    expect(pair.clearance(1)).toBeGreaterThan(0)
    const found = minimumOf(pair)
    expect(found.exhausted).toBe(false)
    // The bound holds: dense sampling finds nothing deeper than the search, and the search finds the same dip.
    const dense = sampledMinimum(share => pair.clearance(share), 4096)
    expect(found.minimum).toBeLessThan(0)
    expect(dense).toBeGreaterThan(found.minimum - 1e-6)
    expect(found.minimum).toBeCloseTo(dense, 4)
  })

  it('measures two samples passing each other by their relative path', () => {
    const passing = sweptPairDistance([-1, 0, 0], [1, 0, 0], [1, 0.1, 0], [-1, 0.1, 0])
    expect(passing.distance).toBeCloseTo(0.1, 9)
    expect(passing.share).toBeCloseTo(0.5, 9)
    // Moving together, they stay apart.
    expect(sweptPairDistance([0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0]).distance).toBeCloseTo(1, 9)
  })
})

describe('sweep verdicts', () => {
  const item = { kind: 'collider' as const, sample: 0, entry: 0, collider: 0 }
  const reading = (fields: { tested: boolean, mobile: boolean, start: number, swept: number, integrated: number, final: number }) => ({ update: 0, substep: 0, items: [{ ...fields, closest: fields.swept, exhausted: false, floor: fields.swept }] })

  it('tells a mobile sample leaving an overlap before its test apart from an immobile one', () => {
    const leaving = { tested: true, start: -0.1, swept: -0.1, integrated: 0.1, final: 0.1 }
    expect(judgeSweep([reading({ ...leaving, mobile: true })], [item]).verdict).toBe('separated')
    expect(judgeSweep([reading({ ...leaving, mobile: false })], [item]).verdict).toBe('immobile')
  })

  it('reports an empty window as no data, and a search that ran out as inconclusive', () => {
    expect(judgeSweep([], [item]).verdict).toBe('no-data')
    const open = { update: 0, substep: 0, items: [{ tested: true, mobile: true, start: 0.01, integrated: 0.01, final: 0.01, swept: 1e-8, closest: 1e-8, exhausted: true, floor: -1e-4 }] }
    expect(judgeSweep([open], [item]).verdict).toBe('inconclusive')
  })
})

/** Mobile sample 1, of radius 0.1, with one candidate sphere of radius 0.5 at the origin, in a stub substep. */
function dropped(from: Vec3, to: Vec3, after: Vec3 = to): SweepSubstep {
  const { rig } = pendulum()
  rig.samples.radius[1] = 0.1
  rig.colliders.radius[0] = 0.5
  const place = (at: Vec3) => Float64Array.of(0, 1, 0, ...at)
  const collider = { a: new Float64Array(3), b: new Float64Array(3), axes: Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1) }
  // NOTICE:
  // The census reads only the rig, collider places and contacts from the view, and a real solver cannot drop a
  // touching entry at will, so the test stands in for those three.
  // Source: SweepCensus.colliders and SweptPair.load in this folder.
  // Removal condition: a SolverView constructor that takes plain state.
  const view = { rig, colliderPlaces: { now: collider, was: collider }, contacts: { pairs: new Int32Array(0), keep: new Float64Array(0), count: 0 } } as unknown as SolverView
  return {
    update: 0,
    index: 0,
    at: 1,
    view,
    places: { start: place(from), integrated: place(to), collided: place(to), final: place(after) },
    active: Uint8Array.of(0),
    mobile: Uint8Array.of(0, 1),
    tested: new Float64Array(3),
    read: Uint8Array.of(0),
    pairTested: new Float64Array(0),
  }
}

describe('sweep census of a dropped entry', () => {
  it('counts a dropped entry touching only at the end of its path as one missed candidate', () => {
    const census = new SweepCensus(pendulum().rig, () => 'all')
    census.onSubstep(dropped([1, 0, 0], [0.3, 0, 0]))
    expect(census.eventCounts['missed-candidate']).toBe(1)
    expect(census.buckets.get('all')!.collider.missedCandidate).toBe(1)
  })

  it('counts a dropped entry that crosses the body only after collisions, in the census and the crossing verdict alike', () => {
    // Clear until collisions end; the length pass carries it through the sphere and out the far side.
    const substep = dropped([1, 0, 0], [1, 0, 0], [-1, 0, 0])
    const census = new SweepCensus(pendulum().rig, () => 'all')
    census.onSubstep(substep)
    expect(census.buckets.get('all')!.collider.missedCandidate).toBe(1)
    const items = [{ kind: 'collider' as const, sample: 1, entry: 0, collider: 0 }]
    expect(judgeSweep([readTarget(substep, items)], items).verdict).toBe('missed-candidate')
  })

  it('counts nothing for a dropped entry that stays clear', () => {
    const census = new SweepCensus(pendulum().rig, () => 'all')
    census.onSubstep(dropped([1, 0, 0], [0.7, 0, 0]))
    expect(census.buckets.get('all')!.collider.missedCandidate).toBe(0)
  })
})

/**
 * One free particle under a held one. Sample 0 sits on the held particle with no candidate; sample 1, on the free
 * particle, may touch a sphere collider as its only candidate entry, 0, so sample and entry numbers differ.
 */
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
      count: 2,
      a: Int32Array.of(0, 1),
      b: Int32Array.of(0, 1),
      t: Float64Array.of(0, 0),
      radius: Float64Array.of(0.05, 0.05),
      carrier: Int32Array.of(-1, -1),
      candidateStart: Int32Array.of(0, 0),
      candidateCount: Int32Array.of(0, 1),
      candidates: Int32Array.of(0),
      allowance: Float64Array.of(0),
      hangsFrom: new Uint8Array(1),
      ringSide: new Int8Array(1),
      group: Int32Array.of(0, 0),
      collisionGroups: Int32Array.of(1, 1),
      collisionMask: Int32Array.of(-1, -1),
      rest: Float64Array.of(0, 1, 0, 0, 0, 0),
    },
    colliders: { count: 1, kind: Uint8Array.of(COLLIDER_SPHERE), radius: Float64Array.of(0.1), halfExtents: new Float64Array(3), boundRadius: Float64Array.of(0.1) },
  }
  return { rig, rest }
}

interface RunOptions {
  kind?: number
  /** Where the collider's ends stand at a frame. */
  place?: (frame: number) => { a: Vec3, b: Vec3 }
  /** Where the free particle's skeleton carries it at a frame; it follows fully, so a push cannot hold it back for long. */
  base?: (frame: number) => Vec3
  /** Drop the segment, leaving the particle free. */
  free?: boolean
  frames: number
  traced: boolean
}

/** Runs the pendulum at 60 Hz with the census checking every entry by plain sampling beside the selective search. */
function runWith({ kind = COLLIDER_SPHERE, place, base = () => [0, 0, 0], free = false, frames, traced }: RunOptions) {
  const { rig, rest } = pendulum()
  rig.colliders.kind[0] = kind
  if (kind === COLLIDER_CAPSULE)
    rig.colliders.boundRadius[0] = 1.1
  if (free)
    rig.segments.count = 0
  const solver = new SecondarySolver(rig, { gravity: [0, 0, 0] })
  const census = new SweepCensus(rig, () => 'all', () => true)
  const readings: ReturnType<typeof readTarget>[] = []
  const reference = { droppedTouching: 0 }
  const items = [{ kind: 'collider' as const, sample: 1, entry: 0, collider: 0 }]
  const tracer = traced ? new SweepTracer(solver) : null
  tracer?.listen(census.onSubstep)
  tracer?.listen((substep: SweepSubstep) => readings.push(readTarget(substep, items)))
  // The reference sweeps every entry, kept or dropped, from where the substep began to where it ended, by dense steps.
  tracer?.listen((substep: SweepSubstep) => {
    if (substep.active[0])
      return
    const probe = new SweptPair()
    probe.load(substep, 1, 0, substep.places.start, substep.places.final, true)
    if (sampledMinimum(probe.clearanceAt, 1024) < -1e-6)
      reference.droppedTouching++
  })
  for (let frame = 0; frame < frames; frame++) {
    solver.basePosition.set(rest)
    solver.basePosition.set(base(frame), 3)
    const { a, b } = place?.(frame) ?? { a: [0, 0, 0] as Vec3, b: [0, 0, 0] as Vec3 }
    solver.colliderA.set(a)
    solver.colliderB.set(b)
    solver.step(1 / 60)
  }
  tracer?.detach()
  return { solver, census, readings, items, reference, counts: census.buckets.get('all') }
}

/** Runs the pendulum for `frames` 60 Hz updates while a sphere moves along x by `speed` per frame, from x = `from`. */
function run(speed: number, from: number, frames: number, traced: boolean) {
  return runWith({ frames, traced, place: (frame) => {
    const x = from + speed * frame
    return { a: [x, 0, 0], b: [x, 0, 0] }
  } })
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
    expect(counts.collider.swept).toBeGreaterThan(0)
    expect(counts.collider.swept).toBe(counts.sweepsPerSubstep.reduce((sum, n) => sum + n, 0))
    expect(counts.checkedDips).toBeGreaterThan(0)
    expect(counts.selectiveMissed).toBe(0)
  })

  it('finds a missed impact on either end of a fast capsule, and a graze, as the dense check does', () => {
    const across = (offset: (x: number) => { a: Vec3, b: Vec3 }) => (frame: number) => offset(-2.2 + 1.6 * frame)
    const cases = [
      { kind: COLLIDER_CAPSULE, place: across(x => ({ a: [x, 0, 0], b: [x, 2, 0] })) },
      { kind: COLLIDER_CAPSULE, place: across(x => ({ a: [x, -2, 0], b: [x, 0, 0] })) },
      // The sphere's centre passes 0.1499 from the sample against a contact at 0.15.
      { kind: COLLIDER_SPHERE, place: across(x => ({ a: [x, 0.1499, 0], b: [x, 0.1499, 0] })) },
    ]
    for (const { kind, place } of cases) {
      const { counts, readings, items } = runWith({ kind, place, frames: 4, traced: true })
      expect(counts!.collider.missedImpact).toBe(1)
      expect(counts!.selectiveMissed).toBe(0)
      expect(judgeSweep(readings, items).verdict).toBe('missed-impact')
    }
  })

  it('counts a sample the broad phase dropped and that crossed a body in one update as missed candidates, as the dense reference does', () => {
    // The sample starts 3 from the sphere, past the broad phase's reach of 2.15, and its skeleton carries it 6 through
    // the sphere in the next update.
    const { counts, reference, readings, items } = runWith({ free: true, place: () => ({ a: [0, -3, 0], b: [0, -3, 0] }), base: frame => [0, frame === 0 ? 0 : -6, 0], frames: 2, traced: true })
    expect(reference.droppedTouching).toBeGreaterThan(0)
    expect(counts!.collider.tested).toBe(0)
    expect(counts!.collider.missedCandidate).toBe(reference.droppedTouching)
    expect(counts!.selectiveMissed).toBe(0)
    expect(judgeSweep(readings, items).verdict).toBe('missed-candidate')
  })

  it('counts a slow body as caught, with no missed impact', () => {
    const { census, readings, items } = run(0.2, -0.8, 8, true)
    const counts = census.buckets.get('all')!
    expect(counts.collider.caught).toBeGreaterThan(0)
    expect(counts.collider.missedImpact).toBe(0)
    expect(counts.collider.caughtUnmoved).toBe(0)
    expect(counts.selectiveMissed).toBe(0)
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
