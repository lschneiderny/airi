import type { MeshAgreement, MeshPeaks } from '../secondary-replay/mesh'
import type { BaselineVerdict, ReplayIdentity, ReplayInput, ReplayReportInput } from './judge'
import type { SecondaryLimits } from './limits'

import { describe, expect, it } from 'vitest'

import { meshSampleTimes } from '../secondary-replay/mesh'
import { planReplay, planScoredReplay, REPLAY_RATES, REPLAY_RECIPES } from '../secondary-replay/plan'
import { SECONDARY_REPLAY_KIND, SECONDARY_REPLAY_VERSION } from '../secondary-replay/report'
import { CATEGORICAL_FAMILIES, checkFamily, judgeRates, judgeRegression, judgeTransitions, overall, pooledShares } from './judge'
import { limitsProblem, SECONDARY_LIMITS } from './limits'

const peak = (value: number) => ({ value, update: 0, seconds: 0 })

function peaks(travel = 1): MeshPeaks {
  return { travel: { hair: peak(travel), cloth: peak(travel) }, step: { hair: peak(travel / 60), cloth: peak(travel / 60) }, swing: { hair: peak(1), cloth: peak(1) }, crossingDepth: null, updates: 10, crossedUpdates: 0, nonFinite: 0 }
}

const identity: ReplayIdentity = { assetSha256: 'model', performerSha256: 'performer', scenario: 'walk', seed: 1, seconds: 30, warmupSeconds: 10, harness: 'harness' }

/** The common samples a whole-span replay at `rate` compares. */
const scoredSamples = (rate: number) => meshSampleTimes(planScoredReplay(rate, identity.warmupSeconds, ((identity.seconds + identity.warmupSeconds) * 60 - 1) / 60)).length

function agreement(largest = 0.01, extra: Partial<MeshAgreement> = {}, samples = scoredSamples(30)): MeshAgreement {
  const spread = { largest, mean: largest / 10, at: 1 }
  return { samples, gaps: 0, missing: 0, positions: { hair: spread, cloth: spread }, lag: { hair: { largest: 0, at: 1 }, cloth: { largest: 0, at: 1 } }, skirtWidth: null, contactMismatch: 0, contactMismatchAt: [], contactMismatchByFloor: [0, 0.02, 0.05, 0.1].map(floor => ({ floor, samples: 0 })), contactDepth: null, ...extra }
}

function reportOf(span: 'scored' | 'event', cases: ReplayReportInput['cases'], mesh: NonNullable<ReplayReportInput['mesh']>['cases']): ReplayReportInput {
  return {
    kind: SECONDARY_REPLAY_KIND,
    version: SECONDARY_REPLAY_VERSION,
    span,
    assetSha256: identity.assetSha256,
    performerSha256: identity.performerSha256,
    input: { scenario: 'walk', seed: 1, seconds: 30, warmupSeconds: 10, hz: 60, frames: 2400, source: { gitSha: 'harness', dirty: false } },
    cases,
    mesh: { cases: mesh },
  }
}

function scored(name: string, at30: MeshAgreement): ReplayInput {
  const report = reportOf('scored', REPLAY_RATES.map(rate => ({ recipe: 'none', rate, deterministic: true, behaviour: [] })), [{ recipe: 'none', rate: 30, peaks: peaks(), agreement: at30 }, { recipe: 'none', rate: 60, peaks: peaks(), agreement: null }, { recipe: 'none', rate: 144, peaks: peaks(), agreement: agreement(0.01, {}, scoredSamples(144)) }])
  return { name, record: { exit: 0 }, report, expect: identity }
}

