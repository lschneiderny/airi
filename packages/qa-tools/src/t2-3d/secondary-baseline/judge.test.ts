import type { MeshAgreement, MeshPeaks, MeshSampleDifference } from '../secondary-replay/mesh'
import type { BaselineVerdict, ReplayIdentity, ReplayInput, ReplayReportInput } from './judge'
import type { SecondaryLimits } from './limits'

import { describe, expect, it } from 'vitest'

import { meshAgreement, meshSampleTimes } from '../secondary-replay/mesh'
import { planReplay, planScoredReplay, REPLAY_RATES, REPLAY_RECIPES } from '../secondary-replay/plan'
import { SECONDARY_REPLAY_KIND, SECONDARY_REPLAY_VERSION } from '../secondary-replay/report'
import { bandExcess, CATEGORICAL_FAMILIES, checkFamily, judgeRates, judgeRegression, judgeTransitions, overall, pooledShares } from './judge'
import { limitsProblem, SECONDARY_LIMITS } from './limits'

const peak = (value: number) => ({ value, update: 0, seconds: 0 })

function peaks(updates: number, travel = 1): MeshPeaks {
  return { travel: { hair: peak(travel), cloth: peak(travel) }, step: { hair: peak(travel / 60), cloth: peak(travel / 60) }, swing: { hair: peak(1), cloth: peak(1) }, crossingDepth: null, updates, crossedUpdates: 0, nonFinite: 0 }
}

const identity: ReplayIdentity = { assetSha256: 'model', performerSha256: 'performer', scenario: 'walk', seed: 1, seconds: 30, warmupSeconds: 10, harness: 'harness' }

/** The common sample times a replay compares: the whole span at `rate`, or a recipe's event window. */
const scoredTimes = (rate: number) => meshSampleTimes(planScoredReplay(rate, identity.warmupSeconds, ((identity.seconds + identity.warmupSeconds) * 60 - 1) / 60))
const eventTimes = (recipe: typeof REPLAY_RECIPES[number], rate: number) => meshSampleTimes(planReplay(recipe, rate, identity.warmupSeconds))
/** The updates a replay reads from zero on, from the same plans. */
const fromZero = (plan: { updates: readonly unknown[], zeroUpdate: number }) => plan.updates.length - plan.zeroUpdate
const scoredUpdates = (rate: number) => fromZero(planScoredReplay(rate, identity.warmupSeconds, ((identity.seconds + identity.warmupSeconds) * 60 - 1) / 60))
const eventUpdates = (recipe: typeof REPLAY_RECIPES[number], rate: number) => fromZero(planReplay(recipe, rate, identity.warmupSeconds))

/** One rate's comparison with 60 Hz as the report saves it: its per-sample rows and their agreement. */
interface Comparison { readonly agreement: MeshAgreement, readonly samples: MeshSampleDifference[] }

/**
 * Rows at `times` whose position difference is `largest`; `lead` overrides it in the second before zero. `missing` and
 * `gaps` mark that many scored rows broken or in a gap, and `mismatches` gives that many scored rows a contact mismatch.
 */
