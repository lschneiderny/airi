import type { MotionTraceBone } from '@proj-airi/motion-driver-humanoid/motion-trace'
import type { DecodedMotionTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import type { PreparedTrace, Vec3 } from '../metrics'
import type { GaitSteps } from '../metrics/gait'
import type { SteadyStretch } from '../reports/walk-head'

import { readFileSync } from 'node:fs'

import { HZ } from '@proj-airi/qa-tools/t2-3d/metrics/math'

import * as v from 'valibot'

import { percentile } from '../gate/bands'
import { prepareTrace } from '../metrics'
import { gaitSteps, jointPositions } from '../metrics/gait'
import { steadyStretches, strideComponents } from '../reports/walk-head'

/**
 * The points whose travel forward and back with each step the reading holds. `hips` is the trace's root. `trunkBase`
 * is the joint the lowest trunk link turns about (`spine`), `trunkTop` the joint at the top of the trunk (`neck`) and
 * `head` the joint at the top of the neck.
 *
 * On an MMD rig the hips and the trunk's base are one point at the waist, with the leg joints below it. In the capture
 * skeleton the hips are at the leg joints and the trunk's base is 0.113 leg lengths above them, and a pelvis that
 * pitches with each step moves one against the other. So the point a rig's gait moves is read in capture at
 * `trunkBase`, and `hips` is kept beside it.
 */
export const WALK_TRAVEL_PARTS = ['hips', 'trunkBase', 'trunkTop', 'head'] as const
export type WalkTravelPart = typeof WALK_TRAVEL_PARTS[number]

/** The parts `walk-form` judges against the capture walks; the others are printed beside them. */
export const WALK_TRAVEL_JUDGED = ['trunkTop', 'head'] as const satisfies readonly WalkTravelPart[]

export const WALK_TRAVEL_LABELS: Readonly<Record<WalkTravelPart, string>> = {
  hips: 'hips',
  trunkBase: 'trunk base',
  trunkTop: 'trunk top',
  head: 'head',
}

const JOINTS: Readonly<Record<Exclude<WalkTravelPart, 'hips'>, MotionTraceBone>> = { trunkBase: 'spine', trunkTop: 'neck', head: 'head' }

/**
 * One sinusoid of the step phase: `legLengths * cos(2 pi (phase - lag))`, positive forward, where `phase` counts steps
 * and is whole at a heel strike as the lab reads one, the foot's furthest reach ahead (`gaitSteps`). So the point is
 * furthest ahead of the body's average progress `lag` steps after that reach.
 */
export interface StepTravel {
  readonly legLengths: number
  readonly lag: number
}

export interface WalkTravelReading {
  readonly strides: number
  /** Steps per second over every stretch together; null without a stretch. */
  readonly stepRate: number | null
  /** The hips' progress along the path for each step, leg lengths; null without a stretch. */
  readonly stepLength: number | null
  /** Null when the trace holds no stretch of enough strides, or lacks a joint of `WALK_TRAVEL_PARTS`. */
  readonly parts: Readonly<Record<WalkTravelPart, StepTravel>> | null
}

const NOT_READ: WalkTravelReading = { strides: 0, stepRate: null, stepLength: null, parts: null }

/** The hips' travel along the path up to each frame, leg lengths: the direction they move in, so a turn is not travel. */
export function pathProgress(p: PreparedTrace, gait: GaitSteps): number[] {
  const legLength = p.input.trace.rig.legLength
  const hips = p.rootPosition
  const progress = [0]
  for (let i = 1; i < hips.length; i++)
    progress.push(progress[i - 1] + ((hips[i][0] - hips[i - 1][0]) * Math.sin(gait.path[i]) + (hips[i][2] - hips[i - 1][2]) * Math.cos(gait.path[i])) / legLength)
  return progress
}

/**
 * How far the hips are ahead of the body's average progress at each frame of a stretch, leg lengths. The average
 * progress at a frame is the progress averaged over one stride centred on the frame, the stretch's mean stride long,
 * with the two end frames at half weight when the stride is an even number of frames.
 */
export function aboutAverageProgress(progress: readonly number[], stretch: SteadyStretch): number[] {
  const strideFrames = Math.round((stretch.to - stretch.from) / stretch.strides)
  const half = Math.floor(strideFrames / 2)
  return stretch.frames.map((i) => {
    let sum = 0
    let weights = 0
    for (let k = Math.max(0, i - half); k <= Math.min(progress.length - 1, i + half); k++) {
      const weight = strideFrames % 2 === 0 && Math.abs(k - i) === half ? 0.5 : 1
      sum += progress[k] * weight
      weights += weight
    }
    return progress[i] - sum / weights
  })
}

/**
 * How far each part travels forward and back with each step, about the body's average progress: what a camera that
 * moves with the walk shows, and a camera pinned to the hips hides.
 *
 * The hips' progress is their travel along the path, the direction they move in (`GaitSteps.path`), so a turn does not
 * read as travel. The body's average progress at a frame is that progress averaged over one stride centred on the
 * frame, the stretch's mean stride long, which takes out the walk itself, however its speed drifts, and keeps what
 * repeats within a stride. A part's place is the hips' progress plus the part's offset from the hips along the path.
 * Each part is the sinusoid at the step rate of its place about the average progress, fitted as `walk-form`'s head line
 * fits its statistics (`strideComponents`), over the steady stretches of `steadyStretches`. Over several stretches,
 * weighted by strides, a part's size is the mean of the stretches' sizes and its lag the direction of their mean
 * sinusoid.
 */
export function walkTravel(p: PreparedTrace, positions: Readonly<Partial<Record<MotionTraceBone, readonly Vec3[]>>>, gait: GaitSteps, turning: readonly boolean[]): WalkTravelReading {
  const { trunkBase, trunkTop, head } = { trunkBase: positions[JOINTS.trunkBase], trunkTop: positions[JOINTS.trunkTop], head: positions[JOINTS.head] }
  const stretches = steadyStretches(gait, turning)
  const strides = stretches.reduce((sum, stretch) => sum + stretch.strides, 0)
  if (!strides || !trunkBase || !trunkTop || !head)
    return NOT_READ
  const legLength = p.input.trace.rig.legLength
  const hips = p.rootPosition
  const along = (from: Vec3, to: Vec3, i: number) => ((to[0] - from[0]) * Math.sin(gait.path[i]) + (to[2] - from[2]) * Math.cos(gait.path[i])) / legLength
  const progress = pathProgress(p, gait)
  const sums = WALK_TRAVEL_PARTS.map(() => ({ size: 0, cos: 0, sin: 0 }))
  let travelled = 0
  for (const stretch of stretches) {
    travelled += progress[stretch.to] - progress[stretch.from]
    const about = aboutAverageProgress(progress, stretch)
    const series: Record<WalkTravelPart, number[]> = {
      hips: about,
      trunkBase: stretch.frames.map((i, k) => about[k] + along(hips[i], trunkBase[i], i)),
      trunkTop: stretch.frames.map((i, k) => about[k] + along(hips[i], trunkTop[i], i)),
      head: stretch.frames.map((i, k) => about[k] + along(hips[i], head[i], i)),
    }
    WALK_TRAVEL_PARTS.forEach((part, k) => {
      // The phase is 2 pi a stride, so the step's sinusoid is the one at twice it.
      const [cos, sin] = strideComponents(series[part], stretch.phase).step
      sums[k].size += Math.hypot(cos, sin) * stretch.strides
      sums[k].cos += cos * stretch.strides
      sums[k].sin += sin * stretch.strides
    })
  }
  const parts = Object.fromEntries(WALK_TRAVEL_PARTS.map((part, k) => {
    const { size, cos, sin } = sums[k]
    return [part, { legLengths: size / strides, lag: Math.atan2(sin, cos) / (2 * Math.PI) }]
  })) as Record<WalkTravelPart, StepTravel>
  return {
    strides,
    stepRate: 2 * strides * HZ / stretches.reduce((sum, stretch) => sum + stretch.to - stretch.from, 0),
    stepLength: travelled / (2 * strides),
    parts,
  }
}

/** A trace's travel over every walking span of four strides or more with its turns left in, as a capture walk is read. */
export function readWalkTravel(input: DecodedMotionTrace): WalkTravelReading {
  const p = prepareTrace(input)
  const positions = jointPositions(p)
  return walkTravel(p, positions, gaitSteps(p, positions), [])
}

/**
 * The share of the walking speed by which a point's forward speed swings about its mean, when the point travels
 * `legLengths` forward and back with each step of `stepLength`: the swing of the place is the swing of the speed over
 * 2 pi a step.
 */
export function speedShare(legLengths: number, stepLength: number): number {
  return 2 * Math.PI * legLengths / stepLength
}

const finite = v.pipe(v.number(), v.finite())
const stepTravel = v.strictObject({ legLengths: finite, lag: finite })
const spread = v.strictObject({ value: finite, p5: finite, p95: finite })
const band = v.strictObject({ p5: finite, p95: finite })
const walkTravelFitSchema = v.strictObject({
  kind: v.literal('walk-travel-fit'),
  version: v.literal(1),
  source: v.strictObject({
    manifestSha256: v.string(),
    datasets: v.array(v.strictObject({ id: v.string(), licence: v.string(), url: v.string() })),
  }),
  /** One capture style each: derived statistics only, never its frames. */
  styles: v.array(v.strictObject({
    clip: v.string(),
    strides: finite,
    stepRate: finite,
    stepLength: finite,
    parts: v.strictObject({ hips: stepTravel, trunkBase: stepTravel, trunkTop: stepTravel, head: stepTravel }),
  })),
  /**
   * The pelvis's travel a generator uses, fitted to the styles' trunk base: `share` is the share of the walking speed
   * its forward speed swings by (`speedShare`), and `lag` when it is furthest forward, in steps after the strike. Each
   * `value` stands beside the styles' 5th and 95th percentiles. The lag's percentiles are of the styles' lags within
   * half a step of the fitted one; its `agreement` is 1 when every style has the same lag and 0 when the lags spread
   * evenly around the step.
   */
  fit: v.strictObject({
    share: spread,
    lag: v.strictObject({ ...spread.entries, agreement: finite }),
  }),
  /** What `walk-form` judges a walk's travel against: the styles' 5th and 95th percentiles of each judged part's size. */
  bands: v.strictObject({ trunkTop: band, head: band }),
})
export type WalkTravelFit = v.InferOutput<typeof walkTravelFitSchema>
export type WalkTravelStyle = WalkTravelFit['styles'][number]

/** Fitted values are stored to a thousandth, so the generator's copy is exact. */
const stored = (value: number) => Math.round(value * 1000) / 1000 + 0

/**
 * The fit over the styles, each style one vote, as the walk's pitch is fitted (`fitWalkPitch`): the share is the median
 * of the styles' shares and the lag the mean direction of their lags around the step. The share and not the size is
 * fitted because the styles' steps differ in length by 2.5 times and the size follows the step.
 */
export function fitWalkTravel(styles: readonly WalkTravelStyle[]): Pick<WalkTravelFit, 'fit' | 'bands'> {
  const shares = styles.map(style => speedShare(style.parts.trunkBase.legLengths, style.stepLength))
  const turns = styles.map(style => 2 * Math.PI * style.parts.trunkBase.lag)
  const cos = turns.reduce((sum, turn) => sum + Math.cos(turn), 0)
  const sin = turns.reduce((sum, turn) => sum + Math.sin(turn), 0)
  const lag = Math.atan2(sin, cos) / (2 * Math.PI)
  const around = styles.map(style => style.parts.trunkBase.lag - Math.round(style.parts.trunkBase.lag - lag))
  const sizes = (part: WalkTravelPart) => {
    const values = styles.map(style => style.parts[part].legLengths)
    return { p5: percentile(values, 0.05), p95: percentile(values, 0.95) }
  }
  return {
    fit: {
      share: { value: stored(percentile(shares, 0.5)), p5: stored(percentile(shares, 0.05)), p95: stored(percentile(shares, 0.95)) },
      lag: { value: stored(lag), p5: stored(percentile(around, 0.05)), p95: stored(percentile(around, 0.95)), agreement: stored(Math.hypot(cos, sin) / styles.length) },
    },
    bands: { trunkTop: sizes('trunkTop'), head: sizes('head') },
  }
}

export const WALK_TRAVEL_FIT_FILE = new URL('../../../fixtures/motion3d/walk-travel-v1.json', import.meta.url)

export function readWalkTravelFit(file: URL | string = WALK_TRAVEL_FIT_FILE): WalkTravelFit {
  return v.parse(walkTravelFitSchema, JSON.parse(readFileSync(file, 'utf8')))
}
