import type { MMDBodyInput } from './index'

import { MMD, PmxObject } from '@moeru/three-mmd'
import { NaturalMotion } from '@proj-airi/motion-driver-natural/natural-motion'
import { AnimationMixer, Bone, BufferGeometry, Float32BufferAttribute, MeshBasicMaterial, Quaternion, Skeleton, SkinnedMesh, Uint16BufferAttribute, Vector3 } from 'three'

import { createModel } from '../__fixtures__/model'
import { MMDFramePipeline } from '../frame-pipeline'
import { readMMDRigProfile } from '../rig'
import { composeMMDStages } from '../stage-composition'
import { MMDBody } from './index'

/**
 * Both legs, positive post-parse knees, and a nonidentity IK parent. No model assets. `hair` adds a physics pendulum
 * behind the head: a follow-bone body on the head and a dynamic body on `髪`, joined by a spring joint. `arms` (default true) adds
 * A-pose arms at 36 degrees below horizontal with thumb and index finger chains (the index has a Carlotta-style `０` metacarpal),
 * `hand` replaces those chains with a whole hand (`FixtureHand`), `twist` adds twist bones (`FixtureTwist`), and `bodies` adds a torso capsule, a hip box
 * and a physics skirt sphere, the author's rigid bodies. `skin` gives the mesh a surface for the body model: hips 1.3 to each side, a trunk 1.1
 * to each side, a head, and each `FixtureShell` given.
 */
/** Natural fixates the cursor at `point`; the camera sits ahead of the fixture's head. */
export function cursorAt(intent: MMDBodyInput['intent'], point: Vector3): Pick<MMDBodyInput, 'intent' | 'points'> {
  return { intent: { ...intent, gaze: { ...intent.gaze, on: 'cursor' } }, points: { cursor: point, chat: null, camera: new Vector3(0, 21, 40) } }
}

