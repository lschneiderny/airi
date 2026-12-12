import type { MotionTraceBone } from '@proj-airi/motion-driver-humanoid/motion-trace'
import type { DecodedMotionTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import type { Vec3 } from '../metrics'
import type { GaitSteps } from '../metrics/gait'
import type { ArmSwing, SeriesSums } from '../walk-arms/fit'

import { HZ } from '@proj-airi/qa-tools/t2-3d/metrics/math'
import { Vector3 } from 'three'

import { readHand } from '../fingers/read'
import { prepareTrace } from '../metrics'
import { butterworth } from '../metrics/filter'
import { gaitSteps, jointPositions } from '../metrics/gait'
import { steadyStretches } from '../reports/walk-head'
import { addStretch, emptySums, meanStride, swingOf } from '../walk-arms/fit'

export const HAND_SIDES = ['left', 'right'] as const
export type HandSide = typeof HAND_SIDES[number]

/**
 * What the reading holds of one hand, every one in degrees and from the joints' places alone, so a capture skeleton and
 * a rig read alike whatever their bones' own axes. The hand's frame is the palm: its long axis runs from the wrist to the
 * middle finger's knuckle, its across axis from the little finger's knuckle to the index's, and its normal points out of
 * the back of the hand.
 *
 * - `wristFlex`: the hand bent toward the palm against the forearm, about the palm's across axis; extension is negative.
 * - `wristDev`: the hand bent toward the thumb against the forearm, about the palm's normal; toward the little finger is
 *   negative.
 * - `twist`: the palm's turn about the forearm, from the inside of the elbow's bend: 0 with the palm facing the way the
 *   elbow bends, 90 with it facing the body's midline on a hanging arm. The elbow's bend is the only reference the
 *   forearm has, so the twist is read only where the elbow bends 10 degrees or more, and holds its last value below.
 * - `palmBack`: how far the palm faces backward, against the direction of travel: 0 facing across the body, toward its
 *   midline on a hanging arm, negative turned to face forward. A viewer sees it.
 * - `palmDown`: how far the palm faces down out of the ground plane.
 * - `handFore`: the hand's long axis forward of hanging, in the walk's direction, as `forearmFore` reads the forearm.
 * - `handBend`: `handFore` less the forearm's own angle forward of hanging: the hand bent forward of the forearm in the
 *   plane of the walk, as a viewer sees it from the side, whatever way the palm faces.
 * - `curl0` to `curl3`: the index, middle, ring and little finger's knuckle and middle joint together (`readHand`).
 * - `knuckles` and `middles`: the four knuckles' mean flexion and the four middle joints'.
 * - `spread`: the angle across the fan, from the index to the little finger, in the palm's plane.
 */
export const WALK_HAND_SERIES = ['wristFlex', 'wristDev', 'twist', 'palmBack', 'palmDown', 'handFore', 'handBend', 'knuckles', 'middles', 'curl0', 'curl1', 'curl2', 'curl3', 'spread'] as const
export type WalkHandSeries = typeof WALK_HAND_SERIES[number]
/** The series of the fingers, which a capture skeleton without them holds still at its bind. */
export const FINGER_SERIES = ['knuckles', 'middles', 'curl0', 'curl1', 'curl2', 'curl3', 'spread'] as const satisfies readonly WalkHandSeries[]

/**
 * One series over the walk's strides, as `ArmSwing` reads an arm (`walk-arms`), with three more: `above`, the size of
 * the mean stride's sinusoids three and four times a stride together, which lie above the step rate; `drift`, the root
 * mean square of the series averaged over each stride about its mean, which lies below the stride rate; and `at`, where
 * in the stride the mean stride's sinusoid once a stride peaks, strides after the hand's own side's heel strike, from
 * -0.5 to 0.5; `turn`, that sinusoid's size. `turn` and `at` are read from the stretches' sinusoids added together, so
 * two stretches that turn at different times read smaller than each, where `stride` is the mean of their sizes.
 */
export interface HandSwing extends ArmSwing {
  readonly above: number
  readonly drift: number
  readonly turn: number
  readonly at: number
}

export interface WalkHandsReading {
  readonly strides: number
  readonly stepRate: number | null
  /** Null when the trace holds no stretch of enough strides or lacks an arm, hand or knuckle joint. */
  readonly sides: Readonly<Record<HandSide, Readonly<Record<WalkHandSeries, HandSwing>>>> | null
}

const FINGERS = ['Index', 'Middle', 'Ring', 'Little'] as const
/** Below this sine of the elbow's bend the twist's reference, the plane of the bend, is not read. */
const TWIST_FLOOR = Math.sin(10 * Math.PI / 180)
const DEGREES = 180 / Math.PI
/** The low-pass a hanging hand's rate is read through, as `walk-arms` reads a series' speed. */
const SPEED_CUTOFF_HZ = 6

type Positions = Readonly<Partial<Record<MotionTraceBone, readonly Vec3[]>>>

const vector = (p: Vec3) => new Vector3(p[0], p[1], p[2])

/** The bones a hand's reading needs, by side; null when the trace lacks one. */
function handBones(positions: Positions, side: HandSide) {
  const shoulder = positions[`${side}UpperArm`]
  const elbow = positions[`${side}LowerArm`]
  const wrist = positions[`${side}Hand`]
  const digits = FINGERS.map(finger => (['Proximal', 'Intermediate', 'Distal'] as const).map(joint => positions[`${side}${finger}${joint}` as MotionTraceBone]))
  if (!shoulder || !elbow || !wrist || digits.some(d => d.some(joint => !joint)))
    return null
  return { shoulder, elbow, wrist, digits: digits as (readonly Vec3[])[][] }
}

/**
 * Reads one frame of one hand into `out` (`WALK_HAND_SERIES` order). `forward` is the direction of travel in the ground
 * plane; `previousTwist` is held where the elbow is too straight to give the twist a reference.
 */
function readFrame(bones: NonNullable<ReturnType<typeof handBones>>, frame: number, sigma: number, forward: Vector3, previousTwist: number, out: Float64Array): void {
  const shoulder = vector(bones.shoulder[frame])
  const elbow = vector(bones.elbow[frame])
  const wrist = vector(bones.wrist[frame])
  const knuckles = bones.digits.map(d => vector(d[0][frame]))
  const middles = bones.digits.map(d => vector(d[1][frame]))
  const distals = bones.digits.map(d => vector(d[2][frame]))
  const along = knuckles[1].clone().sub(wrist).normalize()
  const across = knuckles[0].clone().sub(knuckles[3])
  across.addScaledVector(along, -across.dot(along)).normalize()
  const back = across.clone().cross(along).multiplyScalar(sigma).normalize()
  const forearm = wrist.clone().sub(elbow).normalize()
  // The forearm seen from the hand: flexing the hand toward the palm turns the forearm toward the back of the hand.
  out[0] = Math.atan2(forearm.dot(back), forearm.dot(along)) * DEGREES
  out[1] = Math.atan2(-forearm.dot(across), forearm.dot(along)) * DEGREES
  const upper = elbow.clone().sub(shoulder).normalize()
  const bendPlane = upper.clone().addScaledVector(forearm, -upper.dot(forearm))
  const palm = back.clone().negate()
  if (bendPlane.length() >= TWIST_FLOOR) {
    // The reference points against the upper arm's line, toward the inside of the elbow's bend.
    const inside = bendPlane.normalize().negate()
    const flat = palm.clone().addScaledVector(forearm, -palm.dot(forearm))
    out[2] = Math.atan2(inside.clone().cross(flat).dot(forearm) * sigma, inside.dot(flat)) * DEGREES
  }
  else {
    out[2] = previousTwist
  }
  out[3] = Math.asin(Math.max(-1, Math.min(1, -palm.dot(forward)))) * DEGREES
  out[4] = Math.asin(Math.max(-1, Math.min(1, -palm.y))) * DEGREES
  out[5] = Math.atan2(along.dot(forward), -along.y) * DEGREES
  out[6] = out[5] - Math.atan2(forearm.dot(forward), -forearm.y) * DEGREES
  const joints = new Float64Array(9)
  readHand(wrist, knuckles, middles, distals, sigma, joints)
  out[7] = (joints[0] + joints[1] + joints[2] + joints[3]) / 4
  out[8] = (joints[4] + joints[5] + joints[6] + joints[7]) / 4
  for (let f = 0; f < 4; f++)
    out[9 + f] = joints[f] + joints[4 + f]
  out[13] = joints[8]
}

function series(bones: NonNullable<ReturnType<typeof handBones>>, frames: readonly number[], sigma: number, forwardAt: (frame: number) => Vector3): Record<WalkHandSeries, number[]> {
  const out = Object.fromEntries(WALK_HAND_SERIES.map(name => [name, [] as number[]])) as Record<WalkHandSeries, number[]>
  const row = new Float64Array(WALK_HAND_SERIES.length)
  let twist = 90
  for (const frame of frames) {
    readFrame(bones, frame, sigma, forwardAt(frame), twist, row)
    twist = row[2]
    WALK_HAND_SERIES.forEach((name, k) => {
      const previous = out[name].length ? out[name][out[name].length - 1] : null
      // The spread is not read where the fingers fold off the palm's plane; it holds its last value there.
      let x = Number.isFinite(row[k]) ? row[k] : (previous ?? 0)
      // An angle that turns past half a turn keeps going on, so a series never jumps by a whole turn.
      if (previous !== null)
        x += 360 * Math.round((previous - x) / 360)
      out[name].push(x)
    })
  }
  return out
}

interface ExtraSums {
  weight: number
  above: number
  drift: number
}

/**
 * How each hand moves over a walk's steady stretches, turns left in, as `walk-arms` reads a capture walk: the stride
 * phase from the hand's own side's heel strike, and a statistic over several stretches their mean weighted by strides.
 */
export function readWalkHands(input: DecodedMotionTrace): WalkHandsReading {
  const p = prepareTrace(input)
  const positions = jointPositions(p)
  return walkHands(positions, gaitSteps(p, positions))
}

/** `readWalkHands` on a trace already prepared, for a report that holds its joint places and steps. */
export function walkHands(positions: Positions, gait: GaitSteps): WalkHandsReading {
  const stretches = steadyStretches(gait, [])
  const bones = HAND_SIDES.map(side => handBones(positions, side))
  if (!stretches.length || bones.some(b => !b))
    return { strides: 0, stepRate: null, sides: null }
  const sums = HAND_SIDES.map(() => Object.fromEntries(WALK_HAND_SERIES.map(name => [name, emptySums()])) as Record<WalkHandSeries, SeriesSums>)
  const extra = HAND_SIDES.map(() => Object.fromEntries(WALK_HAND_SERIES.map(name => [name, { weight: 0, above: 0, drift: 0 }])) as Record<WalkHandSeries, ExtraSums>)
  const forwardAt = (frame: number) => new Vector3(Math.sin(gait.path[frame]), 0, Math.cos(gait.path[frame]))
  for (const stretch of stretches) {
    HAND_SIDES.forEach((side, s) => {
      const read = series(bones[s]!, stretch.frames, side === 'left' ? 1 : -1, forwardAt)
      const phase = side === stretch.foot ? stretch.phase : stretch.phase.map(angle => angle - Math.PI)
      const marks = (gait.feet[side]?.heel ?? []).filter(frame => frame >= stretch.from && frame <= stretch.to).map(frame => frame - stretch.from)
      const perStride = stretch.frames.length / stretch.strides
      for (const name of WALK_HAND_SERIES) {
        const x = read[name]
        addStretch(sums[s][name], x, phase, stretch.strides, marks)
        const cycle = meanStride(x, phase)
        const e = extra[s][name]
        e.weight += stretch.strides
        e.above += Math.hypot(cycle.cos[2], cycle.sin[2], cycle.cos[3], cycle.sin[3]) * stretch.strides
        // Each whole stride's mean about the stretch's: what the hand does below the stride rate.
        let squared = 0
        for (let k = 0; k < stretch.strides; k++) {
          const from = Math.round(k * perStride)
          const to = Math.round((k + 1) * perStride)
          let mean = 0
          for (let i = from; i < to; i++)
            mean += x[i] / (to - from)
          squared += (mean - cycle.mean) ** 2
        }
        e.drift += Math.sqrt(squared / stretch.strides) * stretch.strides
      }
    })
  }
  const strides = stretches.reduce((sum, stretch) => sum + stretch.strides, 0)
  const sides = Object.fromEntries(HAND_SIDES.map((side, s) => [side, Object.fromEntries(WALK_HAND_SERIES.map((name) => {
    const e = extra[s][name]
    return [name, { ...swingOf(sums[s][name]), above: e.above / e.weight, drift: e.drift / e.weight, turn: Math.hypot(sums[s][name].sin, sums[s][name].cos) / sums[s][name].weight, at: Math.atan2(sums[s][name].sin, sums[s][name].cos) / (2 * Math.PI) }]
  })) as Record<WalkHandSeries, HandSwing>])) as Record<HandSide, Record<WalkHandSeries, HandSwing>>
  return { strides, stepRate: 2 * strides * HZ / stretches.reduce((sum, stretch) => sum + stretch.frames.length, 0), sides }
}

/** A hanging hand's statistic over the frames it hangs: the median and the 10th and 90th percentiles. */
export interface HangingHand {
  readonly frames: number
  readonly sides: Readonly<Record<HandSide, Readonly<Record<WalkHandSeries, { readonly p10: number, readonly p50: number, readonly p90: number, readonly speed: number }>>>> | null
}

/** Degrees from straight down within which the upper arm and the forearm both hang for a frame to count as hanging. */
const HANGING_DEGREES = 30

/**
 * The hand of a trace that does not walk, over the frames where its arm hangs at the side: the upper arm and the
 * forearm each within `HANGING_DEGREES` of straight down. The palm's facing is read against the chest's forward, in
 * place of the direction of travel. `speed` is the series' root mean square rate over runs of hanging frames, a second.
 */
export function readHangingHands(input: DecodedMotionTrace): HangingHand {
  const p = prepareTrace(input)
  const positions = jointPositions(p)
  const bones = HAND_SIDES.map(side => handBones(positions, side))
  const hips = positions.hips
  const left = positions.leftUpperArm
  const right = positions.rightUpperArm
  if (bones.some(b => !b) || !hips || !left || !right)
    return { frames: 0, sides: null }
  const down = new Vector3(0, -1, 0)
  const cos = Math.cos(HANGING_DEGREES * Math.PI / 180)
  // Her forward: up across the shoulder line, toward the left shoulder from the right.
  const forwardAt = (frame: number) => {
    const across = vector(left[frame]).sub(vector(right[frame]))
    across.y = 0
    return new Vector3(0, 1, 0).cross(across).normalize().negate()
  }
  let total = 0
  const sides = Object.fromEntries(HAND_SIDES.map((side, s) => {
    const b = bones[s]!
    const frames = p.times.map((_, f) => f).filter((f) => {
      const upper = vector(b.elbow[f]).sub(vector(b.shoulder[f])).normalize()
      const forearm = vector(b.wrist[f]).sub(vector(b.elbow[f])).normalize()
      return upper.dot(down) >= cos && forearm.dot(down) >= cos
    })
    total = Math.max(total, frames.length)
    const read = series(b, frames, side === 'left' ? 1 : -1, forwardAt)
    return [side, Object.fromEntries(WALK_HAND_SERIES.map((name) => {
      const x = read[name]
      const sorted = [...x].sort((a, c) => a - c)
      const at = (q: number) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : Number.NaN
      // The rate is read low-passed at the walk reading's cutoff, over each run of consecutive hanging frames.
      let squared = 0
      let count = 0
      let from = 0
      for (let k = 1; k <= frames.length; k++) {
        if (k < frames.length && frames[k] === frames[k - 1] + 1)
          continue
        if (k - from > 30) {
          const smooth = butterworth(x.slice(from, k), SPEED_CUTOFF_HZ)
          for (let i = 1; i < smooth.length; i++) {
            squared += ((smooth[i] - smooth[i - 1]) * HZ) ** 2
            count++
          }
        }
        from = k
      }
      return [name, { p10: at(0.1), p50: at(0.5), p90: at(0.9), speed: count ? Math.sqrt(squared / count) : Number.NaN }]
    }))]
  })) as HangingHand['sides']
  return { frames: total, sides }
}
