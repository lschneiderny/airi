import type { Foot } from '../src/format'
import type { Vec3 } from '../src/math'
import type { AuthoredClip, AuthoredTravel, Key, KeyPose } from './clip'

import { mirrorClip, mirrorFoot, mirrorPose, mirrorRoot, own } from './clip'
import { STANCE, TOE_OUT, WHOLE_BODY, withPose } from './stance'

/**
 * One step's feel. Angles are degrees: `reach` and `push` are the thigh's flexion in front and extension behind at heel
 * strike, `load` the support knee's give, `swing` the swinging knee at passing.
 */
interface StepStyle {
  duration: number
  /** Root travel over the step, and the hips' height at heel strike, at loading, at mid-stance and rising, in L. */
  distance: number
  heights: [number, number, number, number]
  /** How far the hips sway over the supporting foot. */
  sway: number
  reach: number
  push: number
  load: number
  swing: number
  /** The trailing knee's bend at heel strike. */
  trail: number
  /** Forward arm swing at its peak, just after heel strike. */
  arm: number
  /** Pelvis yaw toward the forward leg, and its drop on the swinging side. */
  yaw: number
  list: number
  /** Forward lean of the spine, and the extra give of the chest and head as weight lands. */
  lean: number
  give: number
}

/** The everyday stride: unhurried, the arms swinging from soft elbows. */
const EVERYDAY: StepStyle = { duration: 16 / 30, distance: 0.68, heights: [1.106, 1.085, 1.108, 1.098], sway: 0.022, reach: 20, push: 8, trail: 13, load: 16, swing: 58, arm: 17, yaw: 5, list: 3.5, lean: 3, give: 1.5 }
/** The same contacts with more bounce: a livelier chest, wider arms and a head that nods with each landing. */
const LIVELY: StepStyle = { duration: 16 / 30, distance: 0.68, heights: [1.104, 1.075, 1.112, 1.098], sway: 0.026, reach: 20, push: 8, trail: 13, load: 19, swing: 62, arm: 24, yaw: 6.5, list: 4.5, lean: 2, give: 3.5 }
/** Shorter and quicker, for closing a small distance. */
const SHORT: StepStyle = { duration: 14 / 30, distance: 0.46, heights: [1.112, 1.098, 1.114, 1.106], sway: 0.016, reach: 13, push: 4, trail: 10, load: 12, swing: 48, arm: 10, yaw: 3, list: 2.5, lean: 2.5, give: 1 }

/** The step halfway between two styles, for a stride that lengthens or shortens the walk. */
function between(a: StepStyle, b: StepStyle): StepStyle {
  const mix = (x: number, y: number) => (x + y) / 2
  return {
    duration: mix(a.duration, b.duration),
    distance: mix(a.distance, b.distance),
    heights: a.heights.map((height, index) => mix(height, b.heights[index]!)) as StepStyle['heights'],
    sway: mix(a.sway, b.sway),
    reach: mix(a.reach, b.reach),
    push: mix(a.push, b.push),
    load: mix(a.load, b.load),
    swing: mix(a.swing, b.swing),
    trail: mix(a.trail, b.trail),
    arm: mix(a.arm, b.arm),
    yaw: mix(a.yaw, b.yaw),
    list: mix(a.list, b.list),
    lean: mix(a.lean, b.lean),
    give: mix(a.give, b.give),
  }
}

const S: Foot = 'left'
const P: Foot = 'right'

type StepPhase = 'strike' | 'load' | 'pass' | 'heel-off' | 'rise'

/** The pelvis drops on the swinging side through single support. */
function listOf(style: StepStyle, phase: StepPhase): number {
  return { 'strike': 0, 'load': -style.list * 0.6, 'pass': -style.list, 'heel-off': -style.list * 0.75, 'rise': -style.list * 0.3 }[phase]
}

