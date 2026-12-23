import type { VRMHumanBoneName } from '@pixiv/three-vrm-core'
import type { Vector3Tuple } from 'three'

import { AnimationMixer, Vector3 } from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { loadVrm } from './core'
import { turnForStage, turnForWindow } from './facing'
import { useVRMLoader } from './loader'
import { VRMMotion } from './motion'

/** Bone, parent and offset in the body's own frame: +X her left, +Z her front. */
const JOINTS: readonly [VRMHumanBoneName, VRMHumanBoneName | null, Vector3Tuple][] = [
  ['hips', null, [0, 0.9, 0]],
  ['spine', 'hips', [0, 0.3, 0]],
  ['head', 'spine', [0, 0.3, 0]],
  ['leftUpperLeg', 'hips', [0.1, -0.1, 0]],
  ['leftLowerLeg', 'leftUpperLeg', [0, -0.4, 0]],
  ['leftFoot', 'leftLowerLeg', [0, -0.35, 0]],
  ['rightUpperLeg', 'hips', [-0.1, -0.1, 0]],
  ['rightLowerLeg', 'rightUpperLeg', [0, -0.4, 0]],
  ['rightFoot', 'rightLowerLeg', [0, -0.35, 0]],
  ['leftUpperArm', 'spine', [0.2, 0.1, 0]],
  ['leftLowerArm', 'leftUpperArm', [0.2, 0, 0]],
  ['leftHand', 'leftLowerArm', [0.2, 0, 0]],
  ['rightUpperArm', 'spine', [-0.2, 0.1, 0]],
  ['rightLowerArm', 'rightUpperArm', [-0.2, 0, 0]],
  ['rightHand', 'rightLowerArm', [-0.2, 0, 0]],
]

type Body = 'VRM 0.x' | 'VRM 1.0' | 'VRM 1.0 with look-at'

/** Writes a skeleton as a glTF file of the given version, so the app's own loader reads its version, front and look-at. */
function modelFile(body: Body): string {
  const old = body === 'VRM 0.x'
  const front = old ? -1 : 1
  const nodes = JOINTS.map(([name, , [x, y, z]]) => {
    const children = JOINTS.flatMap(([, parent], index) => parent === name ? [index] : [])
    return { name, translation: [x * front, y, z * front], ...children.length > 0 && { children } }
  })
  const range = { inputMaxValue: 90, outputScale: 10 }
  const curve = { curve: [0, 0, 0, 1, 1, 1, 1, 0], xRange: 90, yRange: 10 }
  const extensions = old
    ? { VRM: {
        specVersion: '0.0',
        meta: { title: 'Test rig', version: '1', author: 'AIRI' },
        humanoid: { humanBones: JOINTS.map(([bone], node) => ({ bone, node, useDefaultValues: true })) },
        firstPerson: { firstPersonBone: 2, firstPersonBoneOffset: { x: 0, y: 0.06, z: 0 }, meshAnnotations: [], lookAtTypeName: 'Bone', lookAtHorizontalInner: curve, lookAtHorizontalOuter: curve, lookAtVerticalDown: curve, lookAtVerticalUp: curve },
        blendShapeMaster: { blendShapeGroups: [] },
        secondaryAnimation: { boneGroups: [], colliderGroups: [] },
        materialProperties: [],
      } }
    : { VRMC_vrm: {
        specVersion: '1.0',
        meta: { name: 'Test rig', version: '1', authors: ['AIRI'], licenseUrl: 'https://vrm.dev/licenses/1.0/' },
        humanoid: { humanBones: Object.fromEntries(JOINTS.map(([name], node) => [name, { node }])) },
        // three-vrm reads a look-at only from a file with expressions.
        expressions: { preset: {}, custom: {} },
        ...body === 'VRM 1.0 with look-at' && { lookAt: { type: 'bone', offsetFromHeadBone: [0, 0.06, 0], rangeMapHorizontalInner: range, rangeMapHorizontalOuter: range, rangeMapVerticalDown: range, rangeMapVerticalUp: range } },
      } }
  const gltf = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes, extensionsUsed: Object.keys(extensions), extensions }
  return JSON.stringify(gltf)
}

