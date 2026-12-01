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
import { dirname, extname, join } from 'node:path'
import { setTimeout } from 'node:timers/promises'

import { errorMessageFrom } from '@moeru/std'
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

/** Throws `WorktreeBusyError` when this worktree already runs an Electron or stage-tamagotchi process. */
export async function refuseIfWorktreeBusy(repoRoot: string, list: ProcessLister = listLiveProcesses, selfPids: readonly number[] = [process.pid, process.ppid]): Promise<void> {
  if (findWorktreeAppProcesses(await list(), repoRoot, selfPids).length)
    throw new WorktreeBusyError('Refusing to launch while this worktree already has an Electron session')
}

/** Strings use VueUse's raw string serializer; objects and booleans use JSON. Only a disposable profile receives this. */
export function buildSeedEntries(baseURL: string, redact = false): Record<string, string> {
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
    [providerStorageKeys.configured]: JSON.stringify(providers),
    [providerStorageKeys.added]: JSON.stringify({ 'openai-compatible': true, 'openai-compatible-audio-speech': true }),
    [consciousnessStorageKeys.provider]: 'openai-compatible',
    [consciousnessStorageKeys.model]: replayModel,
    [consciousnessStorageKeys.customModel]: replayModel,
    [speechStorageKeys.provider]: 'openai-compatible-audio-speech',
    [speechStorageKeys.model]: speechModel,
    [speechStorageKeys.voice]: 'alloy',
    [speechStorageKeys.enabled]: 'true',
    [speechStorageKeys.ssml]: 'false',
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
  completeOnboarding: (stage: Stage) => Promise<void>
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
    completeOnboarding: stage => completeOnboarding(stage),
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
  /** See {@link AppSessionContext.abortMode}. */
  abortMode?: 'race' | 'after-connect'
  /** See {@link AppSessionContext.processEnv}. */
  processEnv?: NodeJS.ProcessEnv
  /** This CLI and its parent; never counted or killed. Defaults to the current process and its parent. */
  selfPids?: readonly number[]
}

/** What `open` owns besides the context: the run, and the replay server it started. */
interface OpenedRun {
  run: RunHandle
  replay?: { server: ReplayServer, info: AppSessionReplay, seedTimeoutMs: number }
}

export interface AppSessionTeardownReport extends TeardownReport {
  /** How long teardown waited for the launch's process group to exit; `null` when nothing of it was left. */
  runGroupExit: RunGroupExit | null
  /** Why the replay server did not close; it does not change `ok`, so each command judges it. */
  replayCloseError?: string
}

export interface AppSessionContext {
  repoRoot: string
  /** The profile the app runs on; teardown removes it once no run process is left. */
  profileDir: string
  /** This CLI and its parent; never counted or killed. Defaults to the current process and its parent. */
  selfPids?: readonly number[]
  /**
   * The environment that process discovery reads. On Linux it names the `qa:display` session whose processes may be
   * listed. Defaults to this process's environment; a caller that starts the display itself passes that session's.
   */
  processEnv?: NodeJS.ProcessEnv
  /** Aborting stops `start` with the signal's reason, as `abortMode` decides; teardown stays the caller's call. */
  signal?: AbortSignal
  /**
   * `race` (default) rejects the step in progress at once, so an interrupt during the connect leaves no browser to close
   * over CDP and teardown kills the tree. `after-connect` lets the launch and connect finish and checks the signal once
   * the process tree is tracked, so teardown can close the browser gracefully; later waits are never cut short, and
   * the caller checks the signal inside its own long waits. `qa:host` relies on `after-connect`.
   */
  abortMode?: 'race' | 'after-connect'
}

export interface AppSessionStartOptions<Stage extends SessionStage> {
  /** `logFile` defaults to the run's `app.log` for a session from `open`. */
  launch: Omit<LaunchOptions, 'repoRoot' | 'profileDir' | 'list' | 'logFile'> & { logFile?: string }
  /**
   * The stage host to start on; it sets `AIRI_STAGE_HOST` over the launch env (see {@link stageHostEnv}). `desktop`
   * also saves the Experimental 3D stage setting and the MMD renderer in the fresh profile the way the setting saves
   * them, so the run needs an MMD model. Omitted, the launch env alone decides the host.
   */
  stageHost?: StageHost
  /** The stage window to attach to; defaults to the stage window of `stageHost`, the classic one when that is omitted. */
  targetPattern?: RegExp
  /** Runs right after the launch, before any wait, so a run records its root process even when the connect fails. */
  onLaunched?: (app: LaunchedApp) => void
  /** Starts a `PageErrorCollector` over every window before onboarding. */
  collectPageErrors?: boolean
  /** Runs after the connect (and the collector) and before the replay seed and onboarding. */
  beforeOnboarding?: (connected: { stage: Stage, app: LaunchedApp, targetUrl: string }) => Promise<void>
  /** Defaults to `true`: marks onboarding complete in the fresh profile and reloads the stage. */
  onboarding?: boolean
  /** Waits for the motion QA bridge; `step` names the wait in the error raised when the app exits during it. */
  bridge?: { step: string, timeoutMs: number }
}

