import type { VRMHumanBones } from '@pixiv/three-vrm-core'
import type { LibraryBone, Quat } from '@proj-airi/motion-library'

import { VRMCore, VRMHumanoid } from '@pixiv/three-vrm-core'
import { LIBRARY_BONES } from '@proj-airi/motion-library'
import { Group, Object3D, Quaternion, Vector3 } from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { applyVRMLibraryPose } from './library'

const SCALE = 1.5
const OPTIONAL = ['chest', 'upperChest', 'neck', 'leftShoulder', 'rightShoulder', 'leftToes', 'rightToes'] as const satisfies readonly LibraryBone[]
const up = new Vector3(0, 1, 0)

/**
 * A real normalized humanoid with every library bone except `omit`, inside a moved, turned and scaled group whose world
 * matrices are stale. three-vrm gives the normalized bones their hierarchy, so the raw nodes stay flat. Something hangs
 * from every normalized bone, as fingers and eyes do.
 */
function createPlacedRig(metaVersion: '0' | '1' = '1', omit: readonly LibraryBone[] = []) {
  const scene = new Group()
  const bones = LIBRARY_BONES.filter(bone => !omit.includes(bone))
  const humanBones = Object.fromEntries(bones.map((bone, index) => {
    const node = new Object3D()
    node.name = bone
    node.position.set(Math.sin(index), 0.1 * index, Math.cos(index))
    scene.add(node)
    return [bone, { node }]
  })) as VRMHumanBones
  const humanoid = new VRMHumanoid(humanBones)
  scene.add(humanoid.normalizedHumanBonesRoot)
  const node = (bone: LibraryBone) => humanoid.getNormalizedBoneNode(bone)!
  for (const bone of bones) {
    const attachment = new Object3D()
    attachment.name = `${bone} attachment`
    attachment.position.set(0.1, 0.2, 0.3)
    node(bone).add(attachment)
  }
  const vrm = new VRMCore({ scene, humanoid, meta: { metaVersion, name: 'Test rig', authors: ['AIRI'], licenseUrl: 'https://opensource.org/license/mit' } })
  const group = new Group()
  group.add(scene)
  group.updateMatrixWorld(true)
  group.position.set(3, -1, 2)
  group.quaternion.setFromAxisAngle(new Vector3(1, 2, 3).normalize(), 0.7)
  group.scale.setScalar(SCALE)
  scene.position.set(-0.5, 0.25, 1)
  scene.quaternion.setFromAxisAngle(up, -1.1)
  return { vrm, group, scene, bones, node }
}

/** A different turn for each bone, so a bone that reads its parent's turn too early ends up wrong. */
function turnOf(bone: LibraryBone): Quat {
  const index = LIBRARY_BONES.indexOf(bone)
  const { x, y, z, w } = new Quaternion().setFromAxisAngle(new Vector3(Math.cos(index), 1, Math.sin(index)).normalize(), 0.3 + 0.1 * index)
  return [x, y, z, w]
}

const posing = (bones: readonly LibraryBone[]) => Object.fromEntries(bones.map(bone => [bone, turnOf(bone)]))

/** The turn a world matrix holds as it stands. `getWorldQuaternion` would refresh it first. */
function heldTurn(node: Object3D) {
  const turn = new Quaternion()
  node.matrixWorld.decompose(new Vector3(), turn, new Vector3())
  return turn
}

/** The nodes from `root` down whose world matrix a whole update from `group` still changes. */
function staleNodes(group: Object3D, root: Object3D) {
  const held: { node: Object3D, matrix: Object3D['matrixWorld'] }[] = []
  root.traverse(node => held.push({ node, matrix: node.matrixWorld.clone() }))
  group.updateMatrixWorld(true)
  return held.filter(({ node, matrix }) => !matrix.equals(node.matrixWorld)).map(({ node }) => node.name)
}

describe('applyVRMLibraryPose', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([
    ['whole VRM 1.0 rig', '1', []],
    ['whole VRM 0.x rig', '0', []],
    ['rig without optional bones', '1', OPTIONAL],
    ['rig without an upper chest and one shoulder', '1', ['upperChest', 'leftShoulder']],
  ] as const)('gives every bone its world turn on a placed %s', (_, metaVersion, omit) => {
    const { vrm, group, scene, bones, node } = createPlacedRig(metaVersion, omit)
    applyVRMLibraryPose(vrm, { hips: [0.2, 0.8, -0.3], rotations: posing(LIBRARY_BONES) })

    // Library space faces +Z. A VRM 0.x rig faces -Z, half a turn about Y away.
    const facing = new Quaternion().setFromAxisAngle(up, metaVersion === '0' ? Math.PI : 0)
    const placed = group.quaternion.clone().multiply(scene.quaternion)
    for (const bone of bones) {
      const expected = placed.clone().multiply(facing).multiply(new Quaternion(...turnOf(bone))).multiply(facing.clone().invert())
      expect(heldTurn(node(bone)).angleTo(expected), bone).toBeLessThan(1e-6)
    }
    const hips = new Vector3(0.2, 0.8, -0.3).applyQuaternion(facing).applyQuaternion(scene.quaternion).add(scene.position)
    hips.multiplyScalar(SCALE).applyQuaternion(group.quaternion).add(group.position)
    expect(new Vector3().setFromMatrixPosition(node('hips').matrixWorld).distanceTo(hips)).toBeLessThan(1e-9)
    expect(staleNodes(group, node('hips'))).toEqual([])
  })

  it('keeps the turn of a bone the pose leaves out, and still moves it and what hangs from it with the hips', () => {
    const { vrm, group, scene, node } = createPlacedRig()
    const kept = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 0.4)
    for (const bone of ['hips', 'chest', 'leftUpperLeg'] as const)
      node(bone).quaternion.copy(kept)
    applyVRMLibraryPose(vrm, { hips: [0.2, 0.8, -0.3], rotations: posing(['spine', 'leftUpperArm']) })

    for (const bone of ['hips', 'chest', 'leftUpperLeg'] as const)
      expect(node(bone).quaternion.equals(kept), bone).toBe(true)
    // Its unposed ancestors do not turn a posed bone away from its world turn.
    const expected = group.quaternion.clone().multiply(scene.quaternion).multiply(new Quaternion(...turnOf('leftUpperArm')))
    expect(heldTurn(node('leftUpperArm')).angleTo(expected)).toBeLessThan(1e-6)
    expect(staleNodes(group, node('hips'))).toEqual([])
  })

  it('refreshes no bone more than twice a pose, and what hangs from it once', () => {
    const { vrm, bones, node } = createPlacedRig()
    const refresh = vi.spyOn(Object3D.prototype, 'updateMatrix')
    applyVRMLibraryPose(vrm, { hips: [0.2, 0.8, -0.3], rotations: posing(LIBRARY_BONES) })

    const refreshes = (target: Object3D) => refresh.mock.contexts.filter(context => context === target).length
    expect(Math.max(...bones.map(bone => refreshes(node(bone))))).toBeLessThanOrEqual(2)
    expect(bones.map(bone => refreshes(node(bone).children.find(child => child.name === `${bone} attachment`)!))).toEqual(bones.map(() => 1))
  })
})
