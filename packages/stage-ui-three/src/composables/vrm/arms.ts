import type { VRMSpringBoneManager } from '@pixiv/three-vrm'
import type { VRMCore, VRMHumanBoneName } from '@pixiv/three-vrm-core'
import type { BodyMeshSource, BodyModel, BodyModelSummary } from '@proj-airi/motion-driver-humanoid/body-model'
import type { LibraryBodyVolume } from '@proj-airi/motion-driver-humanoid/library'
import type { BodyBone, BodyCollider } from '@proj-airi/motion-driver-humanoid/performance'
import type { Vec3 } from '@proj-airi/motion-driver-humanoid/types'
import type { LibraryBone, Vec3 as LibraryVec3 } from '@proj-airi/motion-library'
import type { SkinnedMesh } from 'three'

import { VRMSpringBoneColliderShapeCapsule, VRMSpringBoneColliderShapeSphere } from '@pixiv/three-vrm'
import { armTestCapsules, armTestSamples, buildBodyModel, summariseBodyModel } from '@proj-airi/motion-driver-humanoid/body-model'
import { colliderDistance } from '@proj-airi/motion-driver-humanoid/performance'
import { Euler, Matrix4, Object3D, Quaternion, Vector3 } from 'three'

import { facingFlip } from './library'

type Side = 'left' | 'right'
const SIDES = ['left', 'right'] as const

/** The spring bones the arm test reads: which bones the springs move, their hit radii, and the author's colliders. */
export type VRMArmSprings = Pick<VRMSpringBoneManager, 'joints' | 'colliders'>

/**
 * What the VRM arm test measures on the final skeleton, in the model's own units (`vrm.scene`'s frame, metres for a
 * plain import), with the fields of the MMD stage's `arms` snapshot so the same gate and readings apply. Where the VRM
 * cannot give a reading it is null, never 0.
 */
export interface VRMArmsMeasurement {
  /** 1 minus the larger arm ownership: 1 under Natural, 0 while the animation clip owns the arms. */
  weight: number
  owned: { leftArm: number, rightArm: number, leftFingers: number, rightFingers: number }
  /** Deepest arm capsule-radius overlap of a hard volume of the body model (hips to chest and the thighs) per side. The gate: 0. */
  penetration: Record<Side, number>
  /** Deepest arm centerline overlap of a spring joint that hangs from the trunk per side; information only. Null without one. */
  clothContact: Record<Side, number> | null
  /** The upper-arm hang below horizontal the rig rests at, degrees. */
  hangDeg: number
  handBelowHip: boolean
  /** Deepest arm overlap of the author's spring colliders on the head or neck per side; null without any. */
  headPenetration: Record<Side, number> | null
  /** No corrector poses VRM arms: always null. */
  correctionDeg: null
  bodyModel: BodyModelSummary & { armCollisions: null }
}

const RAW_BONES = ['hips', 'spine', 'chest', 'upperChest', 'neck', 'head', 'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand', 'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot'] as const satisfies readonly VRMHumanBoneName[]
type RawBone = typeof RAW_BONES[number]

/** A body-model volume or a head collider posed on a raw bone: its shape, and the fixed transform from the bone's frame to its own. */
interface PosedVolume {
  readonly body: BodyCollider
  readonly node: Object3D
  readonly offset: Matrix4
  /** Its bounding radius, so most samples skip the exact test. */
  readonly reach: number
}

/** The model frame of the body model: +X her left, +Y up, +Z forward. A VRM 0.x faces -Z, so its X and Z turn over. */
function modelFrame(vrm: VRMCore): Matrix4 {
  return facingFlip(vrm) ? new Matrix4().makeRotationY(Math.PI) : new Matrix4()
}

/** The skinned meshes, the skeleton they share, each bone's bind matrix and the raw humanoid nodes, read once. */
interface VRMBindData {
  readonly meshes: readonly SkinnedMesh[]
  readonly bones: readonly Object3D[]
  /** Each bone's world matrix at bind, in the space its meshes were bound in, which is `vrm.scene`'s frame as loaded. */
  readonly bind: readonly Matrix4[]
  readonly index: ReadonlyMap<Object3D, number>
  readonly raw: Partial<Record<RawBone, Object3D>>
}

