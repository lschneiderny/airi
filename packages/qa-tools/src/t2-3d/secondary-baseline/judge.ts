import type { Motion3dSecondaryReport, SecondaryReportClipSpan } from '../contact/report'
import type { MeshAgreement, MeshPeaks, MeshSampleDifference } from '../secondary-replay/mesh'
import type { ReplayRecipe } from '../secondary-replay/plan'
import type { BehaviourCheck } from '../secondary-replay/report'
import type { SecondaryLimits } from './limits'
import type { BaselineCase } from './matrix'

import { isDeepStrictEqual } from 'node:util'

import { clipSpans, SECONDARY_REPORT_KIND, SECONDARY_REPORT_VERSION } from '../contact/report'
import { SURFACE_CHECKS } from '../contact/surface-contact'
import { MOVEMENT_PARTS } from '../movement/measure'
import { cueFrame } from '../runner/cues'
import { motion3dScenarios } from '../scenarios'
import { meshAgreement, meshSampleTimes } from '../secondary-replay/mesh'
import { planReplay, planScoredReplay, REFERENCE_RATE, REPLAY_RATES, REPLAY_RECIPES } from '../secondary-replay/plan'
import { SECONDARY_REPLAY_KIND, SECONDARY_REPLAY_VERSION } from '../secondary-replay/report'
import { limitsProblem } from './limits'
import { WARMUP_SECONDS } from './matrix'

/**
 * One check of one case. `missing`: the reading the check needs is absent or broken, which fails like `fail`.
 * `inapplicable`: the rig has no part the check reads, with the geometry evidence in `note`; it needs the owner's
 * approved reason before it counts. `reading`: reported without a limit.
 */
export interface BaselineVerdict {
  readonly case: string
  readonly stage: 'native' | 'rates' | 'transitions'
  readonly check: string
  readonly status: 'pass' | 'fail' | 'missing' | 'inapplicable' | 'reading'
  readonly value: number | null
  readonly limit: number | null
  /** Where the worst reading is: scored seconds, or seconds after the recovery clock, with what it names. */
  readonly at: string | null
  readonly note: string
}

/** The run record the matrix writes beside each output: the command's exit code. */
export interface BaselineCaseRecord {
  readonly exit: number | null
}

/** What a judged native case gives the judge: its run record, report and summary, each null when absent. */
export interface NativeInput {
  readonly runtime: string
  readonly entry: BaselineCase
  readonly record: BaselineCaseRecord | null
  readonly report: Motion3dSecondaryReport | null
  readonly summary: {
    readonly owned?: Parameters<typeof clipSpans>[0]
    readonly secondary?: { readonly restJitter?: { readonly degPerFrame: number, readonly bone: string | null } }
  } | null
}

/** The parts of a `qa:motion3d secondary-replay` report the judge reads. */
export interface ReplayReportInput {
  readonly kind: string
  readonly version: number
  readonly span?: 'event' | 'scored'
  readonly assetSha256: string | null
  readonly performerSha256: string | null
  /** The recording the replay read, from its header. */
  readonly input: {
    readonly scenario: string
    readonly seed: number | null
    readonly seconds: number
    readonly warmupSeconds: number
    readonly hz: number
    readonly frames: number
    readonly source: { readonly gitSha: string | null, readonly dirty: boolean | null }
  }
  readonly cases: readonly { readonly recipe: string, readonly rate: number, readonly deterministic: boolean, readonly behaviour: readonly BehaviourCheck[] }[]
  readonly mesh: { readonly cases: readonly { readonly recipe: string, readonly rate: number, readonly peaks: MeshPeaks, readonly agreement: MeshAgreement | null, readonly samples?: readonly MeshSampleDifference[] | null }[] } | null
}

/** What a replay must have read: its native case's model, recording and run, from the plan and the native run's own files. */
export interface ReplayIdentity {
  readonly assetSha256: string
  /** The performer digest of the native run's pose recording, or null when it could not be read. */
  readonly performerSha256: string | null
  readonly scenario: string
  readonly seed: number
  readonly seconds: number
  readonly warmupSeconds: number
  /** The plan's harness commit: the native run that wrote the recording ran there, clean. */
  readonly harness: string
}

export interface ReplayInput {
  /** The case or rig the replay belongs to. */
  readonly name: string
  readonly record: BaselineCaseRecord | null
  readonly report: ReplayReportInput | null
  /** The checkout that ran the replay, from the replay run's summary, or null when it has none. */
  readonly producer: { readonly gitSha: string | null, readonly dirty: boolean | null } | null
  readonly expect: ReplayIdentity
}

const fixed = (value: number, digits = 3) => Number(value.toFixed(digits)).toString()

function verdict(base: Pick<BaselineVerdict, 'case' | 'stage' | 'check'>, value: number, limit: number, at: string | null, note = '', higherFails = true): BaselineVerdict {
  const ok = higherFails ? value <= limit : value >= limit
  return { ...base, status: ok ? 'pass' : 'fail', value, limit, at, note }
}

const missing = (base: Pick<BaselineVerdict, 'case' | 'stage' | 'check'>, note: string): BaselineVerdict => ({ ...base, status: 'missing', value: null, limit: null, at: null, note })
const inapplicable = (base: Pick<BaselineVerdict, 'case' | 'stage' | 'check'>, note: string): BaselineVerdict => ({ ...base, status: 'inapplicable', value: null, limit: null, at: null, note })

/** The #315 bones per rig, each read past its authored limit in every first-seed scenario run of its rig. */
export const NAMED_BONES: Readonly<Record<string, readonly string[]>> = { vivian: ['左袖_1_4'], ellen: ['Q_0_12', '右D_17_1'], carlotta: ['左Sleeve_10'] }

