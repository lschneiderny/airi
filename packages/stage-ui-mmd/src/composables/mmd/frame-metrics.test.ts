import { FRAME_BINS_V1, STAGE_BINS_V1 } from '@proj-airi/stage-shared/perf/usage'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { MMD_FRAME_RING_SIZE, MMDFrameMetrics, MMDFrameRing, MMDUsageTotals } from './frame-metrics'

/** Every typed array, array and Map reachable from `root`, by property path, so a test can see identity and growth. */
function collections(root: object): Map<string, ArrayBufferView | unknown[] | Map<unknown, unknown>> {
  const found = new Map<string, ArrayBufferView | unknown[] | Map<unknown, unknown>>()
  const seen = new Set<object>()
  const visit = (value: unknown, path: string): void => {
    if (typeof value !== 'object' || value === null || seen.has(value))
      return
    seen.add(value)
    if (ArrayBuffer.isView(value)) {
      found.set(path, value)
      return
    }
    if (value instanceof Map) {
      found.set(path, value)
      value.forEach((entry, key) => visit(entry, `${path}.get(${String(key)})`))
      return
    }
    if (Array.isArray(value))
      found.set(path, value)
    Object.entries(value).forEach(([key, entry]) => visit(entry, `${path}.${key}`))
  }
  visit(root, 'metrics')
  return found
}

function sizeOf(collection: ArrayBufferView | unknown[] | Map<unknown, unknown>): number {
  if (collection instanceof Map)
    return collection.size
  return Array.isArray(collection) ? collection.length : collection.byteLength
}

describe('mmd frame metrics', () => {
  it('retains an early spike across all 3600 measured frames after rolling buffers expire', () => {
    const metrics = new MMDFrameMetrics()
    metrics.startMeasurement()
    for (let frame = 0; frame < 3600; frame++) {
      metrics.recordStage('pose', frame === 30 ? 50 : 1)
      metrics.recordFrame(1 / 60)
    }
    metrics.stopMeasurement()
    const measurement = metrics.measurement()
    expect(measurement?.state).toBe('done')
    expect(measurement?.frames).toBe(3600)
    expect(measurement?.durationMs).toBeCloseTo(60000)
    expect(measurement?.fps).toBeCloseTo(60)
    expect(measurement?.stages.pose.maxMs).toBeGreaterThanOrEqual(50)
    expect(measurement?.stages.pose.p95Ms).toBe(1)
    expect(measurement?.stages.pose.meanMs).toBeCloseTo(1 + 49 / 3600)
    expect(metrics.timings().pose).toEqual({ lastMs: 1, p95Ms: 1 })
  })

  it('counts frames over the 60 fps budget and the longest interval once the measurement stops', () => {
    const metrics = new MMDFrameMetrics()
    metrics.startMeasurement()
    for (let frame = 0; frame < 100; frame++)
      metrics.recordFrame(frame === 10 ? 0.12 : frame < 20 ? 1 / 30 : 1 / 60)
    expect(metrics.measurement()?.intervals).toBeUndefined()
    metrics.stopMeasurement()
    // Frames 0-19 are slow and one of them is a 120 ms stall; exactly 1/60 s is on budget, not over it.
    expect(metrics.measurement()?.intervals).toEqual({ overBudget: 20, p95Ms: 1000 / 30, maxMs: 120 })
  })

  it('computes full-interval percentiles independently of rolling samples and restarts captures', () => {
    const metrics = new MMDFrameMetrics()
    metrics.startMeasurement()
    for (let frame = 0; frame < 3600; frame++) {
      metrics.recordStage('pose', frame < 300 ? 10 : 1)
      metrics.recordFrame(1 / 60)
    }
    metrics.stopMeasurement()
    expect(metrics.measurement()?.stages.pose.p95Ms).toBe(10)
    expect(metrics.timings().pose.p95Ms).toBe(1)
    metrics.recordStage('pose', 100)
    metrics.recordFrame(0.2)
    expect(metrics.measurement()?.frames).toBe(3600)
    expect(metrics.measurement()?.stages.pose.maxMs).toBe(10)
    metrics.startMeasurement()
    metrics.recordFrame(0.1)
    metrics.stopMeasurement()
    expect(metrics.measurement()?.frames).toBe(1)
    expect(metrics.measurement()?.stages).toEqual({})
    expect(metrics.measurement()?.fps).toBe(10)
  })

  it('reports the rolling 600-frame p95 while a measurement runs and the full-run p95 once it stops', () => {
    const metrics = new MMDFrameMetrics()
    metrics.startMeasurement()
    for (let frame = 0; frame < 900; frame++) {
      metrics.recordStage('pose', frame < 300 ? 10 : 1)
      metrics.recordFrame(1 / 60)
    }
    expect(metrics.measurement()?.stages.pose).toEqual({ meanMs: (300 * 10 + 600) / 900, p95Ms: 1, maxMs: 10 })
    metrics.stopMeasurement()
    expect(metrics.measurement()?.stages.pose.p95Ms).toBe(10)
  })

  it('reports the p95 of each frame\'s AIRI time below the sum of the stage p95 when the slow samples fall in different frames', () => {
    const metrics = new MMDFrameMetrics()
    metrics.recordStage('pose', 50)
    metrics.startMeasurement()
    for (let frame = 0; frame < 100; frame++) {
      metrics.recordStage('pose', frame < 10 ? 5 : 1)
      metrics.recordStage('physics.update', 20)
      metrics.recordStage('eyes', frame >= 90 ? 5 : 1)
      metrics.recordFrame(1 / 60)
    }
    expect(metrics.measurement()).not.toHaveProperty('frameStageMs')
    metrics.stopMeasurement()
    const measurement = metrics.measurement()
    expect(measurement?.stages.pose.p95Ms).toBe(5)
    expect(measurement?.stages.eyes.p95Ms).toBe(5)
    // 20 frames cost 5 + 1 ms and 80 cost 1 + 1 ms; physics and the sample from before the start are not counted.
    expect(measurement?.frameStageMs).toEqual({ meanMs: 2.8, p95Ms: 6, maxMs: 6 })
  })

  it('reports the alpha readback mean and max over the last second, and omits the field without samples', () => {
    const metrics = new MMDFrameMetrics()
    metrics.startMeasurement()
    metrics.recordFrame(1 / 60)
    expect(metrics.measurement()).not.toHaveProperty('readbackMs')

    metrics.recordReadback(5, 0)
    expect(metrics.measurement()?.readbackMs).toEqual({ meanMs: 5, maxMs: 5 })

    metrics.recordReadback(0.2, 1500)
    metrics.recordReadback(0.4, 1600)
    expect(metrics.measurement()?.readbackMs?.meanMs).toBeCloseTo(0.3)
    expect(metrics.measurement()?.readbackMs?.maxMs).toBe(0.4)

    metrics.recordReadback(0.1, 2700)
    expect(metrics.measurement()?.readbackMs).toEqual({ meanMs: 0.1, maxMs: 0.1 })
  })

  it('reports no readback for a measurement whose run made none', () => {
    const metrics = new MMDFrameMetrics()
    metrics.startMeasurement()
    metrics.recordReadback(5, 0)
    metrics.stopMeasurement()
    metrics.startMeasurement()
    metrics.recordFrame(1 / 60)
    expect(metrics.measurement()).not.toHaveProperty('readbackMs')
  })
})

