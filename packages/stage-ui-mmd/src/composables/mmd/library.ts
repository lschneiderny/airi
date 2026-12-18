import type { LibraryRig, LibraryRigRest, RigPose } from '@proj-airi/motion-driver-humanoid/library'
import type { LibraryBone, Vec3 } from '@proj-airi/motion-library'
import type { Bone } from 'three'

import type { MMDBodyPose } from './body/pose'
import type { MMDFrameStage } from './frame-pipeline'

import { LIBRARY_BONES } from '@proj-airi/motion-library'
import { Quaternion, Vector3 } from 'three'

/**
 * Library axes face +Z with +X on her left. A PMX converted by three-mmd faces +Z or, on some rigs, -Z; a rig that faces
 * -Z is turned half a turn about Y, which negates X and Z of positions and of rotation axes.
 */
function facingFlip(pose: MMDBodyPose): boolean {
  return pose.forward.z < 0
}

/** The MMD rig's rest joints in library axes, for `buildLibraryRig`. Physics-owned bones are left out. */
export function readMMDLibraryRest(pose: MMDBodyPose): LibraryRigRest {
  const flip = facingFlip(pose)
  const joints: Partial<Record<LibraryBone, Vec3>> = {}
  for (const bone of LIBRARY_BONES) {
    const node = pose.bone(pose.rig.bones[bone])
    if (!node)
      continue
    const at = pose.localPosition(node)
    joints[bone] = flip ? [-at.x, at.y, -at.z] : [at.x, at.y, at.z]
  }
  return { joints }
}

/**
 * The pose stage that plays a library rig pose on an MMD model, before IK, grants and physics. While it runs it is the
 * only writer of the mapped bones and the hips translation, and the leg and toe IK chains are off, because the library
 * rig solver has already solved the legs onto their anchors. Grants (D bones, waist cancel) and physics follow as on
 * any frame. `release` restores the IK chains.
 */
export function createMMDLibraryStage(pose: MMDBodyPose, rig: LibraryRig) {
  const flip = facingFlip(pose)
  const mesh = pose.mmd.mesh
  const nodes = new Map<LibraryBone, Bone>()
  for (const bone of rig.bones) {
    const node = pose.bone(pose.rig.bones[bone])
    if (node)
      nodes.set(bone, node)
  }
  const ikChains = [
    pose.rig.legIk.left?.ikBoneIndex,
    pose.rig.legIk.right?.ikBoneIndex,
    ...(['left', 'right'] as const).map(side => pose.indices.get(pose.rig.toeIk[side] ?? '')),
  ].filter((index): index is number => index !== undefined)
  const translator = pose.rig.hipsTranslation.center ?? pose.rig.hipsTranslation.groove ?? pose.rig.bones.hips ?? null
  const restHips = pose.localPosition(nodes.get('hips')!)
  let target: RigPose | null = null
  let disabled = false

  const meshQuat = new Quaternion()
  const parentQuat = new Quaternion()
  const value = new Quaternion()

  const stage: MMDFrameStage = {
    id: 'library',
    run: (context) => {
      if (!target)
        return
      if (!disabled) {
        for (const index of ikChains)
          context.mmd.ikSolver.setEnabled(index, false)
        disabled = true
      }
      const hips = target.hips
      const offset = new Vector3(flip ? -hips[0] : hips[0], hips[1], flip ? -hips[2] : hips[2]).sub(restHips)
      pose.translate(translator, context.clean, offset)
      mesh.getWorldQuaternion(meshQuat)
      for (const bone of LIBRARY_BONES) {
        const node = nodes.get(bone)
        const rotation = target.rotations[bone]
        if (!node || !rotation)
          continue
        value.set(flip ? -rotation[0] : rotation[0], rotation[1], flip ? -rotation[2] : rotation[2], rotation[3])
        if (node.parent)
          node.parent.getWorldQuaternion(parentQuat)
        else
          parentQuat.identity()
        node.quaternion.copy(parentQuat.invert().multiply(meshQuat).multiply(value))
        node.updateWorldMatrix(false, true)
      }
    },
  }

  return {
    stage,
    /** The pose the next frame writes; null leaves the bones to the rest of the pipeline. */
    set(pose: RigPose | null) {
      target = pose
    },
    release() {
      target = null
      if (disabled) {
        for (const index of ikChains)
          pose.mmd.ikSolver.setEnabled(index, true)
        disabled = false
      }
    },
  }
}
