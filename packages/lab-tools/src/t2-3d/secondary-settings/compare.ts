import type { SecondaryRig } from '@proj-airi/motion-driver-humanoid/secondary-solver'

import type { CapturedEvent, Clock, FrameInputs as SolverInputs } from '../secondary-profile/instrument'
import type { MotionRecipe } from '../secondary-stress/motion'
import type { BuiltRig } from '../secondary-stress/rigs'
import type { FrameInputs, RateRun, RunReading } from '../secondary-stress/run'
import type { Settings, SettingsConfig } from './settings'

import { createHash } from 'node:crypto'

import { median } from '@proj-airi/qa-tools/t2-3d/metrics/math'

import { quantile } from '../fingers/features'
import { countWork, inputDigest, rigDigest } from '../secondary-profile/replay'
import { GRAVITY, motionRecipe } from '../secondary-stress/motion'
import { allCases, digestOf } from '../secondary-stress/report'
import { buildRig, RIGS } from '../secondary-stress/rigs'
import { driveSolver, MIN_HZ, PENETRATION_SHARE, readRun, SETTLE_SHARE } from '../secondary-stress/run'
import { applySettings, BASELINE, canonicalSettings, checkConfigs, SETTING_RANGES, settingsKey } from './settings'

export const SETTINGS_REPORT_NAME = 'motion3d-secondary-settings'
export const SETTINGS_REPORT_VERSION = 1

/**
 * Levels that mark a row for review. They are diagnostics, not acceptance limits: the frozen baseline and its limits
 * belong to #337, and nothing here passes or fails a setting.
 */
export const HIGHLIGHT_LEVELS = {
  /** A configuration keeps less than this share of the baseline's largest swing or fastest tip: motion lost. */
  motionRetained: 0.5,
  /** The baseline's largest swing, as a share of its chain, below which there is no motion to compare with. */
  motionFloor: SETTLE_SHARE,
  /** The deepest penetration, as a share of the sample radius, may grow by this much before it counts as worse. */
  depthMargin: PENETRATION_SHARE,
  /** Seconds the slowest chain may settle later than in the baseline before it counts as slower. */
  settleSlower: 0.25,
  /** How far the narrowest hem, as a share of the drawn one, may fall below the baseline's. */
  hemNarrower: 0.1,
  /** The share by which collider and contact tests may grow over the baseline's. */
  workUp: 0.1,
  /** The largest swing, as a share of its chain, a still body may show. */
  controlMoved: 1e-6,
} as const

export const HIGHLIGHTS = ['false-win', 'non-finite', 'control-moved', 'contact-worse', 'motion-lost', 'settle-slower', 'hem-narrower', 'work-up', 'contact-better'] as const
export type Highlight = typeof HIGHLIGHTS[number]

const HIGHLIGHT_MEANINGS: Record<Highlight, string> = {
  'false-win': 'contact improved while motion was lost: the clearance came from freezing the hair or cloth',
  'non-finite': 'the solver state turned non-finite',
  'control-moved': 'the still control moved under this configuration',
  'contact-worse': 'more penetrating pair states, or a deeper worst penetration, than the baseline',
  'motion-lost': 'the largest swing or fastest tip fell below the retained share of the baseline\'s',
  'settle-slower': 'a chain settled later than in the baseline, or no longer settled within the hold',
  'hem-narrower': 'the narrowest hem fell further below its drawn width than in the baseline',
  'work-up': 'the solver ran more collider and contact tests than the baseline',
  'contact-better': 'fewer penetrating pair states and no deeper worst penetration than the baseline; read with motion-lost',
}

export interface MissingReading {
  reading: string
  reason: string
}