function readBindData(vrm: VRMCore): VRMBindData {
  const meshes: SkinnedMesh[] = []
  vrm.scene.traverse((object) => {
    if ((object as SkinnedMesh).isSkinnedMesh)
      meshes.push(object as SkinnedMesh)
  })
  const bones: Object3D[] = []
  const bind: Matrix4[] = []
  const index = new Map<Object3D, number>()
  for (const mesh of meshes) {
    mesh.skeleton.bones.forEach((bone, at) => {
      if (index.has(bone))
        return
      index.set(bone, bones.length)
      bones.push(bone)
      bind.push(mesh.skeleton.boneInverses[at].clone().invert())
    })
  }
  const raw: Partial<Record<RawBone, Object3D>> = {}
  // A humanoid bone that skins nothing is in no skeleton: take its rest place in the scene, which is where the meshes
  // were bound, since the loader binds with the scene at its origin.
  vrm.humanoid.resetRawPose()
  vrm.scene.updateMatrixWorld(true)
  const toScene = vrm.scene.matrixWorld.clone().invert()
  for (const name of RAW_BONES) {
    const node = vrm.humanoid.getRawBoneNode(name)
    if (!node)
      continue
    raw[name] = node
    if (!index.has(node)) {
      index.set(node, bones.length)
      bones.push(node)
      bind.push(toScene.clone().multiply(node.matrixWorld))
    }
  }
  return { meshes, bones, bind, index, raw }
}

/** Whether `node` hangs from one of `roots` before it meets one of `stops`, itself included. */
function hangsFrom(node: Object3D | null, roots: readonly Object3D[], stops: readonly Object3D[]): boolean {
  for (let at = node; at; at = at.parent) {
    if (stops.includes(at))
      return false
    if (roots.includes(at))
      return true
  }
  return false
}

/**
 * Reads a VRM's skinned meshes, its humanoid and its spring bones into the renderer-neutral source of the body model, or
 * null when the rig lacks a bone the model needs (hips, a spine, neck, head, or an arm with an elbow and a wrist). Every
 * skinned mesh of the model counts, the body and its clothing alike, as the MMD adapter reads its one mesh. A spring
 * joint's bone is simulated; three-vrm springs have no joint limits, so its mobility is unbounded, and it collides with
 * an arm when one of its collider groups holds a collider on an arm.
 */
