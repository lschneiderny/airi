import type { MotionQaState } from '@proj-airi/stage-shared/motion-scenario'

import type { LiveProcess } from '../env/processes'
import type { LaunchedApp } from '../t3/launch'
import type { AppSessionDeps, AppSessionOpenOptions, SessionStage } from './app-session'

import { ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ReplayScript } from '../llm/script'
import { PageErrorCollector } from '../smoke/page-errors'
import { AppSessionCore, WorktreeBusyError } from './app-session'

const state: MotionQaState = { modelId: 'm', modelLoaded: true, driver: 'natural', cursorAttention: true, chatAttention: true, idleActivities: true, touchReactions: true, expressionEnabled: true, heldEmotions: true, naturalActive: true, hold: null, captureActive: false, head: { x: 100, y: 50, width: 80, height: 100 }, screen: { x: 0, y: 0, devicePixelRatio: 1 }, screenLean: true, placement: null, placementYawBias: 0, chat: null, host: null, foreground: null, desktopIdleSeconds: null, performanceMode: null, performance: null }

/** The worktree of the session: a temporary directory, so the run directory and the profile are real. */
let repoRoot: string

beforeEach(() => {
  repoRoot = mkdtempSync(join(tmpdir(), 'qa-session-'))
})

afterEach(() => {
  rmSync(repoRoot, { recursive: true, force: true })
})

/** Opens a session over the fakes; the git state and every process are fake, the filesystem is real. */
function open(world: { deps: AppSessionDeps<FakeStage> }, options: Partial<AppSessionOpenOptions> = {}): Promise<AppSessionCore<FakeStage>> {
  return AppSessionCore.open({ repoRoot, run: { tool: 'test', label: 'session' }, ...options }, world.deps)
}

/** A stage window whose bridge answers `state` once `ready` resolves; every evaluation is recorded in `steps`. */
class FakeStage implements SessionStage {
  closed = false
  readonly seeds: string[] = []
  constructor(private readonly steps: string[], private readonly ready: Promise<void>) {}

  async evaluate<T>(expression: string, timeoutMs?: number): Promise<T> {
    if (expression.includes('providers.configured')) {
      this.steps.push(`seed:${timeoutMs}`)
      this.seeds.push(expression)
    }
    if (!expression.includes('__airiMotionQa'))
      return undefined as T
    this.steps.push('bridge:poll')
    await this.ready
    return JSON.stringify({ ok: true, result: state }) as T
  }

  close() {
    this.closed = true
  }
}

class FakeCollector extends PageErrorCollector {
  constructor(private readonly steps: string[]) {
    super(0)
  }

  override async start(): Promise<void> {
    this.steps.push('collector:start')
  }

  override async stop(): Promise<void> {
    this.steps.push('collector:stop')
  }
}

/** A launched app with a controllable exit and a fake process table that loses the root once it is killed. */
function fakeWorld(options: { bridgeReady?: Promise<void>, onboarding?: () => Promise<void>, connecting?: () => Promise<void>, dyingGroupReads?: number } = {}) {
  const root: LiveProcess = { pid: 4242, parentPid: 1, created: 1, commandLine: `node pnpm.mjs --dir ${repoRoot} -F @proj-airi/stage-tamagotchi dev` }
  const electron: LiveProcess = { pid: 4243, parentPid: root.pid, created: 2, commandLine: `${repoRoot}/node_modules/electron/dist/electron .` }
  const steps: string[] = []
  let listing: LiveProcess[] = []
  let exit: (code: number) => void = () => {}
  const exited = new Promise<number | null>((resolveExit) => {
    exit = resolveExit
  })
  const app: LaunchedApp = {
    child: new ChildProcess(),
    root: { pid: root.pid, created: root.created, commandLine: root.commandLine },
    port: 9333,
    env: {},
    exited,
    waitExit: async () => false,
    fatal: new Promise<never>(() => {}),
  }
  const stage = new FakeStage(steps, options.bridgeReady ?? Promise.resolve())
  let groupReads = 0
  const deps: AppSessionDeps<FakeStage> = {
    list: async () => [...listing],
    kill: async (pid) => {
      steps.push(`kill:${pid}`)
      listing = listing.filter(entry => entry.pid !== pid && entry.parentPid !== pid)
      return { pid, invocation: `kill ${pid}`, exitCode: 0, output: '' }
    },
    sleep: async () => {},
    launch: async (launchOptions) => {
      steps.push(`launch:${launchOptions.script ?? 'dev'}`)
      listing = [root, electron]
      return app
    },
    connect: async (_app, pattern) => {
      steps.push(`connect:${pattern.source}`)
      await options.connecting?.()
      return { stage, browserUrl: 'ws://browser', targetUrl: 'http://localhost/?synced-leader=true#/' }
    },
    createErrorCollector: () => new FakeCollector(steps),
    completeOnboarding: async () => {
      steps.push('onboarding')
      await options.onboarding?.()
    },
    closeBrowser: async () => {
      steps.push('browser:close')
    },
    groupMembers: (rootPid) => {
      groupReads += 1
      const dying = groupReads <= (options.dyingGroupReads ?? 0)
      steps.push(`group:${dying ? 'dying' : 'gone'}`)
      return dying ? [{ pid: rootPid + 1, state: 'Z' }] : []
    },
    importRig: async (_stage, _bridge, zipPath, timeoutMs, kind) => {
      steps.push(`import:${basename(zipPath)}:${existsSync(zipPath)}:${timeoutMs}:${kind}`)
      return { modelId: 'imported' }
    },
    readGitState: () => ({ gitSha: 'abc123', dirty: false }),
  }
  return { steps, app, stage, deps, exit, root, electron }
}

