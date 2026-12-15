import type { BenchRunRecord } from '@proj-airi/stage-shared/perf/usage'

import type { MatchedSide } from './matched'
import type { BenchRunOutcome } from './run'

import { describe, expect, it } from 'vitest'

import { MATCHED_MATRIX, MATCHED_MAX_LAUNCHES, runMatchedCase } from './matched'

const builds = { reference: { sha: 'reference' }, candidate: { sha: 'candidate' } }
const host = { platform: 'linux', arch: 'x64', cpuModel: 'test cpu', cores: 16, totalMemKb: 32_000_000, gpu: null }
const SPREAD = [-0.2, 0, 0.2]

function outcome(side: MatchedSide, run: number, fps: number | null, invalidReason?: string, display: (side: MatchedSide) => number = () => 60): BenchRunOutcome {
  if (fps === null)
    return { scenario: 'mmd-walk', run, runDir: `${side}-${run}`, record: null, error: 'the launch broke', teardownOk: true }
  const record: BenchRunRecord = {
    v: 1,
    t: 1_794_000_000_000 + run,
    sessionId: `${side}-${run}`,
    kind: 'bench-run',
    matrix: MATCHED_MATRIX,
    scenario: 'mmd-walk',
    scenarioVersion: 1,
    run,
    sha: side,
    dirty: false,
    diffHash: null,
    modelFingerprint: 'model',
    host,
    buildMode: 'dev',
    electronVersion: '43.8.13',
    valid: invalidReason === undefined,
    ...(invalidReason === undefined ? {} : { invalidReason }),
    metrics: { fps, p50FrameMs: 16, p95FrameMsApprox: 18, share21: 0, share36: 0, share100: 0, stageWindowCpuPct: 40, stageWindowCpuMsPerFrame: 4, gpuCpuPct: 10, browserCpuPct: 5, stageWindowWorkingSetKb: 300_000, stageSumMeanMs: null, recorderMs: 1 },
  }
  const windows = { count: 24, frameMaxMs: 40 + run, displays: [{ width: 1920, height: 1080, scale: 1, refreshHz: display(side) }] }
  return { scenario: 'mmd-walk', run, runDir: `${side}-${run}`, record, teardownOk: true, probe: { intervals: { frames: 7200, overBudget: 72, p95Ms: 1000 / fps, maxMs: 40 + run }, windows } }
}

/** A launcher whose candidate runs `candidateFps(group)` and whose reference runs 60 fps, each with a small spread. */
function launcher(candidateFps: (group: number) => number, invalid: (side: MatchedSide, group: number, run: number) => string | null | undefined = () => undefined, display?: (side: MatchedSide) => number) {
  const order: string[] = []
  const launch = async (side: MatchedSide, group: number, run: number) => {
    order.push(`${group}:${side[0]}${run}`)
    const centre = side === 'reference' ? 60 : candidateFps(group)
    const reason = invalid(side, group, run)
    return outcome(side, run, reason === null ? null : centre + SPREAD[(run - 1) % SPREAD.length], reason ?? undefined, display)
  }
  return { order, launch }
}

