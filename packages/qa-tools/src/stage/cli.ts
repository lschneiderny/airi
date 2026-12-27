import type { HostLoad, HostQuietResult } from '../host-quiet/wait'
import type { StageGateId, StageMode, StageScenario } from './gates'
import type { StageMeasureDeps } from './measure'
import type { StagePairsRecord } from './pairs-record'

import process from 'node:process'

import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { errorMessageFrom } from '@moeru/std'

import { formatHostLoad, logHostWait, sampleHost, waitForHostQuiet } from '../host-quiet/wait'
import { connectAppCpu } from './app-cpu'
import { captureStage } from './capture'
import { CaptureRefusal } from './capture-channel'
import { formatGateResults, readStageEvidence, runStageGates, stageGateIds } from './gates'
import { runHandOff } from './handoff'
import { abortable } from './interrupt'
import { measureAttached, measurePairs, measureScenario } from './measure'
import { missingRuns, readPairsRecord, ResumeRefusal } from './pairs-record'

const stageUsage = `Usage:
  stage capture --port <cdp port> --scenario <idle|walk|attach> --seconds <s> --out <dir> [--mode window|desktop] [--shots 12] [--seed 1] [--collect-before] [--class idle|talk] [--wait-quiet <s> | --allow-busy]
  stage measure --mode <window|desktop> --port <cdp port> [--seconds 60] [--attempts 3] --out <json>
  stage measure --pairs <n> (--profile <profile dir> | --model <MMD or .vrm model>) [--seconds 60] [--settle 10] [--attempts 3] --out <json> [--resume]
  stage measure --mode <window|desktop> --port <cdp port> --scenario <gesture-walk|action-preempt> --clip <clip name> [--seconds 12] [--attempts 3] --out <json>
  stage handoff --model <MMD or .vrm model> [--seconds 120] --out <json>
  stage gate <json> [<json>...] [--require <gate id>[,<gate id>...]]

measure --port attaches to a running app started with APP_REMOTE_DEBUG=true and an MMD or VRM model mounted.
measure --pairs launches the app per run (window, desktop, window, ...) on a copy of the profile, or on a fresh
profile that imports --model. It refuses an existing --out; --resume continues that record: it keeps the valid runs and
measures the missing, failed and invalid ones, up to --pairs, which may be higher than before. On Linux, run it in a pnpm qa:display session so the real pointer reaches the hit test.
measure --scenario walks her 600 DIP and plays the imported clip over the walk (gesture-walk, looped) or into it
(action-preempt, with a second goal and a stop after --seconds of playing).
handoff launches the desktop stage on a fresh profile, imports the model (a .vrm file walks the VRM stage, anything
else MMD), and walks her to another display and back; each leg ends once she has settled, arrival turn included, or
fails after --seconds. It needs a session with more than one display: pnpm qa:display run --outputs 2 -- pnpm qa:stage handoff ...
capture first samples the host's load average, CPU pressure and CPU use, and exits 2 with the reading while the host
is busy; --wait-quiet waits up to <s> seconds for it to calm down, and --allow-busy captures anyway.
gate prints PASS, FAIL or NO INPUT for stage-walk-skate, stage-arm-penetration, stage-frame-budget,
stage-gesture-walk, stage-action-preempt and stage-handoff. --require exits 2 when a named gate has no input.`

const scenarioNames: readonly StageScenario[] = ['gesture-walk', 'action-preempt']

class UsageError extends Error {}

function positiveInteger(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined)
    return fallback
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed <= 0)
    throw new UsageError(`--${name} must be a positive integer, got ${value}`)
  return parsed
}

