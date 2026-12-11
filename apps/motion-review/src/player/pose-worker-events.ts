import type { PoseRecording } from '@proj-airi/qa-tools/t2-3d/pose-recording'

import type { BodyPart } from '../body-parts'
import type { PhysicsBackend } from './motion-player'

import { defineInvokeEventa } from '@moeru/eventa'

/**
 * What a pose Worker loads: the model file's URL on the site's server, the recording to show on the model, the pose a
 * hidden body part holds, and the physics that moves hair and cloth, Bullet when absent, as `MotionPlayer.load` takes
 * them.
 */
export interface PoseWorkerLoad {
  readonly modelUrl: string
  readonly recording: PoseRecording
  readonly held?: Float32Array
  readonly backend?: PhysicsBackend
}

/** Loads the model with its physics and gives it to the Worker's `MotionPlayer`. A second load replaces the first. */
export const loadPoseWorker = defineInvokeEventa<void, PoseWorkerLoad>('eventa:motion-review:pose:load')

/**
 * Sets the Worker's model to a motion time, with the hidden body parts held, by `MotionPlayer.pose`. It answers with
 * the pose the model then holds, as `readSkeletonPose` writes it. The Worker poses in arrival order, because each pose
 * steps the physics for the next.
 */
export const poseWorkerModel = defineInvokeEventa<Float32Array, { readonly timeSeconds: number, readonly hidden: readonly BodyPart[] }>('eventa:motion-review:pose:pose')