function torso(style: StepStyle, phase: Exclude<StepPhase, 'heel-off'>): KeyPose {
  // Hips yaw brings the forward leg's hip forward; the trunk turns back against it so the head faces the path.
  const yaw = { strike: style.yaw, load: style.yaw * 0.6, pass: 0, rise: -style.yaw * 0.6 }[phase]
  const list = listOf(style, phase)
  const give = phase === 'load' ? style.give : phase === 'rise' ? -style.give * 0.4 : 0
  return {
    hips: [2, yaw, list],
    spine: [style.lean, -yaw * 0.4, -list * 0.5],
    chest: [1 + give * 0.6, -yaw * 0.6, -list * 0.4],
    upperChest: [give * 0.3, -yaw * 0.4, 0],
    neck: [-1 - give * 0.3, yaw * 0.2, list * 0.3],
    head: [-style.lean + give * 0.5, yaw * 0.2, list * 0.4],
  }
}

/** A leg keyed in its own terms; `list` is the pelvis roll it hangs from, which the thigh cancels so the leg stays plumb. */
function leg(side: Foot, thigh: number, knee: number, foot: number, toes = foot, spread = 2.5, list = 0): KeyPose {
  return {
    [`${side}UpperLeg`]: own(side, thigh, 0, spread - (side === 'left' ? list : -list)),
    [`${side}LowerLeg`]: own(side, knee),
    [`${side}Foot`]: own(side, foot, TOE_OUT),
    [`${side}Toes`]: own(side, toes, TOE_OUT),
  }
}

/** Arms at the peak of a swing: `forward` is the arm that swings forward. */
function arms(forward: Foot, amount: number): KeyPose {
  const back = mirrorFoot(forward)
  return {
    [`${forward}Shoulder`]: own(forward, 0, -amount * 0.12, -4),
    [`${forward}UpperArm`]: own(forward, -amount, 4, -73),
    [`${forward}LowerArm`]: own(forward, 0, -14 - amount * 0.8, 0),
    [`${forward}Hand`]: own(forward, 0, -8, -4),
    [`${back}Shoulder`]: own(back, 0, amount * 0.08, -4),
    [`${back}UpperArm`]: own(back, amount * 0.75, 4, -72),
    [`${back}LowerArm`]: own(back, 0, -10, 0),
    [`${back}Hand`]: own(back, 0, -2, -3),
  }
}

/** A key of a step, at a phase in [0, 1); its root is relative to the step's start. */
interface StepKey {
  at: number
  pose: KeyPose
  root?: Vec3
}

/** A step key placed `steps` steps later at `origin` seconds, mirrored on odd steps, with root travel carried along. */
function placeStep(key: StepKey, style: StepStyle, steps: number, origin = 0, offset = 0): Key {
  const mirrored = steps % 2 !== 0
  const at = origin + (key.at + steps) * style.duration
  const pose = mirrored ? mirrorPose(key.pose) : key.pose
  if (!key.root)
    return { at, pose }
  const root = mirrored ? mirrorRoot(key.root) : key.root
  return { at, pose, root: [root[0], root[1], root[2] + offset + steps * style.distance] }
}

/** The step's keys over its phase in [0, 1): the swinging foot is the left, and the right carries the body. */
function stepKeys(style: StepStyle): StepKey[] {
  const list = (phase: StepPhase) => listOf(style, phase)
  const [strike, load, pass, rise] = style.heights
  const D = style.distance
  return [
    { at: 0, root: [0, strike, 0], pose: { ...torso(style, 'strike'), ...leg(P, -style.reach, 4, -16, -16, 2.5, list('strike')), ...leg(S, style.push, style.trail, 40, 0, 2.5, list('strike')) } },
    { at: 0.08, pose: arms(S, style.arm) },
    { at: 0.16, root: [-style.sway * 0.5, load, 0.16 * D - 0.004], pose: { ...torso(style, 'load'), ...leg(P, -style.reach * 0.83, style.load, 0, 0, 2.5, list('load')), ...leg(S, style.push * 1.1, style.swing * 0.7, 54, 0, 2.5, list('load')) } },
    { at: 0.5, root: [-style.sway, pass, 0.5 * D + 0.006], pose: { ...torso(style, 'pass'), ...leg(P, -1, 7, 0, 0, 3, list('pass')), ...leg(S, -style.reach * 0.65, style.swing, 10, 10, 1.5, list('pass')) } },
    { at: 0.62, pose: leg(P, 5, 6, 0, 0, 2.5, list('heel-off')) },
    { at: 0.78, root: [-style.sway * 0.45, rise, 0.78 * D + 0.002], pose: { ...torso(style, 'rise'), ...leg(P, style.push * 0.75, 6, 16, 0, 2.5, list('rise')), ...leg(S, -style.reach * 1.12, 20, -8, -8, 2.5, list('rise')) } },
  ]
}

