import type { PoseRecording } from '@proj-airi/qa-tools/t2-3d/pose-recording'
import type { SimulatedCapture } from '@proj-airi/qa-tools/t2-3d/simulated-capture'
import type { Object3D, SkinnedMesh } from 'three'

import type { BodyPart } from '../body-parts'
import type { PartBones } from './body-part-bones'

import { applyPoseAfterPhysics, applyPoseFrame } from '@proj-airi/qa-tools/t2-3d/pose-recording'
import { applySimulatedFrame, checkCaptureBelongs, checkCaptureRig } from '@proj-airi/qa-tools/t2-3d/simulated-capture'
import { Quaternion, Vector3 } from 'three'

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
    /** Puts every simulated body where its bone is now, without speed. */
    reset?: () => void
    update: (deltaSeconds: number) => void
  }
}

/**
 * The longest step forward that still counts as playing on. The page's clock takes no longer step while it plays, so
 * anything longer is a seek. It is a jump, as any step backward is.
 */
export const LONGEST_STEP_SECONDS = 0.05

/**
 * The motion time a body part takes to ease into its held pose, or back out of it, while the scene plays. It is long
 * enough that the bones hair and cloth hang from do not snap, and short enough that a toggle answers at once.
 */
export const EASE_SECONDS = 0.2

/**
 * Which physics moves hair and cloth on a side: Bullet, as the app runs it, the secondary solver with its hang
 * setting, the degrees gravity may bend a joint at rest, or none: the run's own final skeleton, recorded frame by frame
 * in a simulated capture of the same run as the recording.
 */
export type PhysicsBackend = { readonly solver: 'bullet' } | SecondaryBackend | RecordedBackend
export interface SecondaryBackend { readonly solver: 'secondary', readonly hangDegrees: number }
export interface RecordedBackend { readonly solver: 'recorded', readonly capture: SimulatedCapture }

export const BULLET: PhysicsBackend = { solver: 'bullet' }

/** Ammo's fixed step, as `@moeru/three-mmd-physics-ammo` sets it. An update of this length runs one step. */
const PHYSICS_STEP_SECONDS = 1 / 65

/**
 * The longest time one Bullet update simulates. A longer step forward drops the rest, as the app's frame pipeline
 * does (`MMD_PHYSICS_MAX_STEPS_PER_FRAME` in `@proj-airi/stage-ui-mmd`): two of Ammo's fixed steps. The secondary
 * solver caps its own substeps and takes the whole step.
 */
const LONGEST_BULLET_STEP_SECONDS = 2 * PHYSICS_STEP_SECONDS

/** True when two lists name the same body parts, in any order. */
export function sameParts(a: readonly BodyPart[], b: readonly BodyPart[]): boolean {
  return a.every(part => b.includes(part)) && b.every(part => a.includes(part))
}

/**
 * Shows a pose recording on a model. The caller owns the clock: it calls `pose` with the motion time to show and the
 * body parts to hide, and the player derives everything else from what it is given. No pose takes longer than one
 * physics step, so the picture never waits for hair and cloth.
 *
 * - A time a little after the last one plays on: the pose of that time, and physics stepped by the difference. A body
 *   part that was hidden or shown since eases into its held pose, or back out of it, over `EASE_SECONDS` of motion
 *   time, and physics carries on from where it is.
 * - The same time and the same hidden parts again change nothing, so a paused clock freezes hair and cloth too.
 * - Anything else is a jump: a seek, a step back, a loop wrap, the first pose after `load`, or other hidden parts
 *   while the time stands still. The model takes the new pose at once and the hidden parts hold at once. Physics
 *   simulates nothing. Its bodies move with the model: each bone physics owns keeps its pose relative to its parent,
 *   and every body is put on its bone without speed. So hair and cloth keep their shape through the jump and go on
 *   from there when the scene plays. Bodies left where they were would be dragged across the floor to a model that
 *   walked.
 *   The secondary solver keeps no shape through a reset: hair and cloth start again from their drawn pose on the new
 *   pose, so a jump to one time gives the same pose whatever was shown before.
 *
 * A hidden part's bones hold still: each keeps the rotation and the position the held pose gives it, while the rest of
 * the body plays. The part still moves with what it hangs from. Hair and cloth stay with physics and swing from the
 * held bones.
 */
