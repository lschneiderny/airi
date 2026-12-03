import type { BodyChannel, BodySide } from './channels'
import type { BodyArmForm, BodyFootStep, BodyGazeGoal, BodyGestureHand, BodyIdleAct, BodyIdleKind, BodyScriptedKind } from './contracts'
import type { BodyReach } from './reach'
import type { LayerOutput, PerformanceContext, PerformanceLayer, PerformancePlan } from './stack'

import { minJerk } from '../dynamics'
import { deriveSeed } from '../noise'
import { createRandomStream } from '../random'
import { ACT_SCRIPTS, HANDS_KEYS, isHandsKind, isScriptedKind, isSelfTouchKind, ROLL_SHARES, scriptPose } from './act-scripts'
import { armResponse } from './arms'
import { ARM_START, BODY_CHANNELS, BODY_TICK, CHANNEL_GROUPS, channelIndex, DEG, freeShare, SIDES } from './channels'
import { path } from './cues'
import { followerInverse } from './gesture-arms'
import { writeArmFormHand } from './gesture-forms'
import { writeHandShape } from './hand-shapes'
import { TUCK_TILT } from './reach'

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

const c = channelIndex
const sideOf = (side: number): BodySide => side < 0 ? 'left' : 'right'

/**
 * Natural's head and body units as the MMD body read them before the performer existed (idle agency ADR, "What it
 * writes"): 30 degrees per head unit, 10 per body unit. A form that keeps one of main's shapes converts it with these.
 */
const NATURAL = { head: 30, body: 10 } as const
/** Architecture 3g: a layer's exit ramp; the shortest fade of a behaviour let go before its end. */
const EXIT = 0.35
/** Natural's look-around glances reach 0.7 aside and 0.22 up (`idle-activities.ts`); architecture 4e act 4 looks 35 deg aside and 20 deg up. */
const LOOK = { yaw: 35 * DEG / 0.7, pitch: 20 * DEG / 0.22 } as const
/** Architecture 4b nod: head 0.7 and neck 0.3 of the pitch, torso mid 0.12 of it. */
const NOD = { head: 0.7, neck: 0.3, mid: 0.12 } as const
/** Architecture 4f standing doze, as a nod-off and waking reach it: the head to +18 deg, the torso lower to +3, a 3 deg overshoot up. */
const DOZE = { head: 18, lower: 3, overshoot: 3 } as const
/** Architecture 4f waking: the head lifts with a 15 % overshoot and the clavicles rise 4 deg for 0.4 s. */
const WAKE = { overshoot: 0.15, clavicle: 4, clavicleSeconds: 0.4 } as const
/**
 * The shortest fade, seconds, of a behaviour let go early, when its form needs longer than Natural's release: a
 * stretch's arms take the stretch's own fall and settle (1.6 s), a side bend's raised arm about its own return (1.2 s),
 * a hand at the face about its own return (1 s: let go at the reach's fastest, 0.4 s changed a joint's speed by up
 * to 0.38 deg per tick per tick on Ellen), and waking holds until the shoulders' rise has settled.
 */
const OWN_RELEASE: Partial<Record<BodyIdleKind, number>> = { 'stretch': 1.6, 'sleep': WAKE.clavicleSeconds + 0.3, 'side-bend': 1.2, 'eye-rub': 1, 'cheek-scratch': 1, 'lip-tap': 1, 'nape-scratch': 1.2, 'head-rub': 1.2, 'hand-rub': 1, 'hand-wring': 1, 'thumb-twiddle': 1, 'clap': 1, 'push-stretch': 1, 'wrist-glance': 1, 'clasp-hold': 1, 'hands-on-hips': 1, 'hands-behind': 1 }

/**
 * The phase a bound sway plays at `time`: Natural's while it comes, else the latest one carried on at its rate, so the
 * form never switches to its closed form, and never steps, before it ends.
 */
function groovePhase(a: Act, phase: number | null, time: number): number {
  const groove = a.groove
  if (phase === null)
    return groove === null ? 0 : groove.phase + groove.rate * (time - groove.at)
  const rate = groove !== null && time > groove.at ? (phase - groove.phase) / (time - groove.at) : groove?.rate ?? 0
  a.groove = { phase, at: time, rate }
  return phase
}

/**
 * S5b's contrapposto (idle variance plan catalogue D), on top of the posture's own weight shift and in proportion to
 * the weight she carries: the pelvis goes a quarter further over the stance foot (4f's rest gain of 1.25), the free
 * hip drops 2 degrees more and the chest counter-tilts 2.5 degrees more, so the hip reads cocked. It eases over
 * Natural's 1.5 s at either end.
 */
const CONTRAPPOSTO = { ease: 1.5, lateral: 0.25, hipDrop: 2, counterRoll: 2.5 } as const

function trapezoid(age: number, attack: number, hold: number, release: number): number {
  if (age <= 0 || age >= attack + hold + release)
    return 0
  if (age < attack)
    return minJerk(age / attack)
  return age < attack + hold ? 1 : 1 - minJerk((age - attack - hold) / release)
}

const raisedCosine = (u: number) => u <= 0 || u >= 1 ? 0 : 0.5 - 0.5 * Math.cos(2 * Math.PI * u)
/** The shortest bounce on the heels, seconds: 0.6 of a 14 deg raise this fast peaks at 0.13 deg/tick² in the feet. */
const BOUNCE_PERIOD = 0.3

/**
 * Architecture 4e act 3's re-plant: the free foot lifts once it carries 5 % of her weight (support 0.9) and sets down
 * at a new place (`PLACE`). The first form stepped 0.02 L high in the turn planner's 0.4 s and only turned about the
 * root, which moved the shoe a few pixels while the knee and head shift caught the eye (stand-life audit); the second
 * lifted 0.035 L over 0.5 s but landed mostly nearer or farther, which only the side view shows. The step now lifts
 * 0.045 L and lands at another width and toe-out, which the front view shows. It keeps its 0.5 s: a short shift-stance
 * (1.2 s) has about that much left once her weight is off the foot, and a step that cannot land by the end is skipped.
 */
const REPLANT = { unloaded: 0.9, seconds: 0.5, lift: 0.045 } as const
/**
 * Where a re-planted foot may land, leg lengths from its standing place: `out` away from her midline and `forward`,
 * each a range, at least `moved` wider or narrower than where the foot last stood, and turned out by `toeOut` degrees
 * or set back near straight (`straight`), the one it was not, so every re-plant changes the stance width and the
 * foot's angle as seen from the front. A placement is absolute, so successive re-plants stay inside the ranges and
 * never add up. The ranges are the layer's: about a foot's width out or in and a third of a foot forward or back of
 * the bind stance, and a relaxed stance's turned-out foot (a third of the 30 degrees of a ballet first position).
 */
const PLACE = { out: [-0.02, 0.08], forward: [-0.03, 0.05], moved: 0.05, toeOut: [8, 12], straight: [0, 3], tries: 32 } as const
/** A foot's re-plant: leg lengths out and forward of its standing place, and radians from its standing angle. */
interface Placement { out: number, forward: number, yaw: number }
const NO_STEPS: readonly BodyFootStep[] = []

