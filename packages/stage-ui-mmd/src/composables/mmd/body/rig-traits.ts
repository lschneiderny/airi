import type { BodyModel } from '@proj-airi/motion-driver-humanoid/body-model'
import type { BodyArmTraits, BodyBone, BodyCollider, BodyLegJoints, BodyRigTraits } from '@proj-airi/motion-driver-humanoid/performance'
import type { HumanoidBoneName, HumanoidFingerBoneName, Vec3 } from '@proj-airi/motion-driver-humanoid/types'

import type { MMDRigProfile, MMDRigSource } from '../rig'
import type { MMDTouchCollider } from '../touch/colliders'

import { Euler, Matrix4, Quaternion, Vector3 } from 'three'

import { toRigTraits } from '../rig'
import { scaleMMDTouchCollider } from '../touch/colliders'

type Side = 'left' | 'right'

const spineBones = ['spine0', 'spine1', 'spine2', 'spine3'] as const
const fingerJoints = {
  Thumb: ['Metacarpal', 'Proximal', 'Distal'],
  Index: ['Proximal', 'Intermediate', 'Distal'],
  Middle: ['Proximal', 'Intermediate', 'Distal'],
  Ring: ['Proximal', 'Intermediate', 'Distal'],
  Little: ['Proximal', 'Intermediate', 'Distal'],
} as const

/** The skeleton bind data a collider's bone offset was built from (`mesh.skeleton.boneInverses`, `mesh.bindMatrix`). */
export interface MMDBodyBind {
  readonly boneInverses: readonly Matrix4[]
  readonly bindMatrix: Matrix4
}

/**
 * One volume the arms clear, made once in two forms: `body` is the performer's collider (an entry of
 * `BodyRigTraits.colliders`), and `collider` is the copy the arm gate measures and the collider overlay draws. The
 * performer reports its fit by `body` (`MMDBodyPerformer.colliderFit`), so `collider` takes its own body's fit
 * whatever order the performer's colliders come in.
 */
export interface MMDArmVolume {
  readonly body: BodyCollider
  readonly collider: MMDTouchCollider
}

/** The performer's rig traits, with the volumes its colliders were made from, in the order of `traits.colliders` then `traits.clothing`. */
export interface MMDBodyRig {
  readonly traits: BodyRigTraits
  readonly volumes: readonly MMDArmVolume[]
}

interface CanonicalAnchor {
  readonly bone: BodyBone
  readonly at: Vec3
}

const vec = ([x, y, z]: readonly [number, number, number]): Vec3 => ({ x, y, z })
const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z })

/**
 * Copies the rig's immutable geometry into the performer's renderer-neutral traits, or returns null when the rig lacks
 * a bone the performer needs (hips, a spine, neck, head, both arms with elbows and wrists, or a measurable leg).
 *
 * Positions are post-parse PMX bind positions, which are already mesh-local with +X the character's left, +Y up and +Z
 * forward. MMD bind frames are world-aligned, so a collider's canonical frame is its ancestor's bind pivot with mesh axes.
 *
 * The body model (`readMMDBodyModel`) gives the two traits that say where her body is from the hips to the shoulders:
 * its hard volumes, which the arms must clear, and each arm's `restAbduct`, the rest abduction it solved. The model fits
 * no head, so `colliders` are its volumes followed by `headBodies`, the author's kinematic head and neck bodies
 * (`buildMMDHeadColliders`), one entry each and in that order. The model's locked garments are its `clothing`, which the
 * arm guard clears and the arms do not plan around. No other authored rigid body reaches the performer. `volumes` pairs
 * each of those colliders, then each piece of clothing, with the MMD collider it was made with or from.
 */