/** A rig's full transition replay: every recipe at every rate, `sweep` the injected no-reset recovery peak. */
function transitions(sweep = 50): ReplayInput {
  const cases = REPLAY_RECIPES.flatMap(recipe => REPLAY_RATES.map(rate => ({ recipe: recipe as string, rate, deterministic: true, behaviour: [] })))
  const mesh = cases.map(({ recipe, rate }) => {
    const samples = meshSampleTimes(planReplay(recipe as typeof REPLAY_RECIPES[number], rate, identity.warmupSeconds)).length
    return { recipe, rate, peaks: peaks(recipe === 'teleport-no-reset' ? sweep : 1), agreement: rate === 60 ? null : agreement(0.01, {}, samples) }
  })
  return { name: 'rig', record: { exit: 0 }, report: reportOf('event', cases, mesh), expect: identity }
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
      ...judgeRates({ name: 'never-ran', record: null, report: null, expect: identity }, approved),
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
    // Its skirt-width check reads no skirt, which passes only under the owner's exemption.
    expect(overall(verdicts, approved).pass).toBe(false)
    expect(overall(verdicts, { ...approved, exemptions: [{ rig: 'clean', check: 'skirt-width', reason: 'no skirt' }] }).pass).toBe(true)
  })

  it('passes the injected no-reset sweep only when its recovery trips the limit', () => {
    const status = (sweep: number) => judgeTransitions(transitions(sweep), approved).filter(entry => entry.check.startsWith('teleport-no-reset:60hz:recovery')).map(entry => `${entry.check} ${entry.status}`)
    expect(status(50)).toEqual(['teleport-no-reset:60hz:recovery:hair pass', 'teleport-no-reset:60hz:recovery-step:hair pass', 'teleport-no-reset:60hz:recovery:cloth pass', 'teleport-no-reset:60hz:recovery-step:cloth pass'])
    expect(status(1)).toContain('teleport-no-reset:60hz:recovery:hair fail')
    expect(overall(judgeTransitions(transitions(), approved), approved).failing).toBe(0)
  })

  it('reads an empty, partial, repeated or swapped replay set as missing', () => {
    const full = transitions()
    const withCases = (input: ReplayInput, edit: (report: ReplayReportInput) => ReplayReportInput): ReplayInput => ({ ...input, report: edit(input.report!) })
    const empty = withCases(full, report => ({ ...report, cases: [], mesh: { cases: [] } }))
    const partial = withCases(full, report => ({ ...report, cases: report.cases.filter(entry => entry.recipe !== 'cut') }))
    const repeated = withCases(full, report => ({ ...report, mesh: { cases: [...report.mesh!.cases.slice(1), report.mesh!.cases[1]] } }))
    const rates = scored('rates', agreement())
    const swapped = withCases(rates, report => ({ ...report, cases: report.cases.map(entry => entry.rate === 144 ? { ...entry, rate: 120 } : entry) }))
    for (const verdicts of [judgeTransitions(empty, approved), judgeTransitions(partial, approved), judgeTransitions(repeated, approved), judgeRates(swapped, approved)])
      expect(verdicts.map(entry => `${entry.check} ${entry.status}`)).toEqual([expect.stringMatching(/integrity missing$/)])
  })

  it('reads a replay of another model, recording, performance or checkout, or with too few samples, as missing', () => {
    const rates = scored('rates', agreement())
    const report = rates.report!
    const broken: ReplayInput[] = [
      { ...rates, report: { ...report, assetSha256: 'other' } },
      { ...rates, report: { ...report, performerSha256: 'other' } },
      { ...rates, report: { ...report, input: { ...report.input, seed: 2 } } },
      { ...rates, report: { ...report, input: { ...report.input, frames: 1800 } } },
      { ...rates, report: { ...report, input: { ...report.input, source: { gitSha: 'harness', dirty: true } } } },
      { ...rates, report: { ...report, input: { ...report.input, source: { gitSha: 'other', dirty: false } } } },
      { ...rates, expect: { ...identity, performerSha256: null } },
    ]
    for (const input of broken)
      expect(judgeRates(input, approved).map(entry => entry.status)).toEqual(['missing'])
    const short = judgeRates(scored('short', agreement(0.01, {}, scoredSamples(30) - 1)), approved)
    expect(short.filter(entry => entry.status === 'missing').map(entry => entry.check)).toEqual(['30hz:agreement'])
    const uncompared = judgeRates(scored('uncompared', agreement(0.01, {}, 0)), approved)
    expect(uncompared.some(entry => entry.status === 'missing')).toBe(true)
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
    expect(regression.map(entry => `${entry.case} ${entry.check} ${entry.status}`)).toEqual(['rig--walk--s1--30s regress:travel:cloth pass', 'rig--walk--s1--30s regress:travel:hair missing', 'rig--walk--s9--30s regress:travel:cloth missing'])
  })

  it('reads a check only the baseline has as missing, so a dropped case never passes', () => {
    expect(judgeRegression([], [reading('travel:cloth', 1)], approved).map(entry => entry.status)).toEqual(['missing'])
  })

  it('reports duplicate checks even when neither side has a unique reading', () => {
    const repeated = [reading('travel:cloth', 1), reading('travel:cloth', 2)]
    for (const [candidate, reference] of [[repeated, repeated], [repeated, []], [[], repeated]]) {
      expect(judgeRegression(candidate, reference, approved)).toMatchObject([
        { check: 'regress:travel:cloth', status: 'missing', note: expect.stringMatching(/more than once/) },
      ])
    }
  })

  it('passes a full judgement compared with itself, with a tolerance or a status rule for every check it makes', () => {
    const verdicts: BaselineVerdict[] = [...judgeRates(scored('rig--walk--s1--30s', agreement()), approved), ...judgeTransitions(transitions(), approved), reading('travel:cloth', 2), reading('skirt', 0.8), { ...reading('settle:hair', null, 'fail'), note: 'a hold never settles' }]
    const regression = judgeRegression(verdicts, verdicts, approved)
    expect(regression.filter(entry => entry.status !== 'pass')).toEqual([])
    expect(regression).toHaveLength(verdicts.filter(entry => entry.status !== 'reading').length)
    const families = new Set(verdicts.map(entry => checkFamily(entry.check)))
    expect([...families].filter(family => !CATEGORICAL_FAMILIES.has(family) && !approved.regression[family])).toEqual([])
  })

  it('fails a check whose status got worse and reads a change of applicability as missing', () => {
    const status = (now: BaselineVerdict, then: BaselineVerdict) => judgeRegression([now], [then], approved)[0].status
    const determinism = (state: 'pass' | 'fail') => ({ ...reading('determinism', null, state), stage: 'rates' as const, check: '0hz:determinism' })
    expect(status(determinism('fail'), determinism('pass'))).toBe('fail')
    expect(status(determinism('pass'), determinism('fail'))).toBe('pass')
    expect(status(reading('settle:hair', null, 'fail'), reading('settle:hair', 3, 'fail'))).toBe('fail')
    expect(status({ ...reading('skirt', null), status: 'inapplicable' }, reading('skirt', 0.8))).toBe('missing')
  })

  it('reads a lower sweep of an injected detector as the regression', () => {
    const detector = (value: number) => ({ ...reading('teleport-no-reset:60hz:recovery:hair', value), stage: 'transitions' as const, note: 'injected sweep: a detector check, passes above the limit' })
    expect(judgeRegression([detector(10)], [detector(50)], approved)[0].status).toBe('fail')
    expect(judgeRegression([detector(80)], [detector(50)], approved)[0].status).toBe('pass')
  })
})

