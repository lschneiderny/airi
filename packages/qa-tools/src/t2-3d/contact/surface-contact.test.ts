import type { ClearancePose } from '../clearance/measure'
import type { SurfaceSolverRig } from './surface-cause'
import type { SurfaceCauseJudge } from './surface-contact'

import { describe, expect, it } from 'vitest'

import { analyseClearanceMesh } from '../clearance/analysis'
import { ArmContactMeasure, garmentOfTriangles } from './arm-contact'
import { centrelineComparison, surfaceStatus } from './report'
import { SolverCauseJudge } from './surface-cause'
import { SurfaceContactMeasure } from './surface-contact'
import { triangleCrossing } from './surface-geometry'
import { UntracedCauseJudge } from './surface-mmd'
import { analyseSurfaceParts } from './surface-parts'
import { COAT_INTO_ARM, HAIR_INTO_HEAD, SURFACE_TEST_GARMENTS, surfaceTestMesh, surfaceTestPose } from './surface-test-mesh'

type Moves = Parameters<typeof surfaceTestPose>[0]

const parts = () => analyseSurfaceParts(surfaceTestMesh(), SURFACE_TEST_GARMENTS)

/** Measures the test body over `frames` frames after its rest pose, with `moved(frame)` posing each frame. */
function measured(frames: number, moved: (frame: number) => Moves, judge: SurfaceCauseJudge = new UntracedCauseJudge(), clip = (_frame: number) => ({ left: false, right: false })) {
  const measure = new SurfaceContactMeasure(parts(), judge)
  measure.rest(surfaceTestPose())
  for (let frame = 0; frame < frames; frame++)
    measure.sample(frame, surfaceTestPose(moved(frame)))
  return measure.finish(clip)
}

describe('analyseSurfaceParts', () => {
  it('names each triangle\'s part, with the arm\'s sleeve in the arm and the coat as a garment', () => {
    const result = parts()
    expect(Array.from(result.partOf, part => result.parts[part].name)).toEqual(['forearm:left', 'garment-0', 'forearm:left', 'garment-0', 'torso', 'hair', 'head', 'leg:left'])
    expect(result.parts.find(part => part.name === 'garment-0')).toMatchObject({ kind: 'garment', simulated: true, triangles: 2 })
    expect(result.untested).toEqual({ outside: 0, mixed: 0 })
  })
})

