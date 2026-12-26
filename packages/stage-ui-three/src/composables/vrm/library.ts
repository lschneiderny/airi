import type { VRMCore } from '@pixiv/three-vrm-core'
import type { LibraryRigRest, RigPose } from '@proj-airi/motion-driver-humanoid/library'
import type { LibraryBone, Vec3 } from '@proj-airi/motion-library'

import { LIBRARY_BONES } from '@proj-airi/motion-library'
import { Quaternion, Vector3 } from 'three'

/**
 * A VRM 0.x humanoid faces -Z and a VRM 1.0 humanoid +Z, as library space does. A rig that faces -Z is turned half a
 * turn about Y, which negates X and Z of positions and of rotation axes, as `clipFromLibraryTrack` mirrors them.
 */
export function facingFlip(vrm: VRMCore): boolean {
  return vrm.meta?.metaVersion === '0'
}

/**
 * The normalized humanoid's rest joints in library axes, for `buildLibraryRig`. The normalized rest is a T-pose with
 * every bone's rotation in `vrm.scene`'s frame at the identity, so the library's rotations apply through it without a
 * rest turn. The joints are read in that frame, as `applyVRMLibraryPose` writes them, so a host that turned or moved the
 * model's group before the read does not change them. Resets the normalized pose.
 */
export function readVRMLibraryRest(vrm: VRMCore): LibraryRigRest {
  const flip = facingFlip(vrm)
  vrm.humanoid.resetNormalizedPose()
  vrm.scene.updateMatrixWorld(true)
  const joints: Partial<Record<LibraryBone, Vec3>> = {}
  for (const bone of LIBRARY_BONES) {
    const node = vrm.humanoid.getNormalizedBoneNode(bone)
    if (!node)
      continue
    const at = vrm.scene.worldToLocal(node.getWorldPosition(new Vector3()))
    joints[bone] = flip ? [-at.x, at.y, -at.z] : [at.x, at.y, at.z]
  }
  return { joints }
}

/** A world point in the model's library frame, divided by its leg length: where she looks or waves. */
export function vrmToLibrary(vrm: VRMCore, point: Vector3, legLength: number): Vec3 {
  const at = vrm.scene.worldToLocal(point.clone()).divideScalar(legLength)
  return facingFlip(vrm) ? [-at.x, at.y, -at.z] : [at.x, at.y, at.z]
}

const parentAt = new Vector3()
const parentQuat = new Quaternion()
const parentScale = new Vector3()
const value = new Quaternion()

/**
 * Writes a library rig pose to the normalized humanoid: the hips position and each mapped bone's world rotation. The
 * caller then runs `vrm.update`, which copies the normalized pose to the raw bones and applies the model's node
 * constraints and spring bones after it, so they follow the performance.
 */
export function applyVRMLibraryPose(vrm: VRMCore, pose: RigPose): void {
  const flip = facingFlip(vrm)
  const hips = vrm.humanoid.getNormalizedBoneNode('hips')
  if (hips) {
    const target = new Vector3(flip ? -pose.hips[0] : pose.hips[0], pose.hips[1], flip ? -pose.hips[2] : pose.hips[2])
    vrm.scene.localToWorld(target)
    hips.parent?.updateWorldMatrix(true, false)
    hips.position.copy(hips.parent ? hips.parent.worldToLocal(target) : target)
  }
  const scene = vrm.scene.getWorldQuaternion(new Quaternion())
  for (const bone of LIBRARY_BONES) {
    const node = vrm.humanoid.getNormalizedBoneNode(bone)
    if (!node)
      continue
    const rotation = pose.rotations[bone]
    if (rotation) {
      value.set(flip ? -rotation[0] : rotation[0], rotation[1], flip ? -rotation[2] : rotation[2], rotation[3])
      // `LIBRARY_BONES` lists parents before children, so the parent's world matrix already holds this pose. This relies on
      // three-vrm hanging the hips from the rig root and every other library bone directly from another library bone.
      if (node.parent)
        node.parent.matrixWorld.decompose(parentAt, parentQuat, parentScale)
      else
        parentQuat.identity()
      node.quaternion.copy(parentQuat.invert().multiply(scene).multiply(value))
    }
    // A bone the pose leaves out keeps its turn, but its parent may have moved.
    node.updateWorldMatrix(false, false)
  }
  // The fingers, eyes and colliders that hang from the posed bones follow in one pass.
  hips?.updateWorldMatrix(false, true)
}
