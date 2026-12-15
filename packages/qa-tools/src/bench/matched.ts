import type { BenchComparison, BenchRunRecord, BenchRunValue } from '@proj-airi/stage-shared/perf/usage'

import type { BenchScenario } from './matrix'
import type { BenchRunOutcome } from './run'

import { BENCH_PRACTICAL_FLOORS, compareBench, judgeDifference } from '@proj-airi/stage-shared/perf/usage'

import { BENCH_MMD_WALK, BENCH_V1 } from './matrix'

/**
 * The matched secondary-solver bench of #336: per rig and scenario, the reference and candidate apps run alternately on
 * one host with the secondary solver, until each side has {@link MATCHED_VALID_RUNS} valid runs. A group is judged with
 * the bench rules (`compareBench`); a regression needs a second group that agrees, or two of three groups.
 */

/** The `matrix` label of matched runs: the QA backend makes them incomparable with bench-v1 history. */
export const MATCHED_MATRIX = 'bench-v1-secondary'
export const MATCHED_SCENARIOS: readonly BenchScenario[] = [...BENCH_V1.filter(scenario => scenario.model.kind === 'mmd'), BENCH_MMD_WALK]
export const MATCHED_VALID_RUNS = 3
/** A group gives up after this many launches, so a host that keeps invalidating runs cannot hold the bench forever. */
export const MATCHED_MAX_LAUNCHES = 12
export const MATCHED_MAX_GROUPS = 3
/** The judged metrics: frame rate and frame time. CPU and memory stay readings. */
export const MATCHED_METRICS = ['fps', 'p95IntervalMs'] as const
export type MatchedMetric = (typeof MATCHED_METRICS)[number]

export type MatchedSide = 'reference' | 'candidate'

/** Reference first, then candidate twice, then reference: a launch right after another one measures slower, so neither side always follows. */
const ALTERNATION: readonly MatchedSide[] = ['reference', 'candidate', 'candidate', 'reference']

/**
 * The side of the next launch of a group, or `null` when the group is complete (both sides have enough valid runs) or
 * gave up. A side that already has its valid runs is skipped, so a replacement for an invalid run keeps the alternation.
 */
export function nextSide(launched: readonly { readonly side: MatchedSide, readonly valid: boolean }[]): MatchedSide | null {
  const valid = (side: MatchedSide) => launched.filter(launch => launch.side === side && launch.valid).length
  if (valid('reference') >= MATCHED_VALID_RUNS && valid('candidate') >= MATCHED_VALID_RUNS)
    return null
  if (launched.length >= MATCHED_MAX_LAUNCHES)
    return null
  for (let offset = 0; offset < ALTERNATION.length; offset += 1) {
    const side = ALTERNATION[(launched.length + offset) % ALTERNATION.length]
    if (valid(side) < MATCHED_VALID_RUNS)
      return side
  }
  return null
}

export interface MatchedLaunch {
  readonly side: MatchedSide
  readonly outcome: BenchRunOutcome
}

const isValid = (launch: MatchedLaunch) => launch.outcome.record?.valid === true

type MatchedComparison = Omit<Extract<BenchComparison, { status: 'compared' }>, 'metric'> & { readonly metric: MatchedMetric }

export type MetricJudgement
  = | { readonly status: 'compared', readonly verdict: MatchedComparison['verdict'], readonly comparison: MatchedComparison }
    | { readonly status: 'incomparable', readonly reasons: readonly string[] }

export interface SideReadings {
  readonly validRuns: number
  /** Launches left out, with why: an invalid record's reason, or the error of a broken launch. */
  readonly excluded: readonly { readonly run: number, readonly reason: string }[]
  readonly medianFps: number | null
  readonly medianP95FrameMsApprox: number | null
  /** Exact, from the stage's frame measurement of each valid run. */
  readonly medianP95IntervalMs: number | null
  readonly medianFramesOverBudget: number | null
  readonly medianOverBudgetShare: number | null
  /** The longest frame interval of any valid run. */
  readonly worstStallMs: number | null
}

export interface GroupJudgement {
  readonly group: number
  readonly complete: boolean
  readonly metrics: Readonly<Record<MatchedMetric, MetricJudgement>>
  readonly sides: Readonly<Record<MatchedSide, SideReadings>>
}