/** A deterministic 32-bit generator, so a failing history replays exactly. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** The rolling and full-run readings recomputed from a plain history with a fresh sort on every read. */
class SortedEveryReadOracle {
  private readonly windows = new Map<string, { samples: number[], lastMs: number }>()
  private readonly measured = new Map<string, { samples: number[], sumMs: number, maxMs: number }>()
  private state: 'idle' | 'running' | 'done' = 'idle'

  recordStage(id: string, ms: number): void {
    const window = this.windows.get(id) ?? { samples: [], lastMs: 0 }
    window.samples.push(ms)
    if (window.samples.length > 600)
      window.samples.shift()
    window.lastMs = ms
    this.windows.set(id, window)
    if (this.state === 'running') {
      const measured = this.measured.get(id) ?? { samples: [], sumMs: 0, maxMs: 0 }
      measured.samples.push(ms)
      measured.sumMs += ms
      measured.maxMs = Math.max(measured.maxMs, ms)
      this.measured.set(id, measured)
    }
  }

  start(): void {
    this.measured.clear()
    this.state = 'running'
  }

  stop(): void {
    if (this.state === 'running')
      this.state = 'done'
  }

  timings() {
    return Object.fromEntries([...this.windows].map(([id, window]) => [id, { lastMs: window.lastMs, p95Ms: p95(window.samples) }]))
  }

  /** Null before the first measurement starts. */
  stages() {
    if (this.state === 'idle')
      return null
    return Object.fromEntries([...this.measured].map(([id, measured]) => [id, {
      meanMs: measured.sumMs / measured.samples.length,
      p95Ms: p95(this.state === 'running' ? this.windows.get(id)!.samples : measured.samples),
      maxMs: measured.maxMs,
    }]))
  }
}

function p95(samples: number[]): number {
  const sorted = Float64Array.from(samples).sort()
  return sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? 0
}

