import type { BufferGeometry, Object3D } from 'three'

import { Box3, InstancedMesh, Mesh, Vector3 } from 'three'

const vertex = new Vector3()
const part = new Box3()

/**
 * Bounds her drawn figure in world space as `Box3.setFromObject(scene, true)` does, skinned meshes vertex by vertex,
 * but without the objects in `skip` or anything under them.
 *
 * Use when:
 * - Measuring her standing extent and sole baseline while the interaction colliders hang on her bones: their boxes are
 *   invisible by material, not by object, and a foot box reaches below a short-ankled model's soles.
 *
 * Expects:
 * - World matrices are current.
 */
export function measureStageBounds(scene: Object3D, skip: ReadonlySet<Object3D>): Box3 {
  const box = new Box3()
  const expand = (object: Object3D) => {
    if (skip.has(object))
      return
    // Three's own precise rule for one object's geometry (Box3.expandByObject, three 0.185), without its recursion.
    const geometry = (object as Object3D & { geometry?: BufferGeometry }).geometry
    const position = geometry?.getAttribute('position')
    if (geometry && position && !(object instanceof InstancedMesh)) {
      for (let i = 0; i < position.count; i++) {
        if (object instanceof Mesh)
          object.getVertexPosition(i, vertex)
        else
          vertex.fromBufferAttribute(position, i)
        box.expandByPoint(vertex.applyMatrix4(object.matrixWorld))
      }
    }
    else if (geometry) {
      if (object instanceof InstancedMesh) {
        if (object.boundingBox === null)
          object.computeBoundingBox()
        part.copy(object.boundingBox!)
      }
      else {
        if (geometry.boundingBox === null)
          geometry.computeBoundingBox()
        part.copy(geometry.boundingBox!)
      }
      box.union(part.applyMatrix4(object.matrixWorld))
    }
    for (const child of object.children)
      expand(child)
  }
  expand(scene)
  return box
}