/**
 * Architecture 4e act 6, clasp and rock: the hands reach from 0.1 s; the first hand lets go 1.5 s and the second 1.1 s
 * before the end, so each is home by it (a held form's way home is 1.3 times its 0.4 to 0.6 s preparation). The rocks:
 * 0.012 L, two to four, below 0.35 Hz, eased in and out over 0.6 s. 4e sets the anchor, the rock and the band; the
 * reach and release times are the layer's.
 */
const CLASP = { reach: 0.1, firstOff: 1.5, lastOff: 1.1, rock: 0.012, rocks: [2, 4], band: 0.35, ease: 0.6 } as const
/**
 * Architecture 4e act 8, the hair tuck: the hand reaches the tuck's anchor from 0.1 s (`hair-touch`), sweeps back from
 * 0.9 s (`hair-sweep`) and lets go 0.9 s before the end, as the temple reach did. 0.7 s is the longest rise the
 * gesture layer plans, (0.25 + 0.35) / 0.85 s for a hand travelling one arm length at the slowest tempo, and the wrist
 * turns the hand onto the hair after it: its channels take longer for a larger turn. From 0.8 s the sweep started while
 * the fingertips were still 0.06 arm lengths short of the anchor on the Chisa test rig. 4e sets the anchor, the sweep
 * and the tilt; the times are the layer's.
 */
const TUCK = { reach: 0.1, sweep: 0.9, off: 0.9 } as const
/**
 * Architecture 4e act 5, the hand inspect: the hand reaches its key in front of her from 0.1 s and lets go 1 s before the
 * end, as the hair tuck does (0.9 s), so it is home by the end. The look is Natural's (`BodyIdleAct.glances`).
 */
const INSPECT = { reach: 0.1, off: 1 } as const
/** Architecture 4e act 7's finger flick: `open` for 0.15 s at each forward peak of the swing. */
const FLICK = 0.15
const SWING_PEAK = Math.atan(Math.SQRT2) / Math.PI
/** The push `sin(2 pi u) sin(pi u)` at its forward peak (`SWING_PEAK`), to scale the push to its peak. */
const SWING_PUSH_PEAK = Math.sin(2 * Math.PI * SWING_PEAK) * Math.sin(Math.PI * SWING_PEAK)
/**
 * The arm swing's pendulum, degrees at its forward peak: both arms push forward together, `flex` forward and `back` of
 * it behind, and the forearm swings on through the elbow (`elbow`, trailing the push by `trail` of a period) while the
 * hands come in front of the thighs (`adduct`), so the hands rise and meet a little at each forward peak. The hand
 * trails the forearm by another `trail`: it drags back through the wrist's ulnar side as the arm goes forward and
 * whips on past it at the peak (`wrist`, degrees per unit of the lag). 4e's swing (8 degrees of flexion, the arms in
 * opposition, as in a walk) moved the hands fore and aft only, which the front view foreshortens, and the stand-life
 * audit could not tell it from the arms' drift. The sizes are the layer's.
 */
const SWING = { flex: 12, back: 0.4, elbow: 14, adduct: 4, wrist: 12, trail: 0.06 } as const

/**
 * Where the eyes look to see the wrist of arm form `form` on `side`, as the gesture layer solves its key: the direction
 * from the eyes (the head bone on a rig without eye bones) to the key's wrist on the rest trunk, radians from her
 * facing. Null when the arm cannot reach it. The key is half an arm length away, so the origin matters: aimed from
 * Chisa's head bone, 0.37 units behind and 0.43 below her eyes, the eyes looked 11 degrees above the wrist.
 */
function handLook(context: PerformanceContext, side: BodySide, form: BodyArmForm): { yaw: number, pitch: number } | null {
  const start = ARM_START[side]
  const pose = Float64Array.from(context.rest.subarray(start, start + 26))
  if (!context.reach.armForm(side, form, pose))
    return null
  const [x, y, z] = context.reach.wrist(side, pose)
  const arm = context.traits.arms[side]
  const length = Math.hypot(arm.upperArm.x, arm.upperArm.y, arm.upperArm.z) + Math.hypot(arm.forearm.x, arm.forearm.y, arm.forearm.z)
  const eyes = context.traits.eyes ?? context.traits.head
  const dx = arm.shoulder.x + x * length - eyes.x
  const dy = arm.shoulder.y + y * length - eyes.y
  const dz = arm.shoulder.z + z * length - eyes.z
  return { yaw: Math.atan2(dx, dz), pitch: Math.atan2(-dy, Math.hypot(dx, dz)) }
}

/**
 * The touch key of `form` on `side`, radians by channel of its arm block (the form's hand shape included), solved on
 * `reach`; null when the arm cannot reach it.
 */
function touchKey(context: PerformanceContext, reach: BodyReach, side: BodySide, form: BodyArmForm): Float64Array | null {
  const start = ARM_START[side]
  const key = Float64Array.from(context.rest.subarray(start, start + 26))
  writeArmFormHand(form, side, key)
  return reach.armForm(side, form, key) ? key : null
}

/**
 * A touch key's offsets this tick, degrees, into `out`: the arm's from the rest arm it was solved on, the hand's from
 * the living hand (`PerformanceContext.hand`), so the hand's life does not show through the key's hand. A `held` key
 * takes the arm's from the living rest too: the arm generator redraws its hanging pose (8 to 12 degrees of pronation),
 * which carried a hand held on the hip up to 0.12 A off it.
 */
function touchKeyOffsets(context: PerformanceContext, side: BodySide, key: Float64Array, out: Float64Array, held = false): Float64Array {
  const start = ARM_START[side]
  for (let j = 0; j < 26; j++)
    out[j] = (key[j] - (j < 9 && !held ? context.rest : context.hand)[start + j]) / DEG
  return out
}

/** A side's arm block with 4a's `open` hand shape in its finger channels (9 to 25). */
function openHand(): Float64Array {
  const pose = new Float64Array(26)
  writeHandShape('open', pose)
  return pose
}

/** Architecture 4e act 2: the two sides of a bilateral act are 120 ms apart. */
const BILATERAL = 0.12
/**
 * The shoulder roll's circle (`path` keys, seconds and degrees): the leading clavicle comes forward 7, rises to 22 above
 * rest as it goes up and over, travels back 12 while still high, drops 4 below rest and settles, over 1.8 s; the other
 * side follows at `follow` of it. The upper arm hangs from the clavicle and is carried round with it: it swings forward
 * 4 and back 7 behind the clavicle by `trail` seconds, out 3 at the top, and the elbow bends 8 as it swings back, so
 * the whole arm, hand included, draws the circle. The chest turns `chestYaw` and opens `chestOpen` at the back of the
 * circle; the head rides along with a `headRoll` tilt. The first circle (up 14, back 12, the head tilting 3) moved the
 * shoulder a few pixels at the default camera, and the stand-life audit read the head and trunk as the act; the sizes
 * are the layer's: a roll a viewer reads from the front at full-body scale.
 */