describe('surfaceContactMeasure', () => {
  it('finds the forearm\'s surface crossing the coat where its centreline is clear, with intervals and triangles', () => {
    const crossed = new Set([3, 4, 5, 8])
    const result = measured(10, frame => crossed.has(frame) ? COAT_INTO_ARM : {})
    const cases = result.cases.filter(entry => entry.check === 'arm-clothing')
    expect(cases).toHaveLength(1)
    const [crossing] = cases
    expect([crossing.kind, crossing.a.part, crossing.b.part, crossing.a.side]).toEqual(['crossing', 'forearm:left', 'garment-0', 'left'])
    expect(crossing.intervals.map(({ from, to, seconds }) => [from, to, seconds])).toEqual([[3 / 60, 5 / 60, 3 / 60], [8 / 60, 8 / 60, 1 / 60]])
    expect(crossing.intervals[0].onset.triangles).toEqual([0, 1])
    expect(crossing.triangles.a).toEqual([{ triangle: 0, material: 'skin', frames: 4 }])
    expect(crossing.triangles.b).toEqual([{ triangle: 1, material: 'coat', frames: 4 }])
    expect(crossing.affected).toEqual({ a: 0.5, b: 0.5 })
    expect(crossing.deepest.depth).toBeGreaterThan(0)
    expect(crossing.causes).toEqual({ uncertain: 2 })
    expect(result.checks['arm-clothing']).toMatchObject({ status: 'measured', crossedFrames: 4, share: 0.4 })

    // The centreline measure sees none of it.
    const analysis = analyseClearanceMesh(surfaceTestMesh())
    const arm = new ArmContactMeasure(analysis)
    for (let frame = 0; frame < 10; frame++)
      arm.sample(frame, surfaceTestPose(crossed.has(frame) ? COAT_INTO_ARM : {}))
    const centre = arm.finish(garmentOfTriangles(analysis, SURFACE_TEST_GARMENTS))
    expect(centre.crossedFrames).toBe(0)
    expect(centrelineComparison(result.cases, centre)).toEqual([{ a: 'forearm:left', b: 'garment-0', frames: 4, withoutCentreline: 4 }])
  })

  it('spares the sleeve around its own arm and the waistband that crosses the torso at rest', () => {
    const result = measured(5, () => ({}))
    expect(result.cases).toEqual([])
    expect(result.rest.pairs).toBe(1)
    expect(result.checks['garment-body']).toMatchObject({ crossedFrames: 0, deeperFrames: 0, sparedFrames: 5 })
  })

  it('reports a waistband crossing deeper than at rest apart from new crossings', () => {
    const result = measured(3, (frame): Moves => frame === 1 ? { 7: [0, 0, -0.1] } : {})
    const [deeper] = result.cases
    expect([deeper.check, deeper.kind, deeper.a.part, deeper.b.part, deeper.frames]).toEqual(['garment-body', 'deeper-than-rest', 'garment-0', 'torso', 1])
    expect(deeper.intervals[0].onset.cause.cause).toBe('authored-overlap')
    expect(deeper.deepest.depth).toBeCloseTo(0.1, 9)
    // A reading whose only episode is deeper than at rest is not clean.
    expect(result.cases.map(entry => entry.kind)).toEqual(['deeper-than-rest'])
    expect(surfaceStatus([], result)).toBe('crossed')
  })

  it('finds hair crossing the head and counts the frames a clip owns the arm', () => {
    const result = measured(4, (frame): Moves => frame >= 2 ? { ...HAIR_INTO_HEAD, ...COAT_INTO_ARM } : HAIR_INTO_HEAD, new UntracedCauseJudge(), frame => ({ left: frame === 3, right: false }))
    expect(result.cases.map(entry => [entry.check, entry.a.part, entry.b.part, entry.frames, entry.clipFrames])).toEqual([
      ['arm-clothing', 'forearm:left', 'garment-0', 2, 1],
      ['hair-head', 'hair', 'head', 4, 0],
    ])
  })

  it('never counts the arm crossing a garment panel it wears, by the clearance analysis\'s rule', () => {
    const mesh = surfaceTestMesh()
    // A tenth of the coat bone's weight on the elbow makes the arm wear the coat panel's corners.
    const worn = analyseSurfaceParts({ ...mesh, skinIndex: Array.from(mesh.skinIndex, (bone, i) => i % 4 === 1 && i >= 12 && i < 24 ? 5 : bone), skinWeight: Array.from(mesh.skinWeight, (weight, i) => i >= 12 && i < 24 ? [0.9, 0.1, 0, 0][i % 4] : weight) }, SURFACE_TEST_GARMENTS)
    // The forearm's own skin and sleeve, and the torso and thigh corners within reach of the bind arm, are worn as well.
    expect(Array.from(worn.worn)).toEqual([1, 1, 1, 0, 1, 0, 0, 1])
    const measure = new SurfaceContactMeasure(worn, new UntracedCauseJudge())
    measure.rest(surfaceTestPose())
    measure.sample(0, surfaceTestPose(COAT_INTO_ARM))
    expect(measure.finish().cases.filter(entry => entry.check === 'arm-clothing')).toEqual([])
  })

  it('counts the arm crossing skin within reach of the bind arm, which it never wears', () => {
    const measure = new SurfaceContactMeasure(parts(), new UntracedCauseJudge())
    measure.rest(surfaceTestPose())
    // The forearm moved down onto the thigh, whose corners lie within reach of the bind arm.
    measure.sample(0, surfaceTestPose({ 5: [-0.85, -2.3, 0.2] }))
    expect(measure.finish().cases.map(entry => [entry.check, entry.a.part, entry.b.part])).toContainEqual(['arm-body', 'forearm:left', 'leg:left'])
  })

  it('tracks independent panels in one region across a change of triangle order, keeping linked cloth together', () => {
    const mesh = surfaceTestMesh()
    // Hang the upright panel on the spine between two horizontal panels in the index buffer.
    const source = {
      ...mesh,
      bones: mesh.bones.map((bone, i) => i === 8 ? { ...bone, parent: 1 } : bone),
      triangles: [3, 4, 5, 15, 16, 17, 9, 10, 11],
      triangleMaterials: [1, 1, 1],
    }
    const measure = new SurfaceContactMeasure(analyseSurfaceParts(source, []), new UntracedCauseJudge())
    measure.rest(surfaceTestPose())
    measure.sample(0, surfaceTestPose({ 8: [1.6, -4.8, 1] }))
    measure.sample(1, surfaceTestPose({ 8: [0, -5, 1] }))
    const result = measure.finish()
    expect(result.checks['garment-layers']).toMatchObject({ status: 'measured', pairs: 1, crossedFrames: 2 })
    expect(result.cases).toHaveLength(1)
    expect(result.cases[0].longest.seconds).toBe(2 / 60)

    const linked = { ...source, clothJoints: [[7, 8] as const] }
    expect(analyseSurfaceParts(linked, []).parts).toHaveLength(1)
    const stitched = { ...source, triangles: [...source.triangles, 4, 5, 16], triangleMaterials: [1, 1, 1, 1] }
    expect(analyseSurfaceParts(stitched, []).parts).toHaveLength(1)
  })

  it('marks a check absent when the model has no part of a kind it needs', () => {
    const mesh = surfaceTestMesh()
    const withoutHair = analyseSurfaceParts({ ...mesh, bones: mesh.bones.map((bone, i) => i === 8 ? { ...bone, simulated: false } : bone) }, SURFACE_TEST_GARMENTS)
    const measure = new SurfaceContactMeasure(withoutHair, new UntracedCauseJudge())
    measure.rest(surfaceTestPose())
    measure.sample(0, surfaceTestPose())
    expect(measure.finish().checks['hair-head']).toMatchObject({ status: 'absent', triangles: [0, 3], pairs: 0 })
  })
})

