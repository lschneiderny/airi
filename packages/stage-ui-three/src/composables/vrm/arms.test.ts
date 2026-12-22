import type { VRMHumanBoneName, VRMHumanBones } from '@pixiv/three-vrm-core'

import { VRMSpringBoneCollider, VRMSpringBoneColliderShapeSphere, VRMSpringBoneJoint } from '@pixiv/three-vrm'
import { VRMCore, VRMHumanoid } from '@pixiv/three-vrm-core'
import { loadMotionLibrary } from '@proj-airi/motion-library'
import { AnimationMixer, Bone, BufferGeometry, Float32BufferAttribute, Group, Quaternion, Skeleton, SkinnedMesh, Uint16BufferAttribute, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { VRMArms } from './arms'
import { VRMMotion } from './motion'

type Side = 'left' | 'right'

/**
 * A skinned humanoid in a T-pose facing +Z (or -Z for VRM 0.x), about 1.5 m tall: a trunk tube on the hips, spine and
 * chest, a thigh tube on each upper leg and a tube along each arm. Raw and normalized bones are its own `Bone`s.
 */
function createSkinnedRig(metaVersion: '0' | '1' = '1', options: { trunk?: boolean, trunkWidth?: number } = {}) {
  const flip = metaVersion === '0' ? -1 : 1
  const scene = new Group()
  const nodes: Partial<Record<VRMHumanBoneName, Bone>> = {}
  const bones: Bone[] = []
  const bone = (name: VRMHumanBoneName, parent: Bone | Group, at: [number, number, number], world: [number, number, number]) => {
    const node = new Bone()
    node.name = name
    node.position.set(at[0] * flip, at[1], at[2] * flip)
    node.userData.world = new Vector3(world[0] * flip, world[1], world[2] * flip)
    parent.add(node)
    nodes[name] = node
    bones.push(node)
    return node
  }
  const hips = bone('hips', scene, [0, 0.9, 0], [0, 0.9, 0])
  const spine = bone('spine', hips, [0, 0.1, 0], [0, 1.0, 0])
  const chest = bone('chest', spine, [0, 0.15, 0], [0, 1.15, 0])
  const neck = bone('neck', chest, [0, 0.2, 0], [0, 1.35, 0])
  bone('head', neck, [0, 0.1, 0], [0, 1.45, 0])
  for (const side of ['left', 'right'] as const) {
    const s = side === 'left' ? 1 : -1
    const shoulder = bone(`${side}Shoulder`, chest, [0.04 * s, 0.17, 0], [0.04 * s, 1.32, 0])
    const upper = bone(`${side}UpperArm`, shoulder, [0.13 * s, 0, 0], [0.17 * s, 1.32, 0])
    const lower = bone(`${side}LowerArm`, upper, [0.25 * s, 0, 0], [0.42 * s, 1.32, 0])
    bone(`${side}Hand`, lower, [0.23 * s, 0, 0], [0.65 * s, 1.32, 0])
    const thigh = bone(`${side}UpperLeg`, hips, [0.09 * s, -0.05, 0], [0.09 * s, 0.85, 0])
    const shin = bone(`${side}LowerLeg`, thigh, [0, -0.38, 0], [0.09 * s, 0.47, 0])
    bone(`${side}Foot`, shin, [0, -0.39, 0], [0.09 * s, 0.08, 0])
  }

  const positions: number[] = []
  const skinIndex: number[] = []
  const skinWeight: number[] = []
  const indices: number[] = []
  const ringSize = 16
  /** A tube of rings along an axis: each ring is an ellipse about `centre(t)` across the two other axes. */
  const tube = (owner: (t: number) => Bone, centre: (t: number) => [number, number, number], half: [number, number], axis: 'x' | 'y', rings = 12) => {
    const first = positions.length / 3
    for (let r = 0; r <= rings; r++) {
      const t = r / rings
      const [cx, cy, cz] = centre(t)
      const owned = bones.indexOf(owner(t))
      for (let k = 0; k < ringSize; k++) {
        const a = 2 * Math.PI * k / ringSize
        const u = half[0] * Math.cos(a)
        const v = half[1] * Math.sin(a)
        if (axis === 'y')
          positions.push((cx + u) * flip, cy, (cz + v) * flip)
        else
          positions.push(cx * flip, cy + u, (cz + v) * flip)
        skinIndex.push(owned, 0, 0, 0)
        skinWeight.push(1, 0, 0, 0)
      }
    }
    for (let r = 0; r < rings; r++) {
      for (let k = 0; k < ringSize; k++) {
        const a = first + r * ringSize + k
        const b = first + r * ringSize + (k + 1) % ringSize
        indices.push(a, b, a + ringSize, b, b + ringSize, a + ringSize)
      }
    }
  }
  if (options.trunk !== false) {
    tube(t => t < 0.2 ? nodes.hips! : t < 0.5 ? nodes.spine! : nodes.chest!, t => [0, 0.85 + 0.5 * t, 0], [options.trunkWidth ?? 0.13, 0.09], 'y')
    for (const side of ['left', 'right'] as const) {
      const s = side === 'left' ? 1 : -1
      tube(() => nodes[`${side}UpperLeg`]!, t => [0.09 * s, 0.85 - 0.36 * t, 0], [0.065, 0.065], 'y')
    }
  }
  for (const side of ['left', 'right'] as const) {
    const s = side === 'left' ? 1 : -1
    tube(t => t < 0.5 ? nodes[`${side}UpperArm`]! : nodes[`${side}LowerArm`]!, t => [(0.17 + 0.5 * t) * s, 1.32, 0], [0.035, 0.035], 'x')
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3))
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(skinIndex, 4))
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(skinWeight, 4))
  geometry.setIndex(indices)
  const mesh = new SkinnedMesh(geometry)
  scene.add(mesh)
  scene.updateMatrixWorld(true)
  mesh.bind(new Skeleton(bones))

  const human = (name: VRMHumanBoneName) => ({ node: nodes[name]! })
  const required = ['hips', 'spine', 'head', 'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightUpperArm', 'rightLowerArm', 'rightHand'] as const
  const humanBones: VRMHumanBones = {
    ...Object.fromEntries(required.map(name => [name, human(name)])) as Record<typeof required[number], { node: Bone }>,
    chest: human('chest'),
    neck: human('neck'),
    leftShoulder: human('leftShoulder'),
    rightShoulder: human('rightShoulder'),
  }
  const humanoid = new VRMHumanoid(humanBones)
  scene.add(humanoid.normalizedHumanBonesRoot)
  const vrm = new VRMCore({ scene, humanoid, meta: { metaVersion, name: 'Test rig', authors: ['AIRI'], licenseUrl: 'https://opensource.org/license/mit' } })
  const group = new Group()
  group.add(scene)
  return { vrm, group, nodes }
}

