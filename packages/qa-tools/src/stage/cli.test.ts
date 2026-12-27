import type { Buffer } from 'node:buffer'

import type { StageMeasureDeps } from './measure'

import process from 'node:process'

import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, existsSync, lstatSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { runStageCli } from './cli'
import { stageScenarioColumns } from './gates'

const context = { repoRoot: join(import.meta.dirname, '../../../..'), cwd: join(import.meta.dirname, '../../fixtures/stage'), selfPids: [] }

function captureOutput() {
  const info = vi.spyOn(console, 'info').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  return {
    stdout: () => info.mock.calls.map(call => call.join(' ')).join('\n'),
    stderr: () => error.mock.calls.map(call => call.join(' ')).join('\n'),
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('qa:stage gate', () => {
  it('prints one verdict per gate and exits 1 when the arm gate fails', async () => {
    const output = captureOutput()

    const code = await runStageCli(['gate', 'task-11-penetration.json', 'task-10-chisa.json'], context)

    expect(code).toBe(1)
    expect(output.stdout()).toMatch(/^stage-walk-skate: PASS$/m)
    expect(output.stdout()).toMatch(/^stage-arm-penetration: FAIL$/m)
    expect(output.stdout()).toMatch(/^stage-frame-budget: NO INPUT$/m)
  })

  it('exits 0 when every gate with input passes', async () => {
    captureOutput()

    expect(await runStageCli(['gate', 'task-11-chisa.json'], context)).toBe(0)
  })

  it('exits 2 for missing, unreadable or unrecognised evidence', async () => {
    const output = captureOutput()

    expect(await runStageCli(['gate'], context)).toBe(2)
    expect(await runStageCli(['gate', 'missing.json'], context)).toBe(2)
    expect(output.stderr()).toContain('missing.json: ENOENT')
  })
})

describe('qa:stage gate on pairs records', () => {
  let dir: string
  let gate: (...args: string[]) => Promise<number>

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'qa-stage-cli-'))
    gate = (...args) => runStageCli(['gate', ...args], { ...context, cwd: dir })
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  /** Writes a pairs record of runs inside every limit. */
  function writePairs(name: string, numbers: readonly number[], change: Record<string, unknown> = {}) {
    const source = { gitSha: 'c0ffee', dirty: false, platform: 'linux', arch: 'x64', cores: 16, model: 'sha256:a' }
    const runs = numbers.flatMap(n => ['window', 'desktop'].map(mode => ({ kind: 'stage-measure', mode, n, seconds: 60, source, valid: true, result: { mode, fps: 60, p95StageMs: 2, p95FrameStageMs: 1.5, readbackMs: { max: 1, mean: 0.3, windows: 50 }, frames: 3600 }, ...change })))
    writeFileSync(join(dir, name), JSON.stringify({ kind: 'stage-measure-pairs', runs, failures: [] }))
  }

  it('gates two collections together, and fails one collection given under two spellings', async () => {
    writePairs('a.json', [1, 2])
    writePairs('b.json', [1])
    const output = captureOutput()

    expect(await gate('a.json', 'b.json')).toBe(0)
    expect(await gate('a.json', './a.json')).toBe(1)
    expect(output.stdout()).toContain('measured twice: a.json window 1')
  })
})

describe('qa:stage gate --require', () => {
  it('exits 0 when every required gate has input, wherever the option stands', async () => {
    captureOutput()

    expect(await runStageCli(['gate', '--require', 'stage-walk-skate,stage-arm-penetration', 'task-10-chisa.json', 'task-11-chisa.json'], context)).toBe(0)
    expect(await runStageCli(['gate', 'task-10-chisa.json', 'task-11-chisa.json', '--require', 'stage-walk-skate', '--require', 'stage-arm-penetration'], context)).toBe(0)
  })

  it('exits 2 and names a required gate without input', async () => {
    const output = captureOutput()

    expect(await runStageCli(['gate', 'task-11-chisa.json', '--require', 'stage-frame-budget', '--require', 'stage-arm-penetration'], context)).toBe(2)
    expect(output.stderr()).toContain('no input for the required stage-frame-budget')
  })

  it('exits 1 when a gate fails, also without the required input', async () => {
    captureOutput()

    expect(await runStageCli(['gate', 'task-11-penetration.json', '--require', 'stage-frame-budget'], context)).toBe(1)
  })

  it('exits 2 for an unknown gate id', async () => {
    const output = captureOutput()

    expect(await runStageCli(['gate', 'task-11-chisa.json', '--require', 'frame-budget'], context)).toBe(2)
    expect(output.stderr()).toContain('--require names the unknown gate "frame-budget"')
  })
})