/**
 * A solver rig for the test body: a capsule of `radius` along the forearm on the elbow bone, and the coat bone's two
 * segments ending at particles 1 (on the coat, beside the forearm) and 2 (across the body), with one sample on each end
 * that `eligible` lets touch the capsule.
 */
function solverRig(radius: number, eligible: readonly number[], colliders = 1): SurfaceSolverRig {
  return {
    samples: {
      count: 2,
      a: Int32Array.from([1, 2]),
      b: Int32Array.from([1, 2]),
      t: Float64Array.from([0, 0]),
      radius: Float64Array.from([0.1, 0.1]),
      carrier: Int32Array.from([-1, -1]),
      candidateStart: Int32Array.from([0, eligible.includes(0) ? 1 : 0]),
      candidateCount: Int32Array.from([0, 1].map(s => eligible.includes(s) ? 1 : 0)),
      candidates: Int32Array.from(eligible.map(() => 0)),
      allowance: Float64Array.from(eligible.map(() => 0)),
      group: Int32Array.from([0, 0]),
      collisionGroups: Int32Array.from([1, 1]),
      collisionMask: Int32Array.from([-1, -1]),
      rest: new Float64Array(6),
    },
    segmentBone: Int32Array.from([7, 7]),
    segmentTo: Int32Array.from([1, 2]),
    particleRest: Float64Array.from([1.5, 12, 0, 1.5, 10.2, 0, 0.1, 10.2, 0]),
    particleAnchor: Int32Array.from([1, 7, 7]),
    colliders: Array.from({ length: colliders }, () => ({ bone: 5, shape: 2, size: [radius, 3, 0] as const, rest: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 9.5, 0, 1] })),
  }
}

describe('triangleCrossing', () => {
  it('finds no crossing where a corner only rests on the other triangle\'s face', () => {
    const v = Float64Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 0.2, 0.2, 0, 0.2, 0.2, 1, 0.5, 0.2, 1])
    expect(triangleCrossing(v, 0, 3, 6, 9, 12, 15, new Float64Array(3))).toBe(-1)
    v[11] = -0.1
    expect(triangleCrossing(v, 0, 3, 6, 9, 12, 15, new Float64Array(3))).toBeCloseTo(0.1, 9)
  })

  it('finds no crossing where two triangles that straddle each other\'s planes meet in one point of their edges', () => {
    // An edge of each passes through the origin, and only there do they meet.
    const v = Float64Array.from([-1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, -1, 0, 0, 1, 0, -1, 0])
    expect(triangleCrossing(v, 0, 3, 6, 9, 12, 15, new Float64Array(3))).toBe(-1)
  })

  it('finds perpendicular triangles crossing along a segment whose ends lie on both triangles\' edges', () => {
    // Both slices run from the origin to (1, 0, 0), a corner of each.
    const v = Float64Array.from([0, 0, -1, 0, 0, 1, 1, 0, 0, 0, -1, 0, 0, 1, 0, 1, 0, 0])
    const point = new Float64Array(3)
    expect(triangleCrossing(v, 0, 3, 6, 9, 12, 15, point)).toBeCloseTo(1, 9)
    expect(Array.from(point)).toEqual([0.5, 0, 0])
  })
})