export function bodyFixture(eyeBindYaw = 0, kneeMax = Math.PI, options: { hair?: boolean, arms?: boolean, hand?: FixtureHand, twist?: FixtureTwist, bodies?: boolean, extraBodies?: ExtraBody[], spine?: 1 | 2 | 3 | 4, toes?: boolean | { height: number }, toeIk?: boolean, groove?: boolean, skin?: boolean | FixtureShell[] } = {}) {
  const mesh = new SkinnedMesh(new BufferGeometry(), new MeshBasicMaterial())
  const definitions: Array<{ name: string, parent: number, position: [number, number, number], axisLimit?: [number, number, number], append?: { parent: string, ratio: number } }> = [
    { name: 'センター', parent: -1, position: [0, 10, 0] },
    // Without `groove` the bone keeps its place in the hierarchy under a name no rig reads, so the center carries the pelvis.
    { name: options.groove === false ? '中間' : 'グルーブ', parent: 0, position: [0, 0, 0] },
    { name: '下半身', parent: 1, position: [0, 1, 0] },
    { name: '上半身', parent: 1, position: [0, 2, 0] },
    { name: '上半身2', parent: 3, position: [0, 3, 0] },
    { name: '首', parent: 4, position: [0, 2, 0] },
    { name: '頭', parent: 5, position: [0, 1, 0] },
    { name: '左目', parent: 6, position: [0.4, 0.8, 0.5] },
    { name: '右目', parent: 6, position: [-0.4, 0.8, 0.5] },
    { name: '左足', parent: 2, position: [1, 0, 0] },
    { name: '左ひざ', parent: 9, position: [0, -5, -0.1] },
    { name: '左足首', parent: 10, position: [0, -5, 0.1] },
    { name: '右足', parent: 2, position: [-1, 0, 0] },
    { name: '右ひざ', parent: 12, position: [0, -5, -0.1] },
    { name: '右足首', parent: 13, position: [0, -5, 0.1] },
    { name: 'IK親', parent: -1, position: [3, 0, 2] },
    { name: '左足ＩＫ', parent: 15, position: [-2, 1, -2] },
    { name: '右足ＩＫ', parent: 15, position: [-4, 1, -2] },
    ...options.hair ? [{ name: '髪', parent: 6, position: [0, -2, -1] as [number, number, number] }] : [],
  ]
  // The body performer needs both arms, as every humanoid MMD rig has; `arms: false` builds a rig without them.
  if (options.arms ?? true) {
    for (const entry of armDefinitions(options.hand, options.twist)) {
      const parent = definitions.findIndex(({ name }) => name === entry.parent)
      definitions.push({ ...entry, parent })
    }
  }
  if (options.bodies)
    definitions.push({ name: 'スカート', parent: 2, position: [0, -1, 0] })
  // `spine` sets the bones on the neck's parent path: 上半身 alone, the default 上半身 and 上半身2, or one or two more
  // links above 上半身2. The neck keeps its world position.
  const neck = definitions[5]
  if (options.spine === 1)
    definitions[5] = { ...neck, parent: 3, position: [0, 5, 0] }
  if (options.spine === 3 || options.spine === 4) {
    const links = options.spine - 2
    let parent = 4
    for (let link = 1; link <= links; link++) {
      definitions.push({ name: `上半身${link + 2}`, parent, position: [0, 2 / (links + 1), 0] })
      parent = definitions.length - 1
    }
    definitions[5] = { ...neck, parent, position: [0, 2 / (links + 1), 0] }
  }
  // `toes` appends the つま先 bones one unit below and 1.5 ahead of each ankle, on the floor, or `height` above it, after
  // every indexed bone. `toeIk` adds
  // them with a つま先ＩＫ under each leg IK bone that turns the ankle, so the leg IK bone's rotation sets the foot's turn.
  if (options.toes || options.toeIk) {
    for (const side of ['左', '右'])
      definitions.push({ name: `${side}つま先`, parent: definitions.findIndex(definition => definition.name === `${side}足首`), position: [0, -1 + (typeof options.toes === 'object' ? options.toes.height : 0), 1.5] })
  }
  if (options.toeIk) {
    for (const side of ['左', '右'])
      definitions.push({ name: `${side}つま先ＩＫ`, parent: definitions.findIndex(definition => definition.name === `${side}足ＩＫ`), position: [0, 0, 0] })
  }
  const boneIndex = (name: string) => definitions.findIndex(definition => definition.name === name)
  const bones = definitions.map(({ name, position }) => {
    const bone = new Bone()
    bone.name = name
    bone.position.fromArray(position)
    return bone
  })
  definitions.forEach(({ parent }, index) => (parent < 0 ? mesh : bones[parent]).add(bones[index]))
  bones[15].quaternion.setFromAxisAngle(new Vector3(0, 1, 0), 0.4)
  bones[16].position.applyQuaternion(bones[15].quaternion.clone().invert())
  bones[17].position.applyQuaternion(bones[15].quaternion.clone().invert())
  // Foot contact writes the leg IK bones' world turn from the identity, as PMX bones bind, so the toe IK sits at the toe
  // in mesh axes; the IK parent's turn then reaches the toe target only through the leg IK bone's world turn.
  if (options.toeIk) {
    mesh.updateMatrixWorld(true)
    for (const side of ['左', '右'])
      bones[boneIndex(`${side}つま先ＩＫ`)]!.position.copy(bones[boneIndex(`${side}つま先`)]!.getWorldPosition(new Vector3()).sub(bones[boneIndex(`${side}足ＩＫ`)]!.getWorldPosition(new Vector3())))
  }
  for (const index of [7, 8])
    bones[index].quaternion.setFromAxisAngle(new Vector3(0, 1, 0), eyeBindYaw)
  mesh.updateMatrixWorld(true)
  mesh.bind(new Skeleton(bones))
  if (options.skin) {
    const shells: FixtureShell[] = [
      { bone: '下半身', fromY: 9.6, toY: 11.4, halfWidth: 1.3, halfDepth: 0.9 },
      { bone: '上半身', fromY: 11.6, toY: 14.8, halfWidth: 1.1, halfDepth: 0.8 },
      { bone: '上半身2', fromY: 15, toY: 16.4, halfWidth: 1.1, halfDepth: 0.8 },
      { bone: '頭', fromY: 18, toY: 19.6, halfWidth: 0.7, halfDepth: 0.7 },
      ...Array.isArray(options.skin) ? options.skin : [],
    ]
    const positions: number[] = []
    const skinIndices: number[] = []
    const skinWeights: number[] = []
    for (const part of shells) {
      const bone = definitions.findIndex(definition => definition.name === part.bone)
      for (let y = part.fromY; y <= part.toY + 1e-9; y += 0.1) {
        for (let k = 0; k < 24; k++) {
          positions.push((part.x ?? 0) + part.halfWidth * Math.cos(Math.PI * k / 12), y, part.halfDepth * Math.sin(Math.PI * k / 12))
          skinIndices.push(bone, 0, 0, 0)
          skinWeights.push(1, 0, 0, 0)
        }
      }
    }
    mesh.geometry.setAttribute('position', new Float32BufferAttribute(positions, 3))
    mesh.geometry.setAttribute('skinIndex', new Uint16BufferAttribute(skinIndices, 4))
    mesh.geometry.setAttribute('skinWeight', new Float32BufferAttribute(skinWeights, 4))
  }
  const shell = createModel()
  const toeIks = options.toeIk ? new Map(['左', '右'].map(side => [boneIndex(`${side}つま先ＩＫ`), { target: boneIndex(`${side}つま先`), ankle: boneIndex(`${side}足首`) }])) : new Map<number, { target: number, ankle: number }>()
  const isIk = (index: number) => index === 16 || index === 17 || toeIks.has(index)
  const pmx: PmxObject = {
    ...shell.pmx,
    bones: definitions.map(({ name, parent, axisLimit, append }, index) => ({
      ...shell.pmx.bones[0],
      name,
      parentBoneIndex: parent,
      position: bones[index].getWorldPosition(new Vector3()).toArray(),
      transformOrder: index,
      flag: (isIk(index) ? PmxObject.Bone.Flag.IsIkEnabled : 0) | (append ? PmxObject.Bone.Flag.HasAppendRotate : 0) | (axisLimit ? PmxObject.Bone.Flag.HasAxisLimit : 0),
      axisLimit,
      appendTransform: append && { parentIndex: definitions.findIndex(definition => definition.name === append.parent), ratio: append.ratio },
      ik: toeIks.has(index)
        ? { target: toeIks.get(index)!.target, iteration: 3, rotationConstraint: 4, links: [{ target: toeIks.get(index)!.ankle, limitation: undefined }] }
        : isIk(index)
          ? {
              target: index === 16 ? 11 : 14,
              iteration: 64,
              rotationConstraint: Math.PI / 4,
              links: [
                { target: index === 16 ? 10 : 13, limitation: { minimumAngle: [0.0087, 0, 0], maximumAngle: [kneeMax, 0, 0] } },
                { target: index === 16 ? 9 : 12, limitation: undefined },
              ],
            }
          : undefined,
    })),
    ...options.hair ? hairPhysics() : {},
    ...options.bodies
      ? { rigidBodies: [...options.hair ? hairPhysics().rigidBodies : [], ...bodyColliders(name => definitions.findIndex(definition => definition.name === name), options.extraBodies ?? [])] }
      : {},
  }
  shell.dispose()
  const mmd = new MMD(pmx, mesh)
  const mixer = new AnimationMixer(mesh)
  const pipeline = new MMDFramePipeline({ mmd, mixer })
  pipeline.options.physics = false
  const rig = readMMDRigProfile(pmx)
  // A real Natural intent at rest: head attitude and posture scales come from the controller, as in the scene.
  const natural = new NaturalMotion({ seed: 1 })
  natural.advance(0)
  const input: MMDBodyInput = {
    enabled: true,
    rootMotion: false,
    disableFootContact: false,
    disableLookAt: false,
    stanceClips: new Set(),
    dragging: false,
    points: null,
    intent: natural.bodyIntent(),
    frame: {
      pose: { headX: 0, headY: 0, headZ: 0, bodyX: 0, bodyY: 0, bodyZ: 0, eyeX: 0, eyeY: 0 },
      fixation: { x: 0, y: 0 },
      face: { eyeOpenMultiplier: 1, eyeOpenHint: 0, browY: 0, browAngle: 0, browLY: 0, browRY: 0, browLAngle: 0, browRAngle: 0, eyeSmile: 0, mouthForm: 0, silentMouthOpen: 0, cheek: 0 },
      blink: { blinkFactor: 1 },
      breath: { value: 0.45, headY: 0 },
    },
  }
  let current = input
  const body = new MMDBody(mmd, rig, {
    modelKey: 'body-test',
    input: () => current,
    root: { setPose: (x, yaw, z) => {
      mesh.position.x = x
      mesh.position.z = z
      mesh.rotation.y = yaw
      mesh.updateMatrixWorld(true)
    } },
  })
  const setInput = (next: Partial<MMDBodyInput>) => {
    current = { ...current, ...next }
  }
  /** Mirrors `MMD.vue`'s `setRootX`: a drag or teleport moves the root to `x` on the ground line, re-bases the body, and only a teleport resets physics. */
  const setRootX = (x: number, { teleport }: { teleport: boolean }) => {
    mesh.position.x = x
    mesh.position.z = 0
    mesh.updateMatrixWorld(true)
    body.rebase(x)
    if (teleport)
      pipeline.requestPhysicsReset()
  }
  // The scene's stage list, with every host stage inert.
  const stages = composeMMDStages({ body, host: {} })
  pipeline.poseStages.push(...stages.pose)
  pipeline.surfaceStages.push(...stages.surface)
  const bone = (name: string) => {
    const found = bones.find(bone => bone.name === name)
    if (!found)
      throw new TypeError(`Missing fixture bone ${name}`)
    return found
  }
  return { mmd, mesh, bones, bone, mixer, pipeline, body, rig, input, setInput, setRootX, identity: new Quaternion() }
}

