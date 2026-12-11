import type { PoseRecording } from '@proj-airi/qa-tools/t2-3d/pose-recording'
import type { Object3D, SkinnedMesh } from 'three'

import type { BodyPart } from '../body-parts'

import { applyPoseAfterPhysics, applyPoseFrame } from '@proj-airi/qa-tools/t2-3d/pose-recording'

import { bodyPartBones } from './body-part-bones'
import { MEAN_POSE_WIDTH, meanPose } from './mean-pose'

/**
 * What the player needs of a loaded model: the mesh a recording poses, the physics that moves the bones the
 * recording leaves alone (hair, cloth), and the model's grants, which say what a helper bone follows. A loaded `MMD`
 * of `@moeru/three-mmd` is one.
 */
export interface PlayerModel {
  mesh: SkinnedMesh
  /** The PMX bones in skeleton order. `appendTransform.parentIndex` is the bone a bone follows through a grant. */
  pmx?: { readonly bones: readonly { readonly appendTransform?: { readonly parentIndex: number } }[] }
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

/** True when two lists name the same body parts, in any order. */
export function sameParts(a: readonly BodyPart[], b: readonly BodyPart[]): boolean {
  return a.every(part => b.includes(part)) && b.every(part => a.includes(part))
}

/**
 * Shows a pose recording on a model. The caller owns the clock: it calls `pose` with the motion time to show and the
 * body parts to hide, and the player derives everything else from what it is given.
 *
 * - A time at or a little after the last one plays on: the pose of that time, and physics stepped by the difference.
 *   The same time again changes nothing, so a paused clock freezes hair and cloth too.
 * - Any other time is a jump: a seek, a loop wrap, or the first pose after `load`. The player resets physics and
 *   replays the `REPLAY_SECONDS` before the new time without a render in between, from hair and cloth at rest. Where
 *   the recording holds less before that time, it holds the recording's first frame for the missing part.
 * - Other hidden parts than the last pose had are a jump too, at any time, so hair and cloth arrive as they would
 *   have with those parts held all along.
 *
 * A hidden part's bones hold still: on every frame, the replay included, each keeps the rotation and the position the
 * held pose gives it, while the rest of the body plays. The part still moves with what it hangs from. Hair and cloth
 * stay with physics and swing from the held bones.
 */
export class MotionPlayer {
  private model: PlayerModel | undefined
  private recording: PoseRecording | undefined
  /** The pose hidden parts hold, as `meanPose` gives it. It is read from the recording when a part is first hidden. */
  private held: Float32Array | undefined
  /** The time of the last pose, or undefined when the next pose is a jump whatever its time. */
  private shownSeconds: number | undefined
  private hidden: readonly BodyPart[] = []
  /** The bones of the hidden parts, as skeleton indices: those that hold their rotation, and those that hold their position. */
  private heldRotations: readonly number[] = []
  private heldPositions: readonly number[] = []

  /**
   * Takes the model and the recording to show on it. The next `pose` is a jump.
   *
   * `held` is the pose a hidden part holds, as `meanPose` gives it for a recording of the same rig. Sides that are
   * compared take the same one, so their hidden parts look alike. Without it, a hidden part holds the mean pose of
   * `recording`. Throws when `held` is of another skeleton.
   */
  load(model: PlayerModel, recording: PoseRecording, held?: Float32Array): void {
    if (held && held.length !== model.mesh.skeleton.bones.length * MEAN_POSE_WIDTH)
      throw new Error(`The held pose is of ${held.length / MEAN_POSE_WIDTH} bones, the model has ${model.mesh.skeleton.bones.length}: the two are not the same rig`)
    this.model = model
    this.recording = recording
    this.held = held
    this.shownSeconds = undefined
    this.hide([])
  }

  /**
   * Sets the model to motion time `timeSeconds` on the recording's clock, with the bones of the `hidden` body parts
   * held still, and steps its physics. A time outside the recording shows its first or last frame. Throws a
   * `PoseRecordingRefusal` when the model is not the recording's rig.
   */
  pose(timeSeconds: number, hidden: readonly BodyPart[] = []): void {
    const { model, recording, shownSeconds } = this
    if (!model || !recording)
      throw new Error('The player has no model and recording; call load first')
    const { hz, frames } = recording.header
    // A recorded frame is shown from its own time until the next one's: 60 a second needs no blend between two.
    const frame = Math.min(Math.max(Math.floor(timeSeconds * hz + 1e-6), 0), frames - 1)
    const stepSeconds = shownSeconds === undefined ? Number.NaN : timeSeconds - shownSeconds
    const sameHidden = sameParts(hidden, this.hidden)
    if (stepSeconds === 0 && sameHidden)
      return
    // The margin keeps a step of exactly the longest length a step, whatever the sum of two times rounds to.
    if (sameHidden && stepSeconds > 0 && stepSeconds <= LONGEST_STEP_SECONDS + 1e-6) {
      this.show(frame, Math.min(stepSeconds, LONGEST_PHYSICS_STEP_SECONDS))
    }
    else {
      if (!sameHidden)
        this.hide(hidden)
      const replayFrames = Math.round(REPLAY_SECONDS * hz)
      // Physics resets onto the pose the replay starts from, not onto the pose of the time left behind. That includes
      // the bones physics owns: a recorded frame leaves them alone, so they go back to their rest pose first.
      model.mesh.pose()
      applyPoseFrame(recording, Math.max(frame - replayFrames, 0), model.mesh)
      this.hold()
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
    this.hold()
    // Physics reads each body's bone from the world matrices.
    model.mesh.updateMatrixWorld(true)
    model.physics?.update(physicsSeconds)
    applyPoseAfterPhysics(recording, frame, model.mesh)
    // A hidden part may own a bone the model solves after physics.
    this.hold()
  }

  /** Takes the body parts to hold from now on, and finds their bones on the model. */
  private hide(hidden: readonly BodyPart[]): void {
    const { model, recording } = this
    this.hidden = [...hidden]
    this.heldRotations = []
    this.heldPositions = []
    if (!model || !recording || hidden.length === 0)
      return
    this.held ??= meanPose(recording)
    const { bones } = model.mesh.skeleton
    const indexOf = new Map<Object3D, number>(bones.map((bone, index) => [bone, index]))
    const owned = new Set(recording.header.rig.physicsOwned)
    const parts = bodyPartBones(bones.map((bone, index) => ({
      name: bone.name,
      parent: (bone.parent && indexOf.get(bone.parent)) ?? -1,
      follows: model.pmx?.bones[index]?.appendTransform?.parentIndex,
      physics: owned.has(index),
    })))
    this.heldRotations = [...new Set(hidden.flatMap(part => parts[part].rotations))]
    this.heldPositions = [...new Set(hidden.flatMap(part => parts[part].positions))]
  }

  /** Puts the bones of the hidden parts on the held pose. */
  private hold(): void {
    const { model, held } = this
    if (!model || !held)
      return
    const { bones } = model.mesh.skeleton
    for (const index of this.heldRotations)
      bones[index].quaternion.fromArray(held, index * MEAN_POSE_WIDTH)
    for (const index of this.heldPositions)
      bones[index].position.fromArray(held, index * MEAN_POSE_WIDTH + 4)
  }
}
