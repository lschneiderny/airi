import type { LiveProcess } from '../env/processes'
import type { HostLoad } from '../host-quiet/wait'
import type { AppSessionDeps } from '../session/app-session'
import type { LaunchedApp } from '../t3/launch'
import type { MeasuredStage, StageMeasureDeps } from './measure'
import type { StagePairsRecord } from './pairs-record'

import process from 'node:process'

import { ChildProcess, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { kwinWindowOrigin } from '@proj-airi/scenarios-stage-tamagotchi-electron/runtime/kwin-windows'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AppSessionCore } from '../session/app-session'
import { heavyweightProcesses, incompleteMeasurement, kwinCircleTable, measureAttached, measurePairs, topCpu } from './measure'

let scratch: string
let live: LiveProcess[]
let launched: number
let killed: number[]
let survivors: number[]
let deps: AppSessionDeps<MeasuredStage>
/** The host readings in order; the last one repeats. */
let readings: HostLoad[]
let measureDeps: StageMeasureDeps

/** Runs git in the scratch checkout, whose commit the records name. */
function git(...args: string[]): string {
  return execFileSync('git', ['-C', scratch, '-c', 'user.name=Example', '-c', 'user.email=user@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8' }).trim()
}

const calm: HostLoad = { load1: 0, cores: 8, externalCpuPct: 0, psiCpuSomeAvg10: 0 }
const busy: HostLoad = { load1: 9, cores: 8, externalCpuPct: 70, psiCpuSomeAvg10: 32 }

/** What the page collects over a finished measurement window. */
const finished = {
  snapshots: 600,
  loadedModelKey: 'vrm-a',
  modelKeys: ['vrm-a'],
  sawRunning: true,
  driver: 'natural',
  measurement: { state: 'done', fps: 60, frames: 3600, durationMs: 60_000, frameStageMs: { meanMs: 0.25, p95Ms: 0.5, maxMs: 1 }, stages: { 'vrm.motion': { meanMs: 0.2, p95Ms: 0.4, maxMs: 1 }, 'vrm.blink': { meanMs: 0.05, p95Ms: 0.2, maxMs: 0.3 } } },
  readbackMs: { max: 0.8, mean: 0.3, windows: 590 },
  rows: [[0, 'idle', 0, 0, 0]],
}

/** Makes every launch reach a stage page with a mounted model; `collect` answers each measurement window. */
function mountStage(collect: () => unknown = () => finished) {
  const stage: MeasuredStage = {
    evaluate: async <T>(expression: string) => (expression.includes('startMeasurement') ? collect() : { loadedModelKey: 'vrm-a', cx: 100, cy: 100, r: 10, origin: { x: 0, y: 0 }, width: 450, height: 600 }) as T,
    send: async () => ({}),
    close: () => {},
  }
  deps.connect = async () => ({ stage, browserUrl: 'ws://browser', targetUrl: 'http://localhost/#/' })
}

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'qa-measure-pairs-'))
  mkdirSync(join(scratch, 'profile'))
  git('init', '--quiet')
  git('commit', '--quiet', '--allow-empty', '-m', 'init')
  // Teardown's waits read the clock; the fake `sleep` advances it, so no test waits in real time.
  vi.useFakeTimers()
  live = []
  launched = 0
  killed = []
  survivors = []
  readings = [calm]
  deps = {
    list: async () => live,
    kill: async (pid) => {
      killed.push(pid)
      if (!survivors.includes(pid))
        live = live.filter(entry => entry.pid !== pid)
      return { pid, invocation: 'fake kill', exitCode: 0, output: '' }
    },
    sleep: async (ms) => {
      vi.setSystemTime(Date.now() + ms)
    },
    launch: async (options) => {
      launched += 1
      const pid = 800_000 + launched * 2
      const startedAt = Date.now()
      live = [
        { pid, parentPid: process.pid, created: startedAt, commandLine: `node pnpm.mjs --dir ${scratch} -F @proj-airi/stage-tamagotchi dev` },
        { pid: pid + 1, parentPid: pid, created: startedAt, commandLine: `${scratch}/node_modules/electron/dist/electron --user-data-dir=${options.profileDir}` },
      ]
      const app: LaunchedApp = {
        child: new ChildProcess(),
        root: { pid, created: startedAt, commandLine: live[0].commandLine },
        port: 9333,
        env: options.env ?? {},
        exited: new Promise(() => {}),
        waitExit: async () => true,
        fatal: new Promise<never>(() => {}),
      }
      return app
    },
    connect: async (app) => {
      // The dev root exits while its process-group descendant survives until teardown.
      live = live.filter(entry => entry.pid !== app.root.pid)
      throw new Error('fake dev root exited')
    },
    createErrorCollector: () => { throw new Error('not reached') },
    completeOnboarding: async () => { throw new Error('not reached') },
    closeBrowser: async () => {},
    groupMembers: () => [],
    importRig: async () => { throw new Error('not reached') },
    readGitState: () => ({ gitSha: 'test', dirty: false }),
  }
  measureDeps = {
    sampleHost: vi.fn(async () => readings.length > 1 ? readings.shift()! : readings[0]),
    connectStage: async () => { throw new Error('not reached') },
    connectAppCpu: async () => ({ readSeconds: async () => 0, close: () => {} }),
    heavyweight: async () => null,
    topCpu: async () => null,
    pointer: { locate: async () => null, circle: () => ({ method: 'kwin', moves: Promise.resolve(3000) }) },
    sleep: ms => deps.sleep(ms),
    listProcesses: async () => live,
    openSession: options => AppSessionCore.open(options, deps),
  }
})

