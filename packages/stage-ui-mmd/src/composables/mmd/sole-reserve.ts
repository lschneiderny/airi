import type { HumanoidBoneName } from '@proj-airi/motion-driver-humanoid/types'
import type { SkinnedMesh } from 'three'

import type { BoundsVec3 } from './camera-bounds'
import type { MMDRigProfile } from './rig/rig-profile'

/**
 * The toe pitch, about a held ankle, that the reserve allows: a foot pitched this far down drops its farthest vertex by
 * sin(15°) of its reach from the ankle. Live, at rest and walking, the development rig's soles reached 0.34 units below
 * its sole plane with a 2.03-unit foot (sin 9.6°) and the untuned rig's 0.47 units with a 1.90-unit foot (sin 14.3°).
 */
export const TOE_PITCH_ALLOWANCE = Math.sin(15 * Math.PI / 180)

/**
 * A bone sits on a foot joint when its bind position is within this fraction of the shin length of one. MMD's
 * deformation copies (足首D) sit exactly on the joint they follow; a skirt bone beside the ankle does not.
 */
const SAME_JOINT_SHIN_FRACTION = 0.02

export interface SoleReserveBone {
  /** The bind position. */
  position: BoundsVec3
  /** The parent's index, or -1 for a root. */
  parent: number
  /** The bone whose rotation this one copies (PMX append transform), or -1. */
  appendParent: number
}

export interface SoleReserveInput {
  /** Every bone of the skeleton, in the bind pose. */
  bones: readonly SoleReserveBone[]
  /** The mapped ankle bones. */
  ankles: readonly number[]
  /** The mapped toe bones. */
  toes: readonly number[]
  /** The mapped knee bones; their distance to the ankles sets the tolerance for a bone on a foot joint. */
  knees: readonly number[]
  /** Other bones the rig says drive a foot: its leg and toe IK bones and their targets. */
  footDrivers: readonly number[]
  /** Every vertex in the bind pose, with the bone that weighs most on it. */
  vertices: Iterable<{ position: BoundsVec3, bone: number }>
}

/**
 * How far below the stage's foot baseline, the lowest ankle or toe joint, her drawn soles may reach, in model units.
 *
 * Use when:
 * - Placing the floor row for an MMD model, whose baseline is a joint and not the surface of her soles
 *
 * Expects:
 * - Bind-pose positions in one space. A vertex belongs to a foot when its heaviest bone is a mapped ankle or toe, a bone
 *   on one of those joints, a leg or toe IK bone or target, a bone that copies one of these by append transform (a
 *   deformation copy such as 足首D), or a descendant of any of them. A skirt or hem bone beside the ankle is none of
 *   those, whatever its position; a cloth bone placed exactly on an ankle joint would still count
 *
 * Returns:
 * - The depth of the lowest foot vertex below the baseline, plus {@link TOE_PITCH_ALLOWANCE} times the farthest
 *   horizontal reach of a foot vertex from its nearest ankle. 0 without ankles or foot vertices
 */
export function resolveSoleReserve(input: SoleReserveInput): number {
  const { bones } = input
  const ankles = input.ankles.map(i => bones[i]!.position)
  if (ankles.length === 0)
    return 0
  const joints = [...ankles, ...input.toes.map(i => bones[i]!.position)]
  const baselineY = Math.min(...joints.map(p => p[1]))
  const knees = input.knees.map(i => bones[i]!.position)
  const shin = knees.length > 0
    ? Math.min(...ankles.map(ankle => Math.min(...knees.map(knee => distance(ankle, knee)))))
    : 0
  const tolerance = SAME_JOINT_SHIN_FRACTION * shin

  const seeds = new Set([...input.ankles, ...input.toes, ...input.footDrivers])
  bones.forEach((bone, i) => {
    if (joints.some(joint => distance(joint, bone.position) <= tolerance))
      seeds.add(i)
  })
  const isFoot = new Map<number, boolean>()
  const footBone = (i: number): boolean => {
    if (i < 0)
      return false
    const known = isFoot.get(i)
    if (known !== undefined)
      return known
    // Mark before following links, so a cycle in a broken rig ends.
    isFoot.set(i, false)
    const result = seeds.has(i) || footBone(bones[i]!.appendParent) || footBone(bones[i]!.parent)
    isFoot.set(i, result)
    return result
  }

  let sole = Number.POSITIVE_INFINITY
  let reach = 0
  for (const { position, bone } of input.vertices) {
    if (!footBone(bone))
      continue
    const ankle = nearest(ankles, position)
    sole = Math.min(sole, position[1])
    reach = Math.max(reach, Math.hypot(position[0] - ankle[0], position[2] - ankle[2]))
  }
  if (sole === Number.POSITIVE_INFINITY)
    return 0
  return Math.max(0, baselineY - sole) + TOE_PITCH_ALLOWANCE * reach
}