const ROLL = {
  up: [[0.3, 6], [0.65, 22], [1.0, 14], [1.35, -4], [1.8, 0]],
  back: [[0.3, 7], [0.65, 4], [1.0, -12], [1.35, -5], [1.8, 0]],
  flex: [[0.3, 4], [0.65, 2], [1.0, -7], [1.4, -2], [1.8, 0]],
  abduct: [[0.3, 1], [0.65, 3], [1.0, 2], [1.4, 0], [1.8, 0]],
  elbow: [[0.3, 0], [0.65, 2], [1.0, 8], [1.4, 3], [1.8, 0]],
  seconds: 1.8,
  follow: 0.15,
  trail: 0.12,
  chestYaw: 3,
  chestOpen: 2,
  headRoll: 1.5,
} as const
/** The zone-out's settled silhouette on 4f's rest posture, degrees: chest rounding, shoulders forward, head lower. */
const ZONE = { mid: 3, upper: 2, protraction: 4, head: 4 } as const
/** The channels a stretch moves in a side's arm block: clavicle elevation, flexion, abduction, elbow. */
const STRETCH_CHANNELS = [0, 2, 3, 5] as const
/**
 * A stretch's arms, degrees: at the top 120 of flexion, the soft limit's identity edge (3g: 80 % of the 150 deg limit),
 * 20 out and nearly straight (10), the clavicles up half of the 4b shrug peak (14); on the way up and down the arm passes
 * out at the corrector's guard abduction (6.2: 45, clear of the body on every rig).
 */
const STRETCH = { clavicle: 7, flex: 120, abduct: 20, elbow: 10, guard: 45 } as const

/** One arm's stretch on this rig: its rest, degrees in `STRETCH_CHANNELS` order, and the elbow it folds to on the way. */
interface StretchArm {
  readonly rest: readonly number[]
  readonly fold: number
}

/**
 * A reaching hand travels a nearly straight line (Morasso 1981, Exp Brain Res 42(2):223-227,
 * https://link.springer.com/article/10.1007/BF00236911). On the line from where a stretching hand hangs to where it
 * reaches, the point nearest the shoulder is where the arm is most folded; the elbow there (law of cosines on the rig's
 * segments) is the one the arm bends to halfway up and halfway down, so the elbows lead instead of the arms swinging
 * straight through a T.
 */
function stretchArm(context: PerformanceContext, side: BodySide): StretchArm {
  const keys = context.reach
  const start = ARM_START[side]
  const hanging = Float64Array.from(context.rest.subarray(start, start + 26))
  const raised = hanging.slice()
  raised[2] = STRETCH.flex * DEG
  raised[3] = STRETCH.abduct * DEG
  raised[5] = STRETCH.elbow * DEG
  const from = keys.wrist(side, hanging)
  const to = keys.wrist(side, raised)
  const way = [0, 1, 2].map(k => to[k] - from[k])
  const along = Math.max(0, Math.min(1, -(from[0] * way[0] + from[1] * way[1] + from[2] * way[2]) / (way[0] ** 2 + way[1] ** 2 + way[2] ** 2)))
  const arm = context.traits.arms[side]
  const upper = Math.hypot(arm.upperArm.x, arm.upperArm.y, arm.upperArm.z)
  const forearm = Math.hypot(arm.forearm.x, arm.forearm.y, arm.forearm.z)
  const near = Math.hypot(...[0, 1, 2].map(k => from[k] + along * way[k])) * (upper + forearm)
  const cosine = Math.max(-1, Math.min(1, (upper ** 2 + forearm ** 2 - near ** 2) / (2 * upper * forearm)))
  return { rest: STRETCH_CHANNELS.map(k => hanging[k] / DEG), fold: 180 - Math.acos(cosine) / DEG }
}

/**
 * The next place of a foot re-planted from `last` (`PLACE`): turned out if it stood near straight, else set back near
 * straight, toward its own outside (`outward`, +1 for the left foot, whose toe turns out toward her left); and a width
 * at least `moved` from the last one: the first of `tries` draws far enough, else the end of the range farthest from it
 * (at least 0.05 L away), with a forward place anywhere in its range.
 */
export function replant(last: Placement, outward: 1 | -1, random: () => number): Placement {
  const turned = outward * last.yaw > PLACE.straight[1] * DEG
  const [low, high] = turned ? PLACE.straight : PLACE.toeOut
  const yaw = outward * (low + (high - low) * random()) * DEG
  const forward = PLACE.forward[0] + (PLACE.forward[1] - PLACE.forward[0]) * random()
  for (let i = 0; i < PLACE.tries; i++) {
    const out = PLACE.out[0] + (PLACE.out[1] - PLACE.out[0]) * random()
    if (Math.abs(out - last.out) >= PLACE.moved)
      return { out, forward, yaw }
  }
  const out = last.out - PLACE.out[0] > PLACE.out[1] - last.out ? PLACE.out[0] : PLACE.out[1]
  return { out, forward, yaw }
}

/** A re-plant of `foot` to `place`, starting now. */
function footStep(foot: BodySide, place: Placement, time: number, context: PerformanceContext): BodyFootStep {
  const L = context.traits.legLength
  // `out` points away from her midline: toward her left (+x) for the left foot.
  const outward = foot === 'left' ? 1 : -1
  return { foot, startTime: time, duration: REPLANT.seconds, yaw: place.yaw, lift: REPLANT.lift * L, offset: { x: outward * place.out * L, z: place.forward * L } }
}

/** One behaviour the layer plays; times are performer seconds. */
interface Act {
  readonly record: BodyIdleAct
  readonly start: number
  releaseAt: number | null
  releaseSeconds: number
  /** The gaze goal and the viewer when it started: a look-around aims around the viewer, sleep holds the goal. */
  readonly gaze: BodyGazeGoal
  readonly viewerYaw: number
  /** The arm followers' tension when it started (`PerformanceContext.tension`), which sets the pendulum's period. */
  readonly tension: number
  /** When a stance shift's foot lifted; null before. */
  lift: number | null
  /** A stance shift's support side; resting (4f), the leg she does not stand on, whatever side Natural drew. */
  readonly stance: -1 | 1
  readonly resting: boolean
  /** A clasp's rock count, drawn at its first tick. */
  rocks?: number
  /**
   * A hand inspect's look at its key, radians from her facing (yaw toward her left, pitch down), found at the look's
   * first tick; null when the arm cannot reach the key.
   */
  look?: { yaw: number, pitch: number } | null
  /** A sway that had Natural's beat phase at its first tick plays on it to its end; any other plays its closed form. */
  readonly bound: boolean
  /** A bound sway's latest phase, the tick it came at, and its rate, which carries it on if the phase stops coming. */
  groove: { phase: number, at: number, rate: number } | null
}

/**
 * Layer 4 of 3g (architecture 4e and 4f, reworked by the idle agency ADR's amendment of 2026-11-13): the whole-body form
 * of the behaviour Natural's idle scheduler started. It decides nothing: it plays `input.idle` from the tick it sees a
 * new `seq`, fades out over the release a behaviour let go before its end carries, and stays at weight 0 without one.
 *
 * - Every term is additive, starts at zero with zero slope and returns to zero, so the stack needs no ramp; a new
 *   behaviour while another fades is a cut the stack inertialises.
 * - The head of an act is the performer's: Natural's head offsets reach only the frame Live2D draws. A form that keeps
 *   one of main's shapes converts it at the units the MMD body used before (`NATURAL`).
 * - Arms that reach a place go through `plan.armForm`, so the gesture layer solves, clears and retracts them as it does
 *   an emotion's hand; a weight shift goes through `plan.support`; a look goes through `plan.gaze`; a foot re-plant
 *   goes out as a `footSteps` entry the host's foot stage plays.
 * - Owned groups receive no term and plan nothing, and a walking gait takes the act away.
 * - Variation inside a form (the doze's nod-off times) comes from a stream seeded by the behaviour's `seq`.
 */
