import type { MotionTraceBone } from '@proj-airi/motion-driver-humanoid/motion-trace'
import type { DecodedMotionTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import type { PreparedTrace, Vec3 } from '../metrics'
import type { GaitSteps } from '../metrics/gait'

import { readFileSync } from 'node:fs'

import { cv, DEG, dot, HZ, median, norm, sub } from '@proj-airi/qa-tools/t2-3d/metrics/math'

import * as v from 'valibot'

import { percentile } from '../gate/bands'
import { prepareTrace } from '../metrics'
import { gaitSteps, jointPositions } from '../metrics/gait'
import { steadyStretches } from '../reports/walk-head'
import { pathProgress } from '../walk-travel/fit'

export const LEG_SIDES = ['left', 'right'] as const
export type LegSide = typeof LEG_SIDES[number]

/**
 * What the reading holds of one leg. Every one comes from the places of the leg's four joints (the leg joint at the
 * hip, the knee, the ankle and the base of the toes) and not from a bone's own turn, so a capture walk and a headless
 * run read alike whatever pose their skeletons rest in. A stride runs from one heel strike of the leg's own foot to
 * the next, a heel strike being where the foot's reach ahead of the hips peaks, as the lab reads one: the foot is
 * still on its way down then, a few frames before it bears weight. The mean stride is the average of the strides,
 * each resampled to `STRIDE_SAMPLES` points.
 */
export const WALK_LEG_KEYS = ['kneeAtStrike', 'reachAtStrike', 'kneeLoading', 'kneeStance', 'kneeAtOtherStrike', 'kneeSwing', 'hipSwing', 'ankleSwing', 'footAtStrike', 'footHang', 'hangAt', 'levelAt', 'ankleLift', 'ankleAtStrike', 'toeClearance', 'slide', 'stanceShare'] as const
export type WalkLegKey = typeof WALK_LEG_KEYS[number]

/** What the reading holds of the two legs together. */
export const WALK_STEP_KEYS = ['stepLength', 'stepWidth', 'stepWidthInHips', 'doubleSupport', 'strideTimeChange', 'strideLengthChange', 'hipRise'] as const
export type WalkStepKey = typeof WALK_STEP_KEYS[number]

export const WALK_LEG_MEASURES: Readonly<Record<WalkLegKey | WalkStepKey, { readonly label: string, readonly unit: string, readonly digits: number, readonly measure: string }>> = {
  kneeAtStrike: { label: 'knee at the strike', unit: 'deg', digits: 1, measure: 'the angle between the thigh and the shank, 0 straight, at the heel strike; the median over the strikes' },
  reachAtStrike: { label: 'leg\'s reach at the strike', unit: 'of the leg', digits: 4, measure: 'the distance from the leg joint to the ankle over the thigh\'s and the shank\'s lengths together, 1 for a straight leg, at the heel strike; the median over the strikes' },
  kneeLoading: { label: 'knee as the leg takes the weight', unit: 'deg', digits: 1, measure: 'the knee\'s largest bend over the first 0.3 of the mean stride' },
  kneeStance: { label: 'knee in mid-stance', unit: 'deg', digits: 1, measure: 'the knee\'s smallest bend of the mean stride between that largest bend and 0.6 of the stride' },
  kneeAtOtherStrike: { label: 'knee as the other foot strikes', unit: 'deg', digits: 1, measure: 'the knee\'s bend half-way through the mean stride, where the leg is behind and about to leave the floor' },
  kneeSwing: { label: 'knee in the swing', unit: 'deg', digits: 1, measure: 'the knee\'s largest bend of the mean stride' },
  hipSwing: { label: 'thigh\'s swing', unit: 'deg', digits: 1, measure: 'the range over the mean stride of the thigh\'s angle from straight down along the direction of travel' },
  ankleSwing: { label: 'ankle\'s swing', unit: 'deg', digits: 1, measure: 'the range over the mean stride of the angle between the shank and the foot, the foot being the line from the ankle to the base of the toes' },
  footAtStrike: { label: 'foot at the strike', unit: 'deg', digits: 1, measure: 'the foot\'s angle to the floor at the heel strike, positive toe-up, against its angle while it stands flat; the median over the strikes' },
  footHang: { label: 'foot at its most toe-down', unit: 'deg', digits: 1, measure: 'the foot\'s lowest angle to the floor over the mean stride, against its angle while it stands flat: how far it rolls onto the toes and hangs as it leaves the floor' },
  hangAt: { label: 'foot is most toe-down at', unit: 'of the stride', digits: 3, measure: 'the share of the mean stride at which the foot is most toe-down' },
  levelAt: { label: 'foot is level again at', unit: 'of the stride', digits: 3, measure: 'the share of the mean stride at which the swinging foot comes back through its flat angle, on its way toe-up for the strike; 0 for a foot that is never toe-down' },
  ankleLift: { label: 'ankle\'s lift', unit: 'L', digits: 3, measure: 'the ankle\'s greatest height over the mean stride above its height while the foot stands flat' },
  ankleAtStrike: { label: 'ankle\'s height at the strike', unit: 'L', digits: 3, measure: 'the ankle\'s height at the heel strike above its height while the foot stands flat; the median over the strikes' },
  toeClearance: { label: 'toe\'s clearance', unit: 'L', digits: 3, measure: 'the lowest height of the base of the toes over the mean stride between the ankle\'s highest point and 0.96 of the stride, above its height while the foot stands flat' },
  slide: { label: 'planted foot\'s slide', unit: 'L', digits: 4, measure: 'how far the ankle moves over the floor between 0.2 and 0.36 of a stride, while the foot stands flat; the median over the strides' },
  stanceShare: { label: 'stance', unit: 'of the stride', digits: 3, measure: 'the share of a stride in which the foot is down, its ankle or the base of its toes moving at under 0.3 of the walking speed; the median over the strides' },
  stepLength: { label: 'step length', unit: 'L', digits: 3, measure: 'half the hips\' progress along the path over a stride; the median over the strides of both legs' },
  stepWidth: { label: 'step width', unit: 'L', digits: 3, measure: 'the distance between the ankles across the direction of travel at a heel strike; the median over the strikes of both legs' },
  stepWidthInHips: { label: 'step width in hip spacings', unit: 'of the leg joints\' spacing', digits: 3, measure: 'the step width over the distance between the two leg joints, so a wide and a narrow pelvis compare' },
  doubleSupport: { label: 'both feet down', unit: 'of the stride', digits: 3, measure: 'the share of the walk\'s frames in which both feet are down' },
  strideTimeChange: { label: 'stride time\'s spread', unit: 'of its mean', digits: 3, measure: 'the standard deviation of the strides\' durations over their mean, both legs together' },
  strideLengthChange: { label: 'stride length\'s spread', unit: 'of its mean', digits: 3, measure: 'the standard deviation of the strides\' lengths over their mean, both legs together' },
  hipRise: { label: 'leg joints\' rise and fall', unit: 'L', digits: 3, measure: 'the range over the mean stride of the height of the point half-way between the two leg joints, the mean of the two legs\' strides' },
}

/** The readings `walk-form` judges of the swinging foot: what the gait's fit to `hangAt` moves. */
export const WALK_LEG_JUDGED = ['levelAt', 'toeClearance'] as const satisfies readonly WalkLegKey[]

export type WalkLeg = Readonly<Record<WalkLegKey, number>>
export type WalkSteps = Readonly<Record<WalkStepKey, number>>

export interface WalkLegsReading {
  readonly strides: number
  /** Steps per second over every stretch together; null without a stretch. */
  readonly stepRate: number | null
  /** Null when the trace holds no stretch of enough strides or lacks a leg joint. */
  readonly legs: Readonly<Record<LegSide, WalkLeg>> | null
  readonly steps: WalkSteps | null
}

const NOT_READ: WalkLegsReading = { strides: 0, stepRate: null, legs: null, steps: null }

/** Points a stride is resampled to for the mean stride. */
const STRIDE_SAMPLES = 100
/** The shares of a stride between which a walking foot stands flat, in capture and in the gait alike. */
const FLAT_FROM = 0.2
const FLAT_TO = 0.36
/** A foot is down while its ankle or the base of its toes moves at under this share of the walking speed. */
const DOWN_SPEED_SHARE = 0.3

/**
 * A foot whose most toe-down angle is within this of flat is held level. It is a guard against rounding, which reads
 * about 0.000002 degrees on a foot held level, and no measure of motion: a walking foot hangs by tens of degrees.
 */
const HELD_LEVEL_DEG = 0.001

const JOINTS = { hip: 'UpperLeg', knee: 'LowerLeg', ankle: 'Foot', toe: 'Toes' } as const

/** `x` between two frames, resampled to `STRIDE_SAMPLES` points from the first frame up to, not at, the last. */
function resampled(x: readonly number[], from: number, to: number): number[] {
  return Array.from({ length: STRIDE_SAMPLES }, (_, k) => {
    const at = from + (to - from) * k / STRIDE_SAMPLES
    const lower = Math.floor(at)
    return x[lower] + (x[Math.min(to, lower + 1)] - x[lower]) * (at - lower)
  })
}

function meanCurve(strides: readonly (readonly number[])[]): number[] {
  return Array.from({ length: STRIDE_SAMPLES }, (_, k) => strides.reduce((sum, stride) => sum + stride[k], 0) / strides.length)
}

const rangeOf = (x: readonly number[]) => Math.max(...x) - Math.min(...x)

/**
 * How each leg moves over a walk's steady stretches (`steadyStretches`; an empty `turning` leaves the turns in), and
 * how the two step together. Each leg's strides run between the heel strikes of its own foot inside a stretch.
 */
export function walkLegs(p: PreparedTrace, positions: Readonly<Partial<Record<MotionTraceBone, readonly Vec3[]>>>, gait: GaitSteps, turning: readonly boolean[]): WalkLegsReading {
  const stretches = steadyStretches(gait, turning)
  const strides = stretches.reduce((sum, stretch) => sum + stretch.strides, 0)
  const joint = (side: LegSide, name: keyof typeof JOINTS) => positions[`${side}${JOINTS[name]}`]
  if (!strides || LEG_SIDES.some(side => !gait.feet[side] || (Object.keys(JOINTS) as (keyof typeof JOINTS)[]).some(name => !joint(side, name))))
    return NOT_READ
  const legLength = p.input.trace.rig.legLength
  const progress = pathProgress(p, gait)
  const frames = p.times.length
  const along = (vector: Vec3, i: number) => vector[0] * Math.sin(gait.path[i]) + vector[2] * Math.cos(gait.path[i])
  const leftward = (vector: Vec3, i: number) => vector[0] * Math.cos(gait.path[i]) - vector[2] * Math.sin(gait.path[i])
  const angle = (a: Vec3, b: Vec3) => Math.acos(Math.max(-1, Math.min(1, dot(a, b) / (norm(a) * norm(b))))) * DEG
  const speed = (x: readonly Vec3[], i: number) => norm(sub(x[Math.max(1, i)], x[Math.max(1, i) - 1])) * HZ / legLength

  const sides = LEG_SIDES.map((side) => {
    const hip = joint(side, 'hip') as readonly Vec3[]
    const knee = joint(side, 'knee') as readonly Vec3[]
    const ankle = joint(side, 'ankle') as readonly Vec3[]
    const toe = joint(side, 'toe') as readonly Vec3[]
    const series = { knee: [] as number[], reach: [] as number[], thigh: [] as number[], ankle: [] as number[], foot: [] as number[], ankleHeight: [] as number[], toeHeight: [] as number[] }
    for (let i = 0; i < frames; i++) {
      const thigh = sub(knee[i], hip[i])
      const shank = sub(ankle[i], knee[i])
      const foot = sub(toe[i], ankle[i])
      series.knee.push(angle(thigh, shank))
      series.reach.push(norm(sub(ankle[i], hip[i])) / (norm(thigh) + norm(shank)))
      series.thigh.push(Math.atan2(along(thigh, i), -thigh[1]) * DEG)
      series.ankle.push(angle(sub(knee[i], ankle[i]), foot))
      series.foot.push(Math.atan2(foot[1], Math.hypot(foot[0], foot[2])) * DEG)
      series.ankleHeight.push(ankle[i][1] / legLength)
      series.toeHeight.push(toe[i][1] / legLength)
    }
    // A foot is down against its own stretch's walking speed.
    const down = Array.from<boolean>({ length: frames }).fill(false)
    for (const stretch of stretches) {
      const walkingSpeed = (progress[stretch.to] - progress[stretch.from]) * HZ / (stretch.to - stretch.from)
      for (let i = stretch.from; i <= stretch.to; i++)
        down[i] = Math.min(speed(ankle, i), speed(toe, i)) < DOWN_SPEED_SHARE * walkingSpeed
    }
    const heels = gait.feet[side]?.heel ?? []
    const strikes = stretches.flatMap(stretch => heels.filter(i => i >= stretch.from && i <= stretch.to))
    const own = stretches.flatMap((stretch) => {
      const marks = heels.filter(i => i >= stretch.from && i <= stretch.to)
      return marks.slice(1).map((to, k) => ({ from: marks[k], to }))
    })
    return { ankle, hip, series, down, strikes, strides: own }
  })
  if (sides.some(side => !side.strides.length))
    return NOT_READ

  const legs = Object.fromEntries(LEG_SIDES.map((name, s) => {
    const { ankle, series, down, strikes, strides: own } = sides[s]
    const flat = (x: readonly number[]) => median(own.flatMap(({ from, to }) => x.slice(Math.round(from + FLAT_FROM * (to - from)), Math.round(from + FLAT_TO * (to - from)) + 1)))
    const flatFoot = flat(series.foot)
    const floorAnkle = flat(series.ankleHeight)
    const floorToe = flat(series.toeHeight)
    const curve = (x: readonly number[]) => meanCurve(own.map(({ from, to }) => resampled(x, from, to)))
    const kneeCurve = curve(series.knee)
    const footCurve = curve(series.foot).map(value => value - flatFoot)
    const ankleCurve = curve(series.ankleHeight).map(value => value - floorAnkle)
    const toeCurve = curve(series.toeHeight).map(value => value - floorToe)
    const loading = kneeCurve.slice(0, 0.3 * STRIDE_SAMPLES)
    const loadingAt = loading.indexOf(Math.max(...loading))
    const hang = footCurve.indexOf(Math.min(...footCurve))
    const level = footCurve.findIndex((value, k) => k > hang && value >= 0)
    const lift = ankleCurve.indexOf(Math.max(...ankleCurve))
    const leg: WalkLeg = {
      kneeAtStrike: median(strikes.map(i => series.knee[i])),
      reachAtStrike: median(strikes.map(i => series.reach[i])),
      kneeLoading: kneeCurve[loadingAt],
      kneeStance: Math.min(...kneeCurve.slice(loadingAt, 0.6 * STRIDE_SAMPLES)),
      kneeAtOtherStrike: kneeCurve[STRIDE_SAMPLES / 2],
      kneeSwing: Math.max(...kneeCurve),
      hipSwing: rangeOf(curve(series.thigh)),
      ankleSwing: rangeOf(curve(series.ankle)),
      footAtStrike: median(strikes.map(i => series.foot[i])) - flatFoot,
      footHang: footCurve[hang],
      hangAt: hang / STRIDE_SAMPLES,
      // A foot that is still toe-down at the end of its stride is level at the strike.
      // A foot that never turns toe-down has nothing to come back from and reads 0, below any walk's.
      levelAt: footCurve[hang] > -HELD_LEVEL_DEG ? 0 : level < 0 ? 1 : (level - 1 + (0 - footCurve[level - 1]) / (footCurve[level] - footCurve[level - 1])) / STRIDE_SAMPLES,
      ankleLift: ankleCurve[lift],
      ankleAtStrike: median(strikes.map(i => series.ankleHeight[i])) - floorAnkle,
      toeClearance: Math.min(...toeCurve.slice(Math.min(lift, 0.96 * STRIDE_SAMPLES - 1), 0.96 * STRIDE_SAMPLES)),
      slide: median(own.map(({ from, to }) => {
        const a = ankle[Math.round(from + FLAT_FROM * (to - from))]
        const b = ankle[Math.round(from + FLAT_TO * (to - from))]
        return Math.hypot(b[0] - a[0], b[2] - a[2]) / legLength
      })),
      stanceShare: median(own.map(({ from, to }) => down.slice(from, to).filter(Boolean).length / (to - from))),
    }
    return [name, leg]
  })) as Record<LegSide, WalkLeg>

  const all = sides.flatMap(side => side.strides)
  const walked = stretches.flatMap(stretch => stretch.frames)
  const stepWidth = median(sides.flatMap((side, s) => side.strikes.map(i => Math.abs(leftward(sub(side.ankle[i], sides[1 - s].ankle[i]), i)) / legLength)))
  const hipSpacing = median(walked.map(i => norm(sub(sides[0].hip[i], sides[1].hip[i])) / legLength))
  const midHip = Array.from({ length: frames }, (_, i) => (sides[0].hip[i][1] + sides[1].hip[i][1]) / 2 / legLength)
  const steps: WalkSteps = {
    stepLength: median(all.map(({ from, to }) => (progress[to] - progress[from]) / 2)),
    stepWidth,
    // A skeleton whose two leg joints are one point has no spacing to compare by.
    stepWidthInHips: hipSpacing > 0 ? stepWidth / hipSpacing : 0,
    doubleSupport: walked.filter(i => sides[0].down[i] && sides[1].down[i]).length / walked.length,
    strideTimeChange: cv(all.map(({ from, to }) => to - from)) ?? 0,
    strideLengthChange: cv(all.map(({ from, to }) => progress[to] - progress[from])) ?? 0,
    hipRise: sides.reduce((sum, side) => sum + rangeOf(meanCurve(side.strides.map(({ from, to }) => resampled(midHip, from, to)))), 0) / sides.length,
  }
  return { strides, stepRate: 2 * strides * HZ / stretches.reduce((sum, stretch) => sum + stretch.to - stretch.from, 0), legs, steps }
}

/** A trace's legs over every walking span of four strides or more with its turns left in, as a capture walk is read. */
export function readWalkLegs(input: DecodedMotionTrace): WalkLegsReading {
  const p = prepareTrace(input)
  const positions = jointPositions(p)
  return walkLegs(p, positions, gaitSteps(p, positions), [])
}

/** The mean of the two legs' reading. */
export function bothLegs(legs: Readonly<Record<LegSide, WalkLeg>>, key: WalkLegKey): number {
  return (legs.left[key] + legs.right[key]) / 2
}

const finite = v.pipe(v.number(), v.finite())
const leg = v.strictObject(Object.fromEntries(WALK_LEG_KEYS.map(key => [key, finite])) as Record<WalkLegKey, typeof finite>)
const steps = v.strictObject(Object.fromEntries(WALK_STEP_KEYS.map(key => [key, finite])) as Record<WalkStepKey, typeof finite>)
const spread = v.strictObject({ value: finite, p5: finite, p95: finite })
const band = v.strictObject({ p5: finite, p25: finite, p50: finite, p75: finite, p95: finite })
const walkLegsFitSchema = v.strictObject({
  kind: v.literal('walk-legs-fit'),
  version: v.literal(1),
  source: v.strictObject({
    manifestSha256: v.string(),
    datasets: v.array(v.strictObject({ id: v.string(), licence: v.string(), url: v.string() })),
  }),
  /** One capture style each: derived statistics only, never its frames. */
  styles: v.array(v.strictObject({ clip: v.string(), strides: finite, stepRate: finite, left: leg, right: leg, steps })),
  /**
   * What a generator's leg plan uses, each `value` beside the styles' 5th and 95th percentiles, a style's value being
   * the mean of its two legs. `reach` is how far the leg is stretched at the heel strike, as a share of its length.
   * `hangAt` is the share of the stride at which the swinging foot is most toe-down, from where it turns toe-up for
   * the strike.
   */
  fit: v.strictObject({ reach: spread, hangAt: spread }),
  /** The spread of the styles for each reading, a leg reading being the mean of the style's two legs. */
  bands: v.strictObject(Object.fromEntries([...WALK_LEG_KEYS, ...WALK_STEP_KEYS].map(key => [key, band])) as Record<WalkLegKey | WalkStepKey, typeof band>),
})
export type WalkLegsFit = v.InferOutput<typeof walkLegsFitSchema>
export type WalkLegsStyle = WalkLegsFit['styles'][number]
export type WalkLegsBand = v.InferOutput<typeof band>

/** Fitted values are stored to a thousandth, so the generator's copy is exact. */
const stored = (value: number) => Math.round(value * 1000) / 1000 + 0

/**
 * The fit over the styles, each style one vote and a style's value the mean of its two legs, as the walk's pitch,
 * travel and arms are fitted: each value is the median of the styles' values.
 */
export function fitWalkLegs(styles: readonly WalkLegsStyle[]): Pick<WalkLegsFit, 'fit' | 'bands'> {
  const both = (key: WalkLegKey) => styles.map(style => bothLegs(style, key))
  const size = (values: readonly number[]) => ({ value: stored(percentile(values, 0.5)), p5: stored(percentile(values, 0.05)), p95: stored(percentile(values, 0.95)) })
  const bandOf = (values: readonly number[]): WalkLegsBand => ({ p5: percentile(values, 0.05), p25: percentile(values, 0.25), p50: percentile(values, 0.5), p75: percentile(values, 0.75), p95: percentile(values, 0.95) })
  return {
    fit: { reach: size(both('reachAtStrike')), hangAt: size(both('hangAt')) },
    bands: {
      ...Object.fromEntries(WALK_LEG_KEYS.map(key => [key, bandOf(both(key))])) as Record<WalkLegKey, WalkLegsBand>,
      ...Object.fromEntries(WALK_STEP_KEYS.map(key => [key, bandOf(styles.map(style => style.steps[key]))])) as Record<WalkStepKey, WalkLegsBand>,
    },
  }
}

export const WALK_LEGS_FIT_FILE = new URL('../../../fixtures/motion3d/walk-legs-v1.json', import.meta.url)

export function readWalkLegsFit(file: URL | string = WALK_LEGS_FIT_FILE): WalkLegsFit {
  return v.parse(walkLegsFitSchema, JSON.parse(readFileSync(file, 'utf8')))
}
