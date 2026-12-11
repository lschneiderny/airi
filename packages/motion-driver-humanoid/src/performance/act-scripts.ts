import type { BodySide } from './channels'
import type { BodyArmForm, BodyGestureHand, BodyHandsKind, BodyScriptedKind, BodySelfTouchKind } from './contracts'

import { minJerk } from '../dynamics'
import { ARM_START, channelIndex } from './channels'
import { BACK_HOLD_VIA } from './gesture-forms'

/**
 * An arm's offsets from its rest, degrees, by channel of the side's arm block, and `curl`, more curl of the index,
 * middle, ring and little finger at the knuckle and half of it at the middle joint. The middle joint and the tip cannot
 * extend past straight (`JOINT_LIMITS`), so a lift carried there would clamp. `thumb` curls the thumb the same way at
 * its first two joints, and `opposition` turns it across the palm.
 */
type ArmOffsets = Partial<Record<'clavElev' | 'clavProt' | 'flex' | 'abduct' | 'twist' | 'elbow' | 'pron' | 'wflex' | 'wdev' | 'thumb' | 'opposition', number>> & {
  readonly curl?: readonly [index: number, middle: number, ring: number, little: number]
}

/**
 * A pose of an act, degrees, relative to her rest and mirrored by the act's side: `roll` and `yaw` turn toward the
 * side (a side of +1, her right, rolls the top of the trunk or head toward her right and turns her face to her right),
 * pitch is forward or down. `lead` is the arm on the act's side, `other` the arm across from it. A keyed act's arms
 * (`actKey`) hold its key from its start to its last phase, and their offsets are from the key, not from rest.
 */
export interface ActPose {
  readonly trunk?: { readonly lowerPitch?: number, readonly midPitch?: number, readonly upperPitch?: number, readonly roll?: number, readonly yaw?: number }
  readonly head?: { readonly yaw?: number, readonly pitch?: number, readonly roll?: number }
  readonly lead?: ArmOffsets
  readonly other?: ArmOffsets
}

/**
 * One phase of an act: the pose it moves to over its length on a minimum-jerk path from the previous phase's pose (the
 * first starts from rest), and a `wave` on top: `sine` times sin(2 pi hz t) plus `cosine` times cos(2 pi hz t), t from
 * the phase's start, eased in and out by sin^2 over the phase, so it starts and ends at zero with zero slope.
 */
export interface ActPhase {
  readonly to: ActPose
  readonly wave?: { readonly hz: number, readonly sine: ActPose, readonly cosine?: ActPose }
}

/**
 * An act as a table of phases (architecture 4e; idle variance plan 3.1). Natural times them (`idle-scripts.ts`). A keyed
 * act's arm reaches its key over the first `reach` phases (a fraction takes that share of the next phase) and comes
 * home over the last `home` phases (1 each unless given).
 */
export interface ActScript {
  readonly phases: readonly ActPhase[]
  readonly reach?: number
  readonly home?: number
}

const REST: ActPose = {}

/**
 * Catalogue C's side bend, the stretch's one-armed form: the arm on her side goes up over her head, the trunk bends
 * away from it and the head follows. The arm goes up and out, 100 deg of flexion at 55 of abduction, with the elbow
 * soft: raised in front at the stretch's 20 deg of abduction, or at 45 on Chisa's left arm over Natural's shortest
 * return (1 s), the clearance corrector held it in on the way down and its speed stepped. The trunk bends 10 deg, a
 * third of a standing side bend's range.
 */
