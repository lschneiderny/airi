import type { IdleBehaviourKind } from '@proj-airi/motion-driver-natural/idle-activities'
import type { PerformanceMode } from '@proj-airi/stage-shared/performance-state'

import type { HeadCoverage } from '../src/t2/head-controls'
import type { MindActivityEvent, PacingInputs, PacingReport, PacingSession } from '../src/t2/mind-activity'
import type { MindSession } from '../src/t2/mind-session'
import type { ScenarioMindScriptEvent } from '../src/t2/scenario-sink'

import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { argv, cwd, exit, stderr, stdout } from 'node:process'
import { parseArgs } from 'node:util'

import { errorMessageFrom } from '@moeru/std'
import { IDLE_BODY_KINDS } from '@proj-airi/motion-driver-natural/idle-activities'

import { loadQaEnv } from '../src/env/load'
import { T2SetupError } from '../src/t2/errors'
import { runHeadControls } from '../src/t2/head-controls'
import { LIVE2D_NEUTRAL_DRIVE, pacingMismatch, summarizePacing } from '../src/t2/mind-activity'
import { anchorDeviation, runMindSession } from '../src/t2/mind-session'
import { loadT2Runtime } from '../src/t2/runner'
import { headExcursions, measureRigScreenProfile } from '../src/t2/screen-motion'

loadQaEnv(join(import.meta.dirname, '../../..'))

const usage = `Usage: pnpm qa:live2d-mind act [--mode idle] [--seconds 300] [--seed 1] [--rig <folder>] [--play <act>@<seconds>]... [--out <dir>]
       pnpm qa:live2d-mind pace [--seeds 1-100] [--minutes 10] [--modes idle,watching] [--rig <folder>] [--out <report.json>] [--compare <report.json>]

Runs a Live2D rig through the stage pipeline with the production character mind deciding idle acts on its own
deadlines, Natural performing them, and its reports reaching the mind, in Node without the app or a GPU. The drive is
Natural's neutral one, with no music, errands, sleep pressure or interruptions. Reads AIRI_QA_RIG_FORBOOTH and
AIRI_QA_CUBISM_CORE. \`pnpm qa:live2d-rig --idle\` stays the base-idle run without the mind.

act   deforms the mesh and pairs the run with the base idle on the same rig, seed and mode. It prints every start with
      its origin (autonomous or manual), its order's seed, its timing, and in both runs the head anchor's peak travel
      from its position at the start, in % of model height, with its out-and-back excursions, and how far the run's
      head moved away from the base idle's, against their offset at the start (deviation). It runs the head controls
      first; on a rig that fails one the head measures are null and the gaps are listed. --play requests an act at a
      time, as the Natural lab does. --out writes events.json, head.json and both traces into a folder.
pace  runs each seed for the given minutes in each mode without deformation and reports, per mode, mean autonomous
      starts and distinct acts per session including empty sessions, the waits before starts, and the share of starts
      that repeat after one different act. --compare puts an earlier report beside it; inputs must match.
Exit codes: 0 ran, 1 the run broke, 2 invalid arguments, a missing rig or core, or reports that do not compare.
`

class UsageError extends Error {}

/** The acts a request can name: the head and face acts, then the whole-body kinds Natural refuses or plays as on the stage. */
const playable: readonly IdleBehaviourKind[] = ['look-around', 'check-in', 'peer', 'zone-out', 'stretch', 'yawn', 'nod-off', 'sway', 'sleep', ...IDLE_BODY_KINDS]

const modes = ['idle', 'watching'] as const satisfies readonly PerformanceMode[]

function modeOf(text: string): (typeof modes)[number] {
  const mode = modes.find(name => name === text)
  if (!mode)
    throw new UsageError(`Unknown mode ${JSON.stringify(text)}; known: ${modes.join(', ')}`)
  return mode
}

function integerIn(flag: string, text: string | undefined, min: number, max: number): number {
  const value = Number(text)
  if (text === undefined || !Number.isInteger(value) || value < min || value > max)
    throw new UsageError(`--${flag} must be an integer from ${min} to ${max}, got ${JSON.stringify(text)}`)
  return value
}