/** What a row measured, all from the same readings code for every configuration. */
export interface RowReadings {
  contact: {
    episodes: number
    penetratingPairStates: number
    touchingShare: number
    /** The deepest penetration as a share of the sample radius; 0 with no episode. */
    worstDepthShare: number
    worst: { pair: string, start: number, end: number, peakAt: number, event: string | null } | null
  }
  motion: {
    peakSwingShare: number
    peakSwingChain: string
    peakSwingAt: number
    peakTipSpeed: number
    peakTipSpeedChain: string
    peakTipSpeedInterval: [number, number]
    narrowestHem: { sheet: string, ratio: number, at: number } | null
  }
  settling: {
    /** Seconds after the movement ends until the slowest chain settled; null when one never settled in the hold. */
    slowest: number | null
    unsettled: string[]
  }
  stretch: { share: number, at: number }
  /** A digest of the solver's outputs (every position and swing) after every update, so a repeat compares the whole trajectory. */
  trajectory: string
  /** Deterministic work, from the profiler's counting replay: substeps and tests summed over every update. */
  work: { substeps: number, colliderTests: number, contactPairTests: number }
  firstNonFinite: number | null
  /** The interval to look at first: the deepest penetration episode, else the fastest tip. */
  worstInterval: { reading: 'contact' | 'tip speed', start: number, end: number, what: string, event: string | null }
  missing: MissingReading[]
  inapplicable: MissingReading[]
}

/** What makes two rows comparable: the same case, rate, timeline, seed and rig geometry, fed bit for bit the same inputs. */
export interface RowInputs {
  seed: number
  recipe: string
  updates: number
  /** A digest of every update's frame inputs and seconds, through the profiler's `inputDigest`. */
  frames: string
  /** The rig as generated, whose geometry the readings measure. */
  rig: string
  /** The tables the solver ran with, settings applied. */
  solverRig: string
}

export interface SettingsRow {
  case: string
  hz: number
  settings: Settings
  key: string
  inputs: RowInputs
  readings: RowReadings
  /** SHA-256 of everything above. The configuration's name and the replay command are labels outside it. */
  digest: string
  config: string
  replay: string
}

function rowDigest(row: Pick<SettingsRow, 'case' | 'hz' | 'settings' | 'key' | 'inputs' | 'readings'>): string {
  return digestOf({ case: row.case, hz: row.hz, settings: row.settings, key: row.key, inputs: row.inputs, readings: row.readings })
}

export function replayCommand(caseId: string, seed: number, hz: number, config: SettingsConfig | null): string {
  return `pnpm lab:motion3d secondary-settings --case ${caseId} --seed ${seed} --rates ${hz} --config ${config ? `${config.name}:${settingsKey(config.settings)}` : BASELINE} --repeats 2`
}

function solverInputs(built: BuiltRig, inputs: FrameInputs): SolverInputs {
  const sampleBase = new Float64Array(built.samples.length * 3)
  built.samples.forEach((sample, s) => sampleBase.set(inputs.base.subarray(sample.particle * 3, sample.particle * 3 + 3), s * 3))
  const colliderQuaternion = new Float64Array(built.colliders.length * 4)
  for (let c = 0; c < built.colliders.length; c++)
    colliderQuaternion[c * 4 + 3] = 1
  return { basePosition: inputs.base, sampleBase, colliderA: inputs.colliderA, colliderB: inputs.colliderB, colliderQuaternion }
}

/**
 * The run as the profiler's capture, so its counting replay can read the work. Its inputs are what `driveSolver`
 * wrote into the solver, which the replay's output digests confirm.
 */
function captureEvents(built: BuiltRig, run: RateRun): CapturedEvent[] {
  return run.inputs.map((inputs, k) => k === 0
    ? { kind: 'reset' as const, seconds: 0, inputs: solverInputs(built, inputs) }
    : { kind: 'step' as const, seconds: 1 / run.hz, inputs: solverInputs(built, inputs) })
}

function framesDigest(events: CapturedEvent[]): string {
  const hash = createHash('sha256')
  for (const event of events) {
    if (event.kind !== 'gravity')
      hash.update(inputDigest(event.inputs, event.seconds))
  }
  return hash.digest('hex')
}

