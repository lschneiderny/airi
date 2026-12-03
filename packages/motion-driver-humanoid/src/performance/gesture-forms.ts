import type { BodySide } from './channels'
import type { BodyArmForm, BodyGestureForm } from './contracts'
import type { HandShape } from './hand-shapes'

import { DEG } from './channels'
import { writeHandShape } from './hand-shapes'

export type SpeechGestureForm = Exclude<BodyGestureForm, BodyArmForm>

/** One form of architecture 4a's table with unit A's amplitude scale. Angles in radians, times in seconds. */
export interface GestureFormSpec {
  readonly shape: HandShape
  /**
   * How far the stroke's hand goes from the relaxed hand toward `shape`: a beat's fingers close part of the way to a
   * cup on the downstroke and open again on the way back, so the hand works with the beat instead of riding it still.
   */
  readonly shapeShare: number
  /** 4a's stroke displacement from the ready key, arm lengths `[out, up, forward]`, before gain and scale. */
  readonly stroke: readonly [number, number, number]
  /**
   * Scale against 4a's stroke (unit A `amplitude-sources.md`): 2.0 sets the median form at energy 0.65 to the human
   * stationary talk p90 travel (0.253 A); point and chop stop where their peak speed at energy 0.65 reaches the human
   * talk p90 peak speed (3.70 A/s).
   */
  readonly scale: number
  readonly pron: number
  readonly wflex: number
  readonly wdev: number
  readonly strokeSeconds: number
  readonly hold: readonly [number, number]
  readonly hands: 'one' | 'either' | 'two'
}

export const GESTURE_FORMS: Readonly<Record<SpeechGestureForm, GestureFormSpec>> = {
  'beat': { shape: 'cup', shapeShare: 0.45, stroke: [0, -0.06, 0.03], scale: 2, pron: 20 * DEG, wflex: 10 * DEG, wdev: 0, strokeSeconds: 0.11, hold: [0.1, 0.25], hands: 'one' },
  'palm-up': { shape: 'open', shapeShare: 1, stroke: [0.07, -0.01, 0.1], scale: 2, pron: -70 * DEG, wflex: -12 * DEG, wdev: 0, strokeSeconds: 0.16, hold: [0.3, 0.8], hands: 'either' },
  'press': { shape: 'open', shapeShare: 1, stroke: [0, -0.1, 0.02], scale: 2, pron: 80 * DEG, wflex: -8 * DEG, wdev: 0, strokeSeconds: 0.15, hold: [0.25, 0.6], hands: 'either' },
  'point': { shape: 'point', shapeShare: 1, stroke: [-0.02, 0.04, 0.16], scale: 1.46, pron: 60 * DEG, wflex: 0, wdev: 0, strokeSeconds: 0.14, hold: [0.3, 0.7], hands: 'one' },
  'chop': { shape: 'flat', shapeShare: 1, stroke: [0, -0.14, 0.01], scale: 1.55, pron: 0, wflex: 0, wdev: 10 * DEG, strokeSeconds: 0.13, hold: [0.1, 0.2], hands: 'one' },
  'frame': { shape: 'open', shapeShare: 1, stroke: [0.05, -0.03, 0], scale: 2, pron: 0, wflex: 0, wdev: 0, strokeSeconds: 0.15, hold: [0.3, 0.8], hands: 'two' },
}

/**
 * A beat's stroke paths, A: the form's own down and forward, a shallower one further forward, and a diagonal one out
 * to the arm's side. Each beat of a hand takes the path after the one its last beat took, so consecutive beats differ in
 * depth or direction; all three are about as long as the form's own, so a beat's amplitude stays where unit A set it.
 */
export const BEAT_PATHS: readonly (readonly [number, number, number])[] = [GESTURE_FORMS.beat.stroke, [0.01, -0.035, 0.055], [0.04, -0.045, 0.025]]

/**
 * How a held form settles into the body while she speaks (`BodyReach.settledKey`): the held key's wrist moved `down`
 * arm lengths lower on the body (the first that clears, in order) and `in` toward it, and the wrist flexed `wflex` more,
 * so the hand lies on the body instead of standing up from the steeper forearm. The audit of 2026-11-25 found love's
 * hand hovering upright in front of the sternum through the line while the other hand spoke.
 */
