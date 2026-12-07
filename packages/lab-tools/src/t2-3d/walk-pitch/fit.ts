import type { DecodedMotionTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import type { CapturedChannel } from '../captured/library'

import { readFileSync } from 'node:fs'

import { MOTION_TRACE_CHANNELS } from '@proj-airi/motion-driver-humanoid/motion-trace'
import { DEG, HZ } from '@proj-airi/qa-tools/t2-3d/metrics/math'

import * as v from 'valibot'

import { CAPTURED_CHANNELS } from '../captured/library'
import { CapturedSolver } from '../captured/solve'
import { percentile } from '../gate/bands'
import { prepareTrace } from '../metrics'
import { gaitSteps, jointPositions } from '../metrics/gait'
import { steadyStretches, strideComponents, tilt } from '../reports/walk-head'

/**
 * What the fit holds for a walk's pitch with each step. The first four are links of the body performer's chain, each as
 * it turns against the link below (`lowerPitch`, `midPitch`, `upperPitch` and `neckPitch` of `CAPTURED_CHANNELS`; the
 * lower trunk against the direction of travel). The head is read as it faces the world, because that is what a viewer
 * sees: the tilt of its vertical axis toward the direction of travel, as `walk-form`'s head line reads it (`tilt`).
 * The five links' pitches do not add up to it where a link also turns and rolls, and in capture they miss it by up to
 * 0.5 degrees. A generator gives the head's own link what the four links below leave of it.
 */
export const WALK_PITCH_PARTS = ['lower', 'mid', 'upper', 'neck', 'headInWorld'] as const
export type WalkPitchPart = typeof WALK_PITCH_PARTS[number]

/**
 * One sinusoid of the step phase: `degrees * cos(2 pi (phase - lag))`, positive forward, where `phase` counts steps and
 * is whole at a heel strike as the lab reads one, the foot's furthest reach ahead (`gaitSteps`). So the part is most
 * forward `lag` steps after that reach; a negative lag is before it.
 */
export interface StepPitch {
  readonly degrees: number
  readonly lag: number
}

export interface WalkPitchReading {
  readonly strides: number
  /** Steps per second over every stretch together; null without a stretch. */
  readonly stepRate: number | null
  /** Null when the trace holds no walking span of enough strides. */
  readonly parts: Readonly<Record<WalkPitchPart, StepPitch>> | null
}

/** The solver's channels the four links' pitch is read from, in chain order. */
const LINKS: readonly CapturedChannel[] = ['lowerPitch', 'midPitch', 'upperPitch', 'neckPitch']
const LINK_INDEX = LINKS.map(channel => CAPTURED_CHANNELS.indexOf(channel))

/**
 * A trace's pitch with each step, part by part. The four links are read through the lab solver that turns a pose into
 * the performer's channels (`CapturedSolver`), the head from its orientation in the world. Each part is the sinusoid at
 * the step rate of its series over every walking span of four strides or more, without the span's first and last stride
 * and with its turns left in (`steadyStretches`), fitted together with a mean, a drift and the sinusoid once a stride
 * (`strideComponents`). Over several spans, weighted by strides, a part's size is the mean of the spans' sizes, as
 * `walk-form` reads its statistics, and its lag is the direction of the spans' mean sinusoid: spans that disagree on
 * the lag do not shrink the size. A capture walk and a headless run read alike.
 */
export function readWalkPitch(input: DecodedMotionTrace): WalkPitchReading {
  const p = prepareTrace(input)
  const gait = gaitSteps(p, jointPositions(p))
  const stretches = steadyStretches(gait, [])
  const strides = stretches.reduce((sum, stretch) => sum + stretch.strides, 0)
  const head = p.orientations.head
  if (!strides || !head)
    return { strides: 0, stepRate: null, parts: null }
  // A prepared frame is a recorded frame from `scoredFrom` on; the solver takes the recorded one.
  const width = MOTION_TRACE_CHANNELS.length
  const recordedTime = (frame: number) => input.channels[frame * width]
  let first = 0
  while (first < input.trace.frames - 1 && recordedTime(first) < input.trace.scoredFrom)
    first++
  const solver = new CapturedSolver(input, null)
  const row = new Float32Array(CAPTURED_CHANNELS.length)
  const sums = WALK_PITCH_PARTS.map(() => ({ size: 0, cos: 0, sin: 0 }))
  for (const stretch of stretches) {
    const series = WALK_PITCH_PARTS.map((): number[] => [])
    for (const frame of stretch.frames) {
      if (Math.abs(recordedTime(first + frame) - p.times[frame]) > 1e-4)
        throw new Error(`${input.trace.rig.id} is not recorded at ${HZ} Hz, so its frames cannot be solved one by one`)
      const path = gait.path[frame]
      solver.solve(first + frame, path, row, 0)
      LINK_INDEX.forEach((channel, link) => series[link].push(row[channel] * DEG))
      series[4].push(tilt(head[frame], up => up[0] * Math.sin(path) + up[2] * Math.cos(path)))
    }
    series.forEach((values, part) => {
      // The phase is 2 pi a stride, so the step's sinusoid is the one at twice it.
      const [cos, sin] = strideComponents(values, stretch.phase).step
      sums[part].size += Math.hypot(cos, sin) * stretch.strides
      sums[part].cos += cos * stretch.strides
      sums[part].sin += sin * stretch.strides
    })
  }
  const parts = Object.fromEntries(WALK_PITCH_PARTS.map((part, k) => {
    const { size, cos, sin } = sums[k]
    return [part, { degrees: size / strides, lag: Math.atan2(sin, cos) / (2 * Math.PI) }]
  })) as Record<WalkPitchPart, StepPitch>
  return { strides, stepRate: 2 * strides * HZ / stretches.reduce((sum, stretch) => sum + stretch.to - stretch.from, 0), parts }
}

const finite = v.pipe(v.number(), v.finite())
const stepPitch = v.strictObject({ degrees: finite, lag: finite })
const parts = <T extends v.GenericSchema>(schema: T) => v.strictObject(Object.fromEntries(WALK_PITCH_PARTS.map(part => [part, schema])) as Record<WalkPitchPart, T>)
const walkPitchFitSchema = v.strictObject({
  kind: v.literal('walk-pitch-fit'),
  version: v.literal(1),
  source: v.strictObject({
    manifestSha256: v.string(),
    datasets: v.array(v.strictObject({ id: v.string(), licence: v.string(), url: v.string() })),
  }),
  /** One capture style each: derived statistics only, never its frames. */
  styles: v.array(v.strictObject({ clip: v.string(), strides: finite, stepRate: finite, parts: parts(stepPitch) })),
  /**
   * Each fitted value with the spread it was fitted from, over the styles: `value` is what a generator uses, `p5` and
   * `p95` the styles' 5th and 95th percentiles. A lag's percentiles are of the styles' lags within half a step of the
   * fitted one, so they can lie beyond half a step; its `agreement` is 1 when every style has the same lag and 0 when
   * the lags spread evenly around the step, where the fitted lag means little.
   */
  fit: parts(v.strictObject({
    degrees: v.strictObject({ value: finite, p5: finite, p95: finite }),
    lag: v.strictObject({ value: finite, p5: finite, p95: finite, agreement: finite }),
  })),
})
export type WalkPitchFit = v.InferOutput<typeof walkPitchFitSchema>
export type WalkPitchStyle = WalkPitchFit['styles'][number]

/** Fitted values are stored to a thousandth of a degree and of a step, so the generator's copy is exact. */
const stored = (value: number) => Math.round(value * 1000) / 1000 + 0

/**
 * The fit over the styles, each style one vote. A part's size is the median of the styles' sizes, and its lag the mean
 * direction of the styles' lags around the step. The styles' sinusoids are not averaged: the styles differ in when the
 * head pitches in the world, so their mean sinusoid is smaller than the head's pitch in each of them, and under
 * `walk-form`'s band for walking people.
 */
export function fitWalkPitch(styles: readonly WalkPitchStyle[]): WalkPitchFit['fit'] {
  return Object.fromEntries(WALK_PITCH_PARTS.map((part) => {
    const sizes = styles.map(style => style.parts[part].degrees)
    const turns = styles.map(style => 2 * Math.PI * style.parts[part].lag)
    const cos = turns.reduce((sum, turn) => sum + Math.cos(turn), 0)
    const sin = turns.reduce((sum, turn) => sum + Math.sin(turn), 0)
    const lag = Math.atan2(sin, cos) / (2 * Math.PI)
    const around = styles.map(style => style.parts[part].lag - Math.round(style.parts[part].lag - lag))
    return [part, {
      degrees: { value: stored(percentile(sizes, 0.5)), p5: stored(percentile(sizes, 0.05)), p95: stored(percentile(sizes, 0.95)) },
      lag: { value: stored(lag), p5: stored(percentile(around, 0.05)), p95: stored(percentile(around, 0.95)), agreement: stored(Math.hypot(cos, sin) / styles.length) },
    }]
  })) as WalkPitchFit['fit']
}

export const WALK_PITCH_FIT_FILE = new URL('../../../fixtures/motion3d/walk-pitch-v1.json', import.meta.url)

export function readWalkPitchFit(file: URL | string = WALK_PITCH_FIT_FILE): WalkPitchFit {
  return v.parse(walkPitchFitSchema, JSON.parse(readFileSync(file, 'utf8')))
}

/**
 * How long before a generated walk's own heel strike the lab reads that strike, in steps: the reach the lab takes for a
 * strike peaks while the foot is still coming down (`gaitSteps`), and the fit's lags count from that peak. Read from a
 * headless run's gait events, each matched to the lab's strike of the same foot nearest in time. Null for a trace
 * without gait events, as a capture walk is.
 */
export function strikeReadLead(input: DecodedMotionTrace): { strikes: number, median: number, p5: number, p95: number } | null {
  const p = prepareTrace(input)
  const gait = gaitSteps(p, jointPositions(p))
  const leads: number[] = []
  for (const foot of ['left', 'right'] as const) {
    const events = input.trace.events.flatMap(event => event.kind === 'gait' && event.gait === 'heelStrike' && event.foot === foot ? [event.t] : [])
    const strikes = gait.feet[foot]?.heel ?? []
    for (let k = 1; k < strikes.length && events.length; k++) {
      const at = p.times[strikes[k]]
      const step = (at - p.times[strikes[k - 1]]) / 2
      const nearest = events.reduce((best, t) => Math.abs(t - at) < Math.abs(best - at) ? t : best)
      // A strike a whole step from any event is one the generator did not make as a step of this walk.
      if (Math.abs(nearest - at) < step / 2)
        leads.push((nearest - at) / step)
    }
  }
  return leads.length ? { strikes: leads.length, median: percentile(leads, 0.5), p5: percentile(leads, 0.05), p95: percentile(leads, 0.95) } : null
}
