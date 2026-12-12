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

/** `value` wrapped to a stride either way of 0, -0.5 to 0.5. */
export const wrapStride = (value: number) => value - Math.round(value)

/**
 * The turns of the walking hand the gait makes with each stride, each a sinusoid once a stride (`HandSwing.stride`)
 * timed against the hand's own swing forward (`handFore`):
 *
 * - `palm`: the palm's facing backward (`palmBack`), what a viewer sees.
 * - `forearm`: the palm's turn about the forearm against the elbow's bend (`twist`): the forearm's own roll.
 * - `arm`: the palm's facing less the forearm's roll, each a phasor of size and timing: what the whole arm's turn adds.
 */
export const HAND_TURNS = ['palm', 'forearm', 'arm'] as const
export type HandTurn = typeof HAND_TURNS[number]

/** What a hand's turns are read from: each series' sinusoid once a stride and where it peaks (`HandSwing`). */
type TurnSwings = Readonly<Record<'palmBack' | 'twist' | 'handFore', { readonly turn: number, readonly at: number }>>

/**
 * One hand's turn with the stride: `size`, degrees, the sinusoid's half range; `lag`, where it peaks, strides after the
 * hand's own swing forward peaks, -0.5 to 0.5. `arm` is the difference of the two others' sinusoids.
 */
export function handTurn(swings: TurnSwings, turn: HandTurn): { size: number, lag: number } {
  const phasor = (series: 'palmBack' | 'twist') => {
    const angle = 2 * Math.PI * (swings[series].at - swings.handFore.at)
    return { cos: swings[series].turn * Math.cos(angle), sin: swings[series].turn * Math.sin(angle) }
  }
  const z = turn === 'palm'
    ? phasor('palmBack')
    : turn === 'forearm'
      ? phasor('twist')
      : { cos: phasor('palmBack').cos - phasor('twist').cos, sin: phasor('palmBack').sin - phasor('twist').sin }
  return { size: Math.hypot(z.cos, z.sin), lag: wrapStride(Math.atan2(z.sin, z.cos) / (2 * Math.PI)) }
}

/** The two hands' turn together: the mean of their sizes and the circular mean of their lags; null without hands. */
export function bothTurns(sides: Readonly<Record<'left' | 'right', TurnSwings>> | null, turn: HandTurn): { size: number, lag: number } | null {
  if (!sides)
    return null
  const [left, right] = [handTurn(sides.left, turn), handTurn(sides.right, turn)]
  const lag = Math.atan2(Math.sin(2 * Math.PI * left.lag) + Math.sin(2 * Math.PI * right.lag), Math.cos(2 * Math.PI * left.lag) + Math.cos(2 * Math.PI * right.lag)) / (2 * Math.PI)
  return { size: (left.size + right.size) / 2, lag }
}