export interface ArmFormSettle {
  readonly down: readonly number[]
  readonly in: number
  readonly wflex: number
}

/**
 * The held arm forms (4a, 4e): hand shape, palm orientation and the contact anchor they reach for; the thinking hand
 * stops 0.04 A short of its chin anchor. `anchor` moves the seed toward the arm's own side and up, in arm lengths: the
 * hand rests on the upper chest beside the sternum, and comes to the chin and jaw from the side. The hand to chest
 * goes 0.075 A up, onto the upper chest: at 0.05 A the march stopped on the bust's front of the authored bodies on
 * chested rigs and left the hand floating in front of the chest, and at 0.15 A, against the body model's trunk, the
 * hand met the author's neck and hair bodies and the forearm a mid-chest volume as the trunk and head moved under the
 * held key (`emotion-bands`, 2026-11-25: up to 983 guard scans on five of eight rigs). The yawn's hand covers
 * the mouth 0.06 A in front of it (4e act 9), at the chin seed, palm toward the face as the thinking hand holds it; it
 * comes 0.08 A to its own side, the nearest offset from the midline, in 0.02 A steps, at which Chisa's and Ellen's arms
 * solve a key inside their limits (E/g4/a/scratch/probe-cover.ts).
 *
 * The clasp is a two-hand contact (6.3, used by 4e act 6 and 4f's rest): both hands go to the front-low anchor, the
 * hips pushed forward, each wrist half a hand length to its own side of it, so the wrists are one hand length apart and
 * the hands, which point on along the forearms, overlap across the midline. 6.3 keeps two-hand wrists 0.9 of a hand
 * length apart unless the pose defines a contact; this one does. Neither row sets the hand's orientation: the palms
 * turn halfway toward the body (pronation 45 between the hang's 0 and the hand to chest's 75), the wrist straight, the
 * elbows a little out (the hand to chest's 25 less its 10 for the arm in front of the body).
 *
 * The clasp's height is "hands clasped just below waist" (Stanford Oral Communication Program, delivery), measured on
 * ANSUR II's women (Gordon et al. 2014, NATICK/TR-15/007, summary statistics, female means): waist height (omphalion,
 * the navel) 98.01 cm (p. 223), trochanterion height 84.54 cm (p. 209), lateral malleolus height 6.27 cm (p. 161),
 * hand breadth 7.82 cm (p. 127); stature 162.85 cm (p. 193). On the rig the trochanterion, the top of the greater trochanter, stands for the hip
 * joint, which is the top of the leg IK chains (`BodyRigTraits.legs`, the height of their two `hip` joints), and the
 * lateral malleolus for the ankle joint, so the hip-to-ankle span 84.54 - 6.27 = 78.27 cm is the rig's `legLength`
 * (thigh plus shin). Leg length scales the proportions rather than stature, because the rig has no top-of-head
 * landmark and its legs are the span the band sits on. The waist is (98.01 - 84.54) / 78.27 = 0.172 L above the hip
 * joints. "Just below" the waist puts the top of the clasped hands at the waist line, and the wrists, which the
 * anchor places, one hand breadth below the top of the hands: 7.82 / 78.27 = 0.100 L under the waist, so
 * (98.01 - 84.54 - 7.82) / 78.27 = 0.072 L above the hip joints (`FRONT_LOW_HEIGHT`). The seed keeps the hips' midline and depth, and a rig without leg joints has no clasp height, so it does
 * not clasp. As 6.3 states, a rig that cannot reach the anchor does not clasp: its hands hang.
 *
 * The hair tuck (4e act 8) is two keys on one arm: `hair-touch`, the combing fingertips at the side of the head at the
 * tragion, and `hair-sweep`, the same height one ear breadth further back, which the gesture layer reaches from the
 * held `hair-touch` without going home (`after`). Moore 1985 (Ethology and Sociobiology 6(4):237-247) observed the
 * gesture as "raising one hand and pushing her fingers through her hair or running her palm along the surface of her
 * hair"; the row puts the hand where the tuck lays the hair behind the ear, the side of the head behind the brow line.
 * The contact is the fingertips (`TUCK`), not the wrist the other forms place, and the solve turns and bends the hand
 * at the wrist so that they reach it with the palm toward the head (`bentHand`), in place of the forms' fixed
 * pronation and flexion.
 *
 * The hand inspect (4e act 5) holds the hand up in front of her, where she can look at it: 4e's key, the wrist 0.10 A
 * toward the midline from the shoulder, 0.30 A below it and 0.45 A in front (`face-front`, a place in the air rather
 * than a contact, so the march finds no surface and the key backs off forward only when the arm cannot hold it), the
 * elbow 30 degrees out. `nail-curl` turns the palm up toward her face, 4e's pronation of -60, with the fingers curled
 * into the palm and the wrist a little flexed, so the nails face her eyes; `nail-flat` turns the palm down and
 * extends the wrist with the fingers straight, so the back of the hand and the nails face her. The gesture layer times
 * a form's rise by how far the wrist travels, and this key folds the elbow and turns the forearm far over a short wrist
 * path, so both rise 1.3 times as long (`pace`): at 1 the elbow's acceleration changed by 0.29 degrees per tick per
 * tick on Chisa and Ellen, past the act layer's 0.25 bound. An unhurried look at the hand rises slower than a speaking
 * hand anyway. *
 * The self-touch forms (idle variance plan, catalogue A) are held for the act layer, which plays its motion on them
 * (`plan.armOffsets`). Three put the index fingertip on the face, as the thinking hand does, and have no wrist anchor to
 * fall back on (`tip: 'only'`): `eye-rub` at the eye on the arm's side (`eye`), `cheek-scratch` on the cheek below it
 * (`cheek`), and `lip-tap` on the lips, 0.02 A above the chin seed at the midline, the seed the covered mouth already
 * takes for the mouth (`chin`). The thinking hand tries the fingertip first (`tip: 'first'`). `thigh-drum` lays the
 * hanging hand on the side of the thigh where it hangs (`hang`): the rest arm's wrist moved in toward the body until
 * the hand meets it, the palm toward it as it hangs. Two reach behind the head with the fingertips, 0.05 A toward the
 * arm's own side, where a hand raised up and back meets the head: `nape-scratch` at the nape (`nape`) and `head-rub` on
 * the back of the head (`occiput`). The hand is relaxed, its fingers a little curled. Those two go home through a via
 * (`off`): the elbow opens 30 degrees and lifts the hand off the head before the arm lowers. The elbow trails its
 * course, so on a straight way down it stayed folded while the shoulder lowered and the hand came down onto the back
 * of the head (0.018 A deep on Ellen's left arm, and the clearance corrector stepped the arm); let go while the hand
 * still rose, it carried on into the head.
 *
 * The wrist glance (idle variance plan S4b) holds the forearm up across the front at the hand inspect's place, 0.1 A
 * nearer the midline and 0.15 A lower (`wrist-glance`), the palm down so the back of the wrist faces her eyes, as
 * when she checks a watch. `clap` and `push-stretch` are symmetric two-hand keys, solved for both arms together
 * (`BodyReach.pair`) as the clasp is: the palms meet at the midline in front of the chest, or the hands interlace at
 * shoulder height with the palms out. The flat hand lets the palms lie on each other.
 *
 * `hip` rests one hand on her own hip, the elbow out, the palm on the pelvis under the iliac crest, the fingers round
 * it toward the front and down (`BodyReach.hip`). The wrist turns the hand there, as the clasp's does, so the row's
 * pronation and flexion are unused. Without leg joints there is no crest height and no key.
 *
 * `back-hold` holds one hand behind her, low on the back, the elbow bent back (`BodyReach.backHold`). The hand is
 * hidden from the front, so the wrist stays neutral.
 */
