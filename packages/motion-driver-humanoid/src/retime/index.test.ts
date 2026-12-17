import type { MotionTiming, TimeMap } from './index'

import { describe, expect, it } from 'vitest'

import { identityTimeMap, isIdentityTimeMap, planRetime, sourceAt, timeMapDuration } from './index'

/** The #331 clip: two seconds, a speech cue at 0.37 s, a beat at 0.83 s and a foot plant from 1.1 to 1.4 s. */
const CLIP: MotionTiming = { audio: 'common-start', points: [0.37, 0.83], intervals: [[1.1, 1.4]] }
/** A fast stretch between the cue and the beat gets three times its share of playback time. */
const pace = [{ start: 0.5, end: 0.7, weight: 3 }]

function samples(from: number, to: number, count = 64): number[] {
  return Array.from({ length: count + 1 }, (_, index) => from + (to - from) * index / count)
}

function strictlyIncreasing(values: readonly number[]): boolean {
  return values.every((value, index) => index === 0 || value > values[index - 1])
}

describe('planRetime', () => {
  it('keeps the original timing when the timing is unknown or the audio runs independently', () => {
    const unmarked = planRetime({ sourceSeconds: 2, timing: null, endSeconds: 2.2, pace })
    const independent = planRetime({ sourceSeconds: 2, timing: { ...CLIP, audio: 'independent' }, endSeconds: 2.2, pace })

    expect(unmarked).toEqual(identityTimeMap(2))
    expect(independent).toEqual(identityTimeMap(2))
    expect(isIdentityTimeMap(unmarked)).toBe(true)
    expect(timeMapDuration(independent)).toBe(2)
  })

  it('protects the cue, the beat and the whole plant, redistributes a free gap and stretches the free tail to 2.2 s', () => {
    const map = planRetime({ sourceSeconds: 2, timing: CLIP, endSeconds: 2.2, pace })

    expect(map.playback[0]).toBe(0)
    expect(map.source[0]).toBe(0)
    expect(strictlyIncreasing(map.playback)).toBe(true)
    expect(strictlyIncreasing(map.source)).toBe(true)
    expect(timeMapDuration(map)).toBe(2.2)
    expect(sourceAt(map, 2.2)).toBe(2)
    for (const point of [0.37, 0.83])
      expect(sourceAt(map, point)).toBe(point)
    for (const time of samples(1.1, 1.4))
      expect(sourceAt(map, time)).toBeCloseTo(time, 12)
    // The gap between the cue and the beat plays its fast stretch slower and the rest faster, with both ends fixed.
    expect(Math.max(...samples(0.37, 0.83).map(time => Math.abs(sourceAt(map, time) - time)))).toBeGreaterThan(0.02)
    // The tail after the plant runs slower: 0.6 source seconds over 0.8 playback seconds.
    expect(sourceAt(map, 1.8)).toBeCloseTo(1.4 + 0.4 * 0.6 / 0.8, 12)
    expect(isIdentityTimeMap(map)).toBe(false)
  })

  it('stretches only the free tail of a clip with no audio dependency and no pace', () => {
    const map = planRetime({ sourceSeconds: 2, timing: { audio: 'none', points: [], intervals: [[0.4, 0.9]] }, endSeconds: 3 })

    expect(map).toEqual({ playback: [0, 0.4, 0.9, 3], source: [0, 0.4, 0.9, 2] })
  })

  it('merges overlapping and touching protected spans and absorbs points inside them', () => {
    const map = planRetime({
      sourceSeconds: 2,
      timing: { audio: 'none', points: [0.5, 1.5], intervals: [[0.2, 0.6], [0.6, 0.8], [1.5, 1.7]] },
      endSeconds: 2.5,
    })

    expect(map).toEqual({ playback: [0, 0.2, 0.8, 1.5, 1.7, 2.5], source: [0, 0.2, 0.8, 1.5, 1.7, 2] })
  })

  it('gives a pace span its exact share of a free gap, however narrow the span', () => {
    const map = planRetime({ sourceSeconds: 2, timing: { audio: 'none', points: [1], intervals: [] }, pace: [{ start: 0.501, end: 0.502, weight: 3 }] })

    // The gap [0, 1] holds 0.999 s at weight 1 and 0.001 s at weight 3, all inside its 1 s of playback.
    expect(map.source).toEqual([0, 0.501, 0.502, 1, 2])
    expect(map.playback[1]).toBeCloseTo(0.501 / 1.002, 12)
    expect(map.playback[2] - map.playback[1]).toBeCloseTo(0.003 / 1.002, 12)
    expect(map.playback[3]).toBe(1)
  })

  it('uses the left edge of each half-open pace span even when no midpoint is representable', () => {
    const start = 1 + Number.EPSILON
    const end = start + Number.EPSILON
    const map = planRetime({
      sourceSeconds: 2,
      timing: { audio: 'none', points: [], intervals: [] },
      pace: [{ start, end, weight: 1 / Number.EPSILON }],
    })

    expect(map.playback[2] - map.playback[1]).toBeCloseTo(2 / 3, 12)
  })

  it('rejects weights that overflow or collapse distinct playback times', () => {
    for (const weight of [Number.MAX_VALUE, 1e30]) {
      expect(() => planRetime({
        sourceSeconds: 2,
        timing: { audio: 'none', points: [], intervals: [] },
        pace: [{ start: 0, end: 1.5, weight }],
      })).toThrow(RangeError)
    }
  })

  it('keeps the length of a clip whose protected time reaches its end', () => {
    const map: TimeMap = planRetime({ sourceSeconds: 2, timing: { audio: 'none', points: [2], intervals: [] }, endSeconds: 2.5, pace })

    expect(timeMapDuration(map)).toBe(2)
    expect(sourceAt(map, 2)).toBe(2)
  })

  it('refuses timing outside the clip, a shortened end and a pace that is not positive', () => {
    expect(() => planRetime({ sourceSeconds: 2, timing: { ...CLIP, points: [2.1] } })).toThrow(RangeError)
    expect(() => planRetime({ sourceSeconds: 2, timing: { ...CLIP, intervals: [[1.4, 1.1]] } })).toThrow(RangeError)
    expect(() => planRetime({ sourceSeconds: 2, timing: CLIP, endSeconds: 1.9 })).toThrow(RangeError)
    expect(() => planRetime({ sourceSeconds: 2, timing: CLIP, pace: [{ start: 0.5, end: 0.7, weight: 0 }] })).toThrow(RangeError)
  })
})