describe('runMatchedCase', () => {
  it('alternates the sides, replaces an invalid run and passes a clean control after one group', async () => {
    const { order, launch } = launcher(() => 60, (side, _group, run) => side === 'candidate' && run === 2 ? 'host-contended' : undefined)
    const result = await runMatchedCase({ builds, launch })

    expect(order).toEqual(['1:r1', '1:c1', '1:c2', '1:r2', '1:r3', '1:c3', '1:c4'])
    expect(result.verdict).toBe('pass')
    expect(result.metrics).toEqual({ fps: 'within-noise', p95IntervalMs: 'within-noise' })
    const [{ judgement }] = result.groups
    expect(judgement.complete).toBe(true)
    expect(judgement.sides.candidate).toMatchObject({ validRuns: 3, excluded: [{ run: 2, reason: 'invalid: host-contended' }], medianFps: 59.8, medianFramesOverBudget: 72, worstStallMs: 44 })
    expect(judgement.sides.reference.excluded).toEqual([])
  })

  it('confirms a regression when a fresh group repeats it', async () => {
    const { order, launch } = launcher(() => 50)
    const result = await runMatchedCase({ builds, launch })

    expect(result.groups).toHaveLength(2)
    expect(order.filter(entry => entry.startsWith('2:'))).toHaveLength(6)
    expect(result.metrics).toEqual({ fps: 'confirmed-regression', p95IntervalMs: 'confirmed-regression' })
    expect(result.verdict).toBe('confirmed-regression')
  })

  it('blocks an exact p95 regression inside one histogram bucket even at constant fps', async () => {
    const result = await runMatchedCase({
      builds,
      launch: async (side, _group, run) => {
        const sample = outcome(side, run, 60)
        const intervals = { ...sample.probe!.intervals!, p95Ms: side === 'reference' ? 16.8 : 17.6 }
        return { ...sample, probe: { ...sample.probe, intervals } }
      },
    })

    expect(result.verdict).toBe('confirmed-regression')
    expect(result.groups).toHaveLength(2)
    expect(result.groups[0].judgement.metrics.p95IntervalMs).toMatchObject({ comparison: { medianA: 16.8, medianB: 17.6 } })
  })

  it('cannot clear a case from the histogram alone when a launch lacks exact intervals', async () => {
    const result = await runMatchedCase({
      builds,
      launch: async (side, _group, run) => {
        const sample = outcome(side, run, 60)
        return side === 'candidate' && run === 2 ? { ...sample, probe: { windows: sample.probe!.windows } } : sample
      },
    })

    expect(result.verdict).toBe('incomparable')
    expect(result.metrics).toEqual({ fps: 'within-noise', p95IntervalMs: 'incomparable' })
  })

  it('blocks two p95 regressions found while rechecking an fps drop', async () => {
    const result = await runMatchedCase({
      builds,
      launch: async (side, group, run) => {
        const sample = outcome(side, run, side === 'candidate' && group === 1 ? 58 : 60)
        const intervals = { ...sample.probe!.intervals!, p95Ms: side === 'candidate' && group > 1 ? 17.6 : 16.8 }
        return { ...sample, probe: { ...sample.probe, intervals } }
      },
    })

    expect(result.verdict).toBe('confirmed-regression')
    expect(result.metrics).toEqual({ fps: 'unconfirmed-regression', p95IntervalMs: 'confirmed-regression' })
  })

  it('runs a third group when the first two disagree and needs two regressions of three', async () => {
    const confirmed = await runMatchedCase({ builds, launch: launcher(group => group === 2 ? 60 : 50).launch })
    expect(confirmed.groups).toHaveLength(3)
    expect(confirmed.verdict).toBe('confirmed-regression')

    const unconfirmed = await runMatchedCase({ builds, launch: launcher(group => group === 1 ? 50 : 60).launch })
    expect(unconfirmed.groups).toHaveLength(3)
    expect(unconfirmed.metrics.fps).toBe('unconfirmed-regression')
    expect(unconfirmed.verdict).toBe('pass')
  })

  it('does not clear a regression when the confirmation groups cannot be compared', async () => {
    const result = await runMatchedCase({ builds, launch: launcher(() => 50, (side, group) => side === 'candidate' && group > 1 ? null : undefined).launch })

    expect(result.groups).toHaveLength(3)
    expect(result.metrics.fps).toBe('incomparable')
    expect(result.verdict).toBe('incomparable')
  })

  it.each([{ sha: 'candidate', dirty: true }, { sha: 'other', dirty: false }])('stops on a changed build %o', async (identity) => {
    const launch = async (side: MatchedSide, _group: number, run: number) => {
      const sample = outcome(side, run, 60)
      return side === 'reference' ? sample : { ...sample, record: { ...sample.record!, ...identity } }
    }
    await expect(runMatchedCase({ builds, launch })).rejects.toThrow('candidate run 1 differs from the pinned clean build')
  })

  it('refuses to compare sides that ran on different displays', async () => {
    const result = await runMatchedCase({ builds, launch: launcher(() => 60, undefined, side => side === 'reference' ? 60 : 144).launch })

    expect(result.verdict).toBe('incomparable')
    expect(result.groups[0].judgement.metrics.fps).toMatchObject({ status: 'incomparable', reasons: [expect.stringMatching(/^display-mismatch/)] })
  })

  it('reports a case with too few valid runs as incomparable and keeps every broken launch', async () => {
    const { order, launch } = launcher(() => 60, side => side === 'candidate' ? null : undefined)
    const result = await runMatchedCase({ builds, launch })

    expect(order).toHaveLength(MATCHED_MAX_LAUNCHES)
    expect(result.groups).toHaveLength(1)
    expect(result.verdict).toBe('incomparable')
    expect(result.groups[0].judgement.complete).toBe(false)
    expect(result.groups[0].judgement.sides.candidate.excluded.every(entry => entry.reason === 'broken: the launch broke')).toBe(true)
    expect(result.groups[0].judgement.sides.candidate.medianFps).toBeNull()
  })
})