export const ARM_FORMS: Readonly<Record<BodyArmForm, { readonly shape: HandShape | Readonly<Record<BodySide, HandShape>>, readonly pron: number, readonly wflex: number, readonly swivel: number, readonly short: number, readonly seed: 'chest' | 'chin' | 'front-low' | 'tragion' | 'face-front' | 'eye' | 'cheek' | 'hang' | 'nape' | 'occiput' | 'hip' | 'lower-back', readonly anchor: { readonly side: number, readonly up: number }, readonly hands: 'one' | 'both', readonly tip?: 'first' | 'only', readonly sweep?: number, readonly after?: BodyArmForm, readonly settle?: ArmFormSettle, readonly pace?: number, readonly off?: { readonly elbow: number } }>> = {
  'hand-to-chest': { shape: 'relaxed', pron: 75 * DEG, wflex: -10 * DEG, swivel: 25 * DEG, short: 0, seed: 'chest', anchor: { side: 0.05, up: 0.075 }, hands: 'one', settle: { down: [0.08, 0.06, 0.04, 0.02], in: 0.03, wflex: 20 * DEG } },
  'thinking-hand': { shape: 'thinking', pron: 20 * DEG, wflex: -20 * DEG, swivel: 10 * DEG, short: 0.04, seed: 'chin', anchor: { side: 0.1, up: 0 }, hands: 'one', tip: 'first' },
  'cover-mouth': { shape: 'relaxed', pron: 20 * DEG, wflex: -20 * DEG, swivel: 10 * DEG, short: 0.06, seed: 'chin', anchor: { side: 0.08, up: 0 }, hands: 'one' },
  'hair-touch': { shape: 'comb', pron: 20 * DEG, wflex: 0, swivel: 10 * DEG, short: 0, seed: 'tragion', anchor: { side: 0, up: 0 }, hands: 'one' },
  'hair-sweep': { shape: 'comb', pron: 20 * DEG, wflex: 0, swivel: 10 * DEG, short: 0, seed: 'tragion', anchor: { side: 0, up: 0 }, hands: 'one', sweep: 1, after: 'hair-touch' },
  'clasp': { shape: { left: 'relaxed', right: 'wrap' }, pron: 45 * DEG, wflex: 0, swivel: 15 * DEG, short: 0, seed: 'front-low', anchor: { side: 0, up: 0 }, hands: 'both' },
  'nail-curl': { shape: 'cup', pron: -60 * DEG, wflex: 15 * DEG, swivel: 30 * DEG, short: 0, seed: 'face-front', anchor: { side: 0, up: 0 }, hands: 'one', pace: 1.3 },
  'nail-flat': { shape: 'flat', pron: 80 * DEG, wflex: -30 * DEG, swivel: 30 * DEG, short: 0, seed: 'face-front', anchor: { side: 0, up: 0 }, hands: 'one', pace: 1.3 },
  'eye-rub': { shape: 'thinking', pron: 0, wflex: 0, swivel: 10 * DEG, short: 0, seed: 'eye', anchor: { side: 0, up: 0 }, hands: 'one', tip: 'only' },
  'cheek-scratch': { shape: 'thinking', pron: 0, wflex: 0, swivel: 10 * DEG, short: 0, seed: 'cheek', anchor: { side: 0, up: 0 }, hands: 'one', tip: 'only' },
  'lip-tap': { shape: 'thinking', pron: 0, wflex: 0, swivel: 10 * DEG, short: 0, seed: 'chin', anchor: { side: 0, up: 0.02 }, hands: 'one', tip: 'only' },
  'thigh-drum': { shape: 'relaxed', pron: 0, wflex: 0, swivel: 0, short: 0, seed: 'hang', anchor: { side: 0, up: 0 }, hands: 'one' },
  'nape-scratch': { shape: 'relaxed', pron: 0, wflex: 0, swivel: 10 * DEG, short: 0, seed: 'nape', anchor: { side: 0.05, up: 0 }, hands: 'one', tip: 'only', off: { elbow: -30 * DEG } },
  'head-rub': { shape: 'relaxed', pron: 0, wflex: 0, swivel: 10 * DEG, short: 0, seed: 'occiput', anchor: { side: 0.05, up: 0 }, hands: 'one', tip: 'only', off: { elbow: -30 * DEG } },
  'clap': { shape: 'flat', pron: 0, wflex: 0, swivel: 10 * DEG, short: 0, seed: 'chest', anchor: { side: 0, up: 0 }, hands: 'both' },
  'push-stretch': { shape: 'flat', pron: 0, wflex: 0, swivel: 10 * DEG, short: 0, seed: 'chest', anchor: { side: 0, up: 0 }, hands: 'both' },
  'wrist-glance': { shape: 'relaxed', pron: 80 * DEG, wflex: 0, swivel: 30 * DEG, short: 0, seed: 'face-front', anchor: { side: -0.1, up: -0.15 }, hands: 'one' },
  'hip': { shape: 'flat', pron: 0, wflex: 0, swivel: 30 * DEG, short: 0, seed: 'hip', anchor: { side: 0, up: 0 }, hands: 'one' },
  'back-hold': { shape: 'relaxed', pron: 0, wflex: 0, swivel: -120 * DEG, short: 0, seed: 'lower-back', anchor: { side: 0, up: 0 }, hands: 'one' },
}