afterEach(() => {
  live = []
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(scratch, { recursive: true, force: true })
})

function pairOptions() {
  return {
    repoRoot: scratch,
    profile: join(scratch, 'profile'),
    seconds: 1,
    settleSeconds: 0,
    attempts: 1,
    selfPids: [process.pid],
    log: () => {},
    onRun: () => {},
  }
}

/** The manifest of a launch under the repository's QA run directory. */
function manifest(runId: string | null | undefined) {
  return JSON.parse(readFileSync(join(scratch, '.temp', 'qa', runId!, 'run.json'), 'utf8')) as { result: { exitCode: number, summary: string }, artifacts: { path: string }[] }
}

describe('measurePairs launch lifecycle', () => {
  it('records each launch whose spawn throws as a failed run, and writes the source with a null model for --profile', async () => {
    const written: StagePairsRecord[] = []
    deps.launch = async () => {
      throw new Error('fake spawn failure')
    }

    const record = await measurePairs({ ...pairOptions(), pairs: 1, onRun: partial => written.push(partial) }, measureDeps)

    expect(record.failures.map(failure => failure.error)).toEqual(['fake spawn failure', 'fake spawn failure'])
    expect(written[0]).toMatchObject({ runs: [], source: { gitSha: git('rev-parse', 'HEAD'), model: null } })
  })

  it('tears each launch down, descendants included, so all three pairs launch', async () => {
    const record = await measurePairs({ ...pairOptions(), pairs: 3 }, measureDeps)

    expect(record.failures).toHaveLength(6)
    expect(launched).toBe(6)
    expect(killed).toEqual([800_003, 800_005, 800_007, 800_009, 800_011, 800_013])
  })

  it('waits for each run\'s process group to exit before the next launch', async () => {
    const calls = new Map<number, number>()
    deps.groupMembers = (rootPid) => {
      const seen = (calls.get(rootPid) ?? 0) + 1
      calls.set(rootPid, seen)
      return seen < 3 ? [{ pid: rootPid + 1, state: 'Z' }] : []
    }

    await measurePairs({ ...pairOptions(), pairs: 1 }, measureDeps)

    expect([...calls.values()]).toEqual([3, 3])
  })

  it('launches each run on a local copy of --profile with its stage host set, and removes the copy', async () => {
    writeFileSync(join(scratch, 'profile', 'Preferences'), '{}')
    const launches: { copied: boolean, env?: Record<string, string>, profileDir: string }[] = []
    const launch = deps.launch
    deps.launch = async (options) => {
      launches.push({ copied: existsSync(join(options.profileDir, 'Preferences')), env: options.env, profileDir: options.profileDir })
      return await launch(options)
    }

    await measurePairs({ ...pairOptions(), pairs: 1 }, measureDeps)

    expect(launches.map(entry => [entry.copied, entry.env?.AIRI_STAGE_HOST])).toEqual([[true, 'window'], [true, 'desktop']])
    expect(launches.every(entry => entry.profileDir.startsWith(join(scratch, '.temp', 'qa-profiles')) && !existsSync(entry.profileDir))).toBe(true)
  })

  it('with --model, starts each run on a fresh profile on its stage host, with the bridge for the import', async () => {
    const start = vi.spyOn(AppSessionCore.prototype, 'start')
    const { profile: _profile, ...rest } = pairOptions()
    writeFileSync(join(scratch, 'avatar.VRM'), 'abc')

    const record = await measurePairs({ ...rest, model: join(scratch, 'avatar.VRM'), pairs: 1 }, measureDeps)

    expect(record).toMatchObject({ profile: null, format: 'vrm' })
    // The digest is the published SHA-256 test vector for "abc".
    expect(record.source).toMatchObject({ gitSha: git('rev-parse', 'HEAD'), dirty: false, model: 'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' })
    expect(start.mock.calls.map(([options]) => [options.stageHost, options.stageRenderer, options.bridge !== undefined, options.onboarding])).toEqual([['window', 'vrm', true, undefined], ['desktop', 'vrm', true, undefined]])
  })

  it('ends after a teardown that left processes, without another launch', async () => {
    survivors = [800_003]
    const lines: string[] = []

    const record = await measurePairs({ ...pairOptions(), pairs: 1, log: line => lines.push(line) }, measureDeps)

    expect(launched).toBe(1)
    expect(record.stopped).toBe('teardown')
    expect(record.failures.map(failure => failure.error)).toEqual(['fake dev root exited'])
    expect(lines.join('\n')).toContain(`800003 ${scratch}/node_modules/electron/dist/electron`)
    expect(killed.every(pid => pid === 800_003)).toBe(true)
  })

  it('ends without a failure while the host stays busy before a launch', async () => {
    mountStage()
    measureDeps.sampleHost = async options => launched === 1 && !options?.appCpuSeconds ? busy : calm
    const lines: string[] = []

    const record = await measurePairs({ ...pairOptions(), pairs: 3, log: line => lines.push(line) }, measureDeps)

    expect(launched).toBe(1)
    expect(record).toMatchObject({ stopped: 'host busy', failures: [] })
    expect(record.runs).toHaveLength(1)
    expect(lines.at(-1)).toContain('load 9.00 on 8 cores')
  })

  it('writes a measured run before the teardown, and ends with it kept when the teardown throws', async () => {
    mountStage()
    const written: StagePairsRecord[] = []
    let runsAtTeardown: number | undefined
    deps.closeBrowser = async () => {
      runsAtTeardown = written.at(-1)?.runs.length
      deps.list = async () => {
        throw new Error('fake listing failure')
      }
    }
    // The session reads the listing through `deps` on every call, so the teardown meets the failure.
    measureDeps.openSession = options => AppSessionCore.open(options, { ...deps, list: () => deps.list() })

    const record = await measurePairs({ ...pairOptions(), pairs: 1, onRun: partial => written.push(structuredClone(partial)) }, measureDeps)

    expect(runsAtTeardown).toBe(1)
    expect(launched).toBe(1)
    expect(record).toMatchObject({ stopped: 'teardown', failures: [], runs: [{ mode: 'window', n: 1, valid: true }] })
    expect(written.at(-1)).toEqual(record)
  })
})