export function buildVRMBodyMeshSource(vrm: VRMCore, springs: VRMArmSprings | null, data: VRMBindData = readBindData(vrm)): BodyMeshSource | null {
  const { meshes, bones, bind, index, raw } = data
  const at = (name: RawBone): number | null => {
    const node = raw[name]
    return node ? index.get(node) ?? null : null
  }
  const arm = (side: Side) => {
    const upper = at(`${side}UpperArm`)
    const lower = at(`${side}LowerArm`)
    const hand = at(`${side}Hand`)
    return upper === null || lower === null || hand === null ? null : { clavicle: at(`${side}Shoulder`), upper, lower, hand }
  }
  const leg = (side: Side) => {
    const upper = at(`${side}UpperLeg`)
    const lower = at(`${side}LowerLeg`)
    const foot = at(`${side}Foot`)
    return upper === null || lower === null || foot === null ? null : { upper, lower, foot }
  }
  const hips = at('hips')
  const neck = at('neck')
  const head = at('head')
  const spine = (['spine', 'chest', 'upperChest'] as const).flatMap(name => at(name) ?? [])
  const left = arm('left')
  const right = arm('right')
  if (hips === null || neck === null || head === null || !left || !right || spine.length === 0)
    return null
  const leftLeg = leg('left')
  const rightLeg = leg('right')

  const frame = modelFrame(vrm)
  let count = 0
  let corners = 0
  for (const mesh of meshes) {
    count += mesh.geometry.getAttribute('position').count
    corners += mesh.geometry.index?.count ?? mesh.geometry.getAttribute('position').count
  }
  const positions = new Float32Array(count * 3)
  const skinIndices = new Uint32Array(count * 4)
  const skinWeights = new Float32Array(count * 4)
  const triangles = new Uint32Array(corners)
  const point = new Vector3()
  const toModel = new Matrix4()
  let base = 0
  let corner = 0
  for (const mesh of meshes) {
    const position = mesh.geometry.getAttribute('position')
    const skinIndex = mesh.geometry.getAttribute('skinIndex')
    const skinWeight = mesh.geometry.getAttribute('skinWeight')
    toModel.multiplyMatrices(frame, mesh.bindMatrix)
    const global = mesh.skeleton.bones.map(bone => index.get(bone)!)
    for (let vertex = 0; vertex < position.count; vertex++) {
      point.fromBufferAttribute(position, vertex).applyMatrix4(toModel)
      positions[(base + vertex) * 3] = point.x
      positions[(base + vertex) * 3 + 1] = point.y
      positions[(base + vertex) * 3 + 2] = point.z
      for (let k = 0; k < 4; k++) {
        skinIndices[(base + vertex) * 4 + k] = skinIndex ? global[skinIndex.getComponent(vertex, k)] ?? 0 : 0
        skinWeights[(base + vertex) * 4 + k] = skinWeight ? skinWeight.getComponent(vertex, k) : 0
      }
    }
    const order = mesh.geometry.index
    const length = order?.count ?? position.count
    for (let k = 0; k < length; k++)
      triangles[corner++] = base + (order ? order.getX(k) : k)
    base += position.count
  }

  const armNodes = [raw.leftUpperArm, raw.rightUpperArm].flatMap(node => node ?? [])
  const simulated = new Map<number, boolean>()
  for (const joint of springs?.joints ?? []) {
    const bone = index.get(joint.bone)
    if (bone === undefined)
      continue
    const onArm = joint.colliderGroups.some(group => group.colliders.some(collider => hangsFrom(collider, armNodes, [])))
    simulated.set(bone, (simulated.get(bone) ?? false) || onArm)
  }
  const at3 = new Vector3()
  return {
    positions,
    skinIndices,
    skinWeights,
    triangles: triangles.subarray(0, corner - corner % 3),
    bones: bones.map((bone, k) => {
      at3.setFromMatrixPosition(bind[k]).applyMatrix4(frame)
      let parent = -1
      for (let up = bone.parent; up; up = up.parent) {
        const found = index.get(up)
        if (found !== undefined) {
          parent = found
          break
        }
      }
      return { parent, position: { x: at3.x, y: at3.y, z: at3.z } }
    }),
    canonical: { hips, spine, neck, head, arms: { left, right }, legs: leftLeg && rightLeg ? { left: leftLeg, right: rightLeg } : null },
    simulated: [...simulated.entries()].sort((a, b) => a[0] - b[0]).map(([bone, collidesWithArm]) => ({ bone, mobility: Infinity, collidesWithArm })),
  }
}

function boundingRadius(collider: BodyCollider): number {
  switch (collider.shape) {
    case 'sphere':
      return collider.radius
    case 'capsule':
      return collider.radius + collider.length / 2
    case 'box':
      return Math.hypot(collider.halfSize.x, collider.halfSize.y, collider.halfSize.z)
  }
}

const SPINE_BONES: readonly BodyBone[] = ['spine0', 'spine1', 'spine2', 'spine3']

/**
 * Measures how far the arms of a VRM's final skeleton pass into her body, as the MMD stage measures its own (issue 495):
 * the shared arm test capsules from the raw shoulder, elbow and wrist bones against the hard volumes of the body model
 * built from her bind-pose meshes, each posed on the raw bone it follows. Her head is measured separately against the
 * author's spring colliders on the head and neck, and the spring joints that hang from her trunk stand in for cloth,
 * which is only reported. Everything is read in `vrm.scene`'s frame, which carries her travel root, so where she
 * stands and which way she faces do not change a reading.
 *
 * The body model is built once, by `libraryBody` when `VRMMotion` loads the model, or else on the first measurement; the
 * measurement itself runs only when a host publishes diagnostics.
 */
export class VRMArms {
  private model: { volumes: readonly PosedVolume[], summary: BodyModelSummary } | null | undefined
  /** The author's head and neck colliders: each segment's ends in the collider's space and its radius in world units. */
  private readonly head: readonly { node: Object3D, from: Vector3, to: Vector3, radius: number }[]
  /** Each cloth joint's bone, its tail in the bone's space, and its hit radius in world units, as three-vrm collides it. */
  private readonly cloth: readonly { node: Object3D, tail: Vector3, radius: number }[]
  private readonly data: VRMBindData
  private readonly toScene = new Matrix4()
  private readonly world = new Matrix4()
  private readonly local = new Vector3()
  private readonly normal: Vec3 = { x: 0, y: 0, z: 0 }
  /** The nodes a measurement reads, set on the first one: raw bones, volume bones, head colliders and cloth joints. */
  private reads: readonly Object3D[] | null = null
  /** Scratch for `refresh`, kept so a measurement allocates no list. */
  private readonly order: Object3D[] = []
  private readonly path: Object3D[] = []
  private readonly seen = new Set<Object3D>()

