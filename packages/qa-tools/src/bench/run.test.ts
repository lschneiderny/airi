import type { AppSessionDeps, SessionStage } from '../session/app-session'
import type { BenchModel, BenchOptions } from './run'

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AppSessionCore } from '../session/app-session'
import { BENCH_V1 } from './matrix'
import { runBench } from './run'

import * as hostQuiet from '../host-quiet/wait'

const calm = { load1: 0, cores: 8, externalCpuPct: 0, psiCpuSomeAvg10: 0 }
const mmdIdle = BENCH_V1.find(scenario => scenario.id === 'mmd-idle')!

let repoRoot: string
let deps: AppSessionDeps<SessionStage>

beforeEach(() => {
  repoRoot = mkdtempSync(join(tmpdir(), 'qa-bench-run-'))
  deps = {
    list: async () => [],
    kill: async pid => ({ pid, invocation: 'fake', exitCode: 0, output: '' }),
    sleep: async () => {},
    launch: async () => { throw new Error('launch stopped by the test') },
    connect: async () => { throw new Error('not reached') },
    createErrorCollector: () => { throw new Error('not reached') },
    completeOnboarding: async () => {},
    closeBrowser: async () => {},
    groupMembers: () => [],
    importRig: async () => { throw new Error('not reached') },
    readGitState: () => ({ gitSha: 'test', dirty: false }),
  }
  mkdirSync(join(repoRoot, 'model'))
  writeFileSync(join(repoRoot, 'model', 'model.pmx'), 'pmx')
  vi.spyOn(hostQuiet, 'waitForHostQuiet').mockResolvedValue({ quiet: true, waitedSeconds: 0, sample: calm })
  // A session over a launcher that fails at once: the bench reaches its outcome and teardown without an app.
  const open = AppSessionCore.open.bind(AppSessionCore)
  vi.spyOn(AppSessionCore, 'open').mockImplementation(options => open<SessionStage>(options, deps))
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(repoRoot, { recursive: true, force: true })
})

function benchOptions(): BenchOptions {
  const model: BenchModel = { kind: 'mmd', zipFrom: join(repoRoot, 'model'), fingerprint: 'test' }
  return {
    repoRoot,
    notAfter: null,
    out: join(repoRoot, '.temp', 'qa', 'bench'),
    launches: [{ scenario: mmdIdle, run: 1 }],
    models: new Map([[mmdIdle.model.env, model]]),
    historyPath: join(repoRoot, 'history', 'bench.jsonl'),
    selfPids: [],
    signal: new AbortController().signal,
    log: () => {},
  }
}

function profiles(): string[] {
  const dir = join(repoRoot, '.temp', 'qa-profiles')
  return existsSync(dir) ? readdirSync(dir) : []
}

describe('runBench launch directories', () => {
  it('records an idle launch that breaks in its own run directory', async () => {
    const options = benchOptions()

    const result = await runBench(options)

    expect(result.exitCode).toBe(1)
    expect(result.outcomes.map(outcome => outcome.error)).toEqual(['launch stopped by the test'])
    const summary = JSON.parse(readFileSync(join(options.out, 'mmd-idle-1', 'summary.json'), 'utf8')) as { error: string, teardownOk: boolean }
    expect(summary.error).toBe('launch stopped by the test')
    expect(summary.teardownOk).toBe(true)
    expect(profiles()).toEqual([])
  })

  it('leaves no profile behind when the host stays busy before the launch', async () => {
    vi.mocked(hostQuiet.waitForHostQuiet).mockResolvedValue({ quiet: false, waitedSeconds: 1800, sample: { ...calm, load1: 9 } })

    const result = await runBench(benchOptions())

    expect(result.exitCode).toBe(3)
    expect(result.outcomes).toEqual([])
    // A busy host is not the launch's fault, so a repeating caller must stop rather than replace it.
    expect(result.stop?.launchBroke).toBe(false)
    expect(profiles()).toEqual([])
  })

  it('stops with exit 2 when the worktree turns busy before a launch', async () => {
    deps.list = async () => [{ pid: 900, parentPid: 1, created: 1, commandLine: `${repoRoot}/node_modules/electron/dist/electron .` }]
    const options = benchOptions()

    const result = await runBench(options)

    expect(result).toMatchObject({ exitCode: 2, outcomes: [], stop: { launchBroke: false } })
    expect(existsSync(join(options.out, 'mmd-idle-1'))).toBe(false)
  })

  it('stops with exit 1 when a launch cannot open its run', async () => {
    deps.readGitState = () => {
      throw new Error('not a git repository')
    }

    const result = await runBench(benchOptions())

    expect(result).toMatchObject({ exitCode: 1, outcomes: [], stop: { launchBroke: true } })
    expect(profiles()).toEqual([])
  })

  it('stops without a replaceable launch when a hung mount leaves processes behind', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      deps.launch = () => new Promise(() => {})
      vi.spyOn(AppSessionCore.prototype, 'teardown').mockResolvedValue({ ok: false, leftovers: [{ pid: 900, commandLine: 'electron' }], refused: [], runGroupExit: null, browserClose: { attempted: true, ok: false, detail: 'test' }, rootExitedAfterBrowserClose: false, kills: [], profileRemoved: false, removed: [] })

      let settled = false
      const pending = runBench(benchOptions()).finally(() => {
        settled = true
      })
      // Zipping the rig is real file work, so the mount deadline starts at an unknown point; run the clock until it fires.
      await vi.waitFor(async () => {
        await vi.advanceTimersByTimeAsync(60_000)
        expect(settled).toBe(true)
      }, { timeout: 4000, interval: 0 })
      const result = await pending

      expect(result).toMatchObject({ exitCode: 3, outcomes: [], stop: { launchBroke: false } })
      expect(result.stop?.message).toContain('teardown did not finish cleanly')
    }
    finally {
      vi.useRealTimers()
    }
  })
})