function readingsOf(built: BuiltRig, recipe: MotionRecipe, reading: RunReading, trajectory: string, work: RowReadings['work']): RowReadings {
  const { worst } = reading.penetration
  const bySwing = reading.chains.reduce((a, b) => b.peakSwingShare > a.peakSwingShare ? b : a)
  const bySpeed = reading.chains.reduce((a, b) => b.peakTipSpeed > a.peakTipSpeed ? b : a)
  const narrowest = reading.sheets.reduce<RunReading['sheets'][number] | null>((a, b) => !a || b.narrowest.ratio < a.narrowest.ratio ? b : a, null)
  const unsettled = reading.chains.filter(chain => chain.settleAfterMotion === null).map(chain => chain.chain)
  const missing: MissingReading[] = []
  const inapplicable: MissingReading[] = []
  if (reading.firstNonFinite !== null)
    missing.push({ reading: 'every reading', reason: `the solver state turned non-finite at ${reading.firstNonFinite} s; readings after it skip those states` })
  if (unsettled.length > 0)
    missing.push({ reading: 'settling.slowest', reason: `${unsettled.join(', ')} never settled within the ${(recipe.duration - recipe.motionEnd).toFixed(2)} s hold` })
  if (built.sheets.length === 0)
    inapplicable.push({ reading: 'motion.narrowestHem', reason: `${built.spec.id} has no sheet` })
  const worstInterval: RowReadings['worstInterval'] = worst
    ? { reading: 'contact', start: worst.start, end: worst.end, what: worst.pair, event: worst.peakInput.event?.name ?? null }
    : { reading: 'tip speed', start: bySpeed.peakTipSpeedInterval[0], end: bySpeed.peakTipSpeedInterval[1], what: bySpeed.chain, event: bySpeed.peakTipSpeedInput.event?.name ?? null }
  return {
    contact: {
      episodes: reading.penetration.episodes,
      penetratingPairStates: reading.penetration.penetratingPairStates,
      touchingShare: reading.penetration.touchingShare,
      worstDepthShare: worst?.peakDepthShareOfRadius ?? 0,
      worst: worst ? { pair: worst.pair, start: worst.start, end: worst.end, peakAt: worst.peakAt, event: worst.peakInput.event?.name ?? null } : null,
    },
    motion: {
      peakSwingShare: bySwing.peakSwingShare,
      peakSwingChain: bySwing.chain,
      peakSwingAt: bySwing.peakSwingAt,
      peakTipSpeed: bySpeed.peakTipSpeed,
      peakTipSpeedChain: bySpeed.chain,
      peakTipSpeedInterval: bySpeed.peakTipSpeedInterval,
      narrowestHem: narrowest ? { sheet: narrowest.sheet, ratio: narrowest.narrowest.ratio, at: narrowest.narrowest.at } : null,
    },
    settling: {
      slowest: unsettled.length > 0 ? null : Math.max(...reading.chains.map(chain => chain.settleAfterMotion ?? 0)),
      unsettled,
    },
    stretch: reading.worstBoneStretch,
    trajectory,
    work,
    firstNonFinite: reading.firstNonFinite,
    worstInterval,
    missing,
    inapplicable,
  }
}

/**
 * Runs one configuration on one case at one rate and reads it. The rig the readings measure is the one generated;
 * only the solver's copy carries the settings.
 */
export function runRow(built: BuiltRig, recipe: MotionRecipe, caseId: string, hz: number, config: SettingsConfig | null, clock: Clock): { row: SettingsRow, stepMs: number[] } {
  const settings = canonicalSettings(config?.settings ?? {})
  const solverRig: SecondaryRig = config ? applySettings(built.rig, settings) : built.rig
  const run = driveSolver(built, recipe, hz, solverRig, clock)
  const reading = readRun(built, recipe, run)
  const events = captureEvents(built, run)
  const counted = countWork({ rig: solverRig, gravity: [0, -GRAVITY, 0], events, outputs: run.outputs, inputDigests: [], substeps: run.substeps.slice(1) })
  if (counted.outputs.length !== run.outputs.length || counted.outputs.some((digest, k) => digest !== run.outputs[k]))
    throw new Error(`${caseId} ${hz} Hz ${config?.name ?? BASELINE}: the counting replay did not reproduce the run's outputs`)
  const work = {
    substeps: counted.counts.reduce((sum, count) => sum + count.substeps, 0),
    colliderTests: counted.counts.reduce((sum, count) => sum + count.activeCandidates * count.substeps, 0),
    contactPairTests: counted.counts.reduce((sum, count) => sum + count.contactPairs * count.substeps, 0),
  }
  const body = {
    case: caseId,
    hz,
    settings,
    key: settingsKey(settings),
    inputs: {
      seed: recipe.seed,
      recipe: digestOf(recipe),
      updates: run.times.length - 1,
      frames: framesDigest(events),
      rig: rigDigest(built.rig),
      solverRig: rigDigest(solverRig),
    },
    readings: readingsOf(built, recipe, reading, digestOf(run.outputs), work),
  }
  return { row: { ...body, digest: rowDigest(body), config: config?.name ?? BASELINE, replay: replayCommand(caseId, recipe.seed, hz, config) }, stepMs: run.stepMs }
}

