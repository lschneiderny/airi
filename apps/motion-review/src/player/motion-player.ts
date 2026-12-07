import type { PoseRecording } from '@proj-airi/qa-tools/t2-3d/pose-recording'
import type { SkinnedMesh } from 'three'

import { applyPoseAfterPhysics, applyPoseFrame } from '@proj-airi/qa-tools/t2-3d/pose-recording'

/**
 * What the player needs of a loaded model: the mesh a recording poses, and the physics that moves the bones the
 * recording leaves alone (hair, cloth). A loaded `MMD` of `@moeru/three-mmd` is one.
 */
export interface PlayerModel {
  mesh: SkinnedMesh
  physics?: {
    /** Puts every simulated body back on its bone, at rest. */
    reset?: () => void
    update: (deltaSeconds: number) => void
  }
}

/** The motion a side replays unseen after a jump, so hair and cloth arrive as they would have by playing. */
export const REPLAY_SECONDS = 2

/**
 * The longest step forward that still counts as playing on. The page's clock takes no longer step while it plays, so
 * anything longer is a seek. It is a jump, as any step backward is.
 */
export const LONGEST_STEP_SECONDS = 0.05

/**
 * The longest time one physics update simulates. A longer step forward drops the rest, as the app's frame pipeline
 * does (`MMD_PHYSICS_MAX_STEPS_PER_FRAME` in `@proj-airi/stage-ui-mmd`): two of Ammo's fixed 1/65 s steps.
 */
const LONGEST_PHYSICS_STEP_SECONDS = 2 / 65

/**
 * Shows a pose recording on a model. The caller owns the clock: it calls `pose` with the motion time to show, and the
 * player derives everything else from the times it is given.
 *
 * - A time at or a little after the last one plays on: the pose of that time, and physics stepped by the difference.
 *   The same time again changes nothing, so a paused clock freezes hair and cloth too.
 * - Any other time is a jump: a seek, a loop wrap, or the first pose after `load`. The player resets physics and
 *   replays the `REPLAY_SECONDS` before the new time without a render in between, from hair and cloth at rest. Where
 *   the recording holds less before that time, it holds the recording's first frame for the missing part.
 */
export class MotionPlayer {
  private model: PlayerModel | undefined
  private recording: PoseRecording | undefined
  /** The time of the last pose, or undefined when the next pose is a jump whatever its time. */
  private shownSeconds: number | undefined

  /** Takes the model and the recording to show on it. The next `pose` is a jump. */
  load(model: PlayerModel, recording: PoseRecording): void {
    this.model = model
    this.recording = recording
    this.shownSeconds = undefined
  }

  /**
   * Sets the model to motion time `timeSeconds` on the recording's clock and steps its physics. A time outside the
   * recording shows its first or last frame. Throws a `PoseRecordingRefusal` when the model is not the recording's rig.
   */
  pose(timeSeconds: number): void {
    const { model, recording, shownSeconds } = this
    if (!model || !recording)
      throw new Error('The player has no model and recording; call load first')
    const { hz, frames } = recording.header
    // A recorded frame is shown from its own time until the next one's: 60 a second needs no blend between two.
    const frame = Math.min(Math.max(Math.floor(timeSeconds * hz + 1e-6), 0), frames - 1)
    const stepSeconds = shownSeconds === undefined ? Number.NaN : timeSeconds - shownSeconds
    if (stepSeconds === 0)
      return
    // The margin keeps a step of exactly the longest length a step, whatever the sum of two times rounds to.
    if (stepSeconds > 0 && stepSeconds <= LONGEST_STEP_SECONDS + 1e-6) {
      this.show(frame, Math.min(stepSeconds, LONGEST_PHYSICS_STEP_SECONDS))
    }
    else {
      const replayFrames = Math.round(REPLAY_SECONDS * hz)
      // Physics resets onto the pose the replay starts from, not onto the pose of the time left behind. That includes
      // the bones physics owns: a recorded frame leaves them alone, so they go back to their rest pose first.
      model.mesh.pose()
      applyPoseFrame(recording, Math.max(frame - replayFrames, 0), model.mesh)
      model.mesh.updateMatrixWorld(true)
      model.physics?.reset?.()
      for (let before = replayFrames; before >= 0; before--)
        this.show(Math.max(frame - before, 0), 1 / hz)
    }
    this.shownSeconds = timeSeconds
  }

  /** One frame as the run made it: the recorded pose, the model's own physics, then the bones the model solves after physics. */
  private show(frame: number, physicsSeconds: number): void {
    const { model, recording } = this
    if (!model || !recording)
      return
    applyPoseFrame(recording, frame, model.mesh)
    // Physics reads each body's bone from the world matrices.
    model.mesh.updateMatrixWorld(true)
    model.physics?.update(physicsSeconds)
    applyPoseAfterPhysics(recording, frame, model.mesh)
  }
}
