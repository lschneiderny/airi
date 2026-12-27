import type { Buffer } from 'node:buffer'

import type { ProcessLister } from '../env/processes'
import type { RunHandle } from '../evidence/run'
import type { HostLoad, HostQuietResult } from '../host-quiet/wait'
import type { AppSessionOpenOptions } from '../session/app-session'
import type { LaunchedApp } from '../t3/launch'
import type { AppCpuReader } from './app-cpu'
import type { StageFrameRun, StageMode, StageScenario } from './gates'
import type { ExitDeadline } from './interrupt'
import type { StagePairsRecord, StagePairsStop } from './pairs-record'
import type { StageCollectionSource, StageRecordSource } from './source'

import process, { platform } from 'node:process'

import { execFile, spawn } from 'node:child_process'
import { cpSync } from 'node:fs'
import { loadavg } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { errorMessageFrom } from '@moeru/std'
import { WALK_URGENCY } from '@proj-airi/motion-driver-humanoid/types'
import { CdpClient, findDebugTarget } from '@proj-airi/scenarios-stage-tamagotchi-electron/runtime/remote-debug'
import { decideHostContended } from '@proj-airi/stage-shared/perf/usage'
import { MMD_ENGINE_STAGES } from '@proj-airi/stage-ui-mmd/composables/mmd/frame-metrics'
import { VRM_RENDERER_STAGES } from '@proj-airi/stage-ui-three/composables/vrm/frame-meter'

import { listLiveProcesses } from '../env/processes'
import { formatHostLoad, formatHostWait, logHostWait, sampleHost, waitForHostQuiet } from '../host-quiet/wait'
import { AppSessionCore, refuseIfWorktreeBusy } from '../session/app-session'
import { addExistingArtifacts } from '../session/run-evidence'
import { connectAppCpu } from './app-cpu'
import { stageMeasureColumns, stageScenarioColumns } from './gates'
import { abortable, exitDeadline } from './interrupt'
import { keepRun, missingRuns, resumeRecord } from './pairs-record'
import { readCollectionSource, stageModelDigest, withMountedModel } from './source'
import { tearDownStage } from './teardown'

/**
 * The K6 measurement of todo 1, productised: it reads the MMD frame measurement through the motion diagnostics
 * BroadcastChannel of the stage target while the OS cursor circles over the character, so the synchronous hit-test
 * readback is part of the measured frames. Both host pages take the cursor from the main process, not from DOM
 * events, so the real cursor must move. Each attempt waits for a calm host first and reads the host through
 * its window; an attempt with a contended reading, or on macOS with a concurrent heavyweight check (Vitest, tsc,
 * vue-tsc), is INVALID-CONCURRENT-LOAD and is repeated.
 */

