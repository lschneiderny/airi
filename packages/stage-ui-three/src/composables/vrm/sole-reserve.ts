import type { Object3D } from 'three'

import { TOE_PITCH_ALLOWANCE } from '@proj-airi/stage-shared/stage-world'
import { SkinnedMesh, Vector3 } from 'three'

const vertex = new Vector3()

/**
 * How far below the stage's foot baseline, the bottom of her standing mesh, a VRM's drawn soles may reach while she
 * walks, in model units.
 *
 * Use when:
 * - Placing the floor row for a VRM model: a heel before it lands, a foot rolling over its ball and a toe settling flat
 *   all draw below the mesh bottom she stands on
 *
 * Expects:
 * - The model holds its rest pose with world matrices current. `feet` are the raw ankle nodes. A vertex belongs to a
 *   foot when its heaviest bone is one of them or a descendant, such as a toe; a skirt bone beside the ankle is not.
 *   The ankles are read from the scene, not the skeletons, because `VRMUtils.combineSkeletons` drops a bone that weighs
 *   no vertex
 *
 * Returns:
 * - {@link TOE_PITCH_ALLOWANCE} times the farthest horizontal reach of a foot vertex from its ankle, the MMD rule
 *   without its sole depth, because her baseline is already her soles. 0 without a foot vertex
 */
export function measureVRMSoleReserve(scene: Object3D, feet: readonly Object3D[]): number {
  const ankles = feet.map(foot => foot.getWorldPosition(new Vector3()))
  let reach = 0
  scene.traverse((mesh) => {
    if (!(mesh instanceof SkinnedMesh))
      return
    const ankleOf = mesh.skeleton.bones.map((bone) => {
      for (let node: Object3D | null = bone; node; node = node.parent) {
        const foot = feet.indexOf(node)
        if (foot >= 0)
          return ankles[foot]!
      }
      return null
    })
    const position = mesh.geometry.getAttribute('position')
    const skinIndex = mesh.geometry.getAttribute('skinIndex')
    const skinWeight = mesh.geometry.getAttribute('skinWeight')
    for (let i = 0; i < position.count; i++) {
      let heaviest = 0
      let weight = -1
      for (let k = 0; k < 4; k++) {
        const w = skinWeight.getComponent(i, k)
        if (w > weight) {
          weight = w
          heaviest = skinIndex.getComponent(i, k)
        }
      }
      const ankle = ankleOf[heaviest]
      if (!ankle)
        continue
      mesh.getVertexPosition(i, vertex).applyMatrix4(mesh.matrixWorld)
      reach = Math.max(reach, Math.hypot(vertex.x - ankle.x, vertex.z - ankle.z))
    }
  })
  return TOE_PITCH_ALLOWANCE * reach
}
