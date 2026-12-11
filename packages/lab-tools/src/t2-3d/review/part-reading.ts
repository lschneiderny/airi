import type { MotionTraceBone } from '@proj-airi/motion-driver-humanoid/motion-trace'
import type { DecodedMotionTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import type { BodyPart } from './store'

import { MOTION_TRACE_CHANNELS } from '@proj-airi/motion-driver-humanoid/motion-trace'
import { Euler, Quaternion, Vector3 } from 'three'

import { tracePose } from '../captured/solve'
import { armAnglesFromSegments } from '../realism/body-pose'

/** A reading covers the motion this long before and after its moment. */
export const READING_SECONDS = 1
/**
 * The width of the moving average that splits a series by rate. What the average leaves out is the fast part: all of a
 * motion at 2 Hz, about a third of one at 1 Hz and a tenth of one at 0.5 Hz. A walk steps at about 2 Hz.
 */
export const SLOW_SECONDS = 0.5

type Side = 'left' | 'right'
const AXES = ['yaw', 'pitch', 'roll'] as const
const DIRECTIONS = ['side', 'up', 'forward'] as const
const FINGERS = ['Thumb', 'Index', 'Middle', 'Ring', 'Little'] as const
const FINGER_JOINTS = ['Metacarpal', 'Proximal', 'Intermediate', 'Distal'] as const
const DEG = 180 / Math.PI

/** What a body part's reading holds. A bone the rig lacks is left out. */
interface PartReadings {
  /** Bones read as they turn against the bone they hang from. */
  readonly local: readonly MotionTraceBone[]
  /** Bones read as they face the world, against the way she faces over the window. */
  readonly world: readonly MotionTraceBone[]
  /** The arm read in the performer's own angles. */
  readonly arm?: Side
  /** The hand whose fingers are read. */
  readonly fingers?: Side
  /** Joints read by where they are. The pelvis is added to every part, because it carries all of them. */
  readonly joints: readonly MotionTraceBone[]
}

const arm = (side: Side): PartReadings => ({ local: [], world: [], arm: side, joints: [`${side}LowerArm`, `${side}Hand`] })
const hand = (side: Side): PartReadings => ({ local: [`${side}Hand`], world: [], fingers: side, joints: [`${side}Hand`, `${side}MiddleDistal`] })
const leg = (side: Side): PartReadings => ({ local: [`${side}UpperLeg`, `${side}LowerLeg`], world: [], joints: [`${side}LowerLeg`, `${side}Foot`] })

/** The eyes are not read: a mark names no eye, and a gaze shift in the window is among the finding's events. */
export const PART_READINGS: Readonly<Record<BodyPart, PartReadings>> = {
  'head': { local: ['neck', 'head'], world: ['head'], joints: ['head'] },
  'neck-shoulders': { local: ['neck', 'leftShoulder', 'rightShoulder'], world: [], joints: ['neck', 'leftUpperArm', 'rightUpperArm'] },
  'trunk': { local: ['spine', 'chest', 'upperChest'], world: ['upperChest'], joints: ['upperChest'] },
  'hips': { local: [], world: ['hips'], joints: [] },
  'left-arm': arm('left'),
  'right-arm': arm('right'),
  'left-hand': hand('left'),
  'right-hand': hand('right'),
  'left-leg': leg('left'),
  'right-leg': leg('right'),
  'feet': { local: ['leftToes', 'rightToes'], world: ['leftFoot', 'rightFoot'], joints: ['leftFoot', 'rightFoot', 'leftToes', 'rightToes'] },
}

/** One quantity of a body part over the window. Angles are in degrees, positions in leg lengths. */
export interface ReadingRow {
  readonly kind: 'rotation' | 'position'
  /** What is read, for example `head pitch, in the world` or `head joint forward`. */
  readonly quantity: string
  readonly unit: 'deg' | 'L'
  /** The value at the moment. A position is its distance from the joint's mean place over the window. */
  readonly atMoment: number
  /** Largest minus smallest value over the window, at every rate. A position's range includes how far she travels. */
  readonly range: number
  /**
   * The same of the fast part alone (`SLOW_SECONDS`), which holds no steady travel. It is read only where the trace has
   * the whole width of the average around a frame, so it is NaN when the trace starts or ends too near the moment.
   */
  readonly fast: number
  /** The largest change between two frames, per second. */
  readonly peakSpeed: number
}

export interface PartReading {
  /** The window read, in motion seconds: shorter than two `READING_SECONDS` where the trace starts or ends inside it. */
  readonly from: number
  readonly to: number
  /** The trace's own state at the moment: its locomotion mode code, gait weight and speaking flag, null where absent. */
  readonly state: { readonly locomotionMode: number | null, readonly gaitWeight: number | null, readonly speaking: boolean | null }
  readonly rows: readonly ReadingRow[]
}

interface Series {
  readonly kind: ReadingRow['kind']
  readonly quantity: string
  readonly values: number[]
}

const TIME = MOTION_TRACE_CHANNELS.indexOf('time')
const WIDTH = MOTION_TRACE_CHANNELS.length

/** The frames whose motion time lies within `seconds` of `time`, as a half-open range; empty when the trace has none. */
function framesWithin(input: DecodedMotionTrace, time: number, seconds: number): [from: number, to: number] {
  const at = (frame: number) => input.channels[frame * WIDTH + TIME]
  let from = 0
  // A frame's time is a float32, so a frame at the window's edge can read a few microseconds outside it.
  while (from < input.trace.frames && at(from) < time - seconds - 1e-4)
    from++
  let to = from
  while (to < input.trace.frames && at(to) <= time + seconds + 1e-4)
    to++
  return [from, to]
}

function nullable(value: number): number | null {
  return Number.isNaN(value) ? null : value
}

function mean(values: readonly number[], from: number, to: number): number {
  let sum = 0
  for (let i = from; i < to; i++)
    sum += values[i]
  return sum / (to - from)
}

/** A series of angles in degrees without the jump of a turn through 180: each value is the one nearest the value before. */
function unwrapped(values: readonly number[]): number[] {
  const out = [...values]
  for (let i = 1; i < out.length; i++)
    out[i] -= 360 * Math.round((out[i] - out[i - 1]) / 360)
  return out
}

/** Largest minus smallest of `values[from..to)` without its NaN entries; NaN when every entry is NaN. */
function range(values: readonly number[], from: number, to: number): number {
  let low = Number.POSITIVE_INFINITY
  let high = Number.NEGATIVE_INFINITY
  for (let i = from; i < to; i++) {
    if (Number.isNaN(values[i]))
      continue
    low = Math.min(low, values[i])
    high = Math.max(high, values[i])
  }
  return high < low ? Number.NaN : high - low
}

/**
 * How one body part moves within `READING_SECONDS` of `time`, read from a trace: each of its bones on three axes of
 * rotation, each of its joints on three axes of position, and each of those at every rate and at the fast rates alone.
 * Null when the trace holds no frame in the window.
 *
 * - A bone's rotation is its turn against the bone it hangs from in the trace, as yaw, pitch and roll (YXZ, the
 *   performer's order for the trunk, the neck and the head): yaw to her left, pitch forward, roll to her right.
 * - `in the world` is the bone's own orientation against the way she faces, which is her mean heading over the window.
 * - An arm is read as the performer's flexion, abduction, twist and elbow, as `realism` reads it.
 * - A finger is the sum of how far each of its joints is turned from the rig's rest hand, whatever the axis.
 * - A joint's position is in the world, along her side (to her left), up and forward, in leg lengths. Nothing is taken
 *   out of it: a planted foot that slides reads its slide, and while she walks the range along her path is mostly her
 *   travel, which the fast part leaves out.
 */
export function readPart(input: DecodedMotionTrace, part: BodyPart, time: number): PartReading | null {
  const { rig, hz } = input.trace
  const [from, to] = framesWithin(input, time, READING_SECONDS)
  if (from === to)
    return null
  // The moving average needs half its width on each side of the window.
  const [first, last] = framesWithin(input, time, READING_SECONDS + SLOW_SECONDS / 2)
  const column = (bone: MotionTraceBone) => rig.bones.indexOf(bone)
  const present = (bones: readonly MotionTraceBone[]) => [...new Set(bones.map(bone => bone === 'upperChest' && column(bone) < 0 ? 'chest' : bone))].filter(bone => column(bone) >= 0)
  const spec = PART_READINGS[part]

  let heading = 0
  for (let frame = from; frame < to; frame++)
    heading += input.root[frame * 4 + 3] / (to - from)
  const unturn = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -heading)

  const series: Series[] = []
  const add = (kind: Series['kind'], quantity: string): number[] => {
    const values: number[] = []
    series.push({ kind, quantity, values })
    return values
  }
  const turns = (bones: readonly MotionTraceBone[], suffix: string) => present(bones).map(bone => ({ bone, axes: AXES.map(axis => add('rotation', `${bone} ${axis}${suffix}`)) }))
  const local = turns(spec.local, '')
  const world = turns(spec.world, ', in the world')
  const chest = column('upperChest') >= 0 ? column('upperChest') : column('chest')
  const armJoints = spec.arm && chest >= 0 ? [`${spec.arm}UpperArm`, `${spec.arm}LowerArm`, `${spec.arm}Hand`].map(bone => column(bone as MotionTraceBone)) : []
  const armAngles = armJoints.length && armJoints.every(joint => joint >= 0)
    ? (['flex', 'abduct', 'twist', 'elbow'] as const).map(angle => ({ angle, values: add('rotation', `${spec.arm} arm ${angle}`) }))
    : []
  const fingers = spec.fingers
    ? FINGERS.map(finger => ({ joints: FINGER_JOINTS.map(joint => column(`${spec.fingers!}${finger}${joint}`)).filter(joint => joint >= 0), finger })).filter(({ joints }) => joints.length).map(({ joints, finger }) => ({ joints, values: add('rotation', `${spec.fingers} ${finger.toLowerCase()} bend from rest`) }))
    : []
  const joints = present([...spec.joints, 'hips']).map(bone => ({ bone, axes: DIRECTIONS.map(direction => add('position', `${bone === 'hips' ? 'pelvis' : `${bone} joint`} ${direction}`)) }))

  const euler = new Euler()
  const quaternion = new Quaternion()
  const writeTurn = (axes: number[][], rotation: Quaternion) => {
    euler.setFromQuaternion(rotation, 'YXZ')
    axes[0].push(euler.y * DEG)
    axes[1].push(euler.x * DEG)
    axes[2].push(euler.z * DEG)
  }
  let twist = 0
  for (let frame = first; frame < last; frame++) {
    const { rotations, positions } = tracePose(input, frame)
    for (const { bone, axes } of local) {
      const at = (frame * rig.bones.length + column(bone)) * 4
      writeTurn(axes, quaternion.set(input.rot[at], input.rot[at + 1], input.rot[at + 2], input.rot[at + 3]))
    }
    for (const { bone, axes } of world)
      writeTurn(axes, quaternion.copy(unturn).multiply(rotations[column(bone)]))
    if (armAngles.length && spec.arm) {
      const toChest = quaternion.copy(rotations[chest]).invert()
      const [shoulder, elbow, wrist] = armJoints.map(joint => positions[joint])
      const angles = armAnglesFromSegments(elbow.clone().sub(shoulder).applyQuaternion(toChest).toArray(), wrist.clone().sub(elbow).applyQuaternion(toChest).toArray(), spec.arm)
      // A straight arm has no bend plane; the last twist read stands, as in the realism reading.
      if (!Number.isNaN(angles.twist))
        twist = angles.twist
      for (const { angle, values } of armAngles)
        values.push((angle === 'twist' ? twist : angles[angle]) * DEG)
    }
    for (const { joints: columns, values } of fingers) {
      let bend = 0
      for (const joint of columns)
        bend += 2 * Math.acos(Math.min(1, Math.abs(input.rot[(frame * rig.bones.length + joint) * 4 + 3])))
      values.push(bend * DEG)
    }
    for (const { bone, axes } of joints) {
      const position = positions[column(bone)].clone().applyQuaternion(unturn).divideScalar(rig.legLength)
      axes[0].push(position.x)
      axes[1].push(position.y)
      axes[2].push(position.z)
    }
  }

  const start = from - first
  const end = to - first
  // The frame nearest the moment.
  let moment = start
  for (let frame = from; frame < to; frame++) {
    if (Math.abs(input.channels[frame * WIDTH + TIME] - time) < Math.abs(input.channels[(first + moment) * WIDTH + TIME] - time))
      moment = frame - first
  }
  const half = Math.round(SLOW_SECONDS * hz / 2)
  const rows = series.map(({ kind, quantity, values }): ReadingRow => {
    const centre = kind === 'position' ? mean(values, start, end) : 0
    const read = kind === 'position' ? values.map(value => value - centre) : unwrapped(values)
    const fast = read.map((value, i) => {
      // An average cut short by the trace's start or end would let a slow drift through as if it were fast.
      if (i < half || i + half >= read.length)
        return Number.NaN
      let sum = 0
      for (let k = i - half; k <= i + half; k++)
        sum += read[k]
      return value - sum / (2 * half + 1)
    })
    let peakSpeed = 0
    for (let i = start + 1; i < end; i++)
      peakSpeed = Math.max(peakSpeed, Math.abs(read[i] - read[i - 1]) * hz)
    return { kind, quantity, unit: kind === 'rotation' ? 'deg' : 'L', atMoment: kind === 'position' ? read[moment] : values[moment], range: range(read, start, end), fast: range(fast, start, end), peakSpeed }
  })
  const channel = (name: typeof MOTION_TRACE_CHANNELS[number]) => nullable(input.channels[(first + moment) * WIDTH + MOTION_TRACE_CHANNELS.indexOf(name)])
  const speaking = channel('speaking')
  return {
    from: input.channels[from * WIDTH + TIME],
    to: input.channels[(to - 1) * WIDTH + TIME],
    state: { locomotionMode: channel('locomotionMode'), gaitWeight: channel('gaitWeight'), speaking: speaking === null ? null : speaking > 0.5 },
    rows,
  }
}
