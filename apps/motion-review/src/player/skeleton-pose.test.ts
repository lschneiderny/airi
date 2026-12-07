import { Bone, BufferAttribute, BufferGeometry, Skeleton, SkinnedMesh, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { applySkeletonPose, readSkeletonPose } from './skeleton-pose'

/** A chain of `count` bones under the mesh, with one morph. */
function rig(count: number): SkinnedMesh {
  const bones = Array.from({ length: count }, () => new Bone())
  bones.forEach((bone, index) => index > 0 && bones[index - 1].add(bone))
  const geometry = new BufferGeometry()
  geometry.morphAttributes.position = [new BufferAttribute(new Float32Array(3), 3)]
  const mesh = new SkinnedMesh(geometry)
  mesh.add(bones[0])
  mesh.bind(new Skeleton(bones))
  return mesh
}

describe('skeleton pose', () => {
  it('carries the mesh, every bone and every morph weight to another copy of the model', () => {
    const posed = rig(3)
    posed.position.set(4, 0, -2)
    posed.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), 0.5)
    posed.skeleton.bones[1].quaternion.setFromAxisAngle(new Vector3(1, 0, 0), 0.25)
    posed.skeleton.bones[2].position.set(0, 1.5, 0)
    posed.morphTargetInfluences = [0.75]
    const drawn = rig(3)

    applySkeletonPose(drawn, readSkeletonPose(posed))

    expect(drawn.position.toArray()).toEqual([4, 0, -2])
    expect(drawn.quaternion.angleTo(posed.quaternion)).toBeCloseTo(0)
    expect(drawn.skeleton.bones[1].quaternion.angleTo(posed.skeleton.bones[1].quaternion)).toBeCloseTo(0)
    expect(drawn.skeleton.bones[2].position.toArray()).toEqual([0, 1.5, 0])
    expect(drawn.morphTargetInfluences).toEqual([0.75])
  })

  it('refuses a pose of a model with another skeleton', () => {
    expect(() => applySkeletonPose(rig(3), readSkeletonPose(rig(4)))).toThrow('not the same model')
  })
})