const stageTargetPatterns: Record<StageMode, RegExp> = {
  window: /synced-leader=true[^#]*#\/$/,
  desktop: /synced-leader=true[^#]*#\/stage$/,
}

export const diagnosticsChannel = 'airi-stores-stage-ui-mmd-motion-diagnostics'
const heavyweightPattern = '[v]itest|[t]sc --noEmit|[v]ue-tsc'

// three-mmd and three-vrm internals and the draw call; every other timed stage is an AIRI pose or surface stage.
const engineStages: ReadonlySet<string> = new Set([...MMD_ENGINE_STAGES, ...VRM_RENDERER_STAGES])

const kwinPointerHelper = fileURLToPath(new URL('../../scripts/linux/kwin-pointer.py', import.meta.url))

interface StageTiming { meanMs: number, p95Ms: number, maxMs: number }

interface Collected {
  snapshots: number
  loadedModelKey: string | null
  /** Every model key the snapshots carried during the run, in order of first appearance. */
  modelKeys: (string | null)[]
  /** Whether a snapshot showed this run's measurement running, so a finished one is not left over from an earlier run. */
  sawRunning: boolean
  driver: string | null
  measurement: { state: string, fps: number, frames: number, durationMs: number, frameStageMs?: StageTiming, stages: Record<string, StageTiming> } | null
  readbackMs: { max: number, mean: number, windows: number } | null
  /** One row per snapshot in `stageMeasureColumns` order, `t` in ms since the measurement started. */
  rows: unknown[][]
}

/** One reading of the calm-host rule inside a measurement window, `t` seconds after the window started. */
export interface HostReading extends HostLoad { t: number, contended: boolean }

export interface LoadSample { t: number, load1: number, heavyweight: string | null }

export interface StageMeasureAttempt {
  startedAt: string
  pre: { load: number[], heavyweight: string | null }
  /** Back-to-back host readings over the window, without the measured app's own CPU use. */
  host: HostReading[]
  samples: LoadSample[]
  heavyweightHits: number
  psBackground: string[] | null
  /** `os`: the macOS or Windows cursor; `kwin`: the QA display's pointer through KWin's EIS; `cdp`: page events, which never reach the hit test. */
  pointer: { method: 'os' | 'kwin' | 'cdp', moves: number }
  /** `INCOMPLETE`: the window gave no complete frame run, for `reason`. */
  verdict: 'VALID' | 'INVALID-CONCURRENT-LOAD' | 'INCOMPLETE'
  reason?: string
}

export interface StageMeasureRecord {
  kind: 'stage-measure'
  version: 1
  source: StageRecordSource
  mode: StageMode
  n?: number
  /** The launch's run folder under `.temp/qa`; absent in an attached record. */
  runId?: string
  target: string
  seconds: number
  result: StageFrameRun
  detail: { snapshots: number, loadedModelKey: string | null, driver: string | null, state: string, durationMs: number, frameStageMs: StageTiming, stages: Record<string, StageTiming> }
  physicsUpdate: StageTiming | null
  /** The pointer circle in page CSS pixels; `origin` is the window's screen position for the OS cursor. */
  pointer: { cx: number, cy: number, r: number, origin: { x: number, y: number } }
  load: StageMeasureAttempt
  discarded: StageMeasureAttempt[]
  valid: boolean
  /** The walk series of the measured span (`stageMeasureColumns`), which `stage-walk-skate` judges when she walks in it. */
  perFrameSeries: { columns: string[], rows: unknown[][] }
}

function run(command: string, args: string[], timeoutMs = 5_000): Promise<string> {
  return new Promise((resolveRun) => {
    execFile(command, args, { timeout: timeoutMs }, (error, stdout) => {
      // pgrep exits 1 when nothing matches; the empty stdout is the answer.
      resolveRun(error && !stdout ? '' : stdout)
    })
  })
}

/**
 * Whether the quiet-machine sidecar may read the host process table. Only macOS does: Windows has no `pgrep`, and on
 * Linux agent QA must not read the user's processes (todo 27), so there only the host reading (load, CPU use, CPU
 * pressure) judges the host.
 */
function readsHostProcesses(os: NodeJS.Platform): boolean {
  return os === 'darwin'
}

/** Heavyweight checks running on the host, or `null` where the host process table is not read. */
export async function heavyweightProcesses(os: NodeJS.Platform = platform, exec: typeof run = run): Promise<string | null> {
  if (!readsHostProcesses(os))
    return null
  return (await exec('pgrep', ['-fl', heavyweightPattern])).trim()
}

/** The eight busiest host processes, or `null` where the host process table is not read. */
export async function topCpu(os: NodeJS.Platform = platform, exec: typeof run = run): Promise<string[] | null> {
  if (!readsHostProcesses(os))
    return null
  const listing = await exec('ps', ['-A', '-o', '%cpu=,comm='])
  return listing.split('\n').map(line => line.trim()).filter(Boolean).sort((a, b) => Number.parseFloat(b) - Number.parseFloat(a)).slice(0, 8)
}

/** The stage page under measurement; `CdpClient` in production. */
export type MeasuredStage = Pick<CdpClient, 'evaluate' | 'send' | 'close'>

/** The app session of one launch; `AppSessionCore` in production. */
export type MeasuredSession = Pick<AppSessionCore<MeasuredStage>, 'run' | 'app' | 'tracked' | 'profileDir' | 'start' | 'importModel' | 'whileRunning' | 'teardown'>

/** The real pointer that circles over the character. */
export interface StagePointerDriver {
  /** The page's top-left in screen pixels where the page cannot say it itself (a QA display session), else null. */
  locate: (page: { width: number, height: number }) => Promise<{ x: number, y: number } | null>
  circle: typeof startOsWiggle
}

/** The host, pointer, clock and app session of a stage measurement. Tests pass fakes. */
export interface StageMeasureDeps {
  sampleHost: typeof sampleHost
  /** Attaches to the stage page of a running app. */
  connectStage: typeof connectTarget
  connectAppCpu: (port: number) => Promise<AppCpuReader>
  heavyweight: () => Promise<string | null>
  topCpu: () => Promise<string[] | null>
  pointer: StagePointerDriver
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>
  listProcesses: ProcessLister
  openSession: (options: AppSessionOpenOptions) => Promise<MeasuredSession>
}

const realDeps: StageMeasureDeps = {
  sampleHost,
  connectStage: connectTarget,
  connectAppCpu,
  heavyweight: () => heavyweightProcesses(),
  topCpu: () => topCpu(),
  pointer: {
    locate: async page => inQaDisplaySession() ? kwinWindowOrigin(await queryKwinWindows(), page) : null,
    circle: startOsWiggle,
  },
  sleep: (ms, signal) => delay(ms, undefined, { signal }),
  listProcesses: listLiveProcesses,
  openSession: options => AppSessionCore.open(options),
}

/** Longest wait for a calm host between the launch and each measurement window. */
const LAUNCHED_QUIET_WAIT_SECONDS = 300

/**
 * Waits until the host is calm beside the launched app, whose own CPU is left out of the reading, and on macOS until no
 * heavyweight check runs. Throws with the last reading when it does not calm down in time.
 */
async function waitForCalmHost(what: string, appCpu: AppCpuReader, options: { log: (line: string) => void, signal?: AbortSignal }, deps: StageMeasureDeps): Promise<void> {
  const { log, signal } = options
  const host = await abortable(waitForHostQuiet({
    waitSeconds: LAUNCHED_QUIET_WAIT_SECONDS,
    pollMs: 5_000,
    sample: () => deps.sampleHost({ signal, appCpuSeconds: appCpu.readSeconds }),
    blocker: deps.heavyweight,
    onBusy: logHostWait(`to measure ${what}`, LAUNCHED_QUIET_WAIT_SECONDS, line => log(`qa-tools stage: ${line}`)),
    sleep: ms => deps.sleep(ms, signal),
  }), signal)
  if (!host.quiet)
    throw new Error(`the host stayed busy for ${host.waitedSeconds} s after the launch (${formatHostWait(host)})`)
}

function collectExpression(seconds: number): string {
  return `(async () => {
  const channel = new BroadcastChannel(${JSON.stringify(diagnosticsChannel)})
  const snapshots = []
  const rows = []
  const modelKeys = []
  let sawRunning = false
  const start = performance.now()
  channel.addEventListener('message', (event) => {
    if (event.data?.type !== 'snapshot')
      return
    const snapshot = event.data.snapshot
    snapshots.push({ measurement: snapshot.measurement, loadedModelKey: snapshot.loadedModelKey, driver: snapshot.driver })
    if (!modelKeys.includes(snapshot.loadedModelKey))
      modelKeys.push(snapshot.loadedModelKey)
    if (snapshot.measurement?.state === 'running')
      sawRunning = true
    if (snapshot.locomotion)
      rows.push([Math.round(performance.now() - start), snapshot.locomotion.mode, snapshot.locomotion.skate, snapshot.feet?.maxError ?? 0, snapshot.locomotion.skateContactPeak])
  })
  channel.postMessage({ type: 'command', name: 'startMeasurement' })
  await new Promise(resolve => setTimeout(resolve, ${seconds * 1000}))
  channel.postMessage({ type: 'command', name: 'stopMeasurement' })
  await new Promise(resolve => setTimeout(resolve, 500))
  channel.close()
  // Only the run's own readbacks: a snapshot before the start or after the stop reports reads outside the run.
  const readbacks = snapshots.filter(snapshot => snapshot.measurement?.state === 'running').map(snapshot => snapshot.measurement.readbackMs).filter(Boolean)
  const last = snapshots.at(-1)
  return {
    snapshots: snapshots.length,
    loadedModelKey: last?.loadedModelKey ?? null,
    modelKeys,
    sawRunning,
    driver: last?.driver ?? null,
    measurement: last?.measurement ?? null,
    readbackMs: readbacks.length === 0 ? null : {
      max: Math.max(...readbacks.map(r => r.maxMs)),
      mean: readbacks.reduce((sum, r) => sum + r.meanMs, 0) / readbacks.length,
      windows: readbacks.length,
    },
    rows,
  }
})()`
}

/** Resolves with the mounted model and the pointer circle: the character's placement in desktop mode, else the viewport centre. */
function mountedExpression(timeoutMs: number): string {
  return `(async () => {
  const channel = new BroadcastChannel(${JSON.stringify(diagnosticsChannel)})
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('no snapshot with a loaded model within ${timeoutMs} ms')), ${timeoutMs})
      channel.addEventListener('message', (event) => {
        const snapshot = event.data?.type === 'snapshot' ? event.data.snapshot : null
        if (!snapshot?.loadedModelKey)
          return
        clearTimeout(timer)
        const p = snapshot.characterPlacement
        const cx = p ? p.x + p.width / 2 : innerWidth / 2
        const cy = p ? p.y + p.height * 0.4 : innerHeight / 2
        const r = Math.min(160, (p ? Math.min(p.width, p.height) : Math.min(innerWidth, innerHeight)) * 0.3)
        resolve({ loadedModelKey: snapshot.loadedModelKey, cx, cy, r, origin: { x: screenX, y: screenY }, width: innerWidth, height: innerHeight })
      })
    })
  }
  finally {
    channel.close()
  }
})()`
}

async function connectTarget(port: number, mode: StageMode): Promise<{ client: MeasuredStage, url: string }> {
  const target = await findDebugTarget(port, `the ${mode} stage target`, candidate => candidate.type === 'page' && stageTargetPatterns[mode].test(candidate.url), 120_000)
  if (!target.webSocketDebuggerUrl)
    throw new Error(`the ${mode} stage target ${target.url} has no WebSocket debugger URL`)
  return { client: await CdpClient.connect(target.webSocketDebuggerUrl), url: target.url }
}

/** The pointer circle in page CSS pixels; `origin` is the page's top-left in screen pixels. */
export interface StagePointerCircle { cx: number, cy: number, r: number, origin: { x: number, y: number } }

/** The page under measurement: its mounted model, pointer circle and inner size. */
interface MountedPage extends StagePointerCircle { loadedModelKey: string, width: number, height: number }

/** Whether this process runs inside a `pnpm qa:display` session, whose pointer the KWin EIS helper drives. */
function inQaDisplaySession(): boolean {
  return platform === 'linux' && !!process.env.AIRI_QA_DISPLAY_SESSION
}

const wiggleStepMs = 16
const wiggleStepRad = 0.12

/**
 * The pointer circle as a `kwin-pointer.py play` table: one absolute move every 16 ms for `seconds`, in screen pixels,
 * the same path the macOS and Windows drivers take.
 */
export function kwinCircleTable(pointer: StagePointerCircle, seconds: number): string {
  const rows: string[] = []
  for (let n = 0; n * wiggleStepMs < seconds * 1000; n += 1) {
    const angle = n * wiggleStepRad
    const x = Math.round(pointer.origin.x + pointer.cx + pointer.r * Math.cos(angle))
    const y = Math.round(pointer.origin.y + pointer.cy + pointer.r * 0.6 * Math.sin(angle))
    rows.push(`${n * wiggleStepMs},${x},${y},0`)
  }
  return rows.join(';')
}

interface KwinWindow { minimized: boolean, client: { x: number, y: number, width: number, height: number } }

/**
 * The screen origin of the page's window among the windows KWin reports: the one shown window whose client area has
 * the page's inner size. A Wayland client cannot read its own position, so `screenX` is no answer there, and the stage
 * pages set no document title that KWin's caption would match.
 */
export function kwinWindowOrigin(windows: readonly KwinWindow[], page: { width: number, height: number }): { x: number, y: number } {
  const matches = windows.filter(window => !window.minimized
    && Math.abs(window.client.width - page.width) <= 1 && Math.abs(window.client.height - page.height) <= 1)
  if (matches.length !== 1)
    throw new Error(`${matches.length} KWin windows have the page's ${page.width}x${page.height} client size (${windows.map(window => `${window.client.width}x${window.client.height}`).join(', ')}); the pointer circle needs exactly one`)
  return { x: matches[0].client.x, y: matches[0].client.y }
}

function runKwinHelper(command: 'query' | 'play', input: string, timeoutMs: number, signal?: AbortSignal): Promise<string> {
  return new Promise((resolveRun, reject) => {
    const child = execFile('python3', ['-I', kwinPointerHelper, command], { timeout: timeoutMs, signal }, (error, stdout, stderr) => {
      if (error)
        reject(new Error(`kwin-pointer ${command} failed: ${String(stderr).trim() || error.message}`))
      else
        resolveRun(String(stdout))
    })
    // An abort closes the pipe under a write in progress. Unhandled, that EPIPE would end the process before the teardown;
    // the callback above reports the failure.
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })
}

async function queryKwinWindows(): Promise<KwinWindow[]> {
  const report = JSON.parse(await runKwinHelper('query', '', 20_000)) as { windows: KwinWindow[] }
  return report.windows
}

/**
 * Circles the real pointer over the character for `seconds` from one long-lived process and resolves with the number of
 * moves it made, or returns `null` where no real pointer driver exists (CDP moves are used instead, and the hit test
 * then records no readback). Inside a `pnpm qa:display` session the pointer moves through KWin's EIS. Aborting `signal`
 * stops the pointer.
 */
function startOsWiggle(pointer: StagePointerCircle, seconds: number, signal: AbortSignal): { method: 'os' | 'kwin', moves: Promise<number> } | null {
  const cx = pointer.origin.x + pointer.cx
  const cy = pointer.origin.y + pointer.cy
  let command: string
  let args: string[]
  if (platform === 'darwin') {
    // CGWarpMouseCursorPosition needs no Accessibility trust.
    command = 'osascript'
    args = ['-l', 'JavaScript', '-e', `ObjC.import('CoreGraphics'); var t0 = Date.now(); var n = 0; while (Date.now() - t0 < ${seconds * 1000}) { var a = n * 0.12; $.CGWarpMouseCursorPosition({ x: ${cx} + ${pointer.r} * Math.cos(a), y: ${cy} + ${pointer.r * 0.6} * Math.sin(a) }); n++; delay(0.016) } n`]
  }
  else if (platform === 'win32') {
    command = 'powershell'
    args = ['-NoProfile', '-NonInteractive', '-Command', [
      'Add-Type -MemberDefinition \'[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);\' -Name QaWiggle -Namespace Qa',
      `$sw = [Diagnostics.Stopwatch]::StartNew(); $n = 0; while ($sw.ElapsedMilliseconds -lt ${seconds * 1000}) { $a = $n * 0.12; [void][Qa.QaWiggle]::SetCursorPos([int](${cx} + ${pointer.r} * [Math]::Cos($a)), [int](${cy} + ${pointer.r * 0.6} * [Math]::Sin($a))); $n++; Start-Sleep -Milliseconds 16 }; $n`,
    ].join('; ')]
  }
  else if (inQaDisplaySession()) {
    const input = `${Date.now()} 0\n${kwinCircleTable(pointer, seconds)}`
    const moves = runKwinHelper('play', input, seconds * 1000 + 30_000, signal)
      .then(stdout => (JSON.parse(stdout) as { played: number }).played)
    // The caller awaits the moves after the measurement; a failed playback must not end the process before that.
    moves.catch(() => {})
    return { method: 'kwin', moves }
  }
  else {
    return null
  }
  return {
    method: 'os',
    moves: new Promise((resolveMoves) => {
      let stdout = ''
      const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, signal })
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += String(chunk)
      })
      child.once('error', () => resolveMoves(0))
      child.once('exit', () => resolveMoves(Number.parseInt(stdout.trim(), 10) || 0))
    }),
  }
}

