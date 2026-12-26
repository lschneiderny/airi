import type { BenchReading } from '../src/bench/protocol'

import { describe, expect, it } from 'vitest'

import { summarize } from './summary'

function reading(fps: number, worstFrameMs: number, updates: number, updateMs: number): BenchReading {
  return {
    atMs: 0,
    frame: { windowMs: 2000, fps, worstFrameMs, longFrames: worstFrameMs > 34 ? 1 : 0 },
    core: { updates, updateMs, drawables: updates ? 780 : 0, vertices: updates ? 41701 : 0, parameters: updates ? 281 : 0 },
  }
}

describe('summarize', () => {
  it('weights the core time by updates and keeps the slowest window visible', () => {
    const summary = summarize([reading(60, 17, 120, 360), reading(4, 247, 8, 1600), reading(60, 17, 120, 360)])

    expect(summary.fpsMedian).toBe(60)
    expect(summary.fpsLowest).toBe(4)
    expect(summary.worstFrameMs).toBe(247)
    expect(summary.longFrames).toBe(1)
    expect(summary.coreMsPerUpdate).toBeCloseTo(2320 / 248, 1)
    expect(summary.rig).toEqual({ drawables: 780, vertices: 41701, parameters: 281 })
  })

  it('returns nulls for a run without readings', () => {
    expect(summarize([])).toEqual({ windows: 0, fpsMedian: null, fpsLowest: null, worstFrameMs: null, longFrames: 0, coreMsPerUpdate: null, rig: null })
  })
})
