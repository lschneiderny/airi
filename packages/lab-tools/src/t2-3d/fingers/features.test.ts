import type { HandTrack } from './read'

import { describe, expect, it } from 'vitest'

import { handFeatures } from './features'
import { HAND_JOINTS } from './read'

const HZ = 60

/** A still hand that closes every finger by `size` degrees over `seconds` at each of `starts`, then holds. */
function track(seconds: number, starts: readonly number[], size: number, move: number): HandTrack {
  const frames = seconds * HZ
  const joints = new Float32Array(frames * HAND_JOINTS.length)
  for (let f = 0; f < frames; f++) {
    const t = f / HZ
    const done = starts.filter(s => t >= s + move).length
    const active = starts.find(s => t >= s && t < s + move)
    const flex = 10 + size * (done + (active === undefined ? 0 : (1 - Math.cos(Math.PI * (t - active) / move)) / 2))
    for (let j = 0; j < 8; j++)
      joints[f * HAND_JOINTS.length + j] = flex
  }
  return { joints, wrist: new Float32Array(frames * 3) }
}

describe('handFeatures', () => {
  it('counts each move, its length and size, and the still time between', () => {
    const features = handFeatures(track(60, [10, 25, 40], 8, 0.5), 60 * HZ, HZ)
    expect(features.movesPerMinute).toBe(3)
    // A move spans the time the hand is faster than the thresholds, so its slow ends fall outside it.
    expect(features.moveSizeP50).toBeGreaterThan(6.5)
    expect(features.moveSizeP50).toBeLessThanOrEqual(8)
    expect(features.moveSecondsP50).toBeGreaterThan(0.2)
    expect(features.moveSecondsP50).toBeLessThan(0.6)
    expect(features.holdP50).toBeGreaterThan(14)
    expect(features.stillShare).toBeGreaterThan(0.95)
    // Every finger moves together.
    expect(features.neighbourCorrelation).toBeCloseTo(1, 6)
    expect(features.closureP5).toBeCloseTo(10, 6)
    expect(features.closureP95).toBeCloseTo(34, 6)
  })

  it('reads a hand that never moves as still, with no moves', () => {
    const features = handFeatures(track(10, [], 0, 1), 10 * HZ, HZ)
    expect(features.movesPerMinute).toBe(0)
    expect(features.stillShare).toBe(1)
    expect(features.holdP50).toBeNaN()
  })
})
