import type { CdpClient } from '@proj-airi/scenarios-stage-tamagotchi-electron/runtime/remote-debug'
import type { MotionQaImportModelInput, MotionQaState } from '@proj-airi/stage-shared/motion-scenario'

import type { OwnedProcess, ProcessLister, TreeKiller } from '../env/processes'
import type { RunGitState, RunHandle } from '../evidence/run'
import type { ReplayScript } from '../llm/script'
import type { RendererEvaluator } from '../t3/bridge-client'
import type { LaunchedApp } from '../t3/launch'
import type { RunGroupExit, TeardownReport } from '../t3/teardown'

import process from 'node:process'

import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { setTimeout } from 'node:timers/promises'

import { errorMessageFrom } from '@moeru/std'
import { writeClientSettingsExpression } from '@proj-airi/stage-shared/client-rows'
import { consciousnessStorageKeys, providerStorageKeys, speechStorageKeys } from '@proj-airi/stage-ui/constants/settings-storage'

import { killTree, listLiveProcesses, runGroupMembers } from '../env/processes'
import { createRun, readGitStateFromRepo } from '../evidence/run'
import { replayModel, speechModel } from '../llm/protocol'
import { ReplayServer } from '../llm/server'
import { PageErrorCollector } from '../smoke/page-errors'
import { MotionQaBridgeClient } from '../t3/bridge-client'
import { importRig, zipRig } from '../t3/import-rig'
import { closeBrowser, connectStage, desktopStageTargetPattern, failOnExit, launchStageTamagotchi, stageTargetPattern } from '../t3/launch'
import { completeOnboarding } from '../t3/onboarding'
import { findWorktreeAppProcesses, teardownRun, trackTree, waitForRunGroupExit } from '../t3/teardown'

/** A rendered run refused because this worktree already runs an Electron session; commands map it to their refusal. */
export class WorktreeBusyError extends Error {}

/**
 * Throws `WorktreeBusyError` when this worktree already runs the app. The message lists each process and how to stop
 * them: `env` names the QA display session whose processes `list` reads, if there is one.
 */
export async function refuseIfWorktreeBusy(repoRoot: string, list: ProcessLister = listLiveProcesses, selfPids: readonly number[] = [process.pid, process.ppid], env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const running = findWorktreeAppProcesses(await list(), repoRoot, selfPids)
  if (running.length === 0)
    return
  const session = env.AIRI_QA_DISPLAY_SESSION
  const kill = `pnpm dev:top kill ${basename(repoRoot)}`
  // Without `--orphans`, `dev:top kill` selects by process name and misses an orphaned macOS `Electron Helper`.
  const cleanup = session
    ? [`Stop it with: pnpm qa:display down --name ${session}`]
    : [`Stop it with: ${kill} --yes`, `Stop a process whose parent has exited with: ${kill} --orphans --yes`]
  throw new WorktreeBusyError([
    'Refusing to launch while this worktree already runs the app:',
    ...running.map(entry => `  ${entry.pid} ${entry.commandLine}`),
    ...cleanup,
  ].join('\n'))
}

/** The profile settings that point the app at the replay LLM, by key. Only a disposable profile receives this. */
export function buildSeedEntries(baseURL: string, redact = false) {
  const providers = Object.fromEntries([
    ['openai-compatible', replayModel],
    ['openai-compatible-audio-speech', speechModel],
  ].map(([id, model]) => [id, {
    id,
    definitionId: id,
    configuredBy: 'user',
    status: 'configured',
    config: { api: 'chat-completions', apiKey: redact ? '[REDACTED]' : 'replay', baseUrl: baseURL, model, voice: 'alloy', responseFormat: 'wav' },
  }]))
  return {
    [providerStorageKeys.configured]: providers,
    [providerStorageKeys.added]: { 'openai-compatible': true, 'openai-compatible-audio-speech': true },
    [consciousnessStorageKeys.provider]: 'openai-compatible',
    [consciousnessStorageKeys.model]: replayModel,
    [consciousnessStorageKeys.customModel]: replayModel,
    [speechStorageKeys.provider]: 'openai-compatible-audio-speech',
    [speechStorageKeys.model]: speechModel,
    [speechStorageKeys.voice]: 'alloy',
    [speechStorageKeys.enabled]: true,
    [speechStorageKeys.ssml]: false,
  }
}

export type LaunchOptions = Parameters<typeof launchStageTamagotchi>[0]

/** The Electron window that hosts the stage: the classic window, or the full-screen desktop stage. */
export type StageHost = 'window' | 'desktop'

