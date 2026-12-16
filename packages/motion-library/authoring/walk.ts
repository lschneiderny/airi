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

function strideClip(id: string, style: StepStyle): AuthoredClip {
  const T = style.duration
  return {
    id,
    kind: 'travel',
    duration: T,
    loop: false,
    groups: ['hips', 'legs', 'torso', 'head', 'leftArm', 'rightArm'],
    bones: WHOLE_BODY,
    keys: periodicStep(style),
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
      // Anticipation: knees give, the hips rock back a little and over the right foot, and the trunk tips forward.
      { at: 0.2, root: [-0.03, 1.118, -0.012], pose: withPose(STANCE, { hips: [3, -2, 1.5], spine: [4, 1, -1], chest: [2, 1, 0], head: [-2, 0, -1], ...leg(S, -4, 10, 0, 0, 2.5 + shift), ...leg(P, -4, 10, 0, 0, 2.5 - shift) }) },
      { at: 0.32, root: [-0.034, 1.112, -0.007], pose: { ...leg(S, 6, 20, 22, 0, 2.5 + shift * 0.6), ...leg(P, -2, 9, 0, 0, 2.5 - shift * 0.6), ...arms(S, style.arm * 0.4) } },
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

/** A stop: the left foot comes alongside the right, the trunk carries on a little and settles back. */
function stopClip(): AuthoredClip {
  const style = EVERYDAY
  const T = style.duration
  const land = 0.5
  const end = 1.1
  const rest = 0.3
  return {
    id: 'walk-stop-left',
    kind: 'travel',
    duration: end,
    loop: false,
    groups: ['hips', 'legs', 'torso', 'head', 'leftArm', 'rightArm'],
    bones: WHOLE_BODY,
    keys: [
      // Until loading, the keys are the everyday stride's, so the stop takes over from it at speed.
      ...stepKeys(style).filter(key => key.at > 0.3).map(key => placeStep(key, style, -1)),
      ...stepKeys(style).filter(key => key.at <= 0.16).map(key => placeStep(key, style, 0)),
      { at: 0.3, root: [-0.018, 1.1, 0.19], pose: { ...torso(style, 'pass'), ...leg(P, -6, 9, 0, 0, 2.5), ...leg(S, -6, 42, 12, 8, 2.5), ...arms(S, style.arm * 0.3) } },
      { at: land, root: [-0.008, 1.118, rest - 0.012], pose: { hips: [3, 0, 0], spine: [5, 0, 0], chest: [3, 0, 0], head: [-3, 0, 0], ...leg(P, -2, 8, 0, 0, 2.5), ...leg(S, -9, 10, -2, -2, 2.5) } },
      // The trunk overshoots forward as the feet stop, then settles back past upright and comes to rest.
      { at: 0.68, root: [0, 1.126, rest + 0.012], pose: { hips: [2, 0, 0], spine: [4, 0, 0], chest: [4.5, 0, 0], neck: [0, 0, 0], head: [-2.5, 0, 0], ...leg(P, -3.5, 9, 0, 0, 2.5), ...leg(S, -3.5, 9, 0, 0, 2.5), ...arms(S, -4) } },
      { at: 0.88, root: [0, 1.132, rest - 0.004], pose: { hips: [-0.5, 0, 0], spine: [0, 0, 0], chest: [0.5, 0, 0], head: [2.5, 0, 0], ...arms(P, -2) } },
      { at: end, root: [0, STANCE_HEIGHT, rest], pose: STANCE },
    ],
    contacts: [
      { foot: S, start: 0, end: 0.16 * T, pivots: [{ kind: 'ball', start: 0, end: 0.16 * T }] },
      { foot: P, start: 0, end, pivots: [{ kind: 'heel', start: 0, end: 0.16 * T }, { kind: 'flat', start: 0.16 * T, end }] },
      { foot: S, start: land, end, pivots: [{ kind: 'heel', start: land, end: land + 0.06 }, { kind: 'flat', start: land + 0.06, end }] },
    ],
    exits: [end],
  }
}

function sides(clip: AuthoredClip, role: AuthoredTravel['role']): AuthoredTravel[] {
  return [
    { clip, role, foot: 'left' },
    { clip: mirrorClip(clip, clip.id.replace('-left', '-right')), role, foot: 'right' },
  ]
}

/** The starter travel set: starts, three kinds of stride and stops, each on both feet. */
export function travelClips(): AuthoredTravel[] {
  return [
    ...sides(startClip(), 'start'),
    ...sides(strideClip('walk-stride-left', EVERYDAY), 'stride'),
    ...sides(strideClip('walk-stride-lively-left', LIVELY), 'stride'),
    ...sides(strideClip('walk-stride-short-left', SHORT), 'stride'),
    ...sides(stopClip(), 'stop'),
  ]
}
