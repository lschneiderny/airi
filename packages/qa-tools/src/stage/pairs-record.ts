import type { StageMode } from './gates'
import type { StageMeasureRecord, StageModelFormat } from './measure'
import type { StageCollectionSource } from './source'

/** Why a collection ended before every run had a valid measurement. */
export type StagePairsStop = 'signal' | 'host busy' | 'teardown'

/** One run of a collection: the launch of pair `n` on one stage host. */
export interface StagePairSlot { mode: StageMode, n: number }

export interface StagePairsRecord {
  kind: 'stage-measure-pairs'
  version: 1
  /** Read when the collection starts. `model` is the digest of `--model`, or null with `--profile`; each run names its own. */
  source: StageCollectionSource
  pairs: number
  seconds: number
  /** The `--profile` copied into each launch, or null when each launch imported `--model` itself. */
  profile: string | null
  /** With `--model`: the renderer the model was imported as. */
  format?: StageModelFormat
  runs: StageMeasureRecord[]
  /**
   * Runs that broke (launch, model mount, CDP). The gate judges the pairs that are complete and reports this count.
   * `runId` names the launch's run folder under `.temp/qa`, null when the launch never got one.
   */
  failures: (StagePairSlot & { error: string, runId: string | null })[]
  /** Null while the collection runs and once every run was measured. */
  stopped: StagePairsStop | null
}

/** The runs of the collection without a valid measurement, in launch order: ascending `n`, window before desktop. */
export function missingRuns(record: StagePairsRecord): StagePairSlot[] {
  const numbers = Array.from({ length: record.pairs }, (_, index) => index + 1)
  return numbers
    .flatMap(n => (['window', 'desktop'] as const).map(mode => ({ mode, n })))
    .filter(slot => !record.runs.some(run => run.valid && isSlot(run, slot)))
}

/** Adds a measured run in place of an earlier one of its slot; a valid run also clears the slot's failures. */
export function keepRun(record: StagePairsRecord, slot: StagePairSlot, run: StageMeasureRecord): void {
  const earlier = record.runs.findIndex(entry => isSlot(entry, slot))
  if (earlier === -1)
    record.runs.push(run)
  else
    record.runs[earlier] = run
  if (run.valid)
    record.failures = record.failures.filter(failure => !isSlot(failure, slot))
}

function isSlot(entry: { mode: StageMode, n?: number }, slot: StagePairSlot): boolean {
  return entry.mode === slot.mode && entry.n === slot.n
}