export interface StartedAppSession<Stage extends SessionStage> {
  app: LaunchedApp
  stage: Stage
  browserUrl: string
  targetUrl: string
  bridge: MotionQaBridgeClient
  /** The bridge's first `state` answer; `undefined` when the start did not wait for the bridge. */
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

  constructor(private readonly context: AppSessionContext, private readonly deps: AppSessionDeps<Stage>, private readonly opened?: OpenedRun) {
    this.selfPids = context.selfPids ?? [process.pid, process.ppid]
    let rejectInterrupted: (reason: unknown) => void = () => {}
    this.interrupted = new Promise<never>((_, reject) => {
      rejectInterrupted = reject
    })
    // A run can fail before it reaches the first raced step; the rejection must not surface as unhandled.
    void this.interrupted.catch(() => {})
    this.onAbort = () => rejectInterrupted(context.signal?.reason ?? new Error('interrupted'))
    context.signal?.addEventListener('abort', this.onAbort, { once: true })
    if (context.signal?.aborted)
      this.onAbort()
  }

  /** A session over the real launcher, CDP connection, process table and browser. */
  static create(context: AppSessionContext): AppSessionCore<CdpClient> {
    return new AppSessionCore<CdpClient>(context, defaultDeps(context.processEnv))
  }

  /**
   * Opens a rendered run: refuses a busy worktree with `WorktreeBusyError` and an aborted signal with its reason, then
   * creates the run directory and its local profile, and starts the replay LLM when `replay` is given. A step that
   * fails closes the server and removes the profile before the error is rethrown. Nothing is launched until `start`.
   */
  static async open(options: AppSessionOpenOptions): Promise<AppSessionCore<CdpClient>>
  static async open<Stage extends SessionStage>(options: AppSessionOpenOptions, deps: AppSessionDeps<Stage>): Promise<AppSessionCore<Stage>>
  static async open<Stage extends SessionStage>(options: AppSessionOpenOptions, deps?: AppSessionDeps<Stage>): Promise<AppSessionCore<Stage> | AppSessionCore<CdpClient>> {
    return deps ? await AppSessionCore.openWith(options, deps) : await AppSessionCore.openWith(options, defaultDeps(options.processEnv))
  }

  private static async openWith<Stage extends SessionStage>(options: AppSessionOpenOptions, deps: AppSessionDeps<Stage>): Promise<AppSessionCore<Stage>> {
    await refuseIfWorktreeBusy(options.repoRoot, deps.list, options.selfPids)
    options.signal?.throwIfAborted()
    const run = createRun({ ...options.run, repoRoot: options.repoRoot, readGitState: deps.readGitState })
    let server: ReplayServer | undefined
    try {
      mkdirSync(run.profileDir, { recursive: true })
      let replay: OpenedRun['replay']
      if (options.replay) {
        const { script } = options.replay
        server = new ReplayServer({ script, log: run.path('requests.jsonl') })
        const baseURL = await server.listen()
        replay = { server, info: { baseURL, source: script.source, entries: script.entries.length }, seedTimeoutMs: options.replay.seedTimeoutMs ?? 30_000 }
      }
      const context: AppSessionContext = { repoRoot: options.repoRoot, profileDir: run.profileDir, selfPids: options.selfPids, processEnv: options.processEnv, signal: options.signal, abortMode: options.abortMode }
      return new AppSessionCore(context, deps, { run, replay })
    }
    catch (error) {
      await server?.close().catch(() => {})
      removeWithRetries(run.profileDir)
      throw error
    }
  }

  /** The run directory of a session from `open`. */
  get run(): RunHandle {
    if (!this.opened)
      throw new Error('This app session was not opened with AppSessionCore.open')
    return this.opened.run
  }

  /** The local Chromium profile the app runs on; teardown removes it. */
  get profileDir(): string {
    return this.context.profileDir
  }

