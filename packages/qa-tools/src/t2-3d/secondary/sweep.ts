import type { MMDSecondaryRigReport } from '@proj-airi/stage-ui-mmd/composables/mmd/secondary'

import type { HeadlessMMDSolver } from '../runner/loader'
import type { Motion3dPiercingClass, Motion3dSecondary } from './measure'

import * as v from 'valibot'

/** The gate runs of the secondary solver: seed 1, 30 s scored after a 10 s warm-up, and `walk` again for the cost. */
export const GATE_SCENARIOS = ['walk', 'idle-drive', 'speak', 'settle', 'jump'] as const
export const GATE_RUN = { seed: 1, seconds: 30, warmup: 10 } as const
export const COST_SCENARIO = 'walk'
export const COST_RUNS = 3

/** One measured gate run. A run that ended without a measure has `secondary: null`, and `error` says which part is missing. */
export interface SecondaryRunRow {
  readonly scenario: string
  /** The run directory, relative to the results file. */
  readonly run: string
  readonly exitCode: number
  readonly error: string | null
  readonly assetSha256: string | null
  /** `performerSha256` of the run's pose recording: the tracks read before physics. */
  readonly performerSha256: string | null
  readonly secondary: Motion3dSecondary | null
  /** What the rig reader made of the author's physics rig; null under Bullet, which reads none. */
  readonly report: MMDSecondaryRigReport | null
}

/** One cost run of `walk`: the `physics.update` stage time. */
export interface SecondaryCostRun {
  readonly run: string
  readonly exitCode: number
  readonly error: string | null
  readonly meanMs: number | null
  readonly p95Ms: number | null
}

export interface SecondaryRigRow {
  readonly label: string
  readonly runs: readonly SecondaryRunRow[]
  /** The median of the cost runs' mean and 95th percentile, or null when a cost run ended without a timing. */
  readonly cost: { readonly meanMs: number | null, readonly p95Ms: number | null, readonly runs: readonly SecondaryCostRun[] }
  /** Set when the rig's `walk` runs disagree on the performer digest: the gate could not compare against it. */
  readonly error: string | null
  /** The rig reader's report from the rig's first measured run; null under Bullet. */
  readonly report: MMDSecondaryRigReport | null
}

export interface SecondarySweep {
  readonly kind: 'motion3d-secondary-sweep'
  readonly version: 2
  /** Which backend simulated hair and cloth, as `--backend` named it; `--solver` names it by default. */
  readonly backend: string
  /** The solver every run simulated on, as `--solver` picked it. */
  readonly solver: HeadlessMMDSolver
  readonly gitSha: string | null
  readonly dirty: boolean
  readonly seed: number
  readonly seconds: number
  readonly warmup: number
  readonly scenarios: readonly string[]
  readonly costRuns: number
  /** `os.loadavg()` (1, 5 and 15 minutes) before and after the cost runs, which ran one at a time. */
  readonly costLoad: { readonly before: readonly number[], readonly after: readonly number[] }
  readonly rigs: readonly SecondaryRigRow[]
}

/** The fields of a run's `summary.json` the sweep reads. */
const summarySchema = v.object({
  provenance: v.object({ assetSha256: v.optional(v.string()) }),
  timing: v.object({ stages: v.record(v.string(), v.object({ meanMs: v.number(), p95Ms: v.number() })) }),
  secondary: v.optional(v.custom<Motion3dSecondary>(value => typeof value === 'object' && value !== null && 'piercing' in value && 'layerCrossing' in value, 'not a secondary block')),
  solver: v.optional(v.object({ report: v.custom<MMDSecondaryRigReport>(value => typeof value === 'object' && value !== null && 'ignoredJoints' in value, 'not a rig report') })),
})

/** What one finished `qa:motion3d run` left: its exit code, its parsed `summary.json` and its performer digest, if any. */
export interface FinishedRun {
  readonly scenario: string
  readonly run: string
  readonly exitCode: number
  readonly summary: unknown
  readonly performerSha256: string | null
}

/**
 * The row of one measured run. A run with performer ticks without a clear arm pose exits 1 but still writes its
 * summary, so its row is measured; a `settle` run also needs its rest jitter, and a `jump` run its jumps.
 */
