import type { PoseRecording } from '@proj-airi/qa-tools/t2-3d/pose-recording'

import { applyPoseAfterPhysics, applyPoseFrame } from '@proj-airi/qa-tools/t2-3d/pose-recording'
import { Bone, BufferGeometry, Skeleton, SkinnedMesh } from 'three'

/** A bone's values in a mean pose: its local rotation (x, y, z, w), then its local position (x, y, z). */
export const MEAN_POSE_WIDTH = 7

/** Rounds of the power iteration. Rotations that lie within a quarter turn of each other settle in under ten. */
const ROUNDS = 32

/**
 * The unit quaternion nearest to all the quaternions summed into `sums`, a 4 by 4 matrix of the sum of their outer
 * products: the one with the largest sum of squared dot products with them. It is the matrix's main eigenvector
 * (Markley, Cheng, Crassidis and Oshman, "Averaging Quaternions", 2007), found by power iteration from `start`.
 * Because a product of two components keeps its value when both change sign, `q` and `-q` count as the one rotation
 * they are.
 */
function meanRotation(sums: Float64Array, at: number, start: readonly number[], out: Float32Array, outAt: number): void {
  let mean = [...start]
  for (let round = 0; round < ROUNDS; round++) {
    const next = [0, 0, 0, 0]
    for (let row = 0; row < 4; row++) {
      for (let column = 0; column < 4; column++)
        next[row] += sums[at + row * 4 + column] * mean[column]
    }
    const length = Math.hypot(...next)
    if (length === 0)
      break
    mean = next.map(value => value / length)
  }
  out.set(mean, outAt)
}

/**
 * The mean pose of a recording over its scored frames, the part a scene plays: for each bone of the rig, in skeleton
 * order, `MEAN_POSE_WIDTH` values. A position is the mean of the positions. A rotation is the rotation nearest to the
 * rotations of all frames, as `meanRotation` finds it. Each frame counts as it ends, so a bone the model solves after
 * physics counts with its solved rotation. A bone physics owns has no pose in a recording and keeps zeros.
 */
export function meanPose(recording: PoseRecording): Float32Array {
  const { rig, tracks, frames, hz, scoredFrom } = recording.header
  const mean = new Float32Array(rig.bones.length * MEAN_POSE_WIDTH)
  if (frames === 0)
    return mean
  // A bare skeleton takes each frame, so the recording's own reader says what a frame holds.
  const bones = rig.bones.map(() => new Bone())
  const mesh = new SkinnedMesh(new BufferGeometry())
  mesh.bind(new Skeleton(bones))
  mesh.morphTargetInfluences = rig.morphs.map(() => 0)
  const show = (frame: number) => {
    applyPoseFrame(recording, frame, mesh)
    applyPoseAfterPhysics(recording, frame, mesh)
  }

  const first = Math.min(Math.round(scoredFrom * hz), frames - 1)
  show(first)
  // A bone without a track holds one pose on every frame, which is its mean.
  for (const index of recording.posed) {
    bones[index].quaternion.toArray(mean, index * MEAN_POSE_WIDTH)
    bones[index].position.toArray(mean, index * MEAN_POSE_WIDTH + 4)
  }
  const turning = [...new Set([...tracks.rotation, ...tracks.afterPhysics])]
  const starts = turning.map(index => bones[index].quaternion.toArray())
  const rotationSums = new Float64Array(turning.length * 16)
  const positionSums = new Float64Array(tracks.translation.length * 3)
  const quaternion = [0, 0, 0, 1]
  for (let frame = first; frame < frames; frame++) {
    show(frame)
    turning.forEach((index, k) => {
      bones[index].quaternion.toArray(quaternion)
      for (let row = 0; row < 4; row++) {
        for (let column = 0; column < 4; column++)
          rotationSums[k * 16 + row * 4 + column] += quaternion[row] * quaternion[column]
      }
    })
    tracks.translation.forEach((index, k) => {
      const { position } = bones[index]
      positionSums[k * 3] += position.x
      positionSums[k * 3 + 1] += position.y
      positionSums[k * 3 + 2] += position.z
    })
  }
  turning.forEach((index, k) => meanRotation(rotationSums, k * 16, starts[k], mean, index * MEAN_POSE_WIDTH))
  tracks.translation.forEach((index, k) => {
    for (let axis = 0; axis < 3; axis++)
      mean[index * MEAN_POSE_WIDTH + 4 + axis] = positionSums[k * 3 + axis] / (frames - first)
  })
  return mean
}
