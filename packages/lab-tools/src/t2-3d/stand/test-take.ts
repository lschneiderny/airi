import type { StandJoint, StandTake } from './take'

import { STAND_HZ, STAND_JOINTS, STAND_LINKS } from './take'

/** Half the ankle spacing of `stand`, leg lengths. */
export const HALF = 0.15
const rad = Math.PI / 180

export interface StandPose {
  /** The pelvis over the feet, half ankle spacings toward her left and leg lengths ahead. */
  readonly side?: number
  readonly fore?: number
  /** The hip line's tilt, degrees, its left end higher; the shoulder line's alike. */
  readonly hipTilt?: number
  readonly shoulderTilt?: number
  /** How far ahead of where it stands the left ankle is, leg lengths. */
  readonly leftAnkleAhead?: number
  readonly hipsRoll?: number
}

/**
 * A person standing with her ankles 0.3 leg lengths apart, facing +Z with her left to +X, posed at each time. Her legs
 * are straight, her trunk rides on the middle of her hips and her arms hang.
 */
export function stand(seconds: number, pose: (t: number) => StandPose): StandTake {
  const frames = Math.round(seconds * STAND_HZ)
  const joints = Object.fromEntries(STAND_JOINTS.map(joint => [joint, new Float64Array(frames * 3)])) as Record<StandJoint, Float64Array>
  const poses = Array.from({ length: frames }, (_, f) => pose(f / STAND_HZ))
  poses.forEach((now, f) => {
    const put = (joint: StandJoint, x: number, y: number, z: number) => joints[joint].set([x, y, z], f * 3)
    const x = (now.side ?? 0) * HALF
    const z = now.fore ?? 0
    const hip = 0.08 * Math.sin((now.hipTilt ?? 0) * rad)
    const shoulder = 0.2 * Math.sin((now.shoulderTilt ?? 0) * rad)
    put('leftAnkle', HALF, 0.1, now.leftAnkleAhead ?? 0)
    put('rightAnkle', -HALF, 0.1, 0)
    put('leftHip', x + 0.08, 1.1 + hip, z)
    put('rightHip', x - 0.08, 1.1 - hip, z)
    put('leftKnee', (x + 0.08 + HALF) / 2, 0.6 + hip / 2, z / 2)
    put('rightKnee', (x - 0.08 - HALF) / 2, 0.6 - hip / 2, z / 2)
    put('neck', x, 1.6, z)
    put('head', x, 1.8, z)
    put('leftShoulder', x + 0.2, 1.55 + shoulder, z)
    put('rightShoulder', x - 0.2, 1.55 - shoulder, z)
    put('leftElbow', x + 0.22, 1.25, z)
    put('rightElbow', x - 0.22, 1.25, z)
    put('leftWrist', x + 0.24, 0.95, z)
    put('rightWrist', x - 0.24, 0.95, z)
  })
  const links = (frame: number, _heading: number, out: Float64Array, at: number) => {
    STAND_LINKS.forEach((link, k) => out[at + k] = link === 'hipsRoll' ? (poses[frame].hipsRoll ?? 0) * rad : 0)
  }
  return { id: 'stand', frames, joints, head: null, links }
}