describe('mmd frame metrics rolling percentiles', () => {
  const mmdStages = ['beforeUpdate', 'mixer.update', 'pose', 'beforePhysics', 'physics.update', 'afterPhysics', 'render']
  const vrmStages = ['vrm.travel', 'vrm.motion', 'three-vrm.humanoid', 'vrm.placement', 'three-vrm.springBone', 'render']

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([
    ['MMD', mmdStages, 1],
    ['VRM', vrmStages, 2],
  ])('matches a sort on every read through a random %s history of writes, reads and measurements', (_, stages, seed) => {
    const random = mulberry32(seed)
    const metrics = new MMDFrameMetrics()
    const oracle = new SortedEveryReadOracle()
    let lastMs = 0
    let reads = 0
    const record = (id: string, ms: number) => {
      metrics.recordStage(id, ms)
      oracle.recordStage(id, ms)
      lastMs = ms
    }
    const read = () => {
      reads += 1
      expect(metrics.timings()).toEqual(oracle.timings())
      expect(metrics.measurement()?.stages ?? null).toEqual(oracle.stages())
    }

    // Uneven, partly filled rings before the first read: the first stage gets 500 samples, and two MMD stages get none.
    for (let sample = 0; sample < 1500; sample++)
      record(stages[sample % 3 === 0 ? 0 : 1 + (sample % (stages.length - 1))], Math.round(random() * 400) / 100)
    // Every ring wraps at least once and every read path is taken by step 6200; the rest is margin.
    for (let step = 0; step < 12_000; step++) {
      const roll = random()
      if (roll < 0.70) {
        // Zero times, repeated values and ties keep count and the last value unchanged across many writes.
        const value = random()
        const ms = value < 0.1 ? 0 : value < 0.3 ? lastMs : value < 0.32 ? 20 + random() * 30 : Math.round(random() * 400) / 100
        record(stages[Math.floor(random() * stages.length)], ms)
      }
      else if (roll < 0.80) {
        metrics.recordFrame(1 / 60)
      }
      else if (roll < 0.96) {
        read()
        if (random() < 0.5)
          read()
      }
      else if (roll < 0.98) {
        metrics.startMeasurement()
        oracle.start()
      }
      else {
        metrics.stopMeasurement()
        oracle.stop()
      }
    }
    read()
    expect(reads).toBeGreaterThan(1600)
  })

  it('reads a new p95 after a write that keeps the count and the last value', () => {
    const metrics = new MMDFrameMetrics()
    // 31 slow samples are the top 5% of a full 600-sample window, so the p95 is slow.
    for (let sample = 0; sample < 600; sample++)
      metrics.recordStage('vrm.travel', sample < 31 ? 10 : 1)
    expect(metrics.timings()['vrm.travel']).toEqual({ lastMs: 1, p95Ms: 10 })

    // The window stays full and ends in 1 ms, but one slow sample drops out of it.
    metrics.recordStage('vrm.travel', 1)
    expect(metrics.timings()['vrm.travel']).toEqual({ lastMs: 1, p95Ms: 1 })
  })

  it('sorts a written stage only when its p95 left its rank, and not again until the next write', () => {
    const metrics = new MMDFrameMetrics()
    metrics.startMeasurement()
    for (let frame = 0; frame < 700; frame++) {
      for (const id of vrmStages)
        metrics.recordStage(id, 1)
      metrics.recordFrame(1 / 60)
    }
    const sort = vi.spyOn(Float64Array.prototype, 'sort')

    metrics.timings()
    metrics.measurement()
    expect(sort).toHaveBeenCalledTimes(new Set(vrmStages).size)

    sort.mockClear()
    metrics.timings()
    metrics.measurement()
    expect(sort).not.toHaveBeenCalled()

    // A write that leaves 1 at the p95's rank is confirmed by a count over the window.
    metrics.recordStage('vrm.travel', 1)
    metrics.timings()
    metrics.measurement()
    expect(sort).not.toHaveBeenCalled()
    expect(metrics.timings()['vrm.travel'].p95Ms).toBe(1)

    // 31 slow samples fill the top 5%: the p95 moves, and that stage alone is sorted once.
    for (let sample = 0; sample < 31; sample++)
      metrics.recordStage('vrm.travel', 10)
    metrics.timings()
    metrics.measurement()
    expect(sort).toHaveBeenCalledTimes(1)
    expect(metrics.timings()['vrm.travel'].p95Ms).toBe(10)
  })
})