const SIDE_BEND: ActPose = { trunk: { roll: -10, midPitch: -1 }, head: { roll: -4 }, lead: { clavElev: 8, flex: 100, abduct: 55, elbow: 25 }, other: { abduct: 4 } }
/** Catalogue C's neck stretch: an ear toward the shoulder, the far shoulder down a little. */
const NECK_TILT: ActPose = { head: { roll: 18, pitch: 3 }, other: { clavElev: -3 } }
const NECK_DOWN: ActPose = { head: { pitch: 16 } }
const NECK_TILT_OTHER: ActPose = { head: { roll: -18, pitch: 3 }, lead: { clavElev: -3 } }
/**
 * Catalogue C: the forearms come up a little so the hands hang free, then shake or circle at the wrist (1.2 Hz). The
 * shake is 3 Hz, spread over the wrist, the forearm's turn and the elbow: a shake of 4 to 6 Hz would change a joint's
 * speed faster than the act layer's smoothness bound (0.25 deg per tick per tick) at any size a viewer sees. The
 * relaxed wrist passes about a third of its 3 Hz input on the Chisa test rig (its followers' cascade lag is not in the
 * feed-forward), so the shake asks 20 deg of the wrist for about 7.
 */
const HANDS_FREE: ActPose = { lead: { elbow: 25, flex: 8 }, other: { elbow: 25, flex: 8 } }
const HANDS_FRONT: ActPose = { lead: { elbow: 50, flex: 18 }, other: { elbow: 50, flex: 18 } }
/** Catalogue F: looking up, the chest opens a little; looking over a shoulder, the trunk turns with the head. */
const LOOK_UP: ActPose = { trunk: { upperPitch: -4, midPitch: -2 }, lead: { clavElev: 2 }, other: { clavElev: 2 } }
const OUTFIT: ActPose = { trunk: { upperPitch: 4, midPitch: 2 }, head: { pitch: 6 }, lead: { abduct: 8 }, other: { abduct: 8 } }
const OUTFIT_TURN: ActPose = { trunk: { upperPitch: 4, midPitch: 2, yaw: 10 }, head: { pitch: 6 }, lead: { abduct: 8 }, other: { abduct: 8 } }
const OUTFIT_BACK: ActPose = { trunk: { upperPitch: 4, midPitch: 2, yaw: -8 }, head: { pitch: 6 }, lead: { abduct: 8 }, other: { abduct: 8 } }
const OVER_SHOULDER: ActPose = { trunk: { yaw: 18, upperPitch: -1 } }
/**
 * Catalogue A's self-touch: the hand goes to its key (`AT_KEY`), the motion plays there, and the hand goes home. Each motion stays
 * on the surface the key touches: the eye is rubbed and the cheek scratched by the wrist swinging the fingertips
 * across it in the plane of the palm, the rub slow and wide, the scratch quicker and shorter; the lip tap holds the
 * index lifted at its knuckle and swings it, so the fingertip comes off the lips and back onto them (the key's wrist is
 * already near its extension limit); the drum holds every finger lifted and rolls it from the little finger to the
 * index (a sixth of a turn apart). The rates and sizes are the layer's, under its smoothness bound. The sizes are what
 * the layer asks for: the wrist's deviation and the fingers reach their followers through the arm's cascade links
 * (`BodyArms.cascade`), which on the held key's active followers pass about half of a finger's wave at these rates, so
 * the tap and the drum ask for a wave about twice their lift (the tap lifts 5 deg and swings 8.5, the drum lifts 8.5 and
 * rolls 16), and the finger's downstroke comes back to the touch.
 */
const AT_KEY: ActPose = {}
const TAP: ActPose = { lead: { curl: [-5, 0, 0, 0] } }
const DRUM: ActPose = { lead: { curl: [-8.5, -8.5, -8.5, -8.5] } }
const DRUM_ROLL = { hz: 2.2, sine: { lead: { curl: [-16, -8, 8, 16] } }, cosine: { lead: { curl: [0, -13.86, -13.86, 0] } } } as const
/**
 * Behind the head: the fingers scratch the nape together, curling and opening at the drum's rate and size, and the
 * hand rubs the back of the head in small circles, the forearm turning while the upper arm swings in and out. The keys
 * hold the wrist near its flexion limit and the elbow near its own, so the rub's circle is in the forearm and the
 * shoulder, not there. The hand goes home over the last two phases through the form's via, the elbow opened off the
 * head first (`ARM_FORMS` `off`).
 */