/** How long each host reading of a measurement window averages the CPU use. */
const WINDOW_READING_MS = 5_000
/** Shortest last reading that counts: CPU shares over less time are noise. */
const MIN_LAST_READING_MS = 1_000

/**
 * Runs `work`, one attempt's window, beside its load watch: back-to-back host readings that leave the app's CPU out, a
 * 1 Hz sidecar of the load average and, on macOS, heavyweight checks, and one `ps` listing halfway through `seconds`.
 * The window ends when `work` settles, and the reading in progress ends with it, so no calm time after the window hides
 * load in its last seconds. A last reading shorter than 1 s is dropped. Rejects when `work` or a host reading fails, and
 * when `signal` aborts before the last reading.
 */
async function withLoadWatch<T>(options: { seconds: number, signal?: AbortSignal }, appCpu: AppCpuReader, deps: StageMeasureDeps, work: (attempt: StageMeasureAttempt) => Promise<T>): Promise<{ result: T, attempt: StageMeasureAttempt }> {
  const attempt: StageMeasureAttempt = {
    startedAt: new Date().toISOString(),
    pre: { load: loadavg().map(value => Number(value.toFixed(2))), heavyweight: await deps.heavyweight() },
    host: [],
    samples: [],
    heavyweightHits: 0,
    psBackground: null,
    pointer: { method: 'cdp', moves: 0 },
    verdict: 'VALID',
  }
  const started = Date.now()
  const elapsedSeconds = () => Math.round((Date.now() - started) / 100) / 10
  let lastProbe = Promise.resolve()
  const sidecar = setInterval(() => {
    lastProbe = deps.heavyweight().then((heavyweight) => {
      attempt.samples.push({ t: elapsedSeconds(), load1: Number(loadavg()[0].toFixed(2)), heavyweight: heavyweight || null })
      if (heavyweight)
        attempt.heavyweightHits += 1
    })
  }, 1_000)
  const psTimer = setTimeout(() => {
    void deps.topCpu().then((top) => {
      attempt.psBackground = top
    })
  }, options.seconds * 500)

  const ended = new AbortController()
  const windowEnd = new AbortController()
  const readHost = async () => {
    while (!windowEnd.signal.aborted) {
      const readingStarted = Date.now()
      const load = await deps.sampleHost({ intervalMs: WINDOW_READING_MS, signal: ended.signal, endEarly: windowEnd.signal, appCpuSeconds: appCpu.readSeconds })
      if (windowEnd.signal.aborted && Date.now() - readingStarted < MIN_LAST_READING_MS)
        return
      attempt.host.push({ t: elapsedSeconds(), ...load, contended: decideHostContended(load) })
    }
  }
  const readings = readHost()
  // Awaited once the window ends; a failed reading must not end the process before that.
  readings.catch(() => {})

  try {
    const result = await work(attempt)
    windowEnd.abort()
    clearInterval(sidecar)
    await abortable(readings, options.signal)
    await abortable(lastProbe, options.signal)
    if (attempt.heavyweightHits > 0 || attempt.host.some(reading => reading.contended))
      attempt.verdict = 'INVALID-CONCURRENT-LOAD'
    return { result, attempt }
  }
  finally {
    ended.abort()
    windowEnd.abort()
    clearInterval(sidecar)
    clearTimeout(psTimer)
  }
}

