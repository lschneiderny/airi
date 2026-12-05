import { literal, nullable, number, object, optional, parse, record, string } from 'valibot'

/**
 * The thresholds for an obvious problem. Repeated runs at one commit spread under 2% in summed frame-step time and up
 * to 1.07x in one frame step (2026-12-04 spike, see the PR cost check ADR), so these leave a wide margin for a busy
 * machine. Smaller regressions are the nightly benchmark's job.
 */
const OFF = {
  total: { ratio: 1.25, ms: 0.5 },
  step: { ratio: 1.5, ms: 0.25 },
} as const

/** The fields of a `qa:motion3d run` summary that a cost comparison reads. */
const SummarySchema = object({
  kind: literal('motion3d-run-summary'),
  scenario: object({ id: string(), seed: number(), warmupSeconds: number() }),
  provenance: object({ scenarioVersion: optional(nullable(number())) }),
  timing: object({ frames: number(), stages: record(string(), object({ meanMs: number() })) }),
  collisions: object({ count: number() }),
})

/** One run's per-frame-step mean milliseconds and the recipe it ran. */
export interface CostRun {
  readonly scenario: string
  readonly scenarioVersion: number | null
  readonly seed: number
  readonly warmupSeconds: number
  /** Scored frames. */
  readonly frames: number
  readonly stages: Readonly<Record<string, number>>
}

/** Reads a `summary.json` written by `qa:motion3d run`; throws when it is not one. */
export function readCostSummary(json: unknown): { run: CostRun, collisions: number } {
  const summary = parse(SummarySchema, json)
  return {
    run: {
      scenario: summary.scenario.id,
      scenarioVersion: summary.provenance.scenarioVersion ?? null,
      seed: summary.scenario.seed,
      warmupSeconds: summary.scenario.warmupSeconds,
      frames: summary.timing.frames,
      stages: Object.fromEntries(Object.entries(summary.timing.stages).map(([id, stage]) => [id, stage.meanMs])),
    },
    collisions: summary.collisions.count,
  }
}

export type CostOff
  = | { readonly rule: 'total', readonly baseMs: number, readonly tipMs: number }
    | { readonly rule: 'step', readonly id: string, readonly baseMs: number, readonly tipMs: number }

export type ScenarioComparison
  = | {
    readonly status: 'compared'
    readonly scenario: string
    /** Median mean milliseconds per frame step, over the union of both sides' ids; a missing step is 0. */
    readonly base: Readonly<Record<string, number>>
    readonly tip: Readonly<Record<string, number>>
    readonly baseTotalMs: number
    readonly tipTotalMs: number
    /** Every rule the tip breaks; empty when the scenario is ok. */
    readonly off: readonly CostOff[]
  }
  | { readonly status: 'not-compared', readonly scenario: string, readonly reason: string }

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function rises(baseMs: number, tipMs: number, limit: { readonly ratio: number, readonly ms: number }): boolean {
  return tipMs - baseMs >= limit.ms && tipMs >= baseMs * limit.ratio
}

const RECIPE_FIELDS = [
  ['scenario', 'scenario'],
  ['scenarioVersion', 'scenario version'],
  ['seed', 'seed'],
  ['warmupSeconds', 'warm-up'],
  ['frames', 'scored frame count'],
] as const

/** Compares one scenario's base runs with its tip runs. Runs that differ in recipe are not compared. */
export function compareScenario(base: readonly CostRun[], tip: readonly CostRun[]): ScenarioComparison {
  const runs = [...base, ...tip]
  const scenario = runs[0]?.scenario ?? 'unknown'
  if (base.length === 0 || tip.length === 0)
    return { status: 'not-compared', scenario, reason: 'a side has no runs' }
  for (const [field, name] of RECIPE_FIELDS) {
    const values = [...new Set(runs.map(run => run[field]))]
    if (values.length > 1)
      return { status: 'not-compared', scenario, reason: `the runs differ in ${name}: ${values.join(', ')}` }
  }
  const ids = [...new Set(runs.flatMap(run => Object.keys(run.stages)))].sort()
  const side = (sideRuns: readonly CostRun[]) => Object.fromEntries(ids.map(id => [id, median(sideRuns.map(run => run.stages[id] ?? 0))]))
  const baseSteps = side(base)
  const tipSteps = side(tip)
  const baseTotalMs = ids.reduce((sum, id) => sum + baseSteps[id], 0)
  const tipTotalMs = ids.reduce((sum, id) => sum + tipSteps[id], 0)
  const off: CostOff[] = []
  if (rises(baseTotalMs, tipTotalMs, OFF.total))
    off.push({ rule: 'total', baseMs: baseTotalMs, tipMs: tipTotalMs })
  for (const id of ids) {
    if (rises(baseSteps[id], tipSteps[id], OFF.step))
      off.push({ rule: 'step', id, baseMs: baseSteps[id], tipMs: tipSteps[id] })
  }
  return { status: 'compared', scenario, base: baseSteps, tip: tipSteps, baseTotalMs, tipTotalMs, off }
}

/** `off` when any compared scenario breaks a rule. */
export function costVerdict(comparisons: readonly ScenarioComparison[]): 'ok' | 'off' {
  return comparisons.some(comparison => comparison.status === 'compared' && comparison.off.length > 0) ? 'off' : 'ok'
}
