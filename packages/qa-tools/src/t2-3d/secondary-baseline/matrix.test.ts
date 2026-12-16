import { describe, expect, it } from 'vitest'

import { clipFixtureProblem } from './judge'
import { BASELINE_RIGS, BASELINE_RUNTIME, baselineCases, nativeArguments, referenceProblem, TRACKED_BONES } from './matrix'

describe('secondary motion matrix', () => {
  it('runs the clip fixture on each rig with the named joints and the selected runtime', () => {
    const clips = baselineCases(BASELINE_RIGS).filter(entry => entry.scenario === 'gesture-under-clip')
    expect(clips.map(entry => entry.rig)).toEqual(BASELINE_RIGS)
    for (const entry of clips) {
      const args = nativeArguments(entry, { label: entry.rig, path: 'model.pmx' }, 'out', 'candidate')
      expect(args).toContain('--baseline=candidate')
      expect(args.filter(arg => arg.startsWith('--track-bone='))).toEqual(TRACKED_BONES.map(bone => `--track-bone=${bone}`))
    }
  })

  it('requires both right-arm claims and the measured ownership intervals', () => {
    const owned = { groups: ['rightArm'] as const, perFrame: [[0], [1], [0], [1], [1]] }
    const spans = [{ side: 'right', from: 1, to: 1 }, { side: 'right', from: 3, to: 4 }] as const
    expect(clipFixtureProblem(owned, 5, spans)).toBeNull()
    expect(clipFixtureProblem(owned, 6, spans)).toMatch(/complete/)
    expect(clipFixtureProblem(owned, 5, [spans[0]])).toMatch(/both/)
    expect(clipFixtureProblem({ ...owned, perFrame: owned.perFrame.slice(0, 3) }, 3, [spans[0]])).toMatch(/both/)
  })

  it('rejects a candidate as a reference and a different or missing performer even with identical case names', () => {
    const cases = baselineCases(['rig'])
    const performers = Object.fromEntries(cases.map(entry => [entry.id, 'recording']))
    const reference = { runtime: BASELINE_RUNTIME, performers }
    expect(referenceProblem(cases, performers, reference)).toBeNull()
    expect(referenceProblem(cases, performers, { ...reference, runtime: 'candidate' })).toMatch(/runtime/)
    expect(referenceProblem(cases, { ...performers, [cases[0].id]: 'different' }, reference)).toMatch(/recordings/)
    expect(referenceProblem(cases, {}, { ...reference, performers: {} })).toMatch(/recordings/)
  })
})
