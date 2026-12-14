import type { PoseRecording } from '@proj-airi/qa-tools/t2-3d/pose-recording'

import type { BodyPart } from '../body-parts'

import { facingFromYaw } from '@proj-airi/lab-tools/t2-3d/frames/facing'
import { BONE_WIDTH, layout } from '@proj-airi/qa-tools/t2-3d/pose-recording'

import { LONGEST_STEP_SECONDS } from '../player/motion-player'

/** The body parts the camera can follow up close: the small ones a whole-body view draws a few pixels across. */
export const FOLLOWED_PARTS = ['head', 'left-hand', 'right-hand', 'feet'] as const satisfies readonly BodyPart[]
export type FollowedPart = typeof FOLLOWED_PARTS[number]
/** What the camera can follow: a body part, or the bone of the rigid body the rig inspector focuses on. */
export type FollowTarget = FollowedPart | 'inspected'

/**
 * How the camera first looks at a followed part. `span` is the height of the side's view, as a share of the model's
 * height: a hand's 0.2 is 4 units on a 20-unit rig, a little more than the 3 units `lab:motion3d clip --focus` spans,
 * so the wrist and the end of the forearm show which way the palm turns against the arm. The angles are measured
 * from her front, `azimuthDegrees` towards her left, so a hand is seen from its own side and her body does not hide it.
 */
export const FOLLOW_VIEWS: Readonly<Record<FollowTarget, { span: number, azimuthDegrees: number, elevationDegrees: number }>> = {
  'head': { span: 0.22, azimuthDegrees: 20, elevationDegrees: 5 },
  'left-hand': { span: 0.2, azimuthDegrees: 50, elevationDegrees: 10 },
  'right-hand': { span: 0.2, azimuthDegrees: -50, elevationDegrees: 10 },
  'feet': { span: 0.3, azimuthDegrees: 60, elevationDegrees: 15 },
  // A body the inspector focuses on is often on the trunk or a garment, so it is framed a little wider than a hand.
  'inspected': { span: 0.3, azimuthDegrees: 35, elevationDegrees: 10 },
}

/**
 * The motion time over which the followed point closes about 63% of its distance to the part. It takes out the frame
 * to frame shake of the part, and stays short enough that a jerk of the part moves the part on screen: of a one-frame
 * spike at 60 frames per second, the camera takes 24% and the part shows the other 76%.
 */
export const FOLLOW_SMOOTHING_SECONDS = 0.06

export type Vec3 = [number, number, number]

/** The camera's place for a followed part's first view, relative to the point it looks at, with her facing +Z. */
export function followOffset(part: FollowTarget, modelHeight: number, fovDegrees: number): Vec3 {
  const { span, azimuthDegrees, elevationDegrees } = FOLLOW_VIEWS[part]
  const distance = span * modelHeight / 2 / Math.tan(fovDegrees * Math.PI / 360)
  const azimuth = azimuthDegrees * Math.PI / 180
  const elevation = elevationDegrees * Math.PI / 180
  return [distance * Math.sin(azimuth) * Math.cos(elevation), distance * Math.sin(elevation), distance * Math.cos(azimuth) * Math.cos(elevation)]
}

/** `v` turned by `yaw` radians about the vertical, the way a facing of `yaw` turns her front (+Z). */
export function turnByYaw(v: Readonly<Vec3>, yaw: number): Vec3 {
  const cos = Math.cos(yaw)
  const sin = Math.sin(yaw)
  return [v[0] * cos + v[2] * sin, v[1], -v[0] * sin + v[2] * cos]
}

/**
 * The point the camera looks at while it follows a part on one side. The point rides with the hips over the floor
 * exactly, as the whole-body view rides with the model, and follows the part's offset from them smoothed over
 * `FOLLOW_SMOOTHING_SECONDS` of motion time. The walk's own speed therefore adds no lag.
 *
 * Its time is the motion time of the pose, so a pause holds the point and slow motion smooths as real time does. A
 * jump of the pose (a step back, a loop wrap, a seek, or a step longer than the player plays on) puts the point on
 * the part at once. A new pose at the same time, as a part shown or hidden on a paused scene, is a jump the time does
 * not show: the caller calls `reset` before its `step`.
 */
export class FollowPoint {
  private offset: Vec3 | undefined
  private seconds = 0

  /** Forgets the point, so the next `step` puts it on the part. */
  reset(): void {
    this.offset = undefined
  }

  /** Takes the part's place and the hips' place on the floor at motion time `seconds`, and answers the followed point. */
  step(seconds: number, part: Readonly<Vec3>, floor: Readonly<Vec3>): Vec3 {
    const raw: Vec3 = [part[0] - floor[0], part[1] - floor[1], part[2] - floor[2]]
    // The player's own bound: a step it plays on, the point eases over.
    const elapsed = seconds - this.seconds
    const offset = this.offset
    if (!offset || elapsed < 0 || elapsed > LONGEST_STEP_SECONDS + 1e-6) {
      this.offset = [...raw]
    }
    else if (elapsed > 0) {
      const share = 1 - Math.exp(-elapsed / FOLLOW_SMOOTHING_SECONDS)
      for (let k = 0; k < 3; k++)
        offset[k] += (raw[k] - offset[k]) * share
    }
    this.seconds = seconds
    const followed = this.offset ?? raw
    return [floor[0] + followed[0], floor[1] + followed[1], floor[2] + followed[2]]
  }
}

/** The yaw of rotation `q` ([x, y, z, w]): the angle about the vertical by which it turns +Z, her front at rest. */
export function yawOf(q: Readonly<ArrayLike<number>>): number {
  const [x, y, z, w] = [q[0], q[1], q[2], q[3]]
  // q applied to (0, 0, 1), x and z components only.
  return Math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y))
}

function multiply(a: readonly number[], b: readonly number[]): number[] {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ]
}

/**
 * Her facing on every recorded frame, as `lab:motion3d clip --focus` turns its views: the yaw of the hips, averaged
 * over a stride centred on the frame so the pelvis twist of each step cancels. `chain` is the hips bone and every bone
 * above it, from the skeleton's root down, as skeleton indices. The facing is read from the recording, not from the
 * drawn model, so a seek or a loop wrap finds it at once.
 */
export function recordedFacing(recording: PoseRecording, chain: readonly number[]): Float64Array {
  const { header, values } = recording
  const { start, stride, rotation } = layout(header)
  const track = new Map(header.tracks.rotation.map((bone, k) => [bone, k]))
  const yaw = Array.from({ length: header.frames }, (_, frame) => {
    const at = start + frame * stride
    let q = Array.from(values.subarray(at, at + 4))
    for (const bone of chain) {
      const k = track.get(bone)
      const from = k === undefined ? bone * BONE_WIDTH : at + rotation + k * 4
      q = multiply(q, Array.from(values.subarray(from, from + 4)))
    }
    return yawOf(q)
  })
  return facingFromYaw(yaw, header.hz)
}

/** Her facing at motion time `seconds` on a recording of `hz` frames per second, between the two frames around it. */
export function facingAt(facing: ArrayLike<number>, hz: number, seconds: number): number {
  if (facing.length === 0)
    return 0
  const at = Math.min(Math.max(seconds * hz, 0), facing.length - 1)
  const frame = Math.floor(at)
  const next = Math.min(frame + 1, facing.length - 1)
  return facing[frame] + (facing[next] - facing[frame]) * (at - frame)
}