function parseOptions() {
  const [command, ...rest] = argv.slice(2)
  let values: { mode?: string, seconds?: string, seed?: string, rig?: string, play?: string[], out?: string, seeds?: string, minutes?: string, modes?: string, hz?: string, compare?: string, help?: boolean }
  try {
    values = parseArgs({
      args: rest,
      options: {
        mode: { type: 'string', default: 'idle' },
        seconds: { type: 'string', default: '300' },
        seed: { type: 'string', default: '1' },
        rig: { type: 'string' },
        play: { type: 'string', multiple: true },
        out: { type: 'string' },
        seeds: { type: 'string', default: '1-100' },
        minutes: { type: 'string', default: '10' },
        modes: { type: 'string', default: 'idle,watching' },
        hz: { type: 'string', default: '60' },
        compare: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
      strict: true,
      allowPositionals: false,
    }).values
  }
  catch (error) {
    throw new UsageError(errorMessageFrom(error) ?? 'invalid arguments')
  }
  if (values.help || command === undefined || command === '--help' || command === '-h')
    return { command: 'help' as const }
  const hz = integerIn('hz', values.hz, 30, 240)
  const rig = values.rig
  if (command === 'act') {
    const seconds = integerIn('seconds', values.seconds, 30, 3600)
    const script = (values.play ?? []).map((text): ScenarioMindScriptEvent => {
      const [act, at] = text.split('@')
      const kind = playable.find(name => name === act)
      if (!kind)
        throw new UsageError(`--play needs <act>@<seconds>; unknown act ${JSON.stringify(act)}, known: ${playable.join(', ')}`)
      const time = Number(at)
      if (at === undefined || !Number.isFinite(time) || time < 0 || time > seconds)
        throw new UsageError(`--play needs a time from 0 to ${seconds} s, got ${JSON.stringify(text)}`)
      return { at: time, kind: 'play', act: kind }
    }).toSorted((a, b) => a.at - b.at)
    return { command: 'act' as const, mode: modeOf(values.mode!), seconds, seed: integerIn('seed', values.seed, 1, 2 ** 31), rig, hz, script, out: values.out }
  }
  if (command === 'pace') {
    const match = /^(\d+)-(\d+)$/.exec(values.seeds!)
    if (!match || Number(match[1]) < 1 || Number(match[2]) < Number(match[1]))
      throw new UsageError(`--seeds must be a range such as 1-100, got ${JSON.stringify(values.seeds)}`)
    const seeds = Array.from({ length: Number(match[2]) - Number(match[1]) + 1 }, (_, index) => Number(match[1]) + index)
    const minutes = integerIn('minutes', values.minutes, 1, 60)
    return { command: 'pace' as const, seeds, minutes, modes: values.modes!.split(',').map(modeOf), rig, hz, out: values.out, compare: values.compare }
  }
  throw new UsageError(`Unknown command ${JSON.stringify(command)}; use act or pace`)
}

/** Rig parameters whose output shows where she turns and looks; a rig that lacks one leaves it out. */
const lookParameters = ['ParamAngleX', 'ParamAngleY', 'ParamAngleZ', 'ParamEyeBallX', 'ParamEyeBallY']

const round = (value: number) => Number(value.toFixed(3))

/**
 * Each start with its end and how far the rig moved during it in the run and in the paired base idle: the peak change of
 * each look parameter from its value at the start, in the parameter's units, and the head marker's peak travel from its
 * position at the start, in % of model height.
 */
function actsOf(events: readonly MindActivityEvent[], hz: number, mind: MindSession, base: MindSession, measured: boolean) {
  const ends = new Map(events.flatMap(event => event.kind === 'end' ? [[event.seq, event] as const] : []))
  const lastAt = mind.trace.t.at(-1) ?? 0
  /** The trace keeps its own sample rate; its window spans the samples from `from` to `to`. */
  const traceWindow = (session: MindSession, from: number, to: number) => {
    const first = session.trace.t.findIndex(t => t >= from)
    const after = session.trace.t.findIndex(t => t > to)
    return [first, (after < 0 ? session.trace.t.length : after) - 1] as const
  }
  /** The anchor's peak travel from where it was at `from` and its excursions until `to`; null on an unmeasured rig. */
  const headOf = (path: MindSession['anchor'], from: number, to: number) => {
    if (!path || !measured)
      return null
    const first = Math.round(from * hz)
    const last = Math.min(path.x.length - 1, Math.round(to * hz))
    let travel = 0
    for (let frame = first; frame <= last; frame++)
      travel = Math.max(travel, Math.hypot(path.x[frame] - path.x[first], path.y[frame] - path.y[first]))
    const excursions = headExcursions(path.x.slice(first, last + 1), path.y.slice(first, last + 1), hz)
    return { peak: round(travel), movements: excursions.movements, returns: excursions.returns }
  }
  const seeds = new Map(events.flatMap(event => event.kind === 'order' ? [[event.intentId, event.seed] as const] : []))
  const parameterPeaks = (session: MindSession, from: number, to: number) => Object.fromEntries(lookParameters.flatMap((id) => {
    const [first, last] = traceWindow(session, from, to)
    const values = session.trace.channels[id]
    if (!values)
      return []
    let peak = 0
    for (let frame = first; frame <= last; frame++)
      peak = Math.max(peak, Math.abs(values[frame] - values[first]))
    return [[id, round(peak)]]
  }))
  return events.flatMap((event) => {
    if (event.kind !== 'start')
      return []
    const end = ends.get(event.seq)
    const to = end?.at ?? lastAt
    return [{
      act: event.act,
      origin: event.origin,
      seed: event.intentId === null ? null : seeds.get(event.intentId) ?? null,
      start: round(event.at),
      end: end ? round(end.at) : null,
      how: end?.how ?? 'running',
      parameters: { run: parameterPeaks(mind, event.at, to), base: parameterPeaks(base, event.at, to) },
      head: { run: headOf(mind.anchor, event.at, to), base: headOf(base.anchor, event.at, to), deviation: measured ? anchorDeviation(mind, base, event.at, to, hz) : null },
    }]
  })
}

async function runAct(options: Extract<ReturnType<typeof parseOptions>, { command: 'act' }>): Promise<number> {
  const runtime = await loadT2Runtime(options.rig ? { rigRoot: resolve(cwd(), options.rig) } : {})
  // A rig whose head cannot be measured still reports its parameters; only the head measures are left out.
  let profile: ReturnType<typeof measureRigScreenProfile> | undefined
  let coverage: HeadCoverage = { measured: false, gaps: [], controls: [] }
  try {
    profile = measureRigScreenProfile(runtime)
    coverage = runHeadControls(runtime, profile, options.hz)
  }
  catch (error) {
    if (!(error instanceof T2SetupError))
      throw error
    coverage.gaps.push(`the rig has no head marker: ${error.message}`)
  }
  if (!coverage.measured)
    stderr.write(`qa-tools live2d-mind: head measures left out: ${coverage.gaps.join('; ')}\n`)
  const common = { seed: options.seed, seconds: options.seconds, mode: options.mode, hz: options.hz, profile }
  const started = performance.now()
  const mind = runMindSession(runtime, { ...common, script: options.script })
  const base = runMindSession(runtime, { ...common, mind: false })
  const wallSeconds = (performance.now() - started) / 1000
  const acts = actsOf(mind.events, options.hz, mind, base, coverage.measured)
  const rig = rigIdentity(runtime)
  if (options.out) {
    const dir = resolve(cwd(), options.out)
    mkdirSync(dir, { recursive: true })
    const inputs = { rig, seed: options.seed, seconds: options.seconds, mode: options.mode, hz: options.hz, drive: LIVE2D_NEUTRAL_DRIVE, script: options.script }
    writeFileSync(join(dir, 'events.json'), `${JSON.stringify({ inputs, acts, events: mind.events }, null, 2)}\n`)
    writeFileSync(join(dir, 'head.json'), `${JSON.stringify({ hz: options.hz, coverage, mind: mind.anchor, base: base.anchor })}\n`)
    writeFileSync(join(dir, 'mind-trace.json'), `${JSON.stringify(mind.trace)}\n`)
    writeFileSync(join(dir, 'base-trace.json'), `${JSON.stringify(base.trace)}\n`)
  }
  stdout.write(`${JSON.stringify({
    rig,
    seed: options.seed,
    mode: options.mode,
    seconds: options.seconds,
    headCoverage: { measured: coverage.measured, gaps: coverage.gaps },
    acts,
    refused: mind.events.filter(event => event.kind === 'refused'),
    declined: mind.events.filter(event => event.kind === 'declined'),
    wallSeconds: Number(wallSeconds.toFixed(1)),
  }, null, 2)}\n`)
  return 0
}

/** The rig's file name and a fingerprint of every file the run reads, so two rigs with one file name do not compare. */
function rigIdentity(runtime: Awaited<ReturnType<typeof loadT2Runtime>>): string {
  const { moc, modelJson, physicsJson, poseJson, displayInfoJson } = runtime.rig
  const hash = createHash('sha256').update(new Uint8Array(moc)).update(JSON.stringify([modelJson, physicsJson ?? null, poseJson ?? null, displayInfoJson ?? null]))
  return `${basename(runtime.rig.modelJsonPath)}#${hash.digest('hex').slice(0, 12)}`
}

const percent = (value: number | null) => value === null ? 'no data' : `${(value * 100).toFixed(1)}%`
const fixed = (value: number | null, digits = 2) => value === null ? 'no data' : value.toFixed(digits)

function table(reports: { label: string, report: PacingReport }[]): string {
  const rows = ['| Mode | Report | Mean starts | Mean distinct | Empty | Interrupted | Wait p10 / p50 / p90 (s) | A-B-A |', '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |']
  for (const mode of reports[0].report.inputs.modes) {
    for (const { label, report } of reports) {
      const pacing = report.modes[mode]
      if (!pacing)
        continue
      const { waits, repeats } = pacing
      rows.push(`| ${mode} | ${label} | ${fixed(pacing.meanStartsPerSpan)} | ${fixed(pacing.meanDistinctPerSpan)} | ${pacing.emptySpans} | ${pacing.interruptedStarts} | ${fixed(waits.p10, 1)} / ${fixed(waits.p50, 1)} / ${fixed(waits.p90, 1)} | ${percent(repeats.share)} (${repeats.count}/${repeats.starts}) |`)
    }
  }
  return `${rows.join('\n')}\n`
}

async function runPace(options: Extract<ReturnType<typeof parseOptions>, { command: 'pace' }>): Promise<number> {
  const earlier = options.compare ? JSON.parse(readFileSync(resolve(cwd(), options.compare), 'utf8')) as PacingReport & { sessions?: unknown } : undefined
  const runtime = await loadT2Runtime(options.rig ? { rigRoot: resolve(cwd(), options.rig) } : {})
  const inputs: PacingInputs = { seeds: options.seeds, minutes: options.minutes, hz: options.hz, modes: options.modes, drive: LIVE2D_NEUTRAL_DRIVE, rig: rigIdentity(runtime) }
  const mismatch = earlier && pacingMismatch(earlier.inputs, inputs)
  if (mismatch) {
    stderr.write(`qa-tools live2d-mind: ${options.compare} does not compare: ${mismatch}\n`)
    return 2
  }
  const started = performance.now()
  const sessions: PacingSession[] = []
  const starts: { seed: number, mode: PerformanceMode, starts: { at: number, act: IdleBehaviourKind }[] }[] = []
  for (const mode of options.modes) {
    for (const seed of options.seeds) {
      const session = runMindSession(runtime, { seed, seconds: options.minutes * 60, mode, hz: options.hz })
      sessions.push({ seed, durationSeconds: options.minutes * 60, events: session.events })
      starts.push({ seed, mode, starts: session.events.flatMap(event => event.kind === 'start' && event.origin === 'autonomous' ? [{ at: Number(event.at.toFixed(3)), act: event.act }] : []) })
    }
  }
  const report = summarizePacing(sessions, inputs)
  const wallSeconds = (performance.now() - started) / 1000
  if (options.out)
    writeFileSync(resolve(cwd(), options.out), `${JSON.stringify({ ...report, sessions: starts }, null, 2)}\n`)
  if (earlier)
    stdout.write(table([{ label: basename(options.compare!), report: earlier }, { label: 'this run', report }]))
  else
    stdout.write(`${JSON.stringify({ ...report, wallSeconds: Number(wallSeconds.toFixed(1)) }, null, 2)}\n${table([{ label: 'this run', report }])}`)
  return 0
}

async function main(): Promise<number> {
  let options: ReturnType<typeof parseOptions>
  try {
    options = parseOptions()
  }
  catch (error) {
    if (!(error instanceof UsageError))
      throw error
    stderr.write(`qa-tools live2d-mind: ${error.message}\n\n${usage}`)
    return 2
  }
  if (options.command === 'help') {
    stdout.write(usage)
    return 0
  }
  return options.command === 'act' ? runAct(options) : runPace(options)
}

main().then(exit, (error: unknown) => {
  stderr.write(`qa-tools live2d-mind: ${errorMessageFrom(error) ?? 'run failed'}\n`)
  exit(error instanceof T2SetupError ? error.exitCode : 1)
})
