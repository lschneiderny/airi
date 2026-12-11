import type { PoseRecording } from '@proj-airi/qa-tools/t2-3d/pose-recording'

import { defineInvokeEventa } from '@moeru/eventa'

/** What a pose Worker loads: the model file's URL on the site's server, and the recording to show on the model. */
export interface PoseWorkerLoad {
  readonly modelUrl: string
  readonly recording: PoseRecording
  /** PROTOTYPE: which solver moves hair and cloth on this side. Ammo when absent. */
  readonly solver?: 'ammo' | 'prototype'
  /** PROTOTYPE: the particle solver's variants, from the page's address. */
  readonly solverOptions?: { restSagDegrees?: number, limitRelaxation?: number }
}

/** Loads the model with its physics and gives it to the Worker's `MotionPlayer`. A second load replaces the first. */
export const loadPoseWorker = defineInvokeEventa<void, PoseWorkerLoad>('eventa:motion-review:pose:load')

/**
 * Sets the Worker's model to a motion time with `MotionPlayer.pose` and answers with the pose it then holds, as
 * `readSkeletonPose` writes it. The Worker poses in arrival order, because each pose steps the physics for the next.
 */
export const poseWorkerModel = defineInvokeEventa<Float32Array, { readonly timeSeconds: number }>('eventa:motion-review:pose:pose')