const SAME_INPUTS: (keyof RowInputs)[] = ['seed', 'recipe', 'updates', 'frames', 'rig']

/** Refuses a group of rows that were not fed the same inputs; a comparison across different inputs measures nothing. */
export function assertSameInputs(rows: readonly SettingsRow[]): void {
  const [first] = rows
  for (const row of rows) {
    if (row.case !== first.case || row.hz !== first.hz)
      throw new Error(`rows of ${first.case} at ${first.hz} Hz and ${row.case} at ${row.hz} Hz cannot be compared`)
    const differ = SAME_INPUTS.filter(field => row.inputs[field] !== first.inputs[field])
    if (differ.length > 0)
      throw new Error(`input mismatch in ${row.case} at ${row.hz} Hz: ${first.config} and ${row.config} differ in ${differ.map(field => `${field} (${first.inputs[field]} vs ${row.inputs[field]})`).join(', ')}`)
  }
}

export interface RowComparison {
  config: string
  key: string
  against: {
    penetratingPairStates: number
    worstDepthShare: number
    /** Shares of the baseline's largest swing and fastest tip this configuration keeps; null with no baseline motion. */
    swingRetained: number | null
    tipSpeedRetained: number | null
    /** Seconds later than the baseline the slowest chain settles; null when either never settles. */
    settleLater: number | null
    narrowestHem: number | null
    work: number | null
  }
  highlights: Highlight[]
  missing: MissingReading[]
}

const ratio = (value: number, base: number): number | null => base > 0 ? value / base : null

/** One configuration against the baseline, on rows already known to share their inputs. */
export function compareRow(row: SettingsRow, baseline: SettingsRow, control: boolean): RowComparison {
  const a = row.readings
  const b = baseline.readings
  const missing: MissingReading[] = []
  const moving = b.motion.peakSwingShare > HIGHLIGHT_LEVELS.motionFloor
  if (!moving)
    missing.push({ reading: 'swingRetained, tipSpeedRetained', reason: `the baseline swings at most ${b.motion.peakSwingShare.toPrecision(3)} of a chain, under the ${HIGHLIGHT_LEVELS.motionFloor} floor` })
  const settleLater = a.settling.slowest !== null && b.settling.slowest !== null ? a.settling.slowest - b.settling.slowest : null
  if (settleLater === null)
    missing.push({ reading: 'settleLater', reason: `${a.settling.slowest === null ? row.config : BASELINE} never settled within the hold` })
  const baseWork = b.work.colliderTests + b.work.contactPairTests
  const against: RowComparison['against'] = {
    penetratingPairStates: a.contact.penetratingPairStates - b.contact.penetratingPairStates,
    worstDepthShare: a.contact.worstDepthShare - b.contact.worstDepthShare,
    swingRetained: moving ? ratio(a.motion.peakSwingShare, b.motion.peakSwingShare) : null,
    tipSpeedRetained: moving ? ratio(a.motion.peakTipSpeed, b.motion.peakTipSpeed) : null,
    settleLater,
    narrowestHem: a.motion.narrowestHem && b.motion.narrowestHem ? a.motion.narrowestHem.ratio - b.motion.narrowestHem.ratio : null,
    work: ratio(a.work.colliderTests + a.work.contactPairTests, baseWork),
  }
  if (against.work === null)
    missing.push({ reading: 'work', reason: 'the baseline ran no collider or contact test' })
  const highlights = new Set<Highlight>()
  const better = against.penetratingPairStates < 0 && against.worstDepthShare <= 0
  const lost = (against.swingRetained ?? 1) < HIGHLIGHT_LEVELS.motionRetained || (against.tipSpeedRetained ?? 1) < HIGHLIGHT_LEVELS.motionRetained
  if (better && lost)
    highlights.add('false-win')
  if (a.firstNonFinite !== null)
    highlights.add('non-finite')
  if (control && a.motion.peakSwingShare > HIGHLIGHT_LEVELS.controlMoved)
    highlights.add('control-moved')
  if (against.penetratingPairStates > 0 || against.worstDepthShare > HIGHLIGHT_LEVELS.depthMargin)
    highlights.add('contact-worse')
  if (lost)
    highlights.add('motion-lost')
  if ((settleLater ?? 0) > HIGHLIGHT_LEVELS.settleSlower || (a.settling.slowest === null && b.settling.slowest !== null))
    highlights.add('settle-slower')
  if ((against.narrowestHem ?? 0) < -HIGHLIGHT_LEVELS.hemNarrower)
    highlights.add('hem-narrower')
  if ((against.work ?? 1) > 1 + HIGHLIGHT_LEVELS.workUp)
    highlights.add('work-up')
  if (better)
    highlights.add('contact-better')
  return { config: row.config, key: row.key, against, highlights: HIGHLIGHTS.filter(h => highlights.has(h)), missing }
}