/** The load an attempt ran beside, for the log line that repeats it. */
function concurrentLoad(attempt: StageMeasureAttempt): string {
  const contended = attempt.host.filter(reading => reading.contended)
  const worst = contended.at(-1)
  return `${contended.length} of ${attempt.host.length} host readings contended${worst ? `, the last ${formatHostLoad(worst)}` : ''}, ${attempt.heavyweightHits} heavyweight hits`
}

/**
 * Moves the pointer over the character while the page collects one measurement window. `incomplete` says why the window
 * holds no complete frame run of `modelKey`, or is null.
 */
async function collectWindow(client: MeasuredStage, options: { seconds: number, pointer: StagePointerCircle, modelKey: string, signal?: AbortSignal }, attempt: StageMeasureAttempt, deps: StageMeasureDeps): Promise<{ collected: Collected, incomplete: string | null }> {
  const { seconds, pointer } = options
  const ended = new AbortController()
  const wiggle = deps.pointer.circle(pointer, seconds, ended.signal)
  let angle = 0
  let moving = false
  const pointerTimer = wiggle
    ? undefined
    : setInterval(() => {
        if (moving)
          return
        moving = true
        angle += 0.35
        const x = Math.round(pointer.cx + pointer.r * Math.cos(angle))
        const y = Math.round(pointer.cy + pointer.r * 0.6 * Math.sin(angle))
        void client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, 5_000)
          .then(() => {
            attempt.pointer.moves += 1
          })
          .catch(() => {})
          .finally(() => {
            moving = false
          })
      }, 50)
  try {
    const collected = await abortable(client.evaluate<Collected>(collectExpression(seconds), seconds * 1_000 + 30_000), options.signal)
    if (wiggle) {
      attempt.pointer = { method: wiggle.method, moves: 0 }
      try {
        attempt.pointer.moves = await abortable(wiggle.moves, options.signal)
      }
      catch (error) {
        options.signal?.throwIfAborted()
        return { collected, incomplete: `the pointer did not play: ${errorMessageFrom(error) ?? 'unknown error'}` }
      }
    }
    return { collected, incomplete: incompleteMeasurement(collected, options.modelKey, attempt.pointer) }
  }
  finally {
    clearInterval(pointerTimer)
    ended.abort()
  }
}

/**
 * Why a run's measurement cannot stand as a frame measurement of `modelKey`, or `null` when it can. A run is incomplete
 * when no finished measurement arrived, when no snapshot showed it running (a finished one left from an earlier run),
 * when the model changed during the run (a switched rig starts new metrics), when it holds no frames, no timed stages
 * or no per-frame stage total, which the frame budget judges, or when no hit-test readback was recorded.
 */
export function incompleteMeasurement(collected: Pick<Collected, 'snapshots' | 'modelKeys' | 'sawRunning' | 'measurement' | 'readbackMs'>, modelKey: string, pointer: StageMeasureAttempt['pointer']): string | null {
  const { measurement } = collected
  if (!measurement)
    return `no measurement arrived (${collected.snapshots} snapshots); is a model mounted on the stage?`
  const otherModels = collected.modelKeys.filter(key => key !== modelKey)
  if (otherModels.length > 0)
    return `the model changed during the measurement (${collected.modelKeys.map(key => key ?? 'none').join(' -> ')})`
  if (!collected.sawRunning)
    return `no snapshot showed the measurement running; the ${measurement.state} measurement is not this run's`
  if (measurement.state !== 'done')
    return `the measurement did not finish (state ${measurement.state}); the scene stopped publishing`
  if (measurement.frames === 0)
    return 'the measurement holds no frames'
  if (Object.keys(measurement.stages).length === 0)
    return 'the measurement holds no timed stages'
  if (!Number.isFinite(measurement.frameStageMs?.p95Ms))
    return 'the measurement holds no per-frame stage total; the app needs a current build'
  if (!collected.readbackMs) {
    return pointer.method === 'cdp'
      ? 'no hit-test readback: CDP pointer moves never reach the hit test; measure with a real pointer (macOS, Windows, or a pnpm qa:display session on Linux)'
      : `no hit-test readback after ${pointer.moves} ${pointer.method} pointer moves; is the pointer circle over her?`
  }
  return null
}

/**
 * Measures the stage on an already mounted model: up to `attempts` windows, repeating one that saw concurrent load or
 * was incomplete. The record is `valid: false` when the last attempt still saw concurrent load; an incomplete last
 * attempt throws.
 */
