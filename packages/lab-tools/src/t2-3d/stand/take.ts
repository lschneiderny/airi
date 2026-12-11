import type { MotionTraceBone } from '@proj-airi/motion-driver-humanoid/motion-trace'
import type { DecodedMotionTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import type { BvhClip } from '../reference/bvh'

import { MOTION_TRACE_CHANNELS } from '@proj-airi/motion-driver-humanoid/motion-trace'
import { Quaternion, Vector3 } from 'three'

import { CAPTURED_CHANNELS } from '../captured/library'
import { CapturedSolver, tracePose } from '../captured/solve'

/** The rate every stand is read at. A 60 Hz trace gives every second frame; the markerless capture is recorded at it. */
export const STAND_HZ = 30

/**
 * The joints a stand is read from. Each is a joint a person has, so a rig and a capture skeleton give the same point:
 * the hips are the two leg joints, never the skeleton's own hips bone, which sits at the waist on a rig and between the
 * leg joints on a capture skeleton. `neck` is the base of the neck, `head` its top.
 */
export const STAND_JOINTS = ['leftHip', 'rightHip', 'leftKnee', 'rightKnee', 'leftAnkle', 'rightAnkle', 'neck', 'head', 'leftShoulder', 'rightShoulder', 'leftElbow', 'rightElbow', 'leftWrist', 'rightWrist'] as const
export type StandJoint = typeof STAND_JOINTS[number]

/**
 * The performer's channels a stand's answer to its weight is read in, radians, as the lab solver reads them from a pose
 * (`CapturedSolver`): the hips and the lower trunk against the world, each link above against the link below, and how
 * much higher the left clavicle is raised than the right. `chestYaw` and `chestRoll` are the mid and upper links
 * together, the trunk above its lower link: a skeleton with two trunk joints has that turn in one joint and the solver
 * halves it between the two links, so only the sum of the two reads alike on every skeleton.
 */
export const STAND_LINKS = ['hipsYaw', 'hipsRoll', 'lowerYaw', 'lowerPitch', 'lowerRoll', 'midRoll', 'upperRoll', 'chestYaw', 'chestRoll', 'neckRoll', 'headRoll', 'clavicleLift'] as const
export type StandLink = typeof STAND_LINKS[number]

/** One standing take, a run or a capture alike: joint positions in the world, +Y up, in leg lengths. */
export interface StandTake {
  readonly id: string
  readonly frames: number
  /** Each joint's position at each frame, three numbers a frame. */
  readonly joints: Readonly<Record<StandJoint, Float64Array>>
  /** The head's orientation in the world, four numbers a frame; null where the source gives none worth reading. */
  readonly head: Float64Array | null
  /**
   * Writes `STAND_LINKS` at a frame into `out` at `at`, with the hips and the lower trunk read against `heading`, the
   * facing in radians about +Y from +Z. Null where the take is not read through the solver.
   */
  readonly links: ((frame: number, heading: number, out: Float64Array, at: number) => void) | null
}

const TRACE_BONES: Readonly<Record<StandJoint, MotionTraceBone>> = {
  leftHip: 'leftUpperLeg',
  rightHip: 'rightUpperLeg',
  leftKnee: 'leftLowerLeg',
  rightKnee: 'rightLowerLeg',
  leftAnkle: 'leftFoot',
  rightAnkle: 'rightFoot',
  neck: 'neck',
  head: 'head',
  leftShoulder: 'leftUpperArm',
  rightShoulder: 'rightUpperArm',
  leftElbow: 'leftLowerArm',
  rightElbow: 'rightLowerArm',
  leftWrist: 'leftHand',
  rightWrist: 'rightHand',
}

function emptyJoints(frames: number): Record<StandJoint, Float64Array> {
  return Object.fromEntries(STAND_JOINTS.map(joint => [joint, new Float64Array(frames * 3)])) as Record<StandJoint, Float64Array>
}

/**
 * A canonical trace as a stand: a headless run from its scored start, or a capture take that `convertBvh` read. The
 * trace must be recorded at 60 Hz.
 */
export function takeFromTrace(input: DecodedMotionTrace, id = input.trace.rig.id): StandTake {
  const { trace } = input
  const width = MOTION_TRACE_CHANNELS.length
  const time = (frame: number) => input.channels[frame * width]
  let first = 0
  while (first < trace.frames - 1 && time(first) < trace.scoredFrom)
    first++
  if (trace.frames - first > 1 && Math.abs(time(first + 1) - time(first) - 1 / 60) > 1e-4)
    throw new Error(`${id} is not recorded at 60 Hz`)
  const indices = Object.fromEntries(STAND_JOINTS.map((joint) => {
    const index = trace.rig.bones.indexOf(TRACE_BONES[joint])
    if (index < 0)
      throw new Error(`${id} has no ${TRACE_BONES[joint]}`)
    return [joint, index]
  })) as Record<StandJoint, number>
  const stride = 60 / STAND_HZ
  const frames = Math.floor((trace.frames - first) / stride)
  const joints = emptyJoints(frames)
  const head = new Float64Array(frames * 4)
  for (let f = 0; f < frames; f++) {
    const { rotations, positions } = tracePose(input, first + f * stride)
    for (const joint of STAND_JOINTS) {
      const p = positions[indices[joint]]
      joints[joint].set([p.x / trace.rig.legLength, p.y / trace.rig.legLength, p.z / trace.rig.legLength], f * 3)
    }
    const q = rotations[indices.head]
    head.set([q.x, q.y, q.z, q.w], f * 4)
  }
  const solver = new CapturedSolver(input, null)
  const row = new Float32Array(CAPTURED_CHANNELS.length)
  const solved = (channel: typeof CAPTURED_CHANNELS[number]) => row[CAPTURED_CHANNELS.indexOf(channel)]
  const links = (frame: number, heading: number, out: Float64Array, at: number) => {
    solver.solve(first + frame * stride, heading, row, 0)
    STAND_LINKS.forEach((link, k) => {
      if (link === 'clavicleLift')
        out[at + k] = solved('leftClavElev') - solved('rightClavElev')
      else if (link === 'chestYaw')
        out[at + k] = solved('midYaw') + solved('upperYaw')
      else
        out[at + k] = link === 'chestRoll' ? solved('midRoll') + solved('upperRoll') : solved(link)
    })
  }
  return { id, frames, joints, head, links }
}

/** The joints of the StayStill capture's own skeleton (`freemocap/`), which has each person's proportions. */
export const STAYSTILL_JOINTS: Readonly<Record<StandJoint, string>> = {
  leftHip: 'thigh.L',
  rightHip: 'thigh.R',
  leftKnee: 'shin.L',
  rightKnee: 'shin.R',
  leftAnkle: 'foot.L',
  rightAnkle: 'foot.R',
  neck: 'neck',
  head: 'face',
  leftShoulder: 'upper_arm.L',
  rightShoulder: 'upper_arm.R',
  leftElbow: 'forearm.L',
  rightElbow: 'forearm.R',
  leftWrist: 'hand.L',
  rightWrist: 'hand.R',
}

/**
 * A BVH take as a stand by plain forward kinematics, for a capture the lab's ingest cannot turn into a canonical trace.
 * The take's keyed motion must stand along +Y, as StayStill's does: its zero pose stands along +Z and its root carries a
 * quarter turn, which the forward kinematics applies like any other rotation. A stand is read from joints against each
 * other, so where the root's translation counts from does not matter. The head's orientation is not read: the capture
 * estimates the head from face landmarks, and nothing checks it.
 */
export function takeFromBvh(clip: BvhClip, names: Readonly<Record<StandJoint, string>>, id: string): StandTake {
  const stride = Math.round(1 / (STAND_HZ * clip.frameTime))
  if (stride < 1 || Math.abs(clip.frameTime * STAND_HZ * stride - 1) > 1e-3)
    throw new Error(`${id}: frame time ${clip.frameTime} is not a whole multiple of ${STAND_HZ} Hz`)
  const indices = Object.fromEntries(STAND_JOINTS.map((joint) => {
    const index = clip.names.indexOf(names[joint])
    if (index < 0)
      throw new Error(`${id} has no ${names[joint]}`)
    return [joint, index]
  })) as Record<StandJoint, number>
  const length = (joint: string) => Math.hypot(...clip.offsets[clip.names.indexOf(joint)])
  const child = (joint: StandJoint) => names[joint]
  // Thigh and shank: the knee's offset from the hip and the ankle's from the knee, the mean of the two legs.
  const legLength = (length(child('leftKnee')) + length(child('leftAnkle')) + length(child('rightKnee')) + length(child('rightAnkle'))) / 2
  const frames = Math.floor(clip.rotations.length / stride)
  const joints = emptyJoints(frames)
  const rotations = clip.names.map(() => new Quaternion())
  const positions = clip.names.map(() => new Vector3())
  for (let f = 0; f < frames; f++) {
    const source = f * stride
    for (let j = 0; j < clip.names.length; j++) {
      const local = rotations[j].set(...clip.rotations[source][j])
      const parent = clip.parents[j]
      if (parent < 0) {
        positions[j].set(...clip.rootPositions[source])
      }
      else {
        positions[j].set(...clip.offsets[j]).applyQuaternion(rotations[parent]).add(positions[parent])
        local.premultiply(rotations[parent])
      }
    }
    for (const joint of STAND_JOINTS) {
      const p = positions[indices[joint]]
      joints[joint].set([p.x / legLength, p.y / legLength, p.z / legLength], f * 3)
    }
  }
  return { id, frames, joints, head: null, links: null }
}
