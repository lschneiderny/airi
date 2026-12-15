import type { SkinnedMesh } from 'three'

import type { MovementFault } from '../movement/faults'
import type { MovementSource } from '../movement/measure'

import { Matrix4, Quaternion, Vector3 } from 'three'

import { FLIP_DEGREES, MovementFaultInjector, parseMovementFault } from '../movement/faults'

/** The run's own rate: `--secondary-fault` takes scored seconds and the runner steps at 60 Hz. */
const RUN_HZ = 60

/**
 * Parses `--secondary-fault`: one or more `flip:<bone>@<seconds>` or `freeze:<bone>@<from>-<to>` separated by `;`, in
 * scored seconds, into scored frames of the runner's 60 Hz clock.
 */
export function parseSecondaryFaults(text: string): MovementFault[] {
  const faults = text.split(';').map(part => parseMovementFault(part.trim(), RUN_HZ))
  if (!faults.length)
    throw new RangeError('--secondary-fault names no fault')
  return faults
}

/**
 * Writes `flip` and `freeze` faults into the run's own skeleton after physics, so the run's hair or cloth really
 * misbehaves: the report measures the faulted surface as it measures any run, and a capture records it for a textured
 * replay. `--inject-fault` writes the same faults only into the movement measure's copy, so its footage shows nothing.
 * A QA-only surface stage: only the headless runner composes it, and it reads the faults the movement measure's injector
 * accepts, a bone the rig reader swings, with the same turn and hold.
 *
 * - `flip`: on one scored frame the bone and everything under it turn `FLIP_DEGREES` through the bone's head, about an
 *   axis square to its posed body axis, by turning the bone's own rotation; the next frame's physics writes it back.
 * - `freeze`: from `from` until before `to`, the bone and every bone under it keep the rotation and position against
 *   their parents they had on `from`, so the chain follows the bone's parent rigidly.
 */
export class SecondaryFaultStage {
  readonly id = 'secondary-fault'
  private readonly targets: { fault: MovementFault, bone: number, subtree: readonly number[] }[]
  private readonly held = new Map<MovementFault, { quaternions: Quaternion[], positions: Vector3[] }>()
  /** The scored frame of the next step; the runner sets it before each step. */
  frame = Number.NEGATIVE_INFINITY

  constructor(private readonly mesh: SkinnedMesh, private readonly source: Pick<MovementSource, 'bones' | 'bodyRest' | 'chains' | 'vertices'>, faults: readonly MovementFault[], scoredFrames: number) {
    // Refuses what the movement measure could not find, as `--inject-fault` does.
    void new MovementFaultInjector(source, faults, scoredFrames)
    const { bones } = source
    this.targets = faults.map((fault) => {
      const bone = bones.findIndex(entry => entry.name === fault.bone)
      const subtree = bones.flatMap((_, i) => {
        for (let at = i; at >= 0; at = bones[at].parent) {
          if (at === bone)
            return [i]
        }
        return []
      })
      return { fault, bone, subtree }
    })
  }

  readonly run = (): void => {
    const frame = this.frame
    for (const { fault, bone, subtree } of this.targets) {
      if (fault.kind === 'flip' && fault.frame === frame)
        this.flip(bone)
      if (fault.kind === 'freeze' && frame >= fault.from && frame < fault.to)
        this.freeze(fault, frame, subtree)
    }
  }

  private flip(index: number): void {
    const { mesh } = this
    mesh.updateMatrixWorld(true)
    const bone = mesh.skeleton.bones[index]
    // The posed body axis: the bone's skinning matrix carries the body's bind Y axis into the pose.
    const rest = this.source.bodyRest.get(index)!
    const skin = new Matrix4().multiplyMatrices(bone.matrixWorld, mesh.skeleton.boneInverses[index])
    const axis = new Vector3(rest[4], rest[5], rest[6]).transformDirection(skin)
    // Square to it: across world X, or world Z when the axis lies near X, as the measure's injector turns.
    let turnAxis = new Vector3(0, axis.z, -axis.y)
    if (turnAxis.length() < 0.1)
      turnAxis = new Vector3(axis.y, -axis.x, 0)
    turnAxis.normalize()
    const turn = new Quaternion().setFromAxisAngle(turnAxis, FLIP_DEGREES * Math.PI / 180)
    const world = bone.getWorldQuaternion(new Quaternion())
    const parent = bone.parent ? bone.parent.getWorldQuaternion(new Quaternion()) : new Quaternion()
    // The bone turns about its own head, which its position against its parent keeps in place.
    bone.quaternion.copy(parent.invert().multiply(turn).multiply(world))
  }

  private freeze(fault: MovementFault, frame: number, subtree: readonly number[]): void {
    const bones = this.mesh.skeleton.bones
    let held = this.held.get(fault)
    if (!held || (fault.kind === 'freeze' && frame === fault.from)) {
      held = { quaternions: subtree.map(i => bones[i].quaternion.clone()), positions: subtree.map(i => bones[i].position.clone()) }
      this.held.set(fault, held)
      return
    }
    subtree.forEach((i, k) => {
      bones[i].quaternion.copy(held!.quaternions[k])
      bones[i].position.copy(held!.positions[k])
    })
  }
}