describe('measurePairs resume', () => {
  /** A three-run record: window 1 valid, desktop 1 failed, window 2 invalid, desktop 2 never launched. */
  async function interruptedRecord(change: Partial<Parameters<typeof measurePairs>[0]> = {}): Promise<StagePairsRecord> {
    mountStage()
    const measure = measureDeps.sampleHost
    const launch = deps.launch
    deps.launch = async (options) => {
      if (launched === 1) {
        launched += 1
        throw new Error('fake spawn failure')
      }
      return await launch(options)
    }
    // The second pair's window run is measured beside load, and then the host stays busy.
    measureDeps.sampleHost = async options => launched === 3 && (options?.intervalMs || !options?.appCpuSeconds) ? busy : calm
    const record = await measurePairs({ ...pairOptions(), pairs: 2, ...change } as Parameters<typeof measurePairs>[0], measureDeps)
    deps.launch = launch
    measureDeps.sampleHost = measure
    launched = 0
    return structuredClone(record)
  }

  const slots = (entries: { mode: string, n?: number }[]) => entries.map(entry => `${entry.mode} ${entry.n}`)

  it('keeps the valid runs, measures the rest in order and clears what they replace', async () => {
    const earlier = await interruptedRecord()
    expect(earlier).toMatchObject({ stopped: 'host busy', failures: [{ mode: 'desktop', n: 1 }], runs: [{ n: 1, valid: true }, { n: 2, valid: false }] })
    const measured: string[] = []

    const record = await measurePairs({ ...pairOptions(), pairs: 3, resume: earlier, log: line => measured.push(...line.match(/(?<=launching ).*/) ?? []) }, measureDeps)

    expect(measured).toEqual(['desktop pair 1', 'window pair 2', 'desktop pair 2', 'window pair 3', 'desktop pair 3'])
    expect(slots(record.runs).sort()).toEqual(['desktop 1', 'desktop 2', 'desktop 3', 'window 1', 'window 2', 'window 3'])
    expect(record.runs.every(entry => entry.valid)).toBe(true)
    expect(record).toMatchObject({ pairs: 3, stopped: null, failures: [] })
    expect(record.runs[0]).toEqual(earlier.runs[0])
  })

  it('refuses a record of another commit, window length, host or profile, and a lower pair count, before any launch', async () => {
    const earlier = await interruptedRecord()

    const resume = (record: StagePairsRecord, pairs = 2) => measurePairs({ ...pairOptions(), pairs, resume: record }, measureDeps)

    await expect(resume({ ...earlier, source: { ...earlier.source, gitSha: 'c0ffee' } })).rejects.toThrow('source.gitSha was "c0ffee"')
    await expect(resume({ ...earlier, source: { ...earlier.source, platform: 'aix' } })).rejects.toThrow('source.platform was "aix"')
    await expect(resume({ ...earlier, source: { ...earlier.source, dirty: true } })).rejects.toThrow('source.dirty was true, now false')
    await expect(resume({ ...earlier, seconds: 60 })).rejects.toThrow('seconds was 60, now 1')
    await expect(resume({ ...earlier, profile: '/home/user/other' })).rejects.toThrow('profile was "/home/user/other"')
    await expect(resume(earlier, 1)).rejects.toThrow('a record of 2 pairs with --pairs 1')
    expect(launched).toBe(0)
  })

  it('refuses another model of the same format, by its content', async () => {
    const model = join(scratch, 'avatar.vrm')
    writeFileSync(model, 'one')
    deps.importRig = async () => ({ modelId: 'imported' })
    readings = [busy]
    const { profile: _profile, ...rest } = pairOptions()
    const earlier = await measurePairs({ ...rest, model, pairs: 1 }, measureDeps)
    writeFileSync(model, 'two')

    await expect(measurePairs({ ...rest, model, pairs: 1, resume: earlier }, measureDeps)).rejects.toThrow('source.model was "sha256:')
  })

  it('resumes a --profile collection that stopped before its first launch', async () => {
    readings = [busy]
    const earlier = await measurePairs({ ...pairOptions(), pairs: 1 }, measureDeps)
    expect(earlier).toMatchObject({ stopped: 'host busy', runs: [], failures: [], source: { model: null } })
    readings = [calm]
    mountStage()

    const record = await measurePairs({ ...pairOptions(), pairs: 1, resume: earlier }, measureDeps)

    expect(record.runs.map(entry => entry.source.model)).toEqual(['key:vrm-a', 'key:vrm-a'])
  })
})