export class MotionPlayer {
  private model: PlayerModel | undefined
  private recording: PoseRecording | undefined
  private backend: PhysicsBackend = BULLET
  /** The pose hidden parts hold, as `meanPose` gives it. It is read from the recording when a part is first hidden. */
  private held: Float32Array | undefined
  /** The time of the last pose, or undefined when the next pose is a jump whatever its time. */
  private shownSeconds: number | undefined
  private hidden: readonly BodyPart[] = []
  /** How far each body part is into its held pose: above 0, and 1 when it holds. A part that only plays is not listed. */
  private readonly holds = new Map<BodyPart, number>()
  /** The bones of each body part on the model. They are found when a part is first hidden. */
  private partBones: Record<BodyPart, PartBones> | undefined
  /** The share of the held pose each bone takes now, by skeleton index: of its rotation, and of its position. */
  private readonly heldRotations = new Map<number, number>()
  private readonly heldPositions = new Map<number, number>()
  /** The bones the model solves after physics, which a frame writes a second time. */
  private afterPhysics: ReadonlySet<number> = new Set()
  private readonly rotation = new Quaternion()
  private readonly position = new Vector3()

  /**
   * Takes the model and the recording to show on it. The next `pose` is a jump, and no body part is hidden.
   *
   * `held` is the pose a hidden part holds, as `meanPose` gives it for a recording of the same rig. Sides that are
   * compared take the same one, so their hidden parts look alike. Without it, a hidden part holds the mean pose of
   * `recording`. Throws when `held` is of another skeleton.
   *
   * `backend` names the physics the model was given. It sets how much of a late step physics simulates.
   */
  load(model: PlayerModel, recording: PoseRecording, held?: Float32Array, backend: PhysicsBackend = BULLET): void {
    if (held && held.length !== model.mesh.skeleton.bones.length * MEAN_POSE_WIDTH)
      throw new Error(`The held pose is of ${held.length / MEAN_POSE_WIDTH} bones, the model has ${model.mesh.skeleton.bones.length}: the two are not the same rig`)
    // The capture holds the skeleton and the recording the mesh's own pose: both must be of one run.
    if (backend.solver === 'recorded') {
      checkCaptureRig(backend.capture, model.mesh)
      checkCaptureBelongs(recording, backend.capture)
    }
    this.model = model
    this.recording = recording
    this.held = held
    this.backend = backend
    this.shownSeconds = undefined
    this.hidden = []
    this.holds.clear()
    this.partBones = undefined
    this.heldRotations.clear()
    this.heldPositions.clear()
    this.afterPhysics = new Set(recording.header.tracks.afterPhysics)
  }

  /**
   * Sets the model to motion time `timeSeconds` on the recording's clock, with the bones of the `hidden` body parts
   * held still, and steps its physics when the time plays on. A time outside the recording shows its first or last
   * frame. Throws a `PoseRecordingRefusal` when the model is not the recording's rig.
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
    if (!sameHidden)
      this.hidden = [...hidden]
    // The margin keeps a step of exactly the longest length a step, whatever the sum of two times rounds to.
    const playsOn = stepSeconds > 0 && stepSeconds <= LONGEST_STEP_SECONDS + 1e-6
    // A jump has no motion time to ease over: every part is held or shown at once. A recorded run eases nothing, so
    // its frame never depends on how it was reached.
    this.ease(playsOn && this.backend.solver !== 'recorded' ? stepSeconds / EASE_SECONDS : 1)
    // The step of a jump moves nothing: a reset holds every body in place for the step after it. It must be a whole
    // fixed step all the same. A shorter update, as slow motion gives, can run no step at all and still release the
    // bodies, and their first real step would then throw them by the length of the jump.
    const longestStep = this.backend.solver === 'bullet' ? LONGEST_BULLET_STEP_SECONDS : Infinity
    this.show(frame, playsOn ? Math.min(stepSeconds, longestStep) : PHYSICS_STEP_SECONDS, !playsOn)
    this.shownSeconds = timeSeconds
  }

  /**
   * One frame as the run made it: the recorded pose, the model's own physics, then the bones the model solves after
   * physics. On a jump, physics moves its bodies onto the pose before it steps.
   */
  private show(frame: number, physicsSeconds: number, jump: boolean): void {
    const { model, recording } = this
    if (!model || !recording)
      return
    if (this.backend.solver === 'recorded') {
      applyPoseFrame(recording, frame, model.mesh)
      applySimulatedFrame(this.backend.capture, frame, model.mesh)
      this.hold()
      return
    }
    // NOTICE:
    // On a jump, physics resets twice: before the model moves, and after.
    // A reset puts each body on its bone and makes it kinematic for one step. Ammo sweeps the bounds of a body that is
    // still dynamic from its old place to its new one, so one reset after a seek across the walk's turn made every
    // body overlap every other, and Ammo aborted with "OOM". The first reset moves no body and makes each kinematic,
    // and the second then moves them without a sweep.
    // Source: `initialize` and `writeBodyTransform` in @moeru/three-mmd-physics-ammo 0.2.0-beta.3, and
    // `btCollisionWorld::updateSingleAabb` in Bullet. Measured on the QA model with `MotionPlayer` in Node.
    // Remove the first reset when the adapter's reset makes a body kinematic before it moves it.
    if (jump)
      model.physics?.reset?.()
    // This leaves the bones physics owns as they are, so after a jump hair and cloth still hang as they did.
    applyPoseFrame(recording, frame, model.mesh)
    this.hold()
    // Physics reads each body's bone from the world matrices.
    model.mesh.updateMatrixWorld(true)
    if (jump)
      model.physics?.reset?.()
    model.physics?.update(physicsSeconds)
    applyPoseAfterPhysics(recording, frame, model.mesh)
    // A hidden part may own a bone the model solves after physics.
    this.hold(this.afterPhysics)
  }