/** The turns of a case's scenario, scored frames: what a jump run's movement reading must report, in order. */
function scenarioTurns(entry: BaselineCase): { degrees: number, frame: number }[] {
  const scenario = motion3dScenarios.find(candidate => candidate.id === entry.scenario)
  return (scenario?.timeline(entry.seed, entry.seconds) ?? []).flatMap(cue => cue.kind === 'hold-turn' ? [{ degrees: cue.degrees, frame: cueFrame(cue.at, WARMUP_SECONDS) - WARMUP_SECONDS * REFERENCE_RATE }] : [])
}

export function clipFixtureProblem(owned: Parameters<typeof clipSpans>[0] | undefined, frames: number, reported: readonly SecondaryReportClipSpan[]): string | null {
  if (!owned || owned.perFrame?.length !== frames)
    return 'the clip fixture lacks a complete arm ownership recording'
  const spans = clipSpans(owned)
  if (spans.filter(span => span.side === 'right').length !== 2 || !isDeepStrictEqual(spans, reported))
    return 'the clip fixture must record both right-arm claims in the summary and the contact report'
  return null
}

/** Why a native case cannot be read at all, or null when its report is complete and pinned to the planned runtime. */
export function nativeIntegrity(input: NativeInput): string | null {
  const { record, report, entry } = input
  if (!record)
    return 'the case never ran'
  if (record.exit !== 0)
    return `the run exited ${record.exit}`
  if (!report)
    return 'no secondary report'
  if (report.kind !== SECONDARY_REPORT_KIND || report.version !== SECONDARY_REPORT_VERSION)
    return `report ${report.kind} v${report.version} is not ${SECONDARY_REPORT_KIND} v${SECONDARY_REPORT_VERSION}`
  if (report.revision.harness.dirty)
    return 'the harness checkout was dirty'
  if (!report.revision.baseline || !report.revision.baseline.revision.startsWith(input.runtime) || report.revision.baseline.runtimeDiff.length)
    return `the run is not pinned to the ${input.runtime} runtime`
  if (!report.equivalence.checked)
    return 'the run did not verify that the report left it unchanged'
  if (report.recipe.scenario !== entry.scenario || report.recipe.seed !== entry.seed || report.recipe.seconds !== entry.seconds || report.recipe.solver !== 'secondary')
    return `the report's recipe ${report.recipe.scenario} s${report.recipe.seed} ${report.recipe.seconds} s ${report.recipe.solver} is not the case's`
  const knobs = Object.entries(report.recipe.knobs)
  if (knobs.length)
    return `the run set ${knobs.map(([name, value]) => `${name}=${value}`).join(', ')}, which a baseline case leaves at the default`
  if (report.recipe.hz !== REFERENCE_RATE || report.recipe.warmupSeconds !== WARMUP_SECONDS
    || report.frames.warmup !== WARMUP_SECONDS * REFERENCE_RATE || report.frames.scored !== entry.seconds * REFERENCE_RATE) {
    return 'the native report does not cover the planned warm-up and scored frames at 60 Hz'
  }
  if (report.frames.measured !== report.frames.scored)
    return `${report.frames.measured} of ${report.frames.scored} scored frames measured`
  if (entry.scenario === 'gesture-under-clip')
    return clipFixtureProblem(input.summary?.owned, report.frames.scored, report.surface?.clip)
  return null
}