  /** `springs` are the model's spring bones, or null without them. Call while the model stands in its rest pose. */
  constructor(private readonly vrm: VRMCore, private readonly springs: VRMArmSprings | null) {
    this.data = readBindData(vrm)
    const { raw } = this.data
    const headNodes = [raw.head, raw.neck].flatMap(node => node ?? [])
    const trunk = [raw.hips, raw.spine, raw.chest, raw.upperChest].flatMap(node => node ?? [])
    const stops = [raw.head, raw.neck, raw.leftShoulder, raw.rightShoulder, raw.leftUpperArm, raw.rightUpperArm].flatMap(node => node ?? [])
    // three-vrm places a collider's ends through its matrix and keeps its radius in world units, so a scaled bone moves
    // the ends but not the radius.
    this.head = [...springs?.colliders ?? []].flatMap((collider) => {
      const shape = collider.shape
      if (!collider.parent || !headNodes.includes(collider.parent))
        return []
      if (shape instanceof VRMSpringBoneColliderShapeSphere && !shape.inside)
        return [{ node: collider, from: shape.offset, to: shape.offset, radius: shape.radius }]
      if (shape instanceof VRMSpringBoneColliderShapeCapsule && !shape.inside)
        return [{ node: collider, from: shape.offset, to: shape.tail, radius: shape.radius }]
      return []
    })
    this.cloth = [...springs?.joints ?? []].flatMap(joint => joint.settings.hitRadius > 0 && hangsFrom(joint.bone, trunk, stops) ? [{ node: joint.bone, tail: joint.initialLocalChildPosition, radius: joint.settings.hitRadius }] : [])
  }

  /** The body model's hard volumes posed on the raw bones, built on the first call; null when the rig lacks a bone it needs. */
  private volumes(): { volumes: readonly PosedVolume[], summary: BodyModelSummary } | null {
    if (this.model === undefined)
      this.build()
    return this.model!
  }

  /** Builds the body model and keeps only its posed volumes and summary, so the mesh copies it reads are not retained. */
  private build(): { model: BodyModel, source: BodyMeshSource } | null {
    const source = buildVRMBodyMeshSource(this.vrm, this.springs, this.data)
    const model = source && buildBodyModel(source)
    this.model = source && model ? { volumes: this.pose(model, source), summary: summariseBodyModel(model) } : null
    return source && model ? { model, source } : null
  }

  /**
   * The body model's hard volumes on the library rig whose rest joints are `joints` (`readVRMLibraryRest`), for the rig
   * solver to keep her arms clear of (`LibraryRigRest.body`). Builds the body model, so call it once, when the
   * model loads. Empty when the model gives no body.
   */
  libraryBody(joints: Readonly<Partial<Record<LibraryBone, LibraryVec3>>>): LibraryBodyVolume[] {
    const built = this.build()
    if (!built)
      return []
    const { model, source } = built
    const names = new Map<number, LibraryBone>()
    for (const name of RAW_BONES) {
      const node = this.data.raw[name]
      const index = node && this.data.index.get(node)
      if (index !== undefined && index !== null)
        names.set(index, name)
    }
    const canonical = (bone: BodyBone): number => bone === 'hips' || bone === 'neck' || bone === 'head'
      ? source.canonical[bone]
      : source.canonical.spine[Math.min(SPINE_BONES.indexOf(bone), source.canonical.spine.length - 1)]
    const rotation = new Quaternion()
    return model.volumes.flatMap((volume) => {
      const follows = volume.leg && source.canonical.legs ? source.canonical.legs[volume.leg.side][volume.leg.segment === 'thigh' ? 'upper' : 'lower'] : canonical(volume.bone)
      const bone = names.get(follows)
      const rest = bone && joints[bone]
      if (!bone || !rest)
        return []
      const anchor = source.bones[canonical(volume.bone)].position
      rotation.setFromEuler(new Euler(volume.rotation.pitch, volume.rotation.yaw, volume.rotation.roll, 'YXZ'))
      // The body model's frame and the library's share axes: +X her left, +Y up, +Z forward, at the model's origin.
      const offset: LibraryVec3 = [anchor.x + volume.centre.x - rest[0], anchor.y + volume.centre.y - rest[1], anchor.z + volume.centre.z - rest[2]]
      return [{ bone, offset, rotation: [rotation.x, rotation.y, rotation.z, rotation.w], shape: volume, reach: boundingRadius(volume) }]
    })
  }