/**
 * A whole bind hand for the fixture: five fingers with tip bones, built along the forearm with the index finger forward
 * and the palm facing down and in, then bent and turned at bind by these angles in radians. `wrist` flexes the hand
 * toward the palm, `roll` turns it about its own axis, `tilt` flexes every finger at its knuckle, and `fan` turns the
 * index finger toward the thumb and the ring and little fingers away by one and two times it.
 */
export interface FixtureHand {
  wrist?: number
  roll?: number
  tilt?: number
  fan?: number
}

/** Wrist-relative bind points of a `FixtureHand` on the left side: chains from the wrist, each ending at its tip bone. */
function handChains(hand: FixtureHand, forearm: Vector3): Array<{ names: string[], points: Vector3[] }> {
  // Hand axes: x along the forearm, z forward (the index side of the left hand), the palm toward -y.
  const z = new Vector3(0, 0, 1)
  const y = z.clone().cross(forearm)
  const turn = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), hand.roll ?? 0).multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, -1), hand.wrist ?? 0))
  const place = (p: Vector3) => {
    const local = p.clone().applyQuaternion(turn)
    return forearm.clone().multiplyScalar(local.x).addScaledVector(y, local.y).addScaledVector(z, local.z)
  }
  const finger = (stem: string, across: number, spread: number) => {
    const direction = new Vector3(1, 0, 0).applyAxisAngle(new Vector3(0, 0, -1), hand.tilt ?? 0).applyAxisAngle(new Vector3(0, -1, 0), spread)
    const knuckle = new Vector3(1, 0, across)
    return { names: ['１', '２', '３', '３先'].map(joint => `${stem}${joint}`), points: [0, 0.4, 0.7, 0.9].map(at => place(knuckle.clone().addScaledVector(direction, at))) }
  }
  const fan = hand.fan ?? 0
  return [
    { names: ['親指０', '親指１', '親指２', '親指２先'], points: [[0.2, -0.1, 0.4], [0.5, -0.2, 0.6], [0.75, -0.3, 0.7], [0.95, -0.35, 0.75]].map(([px, py, pz]) => place(new Vector3(px, py, pz))) },
    finger('人指', 0.25, fan),
    finger('中指', 0, 0),
    finger('薬指', -0.2, -fan),
    finger('小指', -0.4, -2 * fan),
  ]
}