export function buildBodyRigTraits(
  pmx: Pick<MMDRigSource, 'bones'>,
  rig: MMDRigProfile,
  model: Pick<BodyModel, 'rest'> & { readonly volumes: readonly MMDArmVolume[], readonly clothing?: readonly MMDArmVolume[] },
  headBodies: readonly MMDTouchCollider[],
  bind: MMDBodyBind,
): MMDBodyRig | null {
  const indexByName = new Map<string, number>()
  pmx.bones.forEach((bone, index) => {
    if (!indexByName.has(bone.name))
      indexByName.set(bone.name, index)
  })
  const position = (name: string | null | undefined): Vec3 | null => {
    const index = name ? indexByName.get(name) : undefined
    return index === undefined ? null : vec(pmx.bones[index].position)
  }
  const bone = (humanoid: HumanoidBoneName) => position(rig.bones[humanoid])
  const hips = bone('hips')
  const neck = bone('neck')
  const head = bone('head')
  const leftEye = bone('leftEye')
  const rightEye = bone('rightEye')
  const eyes = leftEye && rightEye ? { x: (leftEye.x + rightEye.x) / 2, y: (leftEye.y + rightEye.y) / 2, z: (leftEye.z + rightEye.z) / 2 } : leftEye ?? rightEye
  const legLength = rig.legLength
  if (!hips || !neck || !head || legLength === null || !(legLength > 0) || rig.spineChain.length < 1 || rig.spineChain.length > 4)
    return null
  const spineChain = rig.spineChain.map(link => vec(link.position))
  const chainIndices = rig.spineChain.map(link => indexByName.get(link.name))
  // The chain link the arm hangs from: the first link on the clavicle's (or upper arm's) parent path. A link above the
  // shoulders turns the neck and not the arms (issue 502). Bone indices bound the walk, so a parent loop or an index past
  // the bones (a root, as three-mmd loads it) ends it.
  const parentLink = (name: string | null | undefined): number | undefined => {
    let index = name ? indexByName.get(name) : undefined
    for (let steps = 0; index !== undefined && index >= 0 && index < pmx.bones.length && steps < pmx.bones.length; steps++) {
      const link = chainIndices.indexOf(index)
      if (link >= 0)
        return link
      index = pmx.bones[index].parentBoneIndex
    }
    return undefined
  }
  const arm = (side: Side): BodyArmTraits | null => {
    const shoulder = bone(`${side}UpperArm`)
    const elbow = bone(`${side}LowerArm`)
    const wrist = bone(`${side}Hand`)
    if (!shoulder || !elbow || !wrist)
      return null
    const forearm = sub(wrist, elbow)
    const fingerNames = Object.entries(fingerJoints).flatMap(([finger, joints]) => joints.map(joint => `${side}${finger}${joint}` as HumanoidFingerBoneName))
    const present = fingerNames.filter(name => rig.fingerBones[name] !== undefined)
    // The farthest present finger joint from the wrist; without fingers, the gate's hand reach of 0.65 forearm lengths.
    const reach = present.reduce((longest, name) => {
      const at = position(rig.fingerBones[name])
      return at ? Math.max(longest, Math.hypot(at.x - wrist.x, at.y - wrist.y, at.z - wrist.z)) : longest
    }, 0)
    return {
      shoulder,
      clavicle: bone(`${side}Shoulder`),
      upperArm: sub(elbow, shoulder),
      forearm,
      handLength: reach > 0 ? reach : 0.65 * Math.hypot(forearm.x, forearm.y, forearm.z),
      fingers: present.length === fingerNames.length ? 'full' : present.length > 0 ? 'partial' : 'none',
      twist: rig.twist[side].arm !== null && rig.twist[side].wrist !== null,
      restAbduct: model.rest[side].abduct,
      parentLink: parentLink(rig.bones[`${side}Shoulder`] ?? rig.bones[`${side}UpperArm`]),
    }
  }
  const left = arm('left')
  const right = arm('right')
  if (!left || !right)
    return null
  const legIk = rig.legIk.left !== null && rig.legIk.right !== null
  // The leg IK chains' joints, from which the corrector poses the model's leg volumes while she walks.
  const legJoints = (side: Side): BodyLegJoints | null => {
    const chain = rig.legIk[side]
    const hip = position(chain?.upperLeg)
    const knee = position(chain?.knee)
    const ankle = position(chain?.target)
    return chain && hip && knee && ankle ? { hip, knee, ankle } : null
  }
  const leftLeg = legJoints('left')
  const rightLeg = legJoints('right')
  const legs = leftLeg && rightLeg ? { left: leftLeg, right: rightLeg } : null
  const foot = (side: Side) => {
    const ankle = bone(`${side}Foot`)
    return {
      ankle: ankle ?? { x: 0, y: rig.footBaselineY ?? 0, z: 0 },
      toe: bone(`${side}Toes`),
      // NOTICE:
      // PMX skeletons carry no heel point, so the heel distance is 0.
      // Root cause: only the later foot-roll layer reads it.
      // Source: unit D contract, `traits.feet[side].heelBack`.
      // Removal condition: foot roll derives the heel from the foot mesh.
      heelBack: 0,
      toeBend: rig.toeBend[side] !== null,
      toeIk: rig.toeIk[side] !== null,
    }
  }
  const neutral = toRigTraits(rig)
  const spineParentIndex = pmx.bones[indexByName.get(rig.spineChain[0].name) ?? -1]?.parentBoneIndex
  const hipsAnchor = { bone: 'hips' as const, at: hips }
  const anchors = new Map<string, CanonicalAnchor>()
  for (const [name, anchor] of [[rig.bones.hips, hipsAnchor], [rig.bones.neck, { bone: 'neck', at: neck }], [rig.bones.head, { bone: 'head', at: head }]] as const) {
    if (name)
      anchors.set(name, anchor)
  }
  rig.spineChain.forEach((link, index) => anchors.set(link.name, { bone: spineBones[index], at: spineChain[index] }))
  const volumes = [...model.volumes, ...headBodies.map(collider => ({ body: toBodyCollider(collider, pmx, anchors, hipsAnchor, bind), collider }))]
  const traits: BodyRigTraits = {
    legLength,
    hips,
    spineChain,
    spineParent: spineParentIndex !== undefined && pmx.bones[spineParentIndex]?.name === rig.bones.hips ? 'hips' : 'root',
    neck,
    head,
    eyes,
    arms: { left, right },
    feet: { left: foot('left'), right: foot('right') },
    legIk,
    legs,
    eyeYawLimit: neutral.eyeYawLimit,
    eyePitchLimit: neutral.eyePitchLimit,
    // Without both leg chains the corrector never turns a leg volume, so a volume's `leg` tag is ignored there.
    colliders: volumes.map(volume => volume.body),
    clothing: model.clothing?.map(volume => volume.body) ?? [],
  }
  return { traits, volumes: [...volumes, ...model.clothing ?? []] }
}