/**
 * The launch environment that selects a stage host. `window` forces the classic window. `desktop` forces nothing:
 * an empty `AIRI_STAGE_HOST` is not a mode, so the launch obeys the setting that `AppSessionCore.start` saves in
 * the profile and goes through `selectHostMode` and its platform gate.
 */
export function stageHostEnv(host: StageHost): { AIRI_STAGE_HOST: string } {
  return { AIRI_STAGE_HOST: host === 'desktop' ? '' : 'window' }
}

/** What the session needs from the stage window connection; `CdpClient` in production. */
export interface SessionStage extends RendererEvaluator {
  close: () => void
}

/** The process, CDP, browser and git boundaries of a session. Tests pass fakes; `AppSessionCore.open` defaults to the real ones. */
export interface AppSessionDeps<Stage extends SessionStage> {
  list: ProcessLister
  kill: TreeKiller
  /** Bounded wait between process-table reads during teardown. */
  sleep: (ms: number) => Promise<void>
  launch: (options: LaunchOptions) => Promise<LaunchedApp>
  connect: (app: LaunchedApp, targetPattern: RegExp) => Promise<{ stage: Stage, browserUrl: string, targetUrl: string }>
  createErrorCollector: (port: number) => PageErrorCollector
  completeOnboarding: (stage: Stage, debugPort: number) => Promise<void>
  closeBrowser: (browserUrl: string) => Promise<void>
  /** The processes of the launch's process group, zombies included; `runGroupMembers` reads `/proc` on Linux. */
  groupMembers: (rootPid: number) => { pid: number, state: string }[]
  /** Imports a model file into the stage through the bridge's file input; `importRig` over CDP in production. */
  importRig: (stage: Stage, bridge: MotionQaBridgeClient, zipPath: string, timeoutMs: number, kind?: ModelKind) => Promise<{ modelId: string }>
  /** The source state the run manifest records; `git` in production. */
  readGitState: (repoRoot: string) => RunGitState
}

export type ModelKind = MotionQaImportModelInput['kind']

/** The real launcher, CDP connection, process table, browser, model import and git. */
function defaultDeps(processEnv?: NodeJS.ProcessEnv): AppSessionDeps<CdpClient> {
  return {
    list: () => listLiveProcesses(undefined, undefined, processEnv),
    kill: killTree,
    sleep: async (ms) => { await setTimeout(ms) },
    launch: launchStageTamagotchi,
    connect: connectStage,
    createErrorCollector: port => new PageErrorCollector(port),
    completeOnboarding: (stage, debugPort) => completeOnboarding(stage, debugPort),
    closeBrowser,
    groupMembers: runGroupMembers,
    importRig,
    readGitState: readGitStateFromRepo,
  }
}

/** The replay LLM of a session, as a run reports it. */
export interface AppSessionReplay {
  baseURL: string
  source: string
  entries: number
}

export interface AppSessionOpenOptions {
  repoRoot: string
  /** The run directory: `.temp/qa/<timestamp>-<tool>-<label>/`, or `outDir`, which must not exist yet. */
  run: { tool: string, label: string, outDir?: string }
  /**
   * Starts a replay LLM on loopback for the session; it logs to the run's `requests.jsonl`. `start` seeds its provider
   * settings in local storage after the caller's `beforeOnboarding`, with `seedTimeoutMs` (default 30 s).
   */
  replay?: { script: ReplayScript, seedTimeoutMs?: number }
  /** Aborting stops `start` with the signal's reason, as `abortMode` decides; teardown stays the caller's call. */
  signal?: AbortSignal
  /**
   * `race` (default) rejects the step in progress at once, so an interrupt during the connect leaves no browser to close
   * over CDP and teardown kills the tree. `after-connect` lets the launch and connect finish and checks the signal once
   * the process tree is tracked, so teardown can close the browser gracefully; later waits are never cut short, and
   * the caller checks the signal inside its own long waits. `qa:host` relies on `after-connect`.
   */
  abortMode?: 'race' | 'after-connect'
  /**
   * The environment that process discovery reads. On Linux it names the `qa:display` session whose processes may be
   * listed. Defaults to this process's environment; a caller that starts the display itself passes that session's.
   */
  processEnv?: NodeJS.ProcessEnv
  /** This CLI and its parent; never counted or killed. Defaults to the current process and its parent. */
  selfPids?: readonly number[]
}

/** The replay server that `open` started, and how the session reports and seeds it. */
interface OpenedReplay {
  server: ReplayServer
  info: AppSessionReplay
  seedTimeoutMs: number
}

