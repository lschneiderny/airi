import type { FingerTrack, HandSide, HandTrack } from './read'

import { FLEX_JOINTS, HAND_JOINTS, HAND_SIDES } from './read'

/**
 * How the reading finds a finger move. The joints are smoothed over `smooth` seconds (a centred mean), so capture jitter
 * and quantisation do not read as motion. The hand's speed is the root mean square of its eight flexion rates. A move
 * starts when that speed rises above `enter` degrees per second and ends when it falls below `exit`; moves shorter than
 * `shortest` seconds are dropped, and moves less than `merge` seconds apart are one move. The hand is still below
 * `still`. The wrist moves above `wrist` arm lengths per second.
 */
export const MOVE = { smooth: 0.1, enter: 10, exit: 5, shortest: 0.05, merge: 0.15, still: 3, wrist: 0.15 } as const

export interface HandMove {
  /** Frames, start inclusive, end exclusive. */
  readonly start: number
  readonly end: number
  /** Root mean square of the eight flexion changes from the move's start to its end, degrees. */
  readonly size: number
}

export interface HandFeatures {
  /** Finger moves per minute. */
  readonly movesPerMinute: number
  /** Share of time the hand is still (`MOVE.still`). */
  readonly stillShare: number
  /** The hand's speed, median and 95th percentile, degrees per second. */
  readonly speedP50: number
  readonly speedP95: number
  /** Median time between moves, seconds; NaN with fewer than two moves. */
  readonly holdP50: number
  /** Median move duration, seconds, and median move size, degrees; NaN without moves. */
  readonly moveSecondsP50: number
  readonly moveSizeP50: number
  /** Mean correlation of knuckle flexion rates between neighbouring fingers, and between the index and little fingers. */
  readonly neighbourCorrelation: number
  readonly farCorrelation: number
  /** Share of moves that start while the wrist moves (`MOVE.wrist`); NaN without moves. */
  readonly wristLinked: number
  /** Mean flexion of each joint and the mean spread, degrees, in `HAND_JOINTS` order. */
  readonly posture: readonly number[]
  /** The hand's closure (the mean of its eight flexions), 5th and 95th percentile, degrees. */
  readonly closureP5: number
  readonly closureP95: number
}

export const FEATURE_IDS = ['movesPerMinute', 'stillShare', 'speedP50', 'speedP95', 'holdP50', 'moveSecondsP50', 'moveSizeP50', 'neighbourCorrelation', 'farCorrelation', 'wristLinked', 'closureP5', 'closureP95'] as const
export type FeatureId = typeof FEATURE_IDS[number]

export function quantile(values: ArrayLike<number>, q: number): number {
  const sorted = Float64Array.from(values).filter(v => Number.isFinite(v)).sort()
  if (!sorted.length)
    return Number.NaN
  const at = q * (sorted.length - 1)
  const low = Math.floor(at)
  return sorted[low] + (sorted[Math.min(sorted.length - 1, low + 1)] - sorted[low]) * (at - low)
}