async function measureStage(client: MeasuredStage, appCpu: AppCpuReader, options: { source: StageCollectionSource, mode: StageMode, target: string, seconds: number, attempts: number, n?: number, log: (line: string) => void, signal?: AbortSignal }, deps: StageMeasureDeps): Promise<StageMeasureRecord> {
  const { signal } = options
  const discarded: StageMeasureAttempt[] = []
  let modelKey: string | undefined
  for (let index = 1; ; index += 1) {
    await waitForCalmHost(`${options.mode}${options.n ? ` pair ${options.n}` : ''}`, appCpu, options, deps)
    // Read after the wait, so the circle lies where she and the window stand now, also when the last attempt missed her.
    const page = await abortable(client.evaluate<MountedPage>(mountedExpression(180_000), 190_000), signal)
    modelKey ??= page.loadedModelKey
    const pointer: StagePointerCircle = { cx: page.cx, cy: page.cy, r: page.r, origin: page.origin }
    const origin = await abortable(deps.pointer.locate(page), signal)
    if (origin) {
      pointer.origin = origin
      options.log(`qa-tools stage: the ${options.mode} window stands at ${pointer.origin.x},${pointer.origin.y} in the QA display`)
    }
    options.log(`qa-tools stage: measuring ${options.mode}${options.n ? ` pair ${options.n}` : ''} for ${options.seconds} s (attempt ${index}/${options.attempts})`)
    const windowOptions = { seconds: options.seconds, pointer, modelKey, signal }
    const { result: { collected, incomplete }, attempt } = await withLoadWatch(windowOptions, appCpu, deps, attempt => collectWindow(client, windowOptions, attempt, deps))
    if (incomplete !== null || !collected.measurement?.frameStageMs) {
      const reason = incomplete ?? 'no measurement arrived'
      if (index >= options.attempts)
        throw new Error(`the ${options.mode} measurement is incomplete: ${reason}`)
      options.log(`qa-tools stage: attempt ${index} INCOMPLETE (${reason}), repeating`)
      discarded.push({ ...attempt, verdict: 'INCOMPLETE', reason })
      continue
    }
    if (attempt.verdict === 'VALID' || index >= options.attempts) {
      const stages = collected.measurement.stages
      const p95StageMs = Object.entries(stages).filter(([id]) => !engineStages.has(id)).reduce((sum, [, timing]) => sum + timing.p95Ms, 0)
      return {
        kind: 'stage-measure',
        version: 1,
        source: withMountedModel(options.source, modelKey),
        mode: options.mode,
        ...(options.n === undefined ? {} : { n: options.n }),
        target: options.target,
        seconds: options.seconds,
        result: { mode: options.mode, fps: collected.measurement.fps, p95StageMs, p95FrameStageMs: collected.measurement.frameStageMs.p95Ms, readbackMs: collected.readbackMs, frames: collected.measurement.frames },
        detail: { snapshots: collected.snapshots, loadedModelKey: collected.loadedModelKey, driver: collected.driver, state: collected.measurement.state, durationMs: collected.measurement.durationMs, frameStageMs: collected.measurement.frameStageMs, stages },
        physicsUpdate: stages['physics.update'] ?? null,
        pointer: { cx: pointer.cx, cy: pointer.cy, r: pointer.r, origin: pointer.origin },
        load: attempt,
        discarded,
        valid: attempt.verdict === 'VALID',
        perFrameSeries: { columns: [...stageMeasureColumns], rows: collected.rows },
      }
    }
    options.log(`qa-tools stage: attempt ${index} INVALID-CONCURRENT-LOAD (${concurrentLoad(attempt)}), repeating`)
    discarded.push(attempt)
  }
}

/** Runs `work` with a connection that reads the CPU of the app behind `port`, and closes it afterwards. */
async function withAppCpu<T>(port: number, signal: AbortSignal | undefined, deps: StageMeasureDeps, work: (appCpu: AppCpuReader) => Promise<T>): Promise<T> {
  const appCpu = await abortable(deps.connectAppCpu(port), signal)
  try {
    return await work(appCpu)
  }
  finally {
    appCpu.close()
  }
}

/** Measures the stage of a running app. An abort of `signal` rejects with its reason, without a record. */
export async function measureAttached(options: { repoRoot: string, port: number, mode: StageMode, seconds: number, attempts: number, log: (line: string) => void, signal?: AbortSignal }, deps: StageMeasureDeps = realDeps): Promise<StageMeasureRecord> {
  const source = readCollectionSource(options.repoRoot, null)
  options.log(`qa-tools stage: attaching to the ${options.mode} stage on port ${options.port}`)
  const { client, url } = await abortable(deps.connectStage(options.port, options.mode), options.signal)
  try {
    return await withAppCpu(options.port, options.signal, deps, appCpu => measureStage(client, appCpu, { ...options, source, target: url }, deps))
  }
  finally {
    client.close()
  }
}

export interface StageScenarioRecord {
  kind: 'stage-scenario'
  version: 1
  source: StageRecordSource
  scenario: StageScenario
  clip: string
  mode: StageMode
  target: string
  /** gesture-walk: the walk span to reach with the clip on the upper layer; action-preempt: playing time before the stop. */
  seconds: number
  loadedModelKey: string | null
  /** The walk goal in model units: 600 DIP from the start toward the side with more ground, clamped to the ground. */
  goal: { fromX: number, x: number, dip: number, unitsPerDip: number }
  /** ms after the playClip post at which stopClip was posted. */
  stopAtMs: number | null
  /** The director's refusal of the playClip request, when it never performed. */
  refusal: string | null
  /** action-preempt: no goal was issued within 10 s after the stop. */
  timedOut: boolean
  /**
   * action-preempt, model units: the goal the clip held when Stop clip was posted, the goal issued after it and her root
   * on the first sample that showed it, and the director's `goalEnd` on the sample where it cleared (null when it did
   * not clear within 30 s); null without an issued goal.
   */
  resume: { heldX: number | null, goalX: number, fromX: number, end: { outcome: string, goalX: number, rootX: number } | null } | null
  /** Null when no measurement arrived; without `p95FrameStageMs` when it held no per-frame stage total. */
  measurement: { fps: number, frames: number, durationMs: number, p95StageMs: number, p95FrameStageMs?: number, stages: Record<string, StageTiming> } | null
  series: { columns: string[], rows: unknown[][] }
  load: StageMeasureAttempt
  discarded: StageMeasureAttempt[]
  valid: boolean
}

interface ScenarioCollected {
  loadedModelKey: string | null
  goal: StageScenarioRecord['goal']
  stopAtMs: number | null
  refusal: string | null
  /** The director's retry time for a refused request (set for action and dance refractories). */
  retryAfterMs: number | null
  timedOut: boolean
  resume: StageScenarioRecord['resume']
  measurement: { fps: number, frames: number, durationMs: number, frameStageMs?: StageTiming, stages: Record<string, StageTiming> } | null
  rows: unknown[][]
}

/**
 * The page side of a scenario. It waits for her to stand still, starts the frame measurement, requests a walk goal
 * 600 DIP away and posts playClip: gesture-walk one second into the walk, action-preempt on the first walking sample,
 * so the goal it holds is still distant when the clip stops. gesture-walk loops the clip (a debug loop skips the
 * gesture repeat cooldown, not the ownership rules) and walks her back and forth between the start and the goal until
 * the clip has played on the upper layer during `walking` for `seconds`, or for six times that plus 10 s (a 600 DIP
 * leg spends only about 1.4 s of its starting, walking, stopping and turning in mode `walking`), then posts
 * stopClip. action-preempt plays the clip with its own loop setting, requests the goal again at the first performing
 * sample (while the director is still settling), posts stopClip after `seconds` of playing, and records until the held
 * goal is issued and the walk to it ends. Every snapshot becomes one row in `stageScenarioColumns` order, `t` in ms since the playClip post.
 */
