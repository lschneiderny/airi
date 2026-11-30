import type { MotionTraceBone } from '@proj-airi/motion-driver-humanoid/motion-trace'
import type { DecodedMotionTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import { MOTION_TRACE_CHANNELS } from '@proj-airi/motion-driver-humanoid/motion-trace'
import { Euler, Matrix4, Quaternion, Vector3 } from 'three'

/**
 * The body a trace shows, in channels every source shares: a character run on any rig, or a human clip on any capture
 * skeleton. Radians, except `pelvisY` in leg lengths.
 *
 * - `trunk*`: the chest's turn against the pelvis's facing (YXZ Euler, as the performer's spine channels).
 * - `head*`: the head's turn against the chest (neck and head together, since rigs split them differently).
 * - `<side>Flex|Abduct|Twist|Elbow`: the arm in the performer's own convention (`solveArmKey`, `applyArms`), measured in
 *   the chest's frame.
 */
export const POSE_CHANNELS = [
  'pelvisY',
  'hipsRoll',
  'trunkYaw',
  'trunkPitch',
  'trunkRoll',
  'headYaw',
  'headPitch',
  'headRoll',
  'leftFlex',
  'leftAbduct',
  'leftTwist',
  'leftElbow',
  'rightFlex',
  'rightAbduct',
  'rightTwist',
  'rightElbow',
] as const
export type PoseChannel = typeof POSE_CHANNELS[number]

export interface PoseTrack {
  readonly hz: number
  readonly frames: number
  /** Frame-major, `POSE_CHANNELS.length` values per frame. */
  readonly values: Float32Array
  /** Trace time of each frame, seconds. */
  readonly times: Float64Array
}

export function poseChannel(track: PoseTrack, channel: PoseChannel): Float64Array {
  const width = POSE_CHANNELS.length
  const column = POSE_CHANNELS.indexOf(channel)
  return Float64Array.from({ length: track.frames }, (_, frame) => track.values[frame * width + column])
}

export type Vec3 = readonly [number, number, number]

export interface ArmPoseAngles {
  readonly flex: number
  readonly abduct: number
  /** NaN when the arm is straight, where the bend plane and so the twist are undefined. */
  readonly twist: number
  readonly elbow: number
}

/** Below this sine of the elbow angle (about 1.1 degrees) the bend plane is noise, so the twist is not read. */
const STRAIGHT_ARM_SINE = 0.02

/**
 * Inverts the arm half of the performer: from the upper-arm and forearm directions in the chest frame (x the character's
 * left, y up, z forward) to the flex, abduction, twist and elbow that `applyArms` turns into those directions. It is the
 * second half of `solveArmKey`, which reaches the same angles from a hand target.
 */
export function armAnglesFromSegments(upper: Vec3, forearm: Vec3, side: 'left' | 'right'): ArmPoseAngles {
  const sigma = side === 'left' ? 1 : -1
  const u = new Vector3(...upper).normalize()
  const f = new Vector3(...forearm).normalize()
  const flex = -Math.atan2(-u.z, -u.y)
  const abduct = sigma * Math.asin(Math.max(-1, Math.min(1, u.x)))
  const cosine = Math.max(-1, Math.min(1, u.dot(f)))
  const elbow = Math.acos(cosine)
  const bend = f.clone().addScaledVector(u, -cosine)
  if (bend.length() < STRAIGHT_ARM_SINE)
    return { flex, abduct, twist: Number.NaN, elbow }
  // Undoing flex and abduction leaves the hanging arm's frame, where a twist of 0 bends the elbow toward +z. This stays
  // exact at 90 degrees of abduction, where flex is arbitrary.
  bend.applyQuaternion(new Quaternion().setFromEuler(new Euler(-flex, 0, sigma * abduct, 'YXZ')).invert())
  return { flex, abduct, twist: -sigma * Math.atan2(bend.x, bend.z), elbow }
}

/** Upper-arm and forearm directions the performer gives these angles: Rx(-flex) Rz(sigma abduct) Ry(-sigma twist) on a hanging arm. */
export function armSegmentsFromAngles(angles: ArmPoseAngles, side: 'left' | 'right'): { upper: Vec3, forearm: Vec3 } {
  const sigma = side === 'left' ? 1 : -1
  const rotation = new Quaternion().setFromEuler(new Euler(-angles.flex, 0, sigma * angles.abduct, 'YXZ')).multiply(new Quaternion().setFromEuler(new Euler(0, -sigma * (Number.isNaN(angles.twist) ? 0 : angles.twist), 0, 'YXZ')))
  const upper = new Vector3(0, -1, 0).applyQuaternion(rotation)
  const forearm = new Vector3(0, -Math.cos(angles.elbow), Math.sin(angles.elbow)).applyQuaternion(rotation)
  return { upper: upper.toArray(), forearm: forearm.toArray() }
}

const REQUIRED: readonly MotionTraceBone[] = ['hips', 'chest', 'head', 'leftUpperLeg', 'rightUpperLeg', 'leftUpperArm', 'rightUpperArm', 'leftLowerArm', 'rightLowerArm', 'leftHand', 'rightHand']

export class PoseRefusal extends Error {
  override readonly name = 'pose-bones'
}

/** A frame whose x points along `left` and whose y is `up` made perpendicular to it: the pelvis facing, left from the hips' leg joints and up the world's. */
function frame(left: Vector3, up: Vector3, out: Quaternion): Quaternion {
  const x = left.clone().normalize()
  const y = up.clone().addScaledVector(x, -up.dot(x)).normalize()
  const z = x.clone().cross(y)
  return out.setFromRotationMatrix(new Matrix4().makeBasis(x, y, z))
}

/**
 * Reads a trace's scored frames as a `PoseTrack`. Positions come from the trace's own forward kinematics, so the arms
 * and the trunk do not depend on the rest pose a source binds in (T, A, or the Geno retargets' stacked zero pose); the
 * chest frame is measured from the source's rest, which assumes the trunk stands upright at rest. The
 * head is read as its rest-normalised turn against the chest, which assumes the head sits straight on the chest at rest;
 * that holds for MMD binds and the capture skeletons read so far.
 */
export function poseFromTrace(input: DecodedMotionTrace): PoseTrack {
  const { trace, rot, root } = input
  const { bones, parents, restOffsets, legLength } = trace.rig
  const column = (bone: MotionTraceBone) => bones.indexOf(bone)
  const missing = REQUIRED.filter(bone => column(bone) < 0)
  if (missing.length)
    throw new PoseRefusal(`Trace lacks ${missing.join(', ')}`)
  const upperChest = column('upperChest') >= 0 ? column('upperChest') : column('chest')
  const stride = MOTION_TRACE_CHANNELS.length
  const first = Array.from({ length: trace.frames }, (_, i) => input.channels[i * stride]).findIndex(t => t >= trace.scoredFrom)
  const start = Math.max(0, first)
  const frames = trace.frames - start
  const width = POSE_CHANNELS.length
  const values = new Float32Array(frames * width)
  const times = new Float64Array(frames)
  const world = bones.map(() => new Quaternion())
  const position = bones.map(() => new Vector3())
  const offsets = restOffsets.map(o => new Vector3(...o))
  const local = new Quaternion()
  const pelvis = new Quaternion()
  const chest = new Quaternion()
  const inverse = new Quaternion()
  const relative = new Quaternion()
  const euler = new Euler()
  const heights = new Float64Array(frames)
  const twist = { left: 0, right: 0 }
  for (let f = 0; f < frames; f++) {
    const frameIndex = start + f
    times[f] = input.channels[frameIndex * stride]
    for (let c = 0; c < bones.length; c++) {
      const at = (frameIndex * bones.length + c) * 4
      local.set(rot[at], rot[at + 1], rot[at + 2], rot[at + 3])
      if (parents[c] < 0) {
        world[c].copy(local)
        position[c].set(0, 0, 0)
      }
      else {
        world[c].copy(world[parents[c]]).multiply(local)
        position[c].copy(offsets[c]).applyQuaternion(world[parents[c]]).add(position[parents[c]])
      }
    }
    heights[f] = root[frameIndex * 4 + 1] / legLength
    const legs = position[column('leftUpperLeg')].clone().sub(position[column('rightUpperLeg')])
    frame(legs, new Vector3(0, 1, 0), pelvis)
    // Rotations are rest-normalised, so the upper chest's world rotation is the chest frame measured from the source's
    // own rest, whatever its bind pose; the clavicles do not move it.
    chest.copy(world[upperChest])
    const out = f * width
    values[out + 1] = Math.asin(Math.max(-1, Math.min(1, legs.normalize().y)))
    euler.setFromQuaternion(relative.copy(pelvis).invert().multiply(chest), 'YXZ')
    values[out + 2] = euler.y
    values[out + 3] = euler.x
    values[out + 4] = euler.z
    euler.setFromQuaternion(relative.copy(world[upperChest]).invert().multiply(world[column('head')]), 'YXZ')
    values[out + 5] = euler.y
    values[out + 6] = euler.x
    values[out + 7] = euler.z
    inverse.copy(chest).invert()
    for (const [i, side] of (['left', 'right'] as const).entries()) {
      const shoulder = position[column(`${side}UpperArm`)]
      const elbow = position[column(`${side}LowerArm`)]
      const wrist = position[column(`${side}Hand`)]
      const upper = elbow.clone().sub(shoulder).applyQuaternion(inverse)
      const forearm = wrist.clone().sub(elbow).applyQuaternion(inverse)
      const angles = armAnglesFromSegments(upper.toArray(), forearm.toArray(), side)
      // A straight arm has no bend plane; keep the last twist read so the channel does not jump.
      if (!Number.isNaN(angles.twist))
        twist[side] = angles.twist
      values.set([angles.flex, angles.abduct, twist[side], angles.elbow], out + 8 + 4 * i)
    }
  }
  const sorted = Float64Array.from(heights).sort()
  const median = frames ? sorted[frames >> 1] : 0
  for (let f = 0; f < frames; f++)
    values[f * width] = heights[f] - median
  return { hz: trace.hz, frames, values, times }
}