/**
 * The way to and from `back-hold`, degrees from its key: the forearm turned out and the arm out, so the elbow swings
 * back first and the forearm turns in behind her. Straight from the hanging rest, the hand passed through the side of
 * her hip and then into her buttocks on the Chisa test rig.
 */
export const BACK_HOLD_VIA = { twist: -30, abduct: 10 } as const

/** Whether `form` is a held arm form (`ARM_FORMS`), not a speech gesture's. */
export function isArmForm(form: SpeechGestureForm | BodyArmForm): form is BodyArmForm {
  return Object.hasOwn(ARM_FORMS, form)
}

/** Writes the hand of arm form `form` on `side` into a side's arm block (`writeHandShape`); a form may name a hand per side. */
export function writeArmFormHand(form: BodyArmForm, side: BodySide, pose: Float64Array): void {
  const { shape } = ARM_FORMS[form]
  writeHandShape(typeof shape === 'string' ? shape : shape[side], pose)
}

const relaxedHand = new Float64Array(26)
writeHandShape('relaxed', relaxedHand)

/**
 * Writes `shape` into a side's arm block `share` of the way from the relaxed hand (channels 9 to 25), as a static mix
 * of the two hands' joint angles: a key's hand, not a moment on the closing path (`blendHand`).
 */
export function writeHandShare(shape: HandShape, share: number, pose: Float64Array): void {
  writeHandShape(shape, pose)
  for (let j = 9; j < 26; j++)
    pose[j] += (1 - share) * (relaxedHand[j] - pose[j])
}

