import type { BenchReading } from '../src/bench/protocol'

/** One run in a few numbers. Each is `null` when the run holds no reading that carries it. */
export interface BenchSummary {
  windows: number
  fpsMedian: number | null
  fpsLowest: number | null
  worstFrameMs: number | null
  longFrames: number
  /** Mean time of one Cubism Core update. */
  coreMsPerUpdate: number | null
  rig: { drawables: number, vertices: number, parameters: number } | null
}

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function round(value: number) {
  return Math.round(value * 10) / 10
}

export function summarize(readings: readonly BenchReading[]): BenchSummary {
  const fps = readings.map(reading => reading.frame.fps)
  const cores = readings.flatMap(reading => reading.core ? [reading.core] : [])
  const updates = cores.reduce((sum, core) => sum + core.updates, 0)
  const updateMs = cores.reduce((sum, core) => sum + core.updateMs, 0)
  const sized = cores.findLast(core => core.drawables > 0)

  return {
    windows: readings.length,
    fpsMedian: fps.length ? round(median(fps)) : null,
    fpsLowest: fps.length ? round(Math.min(...fps)) : null,
    worstFrameMs: readings.length ? Math.round(Math.max(...readings.map(reading => reading.frame.worstFrameMs))) : null,
    longFrames: readings.reduce((sum, reading) => sum + reading.frame.longFrames, 0),
    coreMsPerUpdate: updates ? round(updateMs / updates) : null,
    rig: sized ? { drawables: sized.drawables, vertices: sized.vertices, parameters: sized.parameters } : null,
  }
}
