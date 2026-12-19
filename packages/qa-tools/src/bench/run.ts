import type { CdpClient } from '@proj-airi/scenarios-stage-tamagotchi-electron/runtime/remote-debug'
import type { MotionQaEvent, MotionQaEventsResult } from '@proj-airi/stage-shared/motion-scenario'
import type { BenchRunRecord } from '@proj-airi/stage-shared/perf/usage'
import type { MeasuredIntervals } from '@proj-airi/stage-ui-mmd/composables/mmd/frame-metrics'

import type { ReplayScript } from '../llm/script'
import type { MotionQaBridgeClient } from '../t3/bridge-client'
import type { BenchActObservation } from './acts'
import type { BenchLaunch, BenchScenario } from './matrix'
import type { PowerLimit } from './power'
import type { MMDPhysicsBackend, WalkResult } from './probe'
import type { MeasuredWindows, RawRun } from './summarize'

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout } from 'node:timers/promises'

import { errorMessageFrom } from '@moeru/std'

import { appLaunchEnv } from '../app/plan'
import { sendMessage } from '../app/send'
import { matchExpectations } from '../app/summary'
import { formatHostLoad, waitForHostQuiet } from '../host-quiet/wait'
import { loadScript } from '../llm/script'
import { AppSessionCore, WorktreeBusyError } from '../session/app-session'
import { zipRig } from '../t3/import-rig'
import { formatBenchActs, observeBenchActs } from './acts'
import { BENCH_DEADLINE_EXIT, pastNotAfter } from './deadline'
import { appendBenchLine } from './history'
import { readPowerLimit } from './power'
import { readPhysics, requestPhysicsBackend, startFrameMeasurement, stopFrameMeasurement, walkBackAndForth } from './probe'
import { measurableFrom, measuredWindowFacts, readRawRun, summarizeBenchRun } from './summarize'

/** Longest wait for a calm host before one launch; other worktrees' work can keep the machine busy that long. */
const HOST_QUIET_WAIT_MS = 30 * 60_000
/** Exit code when the host stays busy or the mounted model does not arrive in time. 0, 1, 2, 4 and 130 are taken. */
const BUSY_OR_HUNG_EXIT = 3
/** Launch, bridge, and import together; a launch that has not mounted its model by then is hung, not slow. */
const MOUNT_TIMEOUT_MS = 6 * 60_000
const TURN_TIMEOUT_MS = 120_000
/** One recorder tick (5 s) and a margin, so the rollup that closes the measured span is written before teardown. */
const LAST_TICK_MS = 6_000

/** The model a scenario imports: `zipFrom` is the directory zipped once per bench, `fingerprint` from `modelFingerprint`. */
export interface BenchModel {
  readonly kind: BenchScenario['model']['kind']
  readonly zipFrom: string
  readonly fingerprint: string
}

export interface BenchOptions {
  /** The checkout measured: its app is launched and its scripts are read; the harness is the running checkout's. */
  readonly repoRoot: string
  /** No launch starts after this time; `null` runs every launch. */
  readonly notAfter: Date | null
  readonly out: string
  readonly launches: readonly BenchLaunch[]
  readonly models: ReadonlyMap<BenchScenario['model']['env'], BenchModel>
  readonly historyPath: string
  readonly selfPids: readonly number[]
  readonly signal: AbortSignal
  readonly log: (line: string) => void
  /** The `matrix` label of each record; default `bench-v1`. A run whose app setup differs from bench-v1 must name its own. */
  readonly matrix?: string
  /**
   * The QA physics backend to request before the import and to verify on the mounted model at both ends of the measured
   * span; its update count must grow over the span. Unset leaves the app's own backend unchecked.
   */
  readonly physicsBackend?: MMDPhysicsBackend
  /** Also time the measured span with the stage's frame measurement for its exact intervals. */
  readonly frameIntervals?: boolean
}

