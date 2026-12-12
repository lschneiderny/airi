import type { MotionTraceBone } from '@proj-airi/motion-driver-humanoid/motion-trace'
import type { Region } from '@proj-airi/qa-tools/t2-3d/metrics/types'

export const CORE = [
  'hips',
  'spine',
  'chest',
  'neck',
  'head',
  'leftShoulder',
  'leftUpperArm',
  'leftLowerArm',
  'leftHand',
  'rightShoulder',
  'rightUpperArm',
  'rightLowerArm',
  'rightHand',
  'leftUpperLeg',
  'leftLowerLeg',
  'rightUpperLeg',
  'rightLowerLeg',
] as const satisfies readonly MotionTraceBone[]

export const UPPER = CORE.filter(b => !b.endsWith('Leg'))
export const ARMS = CORE.filter(b => /Shoulder|Arm|Hand/.test(b))
export const REGIONS: Readonly<Record<Region, readonly MotionTraceBone[]>> = {
  head: ['neck', 'head'],
  trunk: ['hips', 'spine', 'chest'],
  armL: ['leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand'],
  armR: ['rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand'],
  legs: ['leftUpperLeg', 'leftLowerLeg', 'rightUpperLeg', 'rightLowerLeg'],
}

export const CHAIN_PAIRS = [
  ['spine', 'chest'],
  ['chest', 'neck'],
  ['neck', 'head'],
  ['leftShoulder', 'leftUpperArm'],
  ['leftUpperArm', 'leftLowerArm'],
  ['leftLowerArm', 'leftHand'],
  ['rightShoulder', 'rightUpperArm'],
  ['rightUpperArm', 'rightLowerArm'],
  ['rightLowerArm', 'rightHand'],
] as const satisfies readonly (readonly [MotionTraceBone, MotionTraceBone])[]

export const SIGNAL_BONES = ['hips', 'spine', 'chest', 'head', 'leftUpperArm', 'rightUpperArm'] as const
/**
 * Gate version 10: each limb bone and the child that gives its length. A bone's activity, which its floor is fitted on
 * and compared with, leaves out the turn about this length. A capture skeleton turns its clavicles, arms and legs
 * about their own length (at a walk the clavicle's median is 0.11 rad/s there, two thirds of its whole turn rate) and a
 * rig hardly does (0.004 on Chisa's walk), and the turn barely moves the limb a viewer sees. The trunk, neck and head
 * keep their whole turn: their twist about the body's long axis is motion a viewer sees.
 */
export const LENGTH_CHILD = {
  leftShoulder: 'leftUpperArm',
  leftUpperArm: 'leftLowerArm',
  leftLowerArm: 'leftHand',
  rightShoulder: 'rightUpperArm',
  rightUpperArm: 'rightLowerArm',
  rightLowerArm: 'rightHand',
  leftUpperLeg: 'leftLowerLeg',
  leftLowerLeg: 'leftFoot',
  rightUpperLeg: 'rightLowerLeg',
  rightLowerLeg: 'rightFoot',
} as const satisfies Partial<Record<MotionTraceBone, MotionTraceBone>>

export const isFinger = (bone: string): boolean => /Thumb|Index|Middle|Ring|Little/.test(bone)
