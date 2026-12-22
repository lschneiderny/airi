import type { MotionTraceBone } from '@proj-airi/motion-driver-humanoid/motion-trace'

import type { PreparedTrace, Quat, Vec3 } from '../metrics'
import type { GaitSteps } from '../metrics/gait'

import { readFileSync } from 'node:fs'

import { conjugate, DEG, HZ, multiply, rotate, unwrap } from '@proj-airi/qa-tools/t2-3d/metrics/math'

import * as v from 'valibot'

import { gaitSteps, jointPositions } from '../metrics/gait'
import { runs } from '../metrics/segments'
import { inverse } from '../realism/linear'

/** Strides (one foot's heel strike to its next) a span must hold before its first and last are left out. */
export const WALK_HEAD_MIN_STRIDES = 4

export const WALK_HEAD_KEYS = ['pitchDeg', 'riseShare', 'foreAft', 'pitchAgainstTrunkDeg', 'trunkPitchDeg', 'counterNod', 'yawDeg', 'yawAgainstTrunkDeg', 'trunkYawDeg', 'counterTurn'] as const
export type WalkHeadKey = typeof WALK_HEAD_KEYS[number]
/** The statistics `walk-form` judges; the others are printed beside them. */
export const WALK_HEAD_JUDGED: readonly WalkHeadKey[] = ['pitchDeg', 'riseShare', 'foreAft']

export const WALK_HEAD_MEASURES: Readonly<Record<WalkHeadKey, { readonly label: string, readonly unit: string, readonly digits: number, readonly measure: string }>> = {
  pitchDeg: { label: 'head pitch', unit: 'deg', digits: 2, measure: 'the tilt of the head\'s vertical axis toward the direction of travel, in the world, at the step rate' },
  riseShare: { label: 'head rise', unit: 'of the pelvis\'s', digits: 3, measure: 'the head joint\'s height at the step rate over the pelvis\'s' },
  foreAft: { label: 'head fore-aft', unit: 'L', digits: 4, measure: 'the head joint\'s offset from the joint at the base of the trunk (`spine`) along the direction of travel, in leg lengths, at the step rate' },
  pitchAgainstTrunkDeg: { label: 'head pitch against the upper trunk', unit: 'deg', digits: 2, measure: 'the same tilt in the frame of the upper chest (the chest on a rig without one), at the step rate' },
  trunkPitchDeg: { label: 'upper trunk pitch', unit: 'deg', digits: 2, measure: 'the upper chest\'s own tilt toward the direction of travel, in the world, at the step rate' },
  counterNod: { label: 'head counter-nod', unit: 'of the upper trunk\'s pitch', digits: 2, measure: 'the part of the head\'s pitch against the upper trunk that is in step with the trunk\'s own pitch and opposes it, as a share of it, at the step rate: in step with the trunk, 1 cancels the trunk\'s pitch, 0 adds nothing to it, below 0 nods further with it; a pitch a quarter cycle off the trunk\'s is not in it' },
  yawDeg: { label: 'head yaw', unit: 'deg', digits: 2, measure: 'the head\'s facing about the vertical, in the world, at the stride rate' },
  yawAgainstTrunkDeg: { label: 'head yaw against the upper trunk', unit: 'deg', digits: 2, measure: 'the same facing in the frame of the upper chest, at the stride rate' },
  trunkYawDeg: { label: 'upper trunk yaw', unit: 'deg', digits: 2, measure: 'the upper chest\'s own facing about the vertical, in the world, at the stride rate' },
  counterTurn: { label: 'head counter-turn', unit: 'of the upper trunk\'s yaw', digits: 2, measure: 'the part of the head\'s yaw against the upper trunk that is in step with the trunk\'s own yaw and opposes it, as a share of it, at the stride rate: in step with the trunk, 1 cancels the trunk\'s yaw, 0 adds nothing to it, below 0 turns further with it; a yaw a quarter cycle off the trunk\'s is not in it' },
}

export type WalkHeadValues = Readonly<Record<WalkHeadKey, number | null>>

export interface WalkHeadStretch extends WalkHeadValues {
  /** Motion time of the stretch's first and last heel strike, seconds. */
  readonly start: number
  readonly end: number
  readonly foot: 'left' | 'right'
  readonly strides: number
  /** Steps per second over the stretch: two a stride. */
  readonly stepRate: number
}

export interface WalkHeadReading extends WalkHeadValues {
  readonly stretches: readonly WalkHeadStretch[]
  readonly strides: number
  /** Steps per second over every stretch together; null without a stretch. */
  readonly stepRate: number | null
}

