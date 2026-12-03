import type { CdpClient } from '@proj-airi/scenarios-stage-tamagotchi-electron/runtime/remote-debug'
import type { MotionQaDeleteAllDataResult, MotionQaEvent } from '@proj-airi/stage-shared/motion-scenario'

import type { RunHandle } from '../evidence/run'
import type { StageHost } from '../session/app-session'
import type { MotionQaBridgeClient } from '../t3/bridge-client'
import type { LaunchedApp } from '../t3/launch'
import type { TeardownReport } from '../t3/teardown'

import process from 'node:process'

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, extname } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import { qaDisplayPaths } from '../../../../scripts/dev-tools/qa-display-plan'
import { processAlive } from '../../../../scripts/dev-tools/verify-runs'
import { sendMessage } from '../app/send'
import { matchExpectations } from '../app/summary'
import { loadScript, ReplayScript } from '../llm/script'
import { AppSessionCore } from '../session/app-session'
import { scanMainLog } from '../smoke/triage'
import { failOnExit } from '../t3/launch'
import { captureStagePng } from '../t3/screenshot'

export type ModelKind = 'live2d' | 'mmd' | 'vrm'
export type EventKind = MotionQaEvent['kind']

export interface StartOptions {
  model?: string
  kind?: ModelKind
  /** A `qa:llm` replay script. Without one, each `send` must carry its own reply. */
  script?: string
  /** Defaults to the classic window. The desktop stage needs an MMD or a Live2D `model`. */
  stageHost?: StageHost
}

function modelKindOf(model: string, kind?: ModelKind): ModelKind {
  const extension = extname(model).toLowerCase()
  return kind ?? (extension === '.vrm' ? 'vrm' : ['.pmx', '.pmd'].includes(extension) ? 'mmd' : 'live2d')
}

interface Live {
  run: RunHandle
  /** The launched app, its stage connection, process tree and page errors; torn down on `stop`. */
  core: AppSessionCore<CdpClient>
  app: LaunchedApp
  stage: CdpClient
  bridge: MotionQaBridgeClient
  /** The replay script the session's LLM answers from; `send` appends a turn's reply to it. */
  script: ReplayScript
  /** The QA display session this session started, stopped again on `stop`. */
  display?: string
  shots: number
}

/**
 * The QA display a server process uses on Linux when it was not itself started inside one. Each server gets its own,
 * so a second server (another worktree or client) that fails to start or stops never takes down the first one's.
 */
export function mcpDisplayName(pid: number): string {
  return `mcp-${pid}`
}

/** The server pid an `mcpDisplayName` holds, or null for any other display name. */
function mcpDisplayPid(name: string): number | null {
  const match = /^mcp-(\d+)$/.exec(name)
  return match ? Number(match[1]) : null
}

/**
 * One live app for an agent: a fresh profile seeded with the replay LLM, onboarding completed, and the bridge
 * ready, on the classic window unless `stageHost` asks for the desktop stage. On Linux outside a QA display it stops the `mcp-<pid>` sessions of dead servers, starts this server's own, and launches the app there, so the
 * user's desktop stays undisturbed. The app runs until `stop`.
 */
/** The answer to `AppSession.widgetReaction`: the reaction text, or `fallback` when she gave none, or no response at all. */
export type WidgetReactionResult = { text: string | null, fallback: boolean, elapsedMs: number } | { timedOut: true, elapsedMs: number }

export class AppSession {
  private live?: Live
  private starting = false

  constructor(private readonly repoRoot: string) {}

  get running(): boolean {
    return this.live !== undefined
  }

  private require(): Live {
    if (!this.live)
      throw new Error('No app is running. Call airi_start first.')
    return this.live
  }

  async start(options: StartOptions): Promise<Record<string, unknown>> {
    if (this.live || this.starting)
      throw new Error('An app is already running in this server. Call airi_stop first.')
    if (options.stageHost === 'desktop' && (!options.model || modelKindOf(options.model, options.kind) === 'vrm'))
      throw new Error('stageHost desktop needs an MMD or a Live2D model')
    this.starting = true
    try {
      return await this.launch(options)
    }
    finally {
      this.starting = false
    }
  }

  /** The QA display this server starts on Linux outside one; none elsewhere. */
  private ownedDisplay(): string | undefined {
    return process.platform === 'linux' && !process.env.AIRI_QA_DISPLAY ? mcpDisplayName(process.pid) : undefined
  }

  /** The environment a client of `display` gets; `qa:display run` starts the session when needed. */
  private displayEnv(display: string | undefined): NodeJS.ProcessEnv | undefined {
    if (!display)
      return undefined
    const output = execFileSync('pnpm', ['--silent', '--dir', this.repoRoot, 'qa:display', 'run', '--name', display, '--', 'node', '-p', 'JSON.stringify(process.env)'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 })
    return JSON.parse(output.trim().split('\n').at(-1) ?? '{}') as NodeJS.ProcessEnv
  }

