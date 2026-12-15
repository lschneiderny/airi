import type { MeshAgreement, MeshPeaks } from '../secondary-replay/mesh'
import type { ReplayInput, ReplayReportInput } from './judge'
import type { SecondaryLimits } from './limits'

import { describe, expect, it } from 'vitest'

import { SECONDARY_REPLAY_KIND, SECONDARY_REPLAY_VERSION } from '../secondary-replay/report'
import { judgeRates, judgeRegression, judgeTransitions, overall, pooledShares } from './judge'
import { SECONDARY_LIMITS } from './limits'

const peak = (value: number) => ({ value, update: 0, seconds: 0 })

function peaks(travel = 1): MeshPeaks {
  return { travel: { hair: peak(travel), cloth: peak(travel) }, step: { hair: peak(travel / 60), cloth: peak(travel / 60) }, swing: { hair: peak(1), cloth: peak(1) }, crossingDepth: null, updates: 10, crossedUpdates: 0, nonFinite: 0 }
}

function agreement(largest = 0.01, extra: Partial<MeshAgreement> = {}): MeshAgreement {
  const spread = { largest, mean: largest / 10, at: 1 }
  return { samples: 10, gaps: 0, missing: 0, positions: { hair: spread, cloth: spread }, lag: { hair: { largest: 0, at: 1 }, cloth: { largest: 0, at: 1 } }, skirtWidth: null, contactMismatch: 0, contactMismatchAt: [], contactMismatchByFloor: [0, 0.02, 0.05, 0.1].map(floor => ({ floor, samples: 0 })), contactDepth: null, ...extra }
}

function scored(name: string, at30: MeshAgreement): ReplayInput {
  const report: ReplayReportInput = {
    kind: SECONDARY_REPLAY_KIND,
    version: SECONDARY_REPLAY_VERSION,
    span: 'scored',
    cases: [30, 60, 144].map(rate => ({ recipe: 'none', rate, deterministic: true, behaviour: [] })),
    mesh: { cases: [{ recipe: 'none', rate: 30, peaks: peaks(), agreement: at30 }, { recipe: 'none', rate: 60, peaks: peaks(), agreement: null }, { recipe: 'none', rate: 144, peaks: peaks(), agreement: agreement() }] },
  }
  return { name, record: { exit: 0 }, report }
}

const approved: SecondaryLimits = { ...SECONDARY_LIMITS, status: 'approved', approval: { by: 'owner', at: '2026-01-01', decision: 'https://example.com/decision' } }

describe('judging the baseline', () => {
  it('fails the one case over a limit though the pooled check passes nearly everywhere', () => {
    const verdicts = Array.from({ length: 20 }, (_, i) => judgeRates(scored(`case-${i}`, agreement(i === 7 ? 1 : 0.01)), approved)).flat()
    const pooled = pooledShares(verdicts).find(entry => entry.check === 'rates:positions:cloth')!
    // Each case gives a 30 Hz and a 144 Hz reading, and they pool under one check.
    expect(pooled.share).toBe(39 / 40)
    expect(pooled.failing).toEqual(['case-7'])
    expect(overall(verdicts, approved).pass).toBe(false)
  })

  it('counts a missing reading as a failure, never a pass', () => {
    const verdicts = [
      ...judgeRates({ name: 'never-ran', record: null, report: null }, approved),
      ...judgeRates(scored('broken-sample', agreement(0.01, { missing: 1 })), approved),
      ...judgeRates(scored('gap', agreement(0.01, { gaps: 1 })), approved),
    ]
    expect(verdicts.filter(entry => entry.status === 'missing').map(entry => entry.case)).toEqual(['never-ran', 'broken-sample', 'gap'])
    expect(overall(verdicts, approved)).toMatchObject({ pass: false, missing: 3 })
  })

  it('stays diagnostic until the limits are approved', () => {
    const verdicts = judgeRates(scored('clean', agreement()), SECONDARY_LIMITS)
    expect(verdicts.filter(entry => entry.status !== 'pass' && entry.status !== 'inapplicable')).toEqual([])
    expect(overall(verdicts, SECONDARY_LIMITS)).toMatchObject({ pass: false, diagnostic: true })
    expect(overall(verdicts, approved).pass).toBe(true)
  })

  it('passes the injected no-reset sweep only when its recovery trips the limit', () => {
    const transitions = (sweep: number): ReplayInput => ({
      name: 'rig',
      record: { exit: 0 },
      report: {
        kind: SECONDARY_REPLAY_KIND,
        version: SECONDARY_REPLAY_VERSION,
        span: 'event',
        cases: ['none', 'teleport', 'teleport-no-reset'].map(recipe => ({ recipe, rate: 60, deterministic: true, behaviour: [] })),
        mesh: { cases: [{ recipe: 'none', rate: 60, peaks: peaks(1), agreement: null }, { recipe: 'teleport', rate: 60, peaks: peaks(1.2), agreement: null }, { recipe: 'teleport-no-reset', rate: 60, peaks: peaks(sweep), agreement: null }] },
      },
    })
    const status = (sweep: number) => judgeTransitions(transitions(sweep), approved).filter(entry => entry.check.startsWith('teleport')).map(entry => `${entry.check} ${entry.status}`)
    expect(status(50)).toEqual(['teleport:60hz:determinism pass', 'teleport:60hz:recovery:hair pass', 'teleport:60hz:recovery-step:hair pass', 'teleport:60hz:recovery:cloth pass', 'teleport:60hz:recovery-step:cloth pass', 'teleport-no-reset:60hz:determinism pass', 'teleport-no-reset:60hz:recovery:hair pass', 'teleport-no-reset:60hz:recovery-step:hair pass', 'teleport-no-reset:60hz:recovery:cloth pass', 'teleport-no-reset:60hz:recovery-step:cloth pass'])
    expect(status(1)).toContain('teleport-no-reset:60hz:recovery:hair fail')
  })
})

describe('regression against a baseline', () => {
  const reading = (check: string, value: number | null, status: 'pass' | 'fail' | 'missing' = 'pass') => ({ case: 'rig--walk--s1--30s', stage: 'native' as const, check, status, value, limit: 1, at: null, note: '' })

  it('fails a reading worse than its own baseline though it meets the quality limit, and a defect the baseline shared still fails its quality limit', () => {
    const reference = [reading('travel:cloth', 2), reading('flips:hair', 3, 'fail'), reading('skirt', 0.8)]
    const candidate = [reading('travel:cloth', 2.5), reading('flips:hair', 3, 'fail'), reading('skirt', 0.7)]
    const regression = judgeRegression(candidate, reference, approved)
    expect(regression.map(entry => `${entry.check} ${entry.status}`)).toEqual(['regress:travel:cloth fail', 'regress:flips:hair pass', 'regress:skirt fail'])
    expect(overall([...candidate, ...regression], approved).pass).toBe(false)
    expect(overall([reading('flips:hair', 3, 'fail'), ...judgeRegression([reading('flips:hair', 3, 'fail')], reference, approved)], approved).pass).toBe(false)
  })

  it('reads a case the baseline lacks, or a reading either side lacks, as missing', () => {
    const regression = judgeRegression([reading('travel:cloth', 1), reading('travel:hair', null, 'missing'), { ...reading('travel:cloth', 1), case: 'rig--walk--s9--30s' }], [reading('travel:cloth', 1), reading('travel:hair', 1)], approved)
    expect(regression.map(entry => entry.status)).toEqual(['pass', 'missing', 'missing'])
  })
})
