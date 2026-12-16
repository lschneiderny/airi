import type { MMD } from '@moeru/three-mmd'

import type { MMDTransitionPhysics } from '../frame-pipeline'
import type { MMDSecondaryRigReport, MMDSecondaryRigTables } from './rig-reader'

import { applyHang, COLLIDER_CAPSULE, DEFAULT_HANG_DEGREES, SecondarySolver } from '@proj-airi/motion-driver-humanoid/secondary-solver'
import { Matrix4, Quaternion, Vector3 } from 'three'

import { mmdBodyRestMatrix, readMMDSecondaryRig } from './rig-reader'

export interface MMDSecondaryPhysicsOptions {
  /** The hang setting: how far gravity may bend a joint at rest, degrees. Default 8. */
  hangDegrees?: number
}

/** What the service has done since it was built. */
export interface MMDSecondaryPhysicsStats {
  updates: number
  substeps: number
  /** The largest share by which a segment's particle distance differs from its rest length, after the last update. */
  boneStretch: number
}

export interface MMDSecondaryPhysics extends MMDTransitionPhysics {
  readonly report: MMDSecondaryRigReport
  /** Puts every simulated bone at its drawn rotation on the current skeleton, and the solver at rest. */
  reset: () => void
  stats: () => MMDSecondaryPhysicsStats
}

/**
 * The secondary solver as a physics service of `@moeru/three-mmd`, in the slot Ammo fills. It reads the author's physics
 * rig once, then each update fills the solver's frame inputs from the skeleton, steps, and writes the simulated bones'
 * rotations back, parents first: each bone's rest rotation, carried by the bone its chain hangs from and turned by its
 * segment's swing. It writes rotations only.
 *
 * It simulates in the world's orientation and the model's own units, as the Ammo adapter does, so gravity is the
 * world's and a scaled model keeps its rig's sizes.
 */
export function createMMDSecondaryPhysics(mmd: MMD, options: MMDSecondaryPhysicsOptions = {}): MMDSecondaryPhysics {
  const tables = readMMDSecondaryRig(mmd.pmx)
  return new SecondaryPhysicsService(mmd, tables, options.hangDegrees ?? DEFAULT_HANG_DEGREES)
}

class SecondaryPhysicsService implements MMDSecondaryPhysics {
  readonly affectsIK = true
  /** The solver runs at most `SECONDARY_MAX_SUBSTEPS` across one update and drops the rest, so it takes the whole delta. */
  readonly boundsOwnSteps = true
  readonly report: MMDSecondaryRigReport
  private readonly solver: SecondarySolver
  private readonly anchors: number[]
  private readonly anchorMatrices: Matrix4[]
  private readonly anchorQuaternions: Quaternion[]
  /** Per particle, its slot in `anchors`, and where it rests seen from that anchor. */
  private readonly particleSlot: Int32Array
  private readonly restInAnchor: Float64Array
  /** The samples a segment carries, and for each its anchor's slot and where it rests seen from that anchor. */
  private readonly carried: Int32Array
  private readonly carriedSlot: Int32Array
  private readonly carriedInAnchor: Float64Array
  /** Per segment, its anchor's slot and its rest rotation seen from that anchor. */
  private readonly segmentSlot: Int32Array
  private readonly restFromAnchor: Quaternion[]
  /** Per collider, its bone and its offset from that bone's world transform. */
  private readonly colliderBone: Int32Array
  private readonly colliderOffset: Matrix4[]
  private readonly colliderHalf: Float64Array
  /** Bones the service holds at their drawn rotation, and that rotation. */
  private readonly drawn: { bone: number, rotation: Quaternion }[]
  /** Per segment, its simulated world rotation in the last write. */
  private readonly world: Quaternion[]
  private updates = 0
  private substeps = 0

  private readonly toSimulation = new Matrix4()
  private readonly matrix = new Matrix4()
  private readonly point = new Vector3()
  private readonly scale = new Vector3()
  private readonly rootPosition = new Vector3()
  private readonly rootQuaternion = new Quaternion()
  private readonly unit = new Vector3(1, 1, 1)
  private readonly swing = new Quaternion()
  private readonly parent = new Quaternion()
  private readonly turn = new Quaternion()