/** What a launch read from the stage besides its perf records; each field is present when the launch asked for it. */
export interface BenchProbe {
  readonly physics?: { readonly backend: MMDPhysicsBackend, readonly updatesAtStart: number | null, readonly updatesAtEnd: number | null }
  readonly intervals?: MeasuredIntervals & { readonly frames: number }
  readonly walk?: WalkResult
  /** From the stage-window rollups inside the measured span. */
  readonly windows?: MeasuredWindows
  /** The idle acts reported during an idle scenario's measured span, read outside it; see `./acts`. */
  readonly acts?: BenchActObservation
}

export interface BenchRunOutcome {
  readonly scenario: BenchScenario['id']
  readonly run: number
  readonly runDir: string
  /** `null` when the launch broke before a record could be made; `error` says why. */
  readonly record: BenchRunRecord | null
  readonly error?: string
  readonly teardownOk: boolean
  readonly probe?: BenchProbe
}

/**
 * Ends the whole bench with `exitCode` after the current launch is torn down. `launchBroke` marks a stop caused by that
 * launch alone (a hung mount, a session that could not open), which a caller that repeats launches may count as broken.
 */
class BenchStop extends Error {
  constructor(message: string, readonly exitCode: number, readonly launchBroke = false) {
    super(message)
  }
}

/** Why `runBench` stopped before its last launch. */
export interface BenchStopReason {
  readonly message: string
  readonly launchBroke: boolean
}

async function withinMountDeadline<T>(work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = globalThis.setTimeout(reject, MOUNT_TIMEOUT_MS, new BenchStop(`the model did not mount within ${MOUNT_TIMEOUT_MS / 60_000} min`, BUSY_OR_HUNG_EXIT, true))
  })
  try {
    return await Promise.race([work, deadline])
  }
  finally {
    clearTimeout(timer)
  }
}

/** Waits until the turn after `sinceSeq` has completed and its speech has finished playing. */
async function waitForTurn(session: AppSessionCore<CdpClient>, bridge: MotionQaBridgeClient, sinceSeq: number, signal: AbortSignal): Promise<void> {
  const deadline = Date.now() + TURN_TIMEOUT_MS
  const events: MotionQaEvent[] = []
  let lastSeq = sinceSeq
  for (;;) {
    const pending = matchExpectations(events, ['turn', 'tts'], sinceSeq)
    if (pending.length === 0)
      return
    const remaining = deadline - Date.now()
    if (remaining <= 0)
      throw new Error(`the turn did not end within ${TURN_TIMEOUT_MS / 1000} s (missing ${pending.join(', ')})`)
    const result = await session.whileRunning('the turn events', bridge.call('events', { sinceSeq: lastSeq }, Math.min(remaining, 10_000)))
    lastSeq = result.lastSeq
    events.push(...result.events)
    if (matchExpectations(events, ['turn', 'tts'], sinceSeq).length > 0)
      await setTimeout(Math.min(250, remaining), undefined, { signal })
  }
}

/**
 * The bridge's `state` and its whole event ring, each null when its call fails: an act reading never breaks a
 * launch, and a benched commit's state contract can differ from this one's.
 */
async function readBridge(session: AppSessionCore<CdpClient>, bridge: MotionQaBridgeClient): Promise<{ state: unknown, events: MotionQaEventsResult | null }> {
  const state = await session.whileRunning('the act state read', bridge.stateAnswer(5_000)).catch(() => null)
  const events = await session.whileRunning('the act event read', bridge.call('events', {}, 5_000)).catch(() => null)
  return { state, events }
}

interface LaunchContext extends BenchOptions {
  readonly zips: ReadonlyMap<BenchScenario['model']['env'], string>
}

/** The talk scenario's replay script, with its first reply repeated until there is one per turn. */
async function talkScript(measure: Extract<BenchScenario['measure'], { kind: 'talk' }>, repoRoot: string): Promise<ReplayScript> {
  const script = await loadScript({ script: resolve(repoRoot, measure.script) }, repoRoot)
  const [reply] = script.entries
  while (script.entries.length < measure.turns)
    script.append(reply)
  return script
}

/**
 * One measured launch on a calm host: its run directory `<out>/<scenario>-<n>`, a fresh profile on local disk,
 * recording into `<run dir>/perf`, model import, settle, measurement, teardown, and the run's record. Throws `BenchStop`
 * for a host that stays busy, a hung mount, or a launch that could not open its run (exit 2 for a busy worktree).
 */