function comparison(largest = 0.01, options: { lead?: number, missing?: number, gaps?: number, mismatches?: number, leadMismatches?: number } = {}, times = scoredTimes(30)): Comparison {
  let [broken, gapped, mismatched, leadMismatched] = [options.missing ?? 0, options.gaps ?? 0, options.mismatches ?? 0, options.leadMismatches ?? 0]
  const samples = times.map(({ seconds }): MeshSampleDifference => {
    const empty = { seconds, positions: null, lag: null, skirtWidth: null, contactOnlyHere: null, contactOnlyThere: null, contactOnlyDepth: null, contactDepth: null }
    if (seconds >= 0 && broken-- > 0)
      return { ...empty, status: 'missing' }
    if (seconds >= 0 && gapped-- > 0)
      return { ...empty, status: 'gap' }
    const size = seconds < 0 ? options.lead ?? largest : largest
    const spread = { largest: size, mean: size / 10 }
    const crossed = seconds < 0 ? leadMismatched-- > 0 : mismatched-- > 0
    return { seconds, status: 'compared', positions: { hair: spread, cloth: spread }, lag: { hair: { mean: 0, max: 0 }, cloth: { mean: 0, max: 0 } }, skirtWidth: null, contactOnlyHere: crossed ? ['arm-clothing|0|1|crossing' as never] : [], contactOnlyThere: [], contactOnlyDepth: crossed ? 0.03 : 0, contactDepth: null }
  })
  return { agreement: meshAgreement(samples), samples }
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

const producer = { gitSha: 'harness', dirty: false }

function scored(name: string, at30: Comparison): ReplayInput {
  const report = reportOf('scored', REPLAY_RATES.map(rate => ({ recipe: 'none', rate, deterministic: true, behaviour: [] })), [{ recipe: 'none', rate: 30, peaks: peaks(scoredUpdates(30)), ...at30 }, { recipe: 'none', rate: 60, peaks: peaks(scoredUpdates(60)), agreement: null, samples: null }, { recipe: 'none', rate: 144, peaks: peaks(scoredUpdates(144)), ...comparison(0.01, {}, scoredTimes(144)) }])
  return { name, record: { exit: 0 }, report, producer, expect: identity }
}

/** The behaviour checks a replay of `recipe` makes, all passing. */
function behaviourOf(recipe: typeof REPLAY_RECIPES[number]): ReplayReportInput['cases'][number]['behaviour'] {
  const ids: Record<typeof REPLAY_RECIPES[number], string[]> = { 'none': [], 'stall-live': ['playback-advance', 'service-delta', 'eight-substeps', 'no-reset', 'no-catch-up'], 'stall-direct': ['playback-advance', 'service-delta', 'eight-substeps', 'no-reset', 'no-catch-up'], 'pause': ['frozen', 'resume-delta', 'no-catch-up'], 'seek-forward': ['reset-at-destination'], 'seek-backward': ['reset-at-destination'], 'cut': ['reset-at-destination'], 'wrap': ['reset-at-destination'], 'teleport': ['rigid-relocation', 'carry-kept'], 'carry-teleport': ['rigid-relocation', 'carry-kept', 'nonzero-carry'], 'teleport-no-reset': ['sweep-detected'] }
  return ids[recipe].map(id => ({ id, wants: '', saw: '', ok: true }))
}

/** A rig's full transition replay: every recipe at every rate, `sweep` the injected no-reset recovery peak. */
function transitions(sweep = 50): ReplayInput {
  const cases = REPLAY_RECIPES.flatMap(recipe => REPLAY_RATES.map(rate => ({ recipe: recipe as string, rate, deterministic: true, behaviour: behaviourOf(recipe) })))
  const mesh = REPLAY_RECIPES.flatMap(recipe => REPLAY_RATES.map((rate) => {
    const compared = rate === 60 ? { agreement: null, samples: null } : comparison(0.01, {}, eventTimes(recipe, rate))
    return { recipe: recipe as string, rate, peaks: peaks(eventUpdates(recipe, rate), recipe === 'teleport-no-reset' ? sweep : 1), ...compared }
  }))
  return { name: 'rig', record: { exit: 0 }, report: reportOf('event', cases, mesh), producer, expect: identity }
}

const approved: SecondaryLimits = { ...SECONDARY_LIMITS, status: 'approved', approval: { by: 'owner', at: '2026-01-01', decision: 'https://example.com/decision' } }

describe('judging the baseline', () => {
  it('fails the one case over a limit though the pooled check passes nearly everywhere', () => {
    const verdicts = Array.from({ length: 20 }, (_, i) => judgeRates(scored(`case-${i}`, comparison(i === 7 ? 1 : 0.01)), approved)).flat()
    const pooled = pooledShares(verdicts).find(entry => entry.check === 'rates:positions:cloth')!
    // Each case gives a 30 Hz and a 144 Hz reading, and they pool under one check.
    expect(pooled.share).toBe(39 / 40)
    expect(pooled.failing).toEqual(['case-7'])
    expect(overall(verdicts, approved).pass).toBe(false)
  })

  it('counts a missing reading as a failure, never a pass', () => {
    const verdicts = [
      ...judgeRates({ name: 'never-ran', record: null, report: null, producer, expect: identity }, approved),
      ...judgeRates(scored('broken-sample', comparison(0.01, { missing: 1 })), approved),
      ...judgeRates(scored('gap', comparison(0.01, { gaps: 1 })), approved),
    ]
    expect(verdicts.filter(entry => entry.status === 'missing').map(entry => entry.case)).toEqual(['never-ran', 'broken-sample', 'gap'])
    expect(overall(verdicts, approved)).toMatchObject({ pass: false, missing: 3 })
  })

  it('stays diagnostic until the limits are approved', () => {
    const verdicts = judgeRates(scored('clean', comparison()), SECONDARY_LIMITS)
    expect(verdicts.filter(entry => entry.status === 'fail' || entry.status === 'missing')).toEqual([])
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

  it('reports rate differences in the injected sweep but still requires complete evidence and normal teleport agreement', () => {
    const input = transitions()
    const report = input.report!
    const judge = (missing = 0) => {
      const cases = report.mesh!.cases.map(entry => entry.rate === 30 && (entry.recipe === 'teleport' || entry.recipe === 'teleport-no-reset')
        ? { ...entry, ...comparison(1, { missing }, eventTimes(entry.recipe, 30)) }
        : entry)
      return judgeTransitions({ ...input, report: { ...report, mesh: { cases } } }, approved)
    }
    const result = judge()
    expect(result.find(row => row.check === 'teleport-no-reset:30hz:positions:hair')).toMatchObject({ status: 'reading', value: 1, limit: null })
    expect(result.find(row => row.check === 'teleport:30hz:positions:hair')?.status).toBe('fail')
    expect(judge(1).find(row => row.check === 'teleport-no-reset:30hz:agreement')?.status).toBe('missing')
  })

  it('reads saved rows away from the plan\'s sample times, or a broken or blank row the totals hide, as missing', () => {
    const shifted = comparison()
    const atZero = { ...shifted, samples: shifted.samples.map(row => ({ ...row, seconds: 0 })) }
    const hidden = comparison()
    const broken = { ...hidden, samples: hidden.samples.map((row, i) => i === 40 ? { ...row, status: 'missing' as const } : row) }
    const blank = { ...hidden, samples: hidden.samples.map((row, i) => i === 12 ? { ...row, positions: null, lag: null, contactOnlyDepth: null } : row) }
    const partial = { ...hidden, samples: hidden.samples.map((row, i) => i === 15 ? { ...row, positions: { ...row.positions!, hair: null } } : row) }
    const nonFinite = { ...hidden, samples: hidden.samples.map((row, i) => i === 18 ? { ...row, lag: { ...row.lag!, cloth: null } } : row) }
    for (const input of [atZero, broken, blank, partial, nonFinite])
      expect(judgeRates(scored('rows', input), approved).filter(entry => entry.status === 'missing').map(entry => entry.check)).toEqual(['30hz:agreement'])
  })

  it('reads a transition replay without its behaviour checks, updates or finite poses as missing', () => {
    const full = transitions()
    const edit = (change: (entry: NonNullable<ReplayReportInput['mesh']>['cases'][number]) => NonNullable<ReplayReportInput['mesh']>['cases'][number]): ReplayInput => ({ ...full, report: { ...full.report!, mesh: { cases: full.report!.mesh!.cases.map(entry => entry.recipe === 'cut' && entry.rate === 144 ? change(entry) : entry) } } })
    const silent: ReplayInput = { ...full, report: { ...full.report!, cases: full.report!.cases.map(entry => ({ ...entry, behaviour: [] })) } }
    const missingChecks = (input: ReplayInput) => judgeTransitions(input, approved).filter(entry => entry.status === 'missing').map(entry => entry.check)
    expect(missingChecks(silent)).toContain('teleport:60hz:behaviour')
    expect(missingChecks(edit(entry => ({ ...entry, peaks: { ...entry.peaks, nonFinite: 1 } })))).toEqual(['cut:144hz:pose'])
    expect(missingChecks(edit(entry => ({ ...entry, peaks: { ...entry.peaks, updates: 1 } })))).toEqual(['cut:144hz:pose'])
    expect(missingChecks(edit(entry => ({ ...entry, peaks: { ...entry.peaks, updates: entry.peaks.updates - 1 } })))).toEqual(['cut:144hz:pose'])
  })

  it('judges agreement from zero on and reports the lead second apart', () => {
    const status = (input: Comparison) => Object.fromEntries(judgeRates(scored('lead', input), approved).filter(entry => entry.check.startsWith('30hz:')).map(entry => [entry.check, entry.status]))
    const leadOnly = status(comparison(0.01, { lead: 1, leadMismatches: 6 }))
    expect(leadOnly).toMatchObject({ '30hz:positions:cloth': 'pass', '30hz:contact-state': 'pass', '30hz:lead': 'reading' })
    const lead = judgeRates(scored('lead', comparison(0.01, { lead: 1, leadMismatches: 6 })), approved).find(entry => entry.check === '30hz:lead')!
    expect(lead.value).toBe(1)
    expect(lead.note).toMatch(/cloth 1 bind/)
    const scoredCount = scoredTimes(30).filter(time => time.seconds >= 0).length
    expect(status(comparison(0.01, { mismatches: Math.ceil(scoredCount * 0.3) }))['30hz:contact-state']).toBe('fail')
  })

  it('judges the cross-rate step and speed peaks only beyond the band a correct solver spans', () => {
    // Smooth motion: the 144 Hz move is 60/144 of the 60 Hz one; an instantaneous step: alike at both rates.
    expect(bandExcess(0.0064 / 0.0128, 60 / 144)).toBe(1)
    expect(bandExcess(0.1106 / 0.1106, 60 / 144)).toBe(1)
    expect(bandExcess(0.1262 / 0.1106, 60 / 144)).toBeCloseTo(1.141, 3)
    expect(bandExcess(12.7353 / 5.1243, 144 / 60)).toBeCloseTo(1.036, 3)
    expect(bandExcess(0.1, 60 / 30)).toBe(10)
    expect(bandExcess(0, 2)).toBe(Number.POSITIVE_INFINITY)
  })

  it('reads an empty, partial, repeated or swapped replay set as missing', () => {
    const full = transitions()
    const withCases = (input: ReplayInput, edit: (report: ReplayReportInput) => ReplayReportInput): ReplayInput => ({ ...input, report: edit(input.report!) })
    const empty = withCases(full, report => ({ ...report, cases: [], mesh: { cases: [] } }))
    const partial = withCases(full, report => ({ ...report, cases: report.cases.filter(entry => entry.recipe !== 'cut') }))
    const repeated = withCases(full, report => ({ ...report, mesh: { cases: [...report.mesh!.cases.slice(1), report.mesh!.cases[1]] } }))
    const rates = scored('rates', comparison())
    const swapped = withCases(rates, report => ({ ...report, cases: report.cases.map(entry => entry.rate === 144 ? { ...entry, rate: 120 } : entry) }))
    for (const verdicts of [judgeTransitions(empty, approved), judgeTransitions(partial, approved), judgeTransitions(repeated, approved), judgeRates(swapped, approved)])
      expect(verdicts.map(entry => `${entry.check} ${entry.status}`)).toEqual([expect.stringMatching(/integrity missing$/)])
  })

  it('reads a replay of another model, recording, performance or checkout, or with too few samples, as missing', () => {
    const rates = scored('rates', comparison())
    const report = rates.report!
    const broken: ReplayInput[] = [
      { ...rates, report: { ...report, assetSha256: 'other' } },
      { ...rates, report: { ...report, performerSha256: 'other' } },
      { ...rates, report: { ...report, input: { ...report.input, seed: 2 } } },
      { ...rates, report: { ...report, input: { ...report.input, frames: 1800 } } },
      { ...rates, report: { ...report, input: { ...report.input, source: { gitSha: 'harness', dirty: true } } } },
      { ...rates, report: { ...report, input: { ...report.input, source: { gitSha: 'other', dirty: false } } } },
      { ...rates, expect: { ...identity, performerSha256: null } },
      { ...rates, producer: { gitSha: 'harness', dirty: true } },
      { ...rates, producer: null },
    ]
    for (const input of broken)
      expect(judgeRates(input, approved).map(entry => entry.status)).toEqual(['missing'])
    const short = judgeRates(scored('short', { ...comparison(), samples: comparison().samples.slice(1) }), approved)
    expect(short.filter(entry => entry.status === 'missing').map(entry => entry.check)).toEqual(['30hz:agreement'])
    const uncompared = judgeRates(scored('uncompared', comparison(0.01, {}, scoredTimes(30).filter(time => time.seconds < 0))), approved)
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
    const verdicts: BaselineVerdict[] = [...judgeRates(scored('rig--walk--s1--30s', comparison()), approved), ...judgeTransitions(transitions(), approved), reading('travel:cloth', 2), reading('skirt', 0.8), { ...reading('settle:hair', null, 'fail'), note: 'a hold never settles' }]
    const regression = judgeRegression(verdicts, verdicts, approved)
    expect(regression.filter(entry => entry.status !== 'pass')).toEqual([])
    expect(regression).toHaveLength(verdicts.filter(entry => entry.status !== 'reading').length)
    const families = new Set(verdicts.filter(entry => entry.status !== 'reading').map(entry => checkFamily(entry.check)))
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
    expect(limitsProblem(JSON.parse(JSON.stringify({ ...approved, approval: { ...approved.approval!, decision: [approved.approval!.decision] } })))).toMatch(/decision/)
    expect(limitsProblem({ ...approved, exemptions: [{ rig: 'aha', check: 'skirt', reason: '' }] })).toMatch(/exemption/)
    expect(limitsProblem({ ...approved, rates: { ...approved.rates, positions: -1 } })).toMatch(/malformed/)
    expect(limitsProblem({ ...approved, native: { ...approved.native, flips: Number.POSITIVE_INFINITY } })).toMatch(/malformed/)
  })
})