export type Harmonic = readonly [cos: number, sin: number]

/**
 * The components of `x` that repeat once and twice a stride: a least-squares fit of a mean, a linear drift and a
 * sinusoid of each. `phase` is the stride phase in radians, 2 pi a stride, so the fit follows the cadence as it
 * wanders. The drift keeps a slow move of the head from reading as a step, and fitting both sinusoids together keeps
 * a sway once a stride from reading as one over a short stretch.
 */
export function strideComponents(x: readonly number[], phase: readonly number[]): { stride: Harmonic, step: Harmonic } {
  const n = x.length
  const basis = phase.map((angle, i) => [1, 2 * i / (n - 1) - 1, Math.cos(angle), Math.sin(angle), Math.cos(2 * angle), Math.sin(2 * angle)])
  const normal = Array.from({ length: 6 }, (_, a) => Array.from({ length: 6 }, (_, b) => basis.reduce((sum, row) => sum + row[a] * row[b], 0)))
  const moment = Array.from({ length: 6 }, (_, a) => basis.reduce((sum, row, i) => sum + row[a] * x[i], 0))
  const solved = inverse(normal).map(row => row.reduce((sum, value, k) => sum + value * moment[k], 0))
  return { stride: [solved[2], solved[3]], step: [solved[4], solved[5]] }
}

const amplitude = ([cos, sin]: Harmonic) => Math.hypot(cos, sin)

/** A fitted amplitude at or under this, in degrees or leg lengths, is rounding and not motion. */
const NO_MOTION = 1e-9

/**
 * The part of `relative` in phase with `own` that opposes it, as a share of `own`; null when `own` does not move. The
 * part a quarter cycle off `own` is not in it.
 */
function opposing(relative: Harmonic, own: Harmonic): number | null {
  return amplitude(own) > NO_MOTION ? -(relative[0] * own[0] + relative[1] * own[1]) / amplitude(own) ** 2 : null
}

/** The tilt of an orientation's vertical axis toward `forward`, degrees: a turn about the vertical does not move it. */
export function tilt(q: Quat, forward: (up: Vec3) => number): number {
  const up = rotate(q, [0, 1, 0])
  return Math.atan2(forward(up), up[1]) * DEG
}

function facing(q: Quat): number {
  const forward = rotate(q, [0, 0, 1])
  return Math.atan2(forward[0], forward[2])
}

export interface SteadyStretch {
  /** The foot whose heel strikes bound the strides: the one with more of them in the span, the left on a tie. */
  readonly foot: 'left' | 'right'
  /** The stretch's frames, from its first heel strike up to its last. */
  readonly frames: readonly number[]
  /** The stride phase at each frame, radians: 2 pi a stride, 0 at the first heel strike. */
  readonly phase: readonly number[]
  readonly strides: number
  readonly from: number
  readonly to: number
}

/**
 * The steady stretches of a walk: each span of frames that are walking and not `turning`, at least
 * `WALK_HEAD_MIN_STRIDES` strides of one foot long, without its first and last stride, so it holds a whole number of
 * strides. An empty `turning` leaves the turns in.
 */
export function steadyStretches(gait: GaitSteps, turning: readonly boolean[]): SteadyStretch[] {
  const stretches: SteadyStretch[] = []
  for (const span of runs(gait.walking.map((on, i) => on && !turning[i]))) {
    const inside = (side: 'left' | 'right') => (gait.feet[side]?.heel ?? []).filter(i => i >= span.start && i < span.end)
    const left = inside('left')
    const right = inside('right')
    const foot = right.length > left.length ? 'right' : 'left'
    const strikes = foot === 'left' ? left : right
    if (strikes.length - 1 < WALK_HEAD_MIN_STRIDES)
      continue
    const marks = strikes.slice(1, -1)
    const from = marks[0]
    const to = marks[marks.length - 1]
    const frames = Array.from({ length: to - from }, (_, k) => from + k)
    let stride = 0
    const phase = frames.map((i) => {
      while (i >= marks[stride + 1])
        stride++
      return 2 * Math.PI * (stride + (i - marks[stride]) / (marks[stride + 1] - marks[stride]))
    })
    stretches.push({ foot, frames, phase, strides: marks.length - 1, from, to })
  }
  return stretches
}

const NOT_READ: WalkHeadValues = { pitchDeg: null, riseShare: null, foreAft: null, pitchAgainstTrunkDeg: null, trunkPitchDeg: null, counterNod: null, yawDeg: null, yawAgainstTrunkDeg: null, trunkYawDeg: null, counterTurn: null }