  /**
   * Moves every body part towards held, when it is hidden, or towards shown, by `share` of the whole way, and works
   * out what each bone takes of the held pose from that.
   */
  private ease(share: number): void {
    const { model, recording, holds } = this
    if (!model || !recording)
      return
    let moved = false
    for (const part of new Set([...holds.keys(), ...this.hidden])) {
      const from = holds.get(part) ?? 0
      const to = this.hidden.includes(part) ? Math.min(from + share, 1) : Math.max(from - share, 0)
      moved ||= to !== from
      if (to > 0)
        holds.set(part, to)
      else
        holds.delete(part)
    }
    if (!moved)
      return
    this.held ??= meanPose(recording)
    this.partBones ??= findPartBones(model, recording)
    this.heldRotations.clear()
    this.heldPositions.clear()
    for (const [part, progress] of holds) {
      // Smoothstep: a part starts and ends its way without a jump in speed.
      const weight = progress * progress * (3 - 2 * progress)
      // A bone that two hidden parts share takes the larger share.
      for (const index of this.partBones[part].rotations)
        this.heldRotations.set(index, Math.max(weight, this.heldRotations.get(index) ?? 0))
      for (const index of this.partBones[part].positions)
        this.heldPositions.set(index, Math.max(weight, this.heldPositions.get(index) ?? 0))
    }
  }

  /**
   * Moves the bones of the hidden parts from the recorded pose they have just been given towards the held pose, each
   * by its share. With `only`, it moves the rotation of those bones alone: a bone moved twice from one recorded pose
   * would take its share twice.
   */
  private hold(only?: ReadonlySet<number>): void {
    const { model, held } = this
    if (!model || !held)
      return
    const { bones } = model.mesh.skeleton
    for (const [index, weight] of this.heldRotations) {
      if (!only || only.has(index))
        bones[index].quaternion.slerp(this.rotation.fromArray(held, index * MEAN_POSE_WIDTH), weight)
    }
    if (only)
      return
    for (const [index, weight] of this.heldPositions)
      bones[index].position.lerp(this.position.fromArray(held, index * MEAN_POSE_WIDTH + 4), weight)
  }
}

/** The bones each body part owns on a model, as the player holds them and the page follows them. */
export function findPartBones(model: Pick<PlayerModel, 'mesh' | 'pmx'>, recording: PoseRecording): Record<BodyPart, PartBones> {
  const { bones } = model.mesh.skeleton
  const indexOf = new Map<Object3D, number>(bones.map((bone, index) => [bone, index]))
  const owned = new Set(recording.header.rig.physicsOwned)
  return bodyPartBones(bones.map((bone, index) => ({
    name: bone.name,
    parent: (bone.parent && indexOf.get(bone.parent)) ?? -1,
    follows: model.pmx?.bones[index]?.appendTransform?.parentIndex,
    physics: owned.has(index),
  })))
}
