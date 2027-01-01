import type { CdpClient } from '@proj-airi/scenarios-stage-tamagotchi-electron/runtime/remote-debug'
import type { MotionQaDeleteAllDataResult, MotionQaEvent } from '@proj-airi/stage-shared/motion-scenario'

import type { RunHandle } from '../evidence/run'
import type { MotionQaBridgeClient } from '../t3/bridge-client'
import type { LaunchedApp } from '../t3/launch'
import type { TeardownReport } from '../t3/teardown'
import type { ModelKind, StageHost } from './app-session'

import process from 'node:process'

import { existsSync, readFileSync } from 'node:fs'
import { extname } from 'node:path'

import { errorMessageFrom } from '@moeru/std'

import { assertQaScriptDisplay } from '../../../../scripts/dev-tools/qa-display-guard'
import { sendMessage } from '../app/send'
import { TurnEvents } from '../app/turn'
import { loadScript, ReplayScript } from '../llm/script'
import { scanMainLog } from '../smoke/triage'
import { failOnExit } from '../t3/launch'
import { captureStagePng } from '../t3/screenshot'
import { AppSessionCore } from './app-session'
import { addExistingArtifacts } from './run-evidence'

export { type KwinPointerStep, playKwinPointer } from '../t3/pointer-kwin'
export { recordStage } from '../t3/screencast'
export { CdpClient, type DebugTarget, fetchJson } from '@proj-airi/scenarios-stage-tamagotchi-electron/runtime/remote-debug'

export type EventKind = MotionQaEvent['kind']

export interface StartOptions {
  model?: string
  kind?: ModelKind
  /** A `qa:llm` replay script. You can also queue replies with `script.append` or pass one to `send`. */
  script?: string
  /** Defaults to the classic window. The desktop stage needs a `model`. */
  stageHost?: StageHost
}

function modelKindOf(model: string, kind?: ModelKind): ModelKind {
  if (kind)
    return kind
  const extension = extname(model).toLowerCase()
  if (extension === '.vrm')
    return 'vrm'
  return ['.pmx', '.pmd'].includes(extension) ? 'mmd' : 'live2d'
}

interface Live {
  run: RunHandle
  core: AppSessionCore<CdpClient>
  app: LaunchedApp
  stage: CdpClient
  bridge: MotionQaBridgeClient
  script: ReplayScript
  releaseDisplay?: () => void
  shots: number
}

interface SessionLaunch {
  tool: string
  baseEnv?: NodeJS.ProcessEnv
  releaseDisplay?: () => void
}

/**
 * One disposable app with onboarding complete and a local replay server. The stage, debug port and
 * replay script are available after start resolves. Stop closes the connection and removes the profile.
 */
export class AppSession {
  private live?: Live
  private starting?: { controller: AbortController, done: Promise<unknown> }

  constructor(protected readonly repoRoot: string) {}

  get running(): boolean {
    return this.live !== undefined
  }

  get stage(): CdpClient {
    return this.require().stage
  }

  get debugPort(): number {
    return this.require().app.port
  }

  get script(): ReplayScript {
    return this.require().script
  }

  protected get bridge(): MotionQaBridgeClient {
    return this.require().bridge
  }

  private require(): Live {
    if (!this.live)
      throw new Error('No app is running. Call start() first.')
    return this.live
  }

  async start(options: StartOptions = {}) {
    if (this.live || this.starting)
      throw new Error('An app is already running in this session. Call stop() first.')
    if (options.stageHost === 'desktop' && !options.model)
      throw new Error('stageHost desktop needs a model')
    const controller = new AbortController()
    const done = this.launch(options, controller.signal)
    this.starting = { controller, done }
    try {
      return await done
    }
    finally {
      this.starting = undefined
    }
  }

  protected prepareLaunch(): SessionLaunch {
    assertQaScriptDisplay()
    return { tool: 'script' }
  }