/** Judges one native 60 Hz case against the limits, each check on its own. */
export function judgeNative(input: NativeInput, limits: SecondaryLimits): BaselineVerdict[] {
  const name = input.entry.id
  const base = (check: string) => ({ case: name, stage: 'native' as const, check })
  const broken = nativeIntegrity(input)
  const out: BaselineVerdict[] = [broken ? missing(base('integrity'), broken) : { ...base('integrity'), status: 'pass', value: null, limit: null, at: null, note: 'pinned, deterministic, every scored frame measured' }]
  const report = broken ? null : input.report
  const { native } = limits

  for (const check of SURFACE_CHECKS) {
    const b = base(`contact:${check}`)
    const surface = report?.surface
    if (!surface || surface.status === 'missing' || !surface.contact) {
      out.push(missing(b, surface ? `surface reading missing: ${surface.missing.join(', ')}` : 'no report'))
      continue
    }
    const result = surface.contact.checks[check]
    if (result.status === 'absent') {
      out.push(inapplicable(b, `no part of a kind the check needs: tested triangles ${result.triangles.join(' and ')}`))
      continue
    }
    const cases = surface.contact.cases.filter(entry => entry.check === check)
    const worst = cases.reduce<typeof cases[number] | null>((deepest, entry) => !deepest || entry.deepest.depth > deepest.deepest.depth ? entry : deepest, null)
    if (!worst && result.crossedFrames + result.deeperFrames > 0) {
      out.push(missing(b, `${result.crossedFrames + result.deeperFrames} frames cross with no case recorded`))
      continue
    }
    out.push(verdict(b, worst?.deepest.depth ?? 0, native.contactDepth[check], worst ? `${fixed(worst.deepest.at, 2)} s ${worst.kind} ${worst.a.part} / ${worst.b.part}` : null, `${cases.length} cases, ${result.crossedFrames} crossed and ${result.deeperFrames} deeper-than-rest frames of ${surface.contact.frames}`))
  }

  const movement = report?.movement
  const reading = movement?.status === 'measured' ? movement.reading : null
  const movementMissing = movement ? `movement reading missing: ${movement.missing.join(', ')}` : 'no report'
  if (reading && movement && movement.faults.length) {
    out.push(missing(base('movement'), 'the report injected faults into its own measure: a detector check, not a reading of the run'))
  }
  else {
    for (const part of MOVEMENT_PARTS) {
      if (!reading) {
        for (const check of ['flips', 'travel', 'frozen'])
          out.push(missing(base(`${check}:${part}`), movementMissing))
        continue
      }
      const flips = reading.flips[part]
      if (reading.bones[part] === 0) {
        out.push(inapplicable(base(`flips:${part}`), `no simulated ${part} bone`))
      }
      else {
        const worst = flips.worst[0]
        out.push(verdict(base(`flips:${part}`), flips.episodes, native.flips, worst ? `${fixed(worst.from.seconds, 2)} s ${worst.bone} ${fixed(worst.peak.value, 1)} deg` : null, `${flips.frames} frames`))
      }
      if (reading.vertices[part] === 0) {
        out.push(inapplicable(base(`travel:${part}`), `no measured ${part} vertex (${reading.bones[part]} simulated bones)`))
      }
      else {
        const windows = input.entry.scenario === 'jump' && reading.turns.length ? reading.turns.map(turn => turn.firstSecond) : [reading.run]
        let value = 0
        let at: string | null = null
        let absent = 0
        for (const window of windows) {
          const peak = window.parts[part]?.travel?.anchor.peak
          if (!peak || !Number.isFinite(peak.value))
            absent++
          else if (peak.value > value)
            [value, at] = [peak.value, `${fixed(peak.seconds, 2)} s vertex ${peak.vertex}`]
        }
        if (absent)
          out.push(missing(base(`travel:${part}`), `${absent} of ${windows.length} windows have no travel peak`))
        else
          out.push(verdict(base(`travel:${part}`), value, native.travel[part], at, windows.length > 1 ? 'first second after each turn' : 'whole run'))
      }
      const follow = reading.follow[part]
      if (!follow) {
        out.push(inapplicable(base(`frozen:${part}`), `no ${part} chain tip`))
      }
      else {
        const longest = follow.frozen.longest[0]
        out.push(verdict(base(`frozen:${part}`), follow.frozen.episodes, native.frozen, longest ? `${fixed(longest.from.seconds, 2)}-${fixed(longest.to.seconds, 2)} s ${longest.bone}` : null, `${follow.frozen.frames} frames`))
        out.push({ ...base(`locked:${part}`), status: 'reading', value: follow.locked.length, limit: null, at: null, note: follow.locked.length ? `authored locked chains, left out of frozen: ${follow.locked.join(', ')}` : 'none' })
      }
    }
    if (!reading)
      out.push(missing(base('skirt'), movementMissing))
    else if (!reading.skirt)
      out.push(inapplicable(base('skirt'), 'no cloth vertex below the lower body hangs from the trunk'))
    else
      out.push(verdict(base('skirt'), reading.skirt.min.share, native.skirtMin, `${fixed(reading.skirt.min.seconds, 2)} s`, `median ${fixed(reading.skirt.median)}`, false))

    if (input.entry.scenario === 'jump') {
      for (const part of MOVEMENT_PARTS) {
        if (!reading) {
          out.push(missing(base(`settle:${part}`), movementMissing), missing(base(`shake:${part}`), movementMissing))
          continue
        }
        const turns = scenarioTurns(input.entry)
        if (!turns.length || JSON.stringify(reading.turns.map(turn => [turn.degrees, turn.frame])) !== JSON.stringify(turns.map(turn => [turn.degrees, turn.frame]))) {
          out.push(missing(base(`settle:${part}`), `the jump run reports turns ${reading.turns.map(turn => `${turn.degrees} deg at frame ${turn.frame}`).join(', ') || 'none'}, not its scenario's`), missing(base(`shake:${part}`), 'turns not the scenario\'s'))
          continue
        }
        if (reading.vertices[part] === 0) {
          out.push(inapplicable(base(`settle:${part}`), `no measured ${part} vertex`), inapplicable(base(`shake:${part}`), `no measured ${part} vertex`))
          continue
        }
        let settle = 0
        let settleAt = ''
        let never = false
        let shake = 0
        let shakeAt = ''
        let shakeMissing = 0
        for (const turn of reading.turns) {
          const s = turn.settle[part]
          if (!s || s.seconds === null)
            never = true
          else if (s.seconds > settle)
            [settle, settleAt] = [s.seconds, `${turn.degrees} deg turn`]
          const peak = turn.final.parts[part]?.travel?.anchor.peak
          if (!peak || !Number.isFinite(peak.value))
            shakeMissing++
          else if (peak.value > shake)
            [shake, shakeAt] = [peak.value, `${turn.degrees} deg hold ${fixed(peak.seconds, 2)} s`]
        }
        out.push(never
          ? { ...base(`settle:${part}`), status: 'fail', value: null, limit: native.settleSeconds, at: null, note: 'a hold never settles' }
          : verdict(base(`settle:${part}`), settle, native.settleSeconds, settleAt))
        out.push(shakeMissing ? missing(base(`shake:${part}`), `${shakeMissing} holds have no travel peak`) : verdict(base(`shake:${part}`), shake, native.shake, shakeAt || null, 'last two seconds of each hold'))
      }
    }
    if (input.entry.scenario === 'settle') {
      const jitter = input.summary?.secondary?.restJitter
      out.push(jitter ? verdict(base('rest-jitter'), jitter.degPerFrame, native.restJitter, jitter.bone) : missing(base('rest-jitter'), 'the summary has no rest jitter'))
    }
    if (reading) {
      // The #315 bones must be read on their rig in each first-seed scenario run, so a dropped reading cannot pass.
      if (input.entry.seed === 1 && input.entry.source === 'scenario') {
        for (const bone of NAMED_BONES[input.entry.rig] ?? []) {
          const found = reading.limits.readings.filter(limit => limit.bone === bone)
          if (found.length !== 1 || ![found[0].max.degrees, found[0].max.seconds, found[0].limit, found[0].median, found[0].swing.degrees].every(Number.isFinite))
            out.push(missing(base(`joint-limit:${bone}`), found.length ? `${found.length} readings of the #315 bone ${bone}, not one complete reading` : `no reading of the #315 bone ${bone}`))
        }
      }
      for (const limit of reading.limits.readings) {
        out.push({ ...base(`joint-limit:${limit.bone}`), status: 'reading', value: limit.max.degrees, limit: null, at: `${fixed(limit.max.seconds, 2)} s`, note: `${limit.part}, limit ${fixed(limit.limit, 1)} deg, median past it ${fixed(limit.median, 1)} deg, longest ${limit.longest?.frames ?? 0} frames, largest swing ${fixed(limit.swing.degrees, 1)} deg` })
      }
    }
  }
  return out
}

