import type { VRM } from '@pixiv/three-vrm'
import type { LibraryRig, RigPose } from '@proj-airi/motion-driver-humanoid/library'
import type { Foot, LibraryBone, Quat, Vec3 } from '@proj-airi/motion-library'
import type { Object3D, SkinnedMesh } from 'three'

import { buildLibraryRig } from '@proj-airi/motion-driver-humanoid/library'
import { loadHeadlessMMD } from '@proj-airi/qa-tools/t2-3d/runner/loader'
import { MMDBodyPose } from '@proj-airi/stage-ui-mmd/composables/mmd/body/pose'
import { MMDFramePipeline } from '@proj-airi/stage-ui-mmd/composables/mmd/frame-pipeline'
import { createMMDLibraryStage, readMMDLibraryRest } from '@proj-airi/stage-ui-mmd/composables/mmd/library'
import { readMMDRigProfile } from '@proj-airi/stage-ui-mmd/composables/mmd/rig'
import { applyVRMLibraryPose, readVRMLibraryRest } from '@proj-airi/stage-ui-three/composables/vrm/library'
import { AnimationMixer, Mesh, Quaternion, Vector3 } from 'three'

import { loadHeadlessVRM } from './vrm-loader'

/** One rendered body of the trial: it takes a rig pose, runs its own format's frame, and reports its final bones. */
export interface TrialBody {
  readonly format: 'mmd' | 'vrm'
  readonly assetSha256: string
  readonly rig: LibraryRig
  /** Writes the pose and runs the format's frame: MMD's pipeline with grants and physics, VRM's update with constraints and springs. */
  step: (pose: RigPose, dt: number) => void
  /** The final ankle of each foot after the format's frame: position and rotation from rest, in library axes and model units. */
  ankle: (foot: Foot) => { position: Vec3, turn: Quat }
  /** A mapped bone's final world position after the format's frame, in library axes and model units; null when unmapped. */
  joint: (bone: LibraryBone) => Vec3 | null
  /** Every skinned vertex in library axes and model units, and the triangle index over them. */
  mesh: () => { vertices: Float32Array, triangles: Uint32Array }
  /** Vertices of the bind pose, for framing. */
  bind: Float32Array
  /** Bone transforms, rounded, for a replay digest. */
  digest: () => string
  dispose: () => void
}

const scratch = new Vector3()
const turn = new Quaternion()

function toLibrary(flip: boolean, v: Vector3): Vec3 {
  return flip ? [-v.x, v.y, -v.z] : [v.x, v.y, v.z]
}

function toLibraryQuat(flip: boolean, q: Quaternion): Quat {
  return flip ? [-q.x, q.y, -q.z, q.w] : [q.x, q.y, q.z, q.w]
}

/** Skins every mesh under `root` on the CPU into one vertex array in library axes, and concatenates their triangles. */
function collectMeshes(root: Object3D): Mesh[] {
  const meshes: Mesh[] = []
  root.traverse((node) => {
    if (node instanceof Mesh && node.visible && node.geometry.attributes.position)
      meshes.push(node)
  })
  return meshes
}

function skinAll(meshes: readonly Mesh[], flip: boolean): { vertices: Float32Array, triangles: Uint32Array } {
  let count = 0
  let indexCount = 0
  for (const mesh of meshes) {
    count += mesh.geometry.attributes.position.count
    indexCount += mesh.geometry.index ? mesh.geometry.index.count : mesh.geometry.attributes.position.count
  }
  const vertices = new Float32Array(count * 3)
  const triangles = new Uint32Array(indexCount)
  let offset = 0
  let at = 0
  for (const mesh of meshes) {
    const position = mesh.geometry.attributes.position
    const skinned = (mesh as SkinnedMesh).isSkinnedMesh ? mesh as SkinnedMesh : null
    skinned?.skeleton.update()
    for (let index = 0; index < position.count; index++) {
      scratch.fromBufferAttribute(position, index)
      skinned?.applyBoneTransform(index, scratch)
      scratch.applyMatrix4(mesh.matrixWorld)
      const [x, y, z] = toLibrary(flip, scratch)
      vertices[(offset + index) * 3] = x
      vertices[(offset + index) * 3 + 1] = y
      vertices[(offset + index) * 3 + 2] = z
    }
    const source = mesh.geometry.index
    const length = source ? source.count : position.count
    for (let index = 0; index < length; index++)
      triangles[at + index] = offset + (source ? source.getX(index) : index)
    at += length
    offset += position.count
  }
  return { vertices, triangles }
}