export function scenarioExpression(scenario: StageScenario, clip: string, seconds: number): string {
  return `(async () => {
  const scenario = ${JSON.stringify(scenario)}
  const clip = ${JSON.stringify(clip)}
  const WALK_URGENCY = ${JSON.stringify(WALK_URGENCY)}
  const spanMs = ${seconds * 1000}
  const channel = new BroadcastChannel(${JSON.stringify(diagnosticsChannel)})
  const send = (name, value) => channel.postMessage(value === undefined ? { type: 'command', name } : { type: 'command', name, value })
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  const rows = []
  let latest = null
  let recording = false
  let onSnapshot = null
  channel.addEventListener('message', (event) => {
    const snapshot = event.data?.type === 'snapshot' ? event.data.snapshot : null
    if (!snapshot)
      return
    latest = snapshot
    const now = performance.now()
    if (recording && snapshot.locomotion && snapshot.director) {
      const performing = snapshot.action?.performing ?? null
      rows.push([now, snapshot.locomotion.mode, snapshot.locomotion.enabled, snapshot.locomotion.skate, snapshot.feet?.maxError ?? 0, performing?.name ?? null, performing?.layer ?? null, performing?.phase ?? null, snapshot.director.pendingGoal != null, snapshot.director.goalX ?? null, snapshot.locomotion.skateContactPeak])
    }
    onSnapshot?.(snapshot, now)
  })
  const until = (test, timeoutMs, what) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      onSnapshot = null
      reject(new Error('timed out after ' + timeoutMs + ' ms waiting for ' + what))
    }, timeoutMs)
    onSnapshot = (snapshot, now) => {
      if (!test(snapshot, now))
        return
      clearTimeout(timer)
      onSnapshot = null
      resolve(now)
    }
  })
  try {
    await until(s => s.loadedModelKey && s.world && s.locomotion && s.director, 30000, 'a mounted model on the stage world')
    await until(s => s.locomotion.mode === 'idle' && s.director.goalX === null && s.director.pendingGoal === null && s.action.performing === null, 60000, 'her to stand still')
    const world = latest.world
    const fromX = latest.locomotion.position.x
    const side = world.ground.maxX - fromX >= fromX - world.ground.minX ? 1 : -1
    const x = Math.min(world.ground.maxX, Math.max(world.ground.minX, fromX + side * 600 * world.unitsPerDip))
    const goal = { fromX, x, dip: Math.abs(x - fromX) / world.unitsPerDip, unitsPerDip: world.unitsPerDip }
    const startSeq = latest.action.lastActionSeq
    send('startMeasurement')
    recording = true
    send('requestGoal', { x, urgency: WALK_URGENCY })
    await until(s => s.locomotion.mode === 'walking', 10000, 'the walk to start')
    // A full clip stops her where her current step and a stop take her. Library travel spends only about 1.4 s of a
    // 600 DIP leg in mode walking, so a stop 1 s in carries her onto the goal and the held goal arrives on the update it
    // is issued. action-preempt posts at once to hold a goal that is still distant (issue 480).
    if (scenario === 'gesture-walk')
      await wait(1000)
    const playAt = performance.now()
    send('playClip', scenario === 'gesture-walk' ? { name: clip, loop: true } : { name: clip })
    let refusal = null
    let retryAfterMs = null
    let performed = false
    let stopAt = null
    let timedOut = false
    let resume = null
    const refused = (s) => {
      if (s.action.performing?.name === clip)
        performed = true
      if (!performed && s.action.lastActionSeq > startSeq && s.action.refusal) {
        refusal = s.action.refusal
        retryAfterMs = s.action.retryAfterMs ?? null
      }
      return refusal !== null
    }
    if (scenario === 'gesture-walk') {
      let walkedMs = 0
      let last = playAt
      let next = fromX
      let awaitingGoal = false
      const limitMs = spanMs * 6 + 10000
      await until((s, now) => {
        const performing = s.action.performing
        if (s.locomotion.mode === 'walking' && performing?.name === clip && performing.layer === 'upper')
          walkedMs += now - last
        last = now
        if (s.director.goalX !== null)
          awaitingGoal = false
        if (!awaitingGoal && s.locomotion.mode === 'idle' && s.director.goalX === null && s.director.pendingGoal === null) {
          send('requestGoal', { x: next, urgency: WALK_URGENCY })
          next = next === x ? fromX : x
          awaitingGoal = true
        }
        return refused(s) || walkedMs >= spanMs || now - playAt >= limitMs
      }, limitMs + 5000, 'the walk span')
      stopAt = performance.now()
      send('stopClip')
      await wait(500)
    }
    else {
      let secondGoal = false
      await until((s) => {
        if (s.action.performing?.name === clip && !secondGoal) {
          send('requestGoal', { x, urgency: WALK_URGENCY })
          secondGoal = true
        }
        return refused(s) || (s.action.performing?.name === clip && s.action.performing.phase === 'playing')
      }, 20000, 'the clip to play')
      if (refusal === null) {
        const playingAt = performance.now()
        stopAt = await until((s, now) => s.action.performing === null || now - playingAt >= spanMs, spanMs + 5000, 'the playing time')
        const heldX = latest.director.pendingGoal?.x ?? null
        send('stopClip')
        await until(s => s.action.performing === null && s.director.pendingGoal === null && s.director.goalX !== null, 10000, 'the held goal to be issued').catch(() => {
          timedOut = true
        })
        // Follow the resumed walk until the director ends that goal (a fresh goalEnd, which also marks a replacement at
        // the same x) or the goal changes, so the record shows how it ended. The frame measurement still ends 500 ms
        // after the goal is issued, so the stage p95 reads the same frames as before.
        if (!timedOut) {
          const goalX = latest.director.goalX
          const endedBefore = latest.director.goalEnd?.atMs ?? null
          resume = { heldX, goalX, fromX: latest.locomotion.position.x, end: null }
          setTimeout(() => send('stopMeasurement'), 500)
          const ended = await until(s => s.director.goalX !== goalX || (s.director.goalEnd != null && s.director.goalEnd.atMs !== endedBefore), 30000, 'the resumed walk to end').then(() => true, () => false)
          const end = latest.director.goalEnd
          if (ended && end)
            resume.end = { outcome: end.outcome, goalX: end.goalX, rootX: end.rootX }
        }
        await wait(500)
      }
    }
    recording = false
    send('stopMeasurement')
    await wait(500)
    return {
      loadedModelKey: latest.loadedModelKey,
      goal,
      stopAtMs: stopAt === null ? null : Math.round(stopAt - playAt),
      refusal,
      retryAfterMs,
      timedOut,
      resume,
      measurement: latest.measurement ?? null,
      rows: rows.map(([t, ...rest]) => [Math.round(t - playAt), ...rest]),
    }
  }
  finally {
    recording = false
    channel.close()
  }
})()`
}

