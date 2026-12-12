import type { PoseChannel, PoseTrack } from './body-pose'
import type { FeatureWindow } from './features'

import { describe, expect, it } from 'vitest'

import { POSE_CHANNELS } from './body-pose'
import { FEATURES, featureWindows } from './features'
import { frechet, sqrtm, symmetricEigen } from './linear'
import { fitClass, readRealism } from './model'

describe('linear algebra', () => {
  it('finds the eigenvalues of a symmetric matrix and squares back its root', () => {
    const m = [[4, 1, 0], [1, 3, 1], [0, 1, 2]]
    const { values } = symmetricEigen(m)
    expect(values.reduce((a, b) => a + b, 0)).toBeCloseTo(9, 10)
    expect(values.reduce((a, b) => a * b, 1)).toBeCloseTo(18, 9)
    const root = sqrtm(m)
    const squared = root.map(row => m[0].map((_, j) => row.reduce((sum, value, k) => sum + value * root[k][j], 0)))
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++)
        expect(squared[i][j]).toBeCloseTo(m[i][j], 9)
    }
  })

  it('reads the Fréchet distance of two Gaussians as 0 for one and the squared shift for a moved copy', () => {
    const s = [[2, 0.5], [0.5, 1]]
    expect(frechet([0, 0], s, [0, 0], s)).toBeCloseTo(0, 9)
    expect(frechet([0, 0], s, [3, 4], s)).toBeCloseTo(25, 9)
  })
})

/** Seeded noise so fitted windows vary like a population. */
function noise(seed: number) {
  let state = seed
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648
    return state / 2147483648 - 0.5
  }
}

function population(count: number, seed: number, shift: (i: number) => number = () => 0): FeatureWindow[] {
  const draw = noise(seed)
  return Array.from({ length: count }, (_, w) => ({ start: 2 * w, values: FEATURES.map((_, i) => i + draw() + shift(i)) }))
}

describe('readRealism', () => {
  const model = fitClass(population(400, 1), [population(60, 2), population(60, 4), population(60, 5)], { fit: ['a'], heldout: ['b', 'c', 'd'] })

  it('reads unseen windows of the fitted population as close as its held-out baseline', () => {
    const reading = readRealism(model, population(60, 3))
    expect(reading.groups.amount.ratio).toBeLessThan(2)
    expect(reading.groups.manner.ratio).toBeLessThan(2)
    expect(Math.max(...reading.features.map(f => Math.abs(f.z)))).toBeLessThan(1)
  })

  it('names the feature that moved, in its group, and leaves the other group alone', () => {
    const moved = FEATURES.findIndex(f => f.id === 'hand.frequency')
    const reading = readRealism(model, population(60, 3, i => (i === moved ? 1.5 : 0)))
    expect(reading.groups.manner.beyond).toBe(1)
    expect(reading.groups.manner.ratio).toBeGreaterThan(5)
    expect(reading.groups.amount.ratio).toBeLessThan(2)
    expect(reading.features[moved].z).toBeGreaterThan(4)
    expect(reading.groups.manner.farthest[0].drivers[0]).toMatch(/^hand\.frequency \+/)
  })

  it('keeps only the window baseline when the held-out takes are too short to fit their own', () => {
    // The 100STYLE stands, cut to their standing part, give held-out takes of 2 to 7 windows.
    const short = fitClass(population(400, 1), [population(7, 2), population(3, 4), population(2, 5)], { fit: ['a'], heldout: ['b', 'c', 'd'] })
    expect(short.groups.manner.baselineFrechet).toEqual([])
    const reading = readRealism(short, population(60, 3))
    expect(reading.groups.manner).toMatchObject({ beyond: null, ratio: null, baseline: { p50: null, max: null, takes: 0 } })
    expect(reading.groups.manner.outlying).toBeTypeOf('number')
  })
})

function track(seconds: number, value: (channel: PoseChannel, t: number) => number): PoseTrack {
  const hz = 60
  const frames = seconds * hz
  const values = new Float32Array(frames * POSE_CHANNELS.length)
  for (let f = 0; f < frames; f++)
    POSE_CHANNELS.forEach((c, i) => values[f * POSE_CHANNELS.length + i] = value(c, f / hz))
  return { hz, frames, values, times: Float64Array.from({ length: frames }, (_, f) => f / hz) }
}

const feature = (window: FeatureWindow, id: string) => window.values[FEATURES.findIndex(f => f.id === id)]

describe('featureWindows', () => {
  it('reads a frozen body as still, with no coupling and no frequency', () => {
    const held: Partial<Record<PoseChannel, number>> = { leftElbow: 0.4, rightElbow: 0.4, leftAbduct: 0.3, rightAbduct: 0.3 }
    const [first] = featureWindows(track(10, c => held[c] ?? 0))
    expect(feature(first, 'hand.stillness')).toBe(1)
    expect(feature(first, 'arm.bilateral')).toBe(0)
    expect(feature(first, 'hand.frequency')).toBe(0)
    expect(feature(first, 'hand.speed')).toBeCloseTo(0, 9)
  })

  it('reads a hand swinging at 0.75 Hz as moving at about that frequency, both hands in step', () => {
    const swing = (c: PoseChannel, t: number) => (c.endsWith('Flex') ? 0.4 + 0.3 * Math.sin(2 * Math.PI * 0.75 * t) : c.endsWith('Elbow') ? 0.6 : 0)
    const windows = featureWindows(track(12, swing))
    expect(windows).toHaveLength(Math.floor((12 * 60 - 3 - 240) / 120) + 1)
    // Velocity and acceleration of a sinusoid differ by 2 pi f; the swing's arc adds a little centripetal acceleration.
    expect(feature(windows[1], 'hand.frequency')).toBeGreaterThan(0.7)
    expect(feature(windows[1], 'hand.frequency')).toBeLessThan(0.85)
    expect(feature(windows[1], 'arm.bilateral')).toBeCloseTo(1, 6)
  })
})