  private displayDown(display: string): void {
    execFileSync('pnpm', ['--silent', '--dir', this.repoRoot, 'qa:display', 'down', '--name', display], { stdio: 'ignore', timeout: 60_000 })
  }

  /**
   * Stops the displays that crashed servers left running: each `mcp-<pid>` session whose pid no live process holds.
   * A live server's display is never stopped. A pid that another process has taken since keeps its display until that
   * process exits. Best effort: a display that does not stop stays for the next start.
   */
  private reapDeadServerDisplays(): void {
    const runtimeDir = process.env.XDG_RUNTIME_DIR
    if (!runtimeDir)
      return
    let names: string[]
    try {
      names = readdirSync(dirname(qaDisplayPaths(mcpDisplayName(process.pid), runtimeDir).dir))
    }
    catch {
      return
    }
    for (const name of names) {
      const pid = mcpDisplayPid(name)
      if (pid === null || pid === process.pid || processAlive(pid))
        continue
      try {
        this.displayDown(name)
      }
      catch {}
    }
  }

  private async launch(options: StartOptions): Promise<Record<string, unknown>> {
    // Read before the display is taken, so a script that cannot be read leaves the display alone.
    const script = options.script ? await loadScript({ script: options.script }, this.repoRoot) : new ReplayScript([], 'airi_send replies')
    const display = this.ownedDisplay()
    if (display)
      this.reapDeadServerDisplays()
    let core: AppSessionCore<CdpClient> | undefined
    try {
      // Inside the try: `qa:display run` can start the session and still fail, which leaves it this server's to stop.
      const baseEnv = this.displayEnv(display)
      // On Linux the process table is read only inside a QA display session, so the busy check runs after the display
      // exists and with that session's environment.
      core = await AppSessionCore.open({ repoRoot: this.repoRoot, run: { tool: 'mcp', label: 'session' }, replay: { script }, processEnv: baseEnv })
      const { run } = core
      const { app, stage, bridge } = await core.start({
        stageHost: options.stageHost ?? 'window',
        stageRenderer: options.model && modelKindOf(options.model, options.kind) === 'live2d' ? 'live2d' : 'mmd',
        launch: { baseEnv },
        collectPageErrors: true,
        bridge: { step: 'the bridge', timeoutMs: 300_000 },
      })
      this.live = { run, core, app, stage, bridge, script, display, shots: 0 }
      let imported: unknown = null
      if (options.model)
        imported = await this.importModel(options.model, options.kind)
      return { runDir: run.dir, display: display ?? process.env.AIRI_QA_DISPLAY ?? null, windows: core.collector?.targets ?? [], imported, replay: { source: script.source, entries: script.entries.length } }
    }
    catch (error) {
      // A partial start still owns processes and the display; release them before reporting the error.
      if (!this.live && core) {
        await this.teardown({ core, display }).catch(() => {})
      }
      else if (!this.live && display) {
        try {
          this.displayDown(display)
        }
        catch {}
      }
      throw error
    }
  }

  async importModel(model: string, kind?: ModelKind): Promise<unknown> {
    const live = this.require()
    return await live.core.importModel(model, modelKindOf(model, kind))
  }

  async state(): Promise<unknown> {
    const live = this.require()
    return await live.bridge.call('state', undefined, 30_000)
  }

  /** Runs "Delete all data" in the stage window, host step included; `{ ok: false, error }` names the first failure. */
  async deleteAllData(): Promise<MotionQaDeleteAllDataResult> {
    const live = this.require()
    return await failOnExit(live.app, 'delete all data', live.bridge.call('deleteAllData', undefined, 60_000))
  }

  async events(sinceSeq?: number): Promise<unknown> {
    const live = this.require()
    return await live.bridge.call('events', sinceSeq === undefined ? {} : { sinceSeq }, 30_000)
  }

  /** Runs devtools "Evaluate now" in the leader window: one forced gate tick, answered with its decision or skip reason. */
  async evaluateVoice(): Promise<unknown> {
    const live = this.require()
    return await live.bridge.call('voiceEvaluate', undefined, 30_000)
  }

