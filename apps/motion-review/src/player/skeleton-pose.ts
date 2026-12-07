import type { SkinnedMesh } from 'three'

/** The mesh's own rotation and position, and each bone's: a quaternion and a vector. */
const WIDTH = 7

/**
 * A model's whole pose as numbers, so it can cross from the thread that poses a model to the thread that draws it:
 * the mesh's rotation and position, then each bone's local rotation and position in skeleton order, then each morph
 * weight.
 */
export function readSkeletonPose(mesh: SkinnedMesh): Float32Array {
  const { bones } = mesh.skeleton
  const weights = mesh.morphTargetInfluences ?? []
  const values = new Float32Array((1 + bones.length) * WIDTH + weights.length)
  mesh.quaternion.toArray(values, 0)
  mesh.position.toArray(values, 4)
  bones.forEach((bone, index) => {
    bone.quaternion.toArray(values, (1 + index) * WIDTH)
    bone.position.toArray(values, (1 + index) * WIDTH + 4)
  })
  values.set(weights, (1 + bones.length) * WIDTH)
  return values
}

/** Sets `mesh` to a pose that `readSkeletonPose` read from a mesh of the same model. Refuses a pose of another size. */
export function applySkeletonPose(mesh: SkinnedMesh, values: Float32Array): void {
  const { bones } = mesh.skeleton
  const weights = mesh.morphTargetInfluences ?? []
  if (values.length !== (1 + bones.length) * WIDTH + weights.length)
    throw new Error(`The pose holds ${values.length} values, the model needs ${(1 + bones.length) * WIDTH + weights.length}: the two are not the same model`)
  mesh.quaternion.fromArray(values, 0)
  mesh.position.fromArray(values, 4)
  bones.forEach((bone, index) => {
    bone.quaternion.fromArray(values, (1 + index) * WIDTH)
    bone.position.fromArray(values, (1 + index) * WIDTH + 4)
  })
  for (let index = 0; index < weights.length; index++)
    weights[index] = values[(1 + bones.length) * WIDTH + index]
}