  constructor(private readonly mmd: MMD, private readonly tables: MMDSecondaryRigTables, hangDegrees: number) {
    const { rig } = tables
    const { mesh } = mmd
    const { bones, boneInverses } = mesh.skeleton
    this.report = tables.report
    applyHang(rig, tables.authorCompliance, hangDegrees)
    this.solver = new SecondarySolver(rig)

    const modelOf = (bone: number) => bone < 0 ? new Matrix4() : new Matrix4().copy(mesh.bindMatrix).invert().multiply(new Matrix4().copy(boneInverses[bone]).invert())
    const restRotation = (bone: number) => new Quaternion().setFromRotationMatrix(modelOf(bone))
    // Bone space of a model-space point: the inverse of the bone's rest transform, as the Ammo adapter computes it.
    const inBone = (bone: number) => bone < 0 ? new Matrix4() : new Matrix4().copy(boneInverses[bone]).multiply(mesh.bindMatrix)

    const segmentAnchor = Array.from(tables.segmentBone, (_bone, segment) => tables.particleAnchor[rig.segments.from[segment]])
    this.anchors = [...new Set(tables.particleAnchor)]
    const slotOf = new Map(this.anchors.map((bone, slot) => [bone, slot]))
    this.anchorMatrices = this.anchors.map(() => new Matrix4())
    this.anchorQuaternions = this.anchors.map(() => new Quaternion())
    this.particleSlot = Int32Array.from(tables.particleAnchor, bone => slotOf.get(bone)!)
    this.restInAnchor = new Float64Array(rig.particleCount * 3)
    const anchorInverse = this.anchors.map(inBone)
    for (let i = 0; i < rig.particleCount; i++) {
      this.point.fromArray(tables.restPosition, i * 3).applyMatrix4(anchorInverse[this.particleSlot[i]])
      this.point.toArray(this.restInAnchor, i * 3)
    }
    const { samples } = rig
    this.carried = Int32Array.from(samples.carrier.keys()).filter(s => samples.carrier[s] >= 0)
    this.carriedSlot = Int32Array.from(this.carried, s => this.particleSlot[rig.segments.from[samples.carrier[s]]])
    this.carriedInAnchor = new Float64Array(this.carried.length * 3)
    this.carried.forEach((s, k) => {
      this.point.fromArray(samples.rest, s * 3).applyMatrix4(anchorInverse[this.carriedSlot[k]]).toArray(this.carriedInAnchor, k * 3)
    })
    this.segmentSlot = Int32Array.from(segmentAnchor, bone => slotOf.get(bone)!)
    this.restFromAnchor = Array.from(tables.segmentBone, (bone, segment) => restRotation(segmentAnchor[segment]).invert().multiply(restRotation(bone)))
    this.world = Array.from(tables.segmentBone, () => new Quaternion())

    this.colliderBone = Int32Array.from(tables.colliderBody, body => mmd.pmx.rigidBodies[body].boneIndex)
    this.colliderOffset = Array.from(tables.colliderBody, (body, collider) => inBone(this.colliderBone[collider]).multiply(mmdBodyRestMatrix(mmd.pmx.rigidBodies[body])))
    this.colliderHalf = Float64Array.from(tables.colliderBody, (body, collider) => rig.colliders.kind[collider] === COLLIDER_CAPSULE ? mmd.pmx.rigidBodies[body].shapeSize[1] / 2 : 0)
    this.drawn = Array.from(tables.drawnBones, bone => ({ bone, rotation: bones[bone].quaternion.clone() }))
  }

  /** Nothing in the fork draws a physics helper; Bullet's colliders view has no counterpart here yet. */
  createHelper<T>(): T {
    throw new Error('The secondary solver draws no physics helper')
  }

  setGravity(gravity: Vector3): void {
    this.solver.setGravity(gravity.x, gravity.y, gravity.z)
  }