const NAPE_SCRATCH = { hz: 2.2, sine: { lead: { curl: [16, 16, 16, 16] } } } as const
const HEAD_RUB = { hz: 1.2, sine: { lead: { pron: 14 } }, cosine: { lead: { abduct: 4 } } } as const
/**
 * Catalogue A's hands together, at the clasp (the right hand over the left, palm on its back), held 4 deg further
 * forward at the shoulders: the clasp's lower hand lies on the body's surface, and its palm sampled from the wrist to
 * the knuckles came 0.009 to 0.016 A inside the body's proxies on the three fixture rigs, which the waves below deepen;
 * held forward it stays outside them all. The rub bends both elbows together, which slides the hands across each other
 * along their length (0.04 A each way) with the palms kept together; the wring turns both forearms the same way on each
 * arm, so the hands twist against each other; the twiddle lifts the thumbs above the clasp and circles them there half
 * a turn apart. The circle is centred inside the thumb's limits: on the clasp's upper hand the thumb's first joint and
 * its opposition rest 5 deg from their lower limits (`wrap`), and a circle about them clamped there and stepped the
 * opposition by 0.4 deg per tick per tick. As for the drum, the cascade passes the thumbs only part of their wave.
 */
const CLASPED: ActPose = { lead: { flex: 4 }, other: { flex: 4 } }
const HAND_RUB = { hz: 2, sine: { lead: { elbow: 5 }, other: { elbow: 5 } } } as const
const HAND_WRING = { hz: 1.1, sine: { lead: { pron: 12 }, other: { pron: 12 } } } as const
const THUMBS_UP: ActPose = { lead: { flex: 4, thumb: 20, opposition: 14 }, other: { flex: 4, thumb: 20, opposition: 14 } }
const THUMB_TWIDDLE = { hz: 1.4, sine: { lead: { thumb: 16 }, other: { thumb: -16 } }, cosine: { lead: { opposition: 12 }, other: { opposition: -12 } } } as const
/**
 * Idle variance plan S4b. The clap (catalogue E, a clap of realisation): the hands come up to the `clap` key held apart
 * at the shoulders (`CLAP_OPEN`), meet there palm to palm at the end of the second phase, the beat, rest together a
 * moment and go home. The arms reach the key over the first 1.75 phases (`reach`): a shorter reach let a clap let go
 * early change a joint's speed by 0.26 to 0.29 deg per tick per tick, over the layer's bound, and a reach over both
 * phases left the palms 0.028 A apart at the beat. The push stretch (catalogue C): the hands go out to the `push-stretch` key, fingers interlaced
 * and palms out, then the shoulders come forward and the upper back rounds into the stretch (`PUSH_FAR`), which moves
 * both hands together, so they stay interlaced. The wrist glance (catalogue B): the forearm comes up across the front
 * to the `wrist-glance` key, held while the eyes are on the wrist.
 */
const BEHIND_VIA: ActPose = { lead: BACK_HOLD_VIA, other: BACK_HOLD_VIA }
const CLAP_OPEN: ActPose = { lead: { abduct: 10, elbow: -8 }, other: { abduct: 10, elbow: -8 } }
const PUSH_FAR: ActPose = { trunk: { upperPitch: 3, midPitch: 2 }, head: { pitch: 4 }, lead: { clavProt: 6 }, other: { clavProt: 6 } }

/**
 * Each scripted kind's phases, one table per variant, as many phases as Natural's table of the same kind and variant
 * (the host's test holds them together). Every table ends at rest. The sizes are the layer's; a viewer reads them
 * from the front at full-body scale.
 */