/**
 * Why a replay cannot be read, or null. Besides a run that exited 0 with a mesh reading of the right span, the replay
 * must have read its own native case: the same model file, the recording of that case's scenario, seed and lengths at
 * 60 Hz, written by the plan's clean harness, with the performer digest of the native run's pose recording.
 */
function replayIntegrity(input: ReplayInput, span: 'event' | 'scored'): string | null {
  if (!input.record)
    return 'the replay never ran'
  if (input.record.exit !== 0)
    return `the replay exited ${input.record.exit}`
  const { report, expect } = input
  if (!report)
    return 'no replay report'
  if (report.kind !== SECONDARY_REPLAY_KIND || report.version !== SECONDARY_REPLAY_VERSION)
    return `report ${report.kind} v${report.version} is not ${SECONDARY_REPLAY_KIND} v${SECONDARY_REPLAY_VERSION}`
  if ((report.span ?? 'event') !== span)
    return `the replay spans ${report.span}, not ${span}`
  if (!report.mesh)
    return 'the replay did not read the mesh'
  // Replays from before the one-update move and the contact floors were read keep the same version on this branch.
  if (!Array.isArray(report.cases) || !Array.isArray(report.mesh.cases) || report.mesh.cases.some(entry => !entry.peaks?.step || (entry.agreement && !Array.isArray(entry.agreement.contactMismatchByFloor))))
    return 'the replay has no one-update move or contact floor reading'
  if (report.assetSha256 !== expect.assetSha256)
    return `the replay read model ${String(report.assetSha256).slice(0, 12)}, not the case's`
  const { input: read } = report
  if (read?.scenario !== expect.scenario || read.seed !== expect.seed || read.seconds !== expect.seconds || read.warmupSeconds !== expect.warmupSeconds || read.hz !== REFERENCE_RATE || read.frames !== (expect.seconds + expect.warmupSeconds) * REFERENCE_RATE)
    return `the replay read a recording of ${read?.scenario} s${read?.seed} ${read?.seconds} s at ${read?.hz} Hz, not the case's`
  if (input.producer?.gitSha !== expect.harness || input.producer.dirty !== false)
    return `the replay ran at ${input.producer?.gitSha?.slice(0, 9) ?? 'an unknown checkout'}${input.producer?.dirty ? ' with changes' : ''}, not the plan's clean harness`
  if (read.source.gitSha !== expect.harness || read.source.dirty !== false)
    return `the recording comes from ${read.source.gitSha?.slice(0, 9)}${read.source.dirty ? ' with changes' : ''}, not the plan's clean harness`
  if (!expect.performerSha256)
    return 'the native run\'s pose recording could not be read'
  if (report.performerSha256 !== expect.performerSha256)
    return 'the replay read another performance than the native run recorded'
  return null
}

/**
 * The replays a report must hold, each once, as `recipe@rate`, and why the report's set differs, or null. A missing,
 * extra or repeated case makes the whole report unreadable, so no swapped or partial set passes.
 */
function caseSetProblem(report: ReplayReportInput, recipes: readonly string[]): string | null {
  const expected = recipes.flatMap(recipe => REPLAY_RATES.map(rate => `${recipe}@${rate}`)).sort()
  for (const [what, list] of [['replays', report.cases], ['mesh readings', report.mesh!.cases]] as const) {
    const seen = list.map(entry => `${entry.recipe}@${entry.rate}`).sort()
    if (seen.join() !== expected.join()) {
      const extra = seen.filter((key, i) => !expected.includes(key) || seen.indexOf(key) !== i)
      const absent = expected.filter(key => !seen.includes(key))
      return `the ${what} are not each of ${recipes.length === 1 ? recipes[0] : `${recipes.length} recipes`} at ${REPLAY_RATES.join(', ')} Hz once: ${absent.length ? `missing ${absent.join(', ')}` : ''}${absent.length && extra.length ? '; ' : ''}${extra.length ? `extra or repeated ${extra.join(', ')}` : ''}`
    }
  }
  return null
}

/** What a replay of `recipe` at `rate` must read, from the plan it runs: its common sample times, seconds from zero, and its updates from zero on. */
interface ExpectedReplay {
  readonly times: readonly number[]
  readonly updates: number
}

function expectedReplay(identity: ReplayIdentity, recipe: ReplayRecipe, rate: number, span: 'event' | 'scored'): ExpectedReplay {
  const lastTime = ((identity.seconds + identity.warmupSeconds) * REFERENCE_RATE - 1) / REFERENCE_RATE
  const plan = span === 'scored' ? planScoredReplay(rate, identity.warmupSeconds, lastTime) : planReplay(recipe, rate, identity.warmupSeconds)
  return { times: meshSampleTimes(plan).map(time => time.seconds), updates: plan.updates.length - plan.zeroUpdate }
}