const finite = v.pipe(v.number(), v.finite())
const statistics = v.strictObject({ ...Object.fromEntries(WALK_HAND_KEYS.map(key => [key, finite])) as Record<WalkHandKey, typeof finite>, turn: finite, at: finite })
const hand = v.strictObject(Object.fromEntries(WALK_HAND_SERIES.map(series => [series, statistics])) as Record<WalkHandSeries, typeof statistics>)
const band = v.strictObject({ p5: finite, p25: finite, p50: finite, p75: finite, p95: finite })
const seriesBands = v.strictObject(Object.fromEntries(WALK_HAND_KEYS.map(key => [key, band])) as Record<WalkHandKey, typeof band>)
const walkHandsFitSchema = v.strictObject({
  kind: v.literal('walk-hands-fit'),
  version: v.literal(2),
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
  fit: v.strictObject({
    palmBack: v.strictObject({ value: finite, p5: finite, p95: finite }),
    /**
     * Each turn with the stride (`HAND_TURNS`): `size` the median over the takes of the take's size, beside the takes'
     * 5th and 95th percentiles; `lag` the circular mean over the takes of the take's lag, each take one vote whatever
     * its size, beside the takes' 5th and 95th percentiles about it and `concentration`, the length of the mean of the
     * takes' unit phasors: 1 when every take turns at one time of the stride, 0 when their times are spread evenly.
     */
    turns: v.strictObject(Object.fromEntries(HAND_TURNS.map(turn => [turn, v.strictObject({
      size: v.strictObject({ value: finite, p5: finite, p95: finite }),
      lag: v.strictObject({ value: finite, p5: finite, p95: finite, concentration: finite }),
    })])) as Record<HandTurn, v.StrictObjectSchema<{ size: v.StrictObjectSchema<Record<'value' | 'p5' | 'p95', typeof finite>, undefined>, lag: v.StrictObjectSchema<Record<'value' | 'p5' | 'p95' | 'concentration', typeof finite>, undefined> }, undefined>>),
  }),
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
  const side = (swings: Readonly<Record<WalkHandSeries, HandSwing>>) => Object.fromEntries(WALK_HAND_SERIES.map(series => [series, { ...Object.fromEntries(WALK_HAND_KEYS.map(key => [key, kept(handStatistic(swings[series], key))])), turn: kept(swings[series].turn), at: kept(swings[series].at) }])) as WalkHandsTake['left']
  return { clip, subject, strides: reading.strides, stepRate: kept(reading.stepRate), left: side(reading.sides.left), right: side(reading.sides.right) }
}

const both = (take: WalkHandsTake, series: WalkHandSeries, key: WalkHandKey) => (take.left[series][key] + take.right[series][key]) / 2
const bandOf = (values: readonly number[]): WalkHandsBand => ({ p5: stored(percentile(values, 0.05)), p25: stored(percentile(values, 0.25)), p50: stored(percentile(values, 0.5)), p75: stored(percentile(values, 0.75)), p95: stored(percentile(values, 0.95)) })

/** The fit over the takes, each take one vote and its value the mean of its two hands. */
export function fitWalkHands(takes: readonly WalkHandsTake[]): Pick<WalkHandsFit, 'fit' | 'bands'> {
  const palmBack = takes.map(take => both(take, 'palmBack', 'mean'))
  const spread = (values: readonly number[]) => ({ value: stored(percentile(values, 0.5)), p5: stored(percentile(values, 0.05)), p95: stored(percentile(values, 0.95)) })
  const turn = (name: HandTurn) => {
    const read = takes.map(take => bothTurns(take, name)!)
    const cos = read.reduce((sum, { lag }) => sum + Math.cos(2 * Math.PI * lag), 0) / read.length
    const sin = read.reduce((sum, { lag }) => sum + Math.sin(2 * Math.PI * lag), 0) / read.length
    const mean = Math.atan2(sin, cos) / (2 * Math.PI)
    const about = read.map(({ lag }) => wrapStride(lag - mean))
    return {
      size: spread(read.map(({ size }) => size)),
      lag: { value: stored(mean), p5: stored(mean + percentile(about, 0.05)), p95: stored(mean + percentile(about, 0.95)), concentration: stored(Math.hypot(cos, sin)) },
    }
  }
  return {
    fit: {
      palmBack: spread(palmBack),
      turns: Object.fromEntries(HAND_TURNS.map(name => [name, turn(name)])) as WalkHandsFit['fit']['turns'],
    },
    bands: Object.fromEntries(WALK_HAND_SERIES.map(series => [series, Object.fromEntries(WALK_HAND_KEYS.map(key => [key, bandOf(takes.map(take => both(take, series, key)))]))])) as WalkHandsFit['bands'],
  }
}

export const WALK_HANDS_FIT_FILE = new URL('../../../fixtures/motion3d/walk-hands-v2.json', import.meta.url)
export const WALK_HANDS_CLIPS_FILE = new URL('../../../fixtures/motion3d/walk-hands-clips.json', import.meta.url)

export function readWalkHandsFit(file: URL | string = WALK_HANDS_FIT_FILE): WalkHandsFit {
  return v.parse(walkHandsFitSchema, JSON.parse(readFileSync(file, 'utf8')))
}