function median(values: readonly number[]): number | null {
  if (values.length === 0)
    return null
  const sorted = values.toSorted((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function readingsOf(launches: readonly MatchedLaunch[]): SideReadings {
  const valid = launches.filter(isValid)
  const records = valid.map(launch => launch.outcome.record!)
  const intervals = valid.flatMap(launch => launch.outcome.probe?.intervals ? [launch.outcome.probe.intervals] : [])
  const complete = intervals.length === valid.length
  return {
    validRuns: valid.length,
    excluded: launches.filter(launch => !isValid(launch)).map(({ outcome }) => ({
      run: outcome.run,
      reason: outcome.record ? `invalid: ${outcome.record.invalidReason ?? 'invalid'}` : `broken: ${outcome.error ?? 'unknown error'}`,
    })),
    medianFps: median(records.map(record => record.metrics.fps)),
    medianP95FrameMsApprox: median(records.map(record => record.metrics.p95FrameMsApprox)),
    medianP95IntervalMs: complete ? median(intervals.map(entry => entry.p95Ms)) : null,
    medianFramesOverBudget: complete ? median(intervals.map(entry => entry.overBudget)) : null,
    medianOverBudgetShare: complete ? median(intervals.map(entry => entry.frames > 0 ? entry.overBudget / entry.frames : 0)) : null,
    worstStallMs: complete && intervals.length > 0 ? Math.max(...intervals.map(entry => entry.maxMs)) : null,
  }
}

function exactIntervals(launches: readonly MatchedLaunch[]): BenchRunValue[] {
  return launches.filter(isValid).flatMap(({ outcome }) => {
    const intervals = outcome.probe?.intervals
    if (!intervals || !Number.isInteger(intervals.frames) || intervals.frames <= 0 || !Number.isFinite(intervals.p95Ms) || intervals.p95Ms <= 0)
      return []
    return [{ run: outcome.record!.run, t: outcome.record!.t, value: intervals.p95Ms }]
  })
}

/** Both metrics use the same matched runs and pair-local noise rules. Only the stage probe has exact intervals. */
export function judgeGroup(group: number, launches: readonly MatchedLaunch[]): GroupJudgement {
  const side = (which: MatchedSide) => launches.filter(launch => launch.side === which)
  const runs = (which: MatchedSide): BenchRunRecord[] => side(which).filter(isValid).map(launch => launch.outcome.record!)
  // Both sides must have run on one display: one size, scale and refresh rate over every valid run's measured windows.
  const displays = launches.filter(isValid).map(launch => launch.outcome.probe?.windows?.displays ?? [])
  const displayKeys = new Set(displays.flat().map(display => JSON.stringify(display)))
  const displayRefusal = displays.some(entry => entry.length === 0)
    ? 'display-missing: a valid run recorded no display'
    : displayKeys.size > 1 ? `display-mismatch: ${[...displayKeys].join(' vs ')}` : null
  const runsA = runs('reference')
  const runsB = runs('candidate')
  const comparison = compareBench({ runsA, runsB, history: [], metric: 'fps' })
  let metrics: GroupJudgement['metrics']
  if (comparison.status === 'refused' || displayRefusal !== null) {
    const reasons = comparison.status === 'refused' ? comparison.refusals.map(refusal => `${refusal.reason}: ${refusal.detail}`) : []
    if (displayRefusal !== null)
      reasons.push(displayRefusal)
    const refused: MetricJudgement = { status: 'incomparable', reasons }
    metrics = { fps: refused, p95IntervalMs: refused }
  }
  else {
    const fps: MetricJudgement = { status: 'compared', verdict: comparison.verdict, comparison: { ...comparison, metric: 'fps' } }
    const valuesA = exactIntervals(side('reference'))
    const valuesB = exactIntervals(side('candidate'))
    if (valuesA.length !== runsA.length || valuesB.length !== runsB.length) {
      metrics = { fps, p95IntervalMs: { status: 'incomparable', reasons: ['intervals-missing: a valid run lacks an exact p95'] } }
    }
    else {
      const result = judgeDifference({
        valuesA: valuesA.map(entry => entry.value),
        valuesB: valuesB.map(entry => entry.value),
        historyGroups: [],
        floor: BENCH_PRACTICAL_FLOORS.p95FrameMsApprox,
        higherIsWorse: true,
      })
      const p95: MatchedComparison = { ...comparison, metric: 'p95IntervalMs', valuesA, valuesB, ...result }
      metrics = { fps, p95IntervalMs: { status: 'compared', verdict: p95.verdict, comparison: p95 } }
    }
  }
  return {
    group,
    complete: runsA.length >= MATCHED_VALID_RUNS && runsB.length >= MATCHED_VALID_RUNS,
    metrics,
    sides: { reference: readingsOf(side('reference')), candidate: readingsOf(side('candidate')) },
  }
}

/**
 * The verdict of one metric over a case's groups:
 * - `incomparable`: the first group could not be compared (missing runs, refusals), or a regression was neither
 *   confirmed nor cleared by two compared groups;
 * - `within-noise` or `improvement`: the first group's verdict;
 * - `confirmed-regression`: two groups judged a regression;
 * - `unconfirmed-regression`: the first group judged a regression and both confirmation groups compared without one;
 * - `needs-confirmation`: the first group judged a regression and the groups that decide it are not all in.
 */
export type MetricVerdict = 'incomparable' | 'within-noise' | 'improvement' | 'confirmed-regression' | 'unconfirmed-regression' | 'needs-confirmation'

export function metricVerdict(groups: readonly GroupJudgement[], metric: MatchedMetric): MetricVerdict {
  const verdicts = groups.map(group => group.metrics[metric].status === 'compared' ? (group.metrics[metric] as Extract<MetricJudgement, { status: 'compared' }>).verdict : null)
  const [first] = verdicts
  if (first === undefined || first === null)
    return 'incomparable'
  const regressions = verdicts.filter(verdict => verdict === 'regression').length
  if (regressions >= 2)
    return 'confirmed-regression'
  if (first !== 'regression')
    return first
  // One regression so far: a second group confirms it by agreeing; a second that disagrees or cannot compare calls a third.
  if (verdicts.length < MATCHED_MAX_GROUPS)
    return 'needs-confirmation'
  // Clearing it takes two compared groups without a regression; missing confirmation data never passes.
  return verdicts.filter(verdict => verdict !== null && verdict !== 'regression').length >= 2 ? 'unconfirmed-regression' : 'incomparable'
}

/** Whether the case needs another matched group: some metric still waits for its confirmation. */
export function needsAnotherGroup(groups: readonly GroupJudgement[]): boolean {
  return groups.length < MATCHED_MAX_GROUPS && MATCHED_METRICS.some(metric => metricVerdict(groups, metric) === 'needs-confirmation')
}

/** A case blocks when any metric is a confirmed regression, and cannot pass when any is incomparable or undecided. */
export function caseVerdict(groups: readonly GroupJudgement[]): 'pass' | 'confirmed-regression' | 'incomparable' | 'undecided' {
  const verdicts = MATCHED_METRICS.map(metric => metricVerdict(groups, metric))
  if (verdicts.includes('confirmed-regression'))
    return 'confirmed-regression'
  if (verdicts.includes('incomparable'))
    return 'incomparable'
  if (verdicts.includes('needs-confirmation'))
    return 'undecided'
  return 'pass'
}

export interface MatchedCase {
  readonly groups: readonly { readonly launches: readonly MatchedLaunch[], readonly judgement: GroupJudgement }[]
  readonly verdict: ReturnType<typeof caseVerdict>
  readonly metrics: Readonly<Record<MatchedMetric, MetricVerdict>>
}

/** Thrown by a `launch` to stop the whole bench, such as a host that stays busy; the case keeps what it measured. */
export class MatchedStop extends Error {}

function summarizeCase(groups: MatchedCase['groups']): MatchedCase {
  const judgements = groups.map(group => group.judgement)
  return {
    groups,
    verdict: caseVerdict(judgements),
    metrics: Object.fromEntries(MATCHED_METRICS.map(metric => [metric, metricVerdict(judgements, metric)])) as Record<MatchedMetric, MetricVerdict>,
  }
}

/**
 * Runs one rig and scenario: matched groups of alternating launches until every metric is decided or
 * {@link MATCHED_MAX_GROUPS} groups ran. `launch` measures one run of a side; `run` counts that side's launches within
 * the group from 1. `onProgress` receives the case after every launch, so an interrupted bench keeps its record.
 */
export async function runMatchedCase(options: {
  readonly builds: Readonly<Record<MatchedSide, { readonly sha: string }>>
  readonly launch: (side: MatchedSide, group: number, run: number) => Promise<BenchRunOutcome>
  readonly onProgress?: (current: MatchedCase) => void
}): Promise<MatchedCase> {
  const groups: { launches: MatchedLaunch[], judgement: GroupJudgement }[] = []
  do {
    const group = groups.length + 1
    const entry = { launches: [] as MatchedLaunch[], judgement: judgeGroup(group, []) }
    groups.push(entry)
    for (;;) {
      const side = nextSide(entry.launches.map(launch => ({ side: launch.side, valid: isValid(launch) })))
      if (side === null)
        break
      const run = entry.launches.filter(launch => launch.side === side).length + 1
      const outcome = await options.launch(side, group, run)
      if (outcome.record && (outcome.record.dirty || outcome.record.sha !== options.builds[side].sha))
        throw new MatchedStop(`${side} run ${run} differs from the pinned clean build in group ${group}`)
      entry.launches.push({ side, outcome })
      entry.judgement = judgeGroup(group, entry.launches)
      options.onProgress?.(summarizeCase(groups))
    }
  } while (needsAnotherGroup(groups.map(group => group.judgement)))
  return summarizeCase(groups)
}