export function secondaryRunRow(finished: FinishedRun): SecondaryRunRow {
  const { scenario, run, exitCode, performerSha256 } = finished
  const failed = (error: string): SecondaryRunRow => ({ scenario, run, exitCode, error, assetSha256: null, performerSha256, secondary: null, report: null })
  if (finished.summary === null)
    return failed('the run wrote no summary')
  const parsed = v.safeParse(summarySchema, finished.summary)
  if (!parsed.success)
    return failed('summary.json is not a run summary')
  const { secondary, provenance, solver } = parsed.output
  const missing = !secondary
    ? 'the summary has no secondary block'
    : scenario === 'settle' && !secondary.restJitter
      ? 'the settle run has no rest jitter'
      : scenario === 'jump' && !secondary.jumps?.length
        ? 'the jump run has no jumps'
        : performerSha256 === null ? 'the run has no pose recording' : null
  return { scenario, run, exitCode, error: missing, assetSha256: provenance.assetSha256 ?? null, performerSha256, secondary: missing ? null : secondary ?? null, report: solver?.report ?? null }
}

/** The `physics.update` timing of one cost run. */
export function secondaryCostRun(finished: Omit<FinishedRun, 'scenario' | 'performerSha256'>): SecondaryCostRun {
  const { run, exitCode } = finished
  const parsed = v.safeParse(summarySchema, finished.summary)
  const stage = parsed.success ? parsed.output.timing.stages['physics.update'] : undefined
  if (!stage)
    return { run, exitCode, error: finished.summary === null ? 'the run wrote no summary' : 'the summary has no physics.update timing', meanMs: null, p95Ms: null }
  return { run, exitCode, error: null, meanMs: stage.meanMs, p95Ms: stage.p95Ms }
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

/**
 * One rig's results. Its cost is the median of the cost runs, and every `walk` run, measured or timed, must give the
 * same performer digest: otherwise the baseline's digest is not one the gate can compare against.
 */
export function secondaryRigRow(label: string, runs: readonly SecondaryRunRow[], cost: readonly SecondaryCostRun[], costDigests: readonly (string | null)[]): SecondaryRigRow {
  const timed = cost.every(run => run.meanMs !== null && run.p95Ms !== null)
  const walk = runs.find(run => run.scenario === COST_SCENARIO)?.performerSha256 ?? null
  const disagree = walk !== null && costDigests.some(digest => digest !== walk)
  return {
    label,
    runs,
    cost: {
      meanMs: timed && cost.length ? median(cost.map(run => run.meanMs ?? 0)) : null,
      p95Ms: timed && cost.length ? median(cost.map(run => run.p95Ms ?? 0)) : null,
      runs: cost,
    },
    error: disagree ? `the ${COST_SCENARIO} runs give different performer digests` : null,
    report: runs.find(run => run.report)?.report ?? null,
  }
}

/** Whether every run of the sweep was measured and agrees with itself. */
export function sweepFailures(rigs: readonly SecondaryRigRow[]): string[] {
  return rigs.flatMap(rig => [
    ...rig.runs.flatMap(run => run.error ? [`${rig.label} ${run.scenario}: ${run.error}`] : []),
    ...rig.cost.runs.flatMap(run => run.error ? [`${rig.label} cost ${run.run}: ${run.error}`] : []),
    ...rig.error ? [`${rig.label}: ${rig.error}`] : [],
  ])
}

const piercing = (value: Motion3dPiercingClass | 'no pair') => value === 'no pair' ? 'no pair' : `${value.piercedFrames} / ${value.deepest.toFixed(3)}`

/** One line per rig and run: piercing per class (frames / deepest), layer crossing frames, rest jitter, and the rig's cost. */
export function formatSweep(rigs: readonly SecondaryRigRow[]): string {
  const header = ['rig', 'scenario', 'head-hung', 'body-hung', 'crossing', 'jitter deg', 'physics.update mean / p95 ms']
  const lines = rigs.flatMap(rig => rig.runs.map((run) => {
    const cost = run.scenario === COST_SCENARIO && rig.cost.meanMs !== null ? `${rig.cost.meanMs.toFixed(2)} / ${rig.cost.p95Ms?.toFixed(2)}` : '-'
    const s = run.secondary
    if (!s)
      return [rig.label, run.scenario, `failed (exit ${run.exitCode}): ${run.error ?? 'no summary'}`]
    return [rig.label, run.scenario, piercing(s.piercing.headHung), piercing(s.piercing.bodyHung), s.layerCrossing === 'no pair' ? 'no pair' : String(s.layerCrossing.crossedFrames), s.restJitter ? s.restJitter.degPerFrame.toFixed(3) : '-', cost]
  }))
  const widths = header.map((title, i) => Math.max(title.length, ...lines.filter(line => line.length === header.length).map(line => line[i].length)))
  return [header, ...lines].map(line => line.map((cell, i) => i === line.length - 1 ? cell : cell.padEnd(widths[i])).join('  ')).join('\n')
}
