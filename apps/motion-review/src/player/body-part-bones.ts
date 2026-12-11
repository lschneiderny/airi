import type { BodyPart } from '../body-parts'

import { HUMANOID_BONE_CANDIDATES, MMD_CONTROL_BONE_CANDIDATES } from '@proj-airi/stage-ui-mmd/composables/mmd/rig'

import { BODY_PARTS } from '../body-parts'

const NAMES = HUMANOID_BONE_CANDIDATES

/**
 * The bones each body part starts at, by their standard MMD names. The neck starts two parts, so it holds with the
 * head and with the shoulders. 肩P is a shoulder's parent on rigs that have it.
 */
const PART_ROOTS: Readonly<Record<BodyPart, readonly string[]>> = {
  'head': [...NAMES.neck, ...NAMES.head],
  'neck-shoulders': [...NAMES.neck, '左肩P', ...NAMES.leftShoulder, '右肩P', ...NAMES.rightShoulder],
  'trunk': NAMES.spine,
  'hips': NAMES.hips,
  'left-arm': NAMES.leftUpperArm,
  'right-arm': NAMES.rightUpperArm,
  'left-hand': NAMES.leftHand,
  'right-hand': NAMES.rightHand,
  'left-leg': NAMES.leftUpperLeg,
  'right-leg': NAMES.rightUpperLeg,
  'feet': [...NAMES.leftFoot, ...NAMES.rightFoot],
}

/**
 * The bones that carry the pelvis over the floor. The whole body hangs from them and their rotation is the way the
 * body faces, so the hips own their position only.
 */
const PELVIS_CARRIERS: readonly string[] = [...MMD_CONTROL_BONE_CANDIDATES.center, ...MMD_CONTROL_BONE_CANDIDATES.groove]

/** What the grouping reads of one bone. The numbers are indices into the same list. */
export interface RigBone {
  readonly name: string
  /** The bone it hangs from, or -1. */
  readonly parent: number
  /** The bone whose motion it copies through a grant (a PMX append transform), if any. */
  readonly follows?: number
  /** True when physics moves it, as hair and cloth. */
  readonly physics?: boolean
}

/** The bones of one body part, as indices into the skeleton. */
export interface PartBones {
  /** The bones whose local rotation the part owns. */
  readonly rotations: readonly number[]
  /** The bones whose local position the part owns. */
  readonly positions: readonly number[]
}

/** Full-width letters and digits compare equal to their plain forms. */
const plain = (name: string) => name.normalize('NFKC')

/**
 * Which bones of a skeleton belong to each body part. The first rule that fits a bone decides:
 *
 * 1. A bone physics moves belongs to no part.
 * 2. A bone with the standard name of a part's root belongs to that part.
 * 3. A bone that follows another through a grant belongs with the bone it follows, wherever it hangs. That covers the
 *    D copies of the leg bones and a model's own helpers, such as a shoulder corrective that follows the upper arm.
 *    A bone that follows a physics bone belongs to no part.
 * 4. Any other bone belongs with the bone it hangs from. That covers the twist bones under an arm, the fingers under a
 *    wrist and the eyes under the head, whatever a model calls them.
 *
 * A bone above every root, such as 全ての親 or a leg IK target, belongs to no part.
 */
export function bodyPartBones(bones: readonly RigBone[]): Record<BodyPart, PartBones> {
  const partsOfRoot = new Map<string, BodyPart[]>()
  for (const part of BODY_PARTS) {
    for (const name of PART_ROOTS[part])
      partsOfRoot.set(plain(name), [...partsOfRoot.get(plain(name)) ?? [], part])
  }
  const none: readonly BodyPart[] = []
  const known = new Map<number, readonly BodyPart[]>()
  const partsOf = (at: number): readonly BodyPart[] => {
    const bone = bones[at]
    if (!bone || bone.physics)
      return none
    const found = known.get(at)
    if (found)
      return found
    // A ring of grants or parents ends here: the bones on it belong to no part.
    known.set(at, none)
    let parts: readonly BodyPart[] | undefined = partsOfRoot.get(plain(bone.name))
    if (!parts && bone.follows !== undefined && bones[bone.follows]) {
      const followed = partsOf(bone.follows)
      // A bone that follows a control outside every part, as an eye may follow 両目, stays where it hangs.
      if (bones[bone.follows].physics || followed.length > 0)
        parts = followed
    }
    parts ??= partsOf(bone.parent)
    known.set(at, parts)
    return parts
  }
  const owned = Object.fromEntries(BODY_PARTS.map(part => [part, { rotations: [] as number[], positions: [] as number[] }])) as Record<BodyPart, { rotations: number[], positions: number[] }>
  bones.forEach((bone, at) => {
    for (const part of partsOf(at)) {
      owned[part].rotations.push(at)
      owned[part].positions.push(at)
    }
    if (!bone.physics && PELVIS_CARRIERS.includes(plain(bone.name)))
      owned.hips.positions.push(at)
  })
  return owned
}
