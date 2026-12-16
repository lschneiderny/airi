import type { Foot, LibraryBone } from '../src/format'
import type { KeyPose } from './clip'

import { own } from './clip'

/** Every bone a whole-body clip writes. */
export const WHOLE_BODY: LibraryBone[] = [
  'hips',
  'spine',
  'chest',
  'upperChest',
  'neck',
  'head',
  'leftUpperLeg',
  'leftLowerLeg',
  'leftFoot',
  'leftToes',
  'rightUpperLeg',
  'rightLowerLeg',
  'rightFoot',
  'rightToes',
  'leftShoulder',
  'leftUpperArm',
  'leftLowerArm',
  'leftHand',
  'rightShoulder',
  'rightUpperArm',
  'rightLowerArm',
  'rightHand',
]

/** How far each foot turns out, degrees. */
export const TOE_OUT = 7

function sideOf(side: Foot): KeyPose {
  const pose: KeyPose = {}
  pose[`${side}UpperLeg`] = own(side, -2, 0, 1.5)
  pose[`${side}LowerLeg`] = own(side, 4)
  pose[`${side}Foot`] = own(side, 0, TOE_OUT)
  pose[`${side}Toes`] = own(side, 0, TOE_OUT)
  pose[`${side}Shoulder`] = own(side, 0, 0, -4)
  pose[`${side}UpperArm`] = own(side, -3, 4, -73)
  pose[`${side}LowerArm`] = own(side, 0, -14, 0)
  pose[`${side}Hand`] = own(side, 0, -6, -4)
  return pose
}

/**
 * The quiet stance every rest track starts from and every stop ends in: feet a little wider than the hips and turned
 * out, knees soft, arms hanging with soft elbows and the palms toward the thighs.
 */
export const STANCE: KeyPose = {
  hips: [0, 0, 0],
  spine: [1, 0, 0],
  chest: [1.5, 0, 0],
  upperChest: [0, 0, 0],
  neck: [-1, 0, 0],
  head: [1.5, 0, 0],
  ...sideOf('left'),
  ...sideOf('right'),
}

export function withPose(base: KeyPose, overrides: KeyPose): KeyPose {
  return { ...base, ...overrides }
}
