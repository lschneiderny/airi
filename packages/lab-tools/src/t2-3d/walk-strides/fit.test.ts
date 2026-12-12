import type { LegSide } from '../walk-legs/fit'
import type { StrideSpread, WalkStride, WalkStridePart, WalkStridesStyle } from './fit'

import process from 'node:process'

import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'

import { WALK_PACE_FIT, WALK_STRIDE_FIT } from '@proj-airi/motion-driver-humanoid/locomotion'
import { describe, expect, it } from 'vitest'

import { fitWalkStridesFromCapture } from '../cli/walk-strides'
import { readManifest } from '../reference/manifest'
import { carryOf, carryRead, fitWalkStrides, readWalkStridesFit, strideStatistics, WALK_PACE_KEYS, WALK_STRIDE_PARTS, WALK_STRIDE_SWINGS, WALK_STRIDE_TOGETHER_KEYS, WALK_STRIDE_TURNS, WALK_STRIDE_VARIED, WALK_TRAVEL_PACE } from './fit'

const manifestPath = fileURLToPath(new URL('../../../fixtures/motion3d/realism-clips.json', import.meta.url))
const mocapDir = process.env.AIRI_QA_MOCAP_DIR

describe('the gait\'s stride form', () => {
  it('holds the values of the committed fit for each part it varies', () => {
    const { fit } = readWalkStridesFit()
    const held = (kind: 'size' | 'timing', part: typeof WALK_STRIDE_VARIED[number] | typeof WALK_STRIDE_TURNS[number]) => ({ change: fit[kind][part].change.value, carry: fit[kind][part].carry.value })
    const parts = Object.fromEntries([...WALK_STRIDE_VARIED, ...WALK_STRIDE_TURNS].map(part => [part, { size: held('size', part), timing: held('timing', part) }]))
    // The pelvis travel draws its own change net of what the stride's pace adds to it.
    expect(WALK_STRIDE_FIT).toEqual({ ...parts, travel: { ...parts.travel, size: { ...parts.travel.size, change: fit.travelNet.change.value } } })
  })

  it('holds the values of the committed fit for the stride\'s own time and length', () => {
    const { fit } = readWalkStridesFit()
    expect(WALK_PACE_FIT).toEqual({ time: { change: fit.size.time.change.value, carry: fit.size.time.carry.value }, length: { change: fit.size.length.change.value, carry: fit.size.length.carry.value } })
  })
})

describe('the committed walk strides fit', () => {
  it('is the fit of the listed styles, one style for each walk clip of the realism manifest', async () => {
    const committed = readWalkStridesFit()
    const manifest = await readManifest(manifestPath)
    const walks = manifest.clips.filter(clip => clip.class === 'walk')
    expect(committed.styles.map(style => style.clip)).toEqual(walks.map(clip => `${clip.dataset}:${basename(clip.file, '.bvh')}`))
    expect({ fit: committed.fit, bands: committed.bands }).toEqual(fitWalkStrides(committed.styles))
  })

  it.runIf(mocapDir)('is what the capture walks read', async () => {
    const committed = readWalkStridesFit()
    const rebuilt = await fitWalkStridesFromCapture(mocapDir ?? '', await readManifest(manifestPath), new AbortController().signal)
    expect(rebuilt.styles.map(style => style.clip)).toEqual(committed.styles.map(style => style.clip))
    for (const [i, style] of rebuilt.styles.entries()) {
      const stored = committed.styles[i]
      expect([style.strides, style.pairs, style.triples], style.clip).toEqual([stored.strides, stored.pairs, stored.triples])
      for (const key of WALK_PACE_KEYS)
        expect(style.pace[key], `${style.clip} ${key}`).toBeCloseTo(stored.pace[key], 9)
      for (const part of WALK_STRIDE_PARTS)
        expect(style.size[part].change, `${style.clip} size ${part}`).toBeCloseTo(stored.size[part].change, 9)
      for (const part of WALK_STRIDE_SWINGS)
        expect(style.timing[part].change, `${style.clip} timing ${part}`).toBeCloseTo(stored.timing[part].change, 9)
      expect([style.travelPace.n, style.travelPace.yy], `${style.clip} travel's pace`).toEqual([stored.travelPace.n, expect.closeTo(stored.travelPace.yy, 9)])
    }
    expect(rebuilt.fit).toEqual(committed.fit)
  }, 300000)
})

/** A stride of the left foot in walking span 0 at 1 L/s on a straight path, with the given sizes and peaks. */
function stride(index: number, size: Partial<Record<WalkStridePart, number>>, at: Partial<Record<WalkStridePart, number>> = {}, turn = 0, side: LegSide = 'left'): WalkStride {
  const sizes = { ...Object.fromEntries([...WALK_STRIDE_PARTS, 'otherUpperArm'].map(part => [part, 1])), time: 1, length: 1, ...size } as WalkStride['size']
  const ats = { ...Object.fromEntries([...WALK_STRIDE_PARTS, 'otherUpperArm'].map(part => [part, 0])), ...at } as WalkStride['at']
  return { span: 0, side, index, speed: sizes.length / sizes.time, turn, size: sizes, at: ats, steps: null }
}

