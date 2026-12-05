import type { CostRun } from './compare'

import { describe, expect, it } from 'vitest'

import { compareScenario, costVerdict } from './compare'

function run(stages: Record<string, number>, overrides: Partial<CostRun> = {}): CostRun {
  return { scenario: 'speak', scenarioVersion: 2, seed: 1, warmupSeconds: 5, frames: 900, stages, ...overrides }
}

const base = { 'physics.update': 12, 'locomotion': 0.4, 'body-arms': 0.05 }

describe('compareScenario', () => {
  it('is ok when the tip matches the base', () => {
    const comparison = compareScenario([run(base), run(base)], [run(base), run(base)])
    expect(comparison.status).toBe('compared')
    expect(comparison.status === 'compared' && comparison.off).toEqual([])
  })

  it('is off when the summed frame steps rise by 1.25x and 0.5 ms', () => {
    const slower = { ...base, 'physics.update': 15.2 }
    const comparison = compareScenario([run(base), run(base)], [run(slower), run(slower)])
    expect(comparison.status === 'compared' && comparison.off.map(off => off.rule)).toContain('total')
  })

  it('stays ok when the total rises 1.25x but by less than 0.5 ms', () => {
    const small = { a: 1, b: 0.5 }
    const comparison = compareScenario([run(small)], [run({ a: 1.4, b: 0.5 })])
    expect(comparison.status === 'compared' && comparison.off).toEqual([])
  })

  it('names a frame step that rises by 1.5x and 0.25 ms', () => {
    const tip = { ...base, locomotion: 0.7 }
    const comparison = compareScenario([run(base), run(base)], [run(tip), run(tip)])
    expect(comparison.status === 'compared' && comparison.off).toEqual([{ rule: 'step', id: 'locomotion', baseMs: 0.4, tipMs: 0.7 }])
  })

  it('stays ok when a frame step doubles by less than 0.25 ms', () => {
    const tip = { ...base, 'body-arms': 0.1 }
    const comparison = compareScenario([run(base)], [run(tip)])
    expect(comparison.status === 'compared' && comparison.off).toEqual([])
  })

  it('counts a frame step measured only on the tip from 0 ms, so a new 0.25 ms step is off', () => {
    const tip = { ...base, 'new-stage': 0.25 }
    const comparison = compareScenario([run(base), run(base)], [run(tip), run(tip)])
    expect(comparison.status === 'compared' && comparison.off).toEqual([{ rule: 'step', id: 'new-stage', baseMs: 0, tipMs: 0.25 }])
  })

  it('takes the median of each side\'s two runs, their mean', () => {
    const comparison = compareScenario([run(base), run(base)], [run({ ...base, locomotion: 0.4 }), run({ ...base, locomotion: 1 })])
    expect(comparison.status === 'compared' && comparison.tip.locomotion).toBe(0.7)
  })

  it('refuses runs that differ in recipe', () => {
    const comparison = compareScenario([run(base)], [run(base, { scenarioVersion: 3 })])
    expect(comparison).toEqual({ status: 'not-compared', scenario: 'speak', reason: 'the runs differ in scenario version: 2, 3' })
  })
})

describe('costVerdict', () => {
  it('is off when any compared scenario is off', () => {
    const ok = compareScenario([run(base)], [run(base)])
    const off = compareScenario([run(base, { scenario: 'walk' })], [run({ ...base, locomotion: 2 }, { scenario: 'walk' })])
    expect(costVerdict([ok, off])).toBe('off')
  })

  it('is ok when every compared scenario is ok', () => {
    expect(costVerdict([compareScenario([run(base)], [run(base)])])).toBe('ok')
  })
})