/** Why a replay's mesh peaks cannot be read, or null: every planned update from zero on was read, each with a finite pose. */
function peaksProblem(peaks: MeshPeaks, expected: ExpectedReplay): string | null {
  if (peaks.updates !== expected.updates)
    return `${peaks.updates} updates read from zero on, not the plan's ${expected.updates}`
  if (peaks.nonFinite)
    return `${peaks.nonFinite} updates with a pose that was not finite`
  return null
}

/**
 * Which measurements a compared row carries, or null when one it carries is not finite. A case measures the same parts
 * at every sample, so every compared row of a case must carry the same set; a value lost to `null`, as JSON writes a
 * non-finite number, changes it.
 */
function rowShape(row: MeshSampleDifference): string | null {
  const finite = (...values: unknown[]) => values.every(value => typeof value === 'number' && Number.isFinite(value))
  if (!row.positions || !row.lag || !Array.isArray(row.contactOnlyHere) || !Array.isArray(row.contactOnlyThere) || !finite(row.contactOnlyDepth))
    return null
  const shape: string[] = []
  for (const part of MOVEMENT_PARTS) {
    const positions = row.positions[part]
    const lag = row.lag[part]
    if (positions && !finite(positions.largest, positions.mean))
      return null
    if (lag && !finite(lag.mean, lag.max))
      return null
    shape.push(`${part}:${positions ? 'p' : ''}${lag ? 'l' : ''}`)
  }
  if (row.skirtWidth !== null && !finite(row.skirtWidth))
    return null
  shape.push(row.skirtWidth === null ? '' : 'skirt')
  return shape.join(',')
}

/** How many compared rows lack a measurement or carry another set of them than the case's first compared row. */
function incompleteRows(rows: readonly MeshSampleDifference[]): number {
  const shapes = rows.filter(row => row.status === 'compared').map(rowShape)
  return shapes.filter(shape => shape === null || shape !== shapes[0]).length
}

/**
 * How far a cross-rate ratio of a peak lies outside the band a correct solver spans, as a factor, 1 inside it. Over an
 * instantaneous step the one-update move is alike at every rate and the speed scales with the rate; over smooth motion
 * the speed is alike and the one-update move scales with the update interval. So the move at `rate` against 60 Hz lies
 * between 1 and 60 / rate, and the speed between 1 and rate / 60; only the part beyond that says the rates disagree.
 */
export function bandExcess(ratio: number, expected: number): number {
  const low = Math.min(1, expected)
  const high = Math.max(1, expected)
  if (ratio === 0 || !Number.isFinite(ratio))
    return Number.POSITIVE_INFINITY
  return ratio < low ? low / ratio : ratio > high ? ratio / high : 1
}

function agreementVerdicts(base: (check: string) => Pick<BaselineVerdict, 'case' | 'stage' | 'check'>, full: MeshAgreement | null, rows: readonly MeshSampleDifference[] | null | undefined, rate: number, peaks: MeshPeaks, reference: MeshPeaks | null, limits: SecondaryLimits['rates'], times: readonly number[]): BaselineVerdict[] {
  const out: BaselineVerdict[] = []
  if (!full || !reference)
    return [missing(base('agreement'), 'no 60 Hz replay to compare with')]
  // The saved rows, not the report's totals, are what the verdicts read: each must sit at the plan's own sample time.
  if (full.samples !== times.length || rows?.length !== times.length || rows.some((row, i) => Math.abs(row.seconds - times[i]) > 1e-9))
    return [missing(base('agreement'), `${full.samples} common samples and ${rows?.length ?? 'no'} saved, not at the plan's ${times.length} times`)]
  // Every common sample lands on an update at each rate, so a gap is as broken as a missing reading.
  const checked = meshAgreement(rows)
  const incomplete = incompleteRows(rows)
  if (checked.missing > 0 || checked.gaps > 0 || incomplete > 0)
    return [missing(base('agreement'), `${checked.missing} common samples without a reading, ${checked.gaps} in a gap and ${incomplete} compared without every measurement`)]
  // Verdicts read the samples from the scored start or the event on; the lead second before it is reported apart.
  const agreement = meshAgreement(rows.filter(row => row.seconds >= 0))
  const lead = meshAgreement(rows.filter(row => row.seconds < 0))
  const compared = agreement.samples - agreement.gaps - agreement.missing
  if (compared <= 0)
    return [missing(base('agreement'), 'no common sample was compared')]
  const leadCompared = lead.samples - lead.gaps - lead.missing
  const leadPositions = MOVEMENT_PARTS.map(part => `${part} ${fixed(lead.positions[part]?.largest ?? 0, 4)}`).join(', ')
  out.push({ ...base('lead'), status: 'reading', value: leadCompared ? lead.contactMismatch / leadCompared : null, limit: null, at: null, note: `the second before zero, left out of the verdicts: ${leadCompared} samples, ${lead.contactMismatch} contact mismatches, largest position difference ${leadPositions} bind heights` })
  for (const part of MOVEMENT_PARTS) {
    const positions = agreement.positions[part]
    if (!positions) {
      out.push(inapplicable(base(`positions:${part}`), `no measured ${part} vertex`))
      continue
    }
    out.push(verdict(base(`positions:${part}`), positions.largest, limits.positions, `${fixed(positions.at, 2)} s`))
    out.push(verdict(base(`positions-mean:${part}`), positions.mean, limits.positionsMean, null))
    const lag = agreement.lag[part]
    out.push(lag ? verdict(base(`lag:${part}`), lag.largest, limits.lag, `${fixed(lag.at, 2)} s`) : inapplicable(base(`lag:${part}`), `no ${part} chain tip`))
    // The one-update move is judged beyond the band a correct solver spans; the speed peak's excess is the same number,
    // since the move is the speed times the interval, so it stays a reading beside it.
    const move = peaks.step[part]
    const moveThere = reference.step[part]
    const speed = peaks.travel[part]
    const speedThere = reference.travel[part]
    if (!move || !moveThere || !speed || !speedThere) {
      out.push(missing(base(`step:${part}`), 'no native one-update move or speed peak'))
      continue
    }
    const ratio = (own: number, theirs: number) => own === 0 && theirs === 0 ? 1 : theirs === 0 ? Number.POSITIVE_INFINITY : own / theirs
    const moveRatio = ratio(move.value, moveThere.value)
    const speedRatio = ratio(speed.value, speedThere.value)
    const band = REFERENCE_RATE / rate
    out.push(verdict(base(`step:${part}`), moveRatio === 1 ? 1 : bandExcess(moveRatio, band), limits.stepExcess, `${fixed(move.value, 4)} bind heights at ${fixed(move.seconds, 3)} s against ${fixed(moveThere.value, 4)} at ${fixed(moveThere.seconds, 3)} s`, `ratio ${fixed(moveRatio, 3)}, outside the 1 to ${fixed(band, 3)} band of a correct solver`))
    out.push({ ...base(`peak:${part}`), status: 'reading', value: speedRatio, limit: null, at: `${fixed(speed.value, 4)} bind heights/s at ${fixed(speed.seconds, 3)} s against ${fixed(speedThere.value, 4)} at ${fixed(speedThere.seconds, 3)} s`, note: 'speed peak ratio, read beside step' })
  }
  out.push(agreement.skirtWidth ? verdict(base('skirt-width'), agreement.skirtWidth.largest, limits.skirtWidth, `${fixed(agreement.skirtWidth.at, 2)} s`) : inapplicable(base('skirt-width'), 'no skirt'))
  // Judged at the limits' depth floor; every floor's count stays in the note, the raw one (floor 0) first.
  const floored = agreement.contactMismatchByFloor.find(entry => entry.floor === limits.contactFloor)
  const sensitivity = agreement.contactMismatchByFloor.map(entry => `${entry.samples} deeper than ${entry.floor}`).join(', ')
  out.push(floored
    ? verdict(base('contact-state'), compared ? floored.samples / compared : 0, limits.contactMismatch, agreement.contactMismatchAt.length ? `${agreement.contactMismatchAt.slice(0, 5).map(at => fixed(at, 2)).join(', ')} s` : null, `of ${compared} samples, mismatched: ${sensitivity} model units; largest shared-case depth difference ${fixed(agreement.contactDepth?.largest ?? 0, 4)} bind heights`)
    : missing(base('contact-state'), `no mismatch count at the ${limits.contactFloor} floor`))
  return out
}