function correlation(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let ma = 0
  let mb = 0
  for (let i = 0; i < a.length; i++) {
    ma += a[i]
    mb += b[i]
  }
  ma /= a.length
  mb /= b.length
  let ab = 0
  let aa = 0
  let bb = 0
  for (let i = 0; i < a.length; i++) {
    ab += (a[i] - ma) * (b[i] - mb)
    aa += (a[i] - ma) ** 2
    bb += (b[i] - mb) ** 2
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : Number.NaN
}

/** A centred moving mean of `width` frames over a strided column. */
function smoothColumn(values: ArrayLike<number>, frames: number, stride: number, column: number, width: number): Float64Array {
  const half = Math.floor(width / 2)
  const out = new Float64Array(frames)
  for (let f = 0; f < frames; f++) {
    let sum = 0
    let n = 0
    for (let k = Math.max(0, f - half); k <= Math.min(frames - 1, f + half); k++) {
      sum += values[k * stride + column]
      n++
    }
    out[f] = sum / n
  }
  return out
}

/** Central-difference rate of a series, per second. */
function rate(series: Float64Array, hz: number): Float64Array {
  const out = new Float64Array(series.length)
  for (let f = 0; f < series.length; f++) {
    const a = series[Math.max(0, f - 1)]
    const b = series[Math.min(series.length - 1, f + 1)]
    const span = Math.min(series.length - 1, f + 1) - Math.max(0, f - 1)
    out[f] = span > 0 ? (b - a) * hz / span : 0
  }
  return out
}

/** The hand's smoothed flexions (eight series), its speed, and the wrist's speed. */
export function handSignals(hand: HandTrack, frames: number, hz: number) {
  const width = Math.max(1, Math.round(MOVE.smooth * hz))
  const flex = Array.from({ length: FLEX_JOINTS }, (_, j) => smoothColumn(hand.joints, frames, HAND_JOINTS.length, j, width))
  const rates = flex.map(series => rate(series, hz))
  const speed = new Float64Array(frames)
  for (let f = 0; f < frames; f++) {
    let sum = 0
    for (const r of rates)
      sum += r[f] ** 2
    speed[f] = Math.sqrt(sum / rates.length)
  }
  const wristAxes = [0, 1, 2].map(axis => rate(smoothColumn(hand.wrist, frames, 3, axis, width), hz))
  const wrist = Float64Array.from({ length: frames }, (_, f) => Math.hypot(wristAxes[0][f], wristAxes[1][f], wristAxes[2][f]))
  return { flex, rates, speed, wrist }
}

/** Finds the finger moves in a hand's speed (`MOVE`). */
export function findMoves(speed: Float64Array, flex: readonly Float64Array[], hz: number): HandMove[] {
  const spans: [number, number][] = []
  let open = -1
  for (let f = 0; f < speed.length; f++) {
    if (open < 0 && speed[f] > MOVE.enter) {
      open = f
    }
    else if (open >= 0 && speed[f] < MOVE.exit) {
      spans.push([open, f])
      open = -1
    }
  }
  if (open >= 0)
    spans.push([open, speed.length])
  const merged: [number, number][] = []
  for (const span of spans) {
    const last = merged.at(-1)
    if (last && (span[0] - last[1]) / hz < MOVE.merge)
      last[1] = span[1]
    else
      merged.push([...span])
  }
  return merged.filter(([start, end]) => (end - start) / hz >= MOVE.shortest).map(([start, end]) => {
    let sum = 0
    for (const series of flex)
      sum += (series[end - 1] - series[start]) ** 2
    return { start, end, size: Math.sqrt(sum / flex.length) }
  })
}

/** Reads one hand's features over `frames` at `hz`. */
export function handFeatures(hand: HandTrack, frames: number, hz: number): HandFeatures {
  const { flex, rates, speed, wrist } = handSignals(hand, frames, hz)
  const moves = findMoves(speed, flex, hz)
  const minutes = frames / hz / 60
  let still = 0
  for (const s of speed)
    still += s < MOVE.still ? 1 : 0
  const holds = moves.slice(1).map((move, i) => (move.start - moves[i].end) / hz)
  const closure = Float64Array.from({ length: frames }, (_, f) => flex.reduce((sum, series) => sum + series[f], 0) / flex.length)
  const posture = HAND_JOINTS.map((_, j) => {
    let sum = 0
    let n = 0
    for (let f = 0; f < frames; f++) {
      const value = hand.joints[f * HAND_JOINTS.length + j]
      if (Number.isFinite(value)) {
        sum += value
        n++
      }
    }
    return n ? sum / n : Number.NaN
  })
  return {
    movesPerMinute: minutes > 0 ? moves.length / minutes : Number.NaN,
    stillShare: frames ? still / frames : Number.NaN,
    speedP50: quantile(speed, 0.5),
    speedP95: quantile(speed, 0.95),
    holdP50: holds.length ? quantile(holds, 0.5) : Number.NaN,
    moveSecondsP50: moves.length ? quantile(moves.map(m => (m.end - m.start) / hz), 0.5) : Number.NaN,
    moveSizeP50: moves.length ? quantile(moves.map(m => m.size), 0.5) : Number.NaN,
    neighbourCorrelation: (correlation(rates[0], rates[1]) + correlation(rates[1], rates[2]) + correlation(rates[2], rates[3])) / 3,
    farCorrelation: correlation(rates[0], rates[3]),
    wristLinked: moves.length ? moves.filter(m => wrist[m.start] > MOVE.wrist).length / moves.length : Number.NaN,
    posture,
    closureP5: quantile(closure, 0.05),
    closureP95: quantile(closure, 0.95),
  }
}

export function fingerFeatures(track: FingerTrack): Record<HandSide, HandFeatures> {
  return Object.fromEntries(HAND_SIDES.map(side => [side, handFeatures(track.hands[side], track.frames, track.hz)])) as Record<HandSide, HandFeatures>
}