describe('appSessionCore.open', () => {
  it('refuses a busy worktree before it creates a run directory or a profile, and never counts its own processes', async () => {
    const world = fakeWorld()
    const busy: LiveProcess = { pid: 900, parentPid: 1, created: 2, commandLine: `${repoRoot}/node_modules/electron/dist/electron .` }
    const deps = { ...world.deps, list: async () => [busy] }

    await expect(open({ deps }, { selfPids: [7] })).rejects.toThrow(WorktreeBusyError)
    expect(existsSync(join(repoRoot, '.temp'))).toBe(false)
    await expect(open({ deps }, { selfPids: [900] })).resolves.toBeInstanceOf(AppSessionCore)
  })

  it.each([
    ['inside a QA display session', { AIRI_QA_DISPLAY_SESSION: 'agent-2' }, (): string => 'pnpm qa:display down --name agent-2'],
    ['elsewhere', {}, (): string => `pnpm dev:top kill ${basename(repoRoot)} --yes\nStop a process whose parent has exited with: pnpm dev:top kill ${basename(repoRoot)} --orphans --yes`],
  ])('names each process and the cleanup of a busy worktree %s', async (_, processEnv, cleanup) => {
    const electron = `${repoRoot}/node_modules/electron/dist/electron .`
    const vite = `node ${repoRoot}/node_modules/electron-vite/bin/electron-vite.js dev`
    const deps = { ...fakeWorld().deps, list: async () => [{ pid: 900, parentPid: 1, commandLine: electron }, { pid: 901, parentPid: 1, commandLine: vite }, { pid: 902, parentPid: 1, commandLine: `tail -f ${repoRoot}/app.log` }] }

    const refusal: unknown = await open({ deps }, { processEnv }).catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(WorktreeBusyError)
    const { message } = refusal as WorktreeBusyError
    expect(message).toContain(`900 ${electron}`)
    expect(message).toContain(`901 ${vite}`)
    expect(message).not.toContain('902')
    expect(message).toContain(cleanup())
  })

  it('creates nothing when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort(new Error('interrupted'))

    await expect(open(fakeWorld(), { signal: controller.signal })).rejects.toThrow('interrupted')
    expect(existsSync(join(repoRoot, '.temp'))).toBe(false)
  })

  it('launches on a local profile, records the launch in the run, and removes the profile at teardown', async () => {
    const world = fakeWorld()
    const launch = vi.spyOn(world.deps, 'launch')
    const session = await open(world, { selfPids: [7] })

    expect(session.profileDir).toBe(join(repoRoot, '.temp', 'qa-profiles', basename(session.run.dir)))
    expect(existsSync(session.profileDir)).toBe(true)
    await session.start({ launch: {}, onboarding: false })
    expect(launch.mock.calls[0][0]).toMatchObject({ logFile: session.run.path('app.log'), profileDir: session.profileDir, repoRoot })
    const report = await session.teardown()
    expect(report.ok).toBe(true)
    expect(report.removed).toEqual([session.profileDir, session.run.path('model.zip')])
    expect(existsSync(session.profileDir)).toBe(false)
    expect(session.run.finish({ exitCode: 0, summary: 'test' })).toMatchObject({ gitSha: 'abc123', process: { rootPid: world.root.pid, commandLine: world.root.commandLine } })
  })

  it('starts a replay LLM, seeds it after the caller\'s preparation, and closes it at teardown', async () => {
    const world = fakeWorld()
    const script = new ReplayScript([{ content: 'hello', toolCalls: [] }], 'test script')
    const session = await open(world, { replay: { script, seedTimeoutMs: 1_234 } })
    const baseURL = session.replay?.baseURL ?? ''

    expect(session.replay).toEqual({ baseURL: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/v1\/$/), source: 'test script', entries: 1 })
    expect(existsSync(session.run.path('requests.jsonl'))).toBe(true)
    await session.start({ launch: {}, beforeOnboarding: async () => void world.steps.push('prepare'), bridge: { step: 'the bridge', timeoutMs: 1_000 } })
    expect(world.steps.slice(1)).toEqual([expect.stringMatching(/^connect:/), 'prepare', 'seed:1234', 'onboarding', 'bridge:poll'])
    expect(world.stage.seeds[0]).toContain(JSON.stringify(baseURL).slice(1, -1))
    const report = await session.teardown()
    expect(report.ok).toBe(true)
    expect(report.replayCloseError).toBeUndefined()
    await expect(fetch(`${baseURL}models`)).rejects.toThrow()
  })

  it('zips a model folder into the run\'s model.zip, imports it, and removes the zip at teardown', async () => {
    const world = fakeWorld()
    mkdirSync(join(repoRoot, 'model'))
    writeFileSync(join(repoRoot, 'model', 'model.pmx'), 'pmx')
    const session = await open(world)
    await session.start({ launch: {} })

    await expect(session.importModel(join(repoRoot, 'model', 'model.pmx'), 'mmd')).resolves.toEqual({ modelId: 'imported' })
    expect(world.steps.at(-1)).toBe('import:model.zip:true:600000:mmd')
    await session.teardown()
    expect(existsSync(session.run.path('model.zip'))).toBe(false)
  })
})