export interface AppSessionTeardownReport extends TeardownReport {
  /** How long teardown waited for the launch's process group to exit; `null` when nothing of it was left. */
  runGroupExit: RunGroupExit | null
  /** Why the replay server did not close; it does not change `ok`, so each command judges it. */
  replayCloseError?: string
}

export interface AppSessionStartOptions<Stage extends SessionStage> {
  /** The launch writes its output to the run's `app.log`. */
  launch: Omit<LaunchOptions, 'repoRoot' | 'profileDir' | 'list' | 'logFile'>
  /**
   * The stage host to start on; it sets `AIRI_STAGE_HOST` over the launch env (see {@link stageHostEnv}). `desktop`
   * also saves the desktop stage setting and `stageRenderer` in the fresh profile the way the app saves them, so the run
   * needs a model. Omitted, the launch env alone decides the host.
   */
  stageHost?: StageHost
  /** The renderer of the model the run imports, saved for a `desktop` host; defaults to `mmd`. */
  stageRenderer?: 'mmd' | 'vrm' | 'live2d'
  /** The stage window to attach to; defaults to the stage window of `stageHost`, the classic one when that is omitted. */
  targetPattern?: RegExp
  /** Starts a `PageErrorCollector` over every window before onboarding. */
  collectPageErrors?: boolean
  /** Runs after the connect (and the collector) and before the replay seed and onboarding. */
  beforeOnboarding?: (connected: { stage: Stage, app: LaunchedApp, targetUrl: string }) => Promise<void>
  /** Defaults to `true`: marks onboarding complete in the fresh profile and reloads the stage. */
  onboarding?: boolean
  /**
   * Waits for the motion QA bridge; `step` names the wait in the error raised when the app exits during it. With
   * `anyState`, any answer to `state` counts and `initialState` stays `undefined`: for an app built from another commit,
   * whose state contract can differ from this one.
   */
  bridge?: { step: string, timeoutMs: number, anyState?: boolean }
}

export interface StartedAppSession<Stage extends SessionStage> {
  app: LaunchedApp
  stage: Stage
  browserUrl: string
  targetUrl: string
  bridge: MotionQaBridgeClient
  /** The bridge's first `state` answer; `undefined` when the start did not wait for the bridge or took any state. */
  initialState?: MotionQaState
}

/**
 * One rendered app run, from the busy check to teardown. `open` refuses a worktree that already runs an Electron
 * session, creates the run directory and a local profile, and starts the replay LLM when asked. `start` launches the
 * app, connects to the stage window, tracks the process tree, collects page errors, seeds the replay provider,
 * completes onboarding and waits for the bridge. `importModel` zips and imports a model, and `teardown` releases
 * everything again. The commands that use it own their flags, evidence files, report, `run.finish` and exit code.
 *
 * By default every step after the launch is raced against the abort signal (see `abortMode`). A failed
 * or aborted `start` leaves whatever it reached in place; the caller always calls `teardown`, which also works when
 * nothing was launched. Each instance starts once.
 */
export class AppSessionCore<Stage extends SessionStage> {
  private launched?: LaunchedApp
  private connected?: { stage: Stage, browserUrl: string, targetUrl: string }
  private ownedTree: OwnedProcess[] = []
  private errorCollector?: PageErrorCollector
  private bridgeClient?: MotionQaBridgeClient
  private started = false
  private readonly selfPids: readonly number[]
  private readonly interrupted: Promise<never>
  private readonly onAbort: () => void

  private constructor(private readonly options: AppSessionOpenOptions, private readonly deps: AppSessionDeps<Stage>, private readonly runHandle: RunHandle, private readonly openedReplay?: OpenedReplay) {
    this.selfPids = options.selfPids ?? [process.pid, process.ppid]
    let rejectInterrupted: (reason: unknown) => void = () => {}
    this.interrupted = new Promise<never>((_, reject) => {
      rejectInterrupted = reject
    })
    // A run can fail before it reaches the first raced step; the rejection must not surface as unhandled.
    void this.interrupted.catch(() => {})
    this.onAbort = () => rejectInterrupted(options.signal?.reason ?? new Error('interrupted'))
    options.signal?.addEventListener('abort', this.onAbort, { once: true })
    if (options.signal?.aborted)
      this.onAbort()
  }