  private async launch(options: StartOptions, signal: AbortSignal) {
    const script = options.script ? await loadScript({ script: options.script }, this.repoRoot) : new ReplayScript([], 'session replies')
    signal.throwIfAborted()
    const { tool, baseEnv, releaseDisplay } = this.prepareLaunch()
    let core: AppSessionCore<CdpClient> | undefined
    try {
      core = await AppSessionCore.open({ repoRoot: this.repoRoot, run: { tool, label: 'session' }, replay: { script }, processEnv: baseEnv, signal })
      const { run } = core
      const { app, stage, bridge } = await core.start({
        stageHost: options.stageHost ?? 'window',
        stageRenderer: options.model ? modelKindOf(options.model, options.kind) : 'mmd',
        launch: { baseEnv },
        collectPageErrors: true,
        bridge: { step: 'the bridge', timeoutMs: 300_000 },
      })
      const imported = options.model ? await core.importModel(options.model, modelKindOf(options.model, options.kind)) : null
      this.live = { run, core, app, stage, bridge, script, releaseDisplay, shots: 0 }
      return {
        runDir: run.dir,
        display: baseEnv?.AIRI_QA_DISPLAY ?? process.env.AIRI_QA_DISPLAY ?? null,
        windows: core.collector?.targets ?? [],
        imported,
        replay: { source: script.source, entries: script.entries.length },
      }
    }
    catch (error) {
      try {
        if (core)
          await this.teardown({ core, releaseDisplay }, errorMessageFrom(error) ?? 'unknown error')
        else
          releaseDisplay?.()
      }
      catch (cleanupError) {
        console.warn(`App session cleanup failed: ${errorMessageFrom(cleanupError) ?? 'unknown error'}`)
      }
      throw error
    }
  }

  async importModel(model: string, kind?: ModelKind) {
    const live = this.require()
    return await live.core.importModel(model, modelKindOf(model, kind))
  }

  async events(sinceSeq?: number) {
    return await this.bridge.call('events', sinceSeq === undefined ? {} : { sinceSeq }, 30_000)
  }

  /** Runs "Delete all data" in the stage window, host step included; `{ ok: false, error }` names the first failure. */
  async deleteAllData(): Promise<MotionQaDeleteAllDataResult> {
    const live = this.require()
    return await failOnExit(live.app, 'delete all data', live.bridge.call('deleteAllData', undefined, 60_000))
  }

  /** Sends one chat message through the real chat path and waits for the expected events of this turn. */
  async send(text: string, options: { reply?: string, expect: EventKind[], timeoutMs: number }) {
    const live = this.require()
    if (options.reply !== undefined)
      live.script.append({ content: options.reply, toolCalls: [] })
    else if (live.script.remaining === 0)
      throw new Error(`No scripted reply is left in ${live.script.source}. Pass \`reply\` with the assistant reply for this turn.`)
    const before = await this.events()
    const sinceSeq = before.lastSeq
    const startedAt = Date.now()
    const sendPath = await failOnExit(live.app, 'send', sendMessage({ port: live.app.port, bridge: live.bridge, text, timeoutMs: options.timeoutMs }))
    const turn = new TurnEvents(sinceSeq, [...new Set([...options.expect, 'turn' as const])])
    await turn.wait({
      // Give the final poll its full timeout so a slow response can still report missing events.
      poll: since => failOnExit(live.app, 'turn events', live.bridge.call('events', { sinceSeq: since }, 10_000)),
      deadline: startedAt + options.timeoutMs,
      pauseMs: 100,
    })
    return { ok: turn.missing.length === 0, sendPath, missing: turn.missing, durationMs: Date.now() - startedAt, events: turn.events }
  }

  async screenshot(): Promise<{ path: string, png: string }> {
    const live = this.require()
    const path = live.run.path(`stage-${String(++live.shots).padStart(3, '0')}.png`)
    await captureStagePng(live.stage, path)
    live.run.addArtifact(path.slice(live.run.dir.length + 1), 'screenshot')
    return { path, png: readFileSync(path).toString('base64') }
  }

  errors() {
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
    return await this.stage.evaluate(expression)
  }

  async stop(): Promise<TeardownReport | { stopped: false }> {
    // A disconnect can interrupt model import. Wait for launch to clean up before the caller exits.
    if (this.starting) {
      this.starting.controller.abort()
      await this.starting.done.catch(() => {})
    }
    const live = this.live
    if (!live)
      return { stopped: false }
    this.live = undefined
    return await this.teardown(live)
  }

  private async teardown({ core, releaseDisplay }: Pick<Live, 'core' | 'releaseDisplay'>, startError?: string): Promise<TeardownReport> {
    const { run } = core
    try {
      const teardown = await core.teardown()
      addExistingArtifacts(run, ['app.log', 'requests.jsonl'])
      const summary = teardown.ok ? 'App session stopped cleanly' : 'App session teardown left processes or files behind'
      run.finish(startError === undefined
        ? { exitCode: teardown.ok ? 0 : 1, summary }
        : { exitCode: 1, summary: `App session failed to start: ${startError}. ${summary}` })
      return teardown
    }
    finally {
      releaseDisplay?.()
    }
  }
}