/**
 * Keys of a step and of its neighbours, so the curve leaves and reaches each contact with the speed of a steady walk:
 * the steps before and after are the same step on the other side.
 */
function periodicStep(style: StepStyle): Key[] {
  return [-1, 0, 1, 2].flatMap(steps => stepKeys(style).map(key => placeStep(key, style, steps)))
}

function strideClip(id: string, style: StepStyle, keys = periodicStep(style)): AuthoredClip {
  const T = style.duration
  return {
    id,
    kind: 'travel',
    duration: T,
    loop: false,
    groups: ['hips', 'legs', 'torso', 'head', 'leftArm', 'rightArm'],
    bones: WHOLE_BODY,
    keys,
    // The trailing ball carries the body until it lifts, so the carrier at either end of a stride is the foot that
    // carried the stride before it and root travel stays continuous from track to track.
    contacts: [
      { foot: S, start: 0, end: 0.16 * T, pivots: [{ kind: 'ball', start: 0, end: 0.16 * T }] },
      { foot: P, start: 0, end: T, pivots: [{ kind: 'heel', start: 0, end: 0.16 * T }, { kind: 'flat', start: 0.16 * T, end: 0.62 * T }, { kind: 'ball', start: 0.62 * T, end: T }] },
    ],
    exits: [T],
  }
}

/** The hips' height in the stance, with the knees soft. */
const STANCE_HEIGHT = 1.134

/** A start from the stance: a dip and a shift onto the right foot, then the left steps into the everyday stride. */
function startClip(): AuthoredClip {
  const style = EVERYDAY
  const end = 25 / 30
  const arrive = 0.35
  const shift = 3
  return {
    id: 'walk-start-left',
    kind: 'travel',
    duration: end,
    loop: false,
    groups: ['hips', 'legs', 'torso', 'head', 'leftArm', 'rightArm'],
    bones: WHOLE_BODY,
    keys: [
      { at: 0, root: [0, STANCE_HEIGHT, 0], pose: STANCE },
      // Anticipation: knees give, the hips sink over the right foot, and the trunk tips forward. The pelvis tilts back
      // without the hips drawing back, so her root never moves against the way she sets off.
      { at: 0.2, root: [-0.03, 1.118, 0], pose: withPose(STANCE, { hips: [3, -2, 1.5], spine: [4, 1, -1], chest: [2, 1, 0], head: [-2, 0, -1], ...leg(S, -4, 10, 0, 0, 2.5 + shift), ...leg(P, -4, 10, 0, 0, 2.5 - shift) }) },
      { at: 0.32, root: [-0.034, 1.112, 0.004], pose: { ...leg(S, 6, 20, 22, 0, 2.5 + shift * 0.6), ...leg(P, -2, 9, 0, 0, 2.5 - shift * 0.6), ...arms(S, style.arm * 0.4) } },
      { at: 0.4, pose: { hips: [3, -1, -1], ...leg(S, 4, 36, 40, 10, 2) } },
      { at: 0.45, root: [-0.03, 1.112, 0.028], pose: {} },
      { at: 0.6, root: [-0.024, 1.11, 0.11], pose: { ...torso(style, 'pass'), ...leg(P, 4, 7, 0, 0, 3), ...leg(S, -style.reach * 0.7, style.swing * 0.9, 8, 8, 1.5) } },
      // From heel strike on, the keys are the everyday stride's, so the start hands over to it at speed.
      ...[1, 2].flatMap(steps => stepKeys(style).map(key => placeStep(key, style, steps, end - style.duration, arrive - style.distance))),
    ],
    contacts: [
      { foot: P, start: 0, end, pivots: [{ kind: 'flat', start: 0, end: 0.66 }, { kind: 'ball', start: 0.66, end }] },
      { foot: S, start: 0, end: 0.4, pivots: [{ kind: 'flat', start: 0, end: 0.22 }, { kind: 'ball', start: 0.22, end: 0.4 }] },
    ],
    exits: [end],
  }
}