describe('measurePairs run folders', () => {
  it('keeps each launch\'s folder with its app log and its outcome, and names it in the record without a path', async () => {
    mountStage()
    const launch = deps.launch
    deps.launch = async (options) => {
      writeFileSync(options.logFile, 'app output')
      if (launched === 1)
        throw new Error('fake spawn failure')
      return await launch(options)
    }

    const record = await measurePairs({ ...pairOptions(), pairs: 1 }, measureDeps)

    const [measured] = record.runs
    const [failed] = record.failures
    expect(measured.result).toMatchObject({ p95StageMs: expect.closeTo(0.6), p95FrameStageMs: 0.5 })
    expect(measured.detail.frameStageMs).toEqual({ meanMs: 0.25, p95Ms: 0.5, maxMs: 1 })
    expect(measured.runId).toMatch(/-stage-pair-window-1$/)
    expect(failed.runId).toMatch(/-stage-pair-desktop-1$/)
    expect(manifest(measured.runId)).toMatchObject({ result: { exitCode: 0 }, artifacts: [{ path: 'app.log' }] })
    expect(manifest(failed.runId)).toMatchObject({ result: { exitCode: 1, summary: 'fake spawn failure' }, artifacts: [{ path: 'app.log' }] })
    expect(readdirSync(join(scratch, '.temp', 'qa-profiles'))).toEqual([])
  })
})