/** Writes the hand a speech form's stroke lands with (`GestureFormSpec.shapeShare`). */
export function writeFormHand(form: SpeechGestureForm, pose: Float64Array): void {
  writeHandShare(GESTURE_FORMS[form].shape, GESTURE_FORMS[form].shapeShare, pose)
}

/**
 * A ready key's place against 4a's ready key: the hand moved out, up and forward in arm lengths, and the elbow swung out
 * by `swivel` radians.
 */
export interface ReadyOffset {
  readonly out: number
  readonly up: number
  readonly forward: number
  readonly swivel: number
}

export const NO_OFFSET: ReadyOffset = { out: 0, up: 0, forward: 0, swivel: 0 }

export function addOffsets(a: ReadyOffset, b: ReadyOffset): ReadyOffset {
  return { out: a.out + b.out, up: a.up + b.up, forward: a.forward + b.forward, swivel: a.swivel + b.swivel }
}

/** Architecture 4a's energy gain on stroke size, energy in [0, 1]. */
export function gestureGain(energy: number): number {
  return Math.max(0.5, Math.min(1.5, 0.55 + 0.9 * energy))
}

/** Architecture 4a's tempo divisor on stroke and preparation durations, energy in [0, 1]. */
export function gestureTempo(energy: number): number {
  return 0.85 + 0.3 * Math.max(0, Math.min(1, energy))
}