export const ACT_SCRIPTS: Record<BodyScriptedKind, readonly ActScript[]> = {
  'side-bend': [{ phases: [{ to: SIDE_BEND }, { to: SIDE_BEND }, { to: REST }] }],
  'neck-stretch': [
    { phases: [{ to: NECK_TILT }, { to: NECK_TILT }, { to: REST }] },
    { phases: [{ to: NECK_TILT }, { to: NECK_DOWN }, { to: NECK_TILT_OTHER }, { to: NECK_TILT_OTHER }, { to: REST }] },
  ],
  'shake-out': [
    { phases: [{ to: HANDS_FREE }, { to: HANDS_FREE, wave: { hz: 3, sine: { lead: { wflex: 20, pron: 8, elbow: 3 }, other: { wflex: -20, pron: -8, elbow: -3 } } } }, { to: REST }] },
    { phases: [{ to: HANDS_FRONT }, { to: HANDS_FRONT, wave: { hz: 1.2, sine: { lead: { wflex: 20 }, other: { wflex: 20 } }, cosine: { lead: { wdev: 12 }, other: { wdev: -12 } } } }, { to: REST }] },
  ],
  'look-up': [{ phases: [{ to: LOOK_UP }, { to: LOOK_UP }, { to: REST }] }],
  'outfit-look': [{ phases: [{ to: OUTFIT }, { to: OUTFIT_TURN }, { to: OUTFIT_BACK }, { to: REST }] }],
  'shoulder-look': [{ phases: [{ to: OVER_SHOULDER }, { to: OVER_SHOULDER }, { to: REST }] }],
  // The eyes follow the path (Natural's glances); the head tips a little as it tracks.
  'fly-follow': [{ phases: [{ to: { head: { roll: 3 } } }, { to: { head: { roll: -2 } } }, { to: { head: { roll: 3 } } }, { to: { head: { roll: -2 } } }, { to: REST }] }],
  // Catalogue H: the head shakes side to side (3 Hz, 13 deg), then lifts with the shoulders, awake.
  'head-shake': [{ phases: [{ to: REST, wave: { hz: 3, sine: { head: { yaw: 13 } } } }, { to: { head: { pitch: -6 }, lead: { clavElev: 3 }, other: { clavElev: 3 } } }, { to: REST }] }],
  'eye-rub': [{ phases: [{ to: AT_KEY }, { to: AT_KEY, wave: { hz: 2, sine: { lead: { wdev: 12 } } } }, { to: REST }] }],
  'cheek-scratch': [{ phases: [{ to: AT_KEY }, { to: AT_KEY, wave: { hz: 2.5, sine: { lead: { wdev: 10 } } } }, { to: REST }] }],
  'lip-tap': [{ phases: [{ to: TAP }, { to: TAP, wave: { hz: 2, sine: { lead: { curl: [8.5, 0, 0, 0] } } } }, { to: REST }] }],
  'thigh-drum': [{ phases: [{ to: DRUM }, { to: DRUM, wave: DRUM_ROLL }, { to: REST }] }],
  'nape-scratch': [{ phases: [{ to: AT_KEY }, { to: AT_KEY, wave: NAPE_SCRATCH }, { to: REST }, { to: REST }], home: 2 }],
  'head-rub': [{ phases: [{ to: AT_KEY }, { to: AT_KEY, wave: HEAD_RUB }, { to: REST }, { to: REST }], home: 2 }],
  'hand-rub': [{ phases: [{ to: CLASPED }, { to: CLASPED, wave: HAND_RUB }, { to: REST }] }],
  'hand-wring': [{ phases: [{ to: CLASPED }, { to: CLASPED, wave: HAND_WRING }, { to: REST }] }],
  'thumb-twiddle': [{ phases: [{ to: THUMBS_UP }, { to: THUMBS_UP, wave: THUMB_TWIDDLE }, { to: REST }] }],
  'clap': [{ phases: [{ to: CLAP_OPEN }, { to: AT_KEY }, { to: AT_KEY }, { to: REST }], reach: 1.75 }],
  'push-stretch': [{ phases: [{ to: AT_KEY }, { to: PUSH_FAR }, { to: REST }] }],
  'wrist-glance': [{ phases: [{ to: AT_KEY }, { to: AT_KEY }, { to: REST }] }],
  // S5a's held posture: the clasp, held still for Natural's 20 to 120 s hold while breath and sway play on.
  'clasp-hold': [{ phases: [{ to: CLASPED }, { to: CLASPED }, { to: REST }] }],
  // S5c's held posture: both hands (variant 0) or the lead one (1) at the hip key, held while breath and sway play on.
  'hands-on-hips': [{ phases: [{ to: AT_KEY }, { to: AT_KEY }, { to: REST }] }, { phases: [{ to: AT_KEY }, { to: AT_KEY }, { to: REST }] }],
  // S5d's held posture: both hands behind the back, in and out through the elbows swung back (`BACK_HOLD_VIA`).
  'hands-behind': [{ phases: [{ to: BEHIND_VIA }, { to: AT_KEY }, { to: AT_KEY }, { to: BEHIND_VIA }, { to: REST }] }],
}

