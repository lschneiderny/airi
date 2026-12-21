import type { SoleReserveBone } from './sole-reserve'

import { TOE_PITCH_ALLOWANCE } from '@proj-airi/stage-shared/stage-world'
import { Bone, BufferAttribute, BufferGeometry, Skeleton, SkinnedMesh } from 'three'
import { describe, expect, it } from 'vitest'

import { measureSoleReserve, resolveSoleReserve } from './sole-reserve'

// 0 hips; 1, 2 knees; 3, 4 ankles; 5 toe; 6 a copy on the left ankle, 7 its toe; 8 a hem beside the left ankle;
// 9 an off-joint copy of the right ankle by append transform, 10 its toe; 11 a foot IK bone on its own branch.
const bone = (position: SoleReserveBone['position'], parent: number, appendParent = -1): SoleReserveBone => ({ position, parent, appendParent })
const bones: SoleReserveBone[] = [
  bone([0, 10, 0], -1),
  bone([1, 6.2, 0], 0),
  bone([-1, 6.2, 0], 0),
  bone([1, 1.4, 0], 1),
  bone([-1, 1.4, 0], 2),
  bone([1, 0.1, 1.5], 3),
  bone([1, 1.4, 0], 1),
  bone([1, 0.1, 1.6], 6),
  bone([1.3, 1.2, 0.2], 0),
  bone([-1, 2, 0.5], 2, 4),
  bone([-1, 0.2, 1.5], 9),
  bone([-1, 1.4, 0.2], -1),
]
const rig = { bones, ankles: [3, 4], toes: [5], knees: [1, 2], footDrivers: [11] }

describe('resolveSoleReserve', () => {
  it('reserves the sole below the joint baseline and a pitched toe over the foot\'s reach', () => {
    const reserve = resolveSoleReserve({
      ...rig,
      vertices: [{ position: [1, 0, 2], bone: 5 }, { position: [1, 0.2, -0.4], bone: 3 }, { position: [-1, -0.05, 0.5], bone: 4 }],
    })

    expect(reserve).toBeCloseTo(0.15 + TOE_PITCH_ALLOWANCE * 2, 9)
  })

  it('counts deformation copies of the foot bones and their children', () => {
    const reserve = resolveSoleReserve({ ...rig, vertices: [{ position: [1, -0.1, 0], bone: 6 }, { position: [1, 0, 1], bone: 7 }] })

    expect(reserve).toBeCloseTo(0.2 + TOE_PITCH_ALLOWANCE * 1, 9)
  })

  it('follows an offset deformation copy by its append transform, and the foot IK bone', () => {
    const offsetToe = resolveSoleReserve({ ...rig, vertices: [{ position: [-1, -0.2, 0], bone: 10 }] })
    const ik = resolveSoleReserve({ ...rig, vertices: [{ position: [-1, -0.3, 0], bone: 11 }] })

    expect(offsetToe).toBeCloseTo(0.3, 9)
    expect(ik).toBeCloseTo(0.4, 9)
  })

  it('ignores a skirt hem beside the ankle, however low it hangs', () => {
    const reserve = resolveSoleReserve({ ...rig, vertices: [{ position: [1.3, -6, 0.2], bone: 8 }, { position: [1, 0.1, 0], bone: 3 }] })

    expect(reserve).toBeCloseTo(0, 9)
  })

  it('reserves nothing without ankles', () => {
    expect(resolveSoleReserve({ ...rig, ankles: [], vertices: [{ position: [0, -1, 0], bone: 3 }] })).toBe(0)
  })
})

describe('measureSoleReserve', () => {
  it('counts a shoe on the target of a toe IK that the rig names only by its controller', () => {
    // root; knee and ankle; a toe IK controller on its own branch, and the off-joint toe bone it targets.
    const at = (x: number, y: number, z: number, parent?: Bone) => {
      const bone = new Bone()
      bone.position.set(x, y, z)
      parent?.add(bone)
      return bone
    }
    const root = at(0, 0, 0)
    const knee = at(0, 5, 0, root)
    const ankle = at(0, -4, 0, knee)
    const toeIk = at(0, 0.5, 2.5, root)
    const toe = at(0, 0.5, 2, root)
    const bones = [root, knee, ankle, toeIk, toe]
    bones.forEach((bone, i) => bone.name = ['root', 'knee', 'ankle', 'toeIk', 'toe'][i]!)
    root.updateMatrixWorld(true)

    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 1]), 3))
    geometry.setAttribute('skinIndex', new BufferAttribute(new Uint16Array([4, 0, 0, 0]), 4))
    geometry.setAttribute('skinWeight', new BufferAttribute(new Float32Array([1, 0, 0, 0]), 4))
    const mesh = new SkinnedMesh(geometry)
    mesh.bind(new Skeleton(bones))
    const rig = { bones: { leftFoot: 'ankle', leftLowerLeg: 'knee' }, legIk: { left: null, right: null }, toeIk: { left: 'toeIk', right: null } }
    const pmxBones = [{}, {}, {}, { ik: { target: 4 } }, {}]

    // The shoe sits 1 unit below the ankle, 1 unit ahead of it.
    expect(measureSoleReserve(mesh, rig, pmxBones)).toBeCloseTo(1 + TOE_PITCH_ALLOWANCE, 6)
  })
})