/**
 * A stride that changes the walk's length: it lands like a `from` stride, swings like the step halfway between, and
 * reaches the next heel strike as a `to` stride does, so it chains a `from` stride to a `to` one.
 */
function transitionClip(id: string, from: StepStyle, to: StepStyle, shape: { distance?: number, rise?: number } = {}): AuthoredClip {
  const mid = { ...between(from, to), ...(shape.distance ? { distance: shape.distance } : {}) }
  const T = mid.duration
  // `rise` moves the hips further on by the late stance, so a stride that slows arrives at the next one's speed.
  const swing = stepKeys(mid).filter(key => key.at > 0).map(key => key.root && key.at === 0.78 && shape.rise ? { ...key, root: [key.root[0], key.root[1], shape.rise * mid.distance + 0.002] as Vec3 } : key)
  return strideClip(id, mid, [
    ...stepKeys(from).map(key => placeStep(key, from, -1)),
    ...stepKeys(from).filter(key => key.at === 0).map(key => placeStep(key, from, 0)),
    ...swing.map(key => placeStep(key, mid, 0)),
    ...[1, 2].flatMap(steps => stepKeys(to).map(key => placeStep(key, to, steps, T - to.duration, mid.distance - to.distance))),
  ])
}

/**
 * How the strides that change length meet the next stride: lengthening, the trailing foot was set down at the short
 * spacing, so the stride is a little shorter; shortening, the hips slow by the late stance to the short stride's speed.
 */
const LENGTHEN_DISTANCE = 0.55
const SHORTEN_RISE = 0.82

/** The heading a start or a stride blends in while the stepping foot swings, degrees either way. */
const STEER = 12

/** The first frame of a 30 fps track at or after `time`. */
function frameAfter(time: number): number {
  return Math.ceil(time * 30 - 1e-9) / 30
}