  /** Puts every simulated bone at its drawn rotation on the current skeleton and clears the velocities and the carry. */
  reset(): void {
    this.read()
    this.solver.reset()
    this.write()
  }

  /**
   * Carries the simulation through a rigid move of the mesh. It simulates in world orientation and position with the
   * mesh's scale taken out about the mesh's own origin, so when the mesh moves with everything else, the same transform
   * moves the simulation. A scale in `transform` is ignored: a relocation is rigid.
   */
  relocate(transform: Matrix4): void {
    transform.decompose(this.point, this.turn, this.scale)
    this.solver.relocate([this.turn.x, this.turn.y, this.turn.z, this.turn.w], [this.point.x, this.point.y, this.point.z])
  }

  update(delta: number): void {
    this.read()
    this.substeps += this.solver.step(delta)
    this.updates++
    this.write()
  }

  stats(): MMDSecondaryPhysicsStats {
    return { updates: this.updates, substeps: this.substeps, boneStretch: this.solver.boneStretch() }
  }

  /** Fills the solver's frame inputs from the skeleton. */
  private read(): void {
    const { mesh } = this.mmd
    const { bones } = mesh.skeleton
    const { solver, point } = this
    mesh.updateMatrixWorld(true)
    mesh.matrixWorld.decompose(this.rootPosition, this.rootQuaternion, this.scale)
    this.toSimulation.compose(this.rootPosition, this.rootQuaternion, this.unit).multiply(this.matrix.copy(mesh.matrixWorld).invert())
    this.anchors.forEach((bone, slot) => {
      const matrix = this.anchorMatrices[slot].copy(this.toSimulation).multiply(bone >= 0 ? bones[bone].matrixWorld : mesh.matrixWorld)
      matrix.decompose(point, this.anchorQuaternions[slot], this.scale)
    })
    for (let i = 0; i < this.particleSlot.length; i++)
      point.fromArray(this.restInAnchor, i * 3).applyMatrix4(this.anchorMatrices[this.particleSlot[i]]).toArray(solver.basePosition, i * 3)
    for (let k = 0; k < this.carried.length; k++)
      point.fromArray(this.carriedInAnchor, k * 3).applyMatrix4(this.anchorMatrices[this.carriedSlot[k]]).toArray(solver.sampleBase, this.carried[k] * 3)
    for (let c = 0; c < this.colliderBone.length; c++) {
      const matrix = this.matrix.copy(this.toSimulation).multiply(bones[this.colliderBone[c]].matrixWorld).multiply(this.colliderOffset[c])
      const half = this.colliderHalf[c]
      if (half > 0) {
        point.set(0, half, 0).applyMatrix4(matrix).toArray(solver.colliderA, c * 3)
        point.set(0, -half, 0).applyMatrix4(matrix).toArray(solver.colliderB, c * 3)
      }
      else {
        matrix.decompose(point, this.swing, this.scale)
        point.toArray(solver.colliderA, c * 3)
        point.toArray(solver.colliderB, c * 3)
        this.swing.toArray(solver.colliderQuaternion, c * 4)
      }
    }
  }

  /** Writes each simulated bone's rotation, parents first, and holds the drawn bones at their drawn rotation. */
  private write(): void {
    const { bones } = this.mmd.mesh.skeleton
    const { segments } = this.tables.rig
    for (let s = 0; s < segments.count; s++) {
      const anchor = this.anchorQuaternions[this.segmentSlot[s]]
      // Simulated world rotation: the swing, times the rest rotation carried by the anchor.
      const world = this.world[s].copy(anchor).multiply(this.restFromAnchor[s]).premultiply(this.swing.fromArray(this.solver.swing, s * 4))
      const parent = segments.parent[s]
      // A root segment's parent is its anchor, which the skeleton placed.
      this.parent.copy(parent >= 0 ? this.world[parent] : anchor).invert()
      bones[this.tables.segmentBone[s]].quaternion.multiplyQuaternions(this.parent, world).normalize()
    }
    for (const { bone, rotation } of this.drawn)
      bones[bone].quaternion.copy(rotation)
  }
}
