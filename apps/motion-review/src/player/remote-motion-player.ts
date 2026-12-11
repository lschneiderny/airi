import type { PoseRecording } from '@proj-airi/qa-tools/t2-3d/pose-recording'

import type { BodyPart } from '../body-parts'
import type { PhysicsBackend } from './motion-player'

import { defineInvoke } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/webworkers'

import { sameParts } from './motion-player'
import { loadPoseWorker, poseWorkerModel } from './pose-worker-events'

/**
 * `MotionPlayer` for the page, with the same two calls. Hair and cloth physics of one model can take most of a frame,
 * so each side poses a copy of its model in a Worker of its own. `pose` answers with the pose that copy then holds;
 * the page puts the poses of all sides on the drawn meshes together, so no frame shows two sides at two times.
 *
 * The caller awaits one call before the next. `close` ends the Worker.
 */
export class RemoteMotionPlayer {
  private readonly worker = new Worker(new URL('./pose.worker.ts', import.meta.url), { type: 'module' })
  private readonly loadModel
  private readonly poseModel
  private loaded = false
  /**
   * The last time shown and the body parts hidden then. The same again needs no answer from the Worker: its player
   * would change nothing.
   */
  private shownSeconds: number | undefined
  private shownHidden: readonly BodyPart[] = []
  /** Why the Worker itself failed, for example because its script did not load. No call is answered after that. */
  private failure: Error | undefined
  /** Rejects the call that is waiting for the Worker. */
  private rejectWaiting: ((failure: Error) => void) | undefined

  constructor() {
    this.worker.addEventListener('error', (event) => {
      this.failure = new Error(event.message || 'The pose Worker failed')
      this.rejectWaiting?.(this.failure)
    })
    const { context } = createContext(this.worker)
    this.loadModel = defineInvoke(context, loadPoseWorker)
    this.poseModel = defineInvoke(context, poseWorkerModel)
  }

  /**
   * Takes the URL of the model file, the recording to show on the model, the pose a hidden body part holds, and the
   * physics that moves hair and cloth, as `MotionPlayer.load` takes them. The next `pose` is a jump.
   */
  async load(modelUrl: string, recording: PoseRecording, held?: Float32Array, backend?: PhysicsBackend): Promise<void> {
    this.loaded = false
    this.shownSeconds = undefined
    await this.answered(this.loadModel({ modelUrl, recording, held, backend }))
    this.loaded = true
  }

  /**
   * Sets the Worker's model to motion time `timeSeconds` on the recording's clock, with the `hidden` body parts held
   * still and its physics stepped to that time, and answers with its pose for `applySkeletonPose`. The answer is
   * undefined when the time and the hidden parts are the ones shown.
   */
  async pose(timeSeconds: number, hidden: readonly BodyPart[] = []): Promise<Float32Array | undefined> {
    if (!this.loaded)
      throw new Error('The player has no model and recording; call load first')
    if (timeSeconds === this.shownSeconds && sameParts(hidden, this.shownHidden) && !this.failure)
      return undefined
    const pose = await this.answered(this.poseModel({ timeSeconds, hidden: [...hidden] }))
    this.shownSeconds = timeSeconds
    this.shownHidden = [...hidden]
    return pose
  }

  /** Ends the Worker. A call that still waits for it is rejected. */
  close(): void {
    this.failure = new Error('The player was closed')
    this.rejectWaiting?.(this.failure)
    this.worker.terminate()
  }

  /** The Worker's answer to `call`, or the Worker's failure if that comes first. */
  private answered<T>(call: Promise<T>): Promise<T> {
    if (this.failure)
      return Promise.reject(this.failure)
    return new Promise<T>((resolve, reject) => {
      this.rejectWaiting = reject
      call.then(resolve, reject)
    })
  }
}