describe('measurePairs calm host after the launch', () => {
  /** Runs one pair on a mounted stage and returns its record. */
  const measureOnePair = () => measurePairs({ ...pairOptions(), pairs: 1 }, measureDeps)

  it('measures at a load of 5 on 16 cores', async () => {
    mountStage()
    readings = [{ ...calm, load1: 5, cores: 16 }]

    const record = await measureOnePair()

    expect(record.failures).toEqual([])
    expect(record.runs.map(entry => [entry.mode, entry.valid])).toEqual([['window', true], ['desktop', true]])
  })

  it('leaves the launched app\'s own CPU out of the reading', async () => {
    mountStage()
    // The running app alone keeps the machine 60% busy.
    measureDeps.sampleHost = async options => ({ ...calm, externalCpuPct: live.length > 0 && !options?.appCpuSeconds ? 60 : 5 })

    expect((await measureOnePair()).runs).toHaveLength(2)
  })

  it('waits for the host to calm down, and gives up after 300 s with the reading', async () => {
    mountStage()
    // Calm before each launch, busy three times after the first and always after the second.
    let busyReadings = 3
    measureDeps.sampleHost = async options => options?.appCpuSeconds && (launched === 2 || busyReadings-- > 0) ? busy : calm

    const record = await measureOnePair()

    expect(record.runs.map(entry => entry.mode)).toEqual(['window'])
    expect(record.failures).toEqual([expect.objectContaining({ mode: 'desktop', n: 1, error: 'the host stayed busy for 300 s after the launch (load 9.00 on 8 cores, CPU PSI some avg10 32.0, machine CPU 70% busy)' })])
  })

  it('does not measure beside a heavyweight check on macOS', async () => {
    mountStage()
    measureDeps.heavyweight = async () => '42 vitest'

    const record = await measureOnePair()

    expect(record.runs).toEqual([])
    expect(record.failures[0].error).toContain('running: 42 vitest')
  })
})

describe('measurePairs load during a window', () => {
  /** Answers one contended reading in each of the first `count` windows, and a calm one otherwise. */
  function contendWindows(count: number) {
    let windows = 0
    measureDeps.sampleHost = async options => options?.intervalMs === 5_000 && windows++ < count ? busy : calm
  }

  it('repeats an attempt with a contended reading where no process names are read, and stores its readings', async () => {
    mountStage()
    contendWindows(1)

    const record = await measurePairs({ ...pairOptions(), attempts: 2, pairs: 1 }, measureDeps)

    const [windowRun] = record.runs
    expect(windowRun.valid).toBe(true)
    expect(windowRun.discarded.map(attempt => [attempt.verdict, attempt.heavyweightHits])).toEqual([['INVALID-CONCURRENT-LOAD', 0]])
    expect(windowRun.discarded[0].host[0]).toMatchObject({ ...busy, contended: true })
    expect(windowRun.load.host[0]).toMatchObject({ ...calm, contended: false })
  })

  it('keeps the last attempt as an invalid run when every attempt was contended', async () => {
    mountStage()
    contendWindows(Number.POSITIVE_INFINITY)

    const record = await measurePairs({ ...pairOptions(), attempts: 2, pairs: 1 }, measureDeps)

    expect(record.runs.map(entry => [entry.valid, entry.discarded.length])).toEqual([[false, 1], [false, 1]])
  })
})