  /**
   * Each volume's transform from the frame of the raw bone it follows: its canonical bone's, or the thigh's or shin's for
   * a leg volume. The volume sits at its canonical bone's bind place plus its centre, turned by its rotation, in the model
   * frame; the bind matrices hold the bone frames in the loaded scene's.
   */
  private pose(model: BodyModel, source: BodyMeshSource): PosedVolume[] {
    const { bones, bind } = this.data
    const frame = modelFrame(this.vrm)
    const canonical = (bone: BodyBone): number => bone === 'hips' || bone === 'neck' || bone === 'head'
      ? source.canonical[bone]
      : source.canonical.spine[Math.min(SPINE_BONES.indexOf(bone), source.canonical.spine.length - 1)]
    const rotation = new Quaternion()
    return model.volumes.map((volume) => {
      const follows = volume.leg && source.canonical.legs ? source.canonical.legs[volume.leg.side][volume.leg.segment === 'thigh' ? 'upper' : 'lower'] : canonical(volume.bone)
      const anchor = source.bones[canonical(volume.bone)].position
      rotation.setFromEuler(new Euler(volume.rotation.pitch, volume.rotation.yaw, volume.rotation.roll, 'YXZ'))
      const transform = new Matrix4().compose(new Vector3(anchor.x + volume.centre.x, anchor.y + volume.centre.y, anchor.z + volume.centre.z), rotation, new Vector3(1, 1, 1))
      // The model frame turns half a turn for a VRM 0.x; it is its own inverse.
      const offset = bind[follows].clone().invert().multiply(frame).multiply(transform)
      return { body: { ...volume, centre: { x: 0, y: 0, z: 0 }, rotation: { yaw: 0, pitch: 0, roll: 0 } }, node: bones[follows], offset, reach: boundingRadius(volume) }
    })
  }

  /**
   * Measures the skeleton as last drawn: call after `vrm.update`, or between frames. `animation` says the idle clip owns
   * the arms; `hangRad` is the hang the rig rests its arms at, radians out from straight down. Null when the model gives
   * no body to measure against: a rig without a bone the body model needs, or meshes that give it no hard volume. A
   * missing body never reads as a clear arm.
   */
  measure(options: { animation: boolean, hangRad: number }): VRMArmsMeasurement | null {
    const model = this.volumes()
    if (!model || model.volumes.length === 0)
      return null
    const { raw } = this.data
    this.reads ??= [...new Set([...Object.values(raw).flatMap(node => node ?? []), ...model.volumes.map(volume => volume.node), ...this.head.map(collider => collider.node), ...this.cloth.map(joint => joint.node)])]
    this.refresh(this.reads)
    this.toScene.copy(this.vrm.scene.matrixWorld).invert()
    const position = (node: Object3D | undefined): Vector3 | null => node ? new Vector3().setFromMatrixPosition(node.matrixWorld).applyMatrix4(this.toScene) : null
    const hips = position(raw.hips)
    const penetration = { left: 0, right: 0 }
    const headPenetration = { left: 0, right: 0 }
    const clothContact = { left: 0, right: 0 }
    let handsBelow = hips !== null
    for (const side of SIDES) {
      const upper = position(raw[`${side}UpperArm`])
      const elbow = position(raw[`${side}LowerArm`])
      const wrist = position(raw[`${side}Hand`])
      if (!wrist || !hips || wrist.y >= hips.y)
        handsBelow = false
      if (!upper || !elbow || !wrist)
        continue
      const samples = armTestSamples(armTestCapsules(upper, elbow, wrist))
      penetration[side] = this.deepest(samples, model.volumes)
      headPenetration[side] = this.deepestHead(samples)
      // three-vrm collides a spring at its posed tail with a radius in world units; the scene frame rescales it.
      const sceneScale = new Vector3().setFromMatrixScale(this.toScene).x
      clothContact[side] = this.cloth.reduce((depth, { node, tail, radius }) => {
        const centre = tail.clone().applyMatrix4(node.matrixWorld).applyMatrix4(this.toScene)
        return samples.reduce((deepest, { point }) => Math.max(deepest, radius * sceneScale - centre.distanceTo(this.local.set(point.x, point.y, point.z))), depth)
      }, 0)
    }
    const owned = options.animation ? 1 : 0
    return {
      weight: 1 - owned,
      owned: { leftArm: owned, rightArm: owned, leftFingers: owned, rightFingers: owned },
      penetration,
      clothContact: this.cloth.length > 0 ? clothContact : null,
      hangDeg: 90 - options.hangRad * 180 / Math.PI,
      handBelowHip: handsBelow,
      headPenetration: this.head.length > 0 ? headPenetration : null,
      correctionDeg: null,
      bodyModel: { ...model.summary, armCollisions: null },
    }
  }

