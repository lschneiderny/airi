import type { PoseChannel, PoseTrack } from '../realism/body-pose'

import { armAnglesFromSegments, armSegmentsFromAngles, POSE_CHANNELS } from '../realism/body-pose'

const TURNS = ['trunkYaw', 'trunkPitch', 'trunkRoll', 'headYaw', 'headPitch', 'headRoll'] as const satisfies readonly PoseChannel[]
const SIDES = ['left', 'right'] as const

/**
 * The pose a gesture model generates: the trunk's and head's turns in radians, then each arm's upper-arm and forearm
 * directions in the chest frame. The arm angles lock where abduction reaches 90 degrees, so flex and twist jump by pi
 * between frames; the segment directions move continuously. The pelvis stays with the stance.
 */
export const GESTURE_POSE = [
  ...TURNS,
  ...SIDES.flatMap(side => ['Upper', 'Forearm'].flatMap(segment => ['X', 'Y', 'Z'].map(axis => `${side}${segment}${axis}`))),
] as const

/** One frame of a body-channel track as `GESTURE_POSE` values. */
export function gesturePose(track: PoseTrack, frame: number): number[] {
  const value = (channel: PoseChannel) => track.values[frame * POSE_CHANNELS.length + POSE_CHANNELS.indexOf(channel)]
  return [
    ...TURNS.map(value),
    ...SIDES.flatMap((side) => {
      const { upper, forearm } = armSegmentsFromAngles({ flex: value(`${side}Flex`), abduct: value(`${side}Abduct`), twist: value(`${side}Twist`), elbow: value(`${side}Elbow`) }, side)
      return [...upper, ...forearm]
    }),
  ]
}

/**
 * Writes `GESTURE_POSE` values as one frame of body channels at `out`, frame-major in `POSE_CHANNELS` order. A straight
 * arm has no bend plane, so it keeps the twist `held` from its last bent frame, as `poseFromTrace` does.
 */
export function writeGesturePose(pose: ArrayLike<number>, values: Float32Array, out: number, held: Record<'left' | 'right', number>): void {
  TURNS.forEach((channel, c) => values[out + POSE_CHANNELS.indexOf(channel)] = pose[c])
  for (const [i, side] of SIDES.entries()) {
    const at = TURNS.length + 6 * i
    const angles = armAnglesFromSegments([pose[at], pose[at + 1], pose[at + 2]], [pose[at + 3], pose[at + 4], pose[at + 5]], side)
    if (!Number.isNaN(angles.twist))
      held[side] = angles.twist
    values[out + POSE_CHANNELS.indexOf(`${side}Flex`)] = angles.flex
    values[out + POSE_CHANNELS.indexOf(`${side}Abduct`)] = angles.abduct
    values[out + POSE_CHANNELS.indexOf(`${side}Twist`)] = held[side]
    values[out + POSE_CHANNELS.indexOf(`${side}Elbow`)] = angles.elbow
  }
}