describe('measurePairs window end', () => {
  /** Ends each window `lastMs` into its second reading; that reading comes back busy, the first one calm. */
  async function endMidReading(lastMs: number) {
    // The first reading of a window starts before the page collects, so it opens the window.
    let collecting: { result: Promise<typeof finished>, finish: () => void } | null = null
    mountStage(() => collecting?.result)
    measureDeps.sampleHost = async (options) => {
      if (options?.intervalMs !== 5_000)
        return calm
      if (!collecting) {
        let finish = () => {}
        const result = new Promise<typeof finished>((resolve) => {
          finish = () => resolve(finished)
        })
        collecting = { result, finish }
        vi.setSystemTime(Date.now() + 5_000)
        return calm
      }
      const { endEarly } = options
      if (!endEarly || endEarly.aborted)
        throw new Error('a reading started after the window had ended, or cannot end with it')
      const ended = new Promise<void>(resolve => endEarly.addEventListener('abort', () => resolve(), { once: true }))
      vi.setSystemTime(Date.now() + lastMs)
      collecting.finish()
      await ended
      collecting = null
      return busy
    }
    return await measurePairs({ ...pairOptions(), pairs: 1 }, measureDeps)
  }

  it('ends the reading in progress with the window and judges it', async () => {
    const [windowRun] = (await endMidReading(2_000)).runs

    expect(windowRun.load.host.map(reading => [reading.t, reading.contended])).toEqual([[5, false], [7, true]])
    expect(windowRun.valid).toBe(false)
  })

  it('drops a last reading shorter than 1 s', async () => {
    const [windowRun] = (await endMidReading(900)).runs

    expect(windowRun.load.host.map(reading => [reading.t, reading.contended])).toEqual([[5, false]])
    expect(windowRun.valid).toBe(true)
  })
})

describe('measurePairs incomplete attempts', () => {
  it('repeats an attempt without a hit-test readback and keeps it in discarded with its reason', async () => {
    let windows = 0
    mountStage(() => windows++ === 0 ? { ...finished, readbackMs: null } : finished)

    const record = await measurePairs({ ...pairOptions(), attempts: 2, pairs: 1 }, measureDeps)

    expect(record.runs[0].valid).toBe(true)
    expect(record.runs[0].discarded).toEqual([expect.objectContaining({ verdict: 'INCOMPLETE', reason: 'no hit-test readback after 3000 kwin pointer moves; is the pointer circle over her?' })])
  })

  it('repeats an attempt whose pointer playback failed', async () => {
    mountStage()
    const moves = [Promise.reject(new Error('fake playback failure')), Promise.resolve(3000), Promise.resolve(3000)]
    moves[0].catch(() => {})
    measureDeps.pointer.circle = () => ({ method: 'kwin', moves: moves.shift()! })

    const record = await measurePairs({ ...pairOptions(), attempts: 2, pairs: 1 }, measureDeps)

    expect(record.runs[0].discarded).toEqual([expect.objectContaining({ verdict: 'INCOMPLETE', reason: 'the pointer did not play: fake playback failure' })])
  })

  it('fails the launch when the attempts run out', async () => {
    mountStage(() => ({ ...finished, readbackMs: null }))

    const record = await measurePairs({ ...pairOptions(), attempts: 2, pairs: 1 }, measureDeps)

    expect(record.runs).toEqual([])
    expect(record.failures[0].error).toContain('the window measurement is incomplete: no hit-test readback')
  })
})

describe('measurePairs busy worktree', () => {
  it('refuses before the first host wait while the worktree already runs an Electron session', async () => {
    live = [{ pid: 900, parentPid: 1, created: 1, commandLine: `${scratch}/node_modules/electron/dist/electron .` }]

    await expect(measurePairs({ ...pairOptions(), pairs: 1 }, measureDeps)).rejects.toThrow('already runs the app')
    expect(measureDeps.sampleHost).not.toHaveBeenCalled()
    expect(launched).toBe(0)
    expect(killed).toEqual([])
  })
})

describe('measurePairs record writes', () => {
  it('tears the app down and finishes its run folder when the record cannot be written', async () => {
    mountStage()
    let runId: string | null | undefined

    await expect(measurePairs({ ...pairOptions(), pairs: 1, onRun: (partial) => {
      runId = partial.runs[0].runId
      throw new Error('fake full disk')
    } }, measureDeps)).rejects.toThrow('fake full disk')

    expect(launched).toBe(1)
    expect(live).toEqual([])
    expect(manifest(runId)).toMatchObject({ result: { exitCode: 0, summary: 'measured' } })
  })
})