/** Judges one case's whole-span replay: each rate other than 60 Hz against 60 Hz. */
export function judgeRates(input: ReplayInput, limits: SecondaryLimits): BaselineVerdict[] {
  const broken = replayIntegrity(input, 'scored')
  const base = (rate: number) => (check: string) => ({ case: input.name, stage: 'rates' as const, check: `${rate}hz:${check}` })
  if (broken)
    return [missing(base(0)('integrity'), broken)]
  const report = input.report!
  const set = caseSetProblem(report, ['none'])
  if (set)
    return [missing(base(0)('integrity'), set)]
  const out: BaselineVerdict[] = []
  const nondeterministic = report.cases.filter(entry => !entry.deterministic)
  out.push(nondeterministic.length ? { ...base(0)('determinism'), status: 'fail', value: null, limit: null, at: null, note: nondeterministic.map(entry => `${entry.rate} Hz`).join(', ') } : { ...base(0)('determinism'), status: 'pass', value: null, limit: null, at: null, note: 'every rate repeated itself' })
  const mesh = report.mesh!.cases
  const reference = mesh.find(entry => entry.rate === 60)
  for (const rate of [30, 144]) {
    const own = mesh.find(entry => entry.rate === rate)
    if (!own || !reference) {
      out.push(missing(base(rate)('agreement'), `no ${own ? 60 : rate} Hz replay`))
      continue
    }
    const expected = expectedReplay(input.expect, 'none', rate, 'scored')
    const posed = peaksProblem(own.peaks, expected) ?? peaksProblem(reference.peaks, expectedReplay(input.expect, 'none', 60, 'scored'))
    if (posed) {
      out.push(missing(base(rate)('pose'), posed))
      continue
    }
    out.push(...agreementVerdicts(base(rate), own.agreement, own.samples, rate, own.peaks, reference.peaks, limits.rates, expected.times))
  }
  return out
}

/** The #331 behaviour checks each recipe's replay makes, in order (`behaviourChecks` in secondary-replay/report.ts). */
const BEHAVIOUR_IDS: Readonly<Record<string, readonly string[]>> = {
  'none': [],
  'stall-live': ['playback-advance', 'service-delta', 'eight-substeps', 'no-reset', 'no-catch-up'],
  'stall-direct': ['playback-advance', 'service-delta', 'eight-substeps', 'no-reset', 'no-catch-up'],
  'pause': ['frozen', 'resume-delta', 'no-catch-up'],
  'seek-forward': ['reset-at-destination'],
  'seek-backward': ['reset-at-destination'],
  'cut': ['reset-at-destination'],
  'wrap': ['reset-at-destination'],
  'teleport': ['rigid-relocation', 'carry-kept'],
  'carry-teleport': ['rigid-relocation', 'carry-kept', 'nonzero-carry'],
  'teleport-no-reset': ['sweep-detected'],
}