/**
 * Twist bones for the fixture's arms, as library rigs carry them: `腕捩` 0.6 along the upper arm and parent of the elbow,
 * `手捩` 0.6 along the forearm and parent of the hand, each with a PMX fixed axis pointing back up its segment (as the
 * parser leaves real axes) and a `捩2` grant child turning by half of it. `offset` moves `腕捩` off the segment line
 * toward +Z by that share of the segment, and `tilt` turns its fixed axis off the segment toward +Z, radians. Without
 * `fixedAxis` (default true) neither bone has a fixed axis.
 */
export interface FixtureTwist {
  offset?: number
  tilt?: number
  fixedAxis?: boolean
}

interface ArmDefinition {
  name: string
  parent: string
  position: [number, number, number]
  axisLimit?: [number, number, number]
  append?: { parent: string, ratio: number }
}

/** Bind offsets of the A-pose arms: 3-unit segments 36 degrees below horizontal on both sides. */
function armDefinitions(hand?: FixtureHand, twist?: FixtureTwist): ArmDefinition[] {
  const segment: [number, number, number] = [3 * Math.cos(0.2 * Math.PI), -3 * Math.sin(0.2 * Math.PI), 0]
  return (['左', '右'] as const).flatMap((prefix) => {
    const sign = prefix === '左' ? 1 : -1
    const mirror = ([x, y, z]: [number, number, number]): [number, number, number] => [sign * x, y, z]
    const arm: ArmDefinition[] = [
      { name: `${prefix}肩`, parent: '上半身2', position: mirror([0.5, 1, 0]) },
      { name: `${prefix}腕`, parent: `${prefix}肩`, position: mirror([1, 0, 0]) },
      { name: `${prefix}ひじ`, parent: `${prefix}腕`, position: mirror(segment) },
      { name: `${prefix}手首`, parent: `${prefix}ひじ`, position: mirror(segment) },
    ]
    if (twist) {
      const along = new Vector3(...segment)
      const upper = along.clone().multiplyScalar(0.6).add(new Vector3(0, 0, (twist.offset ?? 0) * 3))
      const lower = along.clone().multiplyScalar(0.6)
      const axis = (tilt: number): [number, number, number] | undefined => {
        if (twist.fixedAxis === false)
          return undefined
        const direction = along.clone().normalize()
        return mirror(direction.applyAxisAngle(direction.clone().cross(new Vector3(0, 0, 1)).normalize(), -tilt).negate().toArray())
      }
      arm.splice(2, 2, { name: `${prefix}腕捩`, parent: `${prefix}腕`, position: mirror(upper.toArray()), axisLimit: axis(twist.tilt ?? 0) }, { name: `${prefix}腕捩2`, parent: `${prefix}腕`, position: mirror(upper.toArray()), append: { parent: `${prefix}腕捩`, ratio: 0.5 } }, { name: `${prefix}ひじ`, parent: `${prefix}腕捩`, position: mirror(along.clone().sub(upper).toArray()) }, { name: `${prefix}手捩`, parent: `${prefix}ひじ`, position: mirror(lower.toArray()), axisLimit: axis(0) }, { name: `${prefix}手捩2`, parent: `${prefix}ひじ`, position: mirror(lower.toArray()), append: { parent: `${prefix}手捩`, ratio: 0.5 } }, { name: `${prefix}手首`, parent: `${prefix}手捩`, position: mirror(along.clone().sub(lower).toArray()) })
    }
    if (hand) {
      return [...arm, ...handChains(hand, new Vector3(...segment).normalize()).flatMap(({ names, points }) => names.map((name, k) => ({
        name: `${prefix}${name}`,
        parent: k === 0 ? `${prefix}手首` : `${prefix}${names[k - 1]}`,
        position: mirror(points[k].clone().sub(k === 0 ? new Vector3() : points[k - 1]).toArray()),
      })))]
    }
    return [
      ...arm,
      { name: `${prefix}親指０`, parent: `${prefix}手首`, position: mirror([0.2, -0.1, 0.2]) },
      { name: `${prefix}親指１`, parent: `${prefix}親指０`, position: mirror([0.3, -0.1, 0.3]) },
      { name: `${prefix}親指２`, parent: `${prefix}親指１`, position: mirror([0.2, -0.1, 0.3]) },
      { name: `${prefix}人指０`, parent: `${prefix}手首`, position: mirror([0.4, -0.1, 0]) },
      { name: `${prefix}人指１`, parent: `${prefix}人指０`, position: mirror([0.3, -0.1, 0]) },
      { name: `${prefix}人指２`, parent: `${prefix}人指１`, position: mirror([0.3, -0.1, 0]) },
      { name: `${prefix}人指３`, parent: `${prefix}人指２`, position: mirror([0.2, -0.1, 0]) },
    ]
  })
}