describe('strideStatistics', () => {
  it('reads how much a size and a timing change from one steady stride to the next, and how much of it carries', () => {
    // The upper arm alternates between 1 and 1.2 and peaks 0.05 of a stride later every other stride.
    const strides = Array.from({ length: 9 }, (_, k) => stride(k + 1, { upperArm: k % 2 ? 1.2 : 1 }, { upperArm: k % 2 ? 0.05 : 0 }))
    const reading = strideStatistics(strides)
    if (!reading)
      throw new Error('no steady pair')
    expect([reading.strides, reading.pairs, reading.triples]).toEqual([9, 8, 7])
    expect(reading.size.upperArm.change).toBeCloseTo(0.4 / 2.2 / Math.SQRT2, 9)
    expect(reading.timing.upperArm.change).toBeCloseTo(0.05 / Math.SQRT2, 9)
    // Strides two apart are alike: each stride takes back all of the last one's difference.
    expect(carryOf([{ triples: reading.triples, spread: reading.size.upperArm }])).toBeCloseTo(-1, 9)
    expect(reading.size.elbow).toEqual({ change: 0, one: 0, two: 0 })
    expect(reading.pace).toEqual({ speed: 1, cadence: 2, stepLength: 0.5, walkRatio: 0.25 })
  })

  it('takes the nearest peak of a swing that comes round twice a stride', () => {
    // A chest that peaks at 0 and at 0.45 of a stride, which is 0.05 before its second peak at 0.5.
    const reading = strideStatistics([stride(1, {}, { chest: 0 }), stride(2, {}, { chest: 0.45 })])
    expect(reading?.timing.chest.change).toBeCloseTo(0.05 / Math.SQRT2, 9)
  })

  it('pairs only consecutive strides of one foot whose path keeps its curve and its speed', () => {
    const turning = [stride(1, {}), stride(2, {}, {}, 15), stride(3, {}, {}, 15)]
    expect(strideStatistics(turning)?.pairs).toBe(1)
    const faster = [stride(1, {}), stride(2, { length: 1.2 })]
    expect(strideStatistics(faster)).toBeNull()
    expect(strideStatistics([stride(1, {}), stride(3, {})])).toBeNull()
    expect(strideStatistics([stride(1, {}), stride(2, {}, {}, 0, 'right')])).toBeNull()
  })

  it('reads two parts that grow together as together, and two that go their own way as apart', () => {
    const grow = [1, 1.2, 1.1, 1.3, 1]
    const together = strideStatistics(grow.map((value, k) => stride(k + 1, { upperArm: value, elbow: value, chest: grow[(k + 2) % grow.length] })))
    expect(together?.together.armForearm.size).toBeCloseTo(1, 9)
    expect(Math.abs(together?.together.armChest.size ?? 1)).toBeLessThan(0.6)
  })
})

describe('carryOf', () => {
  it('weighs each walk by its runs of three, its differences taken over its own change', () => {
    const walk = (change: number, carry: number): StrideSpread => ({ change, one: change ** 2, two: change ** 2 * (1 + carry) })
    expect(carryOf([{ triples: 10, spread: walk(0.1, 0.4) }, { triples: 10, spread: walk(3, 0) }])).toBeCloseTo(0.2, 9)
    expect(carryOf([{ triples: 30, spread: walk(0.1, 0.4) }, { triples: 10, spread: walk(3, 0) }])).toBeCloseTo(0.3, 9)
    expect(carryOf([{ triples: 10, spread: walk(0, 0) }])).toBe(0)
    expect(carryRead([{ triples: 10, spread: walk(0, 0) }])).toBeNull()
    expect(carryRead([{ triples: 0, spread: walk(0.1, 0.4) }])).toBeNull()
  })
})

describe('fitWalkStrides', () => {
  it('fits each change as the styles\' median, stored to a thousandth', () => {
    const spread = (change: number): StrideSpread => ({ change, one: change ** 2, two: change ** 2 * 1.3 })
    const style = (change: number): WalkStridesStyle => ({
      clip: 'style',
      strides: 20,
      pairs: 18,
      triples: 16,
      pace: Object.fromEntries(WALK_PACE_KEYS.map(key => [key, change])) as WalkStridesStyle['pace'],
      size: Object.fromEntries(WALK_STRIDE_PARTS.map(part => [part, spread(change)])) as WalkStridesStyle['size'],
      timing: Object.fromEntries(WALK_STRIDE_SWINGS.map(part => [part, spread(change / 10)])) as WalkStridesStyle['timing'],
      together: Object.fromEntries(WALK_STRIDE_TOGETHER_KEYS.map(key => [key, { size: 0, timing: 0 }])) as WalkStridesStyle['together'],
      // Ten pairs whose travel differs by the stride time's difference, plus a part of its own whose change is `change`.
      travelPace: { xx: WALK_TRAVEL_PACE.map((_, i) => WALK_TRAVEL_PACE.map((_, j) => i === j ? 10 : 0)), xy: WALK_TRAVEL_PACE.map((_, i) => i === 0 ? 10 : 0), yy: 10 + 20 * change ** 2, n: 10 },
    })
    const { fit, bands } = fitWalkStrides([style(0.1), style(0.2234), style(0.4)])
    expect(fit.travelNet.coefficients).toEqual([1, 0, 0, 0, 0, 0])
    expect(fit.travelNet.change.value).toBe(0.223)
    expect(fit.size.upperArm.change.value).toBe(0.223)
    expect(fit.size.upperArm.carry).toEqual({ value: 0.3, p5: 0.3, p95: 0.3 })
    expect(fit.timing.chest.change.value).toBe(0.022)
    expect(bands.size.upperArm.p50).toBeCloseTo(0.2234, 9)
  })
})