async function benchLaunch(launch: BenchLaunch, context: LaunchContext): Promise<BenchRunOutcome> {
  const { scenario, run } = launch
  const model = context.models.get(scenario.model.env)
  const zip = context.zips.get(scenario.model.env)
  if (!model || !zip)
    throw new Error(`no model was resolved for ${scenario.model.env}`)
  const runDir = join(context.out, `${scenario.id}-${run}`)
  const perfDir = join(runDir, 'perf')

  const host = await waitForHostQuiet({ waitSeconds: HOST_QUIET_WAIT_MS / 1_000, signal: context.signal })
  if (!host.quiet)
    throw new BenchStop(`the host stayed busy for ${HOST_QUIET_WAIT_MS / 60_000} min before the launch (${formatHostLoad(host.sample)}); stop the other load and run the bench again`, BUSY_OR_HUNG_EXIT)
  const late = pastNotAfter(context.notAfter, new Date())
  if (late !== null)
    throw new BenchStop(late, BENCH_DEADLINE_EXIT)

  const { signal } = context
  const { measure } = scenario
  // Only a launch gets a run directory and a profile; a bench stopped before it leaves neither behind.
  let session: AppSessionCore<CdpClient>
  try {
    const replay = measure.kind === 'talk' ? { script: await talkScript(measure, context.repoRoot) } : undefined
    session = await AppSessionCore.open({ repoRoot: context.repoRoot, run: { tool: 'bench', label: `${scenario.id}-${run}`, outDir: runDir }, replay, selfPids: context.selfPids, signal })
  }
  catch (error) {
    if (signal.aborted)
      throw error
    throw new BenchStop(`${scenario.id} run ${run} could not start: ${errorMessageFrom(error) ?? 'unknown error'}`, error instanceof WorktreeBusyError ? 2 : 1, !(error instanceof WorktreeBusyError))
  }
  let measured: { startMs: number, endMs: number } | undefined
  let powerLimit: PowerLimit | null = null
  let failure: unknown
  let teardownOk = false
  const probe: { -readonly [Key in keyof BenchProbe]: BenchProbe[Key] } = {}
  const { physicsBackend } = context
  try {
    const started = await withinMountDeadline((async () => {
      const stageHost = scenario.stageHost ?? 'window'
      const startedSession = await session.start({
        stageHost,
        launch: { env: appLaunchEnv({ perfDir, stageHost }) },
        // The tracker benches past commits, so only a live bridge is required, not this commit's state shape.
        bridge: { step: 'the motion QA bridge', timeoutMs: MOUNT_TIMEOUT_MS, anyState: true },
      })
      if (physicsBackend)
        await session.whileRunning('the physics backend request', requestPhysicsBackend(startedSession.stage, physicsBackend))
      await session.importModel(zip, model.kind)
      return startedSession
    })())
    context.log(`qa:bench: ${scenario.id} run ${run}: model mounted; settling ${scenario.settleSeconds} s`)
    await session.whileRunning('the settle', setTimeout(scenario.settleSeconds * 1000, undefined, { signal }))
    const measurable = measurableFrom((await readRawRun(perfDir)).records)
    if (measurable === null)
      throw new Error('the recorder wrote no session-start, so perf recording is not on')
    if (measurable > Date.now())
      await session.whileRunning('the rollup settling', setTimeout(measurable - Date.now(), undefined, { signal }))
    // Every event so far, so an act already running when the span starts is known; read just before the timed section.
    const actsBefore = measure.kind === 'idle' ? await readBridge(session, started.bridge) : null

    // Read at both ends: a plug or Low Power Mode change in between is missed, which a minute-long span makes rare.
    powerLimit = readPowerLimit()
    const physicsAtStart = physicsBackend ? await session.whileRunning('the physics check', readPhysics(started.stage, physicsBackend)) : null
    if (context.frameIntervals)
      await session.whileRunning('the frame measurement start', startFrameMeasurement(started.stage))
    const startMs = Date.now()
    if (measure.kind === 'idle') {
      context.log(`qa:bench: ${scenario.id} run ${run}: measuring ${measure.seconds} s`)
      await session.whileRunning('the measurement', setTimeout(measure.seconds * 1000, undefined, { signal }))
    }
    else if (measure.kind === 'walk') {
      context.log(`qa:bench: ${scenario.id} run ${run}: walking ${measure.seconds} s`)
      probe.walk = await session.whileRunning('the walk', walkBackAndForth(started.stage, { seconds: measure.seconds, legLengths: measure.legLengths, signal }))
      // Each 600 DIP leg takes a few seconds; fewer than two goals means she never finished a leg.
      if (probe.walk.goals < 2 || probe.walk.walkingPolls === 0)
        throw new Error(`she did not walk: ${probe.walk.goals} goals, ${probe.walk.walkingPolls} of ${probe.walk.polls} polls walking`)
    }
    else {
      for (let turn = 1; turn <= measure.turns; turn += 1) {
        context.log(`qa:bench: ${scenario.id} run ${run}: turn ${turn}/${measure.turns}`)
        const { lastSeq } = await session.whileRunning('the event cursor', started.bridge.call('events', {}, 10_000))
        await session.whileRunning('the send', sendMessage({ port: started.app.port, bridge: started.bridge, text: `Bench turn ${turn}: tell me what we should do next.`, timeoutMs: 30_000 }))
        await waitForTurn(session, started.bridge, lastSeq, signal)
      }
    }
    measured = { startMs, endMs: Date.now() }
    if (context.frameIntervals)
      probe.intervals = await session.whileRunning('the frame measurement stop', stopFrameMeasurement(started.stage))
    if (physicsBackend && physicsAtStart) {
      const physicsAtEnd = await session.whileRunning('the physics check', readPhysics(started.stage, physicsBackend))
      probe.physics = { backend: physicsAtEnd.backend, updatesAtStart: physicsAtStart.updates, updatesAtEnd: physicsAtEnd.updates }
      // Bullet reports no count; the secondary solver must have stepped during the span.
      if (physicsBackend === 'secondary' && !((physicsAtEnd.updates ?? 0) > (physicsAtStart.updates ?? 0)))
        throw new Error(`the secondary solver did not update during the measured span (${physicsAtStart.updates} to ${physicsAtEnd.updates})`)
    }
    powerLimit ??= readPowerLimit()
    await session.whileRunning('the last rollup', setTimeout(LAST_TICK_MS, undefined, { signal }))
    if (actsBefore) {
      // The whole ring again, so a reload between the reads shows as a changed event under the first read's last seq.
      const actsAfter = await readBridge(session, started.bridge)
      probe.acts = observeBenchActs({ ...measured, before: actsBefore.events, after: actsAfter.events, stateBefore: actsBefore.state, stateAfter: actsAfter.state })
      context.log(`qa:bench: ${scenario.id} run ${run}: ${formatBenchActs(probe.acts)}`)
      // The raw events are a local audit trail; failing to write them must not cost the launch its record.
      try {
        writeFileSync(join(runDir, 'events.json'), `${JSON.stringify({ measured, stateBefore: actsBefore.state, stateAfter: actsAfter.state, before: actsBefore.events, after: actsAfter.events }, null, 2)}\n`)
      }
      catch (error) {
        context.log(`qa:bench: ${scenario.id} run ${run}: events.json was not written: ${errorMessageFrom(error) ?? 'unknown error'}`)
      }
    }
  }
  catch (error) {
    failure = error
  }
  finally {
    try {
      const report = await session.teardown()
      teardownOk = report.ok
      if (!report.ok)
        context.log(`qa:bench: ${scenario.id} run ${run}: teardown left ${report.leftovers.length} processes${report.refused.length ? `; ${report.refused.join('; ')}` : ''}`)
      if (report.replayCloseError !== undefined)
        context.log(`qa:bench: ${scenario.id} run ${run}: the replay server did not close: ${report.replayCloseError}`)
    }
    catch (error) {
      context.log(`qa:bench: ${scenario.id} run ${run}: teardown failed: ${errorMessageFrom(error) ?? 'unknown error'}`)
    }
  }
  if (signal.aborted)
    throw failure
  // A broken launch may be replaced only when it left nothing behind; otherwise the next launch would meet its processes.
  if (failure instanceof BenchStop)
    throw failure.launchBroke && !teardownOk ? new BenchStop(`${failure.message}; its teardown did not finish cleanly`, failure.exitCode) : failure
  const outcome = (record: BenchRunRecord | null, error?: string): BenchRunOutcome => {
    const result = { scenario: scenario.id, run, runDir, record, ...(error === undefined ? {} : { error }), teardownOk, ...(Object.keys(probe).length > 0 ? { probe } : {}) }
    writeFileSync(join(runDir, 'summary.json'), `${JSON.stringify(result, null, 2)}\n`)
    return result
  }
  if (failure !== undefined || measured === undefined)
    return outcome(null, errorMessageFrom(failure) ?? 'the launch broke')
  let raw: RawRun
  try {
    raw = await readRawRun(perfDir)
  }
  catch (error) {
    return outcome(null, `the perf recording is unreadable: ${errorMessageFrom(error) ?? 'unknown error'}`)
  }
  const summary = summarizeBenchRun(raw, { scenario, run, modelFingerprint: model.fingerprint, measured, powerLimit, matrix: context.matrix })
  probe.windows = measuredWindowFacts(raw, scenario, measured) ?? undefined
  if (!summary.ok)
    return outcome(null, summary.reason)
  appendBenchLine(context.historyPath, JSON.stringify(summary.record))
  return outcome(summary.record)
}