afterEach(() => {
  vi.restoreAllMocks()
})

async function load(body: Body) {
  // Node has no ProgressEvent, which three's file fetch needs, so only the fetch is replaced: the app's loader parses.
  const loader = useVRMLoader()
  vi.spyOn(loader, 'loadAsync').mockImplementation(url => loader.parseAsync(modelFile(body), url))
  const { _vrm: vrm, _vrmGroup: group } = (await loadVrm('test-rig.vrm', { lookAt: true }))!
  expect(vrm.lookAt != null).toBe(body !== 'VRM 1.0')
  const at = (bone: VRMHumanBoneName) => vrm.humanoid.getRawBoneNode(bone)!.getWorldPosition(new Vector3())
  /** Where the drawn body faces, read from its raw hip joints so that no transform's own report is trusted. */
  const front = () => {
    group.updateMatrixWorld(true)
    return at('leftUpperLeg').sub(at('rightUpperLeg')).cross(new Vector3(0, 1, 0)).normalize()
  }
  return { vrm, group, at, front }
}

/** The front each body shows the window at a saved yaw of 0 and of 30 degrees; issue 551 keeps these as they were. */
const WINDOW_FRONT: Record<Body, { 0: Vector3Tuple, 30: Vector3Tuple }> = {
  'VRM 0.x': { 0: [0, 0, -1], 30: [-0.5, 0, -0.866] },
  'VRM 1.0': { 0: [0, 0, 1], 30: [0.5, 0, 0.866] },
  'VRM 1.0 with look-at': { 0: [0, 0, -1], 30: [0.5, 0, -0.866] },
}

function expectFront(actual: Vector3, expected: Vector3Tuple) {
  expect(actual.distanceTo(new Vector3(...expected))).toBeLessThan(1e-3)
}

describe.each(['VRM 0.x', 'VRM 1.0', 'VRM 1.0 with look-at'] as const)('the facing of a loaded %s', (body) => {
  it.each([-1, 1])('draws her on the stage where the walk reports her and facing the camera, toward %i', async (side) => {
    const { vrm, group, at, front } = await load(body)
    const motion = new VRMMotion(vrm, new AnimationMixer(vrm.scene))
    await motion.setMode('natural')
    turnForStage(group, vrm)
    const leg = motion.travelRoot.legLength
    const play = (seconds: number) => {
      for (let frame = 0; frame < seconds * 60; frame++) {
        motion.update(1 / 60)
        vrm.humanoid.update()
      }
    }
    motion.setTravel({ goal: { x: side * 3 * leg, urgency: 0.5 }, facing: 0 })
    play(8)
    motion.setTravel({ goal: null, facing: 0 })
    play(4)
    const { rootX, mode } = motion.travelRoot
    // The walk reports its arrival on a reversed body too, so the drawn body is read on its own.
    expect(mode).toBe('idle')
    expect(Math.abs(rootX - side * 3 * leg)).toBeLessThan(0.3 * leg)
    expect(front().z).toBeGreaterThan(0.9)
    expect(Math.abs(at('hips').x - rootX)).toBeLessThan(0.1 * leg)
    expect(at('leftFoot').x).toBeGreaterThan(at('rightFoot').x)
    expect(at('leftHand').y).toBeLessThan(at('leftUpperArm').y)
    expect(at('rightHand').y).toBeLessThan(at('rightUpperArm').y)
  })

  it('keeps the window view at every saved yaw, before and after the stage', async () => {
    const { vrm, group, front } = await load(body)
    expectFront(front(), WINDOW_FRONT[body][0])
    for (const yaw of [0, 30] as const) {
      turnForWindow(group, vrm, yaw * Math.PI / 180)
      expectFront(front(), WINDOW_FRONT[body][yaw])
      turnForStage(group, vrm)
      expectFront(front(), [0, 0, 1])
      turnForWindow(group, vrm, yaw * Math.PI / 180)
      expectFront(front(), WINDOW_FRONT[body][yaw])
    }
  })
})