describe('solverCauseJudge', () => {
  const coat = parts()
  const forearm = coat.parts.find(part => part.name === 'forearm:left')!
  const garment = coat.parts.find(part => part.name === 'garment-0')!
  const judged = (rig: SurfaceSolverRig, pose: ClearancePose = surfaceTestPose(COAT_INTO_ARM), previous: ClearancePose | null = null) =>
    new SolverCauseJudge(coat, rig).judge({ a: forearm, b: garment, triangleA: 0, triangleB: 1, point: [1.3, 10.2, 0], pose, previous })

  it('names the cause from the solver\'s tables and the posed bodies', () => {
    expect(judged(solverRig(0.5, [0, 1], 0)).cause).toBe('no-collider')
    expect(judged(solverRig(0.5, [])).cause).toBe('disabled-pair')
    // A capsule of radius 0.2 about x = 1 leaves the skin at x = 1.3 outside it.
    expect(judged(solverRig(0.2, [0, 1]))).toMatchObject({ cause: 'collider-gap', evidence: { gap: expect.closeTo(0.1, 9) } })
    // The coat's end sample at x = 1.3 touches a capsule of radius 0.5.
    expect(judged(solverRig(0.5, [0, 1])).cause).toBe('uncertain')
    // Only the sample across the body may touch the capsule, and it is clear of it.
    expect(judged(solverRig(0.5, [1]))).toMatchObject({ cause: 'between-samples', evidence: { sampleClearance: expect.closeTo(0.5, 9) } })
    // The capsule swept from x = -1 through that sample at x = -0.1 between the frames.
    expect(judged(solverRig(0.5, [1]), surfaceTestPose(COAT_INTO_ARM), surfaceTestPose({ ...COAT_INTO_ARM, 5: [-2, 0, 0] })).cause).toBe('between-updates')
    // A capsule that held the sample at the previous frame and left it missed no impact.
    expect(judged(solverRig(0.5, [1]), surfaceTestPose(COAT_INTO_ARM), surfaceTestPose({ ...COAT_INTO_ARM, 5: [-1.1, 0, 0] })).cause).toBe('between-samples')
  })

  it('reads sample contact on every eligible body that holds the crossing, not only the deepest', () => {
    // The sample across the body, clear of the forearm's capsule, lies inside a shallower sphere that also holds the point.
    const base = solverRig(0.5, [1])
    const rig: SurfaceSolverRig = {
      ...base,
      samples: { ...base.samples, candidateCount: Int32Array.from([0, 2]), candidates: Int32Array.from([0, 1]), allowance: Float64Array.from([0, 0]) },
      colliders: [...base.colliders, { bone: 5, shape: 0, size: [0.75, 0, 0], rest: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.6, 10.2, 0, 1] }],
    }
    expect(judged(rig).cause).toBe('uncertain')
  })

  it('lets no carried sample meet another sample, as the solver pairs them', () => {
    const hair = coat.parts.find(part => part.name === 'hair')!
    // The coat's sample at particle 1 and the hair's sample 0.05 from it, each on its own segment and group.
    const cloths = (hairCarrier: number): SurfaceSolverRig => ({
      ...solverRig(0.5, []),
      samples: { ...solverRig(0.5, []).samples, carrier: Int32Array.from([-1, hairCarrier]), group: Int32Array.from([0, 1]), rest: Float64Array.from([0, 0, 0, 1.5, 10.25, 0]) },
      segmentBone: Int32Array.from([7, 8]),
      particleRest: Float64Array.from([1.5, 12, 0, 1.5, 10.2, 0, 1.5, 10.25, 0]),
    })
    const judge = (rig: SurfaceSolverRig) => new SolverCauseJudge(coat, rig).judge({ a: garment, b: hair, triangleA: 1, triangleB: 5, point: [1.5, 10.2, 0], pose: surfaceTestPose(), previous: null }).cause
    expect(judge(cloths(-1))).toBe('uncertain')
    expect(judge(cloths(1))).toBe('disabled-pair')
  })

  it('finds two cloths\' samples that passed through each other between the frames', () => {
    const hair = coat.parts.find(part => part.name === 'hair')!
    const base = solverRig(0.5, [])
    // The coat's sample at particle 1 and the hair's sample, 1 apart now and 1 apart the other way at the previous frame.
    const rig: SurfaceSolverRig = {
      ...base,
      samples: { ...base.samples, group: Int32Array.from([0, 1]) },
      segmentBone: Int32Array.from([7, 8]),
      particleRest: Float64Array.from([1.5, 12, 0, 1.5, 10.2, 0, 2.5, 10.2, 0]),
    }
    const judge = (previous: ClearancePose) => new SolverCauseJudge(coat, rig).judge({ a: garment, b: hair, triangleA: 1, triangleB: 5, point: [1.5, 10.2, 0], pose: surfaceTestPose(), previous }).cause
    expect(judge(surfaceTestPose({ 8: [-2, 0, 0] }))).toBe('between-updates')
    expect(judge(surfaceTestPose())).toBe('between-samples')
  })

  it('calls a crossing of two surfaces that follow bones a pose crossing', () => {
    const torso = coat.parts.find(part => part.name === 'torso')!
    expect(new SolverCauseJudge(coat, solverRig(0.5, [0, 1])).judge({ a: forearm, b: torso, triangleA: 0, triangleB: 4, point: [0, 0, 0], pose: surfaceTestPose(), previous: null }).cause).toBe('pose')
  })
})