describe('mmd frame usage accumulators', () => {
  const stageIds = Array.from({ length: 12 }, (_, index) => `stage-${index}`)

  it('drains frame and per-stage totals keyed by stage id, then reports zeros', () => {
    const metrics = new MMDFrameMetrics()
    metrics.recordStage('pose', 0.3)
    metrics.recordStage('physics.update', 2)
    metrics.recordFrame(0.016)
    metrics.recordStage('pose', 0.6)
    metrics.recordFrame(0.025)

    const usage = new MMDUsageTotals()
    expect(metrics.drainUsage(usage)).toBe(true)
    expect(usage.frames).toBe(2)
    expect(usage.frameSumMs).toBeCloseTo(41)
    expect(usage.frameMaxMs).toBeCloseTo(25)
    expect(usage.frameHist.toSparse()).toEqual([[FRAME_BINS_V1.edges.indexOf(15) + 1, 1], [FRAME_BINS_V1.edges.indexOf(25) + 1, 1]])
    const pose = usage.stageIds.indexOf('pose')
    expect(usage.stageN[pose]).toBe(2)
    expect(usage.stageSumMs[pose]).toBeCloseTo(0.9)
    expect(usage.stageMaxMs[pose]).toBeCloseTo(0.6)
    expect(usage.stageHists[pose].toSparse()).toEqual([[STAGE_BINS_V1.edges.indexOf(0.2) + 1, 1], [STAGE_BINS_V1.edges.indexOf(0.5) + 1, 1]])
    expect(usage.stageN[usage.stageIds.indexOf('physics.update')]).toBe(1)

    const again = new MMDUsageTotals()
    expect(metrics.drainUsage(again)).toBe(false)
    expect(again.frames).toBe(0)
    expect(again.frameSumMs).toBe(0)
    expect(again.frameHist.count).toBe(0)
    expect(Array.from(again.stageN).every(n => n === 0)).toBe(true)
  })

  it('leaves rolling timings, fps and the measurement unchanged when drained', () => {
    const metrics = new MMDFrameMetrics()
    metrics.startMeasurement()
    for (let frame = 0; frame < 120; frame++) {
      metrics.recordStage('pose', frame === 3 ? 9 : 1)
      metrics.recordFrame(1 / 60)
    }
    const before = { timings: metrics.timings(), fps: metrics.fps(), measurement: metrics.measurement() }
    metrics.drainUsage(new MMDUsageTotals())
    expect({ timings: metrics.timings(), fps: metrics.fps(), measurement: metrics.measurement() }).toEqual(before)
  })

  it('copies the per-frame ring oldest first with each frame interval, stage total and slowest stage', () => {
    const metrics = new MMDFrameMetrics()
    const frames = MMD_FRAME_RING_SIZE + 3
    for (let frame = 0; frame < frames; frame++) {
      metrics.recordStage('pose', 1)
      metrics.recordStage('physics.update', frame === frames - 1 ? 0.5 : 2)
      metrics.recordFrame((frame + 1) / 1000)
    }
    metrics.recordFrame(0.05)

    const ring = new MMDFrameRing()
    expect(metrics.copyFrameRing(ring)).toBe(true)
    expect(ring.count).toBe(MMD_FRAME_RING_SIZE)
    expect(ring.intervalsMs[0]).toBeCloseTo(5)
    expect(ring.intervalsMs[MMD_FRAME_RING_SIZE - 2]).toBeCloseTo(frames)
    expect(ring.stageTotalMs[MMD_FRAME_RING_SIZE - 3]).toBeCloseTo(3)
    expect(ring.stageIds[ring.slowestStage[MMD_FRAME_RING_SIZE - 3]]).toBe('physics.update')
    expect(ring.stageIds[ring.slowestStage[MMD_FRAME_RING_SIZE - 2]]).toBe('pose')
    expect(ring.intervalsMs[MMD_FRAME_RING_SIZE - 1]).toBeCloseTo(50)
    expect(ring.stageTotalMs[MMD_FRAME_RING_SIZE - 1]).toBe(0)
    expect(ring.slowestStage[MMD_FRAME_RING_SIZE - 1]).toBe(MMDFrameRing.noStage)
    expect(metrics.copyFrameRing(new MMDFrameRing())).toBe(true)
    expect(new MMDFrameMetrics().copyFrameRing(new MMDFrameRing())).toBe(false)
  })

  it('records 100,000 stages and frames without replacing or growing any collection', () => {
    const metrics = new MMDFrameMetrics()
    const accumulators = [...collections(metrics)].filter(([, collection]) => ArrayBuffer.isView(collection))
    for (const id of stageIds)
      metrics.recordStage(id, 1)
    for (let frame = 0; frame < 600; frame++)
      metrics.recordFrame(1 / 60)
    const warm = new Map([...collections(metrics)].map(([path, collection]) => [path, sizeOf(collection)]))

    for (let call = 0; call < 100_000; call++) {
      metrics.recordStage(stageIds[call % stageIds.length], (call % 400) / 100)
      metrics.recordFrame(1 / 60)
    }

    const after = collections(metrics)
    expect(accumulators.length).toBeGreaterThan(0)
    for (const [path, collection] of accumulators)
      expect(after.get(path), path).toBe(collection)
    expect(new Map([...after].map(([path, collection]) => [path, sizeOf(collection)]))).toEqual(warm)
    expect(Math.max(...[...after.values()].filter(collection => collection instanceof Map).map(sizeOf))).toBe(12)
  })
})
