import { describe, expect, it } from 'vitest'

import { analyseClearanceMesh } from '../clearance/analysis'
import { segmentCrossing } from '../clearance/geometry'
import { testMesh, testPose } from '../clearance/test-mesh'
import { ArmContactMeasure, garmentOfTriangles } from './arm-contact'
import { armGarmentStatus } from './report'

/** The left arm raised level to her side: no crossing. */
const RAISED = { 4: [4, 14, 0], 5: [7, 14, 0] } as const
/** The test mesh's coat panel hangs on the spine bone; here it is a garment of its own. */
const COAT = [{ bones: [1] }]

function measured(crossed: ReadonlySet<number>, frames: number) {
  const analysis = analyseClearanceMesh(testMesh())
  const measure = new ArmContactMeasure(analysis)
  for (let frame = 0; frame < frames; frame++)
    measure.sample(frame, testPose(crossed.has(frame) ? {} : RAISED))
  return measure.finish(garmentOfTriangles(analysis, COAT))
}

describe('armContactMeasure', () => {
  it('finds an injected crossing by side, segment and garment, with its intervals and first moment', () => {
    const result = measured(new Set([3, 4, 5, 8]), 10)
    expect(result.crossedFrames).toBe(4)
    expect(result.cases).toHaveLength(1)
    const [crossing] = result.cases
    expect([crossing.side, crossing.segment, crossing.piece]).toEqual(['left', 'forearm', 'garment-0'])
    expect(crossing.first).toBe(3 / 60)
    expect(crossing.intervals.map(({ from, to, seconds }) => [from, to, seconds])).toEqual([[3 / 60, 5 / 60, 3 / 60], [8 / 60, 8 / 60, 1 / 60]])
    expect(crossing.longest.from).toBe(3 / 60)
    expect(crossing.triangles.map(({ triangle, material, frames, intervals }) => [triangle, material, frames, intervals.map(({ from, to }) => [from, to])])).toEqual([[0, 'coat', 4, [[3 / 60, 5 / 60], [8 / 60, 8 / 60]]]])
    // Two thirds of the forearm and the hand of an arm 6.9 long lie beyond the coat.
    expect(crossing.deepest.depth).toBeCloseTo(2.9 / 6.9, 12)
    expect(result.longest).toMatchObject({ side: 'left', segment: 'forearm', piece: 'garment-0', from: 3 / 60 })
    expect(result.crossedTriangles).toEqual([0])
    expect(result.clearance.piercedShare).toBe(4 / 10)
  })

  it('names a triangle no garment carries by its clearance class', () => {
    const analysis = analyseClearanceMesh(testMesh())
    const measure = new ArmContactMeasure(analysis)
    measure.sample(0, testPose())
    expect(measure.finish(garmentOfTriangles(analysis, [])).cases.map(entry => entry.piece)).toEqual(['upper-rigid'])
  })

  it('spares the cuff the arm wears while its forearm passes through it', () => {
    const source = testMesh()
    // The forearm drops through the middle of the cuff panel (triangle 4) and clear of the coat.
    const elbow = [0.53, 10.5, 0.7] as const
    const wrist = [0.53, 8, 0.7] as const
    const corners = Float64Array.from([0, 9, 1, 0.5, 9, 1, 1.1, 9, 0.1])
    expect(segmentCrossing(elbow, wrist, corners, 0, 3, 6)).not.toBeNull()
    const analysis = analyseClearanceMesh(source)
    const measure = new ArmContactMeasure(analysis)
    measure.sample(0, testPose({ 4: elbow, 5: wrist }))
    const result = measure.finish(garmentOfTriangles(analysis, COAT))
    expect(result.crossedFrames).toBe(0)
    expect(result.frames).toBe(1)
  })

  it('refuses a frame out of order, so a dropped frame cannot read as clear', () => {
    const measure = new ArmContactMeasure(analyseClearanceMesh(testMesh()))
    measure.sample(0, testPose(RAISED))
    expect(() => measure.sample(2, testPose(RAISED))).toThrow('expected scored frame 1')
  })
})

describe('armGarmentStatus', () => {
  it('tells missing data from a verified clean run and from a crossing', () => {
    const clean = measured(new Set(), 4)
    expect(armGarmentStatus([], clean)).toBe('clean')
    expect(armGarmentStatus(['frames-short'], clean)).toBe('missing')
    expect(armGarmentStatus(['no-garment-under-test'], clean)).toBe('missing')
    expect(armGarmentStatus([], measured(new Set([1]), 4))).toBe('crossed')
  })
})

describe('garmentOfTriangles', () => {
  it('leaves head and hair triangles off every garment, since they never count as crossed', () => {
    const source = testMesh()
    // The head bone is simulated, so its panel (triangle 2) is hair; a garment of the head bone must not claim it.
    const bones = source.bones.map((bone, i) => i === 2 ? { ...bone, simulated: true } : bone)
    const analysis = analyseClearanceMesh({ ...source, bones })
    const garments = garmentOfTriangles(analysis, [{ bones: [2] }])
    expect([...garments].every(garment => garment < 0)).toBe(true)
  })
})