/**
 * Runs one stage scenario on an attached app with an MMD model mounted on the stage world: up to `attempts` runs,
 * repeating a run that saw concurrent load; the record is `valid: false` when every attempt was invalid. An abort of
 * `signal` rejects with its reason, without a record.
 */
export async function measureScenario(options: { repoRoot: string, port: number, mode: StageMode, scenario: StageScenario, clip: string, seconds: number, attempts: number, log: (line: string) => void, signal?: AbortSignal }, deps: StageMeasureDeps = realDeps): Promise<StageScenarioRecord> {
  const source = readCollectionSource(options.repoRoot, null)
  options.log(`qa-tools stage: attaching to the ${options.mode} stage on port ${options.port}`)
  const { client, url } = await abortable(deps.connectStage(options.port, options.mode), options.signal)
  let appCpu: AppCpuReader | undefined
  try {
    appCpu = await abortable(deps.connectAppCpu(options.port), options.signal)
    const discarded: StageMeasureAttempt[] = []
    let refractoryWaits = 0
    // The longest page-side wait: stand still (60 s), the walk start, the span limit or the playing time, the resume, the
    // resumed walk.
    const budgetSeconds = 60 + 10 + options.seconds * 6 + 10 + 30 + 30
    for (let index = 1; ; index += 1) {
      await waitForCalmHost(options.scenario, appCpu, options, deps)
      options.log(`qa-tools stage: ${options.scenario} with ${options.clip} on the ${options.mode} stage (attempt ${index}/${options.attempts})`)
      const { result: collected, attempt } = await withLoadWatch({ seconds: budgetSeconds, signal: options.signal }, appCpu, deps, () => abortable(client.evaluate<ScenarioCollected>(scenarioExpression(options.scenario, options.clip, options.seconds), budgetSeconds * 1_000 + 30_000), options.signal))
      if (collected.refusal)
        options.log(`qa-tools stage: the director refused ${options.clip}: ${collected.refusal}`)
      // An earlier attempt that played the clip arms the action or dance refractory (15 s, 60 s); wait it out and repeat
      // the attempt instead of recording a refusal the scenario caused itself.
      if (collected.refusal === 'refractory' && collected.retryAfterMs !== null && refractoryWaits < options.attempts) {
        refractoryWaits += 1
        options.log(`qa-tools stage: waiting ${Math.ceil(collected.retryAfterMs / 1000) + 1} s for the refractory, then repeating attempt ${index}`)
        await abortable(deps.sleep(collected.retryAfterMs + 1_000, options.signal), options.signal)
        index -= 1
        continue
      }
      if (attempt.verdict === 'VALID' || index >= options.attempts) {
        if (collected.loadedModelKey === null)
          throw new Error('the model was unloaded during the scenario')
        const measurement = collected.measurement
        return {
          kind: 'stage-scenario',
          version: 1,
          source: withMountedModel(source, collected.loadedModelKey),
          scenario: options.scenario,
          clip: options.clip,
          mode: options.mode,
          target: url,
          seconds: options.seconds,
          loadedModelKey: collected.loadedModelKey,
          goal: collected.goal,
          stopAtMs: collected.stopAtMs,
          refusal: collected.refusal,
          timedOut: collected.timedOut,
          resume: collected.resume,
          measurement: measurement && {
            fps: measurement.fps,
            frames: measurement.frames,
            durationMs: measurement.durationMs,
            p95StageMs: Object.entries(measurement.stages).filter(([id]) => !engineStages.has(id)).reduce((sum, [, timing]) => sum + timing.p95Ms, 0),
            ...(measurement.frameStageMs && Number.isFinite(measurement.frameStageMs.p95Ms) ? { p95FrameStageMs: measurement.frameStageMs.p95Ms } : {}),
            stages: measurement.stages,
          },
          series: { columns: [...stageScenarioColumns], rows: collected.rows },
          load: attempt,
          discarded,
          valid: attempt.verdict === 'VALID',
        }
      }
      options.log(`qa-tools stage: attempt ${index} INVALID-CONCURRENT-LOAD (${concurrentLoad(attempt)}), repeating`)
      discarded.push(attempt)
    }
  }
  finally {
    appCpu?.close()
    client.close()
  }
}

/** The renderer a `--model` file is imported as: `.vrm` is a VRM, anything else MMD. */
export type StageModelFormat = 'vrm' | 'mmd'

/**
 * Where each launch of `measurePairs` gets its model: a copy of an onboarded `profile` with the model selected, or a
 * fresh profile that imports `model` after onboarding.
 */
export type StagePairsSource = { profile: string, model?: undefined } | { model: string, profile?: undefined }

/** Longest wait for a calm host before each launch of `measurePairs`. */
const HOST_QUIET_WAIT_SECONDS = 30 * 60

/**
 * Alternating window/desktop pairs, each run on a fresh launch of the stage host: a throwaway copy of `profile`, which
 * must already hold the onboarded profile with the model selected (`AIRI_STAGE_HOST=<mode>`), or a fresh profile that
 * imports `model` (the desktop stage enabled the way the setting saves it, as `handoff` does). It refuses to start while the
 * worktree already runs an Electron session. Each launch first waits for a calm host. `onRun` receives the record after
 * every run and before its app is torn down, so neither a teardown fault nor a later run loses it. The collection ends
 * early, with the reason in `stopped`, when the host stays busy before a launch or a teardown leaves something behind.
 * `resume` continues such a record, and throws `ResumeRefusal` when it is a record of another collection.
 */
