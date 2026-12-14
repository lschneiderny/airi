import type { ClearanceAnalysis } from '../clearance/analysis'
import type { Motion3dCue } from '../scenarios'

import { describe, expect, it } from 'vitest'

import { analyseClearanceMesh, ClearanceUnmeasurable, requireMeasurable, withoutStructural } from '../clearance/analysis'
import { testMesh } from '../clearance/test-mesh'
import { appliedTimeline, armGarmentMissing, armGarmentStatus, clipSpans, surfaceStatus } from './report'

/** The reason the clearance analysis gives for refusing `analysis`. */
function refusal(analysis: ClearanceAnalysis) {
  try {
    requireMeasurable(analysis)
  }
  catch (error) {
    if (error instanceof ClearanceUnmeasurable)
      return error.reason
    throw error
  }
  throw new Error('the analysis was measurable')
}

const measured = { arms: null, bodyModel: true, garmentTriangles: 0, measured: 0, scored: 2400, nonFinite: false }

describe('armGarmentMissing', () => {
  it('records a model without an arm chain as missing both arms, with nothing measured', () => {
    const analysis = analyseClearanceMesh(testMesh())
    const missing = armGarmentMissing({ ...measured, unmeasurable: refusal({ ...analysis, arms: { left: null, right: null } }) })
    expect(missing).toEqual(['no-arm:left', 'no-arm:right'])
    expect(armGarmentStatus(missing, null)).toBe('missing')
  })

  it('records a model whose body triangles all leave the test as structural crossings as missing its body triangles', () => {
    const analysis = analyseClearanceMesh(testMesh())
    const missing = armGarmentMissing({ ...measured, unmeasurable: refusal(withoutStructural(analysis, new Set(analysis.original))) })
    expect(missing).toEqual(['no-body-triangle'])
    expect(armGarmentStatus(missing, null)).toBe('missing')
  })

  it('lists the gaps of a measured run, and none for a complete one', () => {
    const { arms } = analyseClearanceMesh(testMesh())
    expect(armGarmentMissing({ ...measured, unmeasurable: null, arms, garmentTriangles: 1, measured: 2400 })).toEqual(['no-arm:right'])
    expect(armGarmentMissing({ ...measured, unmeasurable: null, arms: { left: arms.left, right: arms.left }, garmentTriangles: 1, measured: 2399 })).toEqual(['frames-short'])
    expect(armGarmentMissing({ ...measured, unmeasurable: null, arms: { left: arms.left, right: arms.left }, garmentTriangles: 1, measured: 2400 })).toEqual([])
  })
})

describe('appliedTimeline', () => {
  it('keeps the cues the runner applies, with their frames, and leaves out a cue due after the last frame', () => {
    const cue = (at: number): Motion3dCue => ({ at, kind: 'marker', label: `at-${at}` })
    // 1 s of warm-up and 1 s scored: frames 0 to 119. A cue between the last frame and the end would fall on frame 120.
    const applied = appliedTimeline([cue(-1), cue(0), cue(59 / 60), cue(59.5 / 60), cue(1)], 1, 120)
    expect(applied.map(entry => [entry.at, entry.frame])).toEqual([[-1, 0], [0, 60], [59 / 60, 119]])
  })
})

describe('clipSpans', () => {
  it('spans the scored frames in which a clip owned each arm with any weight, a span left open to the end included', () => {
    const groups = ['leftArm', 'rightArm'] as const
    const perFrame = [[0, 0], [0, 0.5], [0, 1], [0, 0.1], [0, 0], [0, 0], [1, 1]]
    expect(clipSpans({ groups: [...groups], perFrame })).toEqual([
      { side: 'left', from: 6, to: 6 },
      { side: 'right', from: 1, to: 3 },
      { side: 'right', from: 6, to: 6 },
    ])
  })
})

describe('surfaceStatus', () => {
  it('is missing with any reason, whatever was counted', () => {
    expect(surfaceStatus(['frames-short'], null)).toBe('missing')
  })
})