/**
 * Each volume's collider at the scale the performer's corrector fitted its body to (`MMDBodyPerformer.colliderFit`),
 * scaled about its own centre, without one fitted to nothing, which the corrector leaves out of every query. A volume
 * whose body the fit does not know is refused, rather than measured at another body's fit or at none.
 */
export function fitMMDArmVolumes(volumes: readonly MMDArmVolume[], fit: ReadonlyMap<BodyCollider, number>): MMDTouchCollider[] {
  return volumes.flatMap(({ body, collider }) => {
    const scale = fit.get(body)
    if (scale === undefined)
      throw new Error(`The performer has no fit for the arm volume ${collider.name}: its colliders were not made from these volumes`)
    return scale > 0 ? [scaleMMDTouchCollider(collider, scale)] : []
  })
}

/**
 * An authored body as the performer's collider. Its bind transform in mesh space is
 * `bindMatrix^-1 * boneInverse^-1 * offset`; it is re-expressed against the nearest canonical ancestor of its bone, the
 * neck or the head for a head body. A body under no canonical bone rides on the hips frame.
 */
function toBodyCollider(
  collider: MMDTouchCollider,
  pmx: Pick<MMDRigSource, 'bones'>,
  anchors: ReadonlyMap<string, CanonicalAnchor>,
  fallback: CanonicalAnchor,
  bind: MMDBodyBind,
): BodyCollider {
  let ancestor = fallback
  const visited = new Set<number>()
  for (let index = collider.boneIndex; index >= 0 && index < pmx.bones.length && !visited.has(index); index = pmx.bones[index].parentBoneIndex) {
    visited.add(index)
    const found = anchors.get(pmx.bones[index].name)
    if (found) {
      ancestor = found
      break
    }
  }
  const transform = new Matrix4().copy(bind.bindMatrix).invert().multiply(new Matrix4().copy(bind.boneInverses[collider.boneIndex]).invert()).multiply(collider.offset)
  const centre = new Vector3()
  const rotation = new Quaternion()
  transform.decompose(centre, rotation, new Vector3())
  const euler = new Euler().setFromQuaternion(rotation, 'YXZ')
  const base = {
    bone: ancestor.bone,
    centre: { x: centre.x - ancestor.at.x, y: centre.y - ancestor.at.y, z: centre.z - ancestor.at.z },
    rotation: { yaw: euler.y, pitch: euler.x, roll: euler.z },
  }
  const [x, y, z] = collider.size
  switch (collider.shape) {
    case 'sphere':
      return { ...base, shape: 'sphere', radius: x }
    case 'capsule':
      return { ...base, shape: 'capsule', radius: x, length: y }
    case 'box':
      return { ...base, shape: 'box', halfSize: { x, y, z } }
  }
}
