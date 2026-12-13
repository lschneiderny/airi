import type { Motion3dSecondary } from './measure'
import type { SecondaryRigRow, SecondarySweep } from './sweep'

import { describe, expect, it } from 'vitest'

import * as v from 'valibot'

import { CLEARANCE_SCENARIOS, CLEARANCE_SEEDS, clearanceGate, secondaryGate, sweepFileSchema } from './gate'
import { GATE_SCENARIOS } from './sweep'

const pierced = (piercedFrames: number, deepest: number) => ({ pairs: 4, piercedFrames, deepest, deepestPair: null })

function measures(overrides: Partial<Motion3dSecondary> = {}, scenario = 'walk'): Motion3dSecondary {
  return {
    frames: 1800,
    simulatedBones: 3,
    piercing: { headHung: pierced(0, 0), bodyHung: pierced(100, 0.2) },
    layerCrossing: { pairs: 2, crossedFrames: 10, closest: { share: 0.4, bodies: ['a', 'b'] } },
    limitExcess: { bones: 3, largest: { degrees: 4, bone: 'b' }, median: 1 },
    swingStep: { largest: { degrees: 10, bone: 'b' }, fastFrames: 0 },
    ...scenario === 'settle' ? { restJitter: { degPerFrame: 0.05, bone: 'b' } } : {},
    ...overrides,
  }
}

function rig(label: string, secondary: (scenario: string) => Motion3dSecondary | null, cost: { meanMs: number, p95Ms: number }, performer = 'p'): SecondaryRigRow {
  return {
    label,
    runs: GATE_SCENARIOS.map(scenario => ({ scenario, run: `runs/${label}--${scenario}`, exitCode: 0, error: null, assetSha256: 'a', performerSha256: performer, secondary: secondary(scenario), report: null })),
    cost: { ...cost, runs: [] },
    error: null,
    report: null,
  }
}

function sweep(backend: string, rigs: SecondaryRigRow[]): SecondarySweep {
  return { kind: 'motion3d-secondary-sweep', version: 2, backend, solver: backend === 'bullet' ? 'bullet' : 'secondary', gitSha: 'c', dirty: false, seed: 1, seconds: 30, warmup: 10, scenarios: [...GATE_SCENARIOS], costRuns: 3, costLoad: { before: [], after: [] }, rigs }
}

const bullet = sweep('bullet', [rig('r', scenario => measures({}, scenario), { meanMs: 10, p95Ms: 20 })])
const failed = (lines: ReturnType<typeof secondaryGate>) => lines.filter(line => !line.pass).map(line => `${line.run} ${line.measure}`)

describe('secondaryGate', () => {
  it('passes a solver within 1% of the frames, 0.05 units and a degree of median limit excess of Bullet, cheaper, still at rest and unstretched', () => {
    const solver = sweep('secondary', [rig('r', scenario => measures({ piercing: { headHung: pierced(18, 0.05), bodyHung: pierced(118, 0.25) }, limitExcess: { bones: 3, largest: { degrees: 40, bone: 'b' }, median: 2 }, swingStep: { largest: { degrees: 140, bone: 'b' }, fastFrames: 18 }, boneStretch: 1e-13 }, scenario), { meanMs: 4, p95Ms: 5 })])

    expect(failed(secondaryGate(solver, bullet))).toEqual([])
  })

  it('fails each measure past its line', () => {
    const solver = sweep('secondary', [rig('r', scenario => measures({
      piercing: { headHung: pierced(19, 0), bodyHung: pierced(100, 0.26) },
      layerCrossing: { pairs: 2, crossedFrames: 29, closest: { share: 0.1, bodies: ['a', 'b'] } },
      boneStretch: 0.06,
      limitExcess: { bones: 3, largest: { degrees: 4, bone: 'b' }, median: 2.01 },
      swingStep: { largest: { degrees: 140, bone: 'b' }, fastFrames: 19 },
      ...scenario === 'settle' ? { restJitter: { degPerFrame: 0.06, bone: 'b' } } : {},
    }, scenario), { meanMs: 10, p95Ms: 5 })])

    const lines = failed(secondaryGate(solver, bullet))

    expect(lines.filter(line => line.startsWith('walk '))).toEqual(['walk head-hung pierced frames', 'walk body-hung deepest', 'walk layer crossing frames', 'walk median limit excess deg', 'walk fast swing frames', 'walk bone stretch'])
    expect(lines).toContain('settle rest jitter deg/frame')
    expect(lines).toContain('cost physics.update mean ms')
    expect(lines).not.toContain('cost physics.update p95 ms')
  })

  it('fails a run that changed the performer, a run without a measure, and a rig the solver did not sweep', () => {
    const changed = sweep('secondary', [rig('r', scenario => scenario === 'speak' ? null : measures({ boneStretch: 0 }, scenario), { meanMs: 1, p95Ms: 1 }, 'q')])

    const lines = failed(secondaryGate(changed, bullet))

    expect(lines).toContain('walk performer digest')
    expect(lines).toContain('speak measures')
    expect(failed(secondaryGate(sweep('secondary', []), bullet))).toEqual(['- rig'])
  })

  it('fails sweeps of another commit, solver or run settings, and a rig only the solver swept', () => {
    const solver = sweep('secondary', [...bullet.rigs, rig('extra', scenario => measures({ boneStretch: 0 }, scenario), { meanMs: 1, p95Ms: 1 })])

    expect(failed(secondaryGate({ ...solver, gitSha: 'd', seed: 2 }, { ...bullet, backend: 'springbone' })).filter(line => line.startsWith('- '))).toEqual(['- solver', '- commit', '- run settings', '- rig'])
    expect(failed(secondaryGate(sweep('secondary', []), sweep('bullet', [])))).toEqual(['- rigs'])
  })

  it('reads the Bullet sweep of a baseline file', () => {
    expect(v.parse(sweepFileSchema, { kind: 'motion3d-secondary-baseline', version: 2, bullet })).toEqual(bullet)
    expect(v.safeParse(sweepFileSchema, { ...bullet, version: 1 }).success).toBe(false)
  })
})

