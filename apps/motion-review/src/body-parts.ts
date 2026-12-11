import { BODY_PARTS } from '@proj-airi/lab-tools/t2-3d/review/store'

/** A body part a mark names and the player can hide. The review store owns the ids. */
export type BodyPart = typeof BODY_PARTS[number]

/** The name the judge reads for each body part. */
export const BODY_PART_NAMES: Readonly<Record<BodyPart, string>> = {
  'head': 'Head',
  'neck-shoulders': 'Neck and shoulders',
  'trunk': 'Trunk',
  'hips': 'Hips',
  'left-arm': 'Left arm',
  'right-arm': 'Right arm',
  'left-hand': 'Left hand',
  'right-hand': 'Right hand',
  'left-leg': 'Left leg',
  'right-leg': 'Right leg',
  'feet': 'Feet',
}

export { BODY_PARTS }