describe('appSessionCore.start', () => {
  it('launches, connects, tracks, collects, prepares, onboards and waits for the bridge, in that order', async () => {
    const world = fakeWorld()
    const session = await open(world, { selfPids: [7] })
    const started = await session.start({
      launch: { script: 'dev:xwayland' },
      collectPageErrors: true,
      beforeOnboarding: async ({ targetUrl }) => void world.steps.push(`prepare:${targetUrl}`),
      bridge: { step: 'the bridge', timeoutMs: 1_000 },
    })

    expect(world.steps).toEqual(['launch:dev:xwayland', expect.stringMatching(/^connect:/), 'collector:start', 'prepare:http://localhost/?synced-leader=true#/', 'onboarding', 'bridge:poll'])
    expect(started.initialState).toEqual(state)
    expect(session.tracked).toEqual([{ pid: world.electron.pid, created: world.electron.created, commandLine: world.electron.commandLine }])
    expect(session.collector).toBeInstanceOf(FakeCollector)
  })

  it('skips the optional steps it was not asked for', async () => {
    const world = fakeWorld()
    const session = await open(world)
    const started = await session.start({ launch: {}, onboarding: false })

    expect(world.steps).toEqual(['launch:dev', expect.stringMatching(/^connect:/)])
    expect(started.initialState).toBeUndefined()
    expect(session.collector).toBeUndefined()
    // The bridge client exists even without the wait, so a caller can still drive it.
    expect(started.bridge).toBeDefined()
  })

  it('starts on the classic window when asked, over whatever the launch env says', async () => {
    const world = fakeWorld()
    const launch = vi.spyOn(world.deps, 'launch')
    const session = await open(world)
    await session.start({ stageHost: 'window', launch: { env: { AIRI_STAGE_HOST: 'desktop', AIRI_PERF_RECORD: '1' } }, onboarding: false })

    expect(launch.mock.calls[0][0].env).toEqual({ AIRI_STAGE_HOST: 'window', AIRI_PERF_RECORD: '1' })
    expect(world.steps).toEqual(['launch:dev', 'connect:synced-leader=true[^#]*#\\/$'])
  })

  it('starts on the desktop stage by saving its setting in the profile, and attaches to the #/stage window', async () => {
    const world = fakeWorld()
    const launch = vi.spyOn(world.deps, 'launch')
    const session = await open(world)
    await session.start({ stageHost: 'desktop', launch: {}, onboarding: false })

    // An empty mode overrides nothing, so the saved setting decides and the platform gate still applies.
    expect(launch.mock.calls[0][0].env).toEqual({ AIRI_STAGE_HOST: '' })
    expect(JSON.parse(readFileSync(join(session.profileDir, 'stage-config.json'), 'utf8'))).toEqual({ experimental: true, activeRenderer: 'mmd' })
    expect(world.steps).toEqual(['launch:dev', 'connect:synced-leader=true[^#]*#\\/stage$'])
  })

  it('leaves the host to the launch env and an explicit target when no stage host is named', async () => {
    const world = fakeWorld()
    const launch = vi.spyOn(world.deps, 'launch')
    const session = await open(world)
    await session.start({ launch: { env: { AIRI_STAGE_HOST: '' } }, targetPattern: /custom$/, onboarding: false })

    expect(launch.mock.calls[0][0].env).toEqual({ AIRI_STAGE_HOST: '' })
    expect(world.steps).toEqual(['launch:dev', 'connect:custom$'])
  })

  it('refuses a second start while the first one owns the app', async () => {
    const session = await open(fakeWorld())
    await session.start({ launch: {} })
    await expect(session.start({ launch: {} })).rejects.toThrow('already started')
  })

  it('fails the bridge wait as soon as the app exits, and teardown still releases everything', async () => {
    const world = fakeWorld({ bridgeReady: new Promise(() => {}) })
    const session = await open(world)
    const starting = session.start({ launch: {}, collectPageErrors: true, bridge: { step: 'the seeded bridge', timeoutMs: 60_000 } })
    world.exit(1)

    await expect(starting).rejects.toThrow('The app exited (code 1) while waiting for the seeded bridge')
    const report = await session.teardown()
    expect(report.ok).toBe(true)
    expect(report.leftovers).toEqual([])
    expect(world.steps.slice(-4)).toEqual(['collector:stop', 'browser:close', `kill:${world.root.pid}`, 'group:gone'])
    expect(world.stage.closed).toBe(true)
  })

  it('waits in teardown until the run\'s process group has exited', async () => {
    const world = fakeWorld({ dyingGroupReads: 2 })
    const session = await open(world)
    await session.start({ launch: {} })

    const report = await session.teardown()

    expect(world.steps.slice(-3)).toEqual(['group:dying', 'group:dying', 'group:gone'])
    expect(report.runGroupExit).toEqual({ waitedMs: expect.any(Number), remaining: [] })
  })

  it('stops at the current step on abort and tears the partial session down', async () => {
    const controller = new AbortController()
    let reachedOnboarding: () => void = () => {}
    const atOnboarding = new Promise<void>((resolveReached) => {
      reachedOnboarding = resolveReached
    })
    const world = fakeWorld({ onboarding: () => {
      reachedOnboarding()
      return new Promise(() => {})
    } })
    const session = await open(world, { signal: controller.signal })
    const starting = session.start({ launch: {}, collectPageErrors: true, bridge: { step: 'the bridge', timeoutMs: 60_000 } })
    await atOnboarding
    controller.abort(new Error('interrupted'))

    await expect(starting).rejects.toThrow('interrupted')
    expect(world.steps).not.toContain('bridge:poll')
    expect(session.bridge).toBeUndefined()
    const report = await session.teardown()
    expect(report.ok).toBe(true)
    expect(world.steps.slice(-3)).toEqual(['browser:close', `kill:${world.root.pid}`, 'group:gone'])
  })

  it('does not launch when the signal is aborted after the run was opened', async () => {
    const world = fakeWorld()
    const controller = new AbortController()
    const session = await open(world, { signal: controller.signal })
    controller.abort(new Error('interrupted'))

    await expect(session.start({ launch: {} })).rejects.toThrow('interrupted')
    expect(world.steps).toEqual([])
    const report = await session.teardown()
    expect(report.browserClose.attempted).toBe(false)
    expect(report.ok).toBe(true)
    expect(world.steps).not.toContain('group:gone')
  })

  describe('interrupt while the stage connection is still being made', () => {
    function interruptDuringConnect() {
      const controller = new AbortController()
      let finishConnect: () => void = () => {}
      let reachedConnect: () => void = () => {}
      const atConnect = new Promise<void>((resolveReached) => {
        reachedConnect = resolveReached
      })
      const world = fakeWorld({ connecting: () => {
        reachedConnect()
        return new Promise<void>((resolveConnect) => {
          finishConnect = resolveConnect
        })
      } })
      return { controller, world, atConnect, finishConnect: () => finishConnect() }
    }

    it('after-connect lets the connect finish, so teardown closes the browser gracefully instead of only killing', async () => {
      const { controller, world, atConnect, finishConnect } = interruptDuringConnect()
      const session = await open(world, { signal: controller.signal, abortMode: 'after-connect' })
      const starting = session.start({ launch: {}, bridge: { step: 'the bridge', timeoutMs: 60_000 } })
      await atConnect
      controller.abort(new Error('interrupted'))
      finishConnect()

      await expect(starting).rejects.toThrow('interrupted')
      expect(world.steps).not.toContain('onboarding')
      const report = await session.teardown()
      expect(report.browserClose).toEqual({ attempted: true, ok: true, detail: 'Browser.close sent' })
      expect(world.steps.slice(-3)).toEqual(['browser:close', `kill:${world.root.pid}`, 'group:gone'])
    })

    it('race rejects at once and leaves no browser to close, as smoke and app always did', async () => {
      const { controller, world, atConnect } = interruptDuringConnect()
      const session = await open(world, { signal: controller.signal })
      const starting = session.start({ launch: {} })
      await atConnect
      controller.abort(new Error('interrupted'))

      await expect(starting).rejects.toThrow('interrupted')
      const report = await session.teardown()
      expect(report.browserClose.attempted).toBe(false)
      expect(world.steps).not.toContain('browser:close')
    })
  })
})