  /**
   * Posts one widget reaction request on the `airi-spark-notify-bridge` channel from a fresh channel object in the
   * stage window, as a widget window would, and awaits the `response` addressed to it. The leader's own channel
   * object is a different instance, so it receives the request even when the stage window is the leader. The fallback
   * text is empty, so an empty reaction means she declined, no mind was connected, or the deadline passed.
   */
  async widgetReaction(options: { headline: string, note?: string, timeoutMs?: number }): Promise<WidgetReactionResult> {
    const live = this.require()
    const timeoutMs = options.timeoutMs ?? 45_000
    const payload = { headline: options.headline, fallbackResponseText: '', ...(options.note !== undefined && { note: options.note }) }
    return await live.stage.evaluate<WidgetReactionResult>(`new Promise((resolve) => {
      const channel = new BroadcastChannel('airi-spark-notify-bridge')
      const requestId = 'qa-' + crypto.randomUUID()
      const fromInstanceId = 'qa-widget-' + crypto.randomUUID()
      const startedAt = performance.now()
      const finish = (result) => { clearTimeout(timer); channel.close(); resolve({ ...result, elapsedMs: Math.round(performance.now() - startedAt) }) }
      const timer = setTimeout(() => finish({ timedOut: true }), ${timeoutMs})
      channel.onmessage = ({ data }) => {
        if (data?.type !== 'response' || data.toInstanceId !== fromInstanceId || data.requestId !== requestId)
          return
        finish({ text: data.reaction || null, fallback: !data.reaction })
      }
      channel.postMessage({ type: 'request', requestId, fromInstanceId, payload: ${JSON.stringify(payload)} })
    })`, timeoutMs + 10_000)
  }

  /** Sends one chat message through the real chat path and waits for the expected events of this turn. */
  async send(text: string, options: { reply?: string, expect: EventKind[], timeoutMs: number }): Promise<Record<string, unknown>> {
    const live = this.require()
    if (options.reply !== undefined)
      live.script.append({ content: options.reply, toolCalls: [] })
    else if (live.script.remaining === 0)
      throw new Error(`No scripted reply is left in ${live.script.source}. Pass \`reply\` with the assistant reply for this turn.`)
    const before = await live.bridge.call('events', {}, 30_000)
    const sinceSeq = before.lastSeq
    const startedAt = Date.now()
    const sendPath = await failOnExit(live.app, 'send', sendMessage({ port: live.app.port, bridge: live.bridge, text, timeoutMs: options.timeoutMs }))
    const expected = [...new Set([...options.expect, 'turn' as const])]
    const events: MotionQaEvent[] = []
    let lastSeq = sinceSeq
    let pending = matchExpectations(events, expected, sinceSeq)
    while (pending.length && Date.now() - startedAt < options.timeoutMs) {
      const result = await failOnExit(live.app, 'turn events', live.bridge.call('events', { sinceSeq: lastSeq }, 10_000))
      events.push(...result.events)
      lastSeq = result.lastSeq
      pending = matchExpectations(events, expected, sinceSeq)
      if (pending.length)
        await sleep(100)
    }
    return { ok: pending.length === 0, sendPath, missing: pending, durationMs: Date.now() - startedAt, events }
  }

  async screenshot(): Promise<{ path: string, png: string }> {
    const live = this.require()
    const path = live.run.path(`stage-${String(++live.shots).padStart(3, '0')}.png`)
    await captureStagePng(live.stage, path)
    live.run.addArtifact(path.slice(live.run.dir.length + 1), 'screenshot')
    return { path, png: readFileSync(path).toString('base64') }
  }

  errors(): Record<string, unknown> {
    const live = this.require()
    const logFile = live.run.path('app.log')
    return {
      windows: live.core.collector?.targets ?? [],
      unwatchedWindows: live.core.collector?.attachErrors ?? [],
      page: live.core.collector?.errors ?? [],
      main: existsSync(logFile) ? scanMainLog(readFileSync(logFile, 'utf8')) : [],
    }
  }

  /** Evaluates an expression in the stage window and returns its JSON value. */
  async evaluate(expression: string): Promise<unknown> {
    const live = this.require()
    return await live.stage.evaluate(expression)
  }

  async stop(): Promise<TeardownReport | { stopped: false }> {
    const live = this.live
    if (!live)
      return { stopped: false }
    this.live = undefined
    return await this.teardown(live)
  }

  /** Tears the app down; a replay server that did not close is not a failed stop. */
  private async teardown(parts: Pick<Live, 'core' | 'display'>): Promise<TeardownReport> {
    const { run } = parts.core
    let teardown: TeardownReport
    try {
      teardown = await parts.core.teardown()
    }
    finally {
      if (parts.display)
        this.displayDown(parts.display)
    }
    for (const name of ['app.log', 'requests.jsonl']) {
      if (existsSync(run.path(name)))
        run.addArtifact(name, 'diagnostics')
    }
    run.finish({ exitCode: teardown.ok ? 0 : 1, summary: teardown.ok ? 'MCP session stopped cleanly' : 'MCP session teardown left processes or files behind' })
    return teardown
  }
}