/** Judges one rig's transition replays: the #331 behaviour of each event, the recovery against an event-free replay, and rate agreement. */
export function judgeTransitions(input: ReplayInput, limits: SecondaryLimits): BaselineVerdict[] {
  const broken = replayIntegrity(input, 'event')
  const base = (recipe: string, rate: number) => (check: string) => ({ case: input.name, stage: 'transitions' as const, check: `${recipe}:${rate}hz:${check}` })
  if (broken)
    return [missing(base('all', 0)('integrity'), broken)]
  const report = input.report!
  const set = caseSetProblem(report, REPLAY_RECIPES)
  if (set)
    return [missing(base('all', 0)('integrity'), set)]
  const mesh = report.mesh!.cases
  const out: BaselineVerdict[] = []
  for (const entry of report.cases) {
    const b = base(entry.recipe, entry.rate)
    out.push(entry.deterministic ? { ...b('determinism'), status: 'pass', value: null, limit: null, at: null, note: '' } : { ...b('determinism'), status: 'fail', value: null, limit: null, at: null, note: 'a rerun differed' })
    const failed = entry.behaviour.filter(check => !check.ok)
    const ids = entry.behaviour.map(check => check.id).join()
    if (ids !== (BEHAVIOUR_IDS[entry.recipe] ?? []).join())
      out.push(missing(b('behaviour'), `the replay checked ${ids || 'nothing'}, not ${(BEHAVIOUR_IDS[entry.recipe] ?? []).join() || 'nothing'}`))
    else if (entry.behaviour.length)
      out.push({ ...b('behaviour'), status: failed.length ? 'fail' : 'pass', value: failed.length, limit: 0, at: null, note: failed.length ? failed.map(check => `${check.id}: ${check.saw}`).join('; ') : entry.behaviour.map(check => check.id).join(', ') })
    const own = mesh.find(other => other.recipe === entry.recipe && other.rate === entry.rate)
    const none = mesh.find(other => other.recipe === 'none' && other.rate === entry.rate)
    if (!own || !none) {
      out.push(missing(b('mesh'), `no mesh reading of ${own ? 'none' : entry.recipe} at ${entry.rate} Hz`))
      continue
    }
    const expected = expectedReplay(input.expect, entry.recipe as ReplayRecipe, entry.rate, 'event')
    const posed = peaksProblem(own.peaks, expected)
    if (posed) {
      out.push(missing(b('pose'), posed))
      continue
    }
    // The injected sweep must trip the detector. Only real transitions need to agree across rates.
    const detector = entry.recipe === 'teleport-no-reset'
    if (entry.recipe !== 'none') {
      for (const part of MOVEMENT_PARTS) {
        for (const [check, read, limit] of [['recovery', 'travel', limits.transitions.recoveryPeakRatio], ['recovery-step', 'step', limits.transitions.recoveryStepRatio]] as const) {
          const peak = own.peaks[read][part]
          const calm = none.peaks[read][part]
          if (!peak || !calm) {
            out.push(inapplicable(b(`${check}:${part}`), `no measured ${part} vertex`))
            continue
          }
          const ratio = calm.value > 0 ? peak.value / calm.value : peak.value > 0 ? Number.POSITIVE_INFINITY : 1
          out.push(verdict(b(`${check}:${part}`), ratio, limit, `${fixed(peak.value, 4)} at ${fixed(peak.seconds, 3)} s against ${fixed(calm.value, 4)} without the event`, detector ? 'injected sweep: a detector check, passes above the limit' : '', !detector))
        }
      }
    }
    if (entry.rate !== 60) {
      const reference = mesh.find(other => other.recipe === entry.recipe && other.rate === 60)
      const agreement = agreementVerdicts(b, own.agreement, own.samples, entry.rate, own.peaks, reference?.peaks ?? null, limits.rates, expected.times)
      for (const row of agreement) {
        if (detector && (row.status === 'pass' || row.status === 'fail'))
          out.push({ ...row, status: 'reading', limit: null, note: `Injected sweep. ${row.note}`.trim() })
        else
          out.push(row)
      }
    }
  }
  return out
}

/** Per check, how many applicable cases pass, beside the verdict: a pooled share never clears a failing case. */
export interface PooledShare {
  readonly check: string
  readonly cases: number
  readonly passing: number
  readonly share: number
  /** The cases that fail or miss the check. */
  readonly failing: readonly string[]
}

const REPLAY_RECIPE_NAMES = new Set(['none', 'stall-live', 'stall-direct', 'pause', 'seek-forward', 'seek-backward', 'cut', 'wrap', 'teleport', 'carry-teleport', 'teleport-no-reset', 'all'])

/** The check id without its rate or recipe prefix, so cases pool by what they measure. */
function pooledKey(entry: BaselineVerdict): string {
  return `${entry.stage}:${exemptionCheck(entry.check)}`
}

export function pooledShares(verdicts: readonly BaselineVerdict[]): PooledShare[] {
  const groups = new Map<string, BaselineVerdict[]>()
  for (const entry of verdicts) {
    if (entry.status === 'reading' || entry.status === 'inapplicable')
      continue
    const key = pooledKey(entry)
    groups.set(key, [...groups.get(key) ?? [], entry])
  }
  return [...groups].map(([check, entries]) => {
    const passing = entries.filter(entry => entry.status === 'pass').length
    return { check, cases: entries.length, passing, share: passing / entries.length, failing: [...new Set(entries.filter(entry => entry.status === 'fail' || entry.status === 'missing').map(entry => entry.case))] }
  }).sort((a, b) => a.check.localeCompare(b.check))
}

/** The case's rig: the label before a native case's first `--`, or the whole name of a rig's transition replay. */
export function verdictRig(entry: BaselineVerdict): string {
  return entry.case.split('--')[0]
}

/** The check without its rate or recipe parts, such as `contact:hair-head` or `recovery:cloth`, which an exemption names. */
export function exemptionCheck(check: string): string {
  return check.split(':').filter(part => !/^\d+hz$/.test(part) && !REPLAY_RECIPE_NAMES.has(part)).join(':')
}