  /**
   * Brings the world matrices of `reads` up to date as `vrm.scene.updateMatrixWorld(true)` leaves them: `vrm.scene` and
   * each node on the way from it to a read node, parents first, each recomputed from its own transform by the step that
   * traversal takes on every node. The ways are walked on every call, so a new pose, a moved root or ancestor, a spring,
   * a constraint, a clip, a hand-set matrix or a node moved to another parent is always read as it now stands. Nodes
   * above `vrm.scene`, and a node outside it, are left as they are, as that traversal leaves them. When the scene or a
   * node on the way has its own `updateMatrixWorld`, the whole traversal runs instead, so that update still runs. Nodes
   * no measurement reads, such as the meshes, hair and fingers, keep their matrices until the next whole-scene update of
   * the frame.
   */
  private refresh(reads: readonly Object3D[]): void {
    const scene = this.vrm.scene
    const { order, path, seen } = this
    order.length = 0
    seen.clear()
    order.push(scene)
    seen.add(scene)
    for (const node of reads) {
      path.length = 0
      let at: Object3D | null = node
      while (at && !seen.has(at)) {
        path.push(at)
        at = at.parent
      }
      if (!at)
        continue
      for (let k = path.length - 1; k >= 0; k--) {
        seen.add(path[k])
        order.push(path[k])
      }
    }
    for (const node of order) {
      if (node.updateMatrixWorld !== Object3D.prototype.updateMatrixWorld) {
        scene.updateMatrixWorld(true)
        return
      }
    }
    // The base step, not a subclass's own `updateWorldMatrix`: the traversal calls only `updateMatrixWorld`.
    for (const node of order)
      Object3D.prototype.updateWorldMatrix.call(node, false, false, true)
  }

  /** Deepest overlap of any sample's sphere with a head collider, in the scene frame, 0 when clear. */
  private deepestHead(samples: readonly { point: Vec3, radius: number }[]): number {
    const sceneScale = new Vector3().setFromMatrixScale(this.toScene).x
    const from = new Vector3()
    const to = new Vector3()
    const closest = new Vector3()
    let depth = 0
    for (const collider of this.head) {
      this.world.multiplyMatrices(this.toScene, collider.node.matrixWorld)
      from.copy(collider.from).applyMatrix4(this.world)
      to.copy(collider.to).applyMatrix4(this.world)
      const axis = to.clone().sub(from)
      const lengthSq = axis.lengthSq()
      for (const { point, radius } of samples) {
        this.local.set(point.x, point.y, point.z)
        const t = lengthSq > 0 ? Math.min(1, Math.max(0, this.local.clone().sub(from).dot(axis) / lengthSq)) : 0
        closest.copy(from).addScaledVector(axis, t)
        depth = Math.max(depth, collider.radius * sceneScale + radius - this.local.distanceTo(closest))
      }
    }
    return depth
  }

  /** Deepest overlap of any sample's sphere with any volume, 0 when clear. */
  private deepest(samples: readonly { point: Vec3, radius: number }[], volumes: readonly PosedVolume[]): number {
    let depth = 0
    const centre = new Vector3()
    for (const volume of volumes) {
      this.world.multiplyMatrices(this.toScene, volume.node.matrixWorld).multiply(volume.offset)
      centre.setFromMatrixPosition(this.world)
      const scale = new Vector3().setFromMatrixScale(this.world).x
      let inverse: Matrix4 | null = null
      for (const { point, radius } of samples) {
        this.local.set(point.x, point.y, point.z)
        if (this.local.distanceTo(centre) > volume.reach * scale + radius)
          continue
        inverse ??= this.world.clone().invert()
        // In the volume's own frame a scaled bone scales the sample's radius with it.
        depth = Math.max(depth, radius - colliderDistance(volume.body, this.local.applyMatrix4(inverse), this.normal) * scale)
      }
    }
    return depth
  }
}
