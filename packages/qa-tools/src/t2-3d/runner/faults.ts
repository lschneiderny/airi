import type { MMDFrameStage } from '@proj-airi/stage-ui-mmd/composables/mmd/frame-pipeline'
import type { MMDPoseStageId } from '@proj-airi/stage-ui-mmd/composables/mmd/stage-composition'
import type { Bone } from 'three'

import { Quaternion, Vector3 } from 'three'

/**
 * How a fault changes what one pose stage wrote to a bone in a frame. Each works on the stage's change to the bone: the
 * rotation the stage turned the bone by in its own frame, and the distance the stage moved it.
 *
 * - `scale`: the change's swing about its own slow average (a low-pass of `averageSeconds`) times `factor`. The slow
 *   average stays, so a bone that a stage holds bent keeps its bend, and only the motion grows or shrinks.
 * - `hold`: the change is taken every `frames` frames and held in between, so the stage's motion steps.
 * - `lag`: the change follows the stage's with a first-order lag of `seconds`.
 * - `turn`: the change, then a fixed turn of `degrees` about `axis` in the bone's own frame. A bone of the right side
 *   (`右`) turns the mirror way, so both sides turn alike about the body's middle.
 */
export type Motion3dFaultEdit
  = | { readonly kind: 'scale', readonly factor: number, readonly averageSeconds: number }
    | { readonly kind: 'hold', readonly frames: number }
    | { readonly kind: 'lag', readonly seconds: number }
    | { readonly kind: 'turn', readonly axis: readonly [number, number, number], readonly degrees: number }

/**
 * A generator broken on purpose, for the motion review's word examples: one pose stage's output to some bones, changed
 * in one way. A QA-only override: only the headless runner applies it, so no card or setting can reach it.
 */
export interface Motion3dFault {
  /** The stable name `--fault` takes and a run records. */
  readonly name: string
  /** The pose stage whose output is broken. */
  readonly stage: MMDPoseStageId
  /** The standard MMD names of the bones whose output from that stage is changed. */
  readonly bones: readonly string[]
  readonly edit: Motion3dFaultEdit
  /** What is broken, in plain words. */
  readonly broken: string
}

const sides = (names: readonly string[]) => names.flatMap(name => [`左${name}`, `右${name}`])
/** The arm from the shoulder to the wrist, without the fingers. */
const ARM_BONES = sides(['肩', '腕', '腕捩', 'ひじ', '手捩', '手首'])

/** Every fault the runner takes, by name. */
export const MOTION3D_FAULTS: readonly Motion3dFault[] = [
  {
    name: 'head-held',
    stage: 'body-head',
    bones: ['首', '頭'],
    edit: { kind: 'scale', factor: 0, averageSeconds: 20 },
    broken: 'The head generator\'s motion is taken out: the neck and the head hold their average pose on the trunk.',
  },
  {
    name: 'arms-lag',
    stage: 'body-arms',
    bones: ARM_BONES,
    edit: { kind: 'lag', seconds: 0.35 },
    broken: 'The arm generator\'s output follows 0.35 s late and smoothed, so no move starts or stops crisply.',
  },
  {
    name: 'arms-stepped',
    stage: 'body-arms',
    bones: ARM_BONES,
    edit: { kind: 'hold', frames: 8 },
    broken: 'The arm generator\'s output is taken 7.5 times a second and held in between.',
  },
  {
    name: 'feet-travel-x0.5',
    stage: 'foot-contact',
    bones: sides(['足ＩＫ']),
    edit: { kind: 'scale', factor: 0.5, averageSeconds: 2 },
    broken: 'The foot placement moves each foot half as far as the body travels, so a planted foot slips forward.',
  },
  {
    name: 'arms-swing-x3',
    stage: 'body-arms',
    bones: ARM_BONES,
    edit: { kind: 'scale', factor: 3, averageSeconds: 2 },
    broken: 'The arm generator\'s motion is three times as large.',
  },
  {
    name: 'arms-x0.2',
    stage: 'body-arms',
    bones: ARM_BONES,
    edit: { kind: 'scale', factor: 0.2, averageSeconds: 10 },
    broken: 'The arm generator\'s motion is a fifth of its size.',
  },
  {
    name: 'trunk-lean-14',
    stage: 'body-torso',
    bones: ['上半身'],
    edit: { kind: 'turn', axis: [0, 0, 1], degrees: 14 },
    broken: 'The trunk generator leans the upper body 14 degrees to one side, and nothing below it makes up for it.',
  },
  {
    name: 'arms-in-12',
    stage: 'body-arms',
    bones: sides(['腕']),
    edit: { kind: 'turn', axis: [0, 0, 1], degrees: -12 },
    broken: 'The arm generator turns both upper arms 12 degrees in toward the body, so the arms sink into it.',
  },
]