export interface CaseComparison {
  case: string
  hz: number
  baseline: string | null
  configs: RowComparison[]
  missing: MissingReading[]
}

/** Groups rows by case and rate, refuses a group fed different inputs, and compares each configuration with the baseline. */
export function compareRows(rows: readonly SettingsRow[]): CaseComparison[] {
  const groups = new Map<string, SettingsRow[]>()
  for (const row of rows) {
    const id = `${row.case}@${row.hz}`
    groups.set(id, [...groups.get(id) ?? [], row])
  }
  return [...groups.values()].map((group) => {
    assertSameInputs(group)
    const baseline = group.find(row => row.key === '')
    const others = group.filter(row => row !== baseline)
    if (!baseline)
      return { case: group[0].case, hz: group[0].hz, baseline: null, configs: [], missing: [{ reading: 'every comparison', reason: 'no baseline row for this case and rate' }] }
    const control = baseline.case.endsWith('/control')
    return { case: baseline.case, hz: baseline.hz, baseline: baseline.digest, configs: others.map(row => compareRow(row, baseline, control)), missing: [] }
  })
}

const REGRESSIONS: readonly Highlight[] = HIGHLIGHTS.filter(h => h !== 'contact-better')

/** Rows to look at, most serious highlight first, each with its worst interval and the command that replays it. */
export function reviewList(rows: readonly SettingsRow[], comparisons: readonly CaseComparison[]) {
  const byKey = new Map(rows.map(row => [`${row.case}@${row.hz}@${row.key}`, row]))
  return comparisons.flatMap(group => group.configs
    .filter(entry => entry.highlights.some(h => REGRESSIONS.includes(h)))
    .map((entry) => {
      const row = byKey.get(`${group.case}@${group.hz}@${entry.key}`)!
      const baseline = byKey.get(`${group.case}@${group.hz}@`)!
      return {
        case: group.case,
        hz: group.hz,
        config: entry.config,
        highlights: entry.highlights,
        interval: row.readings.worstInterval,
        baselineInterval: baseline.readings.worstInterval,
        replay: row.replay,
      }
    }))
    .sort((a, b) => REGRESSIONS.indexOf(a.highlights[0]) - REGRESSIONS.indexOf(b.highlights[0]) || a.case.localeCompare(b.case) || a.hz - b.hz)
}

const LIMITATIONS = [
  'Synthetic stress rigs from `secondary-stress` only. A setting that helps here says nothing yet about the seven imported MMD rigs, the deformed mesh or the textured character.',
  'Settings change a copy of the solver tables in this process. Production defaults, user controls, model files and acceptance limits are unchanged, and no production tuning follows from this report before #337.',
  '`radius` thickens the samples the solver collides with; readings still measure the drawn radius, so a thicker setting keeps a gap the report does not count as a fault.',
  'Highlight levels mark rows for review. They are not acceptance limits.',
  'Work counts are deterministic and comparable across machines. Wall-clock step times are noisy, sit outside the digest and belong to the run that measured them.',
  'The offline physics reference is not run per configuration: it models the rig as generated, so it cannot judge a setting that changes the physics on purpose. Run `secondary-stress` for it.',
] as const