export function isScriptedKind(kind: string): kind is BodyScriptedKind {
  return kind in ACT_SCRIPTS
}

const SELF_TOUCH_KINDS: readonly string[] = ['eye-rub', 'cheek-scratch', 'lip-tap', 'thigh-drum', 'nape-scratch', 'head-rub'] satisfies readonly BodySelfTouchKind[]

export function isSelfTouchKind(kind: string): kind is BodySelfTouchKind {
  return SELF_TOUCH_KINDS.includes(kind)
}

/** The two-hand key both arms of each hands-together kind take (`BodyReach.armForm`). */
export const HANDS_KEYS: Readonly<Record<BodyHandsKind, Extract<BodyArmForm, 'clasp' | 'clap' | 'push-stretch' | 'hip' | 'back-hold'>>> = { 'hand-rub': 'clasp', 'hand-wring': 'clasp', 'thumb-twiddle': 'clasp', 'clap': 'clap', 'push-stretch': 'push-stretch', 'clasp-hold': 'clasp', 'hands-on-hips': 'hip', 'hands-behind': 'back-hold' }

export function isHandsKind(kind: string): kind is BodyHandsKind {
  return kind in HANDS_KEYS
}

/**
 * The arm form a keyed act holds and the hands that hold it, for an act led by `side`: a self-touch act's and the wrist
 * glance's form of its own name on the lead hand, a hands-together act's two-hand key (`HANDS_KEYS`) on both, or on the
 * lead hand alone for one hand on the hip (`hands-on-hips` variant 1); null for an act without a key.
 */
export function actKey(kind: BodyScriptedKind, side: BodySide, variant: number): { readonly side: BodyGestureHand, readonly form: BodyArmForm } | null {
  if (isSelfTouchKind(kind) || kind === 'wrist-glance')
    return { side, form: kind }
  if (isHandsKind(kind))
    return { side: kind === 'hands-on-hips' && variant === 1 ? side : 'both', form: HANDS_KEYS[kind] }
  return null
}

const c = channelIndex
/**
 * How an act's trunk roll spreads over the lower, mid and upper trunk, most at the waist: the shares the stand's
 * counter-roll had (3.2, 1.6 and 1.0 degrees) before the stand was fitted to capture (`STAND_FIT`). The acts keep them.
 */
const ACT_ROLL_DEGREES = [3.2, 1.6, 1.0] as const
export const ROLL_SHARES = ACT_ROLL_DEGREES.map(degrees => degrees / ACT_ROLL_DEGREES.reduce((sum, value) => sum + value, 0))
/** A trunk turn spread up the spine, more at the chest (architecture 4b's yaw shares). */
const YAW_SHARES = [0.25, 0.35, 0.4] as const
/** The neck's share of a head pose, as the posture generator splits it. */
const NECK = 0.35
const ARM_CHANNELS = ['clavElev', 'clavProt', 'flex', 'abduct', 'twist', 'elbow', 'pron', 'wflex', 'wdev', 'thumb'] as const

