import type { VRMHumanBoneName } from '@pixiv/three-vrm-core'
import type { StageTravelRequest } from '@proj-airi/motion-driver-humanoid/library'
import type { Vector3Tuple } from 'three'

import { createStageTravel, heldPivots } from '@proj-airi/motion-driver-humanoid/library'
import { loadMotionLibrary } from '@proj-airi/motion-library'
import { AnimationMixer, Object3D, Vector3 } from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { loadVrm } from './core'
import { pointAhead, turnForStage, turnForWindow } from './facing'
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
    // The motion reports which feet are planted, but not where. The same travel on the same rig says where.
    const reference = createStageTravel({ library: await loadMotionLibrary(), rig: motion.rig!, seed: 1 })
    const pivots = heldPivots(motion.rig!)
    const fileFront = body === 'VRM 0.x' ? -1 : 1
    /**
     * Plays one stage request. Over all its frames it returns the modes, the points stood on and how far at most the
     * drawn body is from the report: hips and planted points in leg lengths, facing in degrees.
     */
    const play = (seconds: number, request: StageTravelRequest) => {
      motion.setTravel(request)
      const seen = { modes: new Set<string>(), pivots: new Set<string>(), hips: 0, facing: 0, planted: 0 }
      for (let frame = 0; frame < seconds * 60; frame++) {
        motion.update(1 / 60)
        vrm.humanoid.update()
        motion.measure()
        const { root, mode, feet } = motion.takeMeasure()!
        const { report, root: referenceRoot } = reference.step(1 / 60, { act: null, look: null, speech: null }, request)
        expect(root).toEqual(referenceRoot)
        seen.modes.add(mode)
        seen.facing = Math.max(seen.facing, front().angleTo(new Vector3(Math.sin(root.yaw), 0, Math.cos(root.yaw))) * 180 / Math.PI)
        const hips = at('hips')
        seen.hips = Math.max(seen.hips, Math.hypot(hips.x - root.x, hips.z - root.z) / leg)
        for (const side of ['left', 'right'] as const) {
          const anchor = report.anchors[side]
          expect(feet.pivots[side] === null).toBe(anchor === null)
          if (!anchor)
            continue
          // The solver holds a flat foot by its heel.
          const pivot = anchor.pivot === 'flat' ? 'heel' : anchor.pivot
          const [x, y, z] = pivots[side][pivot].offset
          const drawn = vrm.humanoid.getRawBoneNode(`${side}Foot`)!.localToWorld(new Vector3(x * fileFront, y, z * fileFront))
          seen.pivots.add(`${side} ${pivot}`)
          seen.planted = Math.max(seen.planted, drawn.distanceTo(new Vector3(...anchor.point)) / leg)
        }
      }
      return seen
    }
    const walk = play(8, { goal: { x: side * 3 * leg, urgency: 0.5 }, facing: 0 })
    const turn = play(4, { goal: null, facing: 0 })
    // The root is the point under her hips, so only rounding separates the two.
    const hips = 1e-9
    // The library's rotations are up to 3e-5 off unit length, which moves a foot on these legs by up to 7.1e-6.
    const planted = 1e-5
    // The strides swing her pelvis about 5 degrees off her heading; a reversed or sideways body is 90 degrees or more off.
    const facing = 15
    expect([...walk.modes]).toEqual(expect.arrayContaining(['starting', 'walking', 'stopping']))
    expect([...walk.pivots].sort()).toEqual(['left ball', 'left heel', 'right ball', 'right heel'])
    expect(walk.hips).toBeLessThan(hips)
    expect(walk.facing).toBeLessThan(facing)
    expect(walk.planted).toBeLessThan(planted)
    expect(turn.modes).toContain('turning')
    expect([...turn.pivots]).toEqual(expect.arrayContaining(['left heel', 'right heel']))
    expect(turn.hips).toBeLessThan(hips)
    expect(turn.facing).toBeLessThan(facing)
    expect(turn.planted).toBeLessThan(planted)
    const { rootX, mode } = motion.travelRoot
    // The walk reports its arrival on a reversed body too, so the drawn body is read on its own.
    expect(mode).toBe('idle')
    expect(Math.abs(rootX - side * 3 * leg)).toBeLessThan(0.3 * leg)
    expect(front().z).toBeGreaterThan(0.9)
    expect(at('leftFoot').x).toBeGreaterThan(at('rightFoot').x)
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

it.each(['VRM 0.x', 'VRM 1.0 with look-at'] as const)('keeps the look-at yaw of a %s small toward the point ahead of her body as she stands, turns and walks on the stage', async (body) => {
  const { vrm, group, front } = await load(body)
  const motion = new VRMMotion(vrm, new AnimationMixer(vrm.scene))
  await motion.setMode('natural')
  turnForStage(group, vrm)
  const lookAt = vrm.lookAt!
  lookAt.target = new Object3D()
  // Far along a row of displays, where a point that follows only her heading lies 31 degrees aside.
  motion.place(60)
  /** The widest look-at yaw, in degrees from straight ahead of the head, over the last second of `seconds`. */
  const play = (seconds: number) => {
    let widest = 0
    for (let frame = 0; frame < seconds * 60; frame++) {
      motion.update(1 / 60)
      pointAhead(vrm, 1.5, lookAt.target!.position)
      vrm.humanoid.update()
      lookAt.update(1 / 60)
      if (frame >= (seconds - 1) * 60)
        widest = Math.max(widest, Math.abs(lookAt.yaw))
    }
    return widest
  }

  expect(play(3)).toBeLessThan(5)
  expect(front().z).toBeGreaterThan(0.9)
  motion.setTravel({ goal: null, facing: Math.PI / 2 })
  expect(play(6)).toBeLessThan(5)
  expect(front().x).toBeGreaterThan(0.9)
  motion.setTravel({ goal: { x: 0, urgency: 0.5 }, facing: 0 })
  // The walk turns her head on her body by itself, so only a look over her shoulder fails here.
  expect(play(8)).toBeLessThan(20)
  expect(front().x).toBeLessThan(-0.7)
  expect(motion.travelRoot.mode).not.toBe('idle')
})
