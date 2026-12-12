import type { HandSwing, WalkHandSeries, WalkHandsReading } from './read'

import { readFileSync } from 'node:fs'

import * as v from 'valibot'

import { percentile } from '../gate/bands'
import { WALK_HAND_SERIES } from './read'

/** The statistics of a series the fixture keeps for each take and bands over the takes. */
export const WALK_HAND_KEYS = ['mean', 'range', 'stride', 'step', 'above', 'drift', 'speed', 'residual'] as const
export type WalkHandKey = typeof WALK_HAND_KEYS[number]

/** One statistic of one hand's series: `range` is the mean stride's, `front` plus `back`. */
export function handStatistic(swing: HandSwing, key: WalkHandKey): number {
  return key === 'range' ? swing.front + swing.back : swing[key]
}

/** The mean of the two hands' statistic; null when the reading holds no hands. */
export function bothHands(sides: WalkHandsReading['sides'], series: WalkHandSeries, key: WalkHandKey): number | null {
  if (!sides)
    return null
  return (handStatistic(sides.left[series], key) + handStatistic(sides.right[series], key)) / 2
}

const finite = v.pipe(v.number(), v.finite())
const statistics = v.strictObject(Object.fromEntries(WALK_HAND_KEYS.map(key => [key, finite])) as Record<WalkHandKey, typeof finite>)
const hand = v.strictObject(Object.fromEntries(WALK_HAND_SERIES.map(series => [series, statistics])) as Record<WalkHandSeries, typeof statistics>)
const band = v.strictObject({ p5: finite, p25: finite, p50: finite, p75: finite, p95: finite })
const seriesBands = v.strictObject(Object.fromEntries(WALK_HAND_KEYS.map(key => [key, band])) as Record<WalkHandKey, typeof band>)
const walkHandsFitSchema = v.strictObject({
  kind: v.literal('walk-hands-fit'),
  version: v.literal(1),
  source: v.strictObject({
    manifestSha256: v.string(),
    datasets: v.array(v.strictObject({ id: v.string(), licence: v.string(), url: v.string() })),
  }),
  /** One capture walk each, read by `readWalkHands`: derived statistics only, never its frames. */
  takes: v.array(v.strictObject({ clip: v.string(), subject: v.string(), strides: finite, stepRate: finite, left: hand, right: hand })),
  /**
   * `palmBack` is how far the walking palm faces backward, degrees (`WALK_HAND_SERIES`): the median over the takes of
   * each take's mean, a take's value the mean of its two hands, beside the takes' 5th and 95th percentiles.
   */
  fit: v.strictObject({ palmBack: v.strictObject({ value: finite, p5: finite, p95: finite }) }),
  /** For each series and statistic, the percentiles over the takes, a take's value the mean of its two hands. */
  bands: v.strictObject(Object.fromEntries(WALK_HAND_SERIES.map(series => [series, seriesBands])) as Record<WalkHandSeries, typeof seriesBands>),
})
export type WalkHandsFit = v.InferOutput<typeof walkHandsFitSchema>
export type WalkHandsTake = WalkHandsFit['takes'][number]
export type WalkHandsBand = v.InferOutput<typeof band>

/** A take's statistics are stored to a ten-thousandth and fitted values to a thousandth, so the generator's copy is exact. */
const round = (digits: number) => (value: number) => Math.round(value * 10 ** digits) / 10 ** digits + 0
const kept = round(4)
const stored = round(3)

/** A take's statistics as the fixture keeps them; null when the reading holds no hands. */
export function takeOf(clip: string, subject: string, reading: WalkHandsReading): WalkHandsTake | null {
  if (!reading.sides || reading.stepRate === null)
    return null
  const side = (swings: Readonly<Record<WalkHandSeries, HandSwing>>) => Object.fromEntries(WALK_HAND_SERIES.map(series => [series, Object.fromEntries(WALK_HAND_KEYS.map(key => [key, kept(handStatistic(swings[series], key))]))])) as WalkHandsTake['left']
  return { clip, subject, strides: reading.strides, stepRate: kept(reading.stepRate), left: side(reading.sides.left), right: side(reading.sides.right) }
}

const both = (take: WalkHandsTake, series: WalkHandSeries, key: WalkHandKey) => (take.left[series][key] + take.right[series][key]) / 2
const bandOf = (values: readonly number[]): WalkHandsBand => ({ p5: stored(percentile(values, 0.05)), p25: stored(percentile(values, 0.25)), p50: stored(percentile(values, 0.5)), p75: stored(percentile(values, 0.75)), p95: stored(percentile(values, 0.95)) })

/** The fit over the takes, each take one vote and its value the mean of its two hands. */
export function fitWalkHands(takes: readonly WalkHandsTake[]): Pick<WalkHandsFit, 'fit' | 'bands'> {
  const palmBack = takes.map(take => both(take, 'palmBack', 'mean'))
  return {
    fit: { palmBack: { value: stored(percentile(palmBack, 0.5)), p5: stored(percentile(palmBack, 0.05)), p95: stored(percentile(palmBack, 0.95)) } },
    bands: Object.fromEntries(WALK_HAND_SERIES.map(series => [series, Object.fromEntries(WALK_HAND_KEYS.map(key => [key, bandOf(takes.map(take => both(take, series, key)))]))])) as WalkHandsFit['bands'],
  }
}

export const WALK_HANDS_FIT_FILE = new URL('../../../fixtures/motion3d/walk-hands-v1.json', import.meta.url)
export const WALK_HANDS_CLIPS_FILE = new URL('../../../fixtures/motion3d/walk-hands-clips.json', import.meta.url)

export function readWalkHandsFit(file: URL | string = WALK_HANDS_FIT_FILE): WalkHandsFit {
  return v.parse(walkHandsFitSchema, JSON.parse(readFileSync(file, 'utf8')))
}