/**
 * How the head moves with each step over steady forward walking, each statistic as the amplitude of the component at
 * the run's own step rate. The yaws are read at the stride rate, where a counter-turn against the trunk's twist lies.
 * `counterNod` and `counterTurn` are the signed shares of the trunk's pitch and yaw that the head turns against.
 *
 * A steady stretch is a span of frames that are walking and not `turning`, at least `WALK_HEAD_MIN_STRIDES` strides of
 * one foot long (the foot with more heel strikes there, the left on a tie), without its first and last stride, so it
 * holds a whole number of strides. The pitch is the nod a viewer sees from the side. Positions are joint positions, so
 * the head's is the top of the neck. Over several stretches a statistic is the mean weighted by strides, and the rise
 * share is the ratio of the two mean rises.
 *
 * The fore-aft travel is the head's against the joint the lowest trunk link turns about, so it reads what the trunk and
 * the neck do and not the pelvis. An MMD rig has that joint at the hips. The capture skeleton has it 0.113 leg lengths
 * above them, where a pelvis that pitches with each step moves it against the hips, and against the hips (bands
 * version 1) the capture walks read a third more travel than their trunks make.
 */
export function walkHead(p: PreparedTrace, positions: Readonly<Partial<Record<MotionTraceBone, readonly Vec3[]>>>, gait: GaitSteps, turning: readonly boolean[]): WalkHeadReading {
  const head = p.orientations.head
  const headJoint = positions.head
  const trunkBase = positions.spine
  const trunk = p.orientations.upperChest ?? p.orientations.chest
  if (!head || !headJoint)
    return { stretches: [], strides: 0, stepRate: null, ...NOT_READ }
  const legLength = p.input.trace.rig.legLength
  const along = (vector: Vec3, i: number) => vector[0] * Math.sin(gait.path[i]) + vector[2] * Math.cos(gait.path[i])
  const stretches: WalkHeadStretch[] = []
  const rises: { head: number, pelvis: number, strides: number }[] = []
  for (const { foot, frames, phase, strides, from, to } of steadyStretches(gait, turning)) {
    const fit = (series: readonly number[]) => strideComponents(series, phase)
    const step = (series: readonly number[]) => amplitude(fit(series).step)
    const yaw = (orientations: readonly Quat[]) => fit(unwrap(orientations.map(facing)).map(angle => angle * DEG)).stride
    const againstTrunk = trunk ? frames.map(i => multiply(conjugate(trunk[i]), head[i])) : null
    const trunkPitch = trunk ? fit(frames.map(i => tilt(trunk[i], up => along(up, i)))).step : null
    const pitchAgainstTrunk = againstTrunk ? fit(againstTrunk.map(q => tilt(q, up => up[2]))).step : null
    const trunkYaw = trunk ? yaw(frames.map(i => trunk[i])) : null
    const yawAgainstTrunk = againstTrunk ? yaw(againstTrunk) : null
    const headRise = step(frames.map(i => headJoint[i][1] / legLength))
    const pelvisRise = step(frames.map(i => p.rootPosition[i][1] / legLength))
    rises.push({ head: headRise, pelvis: pelvisRise, strides })
    stretches.push({
      start: p.times[from],
      end: p.times[to],
      foot,
      strides,
      stepRate: 2 * strides * HZ / (to - from),
      pitchDeg: step(frames.map(i => tilt(head[i], up => along(up, i)))),
      riseShare: pelvisRise > NO_MOTION ? headRise / pelvisRise : null,
      foreAft: trunkBase ? step(frames.map(i => along([headJoint[i][0] - trunkBase[i][0], 0, headJoint[i][2] - trunkBase[i][2]], i) / legLength)) : null,
      pitchAgainstTrunkDeg: pitchAgainstTrunk ? amplitude(pitchAgainstTrunk) : null,
      trunkPitchDeg: trunkPitch ? amplitude(trunkPitch) : null,
      counterNod: trunkPitch && pitchAgainstTrunk ? opposing(pitchAgainstTrunk, trunkPitch) : null,
      yawDeg: amplitude(yaw(frames.map(i => head[i]))),
      yawAgainstTrunkDeg: yawAgainstTrunk ? amplitude(yawAgainstTrunk) : null,
      trunkYawDeg: trunkYaw ? amplitude(trunkYaw) : null,
      counterTurn: trunkYaw && yawAgainstTrunk ? opposing(yawAgainstTrunk, trunkYaw) : null,
    })
  }
  const strides = stretches.reduce((sum, stretch) => sum + stretch.strides, 0)
  if (!strides)
    return { stretches, strides, stepRate: null, ...NOT_READ }
  const weighted = (key: WalkHeadKey) => {
    const read = stretches.flatMap((stretch) => {
      const value = stretch[key]
      return value === null ? [] : [{ value, strides: stretch.strides }]
    })
    return read.length ? read.reduce((sum, s) => sum + s.value * s.strides, 0) / read.reduce((sum, s) => sum + s.strides, 0) : null
  }
  const rise = (key: 'head' | 'pelvis') => rises.reduce((sum, r) => sum + r[key] * r.strides, 0) / strides
  return {
    stretches,
    strides,
    stepRate: 2 * strides / stretches.reduce((sum, stretch) => sum + (stretch.end - stretch.start), 0),
    pitchDeg: weighted('pitchDeg'),
    riseShare: rise('pelvis') > NO_MOTION ? rise('head') / rise('pelvis') : null,
    foreAft: weighted('foreAft'),
    pitchAgainstTrunkDeg: weighted('pitchAgainstTrunkDeg'),
    trunkPitchDeg: weighted('trunkPitchDeg'),
    counterNod: weighted('counterNod'),
    yawDeg: weighted('yawDeg'),
    yawAgainstTrunkDeg: weighted('yawAgainstTrunkDeg'),
    trunkYawDeg: weighted('trunkYawDeg'),
    counterTurn: weighted('counterTurn'),
  }
}