/** A tube of mesh surface skinned to one fixture bone: rings 0.1 apart between two heights, centred on `x`. */
export interface FixtureShell {
  bone: string
  fromY: number
  toY: number
  halfWidth: number
  halfDepth: number
  x?: number
}

/** A sphere on a fixture bone, an author's rigid body: kinematic unless `dynamic`. */
export interface ExtraBody {
  name: string
  bone: string
  position: [number, number, number]
  radius: number
  collisionMask: number
  dynamic?: boolean
}

function bodyColliders(boneIndex: (name: string) => number, extra: readonly ExtraBody[]): PmxObject['rigidBodies'] {
  const body: Omit<PmxObject.RigidBody, 'name' | 'boneIndex' | 'shapeType' | 'shapeSize' | 'shapePosition' | 'physicsMode' | 'collisionMask'> = {
    englishName: '',
    collisionGroup: 0,
    shapeRotation: [0, 0, 0],
    mass: 1,
    linearDamping: 0.5,
    angularDamping: 0.5,
    repulsion: 0,
    friction: 0.5,
  }
  const mask = 65535
  return [
    { ...body, collisionMask: mask, name: 'torso', boneIndex: boneIndex('上半身'), shapeType: PmxObject.RigidBody.ShapeType.Capsule, shapeSize: [1.2, 3, 0], shapePosition: [0, 13.5, 0], physicsMode: PmxObject.RigidBody.PhysicsMode.FollowBone },
    { ...body, collisionMask: mask, name: 'hip', boneIndex: boneIndex('下半身'), shapeType: PmxObject.RigidBody.ShapeType.Box, shapeSize: [1.5, 1.2, 1.2], shapePosition: [0, 11, 0], physicsMode: PmxObject.RigidBody.PhysicsMode.FollowBone },
    { ...body, collisionMask: mask, name: 'skirt', boneIndex: boneIndex('スカート'), shapeType: PmxObject.RigidBody.ShapeType.Sphere, shapeSize: [1.8, 0, 0], shapePosition: [0, 9.5, 0], physicsMode: PmxObject.RigidBody.PhysicsMode.Physics },
    ...extra.map(({ name, bone, position, radius, collisionMask, dynamic }) => ({ ...body, collisionMask, name, boneIndex: boneIndex(bone), shapeType: PmxObject.RigidBody.ShapeType.Sphere, shapeSize: [radius, 0, 0] as [number, number, number], shapePosition: position, physicsMode: dynamic ? PmxObject.RigidBody.PhysicsMode.Physics : PmxObject.RigidBody.PhysicsMode.FollowBone })),
  ]
}