/** A stop: the left foot comes alongside the right, the trunk carries on a little and settles back. */
function stopClip(id: string, style: StepStyle): AuthoredClip {
  const T = style.duration
  // Root travel after the landing scales with the stride, so a short stride stops in a shorter distance.
  const k = style.distance / EVERYDAY.distance
  const land = 0.5
  const end = 1.1
  // A shorter stop settles its hips back over its feet, so it rests short of the stride's scaled travel; it brakes that
  // much short too, or its hips would overrun the landing key and draw back to it.
  const settle = 0.02 * (1 - k) / (1 - SHORT.distance / EVERYDAY.distance)
  const rest = 0.3 * k - settle
  // The brake begins as the foot loads: the hips carry a little less far and sit a little higher there, and keep
  // more of their speed to 0.3 s, so the speed falls over the whole brake instead of within two frames.
  const loading = (key: Key): Key => key.root && key.at > 0 ? { ...key, root: [key.root[0], key.root[1] + 0.01, key.root[2] * 0.93] } : key
  // Her hips come over the middle of her feet as the trunk overshoots. From the first frame after that, her weight has
  // crossed onto the foot that landed, so a stop that does not end her walk may hand over to a turn or a start there.
  const centred = 0.68
  return {
    id,
    kind: 'travel',
    duration: end,
    loop: false,
    groups: ['hips', 'legs', 'torso', 'head', 'leftArm', 'rightArm'],
    bones: WHOLE_BODY,
    keys: [
      // Until loading, the keys are the stride's, so the stop takes over from it at speed.
      ...stepKeys(style).filter(key => key.at > 0.3).map(key => placeStep(key, style, -1)),
      ...stepKeys(style).filter(key => key.at <= 0.16).map(key => loading(placeStep(key, style, 0))),
      { at: 0.3, root: [-0.018, 1.1, 0.245 * k - settle], pose: { ...torso(style, 'pass'), ...leg(P, -6, 9, 0, 0, 2.5), ...leg(S, -6, 42, 12, 8, 2.5), ...arms(S, style.arm * 0.3) } },
      { at: land, root: [-0.008, 1.118, rest - 0.012], pose: { hips: [3, 0, 0], spine: [5, 0, 0], chest: [3, 0, 0], head: [-3, 0, 0], ...leg(P, -2, 8, 0, 0, 2.5), ...leg(S, -9, 10, -2, -2, 2.5) } },
      // The trunk overshoots forward as the feet stop, then settles back past upright and comes to rest. The hips ease
      // into the stance without drawing back, so her root never moves against the way she walked.
      { at: centred, root: [0, 1.126, rest - 0.006], pose: { hips: [2, 0, 0], spine: [4, 0, 0], chest: [4.5, 0, 0], neck: [0, 0, 0], head: [-2.5, 0, 0], ...leg(P, -3.5, 9, 0, 0, 2.5), ...leg(S, -3.5, 9, 0, 0, 2.5), ...arms(S, -4) } },
      { at: 0.88, root: [0, 1.132, rest - 0.0025], pose: { hips: [-0.5, 0, 0], spine: [0, 0, 0], chest: [0.5, 0, 0], head: [2.5, 0, 0], ...arms(P, -2) } },
      { at: end, root: [0, STANCE_HEIGHT, rest], pose: STANCE },
    ],
    contacts: [
      { foot: S, start: 0, end: 0.16 * T, pivots: [{ kind: 'ball', start: 0, end: 0.16 * T }] },
      { foot: P, start: 0, end, pivots: [{ kind: 'heel', start: 0, end: 0.16 * T }, { kind: 'flat', start: 0.16 * T, end }] },
      { foot: S, start: land, end, pivots: [{ kind: 'heel', start: land, end: land + 0.06 }, { kind: 'flat', start: land + 0.06, end }] },
    ],
    exits: [frameAfter(centred), end],
  }
}

/** When the brake-turn's right foot rolls onto its ball, when her left foot lands beside it, and its widest turn. */
const PIVOT = { roll: 0.28, land: 0.65, turn: 90 }

/**
 * A stop that turns over the foot that just landed: the right foot takes her weight and brakes, she rises onto its ball
 * and pivots there while the left foot swings round and lands beside it, then she settles. The performer turns her
 * about the right ball while the left foot is in the air.
 */
