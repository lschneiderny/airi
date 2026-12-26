import type { StageMode } from './gates'
import type { StageMeasureRecord, StageModelFormat } from './measure'
import type { StageCollectionSource } from './source'

import { readFileSync } from 'node:fs'

import { errorMessageFrom } from '@moeru/std'
import { array, boolean, integer, literal, looseObject, minValue, nullable, number, object, optional, picklist, pipe, safeParse, string } from 'valibot'

import { stageRecordSourceSchema } from './source'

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

/** A record that `--resume` cannot continue; the CLI exits 2 with the message. */
export class ResumeRefusal extends Error {}

const slotEntries = { mode: picklist(['window', 'desktop']), n: pipe(number(), integer(), minValue(1)) }

/** The fields a resume reads or compares. The rest of a kept run is written back as it was. */
const pairsRecordSchema = looseObject({
  kind: literal('stage-measure-pairs'),
  version: literal(1),
  source: object({ ...stageRecordSourceSchema.entries, model: nullable(string()) }),
  pairs: pipe(number(), integer(), minValue(1)),
  seconds: number(),
  profile: nullable(string()),
  format: optional(picklist(['vrm', 'mmd'])),
  runs: array(looseObject({ kind: literal('stage-measure'), ...slotEntries, source: stageRecordSourceSchema, valid: boolean() })),
  failures: array(looseObject({ ...slotEntries, error: string(), runId: nullable(string()) })),
  stopped: nullable(picklist(['signal', 'host busy', 'teardown'])),
})

/** Reads the pairs record that a resume continues; throws `ResumeRefusal` for an unreadable file or another kind of record. */
export function readPairsRecord(path: string): StagePairsRecord {
  let json: unknown
  try {
    json = JSON.parse(readFileSync(path, 'utf8'))
  }
  catch (error) {
    throw new ResumeRefusal(`cannot resume an unreadable record: ${errorMessageFrom(error) ?? 'unknown error'}`)
  }
  const parsed = safeParse(pairsRecordSchema, json)
  if (!parsed.success) {
    const [issue] = parsed.issues
    const at = issue.path?.map(item => String(item.key)).join('.')
    throw new ResumeRefusal(`cannot resume a file that is no measure --pairs record: ${at ? `${at}: ` : ''}${issue.message}`)
  }
  return json as StagePairsRecord
}

/**
 * The earlier record continued as `fresh`, the record a new collection would start with: its runs and failures stay,
 * and it takes the new pair count. Throws `ResumeRefusal` when the two do not describe one collection. The model of a
 * `--profile` collection is known only after a launch, so there `source.model` is null on both sides.
 */
export function resumeRecord(earlier: StagePairsRecord, fresh: StagePairsRecord): StagePairsRecord {
  const compared: [name: string, earlier: unknown, now: unknown][] = [
    ['source.gitSha', earlier.source.gitSha, fresh.source.gitSha],
    ['source.dirty', earlier.source.dirty, fresh.source.dirty],
    ['source.platform', earlier.source.platform, fresh.source.platform],
    ['source.model', earlier.source.model, fresh.source.model],
    ['seconds', earlier.seconds, fresh.seconds],
    ['profile', earlier.profile, fresh.profile],
    ['format', earlier.format ?? null, fresh.format ?? null],
  ]
  const differences = compared.filter(([, before, now]) => before !== now)
  if (differences.length > 0)
    throw new ResumeRefusal(`cannot resume a record of another collection: ${differences.map(([name, before, now]) => `${name} was ${JSON.stringify(before)}, now ${JSON.stringify(now)}`).join('; ')}`)
  if (fresh.pairs < earlier.pairs)
    throw new ResumeRefusal(`cannot resume a record of ${earlier.pairs} pairs with --pairs ${fresh.pairs}; pass ${earlier.pairs} or more`)
  return { ...earlier, pairs: fresh.pairs, stopped: null }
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