/** What the reserve reads of a PMX bone; the skeleton is built in PMX bone order. */
export interface SoleReservePmxBone {
  appendTransform?: { parentIndex: number }
  ik?: { target: number }
}

/**
 * {@link resolveSoleReserve} for a loaded PMX mesh, from its bind pose.
 *
 * Expects:
 * - `rig` is the mesh's rig profile and `pmxBones` its PMX bones, in skeleton order
 */
export function measureSoleReserve(mesh: SkinnedMesh, rig: Pick<MMDRigProfile, 'bones' | 'legIk' | 'toeIk'>, pmxBones: readonly SoleReservePmxBone[]): number {
  const skeleton = mesh.skeleton
  const index = new Map(skeleton.bones.map((bone, i) => [bone.name, i]))
  const skeletonBones = skeleton.bones.map((bone, i): SoleReserveBone => {
    const e = skeleton.boneInverses[i]!.clone().invert().elements
    const parent = bone.parent ? index.get(bone.parent.name) : undefined
    return { position: [e[12], e[13], e[14]], parent: parent ?? -1, appendParent: pmxBones[i]?.appendTransform?.parentIndex ?? -1 }
  })
  const named = (names: (string | null | undefined)[]) => names
    .map(name => name == null ? undefined : index.get(name))
    .filter((i): i is number => i !== undefined)
  const mapped = (names: HumanoidBoneName[]) => named(names.map(name => rig.bones[name]))
  const legs = [rig.legIk.left, rig.legIk.right]
  // The leg and toe IK bones and, for a toe IK the rig names only by its controller, the target it moves.
  const drivers = named([...legs.flatMap(leg => [leg?.ikBone, leg?.target]), rig.toeIk.left, rig.toeIk.right])

  const geometry = mesh.geometry
  const position = geometry.getAttribute('position')
  const skinIndex = geometry.getAttribute('skinIndex')
  const skinWeight = geometry.getAttribute('skinWeight')
  function* vertices() {
    for (let i = 0; i < position.count; i++) {
      let heaviest = 0
      let weight = -1
      for (let k = 0; k < 4; k++) {
        const w = skinWeight.getComponent(i, k)
        if (w > weight) {
          weight = w
          heaviest = skinIndex.getComponent(i, k)
        }
      }
      yield { position: [position.getX(i), position.getY(i), position.getZ(i)] as const, bone: heaviest }
    }
  }
  return resolveSoleReserve({
    bones: skeletonBones,
    ankles: mapped(['leftFoot', 'rightFoot']),
    toes: mapped(['leftToes', 'rightToes']),
    knees: mapped(['leftLowerLeg', 'rightLowerLeg']),
    footDrivers: [...drivers, ...drivers.map(i => pmxBones[i]?.ik?.target ?? -1).filter(i => i >= 0)],
    vertices: vertices(),
  })
}

function distance(a: BoundsVec3, b: BoundsVec3) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

function nearest(points: readonly BoundsVec3[], to: BoundsVec3) {
  return points.reduce((best, p) => distance(p, to) < distance(best, to) ? p : best)
}