export async function measurePairs(options: StagePairsSource & {
  repoRoot: string
  pairs: number
  seconds: number
  settleSeconds: number
  attempts: number
  selfPids: readonly number[]
  log: (line: string) => void
  onRun: (record: StagePairsRecord) => void
  /** An earlier record of this collection: only its runs without a valid measurement are measured. */
  resume?: StagePairsRecord
  /**
   * Ends the collection at once with `stopped: 'signal'`: `onRun` receives the record first, and then the launched app
   * is torn down within 45 s of the abort.
   */
  signal?: AbortSignal
}, deps: StageMeasureDeps = realDeps): Promise<StagePairsRecord> {
  const model = options.model === undefined ? null : stageModelDigest(options.model)
  const fresh: StagePairsRecord = {
    kind: 'stage-measure-pairs',
    version: 1,
    source: readCollectionSource(options.repoRoot, model),
    pairs: options.pairs,
    seconds: options.seconds,
    profile: options.profile ?? null,
    ...(options.model === undefined ? {} : { format: modelFormatOf(options.model) }),
    runs: [],
    failures: [],
    stopped: null,
  }
  const record = options.resume ? resumeRecord(options.resume, fresh) : fresh
  // Before the first host wait: a teardown kills every Electron process of this worktree, a user's own session included.
  await refuseIfWorktreeBusy(options.repoRoot, deps.listProcesses, options.selfPids)
  const { signal } = options
  const stop = (reason: StagePairsStop) => {
    if (missingRuns(record).length > 0)
      record.stopped ??= reason
    options.onRun(record)
  }
  const onAbort = () => {
    try {
      stop('signal')
    }
    catch (error) {
      // Thrown out of the listener, this would end the process before the teardown.
      options.log(`qa-tools stage: could not write the record: ${errorMessageFrom(error) ?? 'unknown error'}`)
    }
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  if (signal?.aborted)
    onAbort()
  const deadline = exitDeadline(signal, deps.sleep)
  try {
    for (const slot of missingRuns(record)) {
      if (signal?.aborted)
        break
      const what = `${slot.mode} pair ${slot.n}`
      const host = await waitToLaunch(what, options, deps)
      if (!host)
        break
      if (!host.quiet) {
        options.log(`qa-tools stage: ending before ${what}: the host stayed busy for ${host.waitedSeconds} s (${formatHostLoad(host.sample)})`)
        stop('host busy')
        break
      }
      const onOutcome = (outcome: LaunchOutcome) => {
        if ('measured' in outcome) {
          keepRun(record, slot, outcome.measured)
          // A signal that came as the last run finished stopped nothing.
          if (missingRuns(record).length === 0)
            record.stopped = null
        }
        else if (!signal?.aborted) {
          options.log(`qa-tools stage: ${what} failed: ${outcome.error}`)
          record.failures.push({ ...slot, error: outcome.error, runId: outcome.runId })
        }
        options.onRun(record)
      }
      // The source is read again for each launch: the dev app builds the checkout as it stands then.
      const source = readCollectionSource(options.repoRoot, model)
      const teardownOk = await launchAndMeasure({ ...options, source, ...slot, deadline, onOutcome }, deps)
      if (!teardownOk) {
        stop('teardown')
        break
      }
    }
  }
  finally {
    signal?.removeEventListener('abort', onAbort)
    deadline.dispose()
  }
  return record
}

/** Waits for a calm host before a launch; null when the signal ended the wait. */
async function waitToLaunch(what: string, options: { log: (line: string) => void, signal?: AbortSignal }, deps: StageMeasureDeps): Promise<HostQuietResult | null> {
  const { log, signal } = options
  try {
    return await abortable(waitForHostQuiet({
      waitSeconds: HOST_QUIET_WAIT_SECONDS,
      sample: () => deps.sampleHost({ signal }),
      onBusy: logHostWait(`to launch ${what}`, HOST_QUIET_WAIT_SECONDS, line => log(`qa-tools stage: ${line}`)),
      sleep: ms => deps.sleep(ms, signal),
    }), signal)
  }
  catch (error) {
    if (signal?.aborted)
      return null
    throw error
  }
}

function modelFormatOf(model: string): StageModelFormat {
  return model.toLowerCase().endsWith('.vrm') ? 'vrm' : 'mmd'
}

/** What one launch gave: its run folder's id, null when the session did not open, and the measured run or why there is none. */
type LaunchOutcome = { runId: string | null } & ({ measured: StageMeasureRecord } | { error: string })

/**
 * One measured launch on a fresh copy of `profile` or with `model` imported, opened and torn down by `AppSessionCore`:
 * a worktree that still runs an Electron session, such as processes the previous pair left, fails the launch.
 * `onOutcome` receives the result before the teardown. The launch's run folder keeps the app log and a manifest with the
 * outcome; teardown removes its profile. Returns whether the teardown left nothing behind.
 */
async function launchAndMeasure(options: StagePairsSource & { repoRoot: string, source: StageCollectionSource, mode: StageMode, n: number, seconds: number, settleSeconds: number, attempts: number, selfPids: readonly number[], log: (line: string) => void, signal?: AbortSignal, deadline: ExitDeadline, onOutcome: (outcome: LaunchOutcome) => void }, deps: StageMeasureDeps): Promise<boolean> {
  const { mode, n, log } = options
  const what = `${mode} pair ${n}`
  log(`qa-tools stage: launching ${what}`)
  let session: MeasuredSession
  try {
    session = await deps.openSession({ repoRoot: options.repoRoot, run: { tool: 'stage', label: `pair-${mode}-${n}` }, selfPids: options.selfPids, signal: options.signal })
  }
  catch (error) {
    options.onOutcome({ runId: null, error: errorMessageFrom(error) ?? 'the app session did not open' })
    return true
  }

  const { runId } = session.run
  let outcome: LaunchOutcome
  try {
    outcome = { runId, measured: { ...await measureSession(session, options, deps), runId } }
  }
  catch (error) {
    outcome = { runId, error: errorMessageFrom(error) ?? 'unknown error' }
  }
  let teardownOk = false
  try {
    options.onOutcome(outcome)
  }
  finally {
    teardownOk = await tearDownStage(session, { repoRoot: options.repoRoot, selfPids: options.selfPids, what, log, listProcesses: deps.listProcesses, deadline: options.deadline })
    try {
      finishLaunch(session.run, outcome, teardownOk)
    }
    catch (error) {
      log(`qa-tools stage: could not finish the run folder of ${what}: ${errorMessageFrom(error) ?? 'unknown error'}`)
    }
  }
  return teardownOk
}

/** Closes the launch's manifest over its app log. */
function finishLaunch(run: RunHandle, outcome: LaunchOutcome, teardownOk: boolean): void {
  const problems = [
    ...('error' in outcome ? [outcome.error] : []),
    ...('measured' in outcome && !outcome.measured.valid ? ['the last attempt was INVALID-CONCURRENT-LOAD'] : []),
    ...(teardownOk ? [] : ['the teardown did not finish cleanly']),
  ]
  addExistingArtifacts(run, ['app.log'])
  run.finish({ exitCode: problems.length > 0 ? 1 : 0, summary: problems.join('; ') || 'measured' })
}

/** Starts the app of an opened session, waits for the model to mount and settle, and measures it. */
async function measureSession(session: MeasuredSession, options: StagePairsSource & { source: StageCollectionSource, mode: StageMode, n: number, seconds: number, settleSeconds: number, attempts: number, log: (line: string) => void, signal?: AbortSignal }, deps: StageMeasureDeps): Promise<StageMeasureRecord> {
  let started: { app: LaunchedApp, stage: MeasuredStage, targetUrl: string }
  if (options.model !== undefined) {
    const format = modelFormatOf(options.model)
    started = await session.start({ stageHost: options.mode, stageRenderer: format, launch: {}, targetPattern: stageTargetPatterns[options.mode], bridge: { step: 'the bridge', timeoutMs: 300_000 } })
    await session.importModel(options.model, format)
  }
  else {
    cpSync(options.profile, session.profileDir, { recursive: true })
    started = await session.start({ launch: { env: { AIRI_STAGE_HOST: options.mode } }, targetPattern: stageTargetPatterns[options.mode], onboarding: false })
  }
  const { app, stage, targetUrl } = started
  await session.whileRunning('the model mount', stage.evaluate(mountedExpression(180_000), 190_000))
  await session.whileRunning('the settle', deps.sleep(options.settleSeconds * 1_000, options.signal))
  return await session.whileRunning('the measurement', withAppCpu(app.port, options.signal, deps, appCpu => measureStage(stage, appCpu, { ...options, target: targetUrl }, deps)))
}