/**
 * Runs the planned launches one after another and appends each launch's `bench-run` record to the history. Exit
 * codes: 0 every launch recorded a valid run, 1 a launch broke, recorded an invalid run, or left processes behind
 * (which also stops the bench), 1 a launch that could not open its run and 2 a worktree that runs an Electron session
 * (both stop the bench), 3 a host that stays busy or a hung mount (stops the bench), 4 `notAfter` passed before a
 * launch (stops the bench), 130 interrupted.
 */
export async function runBench(options: BenchOptions): Promise<{ exitCode: number, outcomes: BenchRunOutcome[], stop?: BenchStopReason }> {
  const outcomes: BenchRunOutcome[] = []
  const scratch = mkdtempSync(join(tmpdir(), 'airi-qa-bench-'))
  let exitCode = 0
  try {
    const zips = new Map<BenchScenario['model']['env'], string>()
    for (const env of new Set(options.launches.map(launch => launch.scenario.model.env))) {
      const model = options.models.get(env)
      if (!model)
        throw new Error(`no model was resolved for ${env}`)
      const zip = join(scratch, `${env}.zip`)
      await zipRig(model.zipFrom, zip)
      zips.set(env, zip)
    }
    for (const [index, launch] of options.launches.entries()) {
      options.log(`qa:bench: launch ${index + 1}/${options.launches.length}: ${launch.scenario.id} run ${launch.run}`)
      let outcome: BenchRunOutcome
      try {
        outcome = await benchLaunch(launch, { ...options, zips })
      }
      catch (error) {
        if (options.signal.aborted)
          return { exitCode: 130, outcomes }
        if (error instanceof BenchStop) {
          options.log(`qa:bench: ${error.message}`)
          return { exitCode: error.exitCode, outcomes, stop: { message: error.message, launchBroke: error.launchBroke } }
        }
        throw error
      }
      outcomes.push(outcome)
      const { record } = outcome
      options.log(record
        ? `qa:bench: ${launch.scenario.id} run ${launch.run}: ${record.valid ? 'valid' : `invalid (${record.invalidReason})`}, ${record.metrics.fps.toFixed(1)} fps, stage window ${record.metrics.stageWindowCpuPct.toFixed(1)} % CPU`
        : `qa:bench: ${launch.scenario.id} run ${launch.run} failed: ${outcome.error}`)
      if (!record?.valid)
        exitCode = 1
      if (!outcome.teardownOk) {
        options.log('qa:bench: stopping, because the next launch would meet the processes this one left')
        return { exitCode: 1, outcomes }
      }
    }
    return { exitCode, outcomes }
  }
  finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
