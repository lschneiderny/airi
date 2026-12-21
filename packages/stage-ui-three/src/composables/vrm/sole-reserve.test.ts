import { TOE_PITCH_ALLOWANCE } from '@proj-airi/stage-shared/stage-world'
import { Bone, BufferAttribute, BufferGeometry, Group, Skeleton, SkinnedMesh } from 'three'
import { describe, expect, it } from 'vitest'

import { measureVRMSoleReserve } from './sole-reserve'

function bone(name: string, x: number, y: number, z: number, parent?: Bone) {
  const node = new Bone()
  node.name = name
  node.position.set(x, y, z)
  parent?.add(node)
  return node
}

/** Hips, a knee, an ankle 0.1 above the ground, a toe ahead of it, and a skirt bone beside the ankle. */
function legRig() {
  const hips = bone('hips', 0, 1, 0)
  const knee = bone('knee', 0.1, -0.45, 0, hips)
  const ankle = bone('ankle', 0, -0.45, 0, knee)
  const toe = bone('toe', 0, -0.07, 0.08, ankle)
  const skirt = bone('skirt', 0.12, -0.8, 0, hips)
  const bones = [hips, knee, ankle, toe, skirt]
  const scene = new Group()
  scene.add(hips)
  scene.updateMatrixWorld(true)
  return { scene, bones, ankle, toe }
}

/** One vertex per entry, each wholly weighted to the bone at that index. */
function skin(scene: Group, bones: Bone[], vertices: { at: [number, number, number], bone: number }[]) {
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(vertices.flatMap(v => v.at)), 3))
  geometry.setAttribute('skinIndex', new BufferAttribute(new Uint16Array(vertices.flatMap(v => [v.bone, 0, 0, 0])), 4))
  geometry.setAttribute('skinWeight', new BufferAttribute(new Float32Array(vertices.flatMap(() => [1, 0, 0, 0])), 4))
  const mesh = new SkinnedMesh(geometry)
  scene.add(mesh)
  mesh.bind(new Skeleton(bones))
  return mesh
}

describe('measureVRMSoleReserve', () => {
  it('reserves the toe pitch over the farthest reach of a foot or toe vertex from its ankle', () => {
    const { scene, bones, ankle } = legRig()
    // A heel 0.04 behind the ankle, a shoe tip 0.15 ahead of it on the toe bone, and a hem 0.3 out beside the ankle.
    skin(scene, bones, [
      { at: [0.1, 0, -0.04], bone: 2 },
      { at: [0.1, 0, 0.15], bone: 3 },
      { at: [0.4, 0.05, 0], bone: 4 },
    ])

    expect(measureVRMSoleReserve(scene, [ankle])).toBeCloseTo(TOE_PITCH_ALLOWANCE * 0.15, 6)
  })

  it('finds the ankle in the scene when the skeleton holds only the toe', () => {
    // combineSkeletons leaves out an ankle that weighs no vertex of its own.
    const { scene, bones, ankle } = legRig()
    skin(scene, [bones[0]!, bones[1]!, bones[3]!], [{ at: [0.1, 0, 0.15], bone: 2 }])

    expect(measureVRMSoleReserve(scene, [ankle])).toBeCloseTo(TOE_PITCH_ALLOWANCE * 0.15, 6)
  })
})
