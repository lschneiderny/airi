import type { LibraryBone } from './format'
import type { Quat, Vec3 } from './math'

import { add, IDENTITY, multiply, rotate } from './math'

/**
 * The reference body that tracks are authored and validated on, in leg lengths: one leg length is the hip joint to the
 * ankle. Its T-pose has every local rotation at identity, as a normalized VRM humanoid does, so a track's rotations
 * transfer to any humanoid; a performer scales root travel by the rig's own leg length.
 */
export const REFERENCE_BONES: Readonly<Record<LibraryBone, { parent?: LibraryBone, offset: Vec3 }>> = {
  hips: { offset: [0, 0, 0] },
  spine: { parent: 'hips', offset: [0, 0.1, 0] },
  chest: { parent: 'spine', offset: [0, 0.12, 0] },
  upperChest: { parent: 'chest', offset: [0, 0.12, 0] },
  neck: { parent: 'upperChest', offset: [0, 0.16, 0] },
  head: { parent: 'neck', offset: [0, 0.08, 0] },
  leftUpperLeg: { parent: 'hips', offset: [0.1, -0.06, 0] },
  leftLowerLeg: { parent: 'leftUpperLeg', offset: [0, -0.5, 0] },
  leftFoot: { parent: 'leftLowerLeg', offset: [0, -0.5, 0] },
  leftToes: { parent: 'leftFoot', offset: [0, -0.06, 0.13] },
  rightUpperLeg: { parent: 'hips', offset: [-0.1, -0.06, 0] },
  rightLowerLeg: { parent: 'rightUpperLeg', offset: [0, -0.5, 0] },
  rightFoot: { parent: 'rightLowerLeg', offset: [0, -0.5, 0] },
  rightToes: { parent: 'rightFoot', offset: [0, -0.06, 0.13] },
  leftShoulder: { parent: 'upperChest', offset: [0.03, 0.12, 0] },
  leftUpperArm: { parent: 'leftShoulder', offset: [0.1, 0, 0] },
  leftLowerArm: { parent: 'leftUpperArm', offset: [0.28, 0, 0] },
  leftHand: { parent: 'leftLowerArm', offset: [0.25, 0, 0] },
  rightShoulder: { parent: 'upperChest', offset: [-0.03, 0.12, 0] },
  rightUpperArm: { parent: 'rightShoulder', offset: [-0.1, 0, 0] },
  rightLowerArm: { parent: 'rightUpperArm', offset: [-0.28, 0, 0] },
  rightHand: { parent: 'rightLowerArm', offset: [-0.25, 0, 0] },
}

/** The ankle's height above the ground at rest. */
export const ANKLE_HEIGHT = 0.08

/** The hips' height above the ground at rest. */
export const REST_HIPS_HEIGHT = 0.06 + 1 + ANKLE_HEIGHT

/** Ground contact points in the foot's frame, relative to the ankle. */
export const HEEL_POINT: Vec3 = [0, -ANKLE_HEIGHT, -0.05]
/** The ball sits under the toe joint, relative to the toe joint in the foot's frame. */
export const BALL_POINT: Vec3 = [0, -0.02, 0]

export interface WorldPose {
  position: Record<LibraryBone, Vec3>
  rotation: Record<LibraryBone, Quat>
}

/**
 * Forward kinematics on the reference body. Bones missing from `local` stay at rest. `root` is the hips position.
 */
export function solveWorld(root: Vec3, local: Partial<Record<LibraryBone, Quat>>): WorldPose {
  const position = {} as Record<LibraryBone, Vec3>
  const rotation = {} as Record<LibraryBone, Quat>
  for (const bone of Object.keys(REFERENCE_BONES) as LibraryBone[]) {
    const { parent, offset } = REFERENCE_BONES[bone]
    const own = local[bone] ?? IDENTITY
    if (!parent) {
      position[bone] = root
      rotation[bone] = own
      continue
    }
    position[bone] = add(position[parent], rotate(rotation[parent], offset))
    rotation[bone] = multiply(rotation[parent], own)
  }
  return { position, rotation }
}

/** The world position of a foot's heel or ball, where it meets the ground. */
export function footPoint(pose: WorldPose, foot: 'left' | 'right', point: 'heel' | 'ball'): Vec3 {
  if (point === 'heel')
    return add(pose.position[`${foot}Foot`], rotate(pose.rotation[`${foot}Foot`], HEEL_POINT))
  return add(pose.position[`${foot}Toes`], rotate(pose.rotation[`${foot}Toes`], BALL_POINT))
}