/** Turns a raw upper arm about its shoulder so the arm hangs `degrees` below horizontal, swung `forward` degrees ahead. */
function hang(nodes: Partial<Record<VRMHumanBoneName, Bone>>, side: Side, degrees: number, forward = 0) {
  // The arm's own direction along X: a VRM 0.x rig is mirrored.
  const s = Math.sign(nodes[`${side}LowerArm`]!.position.x)
  const down = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -s * degrees * Math.PI / 180)
  const swing = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -s * forward * Math.PI / 180)
  nodes[`${side}UpperArm`]!.quaternion.copy(swing.multiply(down))
}

/** Bends the raw forearm about the upper arm's own forward axis, in toward the trunk for an arm that hangs. */
function bend(nodes: Partial<Record<VRMHumanBoneName, Bone>>, side: Side, degrees: number) {
  const s = Math.sign(nodes[`${side}Hand`]!.position.x)
  nodes[`${side}LowerArm`]!.quaternion.setFromAxisAngle(new Vector3(0, 0, 1), s * degrees * Math.PI / 180)
}

const OPTIONS = { animation: false, hangRad: 0.2 }

describe('vRMArms', () => {
  it('reads a T-pose and an arm hanging clear of the body as 0', () => {
    const { vrm, nodes } = createSkinnedRig()
    const arms = new VRMArms(vrm, null)
    const tPose = arms.measure(OPTIONS)!
    expect(tPose.bodyModel.volumes).toBeGreaterThan(0)
    expect(tPose.penetration).toEqual({ left: 0, right: 0 })
    hang(nodes, 'left', 45)
    hang(nodes, 'right', 45)
    expect(arms.measure(OPTIONS)!.penetration).toEqual({ left: 0, right: 0 })
  })

  it('finds an arm swung in across the hips on that side only, deeper the further in it goes', () => {
    const { vrm, nodes } = createSkinnedRig()
    const arms = new VRMArms(vrm, null)
    // Past straight down, the elbow and the hand cross into the hips and the thigh.
    hang(nodes, 'left', 105)
    const across = arms.measure(OPTIONS)!
    expect(across.penetration.left).toBeGreaterThan(0.01)
    expect(across.penetration.right).toBe(0)
    hang(nodes, 'left', 120)
    expect(arms.measure(OPTIONS)!.penetration.left).toBeGreaterThan(across.penetration.left)
  })

  it('reads the same overlap wherever her root walks and whichever way she faces, on VRM 0.x and 1.0', () => {
    const readings = (['1', '0'] as const).map((version) => {
      const { vrm, nodes } = createSkinnedRig(version)
      const arms = new VRMArms(vrm, null)
      hang(nodes, 'right', 110)
      const still = arms.measure(OPTIONS)!.penetration.right
      vrm.scene.position.set(1.7, 0, -0.4)
      vrm.scene.rotation.y = 2.1
      const moved = arms.measure(OPTIONS)!.penetration.right
      expect(moved).toBeCloseTo(still, 6)
      return still
    })
    expect(readings[0]).toBeGreaterThan(0)
    expect(readings[1]).toBeCloseTo(readings[0], 4)
  })

  it('measures the head against the author\'s spring colliders, and reports it unavailable without them', () => {
    const { vrm, nodes } = createSkinnedRig()
    expect(new VRMArms(vrm, null).measure(OPTIONS)!.headPenetration).toBeNull()
    const collider = new VRMSpringBoneCollider(new VRMSpringBoneColliderShapeSphere({ radius: 0.09, offset: new Vector3(0, 0.05, 0) }))
    nodes.head!.add(collider)
    const arms = new VRMArms(vrm, { joints: new Set(), colliders: [collider] })
    expect(arms.measure(OPTIONS)!.headPenetration).toEqual({ left: 0, right: 0 })
    // The left arm raised straight up, the forearm bent over the top of the head.
    hang(nodes, 'left', -90)
    bend(nodes, 'left', 90)
    const over = arms.measure(OPTIONS)!
    expect(over.headPenetration!.left).toBeGreaterThan(0)
    expect(over.headPenetration!.right).toBe(0)
    expect(over.penetration.left).toBe(0)
    expect(over.clothContact).toBeNull()
    // three-vrm keeps a collider's radius in world units: on a head scaled 2x, with the sphere held where it was, the reading stays.
    nodes.head!.scale.setScalar(2)
    collider.position.set(0, -0.025, 0)
    expect(arms.measure(OPTIONS)!.headPenetration!.left).toBeCloseTo(over.headPenetration!.left, 6)
  })

  it('measures cloth contact at a spring\'s posed tail, not at its pivot', () => {
    const { vrm, nodes } = createSkinnedRig()
    // A coat spring on the hips whose pivot sits 0.42 below the T-pose elbow and whose tail reaches up onto it.
    const pivot = new Bone()
    pivot.position.set(0.42, 0, 0)
    nodes.hips!.add(pivot)
    const tip = new Bone()
    tip.position.set(0, 0.42, 0)
    pivot.add(tip)
    vrm.scene.updateMatrixWorld(true)
    const joint = new VRMSpringBoneJoint(pivot, tip, { hitRadius: 0.02 })
    // The loader does this once the model is placed; it records the tail the spring collides at.
    joint.setInitState()
    const arms = new VRMArms(vrm, { joints: new Set([joint]), colliders: [] })
    expect(arms.measure(OPTIONS)!.clothContact!.left).toBeCloseTo(0.02, 3)
    expect(arms.measure(OPTIONS)!.clothContact!.right).toBe(0)
    hang(nodes, 'left', 45)
    expect(arms.measure(OPTIONS)!.clothContact!.left).toBe(0)
  })

  it('reads a hand-set matrix, a bone moved to another parent and a node\'s own matrix update as a whole-scene update would', () => {
    const { vrm, nodes } = createSkinnedRig()
    const arms = new VRMArms(vrm, null)
    arms.measure(OPTIONS)
    const settled = () => {
      vrm.scene.updateMatrixWorld(true)
      return arms.measure(OPTIONS)
    }
    // A hand-set matrix swings the left arm in across the hips.
    const upper = nodes.leftUpperArm!
    upper.matrixAutoUpdate = false
    upper.matrix.compose(upper.position, new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -110 * Math.PI / 180), upper.scale)
    const handSet = arms.measure(OPTIONS)!
    expect(handSet.penetration.left).toBeGreaterThan(0.01)
    expect(handSet).toEqual(settled())
    // The right forearm moved onto the hips, its elbow beside them.
    const forearm = nodes.rightLowerArm!
    forearm.position.set(-0.12, 0.1, 0)
    nodes.hips!.add(forearm)
    const moved = arms.measure(OPTIONS)!
    expect(moved.penetration.right).toBeGreaterThan(0)
    expect(moved).toEqual(settled())
    // A node with its own update keeps running it, and the reading still follows the pose.
    let ownUpdates = 0
    nodes.spine!.updateMatrixWorld = function (force?: boolean) {
      ownUpdates++
      Bone.prototype.updateMatrixWorld.call(this, force)
    }
    upper.matrixAutoUpdate = true
    hang(nodes, 'left', 45)
    const own = arms.measure(OPTIONS)!
    expect(ownUpdates).toBe(1)
    expect(own.penetration.left).toBe(0)
  })

  it('reports nothing rather than a clear arm when the meshes give no body to measure', () => {
    const { vrm } = createSkinnedRig('1', { trunk: false })
    expect(new VRMArms(vrm, null).measure(OPTIONS)).toBeNull()
  })

  it('reports the animation clip owning the arms', () => {
    const { vrm } = createSkinnedRig()
    const reading = new VRMArms(vrm, null).measure({ animation: true, hangRad: 0 })!
    expect(reading.weight).toBe(0)
    expect(reading.owned.leftArm).toBe(1)
    expect(reading.hangDeg).toBe(90)
    expect(reading.correctionDeg).toBeNull()
  })

  it.each(['1', '0'] as const)('keeps Natural\'s arms clear of a trunk too wide for the calibrated hang, as she shifts her weight (VRM %s)', async (metaVersion) => {
    const wide = { trunkWidth: 0.19 }
    // The calibrated hang alone, on the rig's raw bones, rests the forearm inside the trunk.
    const posed = createSkinnedRig(metaVersion, wide)
    const calibrated = new VRMMotion(posed.vrm, new AnimationMixer(posed.vrm.scene)).rig!.arms!.hang
    const plain = new VRMArms(posed.vrm, null)
    for (const side of ['left', 'right'] as const)
      hang(posed.nodes, side, 90 - calibrated * 180 / Math.PI)
    expect(plain.measure(OPTIONS)!.penetration.left).toBeGreaterThan(0.01)

    const { vrm } = createSkinnedRig(metaVersion, wide)
    const library = await loadMotionLibrary()
    const motion = new VRMMotion(vrm, new AnimationMixer(vrm.scene), { loadLibrary: async () => library })
    expect(new Set(motion.rig!.body!.map(volume => volume.bone))).toEqual(new Set(['hips', 'spine', 'chest', 'leftUpperLeg', 'rightUpperLeg']))
    await motion.setMode('natural')
    let worst = 0
    for (let frame = 0; frame < 20 * 60; frame++) {
      motion.update(1 / 60)
      vrm.humanoid.update()
      if (frame % 6 !== 0)
        continue
      const { penetration } = motion.takeArms()!
      worst = Math.max(worst, penetration.left, penetration.right)
    }
    expect(worst).toBe(0)
  })
})