  /**
   * Opens a rendered run: refuses a busy worktree with `WorktreeBusyError` and an aborted signal with its reason, then
   * creates the run directory and its local profile, and starts the replay LLM when `replay` is given. A step that
   * fails closes the server and removes the profile before the error is rethrown. Nothing is launched until `start`.
   * Without `deps` the session runs on the real launcher, CDP connection, process table, browser and git.
   */
  static async open(options: AppSessionOpenOptions): Promise<AppSessionCore<CdpClient>>
  static async open<Stage extends SessionStage>(options: AppSessionOpenOptions, deps: AppSessionDeps<Stage>): Promise<AppSessionCore<Stage>>
  static async open<Stage extends SessionStage>(options: AppSessionOpenOptions, deps?: AppSessionDeps<Stage>): Promise<AppSessionCore<Stage> | AppSessionCore<CdpClient>> {
    return deps ? await AppSessionCore.openWith(options, deps) : await AppSessionCore.openWith(options, defaultDeps(options.processEnv))
  }

  private static async openWith<Stage extends SessionStage>(options: AppSessionOpenOptions, deps: AppSessionDeps<Stage>): Promise<AppSessionCore<Stage>> {
    await refuseIfWorktreeBusy(options.repoRoot, deps.list, options.selfPids, options.processEnv)
    options.signal?.throwIfAborted()
    const run = createRun({ ...options.run, repoRoot: options.repoRoot, readGitState: deps.readGitState })
    let server: ReplayServer | undefined
    try {
      mkdirSync(run.profileDir, { recursive: true })
      let replay: OpenedReplay | undefined
      if (options.replay) {
        const { script } = options.replay
        server = new ReplayServer({ script, log: run.path('requests.jsonl') })
        const baseURL = await server.listen()
        replay = { server, info: { baseURL, source: script.source, entries: script.entries.length }, seedTimeoutMs: options.replay.seedTimeoutMs ?? 30_000 }
      }
      return new AppSessionCore(options, deps, run, replay)
    }
    catch (error) {
      await server?.close().catch(() => {})
      await removeWithRetries(run.profileDir)
      throw error
    }
  }

  /** The run directory; the command adds its evidence and calls `run.finish`. */
  get run(): RunHandle {
    return this.runHandle
  }

  /** The local Chromium profile the app runs on; teardown removes it. */
  get profileDir(): string {
    return this.runHandle.profileDir
  }

  /** The replay LLM that `open` started; `undefined` without one. */
  get replay(): AppSessionReplay | undefined {
    return this.openedReplay?.info
  }

  get app(): LaunchedApp | undefined {
    return this.launched
  }

  get stage(): Stage | undefined {
    return this.connected?.stage
  }

  get browserUrl(): string | undefined {
    return this.connected?.browserUrl
  }

  get tracked(): readonly OwnedProcess[] {
    return this.ownedTree
  }

  get collector(): PageErrorCollector | undefined {
    return this.errorCollector
  }

  /** Defined once onboarding is done (or skipped). */
  get bridge(): MotionQaBridgeClient | undefined {
    return this.bridgeClient
  }

  /** Races `work` against the abort signal; returns `work` unchanged under `after-connect`. */
  bounded<T>(work: Promise<T>): Promise<T> {
    return this.options.abortMode === 'after-connect' ? work : Promise.race([work, this.interrupted])
  }

  /** Races `work` against the abort signal, the app's exit, and its fatal startup error; `step` names it in the exit error. */
  whileRunning<T>(step: string, work: Promise<T>): Promise<T> {
    if (!this.launched)
      throw new Error(`No app is running for ${step}`)
    return this.bounded(failOnExit(this.launched, step, work))
  }