export function createActLayer(): PerformanceLayer {
  const channels = new Float64Array(BODY_CHANNELS.length)
  const output: Mutable<LayerOutput> = { channels, weight: 0, sequence: 0 }
  let plan: Mutable<PerformancePlan> = {}
  let act: Act | null = null
  /** The latest behaviour played; a finished one stays in the input and must not replay. */
  let playedSeq: number | null = null
  /** Each arm's stretch on this rig (`stretchArm`), found at the first stretch. */
  let arms: Record<BodySide, StretchArm> | null = null
  /** The open hand an arm swing flicks to (`openHand`), built at the first swing. */
  let flicks: Float64Array | null = null
  /** Where each foot was last re-planted (`Placement`). */
  const planted: Record<BodySide, Placement> = { left: { out: 0, forward: 0, yaw: 0 }, right: { out: 0, forward: 0, yaw: 0 } }
  let steps = NO_STEPS
  /** Deep breaths started: a sigh (4e act 1) and a yawn's long inspiration (Provine 1986) take 4c's sigh inhale. */
  let deepBreaths = 0
  let tick = -1
  /** The act layer's fork of the rig's reach, taken at the first self-touch, and the keys solved on it (`touchKey`). */
  let touchReach: BodyReach | null = null
  const keys = new Map<string, Float64Array | null>()
  /** The playing touch key's offsets this tick (`touchKeyOffsets`), and a hands-together act's other arm's. */
  const keyOffsets = new Float64Array(26)
  const otherKeyOffsets = new Float64Array(26)
  /** A scripted act's pose a tick before, at and a tick after now (`scriptPose`), degrees by channel. */
  const scripted = [new Float64Array(BODY_CHANNELS.length), new Float64Array(BODY_CHANNELS.length), new Float64Array(BODY_CHANNELS.length)] as const

  function update(context: PerformanceContext): void {
    if (context.tick === tick)
      return
    tick = context.tick
    steps = NO_STEPS
    const { input, time } = context
    const record = input.idle
    if (record && record.seq !== playedSeq && record.release === null) {
      playedSeq = record.seq
      const resting = input.directive.rest === 'rest' && Math.abs(context.previous.support) > 0.5
      if (record.kind === 'sigh' || record.kind === 'yawn')
        deepBreaths++
      act = {
        record,
        // A scripted act plays on Natural's timing record from Natural's start, at most a tick or two before this one.
        start: isScriptedKind(record.kind) ? Math.min(time, record.start) : time,
        releaseAt: null,
        releaseSeconds: 0,
        gaze: { yaw: input.gaze.yaw, pitch: input.gaze.pitch, kind: input.gaze.kind },
        viewerYaw: input.viewerYaw,
        tension: Math.max(0, Math.min(1, context.tension)),
        lift: null,
        stance: resting ? (context.previous.support > 0 ? -1 : 1) : record.side,
        resting,
        bound: record.kind === 'sway' && input.groovePhase !== null,
        groove: null,
      }
    }
    if (act && record?.seq === act.record.seq && record.release !== null && act.releaseAt === null) {
      act.releaseAt = time
      // Waking keeps the act until the shoulders' wake rise has settled.
      act.releaseSeconds = Math.max(EXIT, record.release, OWN_RELEASE[act.record.kind] ?? 0)
      // A foot in the air lands before the act lets her weight go.
      if (act.lift !== null)
        act.releaseSeconds = Math.max(act.releaseSeconds, act.lift + REPLANT.seconds - time)
    }
    if (act && (act.releaseAt === null ? time - act.start >= act.record.duration : time - act.releaseAt >= act.releaseSeconds))
      act = null
    channels.fill(0)
    plan = {}
    output.modulation = undefined
    if (act)
      perform(act, context)
  }

  /** Writes the form of `a` at this tick into `channels` and `plan`. */
  function perform(a: Act, context: PerformanceContext): void {
    const { input, time } = context
    const age = time - a.start
    const D = a.record.duration
    const s = a.record.side
    const released = a.releaseAt !== null
    // A sleep's release is her waking, which the sleep form shapes itself.
    const fade = released && a.record.kind !== 'sleep' ? 1 - minJerk((time - (a.releaseAt ?? time)) / a.releaseSeconds) : 1
    const walking = input.gait !== null && input.gait.mode !== 'idle' ? input.gait.weight : 0
    const w = fade * (1 - walking)
    const add = (channel: BodyChannel, degrees: number) => {
      channels[c(channel)] += w * degrees * DEG
    }
    /** Neck and head share a head posture as the posture generator splits it. */
    const head = (yaw: number, pitch: number, roll: number, neck = 0.35) => {
      add('neckYaw', neck * yaw)
      add('neckPitch', neck * pitch)
      add('neckRoll', neck * roll)
      add('headYaw', (1 - neck) * yaw)
      add('headPitch', (1 - neck) * pitch)
      add('headRoll', (1 - neck) * roll)
    }
    /** One of main's normalized head shapes at the MMD units: x yaw, y up, z roll. */
    const naturalHead = (x: number, y: number, z: number) => head(NATURAL.head * x, -NATURAL.head * y, -NATURAL.head * z)
    const clavicles = (degrees: number) => {
      add('leftClavElev', degrees)
      add('rightClavElev', degrees)
    }
    const trunkRoll = (degrees: number) => {
      add('lowerRoll', ROLL_SHARES[0] * degrees)
      add('midRoll', ROLL_SHARES[1] * degrees)
      add('upperRoll', ROLL_SHARES[2] * degrees)
    }
    const free = (groups: readonly ('lowerBody' | 'upperBody')[]) => !released && walking === 0 && groups.every(group => input.owned[group] <= 0.5)
    const reach = (form: BodyArmForm, side: BodyGestureHand) => {
      if (!released && walking === 0)
        plan.armForm = { side, form }
    }
    switch (a.record.kind) {
      case 'stretch': {
        // Bertolucci 2011 (J Bodyw Mov Ther 15(3):268-280, https://pubmed.ncbi.nlm.nih.gov/21665102/): pandiculation
        // extends the limbs and the trunk. Natural's timing: rise 1.3 s, hold 1.6 s, fall 1.1 s, a lower settle. The
        // trunk extends half of each control's limit (6.4); the arms follow `stretchArm`.
        const e = trapezoid(age, 1.3, 1.6, 1.1)
        const settle = raisedCosine((age - 3.5) / 1.7)
        add('lowerPitch', -6 * e)
        add('midPitch', -5 * e + NATURAL.body * 0.2 * settle)
        add('upperPitch', -3 * e)
        naturalHead(s * 0.1 * e, 0.45 * e - 0.14 * settle, s * 0.3 * e)
        arms ??= { left: stretchArm(context, 'left'), right: stretchArm(context, 'right') }
        const tension = Math.max(0, Math.min(1, context.tension))
        for (const side of SIDES) {
          const { rest, fold } = arms[side]
          // The arm away from `s` follows 120 ms later, the two sides' offset of 4e act 2.
          const lag = side === sideOf(s) ? 0 : BILATERAL
          const pose = (at: number) => {
            const t = at - a.start - lag
            const raise = trapezoid(t, 1.3, 1.6, 1.1)
            const out = t <= 0 ? 0 : path(t, [[0.65, STRETCH.guard - rest[2]], [1.3, STRETCH.abduct - rest[2]], [2.9, STRETCH.abduct - rest[2]], [3.6, STRETCH.guard - rest[2]], [D - lag, 0]])
            const elbow = t <= 0 ? 0 : path(t, [[0.65, fold - rest[3]], [1.3, STRETCH.elbow - rest[3]], [2.9, STRETCH.elbow - rest[3]], [3.45, fold - rest[3]], [4, 0]])
            if (a.releaseAt === null || at < a.releaseAt)
              return [STRETCH.clavicle * raise, raise * (STRETCH.flex - rest[1]), out, elbow]
            // Let go early, the arm leaves its course over 3g's exit ramp and comes down over the release, out at the
            // guard abduction in its first third, as on its own fall, then in.
            const since = at - a.releaseAt
            const kept = 1 - minJerk(since / a.releaseSeconds)
            const leave = minJerk(since / EXIT)
            const up = raise + (trapezoid(a.releaseAt - a.start - lag, 1.3, 1.6, 1.1) * kept - raise) * leave
            const aside = path(since / a.releaseSeconds, [[0.35, STRETCH.guard - rest[2]], [1, 0]])
            return [STRETCH.clavicle * up, up * (STRETCH.flex - rest[1]), out + (aside - out) * leave, elbow * kept]
          }
          const before = pose(time - BODY_TICK)
          const now = pose(time)
          const after = pose(time + BODY_TICK)
          for (let i = 0; i < STRETCH_CHANNELS.length; i++) {
            // Under an additive layer the arm's followers are relaxed (3a) and swing past a moving target; the arm gets
            // its offsets through their inverse, as the gesture layer feeds its held forms, so it keeps to its course.
            const [lead, curvature] = i === 0 ? [0, 0] : followerInverse(STRETCH_CHANNELS[i], tension, 0)
            const slope = (after[i] - before[i]) / (2 * BODY_TICK)
            const curve = (after[i] - 2 * now[i] + before[i]) / BODY_TICK ** 2
            channels[ARM_START[side] + STRETCH_CHANNELS[i]] += (1 - walking) * (now[i] + lead * slope + curvature * curve) * DEG
          }
        }
        break
      }
      case 'yawn': {
        // Architecture 4e act 9: head pitch -8, torso mid -3, clavicles +5 while it opens, then 4f's slump (torso lower
        // +3); the hand covers the open mouth (`cover-mouth`). Natural's timing (open 1.4 s, hold 1.1 s, close 1.1 s)
        // matches Provine 1986 (Ethology 72(2):109-122): about 6 s.
        const e = trapezoid(age, 1.4, 1.1, 1.1)
        const after = trapezoid(age - 3.4, 0.4, 0.8, 0.8)
        head(0, -8 * e, -NATURAL.head * s * 0.12 * e)
        add('midPitch', -3 * e)
        add('lowerPitch', 3 * after)
        clavicles(5 * e)
        if (age >= 0.6 && age < 3.2)
          reach('cover-mouth', sideOf(s))
        break
      }
      case 'look-around': {
        // Natural times the glances; architecture 4e act 4 sizes them: 35 deg aside and 20 deg up at Natural's largest
        // glance, held as sustained goals so the 3e gaze model turns the head and, past 25 deg, the trunk.
        if (released)
          break
        for (const glance of a.record.glances) {
          if (age >= glance.at && age < glance.at + glance.hold + 0.1)
            plan.gaze = { yaw: a.viewerYaw + LOOK.yaw * glance.x, pitch: a.gaze.pitch - LOOK.pitch * glance.y, kind: 'sustained' }
        }
        break
      }
      case 'check-in': {
        // Main's check-in tilt (head pitch 0.06, roll 0.2; body roll 0.15) at the MMD units; Natural's glance at the
        // user already brings the free gaze goal to the camera.
        const e = trapezoid(age, 0.5, D - 1.3, 0.8)
        naturalHead(0, 0.06 * e, s * 0.2 * e)
        trunkRoll(-NATURAL.body * s * 0.15 * e)
        break
      }
      case 'peer': {
        // Architecture 4e act 10 (a lean, 4b, toward the side it watches): the support goes to that side and the trunk
        // leans 3 and 2 deg at the lower and mid controls; main's peer head (pitch -0.14, roll 0.1) at the MMD units.
        const e = trapezoid(age, 0.9, D - 2, 1.1)
        add('lowerRoll', 3 * s * e)
        add('lowerPitch', 3 * e)
        add('midRoll', 2 * s * e)
        add('midPitch', 2 * e)
        naturalHead(0, -0.14 * e, s * 0.1 * e)
        if (age < D - 1.1 && free(['lowerBody', 'upperBody']))
          plan.support = s
        break
      }
      case 'zone-out': {
        // Architecture 4f's rest posture for a while (torso lower +3, clavicles -2, head pitch +3) with slack elbows
        // (4c sad, -4 deg); main's zone-out head yaw 0.08 and roll 0.14, and the lift as she comes back (0.08). On top
        // (`ZONE`), so the silhouette changes as her attention leaves (stand-life audit rank 9): her weight sinks onto
        // one leg, the chest rounds, the shoulders come forward and the head drops further.
        const e = trapezoid(age, 1.5, D - 2.1, 0.6)
        const back = raisedCosine((age - (D - 0.9)) / 0.9)
        add('lowerPitch', 3 * e)
        add('midPitch', ZONE.mid * e)
        add('upperPitch', ZONE.upper * e)
        clavicles(-2 * e)
        add('leftClavProt', ZONE.protraction * e)
        add('rightClavProt', ZONE.protraction * e)
        add('leftElbow', -4 * e)
        add('rightElbow', -4 * e)
        head(NATURAL.head * s * 0.08 * e, (3 + ZONE.head) * e - NATURAL.head * 0.08 * back, -NATURAL.head * s * 0.14 * e)
        if (age < D - 0.9 && free(['lowerBody', 'upperBody']))
          plan.support = s
        break
      }
      case 'nod-off': {
        // Natural's droops (sink u^1.5 over the drawn time, catch in 0.28 s, settle in 1.3 s) at 4f's depth: head to
        // +18 deg, 3 deg overshoot up on the catch, shared as 4b nods (head 0.7, neck 0.3, torso mid 0.12), torso lower
        // to +3 with the sink.
        let pitch = 0
        for (const droop of a.record.keys) {
          const local = age - droop.t
          const sink = droop.x
          if (local < 0 || local >= sink + 0.28 + 1.3)
            continue
          if (local < sink)
            pitch = DOZE.head * (local / sink) ** 1.5
          else if (local < sink + 0.28)
            pitch = DOZE.head + (-DOZE.overshoot - DOZE.head) * minJerk((local - sink) / 0.28)
          else
            pitch = -DOZE.overshoot * (1 - minJerk((local - sink - 0.28) / 1.3))
        }
        head(0, pitch, -NATURAL.head * s * 0.25 * 0.5 * Math.max(0, pitch) / DOZE.head, NOD.neck)
        add('midPitch', NOD.mid * pitch)
        add('lowerPitch', DOZE.lower * Math.max(0, pitch) / DOZE.head)
        break
      }
      case 'sway': {
        // Main's sway at the MMD units: the head trails the body (yaw 0.08, bob 0.05 twice a period, roll 0.2) and
        // the trunk turns and rolls 0.3 body units (3 deg) at Natural's drawn period, the roll spread over the trunk
        // as the posture's weight chain spreads it.
        const e = trapezoid(age, 1.5, D - 3, 1.5)
        const phase = a.bound ? groovePhase(a, input.groovePhase, time) : 2 * Math.PI * age / a.record.period
        naturalHead(0.08 * e * Math.sin(phase - Math.PI / 2), 0.05 * e * Math.sin(2 * phase), 0.2 * e * Math.sin(phase))
        const trunk = NATURAL.body * 0.3 * e * Math.sin(phase - 0.6)
        add('lowerYaw', 0.5 * trunk)
        add('midYaw', 0.5 * trunk)
        trunkRoll(-trunk)
        break
      }
      case 'about-to-speak': {
        // Main's breath in and lifted look: head 0.12 up, body 0.28 (2.8 deg) up, taken as trunk extension at the
        // mid control, with the clavicles lifting as on 4e act 1's inhale (4 deg with 4 deg of trunk), here 2.8.
        const e = minJerk(age / 0.5)
        naturalHead(0, 0.12 * e, 0)
        add('midPitch', -NATURAL.body * 0.28 * e)
        clavicles(NATURAL.body * 0.28 * e)
        break
      }
      case 'let-go': {
        // Main's breath out and look aside (head yaw 0.22, pitch -0.16, roll 0.08; body -0.25, 2.5 deg of slump at
        // the lower control) with 4e act 1's exhale: the clavicles drop 2 deg.
        const e = trapezoid(age, 0.45, 1.2, 0.95)
        naturalHead(s * 0.22 * e, -0.16 * e, s * 0.08 * e)
        add('lowerPitch', NATURAL.body * 0.25 * e)
        clavicles(-2 * e)
        break
      }
      case 'sleep': {
        // The doze body is the rest layer's or the sleep clip's. Asleep, the gaze goal holds, so no shift moves the
        // eyes under closed lids. Waking (4f): the head overshoots its rest by 15 % of the drop, the shoulders rise
        // 4 deg for 0.4 s.
        if (!released) {
          plan.gaze = a.gaze
          plan.holdGaze = true
          break
        }
        const wake = time - (a.releaseAt ?? time)
        head(0, path(wake, [[0.6 * a.releaseSeconds, -WAKE.overshoot], [a.releaseSeconds, 0]]) * DOZE.head, 0, NOD.neck)
        clavicles(path(wake, [[0.15, WAKE.clavicle], [WAKE.clavicleSeconds, WAKE.clavicle], [WAKE.clavicleSeconds + 0.3, 0]]))
        break
      }
      // The whole-body kinds (A4) take their sizes and timing from the 3D motion architecture's act table (4e, the
      // row named in each case). A form that does not fit the record's duration is compressed so that it ends by it.
      case 'sigh': {
        // 4e act 1: inhale 1.0 s (torso mid -4, clavicles +4, head -3), hold 0.3 s, exhale 1.6 s (torso lower +3,
        // clavicles -2 with overshoot), then recover.
        const k = Math.min(1, (D - 0.4) / 2.9)
        add('midPitch', path(age, [[1.0 * k, -4], [1.3 * k, -4], [2.9 * k, 0]]))
        add('lowerPitch', path(age, [[1.3 * k, 0], [2.9 * k, 3], [D, 0]]))
        clavicles(path(age, [[1.0 * k, 4], [1.3 * k, 4], [2.4 * k, -2], [2.9 * k, -1], [D, 0]]))
        head(0, path(age, [[1.0 * k, -3], [1.3 * k, -3], [2.9 * k, 1], [D, 0]]), 0)
        break
      }
      case 'shoulder-roll': {
        // 4e act 2, one shoulder at a time (`ROLL`): the leading clavicle circles once (forward, up, back, down) over
        // 1.8 s and the other follows 120 ms later, small; the arm is carried round after the clavicle, the chest turns
        // and opens a little with it, and the head rides along with a small tilt. 4e's form circled both clavicles at
        // the same size and rolled the head 12 deg, so the head led the read and the shoulders did not (stand-life
        // audit rank 15). A second roll goes to the other side.
        const cycle = D / a.record.count
        const index = Math.min(a.record.count - 1, Math.floor(age / cycle))
        const local = age - index * cycle
        const side = index % 2 === 0 ? s : -s
        const lead = sideOf(side)
        // A short roll (Natural draws 3 to 4.5 s for one or two) circles faster, so the trailing arm lands in its cycle.
        const pace = Math.min(1, (cycle - BILATERAL - ROLL.trail) / ROLL.seconds)
        for (const arm of SIDES) {
          const t = (local - (arm === lead ? 0 : BILATERAL)) / pace
          const size = arm === lead ? 1 : ROLL.follow
          channels[ARM_START[arm]] += w * size * path(t, ROLL.up) * DEG
          channels[ARM_START[arm] + 1] += w * size * path(t, ROLL.back) * DEG
          // The arm hangs from the clavicle and is carried round after it.
          const carried = t - ROLL.trail / pace
          add(`${arm}Flex`, size * path(carried, ROLL.flex))
          add(`${arm}Abduct`, size * path(carried, ROLL.abduct))
          add(`${arm}Elbow`, size * path(carried, ROLL.elbow))
        }
        // The chest turns the leading shoulder back (a turn to her left is positive yaw) and opens as it goes back.
        const back = Math.min(0, path(local / pace, ROLL.back)) / ROLL.back[2][1]
        add('upperYaw', -side * ROLL.chestYaw * back)
        add('upperPitch', -ROLL.chestOpen * back)
        head(0, 0, side * path(local / pace, [[0.65, ROLL.headRoll], [1.1, ROLL.headRoll], [ROLL.seconds, 0]]))
        break
      }
      case 'shift-stance': {
        // 4e act 3: the support goes fully to a side. Unloaded, the other foot re-plants (`REPLANT`) at a new width and
        // toe-out (`PLACE`); it lifts only if it lands by the end. Then her weight settles onto the foot she set down, so
        // she stands on one leg again: the first form went back to a half shift there, which read as a parade stance
        // between two acts. Resting (4f), the support goes to the leg she did not stand on and stays there: she changes
        // legs, the foot she leaves re-plants, and the rest layer takes the new leg as its own (g4 review, "let the rest
        // change legs").
        const stance = a.stance
        const foot = sideOf(-stance)
        const unloaded = context.previous.support * stance >= REPLANT.unloaded
        if (a.lift === null && unloaded && context.traits.legIk && free(['lowerBody', 'upperBody']) && age + REPLANT.seconds <= D) {
          planted[foot] = replant(planted[foot], foot === 'left' ? 1 : -1, createRandomStream(deriveSeed(a.record.seq, 3)))
          a.lift = time
          steps = [footStep(foot, planted[foot], time, context)]
        }
        const airborne = a.lift !== null && time < a.lift + REPLANT.seconds
        if (airborne || free(['lowerBody', 'upperBody']))
          plan.support = a.lift !== null && !airborne && !a.resting ? -stance : stance
        break
      }
      case 'contrapposto': {
        // Her weight stays on the drawn leg (positive support is the right foot) while the hip is cocked over it.
        if (free(['lowerBody', 'upperBody']))
          plan.support = s
        const e = trapezoid(age, CONTRAPPOSTO.ease, D - 2 * CONTRAPPOSTO.ease, CONTRAPPOSTO.ease)
        const support = Math.max(-1, Math.min(1, context.previous.support)) * e
        const { feet, legLength, legIk } = context.traits
        if (legIk)
          channels[c('pelvisX')] -= w * CONTRAPPOSTO.lateral * 0.38 * Math.abs(feet.left.ankle.x - feet.right.ankle.x) / (2 * legLength) * support
        add('hipsRoll', -CONTRAPPOSTO.hipDrop * support)
        trunkRoll(CONTRAPPOSTO.counterRoll * support)
        break
      }
      case 'clasp-hands': {
        // 4e act 6: both hands meet at 6.3's front-low contact anchor (the gesture layer's two-hand `clasp`), and the
        // hand away from `s` lets go first (`CLASP`). Behind the back has no sourced target, so both of Natural's
        // variants clasp in front. A rig whose arms cannot reach the anchor keeps its hands hanging (6.3).
        if (age >= CLASP.reach && age < D - CLASP.firstOff)
          reach('clasp', 'both')
        else if (age >= D - CLASP.firstOff && age < D - CLASP.lastOff)
          reach('clasp', sideOf(s))
        // The pelvis rocks fore and aft by 0.012 L, two to four rocks (drawn from the behaviour's own stream), each rock
        // half a cycle of one component at no more than 0.35 Hz, so the rocks spread over the whole act; the act's
        // ease in and out takes them from and back to zero.
        a.rocks ??= Math.min(CLASP.rocks[0] + Math.floor(createRandomStream(deriveSeed(a.record.seq, 6))() * (CLASP.rocks[1] - CLASP.rocks[0] + 1)), Math.floor(2 * CLASP.band * D))
        const forward = CLASP.rock * trapezoid(age, CLASP.ease, D - 2 * CLASP.ease, CLASP.ease) * Math.sin(Math.PI * a.rocks * age / D)
        channels[c('pelvisZ')] += w * forward
        // 5.1: the feet follow onto their balls as the pelvis goes forward over them, by the lean of a leg of length
        // L that carries the pelvis `forward` leg lengths ahead (asin(0.012), 0.7 deg at the peak); going back the
        // soles stay flat, because the performer's foot pitch output turns a foot about its ball only. The lean is
        // squared on its way to the peak, so the soles set down flat with no pitch left moving: the plain lean reached
        // zero at full speed and the foot stage's ball pivot handed over to the flat one mid-motion.
        const lean = Math.max(0, forward)
        const pitch = -Math.asin(lean * lean / CLASP.rock)
        channels[c('leftFootPitch')] += w * pitch
        channels[c('rightFootPitch')] += w * pitch
        break
      }
      case 'hair-touch': {
        // 4e act 8: the hand rises to the side of the head with the fingers at `comb`, sweeps back and returns (`TUCK`),
        // the head tilted toward it (`TUCK_TILT`, which the keys clear). A rig whose arm cannot reach the anchor keeps
        // its hand hanging (6.3).
        if (age >= TUCK.reach && age < TUCK.sweep)
          reach('hair-touch', sideOf(s))
        else if (age >= TUCK.sweep && age < D - TUCK.off)
          reach('hair-sweep', sideOf(s))
        head(0, 0, TUCK_TILT.degrees * s * trapezoid(age, 0.6, D - 1.5, 0.9), TUCK_TILT.neck)
        break
      }
      case 'hand-inspect': {
        // 4e act 5: the hand on the side rises to the key in front of her (`face-front`), the nails toward her with the
        // fingers curled (variant 0) or the hand flat (variant 1), and goes home (`INSPECT`). The eyes follow it only
        // while her own idle glance holds the gaze: Natural starts and ends that glance, saccade included, and any
        // higher glance takes it over while the hand stays up. A rig without the act (`handInspect`: no finger bones,
        // or a key out of reach) keeps its hand hanging and its gaze where Natural puts it, as a hair touch does.
        if (!context.capabilities.handInspect)
          break
        const form = a.record.variant === 0 ? 'nail-curl' : 'nail-flat'
        const side = sideOf(s)
        if (age >= INSPECT.reach && age < D - INSPECT.off)
          reach(form, side)
        if (!released && walking === 0 && input.gaze.idleAct) {
          a.look ??= handLook(context, side, form)
          if (a.look)
            plan.gaze = { yaw: input.facingYaw + a.look.yaw, pitch: a.look.pitch, kind: 'sustained' }
        }
        break
      }
      case 'heel-rock': {
        // 4e act 11: two or three raises, pelvis up 0.012 L, both feet toe-down 14 deg about the ball (5.1; the foot
        // stage turns them about it), 0.45 s up and down each, clavicles +2 at each top. Variant 1 bounces on the heels
        // (the idle variance plan's family D): twice as many raises, each 0.3 to 0.45 s and 0.6 of the size, as many as
        // fit the behaviour. The tolerance keeps a length Natural sized to fit them, measured end minus start, from losing
        // one to rounding.
        const bounce = a.record.variant === 1
        const raises = bounce ? Math.min(2 * a.record.count, Math.max(1, Math.floor(D / BOUNCE_PERIOD + 1e-6))) : a.record.count
        const period = bounce ? Math.min(0.45, D / raises) : Math.min(0.9, D / raises)
        const size = bounce ? 0.6 : 1
        const index = Math.min(raises - 1, Math.floor(age / period))
        const bump = size * raisedCosine((age - index * period) / period)
        channels[c('pelvisY')] += w * 0.012 * bump
        add('leftFootPitch', -14 * bump)
        add('rightFootPitch', -14 * bump)
        clavicles(2 * bump)
        break
      }
      case 'arm-swing': {
        // 4e act 7: pushes into the arm pendulums, two or three times at the pendulum's own period: the relaxed
        // upper-arm follower's at her tension when the swing began (3f, `armResponse`), as many as fit the behaviour.
        // Both arms swing together (`SWING`), and at each forward peak the hands flick open (`open` for 0.15 s,
        // centred on the peak).
        const period = 1 / armResponse(2, 0, a.tension)[0]
        const pushes = Math.max(1, Math.min(a.record.count, Math.floor(D / period)))
        const push = (at: number) => {
          const u = at >= 0 && at < pushes * period ? (at % period) / period : 0
          const value = Math.sin(2 * Math.PI * u) * Math.sin(Math.PI * u) / SWING_PUSH_PEAK
          return value > 0 ? value : SWING.back * value
        }
        const forward = push(age)
        const carried = Math.max(0, push(age - SWING.trail * period))
        // A hanging hand faces the thigh, so its lag behind the forearm is a deviation: ulnar (back) while it is dragged.
        const dragged = carried - Math.max(0, push(age - 2 * SWING.trail * period))
        flicks ??= openHand()
        let flick = 0
        for (let p = 0; p < pushes; p++)
          flick += raisedCosine((age - (p + SWING_PEAK) * period) / FLICK + 0.5)
        for (const side of SIDES) {
          add(`${side}Flex`, SWING.flex * forward)
          add(`${side}Elbow`, SWING.elbow * carried)
          add(`${side}Abduct`, -SWING.adduct * carried)
          add(`${side}Wdev`, SWING.wrist * dragged)
          const start = ARM_START[side]
          for (let j = 9; j < 26; j++)
            channels[start + j] += w * flick * (flicks[j] - context.hand[start + j])
        }
        break
      }
      default: {
        const kind: BodyScriptedKind = a.record.kind
        // Idle variance plan 3.1: one interpreter plays every scripted act's phase table (`act-scripts.ts`).
        const script = ACT_SCRIPTS[kind][a.record.variant] ?? ACT_SCRIPTS[kind][0]
        // A self-touch act and the wrist glance take the hand to the key of its name, a hands-together act both arms to
        // its two-hand key (`HANDS_KEYS`). A rig without the act (its capability) plays nothing, as a hand inspect does.
        let key: Float64Array | null = null
        let otherKey: Float64Array | null = null
        const solvedKey = (side: BodySide, form: BodyArmForm) => {
          const id = `${side}:${form}`
          if (!keys.has(id)) {
            touchReach ??= context.reach.fork()
            keys.set(id, touchKey(context, touchReach, side, form))
          }
          return keys.get(id) ?? null
        }
        if (isSelfTouchKind(kind)) {
          const solved = context.capabilities.selfTouch[kind] ? solvedKey(sideOf(s), kind) : null
          if (!solved)
            break
          key = touchKeyOffsets(context, sideOf(s), solved, keyOffsets)
        }
        else if (isHandsKind(kind)) {
          const other = sideOf(s) === 'left' ? 'right' : 'left'
          const form = HANDS_KEYS[kind]
          const [lead, across] = context.capabilities.hands[kind] ? [solvedKey(sideOf(s), form), solvedKey(other, form)] : [null, null]
          if (!lead || !across)
            break
          const held = kind === 'hands-on-hips' || kind === 'hands-behind'
          key = touchKeyOffsets(context, sideOf(s), lead, keyOffsets, held)
          // One hand on the hip (its variant 1) leaves the other arm hanging.
          otherKey = kind === 'hands-on-hips' && a.record.variant === 1 ? null : touchKeyOffsets(context, other, across, otherKeyOffsets, held)
          // The hip and back keys are solved at rest: a weight shift moves the pelvis under the hand by up to 0.09 A, so
          // these postures stand her square until the way home.
          if (held && age < D - a.record.phases.at(-1)! && free(['lowerBody', 'upperBody']))
            plan.support = 0
        }
        else if (kind === 'wrist-glance') {
          const solved = context.capabilities.wristGlance ? solvedKey(sideOf(s), kind) : null
          if (!solved)
            break
          key = touchKeyOffsets(context, sideOf(s), solved, keyOffsets)
        }
        const [before, now, after] = scripted
        scriptPose(script, a.record.phases, s, age - BODY_TICK, before, key, otherKey)
        scriptPose(script, a.record.phases, s, age, now, key, otherKey)
        scriptPose(script, a.record.phases, s, age + BODY_TICK, after, key, otherKey)
        // Behind the head the elbow fades in half the release, so a hand let go opens off the head before the arm
        // lowers, as the way home's via does (`OFF_HEAD`); behind the back both forearms turn out first, as through
        // `BACK_HOLD_VIA`.
        const elbow = kind === 'nape-scratch' || kind === 'head-rub' ? ARM_START[sideOf(s)] + 5 : -1
        // The release fades the pose itself, so the arms' feed-forward below sees the course they actually take.
        const kept = (at: number, i = -1) => a.releaseAt === null || at < a.releaseAt ? 1 : 1 - minJerk(Math.min(1, (at - a.releaseAt) / (a.releaseSeconds * (i === elbow || (kind === 'hands-behind' && (i === ARM_START.left + 4 || i === ARM_START.right + 4)) ? 0.5 : 1))))
        const tension = Math.max(0, Math.min(1, context.tension))
        for (let i = 0; i < BODY_CHANNELS.length; i++)
          channels[i] += (1 - walking) * kept(time, i) * now[i] * DEG
        for (const side of SIDES) {
          // Under an additive layer the arm's followers are relaxed (3a); the arm gets its offsets through their inverse,
          // as the stretch's arms do, so it keeps to its course. The clavicles have no follower.
          for (let j = 2; j < 9; j++) {
            const i = ARM_START[side] + j
            const [lead, curvature] = followerInverse(j, tension, 0)
            const [x0, x1, x2] = [kept(time - BODY_TICK, i) * before[i], kept(time, i) * now[i], kept(time + BODY_TICK, i) * after[i]]
            channels[i] += (1 - walking) * (lead * (x2 - x0) / (2 * BODY_TICK) + curvature * (x2 - 2 * x1 + x0) / BODY_TICK ** 2) * DEG
          }
        }
        // Natural's glances aim the eyes as the look-around's do, the latest one started for as long as Natural's `idle-act`
        // claim holds (the arbiter's saccade carries it a little past the phase); a glance that outranks them keeps the
        // eyes, and the act plays on without the look. A self-touch act's look holds the head straight ahead on her
        // body, level, where its key was solved, so the face stays on the fingertip whatever she looked at before.
        // Let go behind the head, the head stays ahead while the elbow takes the hand off it, so a look that turns the
        // head does not run the back of the head into the hand; the eyes take the look at once.
        if (walking === 0 && elbow >= 0 && released && time - (a.releaseAt ?? time) < 0.5 * a.releaseSeconds)
          plan.holdHead = true
        if (!released && walking === 0 && input.gaze.idleAct) {
          const glance = a.record.glances.findLast(glance => age >= glance.at)
          if (glance && isSelfTouchKind(kind))
            plan.gaze = { yaw: input.facingYaw, pitch: 0, kind: 'sustained' }
          // The wrist glance looks at the key's wrist, as the hand inspect looks at its hand.
          else if (glance && kind === 'wrist-glance' && (a.look ??= handLook(context, sideOf(s), kind)))
            plan.gaze = { yaw: input.facingYaw + a.look.yaw, pitch: a.look.pitch, kind: 'sustained' }
          else if (glance)
            plan.gaze = { yaw: a.viewerYaw + LOOK.yaw * glance.x, pitch: a.gaze.pitch - LOOK.pitch * glance.y, kind: 'sustained' }
        }
        break
      }
    }
    // A clip that owns a group takes it whole; the act gives it up the way the cue layer does.
    for (let channel = 0; channel < channels.length; channel++)
      channels[channel] *= freeShare(input.owned[CHANNEL_GROUPS[channel]])
  }

  return {
    id: 'act',
    order: 'act',
    mode: 'additive',
    mask: new Float64Array(BODY_CHANNELS.length).fill(1),
    // Every form starts and ends at zero with zero slope, so the stack adds no ramp.
    enterSeconds: 0,
    exitSeconds: 0,
    plan(context) {
      update(context)
      return plan
    },
    step(context) {
      update(context)
      output.weight = act ? 1 : 0
      output.sequence = act?.record.seq ?? 0
      output.footSteps = steps
      output.deepBreaths = deepBreaths
      return output
    },
    reset() {
      act = null
      playedSeq = null
      arms = null
      touchReach = null
      keys.clear()
      planted.left = { out: 0, forward: 0, yaw: 0 }
      planted.right = { out: 0, forward: 0, yaw: 0 }
      steps = NO_STEPS
      deepBreaths = 0
      tick = -1
      plan = {}
      channels.fill(0)
      output.modulation = undefined
    },
  }
}
