import type { MotionTraceBone } from '@proj-airi/motion-driver-humanoid/motion-trace'
import type { DecodedMotionTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import type { CapturedChannel } from '../captured/library'
import type { Vec3 } from '../metrics'
import type { LegSide } from '../walk-legs/fit'

import { readFileSync } from 'node:fs'

import { MOTION_TRACE_CHANNELS } from '@proj-airi/motion-driver-humanoid/motion-trace'
import { DEG, HZ, median, sub } from '@proj-airi/qa-tools/t2-3d/metrics/math'

import * as v from 'valibot'

import { CAPTURED_CHANNELS } from '../captured/library'
import { CapturedSolver } from '../captured/solve'
import { percentile } from '../gate/bands'
import { prepareTrace } from '../metrics'
import { gaitSteps, jointPositions } from '../metrics/gait'
import { strideComponents, tilt } from '../reports/walk-head'
import { LEG_SIDES } from '../walk-legs/fit'
import { pathProgress } from '../walk-travel/fit'

/**
 * The parts of a walk whose strides the reading compares. `time` and `length` are the stride's own: its seconds and
 * the hips' progress along the path over it, in leg lengths. Every other part swings, and a stride holds the size of
 * its swing and where in the stride the swing peaks:
 *
 * - `thigh`, `upperArm`, `elbow`, `clavicle`, `clavicleRise`, `armTurn` and `forearmTurn` swing once a stride and are
 *   read on the side of the foot whose heel strikes bound the stride: the thigh's angle from straight down along the
 *   direction of travel, the arm as `walk-arms` reads it (`flex`, `elbow`, `clavicle`, `clavicleRise`), and the upper
 *   arm's twist and the forearm's pronation, the lab solver's `Twist` and `Pron`, which turn the palm with each stride.
 * - `chest`, `travel` and `head` swing with each step, twice a stride: the chest's pitch forward (the three trunk
 *   links of `walk-pitch` together), the travel forward and back of the joint the lowest trunk link turns about
 *   (`walk-travel`'s `trunkBase`), and the head's tilt toward the direction of travel (`walk-pitch`'s `headInWorld`).
 */
export const WALK_STRIDE_PARTS = ['time', 'length', 'thigh', 'upperArm', 'elbow', 'clavicle', 'clavicleRise', 'armTurn', 'forearmTurn', 'chest', 'travel', 'head'] as const
export type WalkStridePart = typeof WALK_STRIDE_PARTS[number]

/** How many times a stride each part swings; a part that does not swing has a size and no timing. */
const CYCLES: Readonly<Record<WalkStridePart, 0 | 1 | 2>> = { time: 0, length: 0, thigh: 1, upperArm: 1, elbow: 1, clavicle: 1, clavicleRise: 1, armTurn: 1, forearmTurn: 1, chest: 2, travel: 2, head: 2 }

export type WalkStrideSwing = Exclude<WalkStridePart, 'time' | 'length'>
export const WALK_STRIDE_SWINGS = WALK_STRIDE_PARTS.filter((part): part is WalkStrideSwing => CYCLES[part] > 0)

/**
 * The parts the gait varies from stride to stride (`WALK_STRIDE_FIT` in motion-driver-humanoid), which `walk-form`
 * judges against the capture walks. The stride's time and length vary by `WALK_PACE_FIT`, which `stride-pace` reports
 * and does not judge; the thigh's swing varies with the legs' plan, the clavicle's rise rides the arm's swing, and the
 * head is steadied, so those are printed and not judged.
 */
export const WALK_STRIDE_VARIED = ['upperArm', 'elbow', 'clavicle', 'chest', 'travel'] as const satisfies readonly WalkStrideSwing[]

/**
 * The palm's two turns with each stride, which the gait also varies from stride to stride on draws of their own
 * (`WALK_STRIDE_FIT`). `walk-strides` prints them beside the capture walks; `walk-form` does not judge them.
 */
export const WALK_STRIDE_TURNS = ['armTurn', 'forearmTurn'] as const satisfies readonly WalkStrideSwing[]

export const WALK_STRIDE_LABELS: Readonly<Record<WalkStridePart, string>> = {
  time: 'stride time',
  length: 'stride length',
  thigh: 'thigh',
  upperArm: 'upper arm',
  elbow: 'elbow',
  clavicle: 'clavicle forward',
  clavicleRise: 'clavicle up',
  armTurn: 'upper arm turn',
  forearmTurn: 'forearm turn',
  chest: 'chest pitch',
  travel: 'pelvis travel',
  head: 'head tilt',
}

/**
 * The pairs of parts whose strides are read together: whether a stride in which one is larger, or later, than in the
 * stride before is one in which the other is too. `arms` is the upper arm against the other side's upper arm over the
 * same stride.
 */
export const WALK_STRIDE_TOGETHER = {
  arms: ['upperArm', 'otherUpperArm'],
  armForearm: ['upperArm', 'elbow'],
  armClavicle: ['upperArm', 'clavicle'],
  armLeg: ['upperArm', 'thigh'],
  armChest: ['upperArm', 'chest'],
  armTurn: ['upperArm', 'armTurn'],
  forearmTurn: ['upperArm', 'forearmTurn'],
  turns: ['armTurn', 'forearmTurn'],
  chestTravel: ['chest', 'travel'],
} as const satisfies Readonly<Record<string, readonly [WalkStrideSwing, WalkStrideSwing | 'otherUpperArm']>>
export type WalkStrideTogether = keyof typeof WALK_STRIDE_TOGETHER
export const WALK_STRIDE_TOGETHER_KEYS = Object.keys(WALK_STRIDE_TOGETHER) as WalkStrideTogether[]

export const WALK_STRIDE_TOGETHER_LABELS: Readonly<Record<WalkStrideTogether, string>> = {
  arms: 'the two upper arms',
  armForearm: 'upper arm and elbow',
  armClavicle: 'upper arm and clavicle',
  armLeg: 'upper arm and thigh',
  armChest: 'upper arm and chest',
  armTurn: 'upper arm and its turn',
  forearmTurn: 'upper arm and the forearm\'s turn',
  turns: 'the upper arm\'s turn and the forearm\'s',
  chestTravel: 'chest and pelvis travel',
}

export const WALK_PACE_KEYS = ['speed', 'cadence', 'stepLength', 'walkRatio'] as const
export type WalkPaceKey = typeof WALK_PACE_KEYS[number]

export const WALK_PACE_MEASURES: Readonly<Record<WalkPaceKey, { readonly label: string, readonly unit: string, readonly measure: string }>> = {
  speed: { label: 'speed', unit: 'L/s', measure: 'the step length times the cadence' },
  cadence: { label: 'cadence', unit: 'steps/s', measure: 'two over the median of the strides\' seconds' },
  stepLength: { label: 'step length', unit: 'L', measure: 'half the median of the strides\' lengths' },
  walkRatio: { label: 'walk ratio', unit: 'L s', measure: 'the step length over the cadence: how a walker trades long steps against quick ones, whatever the speed' },
}

type StrideSeries = WalkStridePart | 'otherUpperArm'

/** One stride of one foot, from a heel strike of it to its next, as the lab reads a heel strike (`gaitSteps`). */
export interface WalkStride {
  /** The walking span the stride is in, the foot whose heel strikes bound it, and its place among that foot's strides there. */
  readonly span: number
  readonly side: LegSide
  readonly index: number
  /** Leg lengths a second. */
  readonly speed: number
  /** How far the direction of travel turns over the stride, degrees. */
  readonly turn: number
  /** Each part's size in the stride: seconds, leg lengths, or the amplitude of the part's swing in its own unit. */
  readonly size: Readonly<Record<StrideSeries, number>>
  /** Where in the stride each swing peaks, strides from the stride's first heel strike; 0 for a part that does not swing. */
  readonly at: Readonly<Record<StrideSeries, number>>
  /**
   * How the stride's two steps differ: the first step's time and length less the second's, each a share of the
   * stride's. Null when the other foot strikes no heel between the stride's two.
   */
  readonly steps: { readonly time: number, readonly length: number } | null
}

/**
 * Two strides are steady against each other when the path keeps its curve and its speed between them: their turns
 * differ by under `turnDeg` degrees and their speeds by under `speed` as a difference of logarithms. The capture walks
 * circle a floor a few strides across, turning 25 to 61 degrees a stride at the median, so strides on a straight line
 * are too few to read; strides on the same curve at the same speed are not. Read on the 14 capture walks with the
 * rule from 3 degrees and 0.03 to 20 degrees and 0.2, the medians of every part above the legs stay within a fifth;
 * the stride's length and the thigh's swing grow with the speed's tolerance, since they are what the tolerance lets
 * through.
 */
export const STEADY_STRIDES = { turnDeg: 10, speed: 0.1 } as const

/** A size at or under this, in a part's own unit, is rounding and not motion. */
const NO_MOTION = 1e-9

/**
 * Every stride of a trace's walking spans but each foot's first and last in a span, which hold the start and the stop.
 * A swing's size and timing in a stride come from a least-squares fit, over that stride alone, of a mean, a drift and
 * the sinusoids once and twice a stride (`strideComponents`). The arm and the trunk are read through the lab solver
 * that turns a pose into the performer's channels (`CapturedSolver`), so a capture walk and a headless run read alike.
 * Null when the trace lacks a joint the reading needs or is not recorded at 60 Hz: the solver takes recorded frames one
 * by one.
 */
export function walkStrides(input: DecodedMotionTrace): WalkStride[] | null {
  const p = prepareTrace(input)
  const positions = jointPositions(p)
  const gait = gaitSteps(p, positions)
  const { rig } = input.trace
  const bone = (name: MotionTraceBone) => rig.bones.indexOf(name)
  const head = p.orientations.head
  const trunkBase = positions.spine
  const legs = LEG_SIDES.map(side => ({ hip: positions[`${side}UpperLeg`], knee: positions[`${side}LowerLeg`], heels: gait.feet[side]?.heel }))
  // The solver reads the trunk it measures the arms against.
  const solved = (['hips', 'spine', 'chest', 'neck', 'head', 'leftShoulder', 'rightShoulder', 'leftUpperArm', 'rightUpperArm', 'leftLowerArm', 'rightLowerArm', 'leftHand', 'rightHand'] as const).every(name => bone(name) >= 0)
  if (!head || !trunkBase || !solved || input.trace.hz !== HZ || legs.some(leg => !leg.hip || !leg.knee || !leg.heels))
    return null
  const chest = bone('upperChest') >= 0 ? bone('upperChest') : bone('chest')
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
  const channel = (name: CapturedChannel) => row[CAPTURED_CHANNELS.indexOf(name)] * DEG
  const frames = p.times.length
  const blank = () => Array.from<number>({ length: frames }).fill(0)
  const sided = () => ({ left: blank(), right: blank() })
  const series = { thigh: sided(), upperArm: sided(), elbow: sided(), clavicle: sided(), clavicleRise: sided(), armTurn: sided(), forearmTurn: sided(), chest: blank(), travel: blank(), head: blank() }
  // The path's direction without its wrap at half a turn, so a stride's turn is a difference.
  const path = [gait.path[0]]
  for (let i = 1; i < frames; i++)
    path.push(path[i - 1] + Math.atan2(Math.sin(gait.path[i] - gait.path[i - 1]), Math.cos(gait.path[i] - gait.path[i - 1])))

  const strides: WalkStride[] = []
  for (const [spanIndex, span] of gait.walkingSpans.entries()) {
    const marks = LEG_SIDES.map((_, s) => (legs[s].heels as readonly number[]).filter(i => i >= span.start && i < span.end))
    // A foot with fewer than four heel strikes in the span has no stride between its first and its last.
    const read = marks.filter(strikes => strikes.length >= 4)
    if (!read.length)
      continue
    const from = Math.min(...read.map(strikes => strikes[1]))
    const to = Math.max(...read.map(strikes => strikes[strikes.length - 2]))
    for (let frame = from; frame < to; frame++) {
      if (Math.abs(recordedTime(first + frame) - p.times[frame]) > 1e-4)
        throw new Error(`${rig.id} is not recorded at ${HZ} Hz, so its frames cannot be solved one by one`)
      const along = (vector: Vec3) => vector[0] * Math.sin(gait.path[frame]) + vector[2] * Math.cos(gait.path[frame])
      const pose = solver.solve(first + frame, gait.path[frame], row, 0)
      const toChest = pose.rotations[chest].clone().invert()
      LEG_SIDES.forEach((side, s) => {
        const outward = side === 'left' ? 1 : -1
        const thigh = sub((legs[s].knee as readonly Vec3[])[frame], (legs[s].hip as readonly Vec3[])[frame])
        series.thigh[side][frame] = Math.atan2(along(thigh), -thigh[1]) * DEG
        series.upperArm[side][frame] = channel(`${side}Flex`)
        series.elbow[side][frame] = channel(`${side}Elbow`)
        series.armTurn[side][frame] = channel(`${side}Twist`)
        series.forearmTurn[side][frame] = channel(`${side}Pron`)
        const clavicle = pose.positions[bone(`${side}UpperArm`)].clone().sub(pose.positions[bone(`${side}Shoulder`)]).applyQuaternion(toChest)
        series.clavicle[side][frame] = Math.atan2(clavicle.z, outward * clavicle.x) * DEG
        series.clavicleRise[side][frame] = Math.atan2(clavicle.y, outward * clavicle.x) * DEG
      })
      series.chest[frame] = channel('lowerPitch') + channel('midPitch') + channel('upperPitch')
      series.travel[frame] = progress[frame] + along(sub(trunkBase[frame], hips[frame])) / legLength
      series.head[frame] = tilt(head[frame], along)
    }
    LEG_SIDES.forEach((side, s) => {
      const other = LEG_SIDES[1 - s]
      const strikes = marks[s]
      for (let index = 1; index + 2 < strikes.length; index++) {
        const start = strikes[index]
        const end = strikes[index + 1]
        const phase = Array.from({ length: end - start }, (_, k) => 2 * Math.PI * k / (end - start))
        const size = { time: (end - start) / HZ, length: progress[end] - progress[start] } as Record<StrideSeries, number>
        const at = { time: 0, length: 0 } as Record<StrideSeries, number>
        const swing = (name: StrideSeries, values: readonly number[], cycles: 1 | 2) => {
          const fitted = strideComponents(values.slice(start, end), phase)
          const [cos, sin] = cycles === 1 ? fitted.stride : fitted.step
          size[name] = Math.hypot(cos, sin)
          at[name] = Math.atan2(sin, cos) / (2 * Math.PI * cycles)
        }
        for (const part of ['thigh', 'upperArm', 'elbow', 'clavicle', 'clavicleRise', 'armTurn', 'forearmTurn'] as const)
          swing(part, series[part][side], 1)
        swing('otherUpperArm', series.upperArm[other], 1)
        for (const part of ['chest', 'travel', 'head'] as const)
          swing(part, series[part], 2)
        const middle = marks[1 - s].find(i => i > start && i < end)
        const steps = middle === undefined
          ? null
          : { time: ((middle - start) - (end - middle)) / (end - start), length: ((progress[middle] - progress[start]) - (progress[end] - progress[middle])) / size.length }
        strides.push({ span: spanIndex, side, index, speed: size.length / size.time, turn: (path[end] - path[start]) * DEG, size, at, steps })
      }
    })
  }
  return strides
}

/**
 * How one part's size or timing differs between a walk's steady strides. `change` is the root mean square of the
 * difference between two consecutive steady strides, over the square root of two: the strides' own deviation when they
 * are independent. A size's difference is taken over the two sizes' mean, so it is a share of the size. A timing's
 * difference is in strides. `one` and `two` are the mean squares of the differences one stride apart and two strides
 * apart, over the steady runs of three strides; a part that carries its size from a stride into the next differs
 * more two strides apart than one (`carryOf`). All are 0 for a part that does not move.
 */
export interface StrideSpread {
  readonly change: number
  readonly one: number
  readonly two: number
}

export interface WalkStridesReading {
  /** The strides read: every one but each foot's first and last in a walking span. */
  readonly strides: number
  /** The pairs of consecutive strides of one foot that are steady against each other (`STEADY_STRIDES`). */
  readonly pairs: number
  /** The runs of three consecutive strides of one foot, each steady against the other two. */
  readonly triples: number
  readonly pace: Readonly<Record<WalkPaceKey, number>>
  readonly size: Readonly<Record<WalkStridePart, StrideSpread>>
  readonly timing: Readonly<Record<WalkStrideSwing, StrideSpread>>
  /**
   * The sums a least-squares fit of the pelvis travel's size difference between two steady strides on their pace's
   * differences takes (`WALK_TRAVEL_PACE`): `xx` the regressors' products, `xy` each regressor's product with the
   * travel's difference, `yy` the travel's square, and `n` the pairs, over the steady pairs whose strides both hold two
   * steps. Sums and not a fit, so several walks pool by adding them.
   */
  readonly travelPace: TravelPaceSums
  /**
   * For each pair of parts, the correlation about zero of their differences between consecutive steady strides: 1 when
   * the two always grow, or fall behind, together, 0 when each goes its own way. 0 where either does not move.
   */
  readonly together: Readonly<Record<WalkStrideTogether, { readonly size: number, readonly timing: number }>>
}

const meanSquare = (x: readonly number[]) => x.length ? x.reduce((sum, value) => sum + value * value, 0) / x.length : 0

/**
 * What of the pace can differ between two strides and move the pelvis's travel about the hips' average progress, each
 * the later stride's less the earlier's: the stride's time and length, each as a share of the two strides' mean (as
 * `change` reads a size), and how its two steps differ in time and in length (`WalkStride.steps`), signed and as a
 * size. A walker whose two steps differ speeds up and slows within the stride, which the travel reads.
 */
export const WALK_TRAVEL_PACE = ['time', 'length', 'stepTime', 'stepLength', 'stepTimeSize', 'stepLengthSize'] as const

export interface TravelPaceSums {
  readonly xx: number[][]
  readonly xy: number[]
  readonly yy: number
  readonly n: number
}

const emptyTravelPace = (): TravelPaceSums => ({ xx: WALK_TRAVEL_PACE.map(() => WALK_TRAVEL_PACE.map(() => 0)), xy: WALK_TRAVEL_PACE.map(() => 0), yy: 0, n: 0 })

/** Sums pooled over walks. */
export function addTravelPace(sums: readonly TravelPaceSums[]): TravelPaceSums {
  return sums.reduce((all, one) => ({
    xx: all.xx.map((row, i) => row.map((value, j) => value + one.xx[i][j])),
    xy: all.xy.map((value, i) => value + one.xy[i]),
    yy: all.yy + one.yy,
    n: all.n + one.n,
  }), emptyTravelPace())
}

/** The least-squares coefficients of the travel's difference on the pace's (`WALK_TRAVEL_PACE`), through zero. */
export function travelPaceCoefficients(sums: TravelPaceSums): number[] {
  // Gaussian elimination with partial pivoting on the normal equations.
  const k = WALK_TRAVEL_PACE.length
  const a = sums.xx.map((row, i) => [...row, sums.xy[i]])
  for (let c = 0; c < k; c++) {
    let pivot = c
    for (let r = c + 1; r < k; r++) {
      if (Math.abs(a[r][c]) > Math.abs(a[pivot][c]))
        pivot = r
    }
    if (Math.abs(a[pivot][c]) < 1e-12)
      throw new Error('the pace\'s differences do not vary independently, so the travel cannot be fitted on them')
    const row = a[c]
    a[c] = a[pivot]
    a[pivot] = row
    for (let r = 0; r < k; r++) {
      if (r === c)
        continue
      const factor = a[r][c] / a[c][c]
      for (let j = c; j <= k; j++)
        a[r][j] -= factor * a[c][j]
    }
  }
  return a.map((row, i) => row[k] / row[i])
}

/**
 * The travel's own `change`, net of what the pace's differences explain by `coefficients`: the root mean square of the
 * travel's difference less its fitted part, over the square root of two, as `change` reads a size. 0 without a pair.
 */
export function travelNetChange(sums: TravelPaceSums, coefficients: readonly number[]): number {
  if (!sums.n)
    return 0
  const explained = coefficients.reduce((sum, b, i) => sum + b * sums.xy[i], 0)
  const fitted = coefficients.reduce((sum, b, i) => sum + b * coefficients.reduce((inner, c, j) => inner + c * sums.xx[i][j], 0), 0)
  return Math.sqrt(Math.max(0, sums.yy - 2 * explained + fitted) / sums.n / 2)
}

/**
 * The stride-to-stride reading of a table of strides (`walkStrides`). A pair is two consecutive strides of one foot in
 * one walking span. Null without a steady pair.
 */
export function strideStatistics(strides: readonly WalkStride[]): WalkStridesReading | null {
  const key = (span: number, side: LegSide, index: number) => `${span} ${side} ${index}`
  const byKey = new Map(strides.map(stride => [key(stride.span, stride.side, stride.index), stride]))
  const next = (stride: WalkStride) => byKey.get(key(stride.span, stride.side, stride.index + 1))
  const steady = (a: WalkStride, b: WalkStride) => Math.abs(a.turn - b.turn) < STEADY_STRIDES.turnDeg && Math.abs(Math.log(a.speed / b.speed)) < STEADY_STRIDES.speed
  const pairs = strides.flatMap((a) => {
    const b = next(a)
    return b && steady(a, b) ? [[a, b] as const] : []
  })
  const triples = pairs.flatMap(([a, b]) => {
    const c = next(b)
    return c && steady(b, c) && steady(a, c) ? [[a, b, c] as const] : []
  })
  if (!pairs.length)
    return null
  type Difference = (a: WalkStride, b: WalkStride) => number
  const sizeOf = (part: StrideSeries): Difference => (a, b) => a.size[part] + b.size[part] > NO_MOTION ? 2 * (b.size[part] - a.size[part]) / (a.size[part] + b.size[part]) : 0
  const timingOf = (part: StrideSeries, cycles: number): Difference => (a, b) => {
    // A swing that comes round `cycles` times a stride is as near its last peak as its next: the nearest counts.
    const turns = cycles * (b.at[part] - a.at[part])
    return (turns - Math.round(turns)) / cycles
  }
  const cyclesOf = (part: StrideSeries) => part === 'otherUpperArm' ? 1 : CYCLES[part]
  const spread = (difference: Difference): StrideSpread => ({
    change: Math.sqrt(meanSquare(pairs.map(([a, b]) => difference(a, b))) / 2),
    one: meanSquare(triples.flatMap(([a, b, c]) => [difference(a, b), difference(b, c)])),
    two: meanSquare(triples.map(([a, , c]) => difference(a, c))),
  })
  const correlation = (first: Difference, second: Difference) => {
    const x = pairs.map(([a, b]) => first(a, b))
    const y = pairs.map(([a, b]) => second(a, b))
    const scale = Math.sqrt(meanSquare(x) * meanSquare(y))
    return scale > 0 ? x.reduce((sum, value, k) => sum + value * y[k], 0) / x.length / scale : 0
  }
  const travelPace = pairs.reduce((sums, [a, b]) => {
    if (!a.steps || !b.steps)
      return sums
    const x = [sizeOf('time')(a, b), sizeOf('length')(a, b), b.steps.time - a.steps.time, b.steps.length - a.steps.length, Math.abs(b.steps.time) - Math.abs(a.steps.time), Math.abs(b.steps.length) - Math.abs(a.steps.length)]
    const y = sizeOf('travel')(a, b)
    return { xx: sums.xx.map((row, i) => row.map((value, j) => value + x[i] * x[j])), xy: sums.xy.map((value, i) => value + x[i] * y), yy: sums.yy + y * y, n: sums.n + 1 }
  }, emptyTravelPace())
  const stepLength = median(strides.map(stride => stride.size.length)) / 2
  const cadence = 2 / median(strides.map(stride => stride.size.time))
  return {
    strides: strides.length,
    pairs: pairs.length,
    triples: triples.length,
    pace: { speed: stepLength * cadence, cadence, stepLength, walkRatio: stepLength / cadence },
    size: Object.fromEntries(WALK_STRIDE_PARTS.map(part => [part, spread(sizeOf(part))])) as Record<WalkStridePart, StrideSpread>,
    timing: Object.fromEntries(WALK_STRIDE_SWINGS.map(part => [part, spread(timingOf(part, CYCLES[part]))])) as Record<WalkStrideSwing, StrideSpread>,
    travelPace,
    together: Object.fromEntries(WALK_STRIDE_TOGETHER_KEYS.map((name) => {
      const [first, second] = WALK_STRIDE_TOGETHER[name]
      return [name, { size: correlation(sizeOf(first), sizeOf(second)), timing: correlation(timingOf(first, cyclesOf(first)), timingOf(second, cyclesOf(second))) }]
    })) as Record<WalkStrideTogether, { size: number, timing: number }>,
  }
}

/** A trace's strides read against each other; null without a steady pair or a joint the reading needs. */
export function readWalkStrides(input: DecodedMotionTrace): WalkStridesReading | null {
  return strideStatistics(walkStrides(input) ?? [])
}

/**
 * How much of a part's difference from its usual size a stride carries into the next, read from several walks
 * together: the mean square of the differences two strides apart over that of the differences one stride apart, less
 * one. It is 0 for strides that are independent and nears 1 for a size that drifts slowly, and for strides that follow
 * each other as an autoregression of the first order it is that autoregression's coefficient. Each walk's differences
 * are taken over its own `change`, so every stride counts alike whatever its walk's spread, and each walk weighs by
 * its `triples`. 0 without a steady run of three strides or without a difference one stride apart; `carryRead` tells
 * those apart from a carry of 0.
 */
export function carryOf(walks: readonly { readonly triples: number, readonly spread: StrideSpread }[]): number {
  return carryRead(walks) ?? 0
}

/** `carryOf`, or `null` where it cannot be read: no steady run of three strides, or no difference one stride apart. */
export function carryRead(walks: readonly { readonly triples: number, readonly spread: StrideSpread }[]): number | null {
  let one = 0
  let two = 0
  for (const { triples, spread } of walks) {
    if (spread.change > 0) {
      one += triples * spread.one / spread.change ** 2
      two += triples * spread.two / spread.change ** 2
    }
  }
  return one > 0 ? two / one - 1 : null
}

const finite = v.pipe(v.number(), v.finite())
const fitted = v.strictObject({ value: finite, p5: finite, p95: finite })
const band = v.strictObject({ p5: finite, p25: finite, p50: finite, p75: finite, p95: finite })
const spreadSchema = v.strictObject({ change: finite, one: finite, two: finite })
const record = <K extends string, T extends v.GenericSchema>(keys: readonly K[], schema: T) => v.strictObject(Object.fromEntries(keys.map(key => [key, schema])) as Record<K, T>)
const walkStridesFitSchema = v.strictObject({
  kind: v.literal('walk-strides-fit'),
  version: v.literal(2),
  source: v.strictObject({
    manifestSha256: v.string(),
    datasets: v.array(v.strictObject({ id: v.string(), licence: v.string(), url: v.string() })),
  }),
  /** One capture style each: derived statistics only, never its frames or its strides. */
  styles: v.array(v.strictObject({
    clip: v.string(),
    strides: finite,
    pairs: finite,
    triples: finite,
    pace: record(WALK_PACE_KEYS, finite),
    size: record(WALK_STRIDE_PARTS, spreadSchema),
    timing: record(WALK_STRIDE_SWINGS, spreadSchema),
    travelPace: v.strictObject({ xx: v.array(v.array(finite)), xy: v.array(finite), yy: finite, n: finite }),
    together: record(WALK_STRIDE_TOGETHER_KEYS, v.strictObject({ size: finite, timing: finite })),
  })),
  /**
   * What a generator varies its strides by. Each part's `change` is the median of the styles' `change`, beside their
   * 5th and 95th percentiles. Each `carry` is read from every style's steady runs together (`carryOf`), beside the
   * 5th and 95th percentiles of the same reading with one style left out in turn.
   */
  fit: v.strictObject({
    size: record(WALK_STRIDE_PARTS, v.strictObject({ change: fitted, carry: fitted })),
    timing: record(WALK_STRIDE_SWINGS, v.strictObject({ change: fitted, carry: fitted })),
    /**
     * The pelvis travel's size `change` net of its pace: `coefficients` are the least-squares fit of the travel's
     * difference between two steady strides on the pace's (`WALK_TRAVEL_PACE`), over every style's pairs together, and
     * `change` the median over the styles of what is left (`travelNetChange`), beside its 5th and 95th percentiles.
     * `explained` is the share of the travel's mean square difference the pace's explain, over the styles together.
     */
    travelNet: v.strictObject({ coefficients: v.array(finite), change: fitted, explained: finite }),
  }),
  /** The spread of the styles for each reading. */
  bands: v.strictObject({
    pace: record(WALK_PACE_KEYS, band),
    size: record(WALK_STRIDE_PARTS, band),
    timing: record(WALK_STRIDE_SWINGS, band),
    together: record(WALK_STRIDE_TOGETHER_KEYS, v.strictObject({ size: band, timing: band })),
  }),
})
export type WalkStridesFit = v.InferOutput<typeof walkStridesFitSchema>
export type WalkStridesStyle = WalkStridesFit['styles'][number]
export type WalkStridesBand = v.InferOutput<typeof band>

/** Fitted values are stored to a thousandth, so the generator's copy is exact. */
const stored = (value: number) => Math.round(value * 1000) / 1000 + 0

/** The fit over the styles, each style one vote in a `change` and each steady run of three strides one vote in a `carry`. */
export function fitWalkStrides(styles: readonly WalkStridesStyle[]): Pick<WalkStridesFit, 'fit' | 'bands'> {
  const bandOf = (values: readonly number[]): WalkStridesBand => ({ p5: percentile(values, 0.05), p25: percentile(values, 0.25), p50: percentile(values, 0.5), p75: percentile(values, 0.75), p95: percentile(values, 0.95) })
  const part = (spreads: readonly StrideSpread[]) => {
    const changes = spreads.map(spread => spread.change)
    const walks = spreads.map((spread, k) => ({ triples: styles[k].triples, spread }))
    const without = walks.map((_, left) => carryOf(walks.filter((_, k) => k !== left)))
    return {
      change: { value: stored(percentile(changes, 0.5)), p5: stored(percentile(changes, 0.05)), p95: stored(percentile(changes, 0.95)) },
      carry: { value: stored(carryOf(walks)), p5: stored(percentile(without, 0.05)), p95: stored(percentile(without, 0.95)) },
    }
  }
  const pooled = addTravelPace(styles.map(style => style.travelPace))
  const coefficients = travelPaceCoefficients(pooled)
  const nets = styles.map(style => travelNetChange(style.travelPace, coefficients))
  return {
    fit: {
      size: Object.fromEntries(WALK_STRIDE_PARTS.map(name => [name, part(styles.map(style => style.size[name]))])) as WalkStridesFit['fit']['size'],
      timing: Object.fromEntries(WALK_STRIDE_SWINGS.map(name => [name, part(styles.map(style => style.timing[name]))])) as WalkStridesFit['fit']['timing'],
      travelNet: {
        coefficients: coefficients.map(stored),
        change: { value: stored(percentile(nets, 0.5)), p5: stored(percentile(nets, 0.05)), p95: stored(percentile(nets, 0.95)) },
        explained: stored(1 - travelNetChange(pooled, coefficients) ** 2 / (pooled.yy / pooled.n / 2)),
      },
    },
    bands: {
      pace: Object.fromEntries(WALK_PACE_KEYS.map(name => [name, bandOf(styles.map(style => style.pace[name]))])) as WalkStridesFit['bands']['pace'],
      size: Object.fromEntries(WALK_STRIDE_PARTS.map(name => [name, bandOf(styles.map(style => style.size[name].change))])) as WalkStridesFit['bands']['size'],
      timing: Object.fromEntries(WALK_STRIDE_SWINGS.map(name => [name, bandOf(styles.map(style => style.timing[name].change))])) as WalkStridesFit['bands']['timing'],
      together: Object.fromEntries(WALK_STRIDE_TOGETHER_KEYS.map(name => [name, { size: bandOf(styles.map(style => style.together[name].size)), timing: bandOf(styles.map(style => style.together[name].timing)) }])) as WalkStridesFit['bands']['together'],
    },
  }
}

export const WALK_STRIDES_FIT_FILE = new URL('../../../fixtures/motion3d/walk-strides-v2.json', import.meta.url)

export function readWalkStridesFit(file: URL | string = WALK_STRIDES_FIT_FILE): WalkStridesFit {
  return v.parse(walkStridesFitSchema, JSON.parse(readFileSync(file, 'utf8')))
}