function brakeTurnClip(): AuthoredClip {
  const style = EVERYDAY
  const T = style.duration
  const { roll, land } = PIVOT
  const end = 1.1
  const rest = 0.3
  // As in a stop: once her hips come over the middle of her feet, a turn on from here may take over.
  const centred = 0.8
  return {
    id: 'walk-turn-left',
    kind: 'travel',
    duration: end,
    loop: false,
    groups: ['hips', 'legs', 'torso', 'head', 'leftArm', 'rightArm'],
    bones: WHOLE_BODY,
    keys: [
      ...stepKeys(style).filter(key => key.at > 0.3).map(key => placeStep(key, style, -1)),
      ...stepKeys(style).filter(key => key.at <= 0.16).map(key => placeStep(key, style, 0)),
      // The hips come over the right foot as it brakes; the left leg folds to swing round.
      { at: 0.22, root: [-0.02, 1.104, 0.2], pose: { ...torso(style, 'pass'), ...leg(P, -5, 12, 0, 0, 2.5), ...leg(S, -4, 44, 18, 8, 2.5), ...arms(S, style.arm * 0.3) } },
      { at: roll, pose: leg(P, -4, 12, 0, 0, 2.5) },
      // On the ball of the right foot, the heel a little up, while she turns.
      { at: 0.4, root: [-0.03, 1.108, rest - 0.03], pose: { hips: [3, 0, 1], spine: [4, 0, -1], chest: [2, 0, 0], head: [-2, 0, 0], ...leg(P, -3, 13, 10, 0, 2.5), ...leg(S, -10, 40, 8, 6, 3) } },
      { at: 0.55, root: [-0.022, 1.11, rest - 0.016], pose: { ...leg(P, -3, 12, 6, 0, 2.5), ...leg(S, -12, 14, -2, -2, 2.5) } },
      { at: land, root: [-0.012, 1.116, rest - 0.01], pose: { hips: [3, 0, 0], spine: [5, 0, 0], chest: [3, 0, 0], head: [-3, 0, 0], ...leg(P, -2, 9, 0, 0, 2.5), ...leg(S, -7.5, 8, 0, 0, 2.5) } },
      { at: centred, root: [0, 1.126, rest - 0.004], pose: { hips: [2, 0, 0], spine: [3.5, 0, 0], chest: [3.5, 0, 0], neck: [0, 0, 0], head: [-2, 0, 0], ...leg(P, -3.5, 9, 0, 0, 2.5), ...leg(S, -3.5, 9, 0, 0, 2.5), ...arms(S, -3) } },
      { at: 0.95, root: [0, 1.132, rest - 0.001], pose: { hips: [-0.5, 0, 0], spine: [0, 0, 0], chest: [0.5, 0, 0], head: [2, 0, 0], ...arms(P, -2) } },
      { at: end, root: [0, STANCE_HEIGHT, rest], pose: STANCE },
    ],
    contacts: [
      { foot: S, start: 0, end: 0.16 * T, pivots: [{ kind: 'ball', start: 0, end: 0.16 * T }] },
      { foot: P, start: 0, end, pivots: [{ kind: 'heel', start: 0, end: 0.16 * T }, { kind: 'flat', start: 0.16 * T, end: roll }, { kind: 'ball', start: roll, end: land }, { kind: 'flat', start: land, end }] },
      { foot: S, start: land, end, pivots: [{ kind: 'flat', start: land, end }] },
    ],
    exits: [frameAfter(centred), end],
  }
}

/** How far the turn step's hips lean toward the right foot as the weight goes onto it, leg lengths. */
const SHIFT = 0.006

/** When the turn step's left foot lifts and lands, and its widest turn. */
const TURN_STEP = { lift: 0.18, land: 0.52, roll: 0.2, flat: 0.5, end: 0.8, turn: 90 }

/**
 * A turn on the spot: her weight goes to the right foot, which rises onto its ball, and the left foot lifts and sets
 * down beside it again. The performer turns her about the right ball while the left foot is up.
 *
 * The hips orbit that ball, and a quarter turn leaves them only 0.013 leg further along the new heading, so they lean
 * onto the right foot by no more than that: a wider shift would swing back against her new way as she turns. The pelvis
 * list and the trunk carry the rest of the weight transfer. The hips hold that lean, `SHIFT`, through the turn and ease
 * back over the middle of feet as wide as the stance's once the left foot is down, so a turn chains into any rest or
 * walk and a host that takes her legs back finds them where its own stance has them. Turned a quarter, that return runs
 * along the way she came, so it is small and spread over the step's last third.
 */