function round(value: number): string {
  return (Math.round(value * 1e5) / 1e5).toString()
}

export async function loadMMDBody(path: string): Promise<TrialBody> {
  const loaded = await loadHeadlessMMD(path)
  const { mmd } = loaded
  const profile = readMMDRigProfile(mmd.pmx)
  const pose = new MMDBodyPose(mmd, profile)
  const flip = pose.forward.z < 0
  const rig = buildLibraryRig(readMMDLibraryRest(pose))
  const library = createMMDLibraryStage(pose, rig)
  const mixer = new AnimationMixer(mmd.mesh)
  const pipeline = new MMDFramePipeline({ mmd, mixer, poseStages: [library.stage] })
  const ankles = { left: pose.bone(profile.bones.leftFoot)!, right: pose.bone(profile.bones.rightFoot)! }
  const meshes = [mmd.mesh as Mesh]
  mmd.mesh.updateMatrixWorld(true)
  const bind = skinAll(meshes, flip).vertices
  return {
    format: 'mmd',
    assetSha256: loaded.assetSha256,
    rig,
    step(rigPose, dt) {
      library.set(rigPose)
      pipeline.step(dt)
      mmd.mesh.updateMatrixWorld(true)
    },
    ankle(foot) {
      const bone = ankles[foot]
      bone.getWorldPosition(scratch)
      bone.getWorldQuaternion(turn)
      // PMX bones rest at the identity, so the world rotation is the turn from rest.
      return { position: toLibrary(flip, scratch), turn: toLibraryQuat(flip, turn) }
    },
    joint(bone) {
      const node = pose.bone(profile.bones[bone])
      return node ? toLibrary(flip, node.getWorldPosition(scratch)) : null
    },
    mesh: () => skinAll(meshes, flip),
    bind,
    digest: () => mmd.mesh.skeleton.bones.map(bone => [bone.position.x, bone.position.y, bone.position.z, bone.quaternion.x, bone.quaternion.y, bone.quaternion.z, bone.quaternion.w].map(round).join(',')).join(';'),
    dispose: () => {
      library.release()
      pipeline.dispose()
      loaded.dispose()
    },
  }
}

export async function loadVRMBody(path: string): Promise<TrialBody> {
  const { vrm, assetSha256 } = await loadHeadlessVRM(path)
  const flip = vrm.meta?.metaVersion === '0'
  const rig = buildLibraryRig(readVRMLibraryRest(vrm as VRM))
  vrm.update(0)
  vrm.scene.updateMatrixWorld(true)
  const ankles = { left: vrm.humanoid.getRawBoneNode('leftFoot')!, right: vrm.humanoid.getRawBoneNode('rightFoot')! }
  const restTurn = { left: ankles.left.getWorldQuaternion(new Quaternion()).invert(), right: ankles.right.getWorldQuaternion(new Quaternion()).invert() }
  const meshes = collectMeshes(vrm.scene)
  const bind = skinAll(meshes, flip).vertices
  // Spring bones settle from the bind pose before the scene starts, as they do after a model loads in the app.
  vrm.springBoneManager?.setInitState()
  return {
    format: 'vrm',
    assetSha256,
    rig,
    step(rigPose, dt) {
      applyVRMLibraryPose(vrm, rigPose)
      vrm.update(dt)
      vrm.scene.updateMatrixWorld(true)
    },
    ankle(foot) {
      const bone = ankles[foot]
      bone.getWorldPosition(scratch)
      bone.getWorldQuaternion(turn).multiply(restTurn[foot])
      return { position: toLibrary(flip, scratch), turn: toLibraryQuat(flip, turn) }
    },
    joint(bone) {
      const node = vrm.humanoid.getRawBoneNode(bone)
      return node ? toLibrary(flip, node.getWorldPosition(scratch)) : null
    },
    mesh: () => skinAll(meshes, flip),
    bind,
    digest: () => {
      const parts: string[] = []
      vrm.scene.traverse((node) => {
        parts.push([node.position.x, node.position.y, node.position.z, node.quaternion.x, node.quaternion.y, node.quaternion.z, node.quaternion.w].map(round).join(','))
      })
      return parts.join(';')
    },
    dispose: () => {
      for (const mesh of meshes) {
        mesh.geometry.dispose()
      }
    },
  }
}