/**
 * A capture clip's reading, over every walking span with its turns left in, so not as a run is read. The 100STYLE
 * actor walks a floor of about 4 by 5.5 leg lengths and turns at each end, so under `walk-form`'s turn rule 11 of the
 * 14 styles hold no stretch of four strides. Issue 177 records why this was chosen over bands of three styles or of
 * single straight strides, and `docs/motion3d/walk-head.md` gives both readings of the three styles that hold both.
 */
export function walkHeadOfCapture(p: PreparedTrace): WalkHeadReading {
  const positions = jointPositions(p)
  return walkHead(p, positions, gaitSteps(p, positions), [])
}

const finite = v.pipe(v.number(), v.finite())
const values = v.strictObject(Object.fromEntries(WALK_HEAD_KEYS.map(key => [key, finite])) as Record<WalkHeadKey, typeof finite>)
const band = v.strictObject({ p5: finite, p95: finite })
const walkHeadBandsSchema = v.strictObject({
  kind: v.literal('walk-head-bands'),
  version: v.literal(2),
  source: v.strictObject({
    gitSha: v.string(),
    manifestSha256: v.string(),
    datasets: v.array(v.strictObject({ id: v.string(), licence: v.string(), url: v.string() })),
  }),
  /** One capture style each: derived statistics only, never its frames. */
  styles: v.array(v.strictObject({ clip: v.string(), strides: finite, stepRate: finite, values })),
  bands: v.strictObject(Object.fromEntries(WALK_HEAD_KEYS.map(key => [key, band])) as Record<WalkHeadKey, typeof band>),
})
export type WalkHeadBands = v.InferOutput<typeof walkHeadBandsSchema>
export type WalkHeadStyle = WalkHeadBands['styles'][number]

/** P5 and P95 by linear interpolation of the sorted style values, as `metrics/gait.ts` reads them. */
export function walkHeadBands(styles: readonly WalkHeadStyle[]): WalkHeadBands['bands'] {
  const percentile = (sorted: readonly number[], fraction: number) => {
    const index = fraction * (sorted.length - 1)
    const low = Math.floor(index)
    return sorted[low] + (index - low) * (sorted[Math.ceil(index)] - sorted[low])
  }
  return Object.fromEntries(WALK_HEAD_KEYS.map((key) => {
    const sorted = styles.map(style => style.values[key]).sort((a, b) => a - b)
    return [key, { p5: percentile(sorted, 0.05), p95: percentile(sorted, 0.95) }]
  })) as WalkHeadBands['bands']
}

export const WALK_HEAD_BANDS_FILE = new URL('../../../fixtures/motion3d/walk-head-v2.json', import.meta.url)

export function readWalkHeadBands(file: URL | string = WALK_HEAD_BANDS_FILE): WalkHeadBands {
  return v.parse(walkHeadBandsSchema, JSON.parse(readFileSync(file, 'utf8')))
}