function hairPhysics(): Pick<PmxObject, 'rigidBodies' | 'joints'> {
  const body: Omit<PmxObject.RigidBody, 'name' | 'boneIndex' | 'shapeSize' | 'shapePosition' | 'physicsMode'> = {
    englishName: '',
    collisionGroup: 0,
    collisionMask: 0,
    shapeType: PmxObject.RigidBody.ShapeType.Sphere,
    shapeRotation: [0, 0, 0],
    mass: 1,
    linearDamping: 0.5,
    angularDamping: 0.5,
    repulsion: 0,
    friction: 0.5,
  }
  return {
    rigidBodies: [
      { ...body, name: 'head', boneIndex: 6, shapeSize: [0.5, 0, 0], shapePosition: [0, 18.5, 0], physicsMode: PmxObject.RigidBody.PhysicsMode.FollowBone },
      { ...body, name: 'hair', boneIndex: 18, collisionGroup: 1, shapeSize: [0.3, 0, 0], shapePosition: [0, 15, -1], physicsMode: PmxObject.RigidBody.PhysicsMode.Physics },
    ],
    joints: [{
      name: 'hair',
      englishName: '',
      type: PmxObject.Joint.Type.Spring6dof,
      rigidbodyIndexA: 0,
      rigidbodyIndexB: 1,
      position: [0, 16, -1],
      rotation: [0, 0, 0],
      positionMin: [0, 0, 0],
      positionMax: [0, 0, 0],
      rotationMin: [-1, 0, -1],
      rotationMax: [1, 0, 1],
      springPosition: [0, 0, 0],
      springRotation: [0, 0, 0],
    }],
  }
}