describe('the arm clearance line', () => {
  const results = (shares: number[], solver = 'bullet', seed = 1, sampledFrames: number | null = 600) => ({
    kind: 'motion3d-clearance' as const,
    version: 1 as const,
    solver,
    seed,
    rows: shares.map((piercedShare, i) => ({ label: 'r', scenario: `s${i}`, noClearPoseTicks: 0, clearance: { piercedShare, sampledFrames: sampledFrames ?? undefined, upperArmDeg: { mean: 0 }, cloth: { reversalMean: 0 } } })),
  })
  const seedsOnly = { seeds: CLEARANCE_SEEDS, rigs: [] }
  const three = (solver: number[][], bullet: number[][]) => clearanceGate(
    solver.map((shares, i) => results(shares, 'secondary', i + 1)),
    bullet.map((shares, i) => results(shares, 'bullet', i + 1)),
    seedsOnly,
  )

  it('lets one sweep\'s pierced share rise by at most 0.01 on any rig and scenario, as --compare reads it', () => {
    expect(clearanceGate([results([0.02, 0.031], 'secondary', 2)], [results([0.01, 0.02])]).map(line => line.pass)).toEqual([true, true, false])
    // The same Bullet sweep on both sides.
    expect(clearanceGate([results([0.01, 0.02])], [results([0.01, 0.02])])[0]).toMatchObject({ measure: 'solver', pass: false })
  })

  it('pools the seeds\' samples, so one seed that pierces more passes when the others make up for it', () => {
    const lines = clearanceGate(
      [results([0.04], 'secondary', 3, 1200), results([0.12], 'secondary', 1), results([0.02], 'secondary', 2)],
      [results([0.05], 'bullet', 2), results([0.03], 'bullet', 3, 1200), results([0.05], 'bullet', 1)],
      seedsOnly,
    )

    expect(lines[1]).toMatchObject({ measure: 'seeds', solver: '1, 2, 3', bullet: '1, 2, 3', pass: true })
    // (0.12 + 0.02 + 2 × 0.04) / 4 = 0.055 against (0.05 + 0.05 + 2 × 0.03) / 4 + 0.01 = 0.05, readings by seed.
    expect(lines[2]).toMatchObject({ solver: '0.0550 (0.1200 0.0200 0.0400)', bullet: '0.0400 (0.0500 0.0500 0.0300)', limit: '<= 0.0500', pass: false })
    // Seed 1 alone, 0.10 against 0.06, would fail.
    expect(three([[0.1], [0], [0]], [[0.05], [0.05], [0.05]])[2].pass).toBe(true)
  })

  it('fails unless both sides ran seeds 1, 2 and 3, each once', () => {
    expect(three([[0], [0]], [[0], [0]])[1]).toMatchObject({ measure: 'seeds', solver: '1, 2', pass: false })
    expect(clearanceGate([1, 1, 2].map(seed => results([0], 'secondary', seed)), [1, 2, 3].map(seed => results([0], 'bullet', seed)), seedsOnly)[1].pass).toBe(false)
    expect(clearanceGate([4, 5, 6].map(seed => results([0], 'secondary', seed)), [4, 5, 6].map(seed => results([0], 'bullet', seed)), seedsOnly)[1].pass).toBe(false)
  })

  it('fails a gate rig and clearance scenario that no file measured', () => {
    const lines = clearanceGate([1, 2, 3].map(seed => results([0], 'secondary', seed)), [1, 2, 3].map(seed => results([0], 'bullet', seed)), { seeds: CLEARANCE_SEEDS, rigs: ['q'] })

    expect(lines.filter(line => line.rig === 'q').map(line => [line.run, line.solver, line.pass])).toEqual(CLEARANCE_SCENARIOS.map(scenario => [`clearance ${scenario}`, '0 of 3 measured', false]))
  })

  it('fails a rig and scenario that a seed did not measure, or whose runs have no sample count', () => {
    expect(three([[0], [], [0]], [[0], [0], [0]])[2]).toMatchObject({ solver: '2 of 3 measured', pass: false })
    const uncounted = clearanceGate([1, 2, 3].map(seed => results([0], 'secondary', seed, seed === 1 ? null : 600)), [1, 2, 3].map(seed => results([0], 'bullet', seed)), seedsOnly)
    expect(uncounted[2]).toMatchObject({ solver: 'no sample count', pass: false })
  })
})