describe('the milestone verdict', () => {
  const skirtless = { case: 'aha--walk--s1--30s', stage: 'native' as const, check: 'skirt', status: 'inapplicable' as const, value: null, limit: null, at: null, note: 'no cloth vertex below the lower body hangs from the trunk' }
  const passing = { ...skirtless, check: 'travel:cloth', status: 'pass' as const, value: 1, limit: 8 }

  it('fails an inapplicable check until the owner exempts it for that rig', () => {
    expect(overall([passing, skirtless], approved)).toMatchObject({ pass: false, unexempt: ['aha--walk--s1--30s skirt'] })
    expect(overall([passing, skirtless], { ...approved, exemptions: [{ rig: 'vivian', check: 'skirt', reason: 'no skirt' }] }).pass).toBe(false)
    expect(overall([passing, skirtless], { ...approved, exemptions: [{ rig: 'aha', check: 'skirt', reason: 'trousers, no skirt' }] }).pass).toBe(true)
  })

  it('fails without a recorded approval, and with no verdicts at all', () => {
    expect(overall([passing], { ...approved, approval: null })).toMatchObject({ pass: false, diagnostic: true })
    expect(overall([passing], { ...approved, approval: { by: 'owner', at: 'soon', decision: 'https://example.com/decision' } }).pass).toBe(false)
    expect(overall([], approved).pass).toBe(false)
  })

  it('accepts only approved limits with an approval and proposed limits without one', () => {
    expect(limitsProblem(SECONDARY_LIMITS)).toBeNull()
    expect(limitsProblem(approved)).toBeNull()
    expect(limitsProblem({ ...SECONDARY_LIMITS, approval: approved.approval })).toMatch(/proposed/)
    expect(limitsProblem({ ...approved, approval: { ...approved.approval!, decision: 'decided' } })).toMatch(/decision/)
    expect(limitsProblem({ ...approved, exemptions: [{ rig: 'aha', check: 'skirt', reason: '' }] })).toMatch(/exemption/)
  })
})