/** The tree a report was run from. */
export interface Build {
  revision: string | null
  dirty: boolean | null
}

/** Whether every repeat of every row read the same. */
export interface Determinism {
  repeats: number
  checked: boolean
  identical: boolean
  disagreements: { case: string, hz: number, config: string, repeat: number }[]
}

export function assembleReport(rows: SettingsRow[], configs: readonly SettingsConfig[], build: Build, determinism: Determinism) {
  const comparisons = compareRows(rows)
  const body = {
    report: SETTINGS_REPORT_NAME,
    version: SETTINGS_REPORT_VERSION,
    build,
    determinism,
    seeds: [...new Set(rows.map(row => row.inputs.seed))].sort((a, b) => a - b),
    rates: [...new Set(rows.map(row => row.hz))].sort((a, b) => a - b),
    cases: [...new Set(rows.map(row => row.case))],
    configs: [{ name: BASELINE, settings: {}, key: '' }, ...configs.map(config => ({ name: config.name, settings: canonicalSettings(config.settings), key: settingsKey(config.settings) }))],
    settings: SETTING_RANGES,
    levels: HIGHLIGHT_LEVELS,
    highlights: HIGHLIGHT_MEANINGS,
    rows,
    comparisons,
    review: reviewList(rows, comparisons),
    limitations: LIMITATIONS,
  }
  return { ...body, digest: digestOf(body) }
}

export type SettingsReport = ReturnType<typeof assembleReport>

export interface SettingsOptions {
  seed: number
  rates: readonly number[]
  /** Case ids or rig ids; empty runs every case. */
  only?: readonly string[]
  configs: readonly SettingsConfig[]
  /** Runs of every row. Each repeat after the first reverses the order of the configurations. */
  repeats: number
  /** The tree this runs from, recorded in the report; merge needs a clean one. */
  build?: Build
  clock?: Clock
}

export interface RowTiming {
  /** Per repeat, the median and 95th percentile of the `step` call, microseconds. */
  repeats: { medianUs: number, p95Us: number }[]
  medianUs: number
  /** (largest - smallest) / median of the repeats' medians. */
  spread: number
}

/**
 * Runs every chosen case at every rate under the baseline and each configuration, `repeats` times, and compares. The
 * report is a pure function of the options and the build; determinism and timings sit beside it.
 */
export function buildSettingsReport(options: SettingsOptions) {
  const rates = [...new Set(options.rates)].sort((a, b) => a - b)
  if (rates.length === 0 || rates.some(hz => !Number.isFinite(hz) || hz < MIN_HZ - 1e-9))
    throw new Error(`rates must be numbers of updates per second from ${MIN_HZ}`)
  if (!Number.isInteger(options.seed) || options.seed < 0)
    throw new Error('seed must be a whole number of at least 0')
  if (!Number.isInteger(options.repeats) || options.repeats < 1)
    throw new Error('repeats must be a whole number of at least 1')
  checkConfigs(options.configs)
  const known = allCases()
  const only = options.only ?? []
  const unknown = only.filter(id => !known.some(c => c.id === id || c.rig === id))
  if (unknown.length > 0)
    throw new Error(`unknown case or rig ${unknown.join(', ')}; list them with --list`)
  const chosen = known.filter(c => only.length === 0 || only.includes(c.id) || only.includes(c.rig))
  const clock = options.clock ?? (() => performance.now())
  const built = new Map(RIGS.filter(spec => chosen.some(c => c.rig === spec.id)).map(spec => [spec.id, buildRig(spec)]))
  const configs: (SettingsConfig | null)[] = [null, ...options.configs]
  const rows: SettingsRow[] = []
  const timings: Record<string, RowTiming> = {}
  const disagreements: Determinism['disagreements'] = []
  for (const stressCase of chosen) {
    const rig = built.get(stressCase.rig)!
    const recipe = motionRecipe(stressCase.kind, stressCase.level, options.seed)
    for (const hz of rates) {
      const first = new Map<string, SettingsRow>()
      const steps = new Map<string, { medianUs: number, p95Us: number }[]>()
      for (let repeat = 0; repeat < options.repeats; repeat++) {
        const order = repeat % 2 === 0 ? configs : [...configs].reverse()
        for (const config of order) {
          const { row, stepMs } = runRow(rig, recipe, stressCase.id, hz, config, clock)
          const us = stepMs.map(ms => ms * 1000)
          steps.set(row.key, [...steps.get(row.key) ?? [], { medianUs: median(us), p95Us: quantile(us, 0.95) }])
          const seen = first.get(row.key)
          if (!seen)
            first.set(row.key, row)
          else if (seen.digest !== row.digest)
            disagreements.push({ case: stressCase.id, hz, config: row.config, repeat })
        }
      }
      for (const config of configs) {
        const key = settingsKey(config?.settings ?? {})
        const row = first.get(key)!
        rows.push(row)
        const perRepeat = steps.get(key)!
        const medians = perRepeat.map(entry => entry.medianUs)
        const centre = median(medians)
        timings[`${row.case}@${hz}@${row.config}`] = { repeats: perRepeat, medianUs: centre, spread: (Math.max(...medians) - Math.min(...medians)) / centre }
      }
    }
  }
  const determinism = { repeats: options.repeats, checked: options.repeats > 1, identical: disagreements.length === 0, disagreements }
  return { report: assembleReport(rows, options.configs, options.build ?? { revision: null, dirty: null }, determinism), timings }
}

