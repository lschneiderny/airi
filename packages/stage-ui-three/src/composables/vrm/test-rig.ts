import type { VRMHumanBoneName } from '@pixiv/three-vrm-core'

import { VRMCore, VRMHumanoid } from '@pixiv/three-vrm-core'
import { Group, Object3D } from 'three'

/**
 * Creates a real normalized rig without a model file or a renderer, for tests. Its ankles rest just above the origin,
 * so the library can walk it. `omit` leaves bones out, as an untuned import can.
 */
export function createRig(metaVersion: '0' | '1' = '1', omit: readonly VRMHumanBoneName[] = []) {
  const scene = new Group()
  function bone(parent: Object3D, x: number, y: number) {
    const node = new Object3D()
    node.position.set(x, y, 0)
    parent.add(node)
    return { node }
  }
  const hips = bone(scene, 0, 0.9)
  const spine = bone(hips.node, 0, 0.3)
  const leftUpperLeg = bone(hips.node, 0.1, -0.1)
  const leftLowerLeg = bone(leftUpperLeg.node, 0, -0.4)
  const rightUpperLeg = bone(hips.node, -0.1, -0.1)
  const rightLowerLeg = bone(rightUpperLeg.node, 0, -0.4)
  const leftUpperArm = bone(spine.node, 0.2, 0.1)
  const leftLowerArm = bone(leftUpperArm.node, 0.2, 0)
  const rightUpperArm = bone(spine.node, -0.2, 0.1)
  const rightLowerArm = bone(rightUpperArm.node, -0.2, 0)
  const all = {
    hips,
    spine,
    head: bone(spine.node, 0, 0.3),
    leftUpperLeg,
    leftLowerLeg,
    leftFoot: bone(leftLowerLeg.node, 0, -0.35),
    rightUpperLeg,
    rightLowerLeg,
    rightFoot: bone(rightLowerLeg.node, 0, -0.35),
    leftUpperArm,
    leftLowerArm,
    leftHand: bone(leftLowerArm.node, 0.2, 0),
    rightUpperArm,
    rightLowerArm,
    rightHand: bone(rightLowerArm.node, -0.2, 0),
  }
  // A mixer binds tracks by node name, so each normalized bone needs its own.
  for (const [name, { node }] of Object.entries(all))
    node.name = name
  const bones = Object.fromEntries(Object.entries(all).filter(([name]) => !omit.includes(name as VRMHumanBoneName))) as typeof all
  const humanoid = new VRMHumanoid(bones)
  scene.add(humanoid.normalizedHumanBonesRoot)
  const vrm = new VRMCore({
    scene,
    humanoid,
    meta: { metaVersion, name: 'Test rig', authors: ['AIRI'], licenseUrl: 'https://opensource.org/license/mit' },
  })
  const normalizedHips = humanoid.getNormalizedBoneNode('hips')!
  const group = new Group()
  group.add(scene)
  return { vrm, group, hips: normalizedHips }
}