describe('qa:stage gate on scenario records', () => {
  it('judges a gesture-walk and an action-preempt record and exits 1 for the gait-on playing frame', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qa-stage-cli-'))
    try {
      const record = (scenario: string, clip: string, rows: unknown[][], stopAtMs = 2_000) => ({ kind: 'stage-scenario', version: 1, scenario, clip, seconds: 1, stopAtMs, measurement: { fps: 60, frames: 120, p95StageMs: 1, p95FrameStageMs: 1 }, valid: true, series: { columns: [...stageScenarioColumns], rows: rows.map(row => [...row, row[3]]) } })
      const walk = join(dir, 'walk.json')
      const preempt = join(dir, 'preempt.json')
      writeFileSync(walk, JSON.stringify(record('gesture-walk', 'arms-wave', Array.from({ length: 120 }, (_, index) => [(index + 1) * 100, 'walking', true, 0.001, 0.001, 'arms-wave', 'upper', 'playing', false, 5]), 12_000)))
      writeFileSync(preempt, JSON.stringify(record('action-preempt', 'dance-long', [
        [0, 'idle', false, 0, 0, 'dance-long', 'full', 'playing', true, null],
        [100, 'walking', true, 0, 0, 'dance-long', 'full', 'playing', true, null],
        [200, 'walking', true, 0, 0, null, null, null, false, 5],
      ])))
      const output = captureOutput()

      expect(await runStageCli(['gate', walk, preempt], context)).toBe(1)
      expect(output.stdout()).toMatch(/^stage-gesture-walk: PASS$/m)
      expect(output.stdout()).toMatch(/^stage-action-preempt: FAIL$/m)
      expect(output.stdout()).toContain('locomotion.enabled true: #1 (t 0.1 s)')
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('qa:stage measure arguments', () => {
  it.each([
    [['measure', '--mode', 'desktop', '--port', '9222'], '--out is required'],
    [['measure', '--mode', 'stage', '--port', '9222', '--out', 'x.json'], '--mode must be window or desktop, got stage'],
    [['measure', '--mode', 'desktop', '--out', 'x.json'], '--port <cdp port> is required without --pairs'],
    [['measure', '--pairs', '3', '--out', 'x.json'], '--pairs needs --profile'],
    [['measure', '--pairs', '3', '--profile', 'p', '--model', 'm.vrm', '--out', 'x.json'], '--pairs needs --profile'],
    [['measure', '--pairs', '3', '--mode', 'desktop', '--profile', 'p', '--out', 'x.json'], 'drop --mode and --port'],
    [['measure', '--mode', 'desktop', '--port', '9222', '--seconds', '0', '--out', 'x.json'], '--seconds must be a positive integer, got 0'],
    [['measure', '--mode', 'desktop', '--port', '9222', '--scenario', 'moonwalk', '--clip', 'a', '--out', 'x.json'], '--scenario must be gesture-walk or action-preempt, got moonwalk'],
    [['measure', '--mode', 'desktop', '--port', '9222', '--scenario', 'gesture-walk', '--out', 'x.json'], '--scenario needs --clip <clip name>'],
    [['measure', '--mode', 'desktop', '--port', '9222', '--clip', 'arms-wave', '--out', 'x.json'], '--clip needs --scenario'],
    [['measure', '--pairs', '3', '--profile', 'p', '--scenario', 'gesture-walk', '--clip', 'a', '--out', 'x.json'], '--scenario attaches to a running app; drop --pairs'],
    [['measure', '--mode', 'desktop', '--port', '9222', '--resume', '--out', 'x.json'], '--resume continues a --pairs record'],
    [['measure', '--bogus'], 'Unknown option'],
    [['launch'], 'unknown command launch'],
  ])('refuses %j before touching the app', async (argv, message) => {
    const output = captureOutput()

    expect(await runStageCli(argv, context)).toBe(2)
    expect(output.stderr()).toContain(message)
  })
})

describe('qa:stage signals', () => {
  it('ends an attached measurement that still connects within 10 s of SIGTERM, without a record', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qa-stage-cli-'))
    try {
      const child = spawn(process.execPath, ['--import', 'tsx', join(import.meta.dirname, '../../bin/stage.ts'), 'measure', '--allow-host-session', '--mode', 'window', '--port', '9', '--out', 'x.json'], { env: { ...process.env, INIT_CWD: dir }, stdio: ['ignore', 'ignore', 'pipe'] })
      const exited = once(child, 'exit')
      // Port 9 answers no debugger, so the command keeps polling once it logs that it attaches.
      await new Promise<void>((resolve, reject) => {
        let stderr = ''
        child.stderr.on('data', (chunk: Buffer) => {
          stderr += String(chunk)
          if (stderr.includes('attaching to the window stage'))
            resolve()
        })
        child.once('exit', () => reject(new Error(`the command ended before it attached: ${stderr}`)))
      })
      const signalled = performance.now()
      child.kill('SIGTERM')

      expect(await exited).toEqual([130, null])
      expect(performance.now() - signalled).toBeLessThan(10_000)
      expect(existsSync(join(dir, 'x.json'))).toBe(false)
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)
})

/** The outside world of an attached measurement: a calm host and a stage page that answers each evaluation with `page`. */
function attachedDeps(page: unknown): StageMeasureDeps {
  return {
    sampleHost: async () => ({ load1: 0, cores: 8, externalCpuPct: 0, psiCpuSomeAvg10: 0 }),
    connectStage: async () => ({ client: { evaluate: async <T>() => page as T, send: async () => ({}), close: () => {} }, url: 'http://localhost/#/stage' }),
    connectAppCpu: async () => ({ readSeconds: async () => 0, close: () => {} }),
    heavyweight: async () => null,
    topCpu: async () => null,
    pointer: { locate: async () => null, circle: () => null },
    sleep: async () => {},
    listProcesses: async () => [],
    openSession: async () => { throw new Error('not reached') },
  }
}

describe('qa:stage measure --pairs records', () => {
  let dir: string
  let measureDeps: StageMeasureDeps
  let measure: (...args: string[]) => Promise<number>

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'qa-stage-cli-'))
    measureDeps = attachedDeps(null)
    measure = (...args) => runStageCli(['measure', '--pairs', '1', '--profile', 'p', '--out', 'pairs.json', ...args], { ...context, cwd: dir, measureDeps })
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('refuses to overwrite an existing record', async () => {
    writeFileSync(join(dir, 'pairs.json'), 'an hour of measurements')
    const output = captureOutput()

    expect(await measure()).toBe(2)
    expect(output.stderr()).toContain('pairs.json exists; pass --resume')
    expect(readFileSync(join(dir, 'pairs.json'), 'utf8')).toBe('an hour of measurements')
  })

  it('refuses to overwrite a record that another collection wrote during the host wait', async () => {
    measureDeps.sampleHost = async () => {
      writeFileSync(join(dir, 'pairs.json'), 'an hour of measurements')
      return { load1: 0, cores: 8, externalCpuPct: 0, psiCpuSomeAvg10: 0 }
    }
    const output = captureOutput()

    expect(await measure()).toBe(2)
    expect(output.stderr()).toContain('pairs.json exists; pass --resume')
    expect(readFileSync(join(dir, 'pairs.json'), 'utf8')).toBe('an hour of measurements')
  })

  it('exits 2 for a --resume without a record, with an unreadable one or with another kind', async () => {
    const output = captureOutput()

    expect(await measure('--resume')).toBe(2)
    expect(output.stderr()).toContain('pairs.json does not exist')
    writeFileSync(join(dir, 'pairs.json'), '{')
    expect(await measure('--resume')).toBe(2)
    expect(output.stderr()).toContain('cannot resume an unreadable record')
    writeFileSync(join(dir, 'pairs.json'), JSON.stringify({ kind: 'stage-measure' }))
    expect(await measure('--resume')).toBe(2)
    expect(output.stderr()).toContain('no measure --pairs record: kind')
  })

  it('resumes the record it wrote, and exits 2 when the collection differs', async () => {
    const output = captureOutput()

    // No session opens over these fakes, so both runs fail.
    expect(await measure()).toBe(1)
    expect(await measure('--resume')).toBe(1)
    expect(await measure('--resume', '--seconds', '5')).toBe(2)
    expect(output.stderr()).toContain('seconds was 60, now 5')
  })

  it('resumes through a symlink into the record it points to', async () => {
    const output = captureOutput()
    expect(await measure()).toBe(1)
    renameSync(join(dir, 'pairs.json'), join(dir, 'original.json'))
    symlinkSync('original.json', join(dir, 'pairs.json'))

    expect(await measure('--resume', '--pairs', '2')).toBe(1)

    expect(lstatSync(join(dir, 'pairs.json')).isSymbolicLink()).toBe(true)
    expect(JSON.parse(readFileSync(join(dir, 'original.json'), 'utf8'))).toMatchObject({ pairs: 2 })
    expect(output.stdout()).toContain(`to ${join(dir, 'pairs.json')}; 4 runs have no valid measurement`)
  })

  it('leaves the earlier record as it was when a checkpoint cannot be written', async () => {
    captureOutput()
    expect(await measure()).toBe(1)
    const earlier = readFileSync(join(dir, 'pairs.json'), 'utf8')

    // The folder takes no new file, and the record itself stays writable.
    chmodSync(dir, 0o555)
    try {
      expect(await measure('--resume')).toBe(1)
    }
    finally {
      chmodSync(dir, 0o755)
    }

    expect(readFileSync(join(dir, 'pairs.json'), 'utf8')).toBe(earlier)
  })
})

describe('qa:stage measure --scenario', () => {
  const played = { loadedModelKey: 'mmd-a', goal: { fromX: 0, x: 1, dip: 600, unitsPerDip: 0.01 }, stopAtMs: 12_000, refusal: null, retryAfterMs: null, timedOut: false, resume: null, measurement: { state: 'done', fps: 60, frames: 1200, durationMs: 20_000, frameStageMs: { meanMs: 1, p95Ms: 1.5, maxMs: 3 }, stages: { 'pose': { meanMs: 1, p95Ms: 2, maxMs: 3 }, 'physics.update': { meanMs: 8, p95Ms: 9, maxMs: 9 } } }, rows: [] }

  it.each([
    ['played', {}, 0],
    ['was refused', { refusal: 'asleep' }, 1],
    ['timed out', { timedOut: true }, 1],
  ])('writes the record and exits by whether the scenario %s', async (_, change, code) => {
    captureOutput()
    const dir = mkdtempSync(join(tmpdir(), 'qa-stage-cli-'))
    try {
      const out = join(dir, 'scenario.json')

      expect(await runStageCli(['measure', '--mode', 'desktop', '--port', '9', '--scenario', 'gesture-walk', '--clip', 'arms-wave', '--out', out], { ...context, measureDeps: attachedDeps({ ...played, ...change }) })).toBe(code)
      expect(JSON.parse(readFileSync(out, 'utf8'))).toMatchObject({ kind: 'stage-scenario', measurement: { p95StageMs: 2, p95FrameStageMs: 1.5 }, ...change })
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps a measurement without a per-frame stage total, whose budget the gate then fails', async () => {
    const output = captureOutput()
    const dir = mkdtempSync(join(tmpdir(), 'qa-stage-cli-'))
    try {
      const out = join(dir, 'scenario.json')
      const partial = { ...played, measurement: { ...played.measurement, frameStageMs: undefined } }

      expect(await runStageCli(['measure', '--mode', 'desktop', '--port', '9', '--scenario', 'action-preempt', '--clip', 'dance-long', '--out', out], { ...context, measureDeps: attachedDeps(partial) })).toBe(0)
      const { measurement } = JSON.parse(readFileSync(out, 'utf8'))
      expect(measurement).toEqual({ fps: 60, frames: 1200, durationMs: 20_000, p95StageMs: 2, stages: played.measurement.stages })
      expect(await runStageCli(['gate', out], context)).toBe(1)
      expect(output.stdout()).toMatch(/FAIL.*p95-frame-stage-ms.*no p95FrameStageMs recorded; sum of per-stage p95 2 ms, information only/)
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('qa:stage capture pre-flight', () => {
  it('exits 2 before attaching and names the reading while the host is busy', async () => {
    const output = captureOutput()
    const busy = { load1: 9, cores: 8, externalCpuPct: 70, psiCpuSomeAvg10: 32 }

    const code = await runStageCli(['capture', '--port', '9', '--scenario', 'attach', '--seconds', '30', '--out', 'unused'], { ...context, sampleHost: async () => busy })

    expect(code).toBe(2)
    expect(output.stderr()).toContain('load 9.00 on 8 cores, CPU PSI some avg10 32.0, machine CPU 70% busy')
  })

  it('refuses --allow-busy together with --wait-quiet', async () => {
    const output = captureOutput()

    const code = await runStageCli(['capture', '--port', '9', '--scenario', 'attach', '--seconds', '30', '--out', 'unused', '--allow-busy', '--wait-quiet', '5'], context)

    expect(code).toBe(2)
    expect(output.stderr()).toContain('drop --wait-quiet')
  })
})