/**
 * The milestone's verdict. It passes only when every check of every case passes, the limits are approved with a
 * recorded approval, and every inapplicable check has an exemption for its rig that names it or its family. Proposed
 * limits keep the verdict diagnostic.
 */
export function overall(verdicts: readonly BaselineVerdict[], limits: SecondaryLimits): { readonly pass: boolean, readonly failing: number, readonly missing: number, readonly inapplicable: number, readonly unexempt: readonly string[], readonly limitsProblem: string | null, readonly diagnostic: boolean } {
  const failing = verdicts.filter(entry => entry.status === 'fail').length
  const absent = verdicts.filter(entry => entry.status === 'missing').length
  const inapplicableEntries = verdicts.filter(entry => entry.status === 'inapplicable')
  const unexempt = [...new Set(inapplicableEntries.filter((entry) => {
    const check = exemptionCheck(entry.check)
    return !limits.exemptions.some(exemption => exemption.rig === verdictRig(entry) && (exemption.check === check || exemption.check === checkFamily(entry.check)))
  }).map(entry => `${entry.case} ${entry.check}`))]
  const problem = limitsProblem(limits)
  const approved = limits.status === 'approved' && problem === null
  return { pass: approved && verdicts.length > 0 && failing === 0 && absent === 0 && unexempt.length === 0, failing, missing: absent, inapplicable: inapplicableEntries.length, unexempt, limitsProblem: problem, diagnostic: !approved }
}

/** The check family a regression tolerance is keyed by: the check id before its first `:`, without rate or recipe. */
export function checkFamily(check: string): string {
  return check.split(':').filter(part => !/^\d+hz$/.test(part) && !REPLAY_RECIPE_NAMES.has(part))[0] ?? check
}

/** Checks where a lower reading is the worse one. */
const LOWER_IS_WORSE = new Set(['skirt'])

/** Checks without a number to compare: they regress when their status gets worse. */
export const CATEGORICAL_FAMILIES: ReadonlySet<string> = new Set(['integrity', 'determinism', 'behaviour', 'mesh', 'pose', 'agreement', 'movement', 'rig', 'plan'])

const STATUS_RANK: Record<BaselineVerdict['status'], number> = { pass: 0, reading: 0, inapplicable: 0, fail: 1, missing: 1 }

/**
 * Per-rig regression protection: every judged check of the candidate against the same check of an approved baseline
 * judgement, over the checks either side has, so a check only one side holds is `missing`. A check that changed between
 * applicable and inapplicable is `missing` until judged again. Checks without a number regress when their status gets
 * worse; numbers compare against the baseline plus the family's tolerance, in the direction that is worse for the
 * check (lower for skirt, and for the injected-sweep detectors, which must keep tripping). Readings without a limit are
 * left out.
 */
export function judgeRegression(candidate: readonly BaselineVerdict[], reference: readonly BaselineVerdict[], limits: SecondaryLimits): BaselineVerdict[] {
  const key = (entry: BaselineVerdict) => `${entry.stage}|${entry.case}|${entry.check}`
  const judged = (list: readonly BaselineVerdict[]) => {
    const entries = new Map<string, BaselineVerdict>()
    const duplicates = new Set<string>()
    for (const entry of list) {
      if (entry.status === 'reading')
        continue
      const id = key(entry)
      if (entries.has(id))
        duplicates.add(id)
      else
        entries.set(id, entry)
    }
    return { entries, duplicates }
  }
  const after = judged(candidate)
  const before = judged(reference)
  const out: BaselineVerdict[] = []
  for (const [id, entry] of new Map([...after.entries, ...before.entries])) {
    const now = after.entries.get(id)
    const then = before.entries.get(id)
    const base = { case: entry.case, stage: entry.stage, check: `regress:${entry.check}` }
    const family = checkFamily(entry.check)
    if (after.duplicates.has(id) || before.duplicates.has(id)) {
      out.push(missing(base, `the ${after.duplicates.has(id) ? 'candidate' : 'baseline'} judges the check more than once`))
      continue
    }
    if (!now || !then) {
      out.push(missing(base, now ? 'the baseline has no such check' : 'the candidate no longer judges the check'))
      continue
    }
    if ((now.status === 'inapplicable') !== (then.status === 'inapplicable')) {
      out.push(missing(base, `applicability changed: ${then.status} at baseline, ${now.status} now`))
      continue
    }
    if (now.status === 'inapplicable') {
      out.push({ ...base, status: 'pass', value: null, limit: null, at: null, note: 'inapplicable on both sides' })
      continue
    }
    if (now.status === 'missing' || then.status === 'missing') {
      out.push(missing(base, `the ${now.status === 'missing' ? 'candidate' : 'baseline'} could not read the check`))
      continue
    }
    if (CATEGORICAL_FAMILIES.has(family) || now.value === null || then.value === null) {
      // A failure without a number, such as a hold that never settles, is worse than any failing number.
      const worse = STATUS_RANK[now.status] > STATUS_RANK[then.status] || (now.status === 'fail' && now.value === null && then.value !== null)
      out.push({ ...base, status: worse ? 'fail' : 'pass', value: null, limit: null, at: now.at, note: `${then.status} at baseline, ${now.status} now` })
      continue
    }
    const tolerance = limits.regression[family]
    if (!tolerance) {
      out.push(missing(base, `no regression tolerance for ${family}`))
      continue
    }
    const lower = LOWER_IS_WORSE.has(family) || now.note.includes('detector check')
    const slack = Math.abs(then.value) * tolerance.relative + tolerance.absolute
    out.push(verdict(base, now.value, lower ? then.value - slack : then.value + slack, now.at, `baseline ${fixed(then.value, 4)}`, !lower))
  }
  return out
}