function turnStepClip(): AuthoredClip {
  const { lift, land, roll, flat, end } = TURN_STEP
  return {
    id: 'turn-step-left',
    kind: 'travel',
    duration: end,
    loop: false,
    groups: ['hips', 'legs', 'torso', 'head', 'leftArm', 'rightArm'],
    bones: WHOLE_BODY,
    keys: [
      { at: 0, root: [0, STANCE_HEIGHT, 0], pose: STANCE },
      { at: 0.12, root: [-SHIFT, 1.124, 0], pose: withPose(STANCE, { hips: [1, 0, 2], spine: [2, 0, -1], chest: [1.5, 0, -0.5], head: [1, 0, -0.5], ...leg(P, -3, 9, 0, 0, 1.5), ...leg(S, -3, 10, 0, 0, 3.5) }) },
      { at: roll, pose: leg(P, -3, 10, 0, 0, 1.2) },
      { at: 0.32, root: [-SHIFT, 1.118, 0], pose: { hips: [2, 0, 3], spine: [3, 0, -1.5], ...leg(P, -2, 12, 10, 0, 1), ...leg(S, -20, 42, 14, 8, 4), ...arms(S, 4) } },
      { at: 0.44, root: [-SHIFT * 0.9, 1.122, 0], pose: { hips: [1.5, 0, 1.5], ...leg(P, -2, 11, 7, 0, 1.5), ...leg(S, -6, 6, 0, 0, 1.5) } },
      { at: flat, pose: leg(P, -2, 10, 0, 0, 1.5) },
      { at: 0.62, root: [-SHIFT * 0.55, 1.128, 0], pose: { hips: [0.5, 0, 0.5], spine: [1.5, 0, 0], ...leg(P, -2, 6, 0, 0, 1.5), ...leg(S, -2, 5, 0, 0, 1.5) } },
      { at: end, root: [0, STANCE_HEIGHT, 0], pose: STANCE },
    ],
    contacts: [
      { foot: S, start: 0, end: lift, pivots: [{ kind: 'flat', start: 0, end: lift }] },
      { foot: P, start: 0, end, pivots: [{ kind: 'flat', start: 0, end: roll }, { kind: 'ball', start: roll, end: flat }, { kind: 'flat', start: flat, end }] },
      { foot: S, start: land, end, pivots: [{ kind: 'flat', start: land, end }] },
    ],
    exits: [end],
  }
}

/** The short step's length, when its feet lift and land, and its widest turn. */
const STEP = { distance: 0.32, lift: 0.14, strike: 0.44, roll: 0.2, rise: 0.52, close: 0.84, end: 1, turn: 30 }

/**
 * A single short step from the stance: the left foot steps forward, her weight follows it, and the right foot closes
 * beside it. It reaches a goal too near for a walk.
 */