describe('measureAttached interruption', () => {
  it('gives no record when the signal comes during the last host reading', async () => {
    const interrupt = new AbortController()
    let read: (load: HostLoad) => void = () => {}
    measureDeps.connectStage = async () => ({
      client: {
        evaluate: async <T>(expression: string) => {
          if (!expression.includes('startMeasurement'))
            return { loadedModelKey: 'vrm-a', cx: 100, cy: 100, r: 10, origin: { x: 0, y: 0 }, width: 450, height: 600 } as T
          setImmediate(() => {
            interrupt.abort(new Error('interrupted'))
            read(calm)
          })
          return finished as T
        },
        send: async () => ({}),
        close: () => {},
      },
      url: 'http://localhost/#/',
    })
    measureDeps.sampleHost = options => options?.intervalMs
      ? new Promise((resolve) => {
          read = resolve
        })
      : Promise.resolve(calm)
    vi.useRealTimers()

    await expect(measureAttached({ repoRoot: scratch, port: 9, mode: 'window', seconds: 1, attempts: 1, log: () => {}, signal: interrupt.signal }, measureDeps)).rejects.toThrow('interrupted')
  })
})

describe('measurePairs interruption', () => {
  let interrupt: AbortController
  let written: StagePairsRecord[]
  /** Runs one pair that `interrupt` can end, and keeps every record it writes. */
  const measureInterruptibly = (lines: string[] = []) => measurePairs({ ...pairOptions(), pairs: 1, signal: interrupt.signal, log: line => lines.push(line), onRun: partial => written.push(structuredClone(partial)) }, measureDeps)

  beforeEach(() => {
    interrupt = new AbortController()
    written = []
    // The exit deadline is a real wait here; every other wait still advances the clock at once.
    measureDeps.sleep = async ms => await (ms === 45_000 ? new Promise<void>(() => {}) : deps.sleep(ms))
  })

  it('ends the host wait before a launch and writes the record', async () => {
    measureDeps.sampleHost = async () => {
      interrupt.abort(new Error('interrupted'))
      return await new Promise<HostLoad>(() => {})
    }

    await measureInterruptibly()

    expect(written.at(-1)).toMatchObject({ stopped: 'signal', runs: [], failures: [], source: { model: null } })
    expect(launched).toBe(0)
  })

  it('ends a measurement window, writes the record, stops the pointer and then tears the app down', async () => {
    let pointer: AbortSignal | undefined
    measureDeps.pointer.circle = (_circle, _seconds, signal) => {
      pointer = signal
      return { method: 'kwin', moves: new Promise(() => {}) }
    }
    mountStage(() => {
      interrupt.abort(new Error('interrupted'))
      return new Promise(() => {})
    })
    let writtenAtTeardown: StagePairsRecord | undefined
    deps.closeBrowser = async () => {
      writtenAtTeardown = written.at(-1)
    }

    const record = await measureInterruptibly()

    expect(writtenAtTeardown).toMatchObject({ stopped: 'signal', runs: [], failures: [] })
    expect(record.stopped).toBe('signal')
    expect(pointer?.aborted).toBe(true)
    expect(launched).toBe(1)
    expect(live).toEqual([])
  })

  it('keeps a run whose teardown the signal interrupts', async () => {
    mountStage()
    deps.closeBrowser = async () => {
      interrupt.abort(new Error('interrupted'))
    }

    const record = await measureInterruptibly()

    expect(record).toMatchObject({ stopped: 'signal', failures: [], runs: [{ mode: 'window', valid: true }] })
    expect(launched).toBe(1)
  })

  it('gives up a teardown at the deadline and logs the processes still present', async () => {
    let passDeadline = () => {}
    measureDeps.sleep = async ms => await (ms === 45_000
      ? new Promise<void>((resolve) => {
          passDeadline = resolve
        })
      : deps.sleep(ms))
    mountStage(() => {
      interrupt.abort(new Error('interrupted'))
      return new Promise(() => {})
    })
    deps.closeBrowser = () => {
      passDeadline()
      return new Promise(() => {})
    }
    const lines: string[] = []

    const record = await measureInterruptibly(lines)

    expect(record.stopped).toBe('signal')
    expect(written.at(-1)).toEqual(record)
    expect(lines.join('\n')).toContain(`800003 ${scratch}/node_modules/electron/dist/electron`)
  })
})

