import type { InferOutput } from 'valibot'

import { array, boolean, integer, literal, minLength, number, object, optional, picklist, pipe, string, tuple } from 'valibot'

export const TRACK_FORMAT = 'airi-motion-library/track@1'
export const TRAVEL_INDEX_FORMAT = 'airi-motion-library/travel-index@1'
export const MANIFEST_FORMAT = 'airi-motion-library/manifest@1'

/** The library version this package reads. Its files live in `library/v<version>/`. */
export const LIBRARY_VERSION = 1

/**
 * The humanoid bones a track may write, in parent-before-child order. Names are VRM humanoid bone names; rotations are
 * local to the parent and relative to the T-pose rest, as on a normalized VRM humanoid.
 */
export const LIBRARY_BONES = [
  'hips',
  'spine',
  'chest',
  'upperChest',
  'neck',
  'head',
  'leftUpperLeg',
  'leftLowerLeg',
  'leftFoot',
  'leftToes',
  'rightUpperLeg',
  'rightLowerLeg',
  'rightFoot',
  'rightToes',
  'leftShoulder',
  'leftUpperArm',
  'leftLowerArm',
  'leftHand',
  'rightShoulder',
  'rightUpperArm',
  'rightLowerArm',
  'rightHand',
] as const

export type LibraryBone = typeof LIBRARY_BONES[number]

/** The action groups a track can occupy. A performer layers tracks whose groups do not overlap. */
export const BODY_GROUPS = ['hips', 'legs', 'torso', 'head', 'leftArm', 'rightArm'] as const

export type BodyGroup = typeof BODY_GROUPS[number]

const seconds = number()

/** A turn this small may blend in over a flat or rolling foot; a wider one pivots on the ball. Radians. */
export const SMALL_TURN = (15 * Math.PI) / 180
const vec3 = tuple([number(), number(), number()])
const foot = picklist(['left', 'right'])

export const pivotSchema = object({
  /** `heel` rolls about the heel, `flat` holds the sole, `ball` rolls about the ball of the foot. */
  kind: picklist(['heel', 'flat', 'ball']),
  start: seconds,
  end: seconds,
})

export const contactSchema = object({
  foot,
  start: seconds,
  end: seconds,
  /** Consecutive pivots that cover the contact from its start to its end. */
  pivots: pipe(array(pivotSchema), minLength(1)),
})

export const gesturePhasesSchema = object({
  prepare: tuple([seconds, seconds]),
  stroke: tuple([seconds, seconds]),
  hold: tuple([seconds, seconds]),
  recover: tuple([seconds, seconds]),
})

export const handTargetSchema = object({
  hand: foot,
  start: seconds,
  end: seconds,
  /** Where the gesture is aimed, a unit direction in character space. */
  direction: vec3,
})

export const trackSchema = object({
  format: literal(TRACK_FORMAT),
  id: string(),
  kind: picklist(['travel', 'gesture', 'rest']),
  fps: pipe(number(), integer()),
  frameCount: pipe(number(), integer()),
  loop: boolean(),
  bones: array(picklist(LIBRARY_BONES)),
  /** Per bone in `bones` order, `[x, y, z, w]` for every frame. */
  rotations: array(array(number())),
  /** The hips position for every frame, `[x, y, z]` in leg lengths, with the ground at y = 0. */
  root: array(number()),
  contacts: array(contactSchema),
  groups: pipe(array(picklist(BODY_GROUPS)), minLength(1)),
  /** Gestures only: preparation, stroke, hold and recovery, back to back. */
  phases: optional(gesturePhasesSchema),
  /** Gestures only: the stroke's beats, each inside the stroke. */
  accents: optional(array(seconds)),
  handTargets: optional(array(handTargetSchema)),
  /** Times at which the track may hand over to another without breaking contact or pose. The end is always one. */
  exits: pipe(array(seconds), minLength(1)),
})

export type Track = InferOutput<typeof trackSchema>
export type Contact = InferOutput<typeof contactSchema>
export type Pivot = InferOutput<typeof pivotSchema>
export type Foot = InferOutput<typeof foot>

export const supportSchema = picklist(['both', 'left', 'right'])

export const travelFeaturesSchema = object({
  /** Which feet bear weight. */
  support: supportSchema,
  /** Forward root speed, leg lengths per second. */
  speed: number(),
  /** Each ankle's `[x, z]` relative to the hips' ground projection, in leg lengths. */
  left: tuple([number(), number()]),
  right: tuple([number(), number()]),
})

/**
 * The heading change an entry may blend in, radians either way, and the seconds of the entry over which it does. The
 * foot that does not step carries her through the window, and she turns about its pivot. A turn wider than
 * {@link SMALL_TURN} needs that foot on its ball for the whole window.
 */
export const turnSchema = object({
  max: number(),
  start: seconds,
  end: seconds,
})

export const travelEntrySchema = object({
  id: string(),
  /**
   * `start` leaves the stance at walking speed, `stride` carries a walk on, `stop` brings a walk to the stance, and
   * `step` goes from stance to stance: a short step or a turn on the spot.
   */
  role: picklist(['start', 'stride', 'stop', 'step']),
  /** The foot that steps first. */
  foot,
  /** Forward root travel over the track, in leg lengths. */
  distance: number(),
  duration: number(),
  entry: travelFeaturesSchema,
  exit: travelFeaturesSchema,
  turn: turnSchema,
})

export const travelIndexSchema = object({
  format: literal(TRAVEL_INDEX_FORMAT),
  entries: pipe(array(travelEntrySchema), minLength(1)),
})

export type TravelFeatures = InferOutput<typeof travelFeaturesSchema>
export type TravelTurn = InferOutput<typeof turnSchema>
export type TravelEntry = InferOutput<typeof travelEntrySchema>
export type TravelIndex = InferOutput<typeof travelIndexSchema>

/**
 * Where a library entry came from and what it may be used for. `original` is authored for this repository.
 * `redistributable` is third-party material verified for transformation, repository distribution and packaged
 * redistribution; it names its licence and where that was verified.
 */
export const provenanceSchema = object({
  source: picklist(['original', 'redistributable']),
  authors: pipe(array(string()), minLength(1)),
  method: string(),
  license: string(),
  attribution: string(),
  permittedUses: array(picklist(['transform', 'repository', 'package', 'redistribute'])),
  sourceUrl: optional(string()),
  verified: optional(string()),
})

export type Provenance = InferOutput<typeof provenanceSchema>

export const manifestEntrySchema = object({
  id: string(),
  kind: picklist(['travel', 'gesture', 'rest', 'travel-index']),
  /** Path relative to the library directory. */
  file: string(),
  /** `sha256:` of the file's JSON text as `JSON.stringify` writes it after parsing. */
  contentId: string(),
  provenance: provenanceSchema,
})

export const manifestSchema = object({
  format: literal(MANIFEST_FORMAT),
  version: pipe(number(), integer()),
  entries: pipe(array(manifestEntrySchema), minLength(1)),
})

export type Manifest = InferOutput<typeof manifestSchema>
export type ManifestEntry = InferOutput<typeof manifestEntrySchema>