function writeJson(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(value, null, 1)}\n`)
}

/**
 * Writes a collection's record through a temporary file beside it, so a write that fails, as on a full disk, leaves the
 * record of the earlier runs readable. With `create`, it throws `EEXIST` instead of replacing a file.
 */
function writeCheckpoint(path: string, record: StagePairsRecord, create: boolean) {
  const temporary = `${path}.${process.pid}.tmp`
  try {
    writeJson(temporary, record)
    // A rename replaces any file, so an exclusive create claims the name first.
    if (create)
      writeFileSync(path, '', { flag: 'wx' })
    renameSync(temporary, path)
  }
  catch (error) {
    try {
      rmSync(temporary, { force: true })
    }
    catch {
      // The write error says more than a temporary file that stays.
    }
    throw error
  }
}

/** Reads the gate ids of every `--require`, each a comma-separated list. */
function requiredGates(values: readonly string[]): StageGateId[] {
  return values.flatMap(value => value.split(',')).map((id) => {
    const known = stageGateIds.find(gate => gate === id)
    if (!known)
      throw new UsageError(`--require names the unknown gate ${JSON.stringify(id)}; the gates are ${stageGateIds.join(', ')}`)
    return known
  })
}

function runGate(paths: readonly string[], required: readonly StageGateId[], cwd: string): number {
  if (paths.length === 0)
    throw new UsageError('gate needs at least one evidence JSON')
  // The gate tells files apart by name, so a file given under two spellings keeps its first one.
  const names = new Map<string, string>()
  const evidence = paths.flatMap((path) => {
    try {
      const file = realpathSync(resolve(cwd, path))
      const name = names.get(file) ?? path
      names.set(file, name)
      return readStageEvidence(name, JSON.parse(readFileSync(file, 'utf8')))
    }
    catch (error) {
      const message = errorMessageFrom(error) ?? 'unreadable evidence'
      throw new UsageError(message.startsWith(path) ? message : `${path}: ${message}`)
    }
  })
  const results = runStageGates(evidence)
  console.info(formatGateResults(results))
  const missing = results.filter(result => required.includes(result.id) && result.verdict === 'NO INPUT')
  if (missing.length > 0)
    console.error(`qa-tools stage: no input for the required ${missing.map(result => result.id).join(', ')}`)
  if (results.some(result => result.verdict === 'FAIL'))
    return 1
  if (missing.length > 0)
    return 2
  return results.every(result => result.verdict === 'NO INPUT') ? 2 : 0
}

/**
 * `qa:stage` entry. Relative paths resolve against `cwd` (the caller's directory, not the package directory pnpm runs
 * in). Exit codes: 0 every gate with input passed or the measurement is valid, 1 a gate failed, a run broke, every
 * attempt saw concurrent load or the scenario was refused or timed out, 2 usage error, unreadable evidence, no gate input at all or none for a gate
 * that `gate --require` names, 130 whenever `signal` aborted.
 */
export async function runStageCli(argv: readonly string[], context: StageCliContext): Promise<number> {
  const code = await runStageCommand(argv, context)
  return context.signal?.aborted ? 130 : code
}

export interface StageCliContext {
  repoRoot: string
  cwd: string
  selfPids: readonly number[]
  signal?: AbortSignal
  sampleHost?: () => Promise<HostLoad>
  measureDeps?: StageMeasureDeps
}

async function runStageCommand(argv: readonly string[], context: StageCliContext): Promise<number> {
  const [command, ...rest] = argv
  const log = (line: string) => console.error(line)
  const parse = <T>(read: () => T): T => {
    try {
      return read()
    }
    catch (error) {
      throw new UsageError(errorMessageFrom(error) ?? 'invalid arguments')
    }
  }
  try {
    if (command === 'capture') {
      const { values } = parse(() => parseArgs({
        args: [...rest],
        options: { 'port': { type: 'string' }, 'scenario': { type: 'string' }, 'seconds': { type: 'string' }, 'out': { type: 'string' }, 'mode': { type: 'string' }, 'shots': { type: 'string' }, 'seed': { type: 'string' }, 'collect-before': { type: 'boolean' }, 'class': { type: 'string' }, 'wait-quiet': { type: 'string' }, 'allow-busy': { type: 'boolean' } },
        strict: true,
      }))
      if (!values.port || !values.scenario || !values.seconds || !values.out)
        throw new UsageError('capture needs --port, --scenario, --seconds and --out')
      const mode = values.mode ?? 'window'
      if (mode !== 'window' && mode !== 'desktop')
        throw new UsageError('--mode must be window or desktop')
      const seconds = Number(values.seconds)
      if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 120)
        throw new UsageError('--seconds must be greater than 0 and at most 120')
      const port = positiveInteger('port', values.port, 0)
      if (port > 65535)
        throw new UsageError('--port must be at most 65535')
      const seed = values.seed === undefined ? 1 : Number(values.seed)
      if (!Number.isSafeInteger(seed))
        throw new UsageError('--seed must be a safe integer')
      const scenarioClass = values.class ?? null
      if (scenarioClass !== null && scenarioClass !== 'idle' && scenarioClass !== 'talk')
        throw new UsageError('--class must be idle or talk')
      if (scenarioClass !== null && values.scenario !== 'attach')
        throw new UsageError('--class applies only to --scenario attach; other scenarios carry their own class')
      const shots = positiveInteger('shots', values.shots, 12)
      const waitQuiet = values['wait-quiet'] === undefined ? 0 : Number(values['wait-quiet'])
      if (!Number.isFinite(waitQuiet) || waitQuiet < 0 || waitQuiet > 3600)
        throw new UsageError('--wait-quiet must be between 0 and 3600 seconds')
      const allowBusy = values['allow-busy'] === true
      if (allowBusy && values['wait-quiet'] !== undefined)
        throw new UsageError('--allow-busy skips the pre-flight; drop --wait-quiet')
      // The app being captured is the target, not outside load, so its own CPU is left out of the reading.
      const app = context.sampleHost ? null : await abortable(connectAppCpu(port), context.signal)
      let preflight: HostQuietResult
      try {
        preflight = await waitForHostQuiet({
          waitSeconds: allowBusy ? 0 : waitQuiet,
          signal: context.signal,
          onBusy: logHostWait('to capture', waitQuiet, line => log(`qa-tools stage: ${line}`)),
          sample: context.sampleHost ?? (() => sampleHost({ signal: context.signal, appCpuSeconds: app?.readSeconds })),
        })
      }
      finally {
        app?.close()
      }
      if (!preflight.quiet && !allowBusy) {
        log(`qa-tools stage: refusing the capture: the host ${waitQuiet ? `was still busy after ${preflight.waitedSeconds}s` : 'is busy'} (${formatHostLoad(preflight.sample)}). Other load stalls frames, and the motion3d gate refuses such a trace with frame-gap.\nWait for it with --wait-quiet <seconds>, or pass --allow-busy for a capture you will not gate.`)
        return 2
      }
      const capture = await captureStage({
        repoRoot: context.repoRoot,
        out: resolve(context.cwd, values.out),
        port,
        mode,
        scenario: values.scenario,
        seconds,
        shots,
        seed,
        collectBefore: values['collect-before'] === true,
        scenarioClass,
        preflight,
      })
      const { frameGap } = capture
      console.info(JSON.stringify({ ok: capture.valid, out: resolve(context.cwd, values.out), frames: capture.frames, fps: capture.fps, failure: capture.failure, frameGap: { maxIntervalMs: frameGap.maxIntervalMs, longFraction: frameGap.longFraction, wallDriftMs: frameGap.wallDriftMs, exceeded: frameGap.exceeded }, preflight }))
      if (frameGap.exceeded.length) {
        const { limits } = frameGap
        log(`qa-tools stage: the lab:motion3d gate will refuse this trace with frame-gap (${frameGap.exceeded.join(', ')}): worst interval ${frameGap.maxIntervalMs.toFixed(1)} ms (limit below ${limits.maxIntervalMs} ms), ${(frameGap.longFraction * 100).toFixed(2)}% of intervals over ${limits.longIntervalMs.toFixed(1)} ms (limit ${limits.longFraction * 100}%), wall drift ${frameGap.wallDriftMs.toFixed(1)} ms (limit ${limits.wallDriftMs} ms)`)
      }
      return capture.valid ? 0 : 1
    }
    if (command === 'gate') {
      const { values, positionals } = parse(() => parseArgs({ args: [...rest], options: { require: { type: 'string', multiple: true } }, allowPositionals: true, strict: true }))
      return runGate(positionals, requiredGates(values.require ?? []), context.cwd)
    }
    if (command === 'handoff') {
      const { values } = parse(() => parseArgs({ args: [...rest], options: { model: { type: 'string' }, seconds: { type: 'string' }, out: { type: 'string' } }, strict: true }))
      if (!values.model)
        throw new UsageError('handoff needs --model <MMD or .vrm model>')
      if (!values.out)
        throw new UsageError('--out is required')
      const out = resolve(context.cwd, values.out)
      const limitSeconds = positiveInteger('seconds', values.seconds, 120)
      const signal = context.signal ?? new AbortController().signal
      const { record, runDir, teardownOk } = await runHandOff({ repoRoot: context.repoRoot, model: resolve(context.cwd, values.model), limitSeconds, signal, log, onRecord: record => writeJson(out, record) })
      console.info(JSON.stringify({ runDir, refusal: record.refusal, timedOut: record.timedOut, samples: record.perFrameSeries.rows.length, from: record.from, goals: record.goals, final: record.final }))
      if (record.refusal)
        log(`qa-tools stage: ${record.refusal}`)
      return record.refusal === null && !record.timedOut && teardownOk ? 0 : 1
    }
    if (command !== 'measure')
      throw new UsageError(command ? `unknown command ${command}` : 'missing command')

    const { values } = parse(() => parseArgs({
      args: [...rest],
      options: {
        mode: { type: 'string' },
        port: { type: 'string' },
        pairs: { type: 'string' },
        profile: { type: 'string' },
        model: { type: 'string' },
        seconds: { type: 'string' },
        settle: { type: 'string' },
        attempts: { type: 'string' },
        scenario: { type: 'string' },
        clip: { type: 'string' },
        out: { type: 'string' },
        resume: { type: 'boolean' },
      },
      strict: true,
    }))
    if (!values.out)
      throw new UsageError('--out is required')
    const out = resolve(context.cwd, values.out)
    const scenario = values.scenario
    if (scenario !== undefined && !scenarioNames.includes(scenario as StageScenario))
      throw new UsageError(`--scenario must be ${scenarioNames.join(' or ')}, got ${scenario}`)
    if (scenario !== undefined && !values.clip)
      throw new UsageError('--scenario needs --clip <clip name>')
    if (scenario === undefined && values.clip !== undefined)
      throw new UsageError('--clip needs --scenario')
    if (scenario !== undefined && values.pairs !== undefined)
      throw new UsageError('--scenario attaches to a running app; drop --pairs')
    if (values.resume && values.pairs === undefined)
      throw new UsageError('--resume continues a --pairs record; pass --pairs')
    // A scenario's seconds are the walk span with the gesture or the playing time before the stop, not a frame window.
    const seconds = positiveInteger('seconds', values.seconds, scenario === undefined ? 60 : 12)
    const attempts = positiveInteger('attempts', values.attempts, 3)

    if (values.pairs !== undefined) {
      if (values.mode || values.port)
        throw new UsageError('--pairs launches the app itself and alternates modes; drop --mode and --port')
      if (!values.profile === !values.model)
        throw new UsageError('--pairs needs --profile <profile dir> with onboarding done and the model selected, or --model <MMD or .vrm model> to import in each launch')
      const exists = existsSync(out)
      if (values.resume && !exists)
        throw new UsageError(`--resume needs an existing record, and ${values.out} does not exist`)
      const outExists = () => new UsageError(`${values.out} exists; pass --resume to measure only the runs it misses, or name another file`)
      if (!values.resume && exists)
        throw outExists()
      // A checkpoint's rename would replace a symlink and leave the record it points to stale.
      const recordPath = values.resume ? realpathSync(out) : out
      let ownsOut = values.resume === true
      const checkpoint = (partial: StagePairsRecord) => {
        try {
          writeCheckpoint(recordPath, partial, !ownsOut)
          ownsOut = true
        }
        catch (error) {
          // Another collection can create the file after the check above, during a host wait of up to 30 minutes.
          throw !ownsOut && error instanceof Error && 'code' in error && error.code === 'EEXIST' ? outExists() : error
        }
      }
      const record = await measurePairs({
        repoRoot: context.repoRoot,
        ...(values.profile ? { profile: resolve(context.cwd, values.profile) } : { model: resolve(context.cwd, values.model!) }),
        ...(values.resume ? { resume: readPairsRecord(recordPath) } : {}),
        pairs: positiveInteger('pairs', values.pairs, 3),
        seconds,
        settleSeconds: positiveInteger('settle', values.settle, 10),
        attempts,
        selfPids: context.selfPids,
        log,
        onRun: checkpoint,
        signal: context.signal,
      }, context.measureDeps)
      const missing = missingRuns(record).length
      console.info(`qa-tools stage: wrote ${record.runs.length} runs (${record.failures.length} failed) to ${out}${missing ? `; ${missing} runs have no valid measurement` : ''}${record.stopped ? `; stopped: ${record.stopped}` : ''}`)
      return missing === 0 ? 0 : 1
    }

    if (values.mode !== 'window' && values.mode !== 'desktop')
      throw new UsageError(`--mode must be window or desktop, got ${values.mode ?? 'nothing'}`)
    if (!values.port)
      throw new UsageError('--port <cdp port> is required without --pairs')
    const mode: StageMode = values.mode
    const port = positiveInteger('port', values.port, 0)
    if (scenario !== undefined) {
      const record = await measureScenario({ repoRoot: context.repoRoot, port, mode, scenario: scenario as StageScenario, clip: values.clip!, seconds, attempts, log, signal: context.signal }, context.measureDeps)
      writeJson(out, record)
      console.info(JSON.stringify({ scenario: record.scenario, clip: record.clip, samples: record.series.rows.length, stopAtMs: record.stopAtMs, refusal: record.refusal, timedOut: record.timedOut, p95StageMs: record.measurement?.p95StageMs ?? null, p95FrameStageMs: record.measurement?.p95FrameStageMs ?? null, valid: record.valid }))
      if (!record.valid)
        log(`qa-tools stage: the last attempt was INVALID-CONCURRENT-LOAD; the record is kept with valid: false`)
      return record.valid && record.refusal === null && !record.timedOut ? 0 : 1
    }
    const record = await measureAttached({ repoRoot: context.repoRoot, port, mode, seconds, attempts, log, signal: context.signal }, context.measureDeps)
    writeJson(out, record)
    console.info(JSON.stringify(record.result))
    if (!record.valid)
      log(`qa-tools stage: the last attempt was INVALID-CONCURRENT-LOAD; the record is kept with valid: false`)
    return record.valid ? 0 : 1
  }
  catch (error) {
    const usage = error instanceof UsageError
    console.error(`qa-tools stage: ${errorMessageFrom(error) ?? 'unknown error'}${usage ? `\n${stageUsage}` : ''}`)
    return usage || error instanceof CaptureRefusal || error instanceof ResumeRefusal ? 2 : 1
  }
}