/** A saved report and where it came from, for `mergeSettingsReports`. */
export interface SavedReport {
  path: string
  report: SettingsReport
}

/**
 * Combines rows saved by separate runs into one comparison, refusing anything that would compare unlike with unlike:
 * another report kind or version, a damaged report, a dirty tree or another build, a run whose repeats disagreed, a name for two settings, the same
 * settings that read differently, and rows of one case and rate fed different inputs.
 */
export function mergeSettingsReports(saved: readonly SavedReport[]): SettingsReport {
  if (saved.length < 2)
    throw new Error('merge needs at least two reports')
  const revisions = new Set<string | null>()
  for (const { path, report } of saved) {
    if (report.report !== SETTINGS_REPORT_NAME || report.version !== SETTINGS_REPORT_VERSION)
      throw new Error(`${path} is not a ${SETTINGS_REPORT_NAME} report of version ${SETTINGS_REPORT_VERSION}`)
    const { digest, ...body } = report
    if (digestOf(body) !== digest || report.rows.some(row => rowDigest(row) !== row.digest))
      throw new Error(`${path} does not match its digest; it was changed or damaged after it was written`)
    const { build } = report
    if (build.revision === null || build.dirty !== false)
      throw new Error(`${path} came from ${build.revision === null ? 'an unknown revision' : 'a tree with uncommitted changes'}; its rows cannot be tied to one build`)
    if (!report.determinism.identical)
      throw new Error(`${path} recorded repeats that read differently; its rows are not reproducible`)
    revisions.add(build.revision)
  }
  if (revisions.size > 1)
    throw new Error(`the reports come from different builds (${[...revisions].join(', ')}); a settings comparison needs one`)
  const names = new Map<string, string>()
  const configs: SettingsConfig[] = []
  const rows = new Map<string, SettingsRow>()
  for (const { path, report } of saved) {
    for (const config of report.configs) {
      const known = names.get(config.name)
      if (known !== undefined && known !== config.key)
        throw new Error(`${path} names ${config.key || 'the baseline'} ${config.name}, which another report gave to ${known || 'the baseline'}`)
      if (known === undefined && config.name !== BASELINE) {
        names.set(config.name, config.key)
        configs.push({ name: config.name, settings: config.settings })
      }
    }
    for (const row of report.rows) {
      const id = `${row.case}@${row.hz}@${row.key}`
      const seen = rows.get(id)
      if (seen)
        assertSameInputs([seen, row])
      if (seen && seen.digest !== row.digest)
        throw new Error(`${row.case} at ${row.hz} Hz with ${row.config} reads differently in ${path}; the same settings on the same build must repeat exactly`)
      rows.set(id, seen ?? row)
    }
  }
  checkConfigs(configs)
  const repeats = Math.min(...saved.map(entry => entry.report.determinism.repeats))
  return assembleReport([...rows.values()], configs, saved[0].report.build, { repeats, checked: saved.every(entry => entry.report.determinism.checked), identical: true, disagreements: [] })
}