  async start(options: AppSessionStartOptions<Stage>): Promise<StartedAppSession<Stage>> {
    if (this.started)
      throw new Error('This app session was already started; create a new one for another launch')
    this.started = true
    this.options.signal?.throwIfAborted()
    if (options.stageHost === 'desktop')
      writeFileSync(join(this.profileDir, 'stage-config.json'), `${JSON.stringify({ experimental: true, activeRenderer: options.stageRenderer ?? 'mmd' })}\n`)
    const env = options.stageHost ? { ...options.launch.env, ...stageHostEnv(options.stageHost) } : options.launch.env
    const app = await this.deps.launch({ ...options.launch, logFile: this.runHandle.path('app.log'), env, repoRoot: this.options.repoRoot, profileDir: this.profileDir, list: this.deps.list })
    this.launched = app
    // Recorded before any wait, so the run names its root process even when the connect fails.
    this.runHandle.recordProcess({ rootPid: app.root.pid, created: app.root.created, commandLine: app.root.commandLine })
    const connected = await this.bounded(this.deps.connect(app, options.targetPattern ?? (options.stageHost === 'desktop' ? desktopStageTargetPattern : stageTargetPattern)))
    this.connected = connected
    this.ownedTree = trackTree(await this.bounded(this.deps.list()), app.root)
    if (this.options.abortMode === 'after-connect')
      this.options.signal?.throwIfAborted()
    if (options.collectPageErrors) {
      this.errorCollector = this.deps.createErrorCollector(app.port)
      await this.bounded(this.errorCollector.start())
    }
    if (options.beforeOnboarding)
      await this.bounded(options.beforeOnboarding({ stage: connected.stage, app, targetUrl: connected.targetUrl }))
    const replay = this.openedReplay
    if (replay) {
      await this.bounded(connected.stage.evaluate(writeClientSettingsExpression({ profile: buildSeedEntries(replay.info.baseURL) }), replay.seedTimeoutMs))
    }
    if (options.onboarding ?? true)
      await this.bounded(this.deps.completeOnboarding(connected.stage, app.port))
    const bridge = new MotionQaBridgeClient(connected.stage)
    this.bridgeClient = bridge
    let initialState: MotionQaState | undefined
    if (options.bridge?.anyState)
      await this.whileRunning(options.bridge.step, bridge.waitForBridgeAnswer({ timeoutMs: options.bridge.timeoutMs }))
    else if (options.bridge)
      initialState = await this.whileRunning(options.bridge.step, bridge.waitForBridge({ timeoutMs: options.bridge.timeoutMs }))
    return { app, stage: connected.stage, browserUrl: connected.browserUrl, targetUrl: connected.targetUrl, bridge, initialState }
  }

  /**
   * Imports `model` into the started session: a folder, or a `.pmx` or `.pmd` with the folder around it, is zipped into
   * the run's `model.zip` first (replacing an earlier one); any other file is imported as it is. The import fails as
   * soon as the app exits and is given 600 s.
   */
  async importModel(model: string, kind?: ModelKind): Promise<{ modelId: string }> {
    const stage = this.connected?.stage
    const bridge = this.bridgeClient
    if (!stage || !bridge)
      throw new Error('No started app session to import a model into')
    let input = model
    if (statSync(model).isDirectory() || ['.pmx', '.pmd'].includes(extname(model).toLowerCase())) {
      input = this.run.path('model.zip')
      rmSync(input, { force: true })
      const signal = this.options.abortMode === 'after-connect' ? undefined : this.options.signal
      await this.bounded(zipRig(statSync(model).isDirectory() ? model : dirname(model), input, signal))
    }
    return await this.whileRunning('model import', this.deps.importRig(stage, bridge, input, 600_000, kind))
  }

  /**
   * Stops the page-error collector, closes the browser over CDP, kills the owned process tree, and removes the profile
   * and the run's `model.zip` only when nothing of the run is left. It then waits until the launch's process group has exited or 30 s have passed, closes the stage connection,
   * and closes the replay server, even when the teardown throws. A command that launches several times relies on that
   * wait. A replay server that does not close is reported as `replayCloseError`. The report's `ok` is the caller's to judge.
   */
  async teardown(): Promise<AppSessionTeardownReport> {
    this.options.signal?.removeEventListener('abort', this.onAbort)
    const app = this.launched
    const browserUrl = this.connected?.browserUrl
    let report: TeardownReport
    let runGroupExit: RunGroupExit | null = null
    let replayCloseError: string | undefined
    try {
      await this.errorCollector?.stop()
      report = await teardownRun({ repoRoot: this.options.repoRoot, profileDir: this.profileDir, root: app?.root, tracked: this.ownedTree, selfPids: this.selfPids }, {
        list: this.deps.list,
        kill: this.deps.kill,
        closeBrowser: browserUrl ? () => this.deps.closeBrowser(browserUrl) : undefined,
        waitRootExit: app?.waitExit,
        removeDir: removeWithRetries,
        sleep: this.deps.sleep,
      }, { extraPaths: [this.runHandle.path('model.zip')] })
    }
    finally {
      try {
        if (app)
          runGroupExit = await waitForRunGroupExit(app.root.pid, { members: this.deps.groupMembers, sleep: this.deps.sleep })
        this.connected?.stage.close()
      }
      finally {
        try {
          await this.openedReplay?.server.close()
        }
        catch (error) {
          replayCloseError = errorMessageFrom(error) ?? 'the replay server did not close'
        }
      }
    }
    return { ...report, runGroupExit, ...(replayCloseError === undefined ? {} : { replayCloseError }) }
  }
}

/**
 * Removes a profile or file; Chromium can still hold a profile file for a moment after its process has exited. The
 * retries can wait 50 s, so they stay off the event loop, where they would hold back a caller's exit deadline.
 */
async function removeWithRetries(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
}