/** The fault `name` names, or undefined. */
export function motion3dFault(name: string): Motion3dFault | undefined {
  return MOTION3D_FAULTS.find(fault => fault.name === name)
}

const identity = new Quaternion()

/** A rotation raised to a power `k`, about the same axis: `k` times its angle. */
function power(q: Quaternion, k: number): Quaternion {
  // The shorter way round, so a change of 350 degrees scales as -10.
  const w = Math.min(1, Math.abs(q.w))
  const sign = q.w < 0 ? -1 : 1
  const half = Math.acos(w)
  const s = Math.sin(half)
  if (s < 1e-9)
    return new Quaternion()
  const scaled = half * k
  const f = Math.sin(scaled) / s * sign
  return new Quaternion(q.x * f, q.y * f, q.z * f, Math.cos(scaled))
}

/** What one bone's edit keeps from frame to frame. */
interface BoneState {
  rotation: Quaternion
  position: Vector3
}

/**
 * Applies a fault to one pose stage: `wrap` gives the stage back with its run changed. Before the stage runs, the
 * bones' local poses are kept; after it, each bone's change is edited and put back. Bones the rig lacks are skipped,
 * and a fault that finds none of its bones is refused, since it would break nothing.
 */
export class Motion3dFaultStage {
  private readonly bones: Bone[]
  private readonly states: (BoneState | null)[]
  private frame = 0

  constructor(readonly fault: Motion3dFault, skeleton: readonly Bone[]) {
    const wanted = new Set(fault.bones)
    this.bones = skeleton.filter(bone => wanted.has(bone.name))
    if (!this.bones.length)
      throw new TypeError(`the fault ${fault.name} names no bone this rig has: ${fault.bones.join(', ')}`)
    this.states = this.bones.map(() => null)
  }

  wrap(stage: MMDFrameStage): MMDFrameStage {
    return {
      id: stage.id,
      run: (context) => {
        const before = this.bones.map(bone => ({ rotation: bone.quaternion.clone(), position: bone.position.clone() }))
        stage.run(context)
        this.bones.forEach((bone, index) => {
          const change = {
            rotation: before[index].rotation.clone().invert().multiply(bone.quaternion),
            position: bone.position.clone().sub(before[index].position),
          }
          const edited = this.edit(index, change, context.dt)
          bone.quaternion.copy(before[index].rotation).multiply(edited.rotation)
          bone.position.copy(before[index].position).add(edited.position)
        })
        this.frame++
      },
    }
  }

  private edit(index: number, change: BoneState, dt: number): BoneState {
    const { edit } = this.fault
    const state = this.states[index] ??= { rotation: change.rotation.clone(), position: change.position.clone() }
    switch (edit.kind) {
      case 'scale': {
        follow(state, change, dt, edit.averageSeconds)
        const swing = state.rotation.clone().invert().multiply(change.rotation)
        return {
          rotation: state.rotation.clone().multiply(power(swing, edit.factor)),
          position: change.position.clone().sub(state.position).multiplyScalar(edit.factor).add(state.position),
        }
      }
      case 'hold':
        if (this.frame % edit.frames === 0) {
          state.rotation.copy(change.rotation)
          state.position.copy(change.position)
        }
        return { rotation: state.rotation.clone(), position: state.position.clone() }
      case 'lag':
        follow(state, change, dt, edit.seconds)
        return { rotation: state.rotation.clone(), position: state.position.clone() }
      case 'turn': {
        // A mirror through the body's middle plane keeps an axis's x and flips its y and z.
        const [x, y, z] = edit.axis
        const axis = this.bones[index].name.startsWith('右') ? new Vector3(x, -y, -z) : new Vector3(x, y, z)
        return {
          rotation: change.rotation.clone().multiply(new Quaternion().setFromAxisAngle(axis.normalize(), edit.degrees * Math.PI / 180)),
          position: change.position,
        }
      }
    }
  }
}

/** Moves `state` toward `change` as a first-order lag of `seconds` over `dt`. */
function follow(state: BoneState, change: BoneState, dt: number, seconds: number): void {
  const share = 1 - Math.exp(-dt / seconds)
  state.rotation.slerp(change.rotation, share)
  state.position.lerp(change.position, share)
  // Keep the average on the change's side of the sphere, so a slerp never takes the long way.
  if (state.rotation.dot(identity) < 0)
    state.rotation.set(-state.rotation.x, -state.rotation.y, -state.rotation.z, -state.rotation.w)
}