describe('quiet-machine host probes', () => {
  it('never reads the host process table on Linux or Windows', async () => {
    const exec = vi.fn(async () => '12.0 Xorg\n')
    for (const os of ['linux', 'win32'] as const) {
      expect(await heavyweightProcesses(os, exec)).toBeNull()
      expect(await topCpu(os, exec)).toBeNull()
    }
    expect(exec).not.toHaveBeenCalled()
  })

  it('keeps the macOS pgrep and ps probes', async () => {
    const exec = vi.fn(async (command: string) => command === 'pgrep' ? '42 vitest\n' : '1.0 a\n9.5 b\n')
    expect(await heavyweightProcesses('darwin', exec)).toBe('42 vitest')
    expect(await topCpu('darwin', exec)).toEqual(['9.5 b', '1.0 a'])
    expect(exec.mock.calls.map(([command]) => command)).toEqual(['pgrep', 'ps'])
  })
})

describe('incomplete stage measurements', () => {
  const kwin = { method: 'kwin' as const, moves: 3000 }

  it('accepts a finished run of the mounted model with frames, stages and readback', () => {
    expect(incompleteMeasurement(finished, 'vrm-a', kwin)).toBeNull()
  })

  it.each([
    ['no measurement', { measurement: null }, 'no measurement arrived'],
    ['a rig switch', { modelKeys: ['vrm-a', 'mmd-b'] }, 'the model changed during the measurement (vrm-a -> mmd-b)'],
    ['an unloaded model', { modelKeys: ['vrm-a', null] }, 'the model changed during the measurement (vrm-a -> none)'],
    ['a finished measurement left from an earlier run', { sawRunning: false }, 'not this run\'s'],
    ['a publisher that stopped mid-run', { measurement: { ...finished.measurement, state: 'running' } }, 'did not finish (state running)'],
    ['no frames', { measurement: { ...finished.measurement, frames: 0 } }, 'holds no frames'],
    ['no stages', { measurement: { ...finished.measurement, stages: {} } }, 'holds no timed stages'],
    ['no per-frame stage total', { measurement: { ...finished.measurement, frameStageMs: undefined } }, 'holds no per-frame stage total'],
    ['no readback', { readbackMs: null }, 'no hit-test readback after 3000 kwin pointer moves'],
  ])('rejects %s', (_, change, reason) => {
    expect(incompleteMeasurement({ ...finished, ...change }, 'vrm-a', kwin)).toContain(reason)
  })

  it('names CDP moves as the reason a run has no readback', () => {
    expect(incompleteMeasurement({ ...finished, readbackMs: null }, 'vrm-a', { method: 'cdp', moves: 1200 })).toContain('CDP pointer moves never reach the hit test')
  })
})

describe('qA display pointer circle', () => {
  const window = (x: number, width: number, minimized = false) => ({ minimized, client: { x, y: 40, width, height: 600 } })

  it('places the circle at the client area of the one shown window with the page size', () => {
    expect(kwinWindowOrigin([window(0, 1000), window(300, 450), window(900, 450, true)], { width: 450, height: 600 })).toEqual({ x: 300, y: 40 })
  })

  it('refuses to guess between windows or without one', () => {
    expect(() => kwinWindowOrigin([window(0, 450), window(900, 450)], { width: 450, height: 600 })).toThrow('2 KWin windows have the page\'s 450x600 client size')
    expect(() => kwinWindowOrigin([window(0, 800)], { width: 450, height: 600 })).toThrow('0 KWin windows')
  })

  it('plays one move every 16 ms around the circle in screen pixels', () => {
    const rows = kwinCircleTable({ cx: 100, cy: 50, r: 10, origin: { x: 300, y: 40 } }, 1).split(';')
    expect(rows).toHaveLength(63)
    expect(rows[0]).toBe('0,410,90,0')
    expect(rows.at(-1)).toMatch(/^992,\d+,\d+,0$/)
  })
})