  /** The replay LLM that `open` started; `undefined` without one. */
  get replay(): AppSessionReplay | undefined {
    return this.opened?.replay?.info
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
    return this.context.abortMode === 'after-connect' ? work : Promise.race([work, this.interrupted])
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
    this.context.signal?.throwIfAborted()
    const logFile = this.opened ? this.opened.run.path('app.log') : options.launch.logFile
    if (logFile === undefined)
      throw new Error('A session that was not opened needs a launch logFile')
    if (options.stageHost === 'desktop')
      writeFileSync(join(this.context.profileDir, 'stage-config.json'), `${JSON.stringify({ experimental: true, activeRenderer: 'mmd' })}\n`)
    const env = options.stageHost ? { ...options.launch.env, ...stageHostEnv(options.stageHost) } : options.launch.env
    const app = await this.deps.launch({ ...options.launch, logFile, env, repoRoot: this.context.repoRoot, profileDir: this.context.profileDir, list: this.deps.list })
    this.launched = app
    this.opened?.run.recordProcess({ rootPid: app.root.pid, created: app.root.created, commandLine: app.root.commandLine })
    options.onLaunched?.(app)
    const connected = await this.bounded(this.deps.connect(app, options.targetPattern ?? (options.stageHost === 'desktop' ? desktopStageTargetPattern : stageTargetPattern)))
    this.connected = connected
    this.ownedTree = trackTree(await this.bounded(this.deps.list()), app.root)
    if (this.context.abortMode === 'after-connect')
      this.context.signal?.throwIfAborted()
    if (options.collectPageErrors) {
      this.errorCollector = this.deps.createErrorCollector(app.port)
      await this.bounded(this.errorCollector.start())
    }
    if (options.beforeOnboarding)
      await this.bounded(options.beforeOnboarding({ stage: connected.stage, app, targetUrl: connected.targetUrl }))
    const replay = this.opened?.replay
    if (replay) {
      await this.bounded(connected.stage.evaluate(`(() => {
        for (const [key, value] of Object.entries(${JSON.stringify(buildSeedEntries(replay.info.baseURL))}))
          localStorage.setItem(key, value)
      })()`, replay.seedTimeoutMs))
    }
    if (options.onboarding ?? true)
      await this.bounded(this.deps.completeOnboarding(connected.stage))
    const bridge = new MotionQaBridgeClient(connected.stage)
    this.bridgeClient = bridge
    const initialState = options.bridge
      ? await this.whileRunning(options.bridge.step, bridge.waitForBridge({ timeoutMs: options.bridge.timeoutMs }))
      : undefined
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
      await this.bounded(zipRig(statSync(model).isDirectory() ? model : dirname(model), input))
    }
    return await this.whileRunning('model import', this.deps.importRig(stage, bridge, input, 600_000, kind))
  }

  /**
   * Stops the page-error collector, closes the browser over CDP, kills the owned process tree, and removes the profile
   * (and, for a session from `open`, the run's `model.zip`; otherwise `extraPaths`) only when nothing of the run is
   * left. It then waits until the launch's process group has exited or 30 s have passed, closes the stage connection,
   * and closes the replay server, even when the teardown throws. A command that launches several times relies on that
   * wait. A replay server that does not close is reported as `replayCloseError`. The report's `ok` is the caller's to judge.
   */
  async teardown(options: { extraPaths?: readonly string[], removeDir?: (path: string) => void } = {}): Promise<AppSessionTeardownReport> {
    this.context.signal?.removeEventListener('abort', this.onAbort)
    await this.errorCollector?.stop()
    const app = this.launched
    const browserUrl = this.connected?.browserUrl
    const extraPaths = this.opened ? [this.opened.run.path('model.zip')] : options.extraPaths
    const removeDir = this.opened ? removeWithRetries : (options.removeDir ?? (path => rmSync(path, { recursive: true, force: true })))
    let report: TeardownReport
    let runGroupExit: RunGroupExit | null = null
    let replayCloseError: string | undefined
    try {
      report = await teardownRun({ repoRoot: this.context.repoRoot, profileDir: this.context.profileDir, root: app?.root, tracked: this.ownedTree, selfPids: this.selfPids }, {
        list: this.deps.list,
        kill: this.deps.kill,
        closeBrowser: browserUrl ? () => this.deps.closeBrowser(browserUrl) : undefined,
        waitRootExit: app?.waitExit,
        removeDir,
        sleep: this.deps.sleep,
      }, { extraPaths })
    }
    finally {
      if (app)
        runGroupExit = await waitForRunGroupExit(app.root.pid, { members: this.deps.groupMembers, sleep: this.deps.sleep })
      this.connected?.stage.close()
      try {
        await this.opened?.replay?.server.close()
      }
      catch (error) {
        replayCloseError = errorMessageFrom(error) ?? 'the replay server did not close'
      }
    }
    return { ...report, runGroupExit, ...(replayCloseError === undefined ? {} : { replayCloseError }) }
  }
}

/** Removes a profile or file; Chromium can still hold a profile file for a moment after its process has exited. */
function removeWithRetries(path: string): void {
  rmSync(path, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
}