/** Adds `k` times `pose`, mirrored by `side` (+1 her right), to `out`, degrees by body channel. */
function addPose(out: Float64Array, pose: ActPose, side: -1 | 1, k: number): void {
  if (k === 0)
    return
  const { trunk, head, lead, other } = pose
  if (trunk) {
    out[c('lowerPitch')] += k * (trunk.lowerPitch ?? 0)
    out[c('midPitch')] += k * (trunk.midPitch ?? 0)
    out[c('upperPitch')] += k * (trunk.upperPitch ?? 0)
    // Positive roll tilts the top toward her right, positive yaw turns her face toward her left.
    const roll = side * (trunk.roll ?? 0)
    const yaw = -side * (trunk.yaw ?? 0)
    out[c('lowerRoll')] += k * ROLL_SHARES[0] * roll
    out[c('midRoll')] += k * ROLL_SHARES[1] * roll
    out[c('upperRoll')] += k * ROLL_SHARES[2] * roll
    out[c('lowerYaw')] += k * YAW_SHARES[0] * yaw
    out[c('midYaw')] += k * YAW_SHARES[1] * yaw
    out[c('upperYaw')] += k * YAW_SHARES[2] * yaw
  }
  if (head) {
    const yaw = -side * (head.yaw ?? 0)
    const pitch = head.pitch ?? 0
    const roll = side * (head.roll ?? 0)
    out[c('neckYaw')] += k * NECK * yaw
    out[c('neckPitch')] += k * NECK * pitch
    out[c('neckRoll')] += k * NECK * roll
    out[c('headYaw')] += k * (1 - NECK) * yaw
    out[c('headPitch')] += k * (1 - NECK) * pitch
    out[c('headRoll')] += k * (1 - NECK) * roll
  }
  const leadSide: BodySide = side < 0 ? 'left' : 'right'
  for (const [arm, offsets] of [[leadSide, lead], [leadSide === 'left' ? 'right' : 'left', other]] as const) {
    if (!offsets)
      continue
    // The thumb's first joint follows the wrist in the block (`writeHandShape`); its second takes half, as a finger's.
    for (let j = 0; j < ARM_CHANNELS.length; j++)
      out[ARM_START[arm] + j] += k * (offsets[ARM_CHANNELS[j]] ?? 0)
    out[ARM_START[arm] + 10] += k * (offsets.thumb ?? 0) / 2
    out[ARM_START[arm] + 25] += k * (offsets.opposition ?? 0)
    // Finger f's three joints follow the thumb's in the block (`writeHandShape`).
    offsets.curl?.forEach((degrees, f) => {
      out[ARM_START[arm] + 12 + f * 3] += k * degrees
      out[ARM_START[arm] + 13 + f * 3] += k * degrees / 2
    })
  }
}

/**
 * Writes the pose of `script`, timed by Natural's `phases`, at `age` seconds after the act's start into `out` (cleared
 * first), degrees by body channel. Before the start and after the last phase it is rest.
 */
export function scriptPose(script: ActScript, phases: readonly number[], side: -1 | 1, age: number, out: Float64Array): void {
  out.fill(0)
  let from = 0
  for (let i = 0; i < script.phases.length; i++) {
    const seconds = phases[i] ?? 0
    if (age >= from + seconds) {
      from += seconds
      continue
    }
    if (age < from)
      return
    const phase = script.phases[i]
    const local = age - from
    const u = local / seconds
    const blend = minJerk(u)
    addPose(out, i === 0 ? REST : script.phases[i - 1].to, side, 1 - blend)
    addPose(out, phase.to, side, blend)
    if (phase.wave) {
      const envelope = Math.sin(Math.PI * u) ** 2
      const angle = 2 * Math.PI * phase.wave.hz * local
      addPose(out, phase.wave.sine, side, envelope * Math.sin(angle))
      if (phase.wave.cosine)
        addPose(out, phase.wave.cosine, side, envelope * Math.cos(angle))
    }
    return
  }
}
