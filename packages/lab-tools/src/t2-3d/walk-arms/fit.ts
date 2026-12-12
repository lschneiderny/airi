import type { MotionTraceBone } from '@proj-airi/motion-driver-humanoid/motion-trace'
import type { DecodedMotionTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import type { PreparedTrace, Vec3 } from '../metrics'
import type { GaitSteps } from '../metrics/gait'

import { readFileSync } from 'node:fs'

import { MOTION_TRACE_CHANNELS } from '@proj-airi/motion-driver-humanoid/motion-trace'
import { DEG, heading, HZ, median, sub } from '@proj-airi/qa-tools/t2-3d/metrics/math'

import * as v from 'valibot'

import { CAPTURED_CHANNELS } from '../captured/library'
import { CapturedSolver } from '../captured/solve'
import { percentile } from '../gate/bands'
import { prepareTrace } from '../metrics'
import { butterworth } from '../metrics/filter'
import { gaitSteps, jointPositions } from '../metrics/gait'
import { inverse } from '../realism/linear'
import { steadyStretches } from '../reports/walk-head'
import { aboutAverageProgress, pathProgress } from '../walk-travel/fit'

export const ARM_SIDES = ['left', 'right'] as const
export type ArmSide = typeof ARM_SIDES[number]

/**
 * What the reading holds of one arm. The first four are the arm against the chest, as the gait writes it. `flex`,
 * `elbow` and `abduct` are joint angles of the performer's arm, read through the lab solver that turns a pose into the
 * performer's channels (`CapturedSolver`). All four come from the joints' places in the chest's frame and not from a
 * bone's own turn, so a capture walk and a headless run read alike whatever pose their skeletons rest in. The next
 * three are the arm's segments in the world, as a viewer sees them, with the trunk's own motion in them. The last four
 * are the wrist's path: against the shoulder in arm lengths, and forward and back about the body's average progress in
 * leg lengths, which is the path a camera that moves with the walk shows.
 */
export const WALK_ARM_SERIES = ['flex', 'elbow', 'clavicle', 'clavicleRise', 'abduct', 'upperFore', 'chestFore', 'upperSide', 'forearmFore', 'handFore', 'handSide', 'handRise', 'handInSpace'] as const
export type WalkArmSeries = typeof WALK_ARM_SERIES[number]

export const WALK_ARM_MEASURES: Readonly<Record<WalkArmSeries, { readonly label: string, readonly unit: string, readonly digits: number, readonly measure: string }>> = {
  flex: { label: 'upper arm swing', unit: 'deg', digits: 1, measure: 'the upper arm\'s flexion against the chest, positive forward' },
  elbow: { label: 'elbow bend', unit: 'deg', digits: 1, measure: 'the angle between the upper arm and the forearm, 0 straight' },
  clavicle: { label: 'shoulder forward', unit: 'deg', digits: 2, measure: 'the clavicle\'s angle forward of straight out to the side, in the chest\'s frame; its mean is how the skeleton is built, so only its swing compares' },
  clavicleRise: { label: 'shoulder up', unit: 'deg', digits: 2, measure: 'the clavicle\'s angle above straight out to the side, in the chest\'s frame; its mean is how the skeleton is built, so only its swing compares' },
  abduct: { label: 'upper arm out', unit: 'deg', digits: 1, measure: 'the upper arm\'s angle out from the chest\'s side' },
  upperFore: { label: 'upper arm fore-aft in the world', unit: 'deg', digits: 1, measure: 'the upper arm\'s angle from straight down along the direction of travel' },
  chestFore: { label: 'chest\'s part of the upper arm fore-aft', unit: 'deg', digits: 2, measure: 'the upper arm\'s fore-aft angle in the world less its flexion against the chest: what the chest\'s own motion adds to the swing a viewer sees' },
  upperSide: { label: 'upper arm sideways in the world', unit: 'deg', digits: 1, measure: 'the upper arm\'s angle from straight down across the direction of travel, positive outward' },
  forearmFore: { label: 'forearm fore-aft in the world', unit: 'deg', digits: 1, measure: 'the forearm\'s angle from straight down along the direction of travel' },
  handFore: { label: 'hand fore-aft', unit: 'arm lengths', digits: 3, measure: 'the wrist\'s offset from the shoulder joint along the direction of travel' },
  handSide: { label: 'hand sideways', unit: 'arm lengths', digits: 3, measure: 'the wrist\'s offset from the shoulder joint across the direction of travel, positive outward' },
  handRise: { label: 'hand height', unit: 'arm lengths', digits: 3, measure: 'the wrist\'s height against the shoulder joint, -1 for a straight arm hanging down' },
  handInSpace: { label: 'hand in space', unit: 'L', digits: 3, measure: 'the wrist\'s place along the direction of travel about the body\'s average progress, the hips\' progress along the path averaged over one stride around each frame' },
}

/**
 * The series `walk-form` judges, each by the range of its mean stride as the mean of the two arms: the four sizes the
 * gait is fitted by, and the wrist's travel forward and back, which is what a viewer sees of them.
 */
export const WALK_ARM_JUDGED = ['flex', 'elbow', 'clavicle', 'clavicleRise', 'handFore', 'handInSpace'] as const satisfies readonly WalkArmSeries[]

/**
 * One series over the walk's strides. `front` and `back` are how far the mean stride goes above and below its own mean,
 * so their sum is the range of the mean stride: what repeats, without a single stride's noise. `stride` and `step` are
 * the amplitudes of the mean stride's sinusoids once and twice a stride. `change` is how much the size differs from one
 * stride to the next, as a share of the mean size: each stride has a gain, its projection on the mean stride, and
 * `change` is the root mean square difference of consecutive strides' gains over the square root of two, which is the
 * gains' deviation when they are independent. It is null without two consecutive strides or a mean stride that moves.
 * `speed` is the root mean square of the series' rate of change, in its unit a second, with the series low-passed at
 * `SPEED_CUTOFF_HZ` as the gate low-passes a bone's activity. It takes in everything the series does, where the range
 * takes in only what repeats, and it grows with the cadence. `repeat` is the same speed of the mean stride alone, played
 * at the walk's own strides: what of the speed repeats. `residual` is the same speed of the series less its mean stride:
 * what of the speed does not repeat. `smooth` is the speed of one sinusoid a stride with the mean stride's range at the
 * walk's cadence: the slowest a swing of that size and cadence can be.
 */
export interface ArmSwing {
  readonly mean: number
  readonly front: number
  readonly back: number
  readonly stride: number
  readonly step: number
  readonly change: number | null
  readonly speed: number
  readonly repeat: number
  readonly residual: number
  readonly smooth: number
}
export const ARM_SWING_KEYS = ['mean', 'front', 'back', 'stride', 'step', 'change', 'speed', 'repeat', 'residual', 'smooth'] as const
/**
 * `range` is the mean stride's range, `front` plus `back`, and `frontShare` the share of it above the mean. `second` is
 * the size of the mean stride's sinusoid twice a stride over that of its sinusoid once a stride. `shape` is `repeat`
 * over `smooth`: 1 for a plain sinusoid, and more the more the mean stride has in it. `stray` is `residual` over
 * `smooth`: the speed of what does not repeat from stride to stride, beside the same smooth swing.
 */
export type ArmSwingKey = typeof ARM_SWING_KEYS[number] | 'range' | 'frontShare' | 'second' | 'shape' | 'stray'

export interface WalkArmSide {
  readonly series: Readonly<Record<WalkArmSeries, ArmSwing>>
  /**
   * How far the elbow's bend trails the upper arm's swing, in strides: the difference of the two series' once-a-stride
   * sinusoids, positive when the elbow bends after the upper arm comes forward.
   */
  readonly elbowLag: number
  /**
   * The elbow's sinusoid twice a stride as two parts, each over the size of its sinusoid once a stride, with the
   * stride's angle counted from that sinusoid's peak: `inStep` peaks with it, and `late` an eighth of a stride after
   * it, or before it when negative. With `inStep` above 0 the elbow is bent for less of the stride than it is straight;
   * with `late` below 0 it also bends faster than it straightens. Null for an elbow that does not bend.
   */
  readonly elbowSecond: { readonly inStep: number, readonly late: number } | null
  /** How far the clavicle's rise trails the upper arm's swing, in strides, between the two series' once-a-stride sinusoids. */
  readonly riseLag: number
  /**
   * The share of the chest's pitch with each step that the upper arm takes out. The chest pitches twice a stride and
   * would carry a rigid arm with it (`chestFore`'s sinusoid twice a stride). `counter` is the part of the flexion's
   * sinusoid twice a stride that runs against it, over its size: 1 for an arm that hangs still in the world while the
   * chest nods, 0 for an arm that rides the chest, below 0 for one that adds to the nod. Null for a chest that does
   * not pitch.
   */
  readonly counter: number | null
}

export interface WalkArmsReading {
  readonly strides: number
  /** Steps per second over every stretch together; null without a stretch. */
  readonly stepRate: number | null
  /** Null when the trace holds no stretch of enough strides, lacks an arm joint or a trunk bone, or is not at 60 Hz. */
  readonly sides: Readonly<Record<ArmSide, WalkArmSide>> | null
}

const NOT_READ: WalkArmsReading = { strides: 0, stepRate: null, sides: null }

/** Sinusoids the mean stride is fitted with, from once to four times a stride. */
const HARMONICS = 4
/** The low-pass a series' speed is read through, the gate's for a bone's activity (`prepareTrace`). */
const SPEED_CUTOFF_HZ = 6
/** A mean stride whose range is at or under this, in the series' unit, is rounding and not motion. */
const NO_MOTION = 1e-9
/** Degrees. A chest whose pitch twice a stride is smaller is still: what is left is the rounding of the recorded rotations. */
const NO_NOD = 1e-3

/**
 * The mean stride of `x`: a least-squares fit of a mean, a linear drift and `HARMONICS` sinusoids of the stride phase
 * (radians, 2 pi a stride), as `strideComponents` fits two. `cos[k]` and `sin[k]` belong to k + 1 cycles a stride.
 */
export function meanStride(x: readonly number[], phase: readonly number[]): { mean: number, cos: number[], sin: number[] } {
  const n = x.length
  const width = 2 + 2 * HARMONICS
  const basis = phase.map((angle, i) => {
    const row = [1, 2 * i / (n - 1) - 1]
    for (let k = 1; k <= HARMONICS; k++)
      row.push(Math.cos(k * angle), Math.sin(k * angle))
    return row
  })
  const normal = Array.from({ length: width }, (_, a) => Array.from({ length: width }, (_, b) => basis.reduce((sum, row) => sum + row[a] * row[b], 0)))
  const moment = Array.from({ length: width }, (_, a) => basis.reduce((sum, row, i) => sum + row[a] * x[i], 0))
  const solved = inverse(normal).map(row => row.reduce((sum, value, k) => sum + value * moment[k], 0))
  return {
    mean: solved[0],
    cos: Array.from({ length: HARMONICS }, (_, k) => solved[2 + 2 * k]),
    sin: Array.from({ length: HARMONICS }, (_, k) => solved[3 + 2 * k]),
  }
}

export function cycleAt(cycle: { cos: readonly number[], sin: readonly number[] }, angle: number): number {
  let value = 0
  for (let k = 0; k < HARMONICS; k++)
    value += cycle.cos[k] * Math.cos((k + 1) * angle) + cycle.sin[k] * Math.sin((k + 1) * angle)
  return value
}

export interface SeriesSums {
  weight: number
  mean: number
  front: number
  back: number
  stride: number
  step: number
  /** The once-a-stride sinusoid summed over the stretches, for the series' lag, and the twice-a-stride one. */
  cos: number
  sin: number
  cos2: number
  sin2: number
  squaredChange: number
  gain: number
  gains: number
  pairs: number
  squaredSpeed: number
  squaredRepeat: number
  squaredResidual: number
  smooth: number
}

export const emptySums = (): SeriesSums => ({ weight: 0, mean: 0, front: 0, back: 0, stride: 0, step: 0, cos: 0, sin: 0, cos2: 0, sin2: 0, squaredChange: 0, gain: 0, gains: 0, pairs: 0, squaredSpeed: 0, squaredRepeat: 0, squaredResidual: 0, smooth: 0 })

/**
 * Adds one stretch of one series to its sums. `marks` are the samples at which the arm's own side strikes its heel:
 * each pair of consecutive ones bounds a stride whose size `change` compares with the next.
 */
export function addStretch(sums: SeriesSums, x: readonly number[], phase: readonly number[], strides: number, marks: readonly number[]): void {
  const cycle = meanStride(x, phase)
  let front = Number.NEGATIVE_INFINITY
  let back = Number.POSITIVE_INFINITY
  for (let k = 0; k < 360; k++) {
    const value = cycleAt(cycle, k * Math.PI / 180)
    front = Math.max(front, value)
    back = Math.min(back, value)
  }
  sums.weight += strides
  sums.mean += cycle.mean * strides
  sums.front += front * strides
  sums.back += -back * strides
  sums.stride += Math.hypot(cycle.cos[0], cycle.sin[0]) * strides
  sums.step += Math.hypot(cycle.cos[1], cycle.sin[1]) * strides
  sums.cos += cycle.cos[0] * strides
  sums.sin += cycle.sin[0] * strides
  sums.cos2 += cycle.cos[1] * strides
  sums.sin2 += cycle.sin[1] * strides
  const repeated = phase.map(angle => cycleAt(cycle, angle))
  sums.squaredSpeed += meanSquaredRate(x) * strides
  sums.squaredRepeat += meanSquaredRate(repeated) * strides
  sums.squaredResidual += meanSquaredRate(x.map((value, k) => value - repeated[k])) * strides
  // A sinusoid of amplitude a at f cycles a second changes at 2 pi f a over the square root of two.
  sums.smooth += Math.PI * (strides * HZ / x.length) * (front - back) / Math.SQRT2 * strides
  if (front - back <= NO_MOTION)
    return
  // Each stride's gain: the least-squares scale of the mean stride onto that stride's samples, both about their means.
  let previous: number | null = null
  for (let stride = 0; stride + 1 < marks.length; stride++) {
    const from = marks[stride]
    const to = marks[stride + 1]
    let xMean = 0
    let cMean = 0
    const shape: number[] = []
    for (let k = from; k < to; k++) {
      shape.push(cycleAt(cycle, phase[k]))
      xMean += x[k] / (to - from)
      cMean += shape[k - from] / (to - from)
    }
    let cross = 0
    let square = 0
    for (let k = from; k < to; k++) {
      cross += (x[k] - xMean) * (shape[k - from] - cMean)
      square += (shape[k - from] - cMean) ** 2
    }
    const gain = square > 0 ? cross / square : null
    if (gain !== null) {
      sums.gain += gain
      sums.gains++
      if (previous !== null) {
        sums.squaredChange += (gain - previous) ** 2
        sums.pairs++
      }
    }
    previous = gain
  }
}

/** The mean square of a series' rate of change, in its unit a second squared, with the series low-passed at `SPEED_CUTOFF_HZ`. */
function meanSquaredRate(x: readonly number[]): number {
  const smooth = butterworth(x, SPEED_CUTOFF_HZ)
  let squared = 0
  for (let k = 1; k < smooth.length; k++)
    squared += ((smooth[k] - smooth[k - 1]) * HZ) ** 2
  return squared / Math.max(1, smooth.length - 1)
}

export function swingOf(sums: SeriesSums): ArmSwing {
  const meanGain = sums.gains ? sums.gain / sums.gains : 0
  return {
    mean: sums.mean / sums.weight,
    front: sums.front / sums.weight,
    back: sums.back / sums.weight,
    stride: sums.stride / sums.weight,
    step: sums.step / sums.weight,
    change: sums.pairs && meanGain > 0 ? Math.sqrt(sums.squaredChange / sums.pairs / 2) / meanGain : null,
    speed: Math.sqrt(sums.squaredSpeed / sums.weight),
    repeat: Math.sqrt(sums.squaredRepeat / sums.weight),
    residual: Math.sqrt(sums.squaredResidual / sums.weight),
    smooth: sums.smooth / sums.weight,
  }
}

const SOLVED: Readonly<Record<'flex' | 'elbow' | 'abduct', 'Flex' | 'Elbow' | 'Abduct'>> = { flex: 'Flex', elbow: 'Elbow', abduct: 'Abduct' }

/** One arm over one steady stretch: every series by frame, the stride phase from its own side's heel strike, and those strikes. */
interface ArmStretchSide {
  readonly series: Readonly<Record<WalkArmSeries, readonly number[]>>
  /** Radians, 2 pi a stride, 0 at a heel strike of the arm's own side. */
  readonly phase: readonly number[]
  /** The samples of the stretch at which the arm's own side strikes its heel. */
  readonly marks: readonly number[]
}

interface ArmStretch {
  readonly strides: number
  /** Frames from the stretch's first to its last. */
  readonly frames: number
  readonly sides: Readonly<Record<ArmSide, ArmStretchSide>>
}

/**
 * Each arm's series over a walk's steady stretches (`steadyStretches`; an empty `turning` leaves the turns in), with
 * the stride phase counted from a heel strike of the arm's own side, as the lab reads one, so the two arms read alike.
 * Null when the trace holds no stretch of enough strides, lacks an arm joint or a trunk bone, or is not recorded at
 * 60 Hz: the solver takes recorded frames one by one.
 */
function armStretches(input: DecodedMotionTrace, p: PreparedTrace, positions: Readonly<Partial<Record<MotionTraceBone, readonly Vec3[]>>>, gait: GaitSteps, turning: readonly boolean[]): ArmStretch[] | null {
  const stretches = steadyStretches(gait, turning)
  const { rig } = input.trace
  const joints = ARM_SIDES.map(side => ({ shoulder: positions[`${side}UpperArm`], elbow: positions[`${side}LowerArm`], wrist: positions[`${side}Hand`] }))
  const bone = (name: MotionTraceBone) => rig.bones.indexOf(name)
  const chest = bone('upperChest') >= 0 ? bone('upperChest') : bone('chest')
  // The solver reads the trunk it measures the arms against.
  const solved = (['hips', 'spine', 'chest', 'neck', 'head', 'leftShoulder', 'rightShoulder'] as const).every(name => bone(name) >= 0)
  if (!stretches.length || !solved || input.trace.hz !== HZ || joints.some(joint => !joint.shoulder || !joint.elbow || !joint.wrist))
    return null
  const legLength = rig.legLength
  const hips = p.rootPosition
  const progress = pathProgress(p, gait)
  // A prepared frame is a recorded frame from `scoredFrom` on; the solver takes the recorded one.
  const width = MOTION_TRACE_CHANNELS.length
  const recordedTime = (frame: number) => input.channels[frame * width]
  let first = 0
  while (first < input.trace.frames - 1 && recordedTime(first) < input.trace.scoredFrom)
    first++
  const solver = new CapturedSolver(input, null)
  const row = new Float32Array(CAPTURED_CHANNELS.length)
  const segment = (name: MotionTraceBone) => Math.hypot(...rig.restOffsets[bone(name)])
  const armLength = ARM_SIDES.map(side => segment(`${side}LowerArm`) + segment(`${side}Hand`))
  return stretches.map((stretch) => {
    const about = aboutAverageProgress(progress, stretch)
    const series = ARM_SIDES.map(() => Object.fromEntries(WALK_ARM_SERIES.map(name => [name, [] as number[]])) as Record<WalkArmSeries, number[]>)
    stretch.frames.forEach((frame, k) => {
      if (Math.abs(recordedTime(first + frame) - p.times[frame]) > 1e-4)
        throw new Error(`${rig.id} is not recorded at ${HZ} Hz, so its frames cannot be solved one by one`)
      const path = gait.path[frame]
      const pose = solver.solve(first + frame, path, row, 0)
      const toChest = pose.rotations[chest].clone().invert()
      const along = (vector: Vec3) => vector[0] * Math.sin(path) + vector[2] * Math.cos(path)
      const leftward = (vector: Vec3) => vector[0] * Math.cos(path) - vector[2] * Math.sin(path)
      ARM_SIDES.forEach((side, s) => {
        const outward = side === 'left' ? 1 : -1
        const shoulder = (joints[s].shoulder as readonly Vec3[])[frame]
        const elbow = (joints[s].elbow as readonly Vec3[])[frame]
        const wrist = (joints[s].wrist as readonly Vec3[])[frame]
        const upper = sub(elbow, shoulder)
        const forearm = sub(wrist, elbow)
        const hand = sub(wrist, shoulder)
        const out = series[s]
        for (const [name, solved] of Object.entries(SOLVED) as [keyof typeof SOLVED, typeof SOLVED[keyof typeof SOLVED]][])
          out[name].push(row[CAPTURED_CHANNELS.indexOf(`${side}${solved}`)] * DEG)
        const clavicle = pose.positions[bone(`${side}UpperArm`)].clone().sub(pose.positions[bone(`${side}Shoulder`)]).applyQuaternion(toChest)
        out.clavicle.push(Math.atan2(clavicle.z, outward * clavicle.x) * DEG)
        out.clavicleRise.push(Math.atan2(clavicle.y, outward * clavicle.x) * DEG)
        out.upperFore.push(Math.atan2(along(upper), -upper[1]) * DEG)
        out.chestFore.push(out.upperFore[k] - out.flex[k])
        out.upperSide.push(Math.atan2(outward * leftward(upper), -upper[1]) * DEG)
        out.forearmFore.push(Math.atan2(along(forearm), -forearm[1]) * DEG)
        out.handFore.push(along(hand) / armLength[s])
        out.handSide.push(outward * leftward(hand) / armLength[s])
        out.handRise.push(hand[1] / armLength[s])
        out.handInSpace.push(about[k] + along(sub(wrist, hips[frame])) / legLength)
      })
    })
    const arm = (side: ArmSide, s: number): ArmStretchSide => ({
      series: series[s],
      // The other foot strikes half a stride from this one, near enough for a lag that only places the arm in its stride.
      phase: side === stretch.foot ? stretch.phase : stretch.phase.map(angle => angle - Math.PI),
      marks: (gait.feet[side]?.heel ?? []).filter(frame => frame >= stretch.from && frame <= stretch.to).map(frame => frame - stretch.from),
    })
    return { strides: stretch.strides, frames: stretch.to - stretch.from, sides: { left: arm('left', 0), right: arm('right', 1) } }
  })
}

/**
 * How each arm moves over a walk's steady stretches (`armStretches`). Over several stretches, weighted by strides, a
 * statistic is the mean of the stretches' statistics, the elbow's lag is taken between the stretches' mean sinusoids,
 * and `change` is over every pair of consecutive strides between heel strikes of the arm's own side.
 */
export function walkArms(input: DecodedMotionTrace, p: PreparedTrace, positions: Readonly<Partial<Record<MotionTraceBone, readonly Vec3[]>>>, gait: GaitSteps, turning: readonly boolean[]): WalkArmsReading {
  const stretches = armStretches(input, p, positions, gait, turning)
  if (!stretches)
    return NOT_READ
  const strides = stretches.reduce((sum, stretch) => sum + stretch.strides, 0)
  const sums = ARM_SIDES.map(() => Object.fromEntries(WALK_ARM_SERIES.map(series => [series, emptySums()])) as Record<WalkArmSeries, SeriesSums>)
  for (const stretch of stretches) {
    ARM_SIDES.forEach((side, s) => {
      const arm = stretch.sides[side]
      for (const name of WALK_ARM_SERIES)
        addStretch(sums[s][name], arm.series[name], arm.phase, stretch.strides, arm.marks)
    })
  }
  const sides = Object.fromEntries(ARM_SIDES.map((side, s) => {
    const once = (series: WalkArmSeries) => Math.atan2(sums[s][series].sin, sums[s][series].cos)
    const lag = (once('elbow') - once('flex')) / (2 * Math.PI)
    // The elbow's sinusoid twice a stride, turned to count the stride's angle from the peak of its sinusoid once a stride.
    const elbow = sums[s].elbow
    const first = Math.hypot(elbow.cos, elbow.sin)
    const turn = 2 * once('elbow')
    const riseLag = (once('clavicleRise') - once('flex')) / (2 * Math.PI)
    const { flex, chestFore } = sums[s]
    const chestSquared = chestFore.cos2 ** 2 + chestFore.sin2 ** 2
    return [side, {
      series: Object.fromEntries(WALK_ARM_SERIES.map(name => [name, swingOf(sums[s][name])])) as Record<WalkArmSeries, ArmSwing>,
      elbowLag: lag - Math.round(lag),
      elbowSecond: first > NO_MOTION * elbow.weight
        ? { inStep: (elbow.cos2 * Math.cos(turn) + elbow.sin2 * Math.sin(turn)) / first, late: (elbow.sin2 * Math.cos(turn) - elbow.cos2 * Math.sin(turn)) / first }
        : null,
      riseLag: riseLag - Math.round(riseLag),
      counter: chestSquared > (NO_NOD * sums[s].flex.weight) ** 2 ? -(flex.cos2 * chestFore.cos2 + flex.sin2 * chestFore.sin2) / chestSquared : null,
    }]
  })) as Record<ArmSide, WalkArmSide>
  return { strides, stepRate: 2 * strides * HZ / stretches.reduce((sum, stretch) => sum + stretch.frames, 0), sides }
}

export interface WalkArmsWhole extends WalkArmsReading {
  /** Each side's forearm lag as `wrist-lags` reads it; null without a walk window or an arm joint. */
  readonly forearmLag: Readonly<Record<ArmSide, { lagMs: number, r: number } | null>>
}

/**
 * A trace's arms over every walking span of four strides or more with its turns left in, as a capture walk is read,
 * with the forearm's lag over its walk windows.
 */
export function readWalkArms(input: DecodedMotionTrace): WalkArmsWhole {
  const p = prepareTrace(input)
  const positions = jointPositions(p)
  const lags = forearmLags(p, positions)
  return {
    ...walkArms(input, p, positions, gaitSteps(p, positions), []),
    forearmLag: { left: lags ? medianForearmLag(lags.left) : null, right: lags ? medianForearmLag(lags.right) : null },
  }
}

/** One statistic of one series. Null where it is not read: a `change` of a series that does not move, or a share of nothing. */
export function armStatistic(side: WalkArmSide, series: WalkArmSeries, key: ArmSwingKey): number | null {
  const swing = side.series[series]
  if (key === 'range')
    return swing.front + swing.back
  if (key === 'frontShare')
    return swing.front + swing.back > NO_MOTION ? swing.front / (swing.front + swing.back) : null
  if (key === 'second')
    return swing.stride > NO_MOTION ? swing.step / swing.stride : null
  if (key === 'shape')
    return swing.smooth > NO_MOTION ? swing.repeat / swing.smooth : null
  if (key === 'stray')
    return swing.smooth > NO_MOTION ? swing.residual / swing.smooth : null
  return swing[key]
}

/** The mean of the two arms' statistic; null when either arm's is not read. */
export function bothArms(sides: Readonly<Record<ArmSide, WalkArmSide>>, series: WalkArmSeries, key: ArmSwingKey): number | null {
  const left = armStatistic(sides.left, series, key)
  const right = armStatistic(sides.right, series, key)
  return left === null || right === null ? null : (left + right) / 2
}

export interface ForearmLag {
  /** Motion time of the window's first frame, seconds. */
  readonly start: number
  readonly lagMs: number
  readonly r: number
}

/** Frames each way over which the forearm's lag is searched: the gate's `gait.armSwingLagMs` range until gate version 8. */
export const FOREARM_LAG_FRAMES = 15

/**
 * How long the forearm's swing trails the upper arm's, per walk window and side, as `walk-form`'s `wrist-lags` line
 * reads it: each segment's angle from straight down along the facing, in the world, and the lag within
 * `FOREARM_LAG_FRAMES` at which the two correlate most, with that correlation.
 */
export function forearmLags(p: PreparedTrace, positions: Readonly<Partial<Record<MotionTraceBone, readonly Vec3[]>>>): Record<ArmSide, ForearmLag[]> | null {
  const sagittal = (from: readonly Vec3[], to: readonly Vec3[]) => from.map((joint, i) => {
    const h = heading(sub(to[i], joint), p.yaw[Math.min(i, p.yaw.length - 1)])
    return Math.atan2(h[2], -h[1])
  })
  const lags: Partial<Record<ArmSide, ForearmLag[]>> = {}
  for (const side of ARM_SIDES) {
    const shoulder = positions[`${side}UpperArm`]
    const elbow = positions[`${side}LowerArm`]
    const wrist = positions[`${side}Hand`]
    if (!shoulder || !elbow || !wrist)
      return null
    const upper = sagittal(shoulder, elbow)
    const fore = sagittal(elbow, wrist)
    lags[side] = p.windows.flatMap((w) => {
      let best: { lag: number, r: number } | null = null
      for (let k = -FOREARM_LAG_FRAMES; k <= FOREARM_LAG_FRAMES; k++) {
        const a: number[] = []
        const b: number[] = []
        for (let t = w.start; t < w.end; t++) {
          if (t + k >= w.start && t + k < w.end) {
            a.push(upper[t])
            b.push(fore[t + k])
          }
        }
        const r = pearson(a, b)
        if (r !== null && (best === null || r > best.r))
          best = { lag: k, r }
      }
      return best ? [{ start: p.times[w.start], lagMs: best.lag * 1000 / HZ, r: best.r }] : []
    })
  }
  return lags as Record<ArmSide, ForearmLag[]>
}

/** Pearson's r; null for fewer than two samples or a series that does not vary. */
export function pearson(a: readonly number[], b: readonly number[]): number | null {
  const n = a.length
  if (n < 2)
    return null
  const ma = a.reduce((s, x) => s + x, 0) / n
  const mb = b.reduce((s, x) => s + x, 0) / n
  let ab = 0
  let aa = 0
  let bb = 0
  for (let i = 0; i < n; i++) {
    ab += (a[i] - ma) * (b[i] - mb)
    aa += (a[i] - ma) ** 2
    bb += (b[i] - mb) ** 2
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : null
}

/** One side's forearm lag over a trace's walk windows: the median lag and the median correlation; null without a window. */
export function medianForearmLag(lags: readonly ForearmLag[]): { lagMs: number, r: number } | null {
  return lags.length ? { lagMs: median(lags.map(lag => lag.lagMs)), r: median(lags.map(lag => lag.r)) } : null
}

const finite = v.pipe(v.number(), v.finite())
const swing = v.strictObject({ mean: finite, front: finite, back: finite, stride: finite, step: finite, change: v.nullable(finite), speed: finite, repeat: finite, residual: finite, smooth: finite })
const armSide = v.strictObject({
  series: v.strictObject(Object.fromEntries(WALK_ARM_SERIES.map(series => [series, swing])) as Record<WalkArmSeries, typeof swing>),
  elbowLag: finite,
  elbowSecond: v.nullable(v.strictObject({ inStep: finite, late: finite })),
  riseLag: finite,
  counter: v.nullable(finite),
  /** The forearm's lag behind the upper arm as `walk-form`'s `wrist-lags` line reads it, with its correlation. */
  forearmLagMs: finite,
  forearmLagR: finite,
})
const spread = v.strictObject({ value: finite, p5: finite, p95: finite })
const lagSpread = v.strictObject({ ...spread.entries, agreement: finite })
const band = v.strictObject({ p5: finite, p25: finite, p50: finite, p75: finite, p95: finite })
export const WALK_ARM_BAND_KEYS = ['mean', 'range', 'frontShare', 'stride', 'step', 'second', 'change', 'speed', 'shape', 'stray'] as const satisfies readonly ArmSwingKey[]
export type WalkArmBandKey = typeof WALK_ARM_BAND_KEYS[number]
const seriesBands = v.strictObject(Object.fromEntries(WALK_ARM_BAND_KEYS.map(key => [key, band])) as Record<WalkArmBandKey, typeof band>)
const walkArmsFitSchema = v.strictObject({
  kind: v.literal('walk-arms-fit'),
  version: v.literal(2),
  source: v.strictObject({
    manifestSha256: v.string(),
    datasets: v.array(v.strictObject({ id: v.string(), licence: v.string(), url: v.string() })),
  }),
  /** One capture style each: derived statistics only, never its frames. */
  styles: v.array(v.strictObject({ clip: v.string(), strides: finite, stepRate: finite, left: armSide, right: armSide })),
  /**
   * The arm swing a generator uses, each `value` beside the styles' 5th and 95th percentiles. A style's value is the
   * mean of its two arms. `swing` is the range of the upper arm's mean stride, `elbow` of the elbow's, `clavicle` of
   * the clavicle's turn forward and back and `clavicleRise` of its turn up and down, all in degrees. A lag is in strides:
   * `elbowLag` is how far the elbow's bend trails the upper arm's swing, and `clavicleRiseLag` how far the clavicle's
   * rise trails it. A lag's percentiles are of the styles' lags within half a stride of the fitted one, and its
   * `agreement` is 1 when every style has the same lag and 0 when the lags spread evenly around the stride.
   * `elbowSecondInStep` and `elbowSecondLate` are the two parts of the elbow's sinusoid twice a stride
   * (`WalkArmSide.elbowSecond`), each the median of the styles that read one. The parts are fitted and not a size and
   * a lag, because the styles' second sinusoids peak at different times: their median size at their mean lag is a
   * larger sinusoid than the styles share, and bends the elbow above its mean for more of its range than their median.
   * `counter` is the share of the chest's pitch with each step that the upper arm takes out (`WalkArmSide`), the median
   * of the styles that read one.
   */
  fit: v.strictObject({
    swing: spread,
    elbow: spread,
    clavicle: spread,
    elbowLag: lagSpread,
    elbowSecondInStep: spread,
    elbowSecondLate: spread,
    clavicleRise: spread,
    clavicleRiseLag: lagSpread,
    counter: spread,
  }),
  /**
   * The spread of the styles, a style's value being the mean of its two arms: for each series, the percentiles of its
   * mean, of the range of its mean stride, of the share of that range above the mean, of its amplitudes once a stride
   * and once a step and the second over the first, of its change from stride to stride, of its speed, and of the speed
   * of its mean stride and of what does not repeat, each over a smooth swing's. `forearmLagMs` is the same spread of the forearm's lag as `wrist-lags` reads it.
   */
  bands: v.strictObject({
    ...Object.fromEntries(WALK_ARM_SERIES.map(series => [series, seriesBands])) as Record<WalkArmSeries, typeof seriesBands>,
    forearmLagMs: band,
  }),
})
export type WalkArmsFit = v.InferOutput<typeof walkArmsFitSchema>
export type WalkArmsStyle = WalkArmsFit['styles'][number]
export type WalkArmsBand = v.InferOutput<typeof band>

/** Fitted values are stored to a thousandth, so the generator's copy is exact. */
const stored = (value: number) => Math.round(value * 1000) / 1000 + 0

const bandOf = (values: readonly number[]): WalkArmsBand => ({ p5: percentile(values, 0.05), p25: percentile(values, 0.25), p50: percentile(values, 0.5), p75: percentile(values, 0.75), p95: percentile(values, 0.95) })

/**
 * The fit over the styles, each style one vote and a style's value the mean of its two arms, as the walk's pitch and
 * travel are fitted: a size, a share or a part of a sinusoid is the median of the styles' values, and a lag the mean
 * direction of their lags around the stride. A style's own lag is the mean direction of its two arms' lags.
 */
export function fitWalkArms(styles: readonly WalkArmsStyle[]): Pick<WalkArmsFit, 'fit' | 'bands'> {
  const both = (series: WalkArmSeries, key: ArmSwingKey) => styles.flatMap((style) => {
    const value = bothArms(style, series, key)
    return value === null ? [] : [value]
  })
  const size = (values: readonly number[]) => ({ value: stored(percentile(values, 0.5)), p5: stored(percentile(values, 0.05)), p95: stored(percentile(values, 0.95)) })
  /** The mean direction of lags around the stride, and how far the lags agree on it. */
  const direction = (lags: readonly number[]) => {
    const cos = lags.reduce((sum, lag) => sum + Math.cos(2 * Math.PI * lag), 0)
    const sin = lags.reduce((sum, lag) => sum + Math.sin(2 * Math.PI * lag), 0)
    return { lag: Math.atan2(sin, cos) / (2 * Math.PI), agreement: Math.hypot(cos, sin) / lags.length }
  }
  const lagOf = (key: 'elbowLag' | 'riseLag') => {
    const styleLags = styles.map(style => direction([style.left[key], style.right[key]]).lag)
    const { lag, agreement } = direction(styleLags)
    const around = styleLags.map(styleLag => styleLag - Math.round(styleLag - lag))
    return { value: stored(lag), p5: stored(percentile(around, 0.05)), p95: stored(percentile(around, 0.95)), agreement: stored(agreement) }
  }
  /** One reading of each arm as the styles' values, without the styles in which an arm does not read it. */
  const sided = (read: (side: WalkArmSide) => number | null) => styles.flatMap((style) => {
    const [left, right] = [read(style.left), read(style.right)]
    return left === null || right === null ? [] : [(left + right) / 2]
  })
  return {
    fit: {
      swing: size(both('flex', 'range')),
      elbow: size(both('elbow', 'range')),
      clavicle: size(both('clavicle', 'range')),
      elbowLag: lagOf('elbowLag'),
      elbowSecondInStep: size(sided(side => side.elbowSecond?.inStep ?? null)),
      elbowSecondLate: size(sided(side => side.elbowSecond?.late ?? null)),
      clavicleRise: size(both('clavicleRise', 'range')),
      clavicleRiseLag: lagOf('riseLag'),
      counter: size(sided(side => side.counter)),
    },
    bands: {
      ...Object.fromEntries(WALK_ARM_SERIES.map(series => [series, Object.fromEntries(WALK_ARM_BAND_KEYS.map(key => [key, bandOf(both(series, key))]))])) as Record<WalkArmSeries, Record<WalkArmBandKey, WalkArmsBand>>,
      forearmLagMs: bandOf(styles.map(style => (style.left.forearmLagMs + style.right.forearmLagMs) / 2)),
    },
  }
}

export const WALK_ARMS_FIT_FILE = new URL('../../../fixtures/motion3d/walk-arms-v2.json', import.meta.url)

export function readWalkArmsFit(file: URL | string = WALK_ARMS_FIT_FILE): WalkArmsFit {
  return v.parse(walkArmsFitSchema, JSON.parse(readFileSync(file, 'utf8')))
}