function shortStepClip(): AuthoredClip {
  const { distance: d, lift, strike, roll, rise, close, end } = STEP
  return {
    id: 'step-left',
    kind: 'travel',
    duration: end,
    loop: false,
    groups: ['hips', 'legs', 'torso', 'head', 'leftArm', 'rightArm'],
    bones: WHOLE_BODY,
    keys: [
      { at: 0, root: [0, STANCE_HEIGHT, 0], pose: STANCE },
      { at: 0.1, root: [-0.022, 1.126, 0.004], pose: withPose(STANCE, { hips: [2, 0, 2], spine: [3, 0, -1], head: [0, 0, -0.5], ...leg(P, -3, 9, 0, 0, 1.5), ...leg(S, -3, 10, 0, 0, 3.5) }) },
      { at: roll, pose: leg(P, -1, 9, 0, 0, 1.5) },
      { at: 0.3, root: [-0.018, 1.118, 0.08], pose: { hips: [3, 2, 1], spine: [4, -1, -0.5], ...leg(P, 4, 10, 8, 0, 2), ...leg(S, -18, 34, 12, 6, 2.5), ...arms(S, 6) } },
      { at: strike, root: [-0.004, 1.114, 0.15], pose: { hips: [3, 2, 0], spine: [4, -1, 0], ...leg(P, 8, 12, 16, 0, 2.5), ...leg(S, -14, 3, -10, -10, 2.5) } },
      { at: rise, root: [0.014, 1.116, 0.22], pose: { hips: [2, -1, -1], spine: [3, 0.5, 0.5], ...leg(P, 8, 22, 26, 2, 2.5), ...leg(S, -8, 10, 0, 0, 2.5), ...arms(P, 4) } },
      { at: 0.62, pose: leg(P, 4, 36, 28, 8, 2.5) },
      { at: 0.72, root: [0.014, 1.124, 0.29], pose: { ...leg(P, -8, 30, 8, 4, 2.5), ...leg(S, -4, 9, 0, 0, 2.5) } },
      { at: close, root: [0.006, 1.13, d - 0.01], pose: { hips: [0.5, 0, 0], spine: [1.5, 0, 0], ...leg(P, -5, 5, 0, 0, 2.5), ...leg(S, -2, 6, 0, 0, 2.5) } },
      { at: end, root: [0, STANCE_HEIGHT, d], pose: STANCE },
    ],
    contacts: [
      { foot: S, start: 0, end: lift, pivots: [{ kind: 'flat', start: 0, end: lift }] },
      { foot: P, start: 0, end: rise, pivots: [{ kind: 'flat', start: 0, end: roll }, { kind: 'ball', start: roll, end: rise }] },
      { foot: S, start: strike, end, pivots: [{ kind: 'heel', start: strike, end: strike + 0.06 }, { kind: 'flat', start: strike + 0.06, end }] },
      { foot: P, start: close, end, pivots: [{ kind: 'flat', start: close, end }] },
    ],
    exits: [end],
  }
}

function sides(clip: AuthoredClip, role: AuthoredTravel['role'], turn: AuthoredTravel['turn']): AuthoredTravel[] {
  return [
    { clip, role, foot: 'left', turn },
    { clip: mirrorClip(clip, clip.id.replace('-left', '-right')), role, foot: 'right', turn },
  ]
}

/**
 * The travel set, each on both feet: starts; everyday, lively and short strides and the strides that shorten and
 * lengthen between them; stops from either length and a stop that turns; and steps from the stance, a short one and a
 * turn on the spot.
 */
export function travelClips(): AuthoredTravel[] {
  const steer = (duration: number, lift: number) => ({ max: STEER, start: lift, end: duration - 1 / 30 })
  const stride = (style: StepStyle) => steer(style.duration, Math.ceil(0.16 * style.duration * 30) / 30)
  const mid = between(EVERYDAY, SHORT)
  return [
    ...sides(startClip(), 'start', steer(25 / 30, 0.4)),
    ...sides(strideClip('walk-stride-left', EVERYDAY), 'stride', stride(EVERYDAY)),
    ...sides(strideClip('walk-stride-lively-left', LIVELY), 'stride', stride(LIVELY)),
    ...sides(strideClip('walk-stride-short-left', SHORT), 'stride', stride(SHORT)),
    ...sides(transitionClip('walk-stride-shorten-left', EVERYDAY, SHORT, { rise: SHORTEN_RISE }), 'stride', stride(mid)),
    ...sides(transitionClip('walk-stride-lengthen-left', SHORT, EVERYDAY, { distance: LENGTHEN_DISTANCE }), 'stride', stride(mid)),
    ...sides(stopClip('walk-stop-left', EVERYDAY), 'stop', { max: 0, start: 0, end: 0 }),
    ...sides(stopClip('walk-stop-short-left', SHORT), 'stop', { max: 0, start: 0, end: 0 }),
    ...sides(brakeTurnClip(), 'stop', { max: PIVOT.turn, start: PIVOT.roll + 1 / 30, end: PIVOT.land - 1 / 30 }),
    ...sides(turnStepClip(), 'step', { max: TURN_STEP.turn, start: TURN_STEP.lift + 1 / 30, end: TURN_STEP.flat - 1 / 30 }),
    ...sides(shortStepClip(), 'step', { max: STEP.turn, start: STEP.roll + 1 / 30, end: STEP.strike - 1 / 30 }),
  ]
}
