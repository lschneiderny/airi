import type { SecondOrderCoefficients, SecondOrderState } from '../dynamics'
import type { BodySide } from './channels'
import type { BodyPerformanceInput, BodyRigTraits } from './contracts'

import { advanceSecondOrder, createLagChain, secondOrderCoefficients } from '../dynamics'
import { createActivityGate, createDriftNoise, deriveSeed, gaussian } from '../noise'
import { createRandomStream } from '../random'
import { ARM_START, BODY_CHANNELS, BODY_TICK, DEG, SIDES } from './channels'
import { HandLife } from './hand-life'
import { HAND_SHAPES } from './hand-shapes'
import { STAND_FIT } from './posture'
import { BodySkeleton } from './skeleton'

/**
 * Angles from a straight-down arm with palm toward thigh, not from an MMD bind pose. Positive `wflex` is palmar flexion.
 */
export interface ArmRestPose {
  readonly clavElev: number
  readonly clavProt: number
  readonly flex: number
  readonly abduct: number
  readonly twist: number
  readonly elbow: number
  readonly pron: number
  readonly wflex: number
  readonly wdev: number
  /** Thumb to little finger, three joints each. */
  readonly fingerCurl: readonly (readonly [number, number, number])[]
  /** Fan of the four fingers about the middle finger (`HandShapeSpec.spread`). */
  readonly spread: number
  /** The thumb's first joint folded toward the palm. */
  readonly opposition: number
}

const relaxedHand = HAND_SHAPES.relaxed

/**
 * The hanging arm. The wrist rests 10 degrees extended: every reference walk, authored and captured, carries the hand
 * extended and none carries it flexed (authored MMD walks hold 10 in normal walks and 15 to 30 in feminine ones; acted
 * mocap walks 7 to 51; arm-hand plan, section 1). The hand is the `relaxed` shape, so a gesture's ready key and a hand
 * coming home meet the rest hand without moving a finger. `abduct` is the hang of a rig nobody measured: a rig rests at
 * its own `BodyArmTraits.restAbduct`.
 */
export const DEFAULT_ARM_REST_POSE: ArmRestPose = {
  clavElev: -5 * DEG,
  clavProt: 0,
  flex: 4 * DEG,
  abduct: 12 * DEG,
  twist: 0,
  elbow: 12 * DEG,
  pron: 0,
  wflex: -10 * DEG,
  wdev: 0,
  fingerCurl: [relaxedHand.thumb, ...relaxedHand.fingers].map(digit => digit.map(curl => curl * DEG) as [number, number, number]),
  spread: relaxedHand.spread * DEG,
  opposition: relaxedHand.opposition * DEG,
}
const relaxed = [2.2, 2.2, 1.15, 1.15, 2, 1.8, 2, 2.2, 2.2] as const
const active = [4, 4, 4.5, 4.5, 4, 4.5, 4, 4.5, 4.5] as const
const damping = [0.7, 0.7, 0.45, 0.45, 0.7, 0.6, 0.7, 0.5, 0.5] as const
/** Per-joint idle noise amplitude of the nine arm angles, degrees, in `BODY_CHANNELS` arm order. */
export const ARM_NOISE_DEGREES = [0.6, 0.3, 0.8, 0.5, 1.5, 1.2, 1.5, 2, 1.5] as const
const offsetDegrees = [0, 0, 2.5, 2, 0, 4, 8, 4, 0] as const
/**
 * A weight shift re-settles each hanging arm: as the shoulder arrives over the new stance, the elbow, the forearm's
 * pronation and the wrist find a slightly different hang and the fingers curl a little more or less, drawn per shift
 * and per side, so no two stances hang the same. Degrees either side of the rest (elbow, pronation, wrist flexion) and
 * the share the finger curls change by. The settle takes the shoulder's own arrival (the elbow weight link) and a
 * second lag (`seconds`), so the hands settle last.
 */
const SETTLE = { elbow: 3, pron: 6, wflex: 3, curl: 0.1, seconds: 0.6 } as const
/**
 * Contrapposto's arms, degrees at a full shift, crossed with the legs (chiasmus): over the stance leg that arm hangs long
 * and slack, drawn in against the hip that juts under it, since the trunk's counter-roll carries that shoulder out over
 * the hip; on the free leg's side the shoulder rides up and that arm is the active one, rolled in a little with the
 * elbow bent and the hand turned in, so the hand comes forward instead of out. The shoulders' share is the free side's
 * clavicle, which follows the shoulder's arrival directly; its size is fitted (`STAND_FIT.answer.clavicleLift` at full
 * support), and in capture it is under a fifth of a degree, so the trunk tilts the shoulder line nearly alone. The rest of the
 * arm follows through a light underdamped follower (`follow`, Hz and damping), so the elbows and hands settle after
 * her weight has arrived. The first pass straightened the stance elbow
 * by 3 degrees and bent the free one by 4.5, which the stand-life audit could not see from the front.
 */
const CONTRAPPOSTO = {
  stance: { clavElev: 0, abduct: -3, twist: 0, elbow: -4, pron: 0 },
  free: { clavElev: -STAND_FIT.answer.clavicleLift * STAND_FIT.offset.median, abduct: -1, twist: 3, elbow: 11, pron: 8 },
  follow: { f: 0.9, zeta: 0.55 },
} as const
/** The arm block indices `CONTRAPPOSTO` moves through its follower: abduction, twist, elbow, pronation. */
const CONTRAPPOSTO_JOINTS = [3, 4, 5, 6] as const
const CONTRAPPOSTO_KEYS = ['abduct', 'twist', 'elbow', 'pron'] as const
const CONTRAPPOSTO_FOLLOW = secondOrderCoefficients({ ...CONTRAPPOSTO.follow, r: 0 }, BODY_TICK)
/**
 * Finger follow-through: drag gains (seconds) of a digit's three joints, knuckle to tip; the tension at which it stops
 * (`looseness`, 1 at the neutral 0.4); the summed curl of a digit (radians) at which the digit no longer trails, about a
 * fist's; and the clamp, degrees.
 */
const FINGER_DRAG = { gains: [0.025, 0.035, 0.045], looseness: 1.4, closed: 220 * DEG, clamp: 12 } as const
/**
 * The hand's trail behind the forearm's swing: drag gain (seconds) at the neutral tension, loosening with it as the
 * fingers do (`FINGER_DRAG.looseness`), and the clamp, degrees.
 */
const WRIST_TRAIL = { gain: 0.03, clamp: 25 } as const
const clampDrag = (x: number, degrees: number) => Math.max(-degrees * DEG, Math.min(degrees * DEG, x))
// The forearm hangs from the upper arm, so the weight reaches the elbow one upper-arm response later: the relaxed
// upper-arm follower's ramp lag, zeta / (pi f) (architecture 3a), after the shoulder link of the weight chain.
const ELBOW_WEIGHT_LAG = damping[2] / (Math.PI * relaxed[2])
/**
 * Architecture 4a joint start offsets, seconds, by arm channel: clavicle and upper arm 0, elbow 30 ms, forearm twist
 * 60 ms, wrist 90 ms, fingers (with spread and opposition) 130 ms.
 */
function startOffset(j: number): number {
  if (j < 5)
    return 0
  if (j === 5)
    return 0.03
  if (j === 6)
    return 0.06
  return j < 9 ? 0.09 : 0.13
}

/**
 * Follower frequency (Hz) and damping of arm channel `j` at activation `used` and tension `tension` (3a), clamped to
 * [0, 1] here so every follower and every inverse of one reads the same response.
 */
export function armResponse(j: number, used: number, rawTension: number): readonly [number, number] {
  const tension = Math.max(0, Math.min(1, rawTension))
  const f0 = j < 9 ? relaxed[j] : 2.5
  const f1 = j < 9 ? active[j] : 4
  const z0 = j < 9 ? damping[j] : 0.6
  const f = (f0 + (f1 - f0) * used) * (0.7 + 0.9 * tension)
  const zeta = Math.min(1, (z0 + ((j === 2 || j === 3) ? 0.35 * used : 0)) * (0.8 + 0.5 * tension))
  return [f, zeta]
}

/**
 * Steady ramp lag `zeta / (pi f)` of arm channel `j`'s follower, seconds (3a with r = 0), at activation `used` and mood
 * tension `tension`. `j` indexes a side's arm block from `ClavElev`.
 */
function armRampLag(j: number, used: number, tension: number): number {
  const [f, zeta] = armResponse(j, used, tension)
  return Math.max(0.3, zeta) / (Math.PI * f)
}

/**
 * The cascade link delay of arm channel `j`, seconds: its 4a start offset plus the upper arm's ramp lag beyond its own
 * at the channels' activations `upperUsed` and `used`. Shared arm terms reach channel `j` this much later.
 */
function armCascadeDelay(j: number, upperUsed: number, used: number, tension: number): number {
  return startOffset(j) + Math.max(0, armRampLag(2, upperUsed, tension) - armRampLag(j, used, tension))
}

/** Independent arm identities feed shared secondary dynamics after layer blending. */
export class BodyArms {
  readonly rest = new Float32Array(BODY_CHANNELS.length)
  private readonly desired = new Float64Array(BODY_CHANNELS.length)
  private readonly random
  private readonly gates
  private readonly noises
  private readonly states: SecondOrderState[]
  private readonly coefficients: SecondOrderCoefficients[]
  private readonly frequencies = new Float64Array(BODY_CHANNELS.length)
  private readonly zetas = new Float64Array(BODY_CHANNELS.length)
  /** Each channel's own idle noise this tick; it reaches its follower directly, never through the cascade. */
  private readonly noise = new Float64Array(BODY_CHANNELS.length)
  /** The fingers' rest shape, moves, fidgets, articulation and tremor (`HandLife`). */
  readonly hands: HandLife
  private readonly handBase = new Float64Array(BODY_CHANNELS.length)
  private readonly handRide = new Float64Array(BODY_CHANNELS.length)
  /** The proximal-to-distal cascade: one critically damped lag link per arm channel, ahead of its follower. */
  private readonly links: SecondOrderState[]
  private readonly linkCoefficients: SecondOrderCoefficients[]
  private readonly linkDelays = new Float64Array(BODY_CHANNELS.length)
  private readonly skeleton: BodySkeleton
  private readonly shoulder = {
    left: { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 },
    right: { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 },
  }

  private readonly elbowWeight = createLagChain([ELBOW_WEIGHT_LAG], BODY_TICK)
  /** Each side's contrapposto hang (`CONTRAPPOSTO`), abduction, elbow and pronation, through its follower. */
  private readonly hang = { left: CONTRAPPOSTO_JOINTS.map(() => ({ y: 0, v: 0, x: 0 })), right: CONTRAPPOSTO_JOINTS.map(() => ({ y: 0, v: 0, x: 0 })) }
  /** Each shift's drawn re-settle of the hanging arms (`SETTLE`), its stream, and the shift count it was drawn for. */
  private readonly settleRandom
  private readonly settleTarget = new Float64Array(BODY_CHANNELS.length)
  private readonly settleGoal = new Float64Array(BODY_CHANNELS.length)
  private readonly settle = new Float64Array(BODY_CHANNELS.length)
  private settledShifts = 0
  private lastSupport = 0
  private warm = false
  private redraw = 70
  private tension = 0
  /** The stack's K less its neutral 0.40 (`PerformanceContext.tension`), added to the mood tension before the clamp. */
  tensionOffset = 0
  private trunkPitch = 0
  /** Rate of the trunk pitch the arms hang from, rad/s; the upper arm's swing in the world is flex rate minus it. */
  private trunkPitchRate = 0

  constructor(private readonly traits: BodyRigTraits, seed: number) {
    this.skeleton = new BodySkeleton(traits)
    this.random = createRandomStream(deriveSeed(seed, 12))
    this.settleRandom = createRandomStream(deriveSeed(seed, 14))
    this.gates = { left: createActivityGate({ seed: deriveSeed(seed, 10) }), right: createActivityGate({ seed: deriveSeed(seed, 11) }) }
    // Streams 32..40 and 64..72 drift the arm angles; the fingers drift through the hand's life.
    const noise = (base: number) => Array.from({ length: 9 }, (_, i) => createDriftNoise({ seed: deriveSeed(seed, base + i) }))
    this.noises = { left: noise(32), right: noise(64) }
    this.hands = new HandLife(seed)
    this.drawRest()
    this.rest.set(this.desired)
    this.states = Array.from(this.rest, value => ({ y: value, v: 0, x: value }))
    this.coefficients = Array.from(this.rest, () => secondOrderCoefficients({ f: 2, zeta: 1, r: 0 }, BODY_TICK))
    this.links = Array.from(this.rest, value => ({ y: value, v: 0, x: value }))
    this.linkCoefficients = Array.from(this.rest, () => secondOrderCoefficients({ f: 2, zeta: 1, r: 0 }, BODY_TICK))
  }

  private drawRest(): void {
    const p = DEFAULT_ARM_REST_POSE
    for (const side of SIDES) {
      const start = ARM_START[side]
      // The abduction is the rig's own (`BodyArmTraits.restAbduct`); every other angle is the default pose's.
      const base = [p.clavElev, p.clavProt, p.flex, this.traits.arms[side].restAbduct, p.twist, p.elbow, p.pron, p.wflex, p.wdev]
      for (let j = 0; j < 9; j++)
        this.desired[start + j] = base[j] + (2 * this.random() - 1) * offsetDegrees[j] * DEG
      // The fingers start at the relaxed hand, the rest every layer takes as its reference; their life moves them on.
      // The draw that once scaled them is still taken, so each seed's later arm draws, and its rest hang, stay as they were.
      this.random()
      for (let finger = 0; finger < 5; finger++) {
        for (let joint = 0; joint < 3; joint++)
          this.desired[start + 9 + finger * 3 + joint] = p.fingerCurl[finger][joint]
      }
      this.desired[start + 24] = p.spread
      this.desired[start + 25] = p.opposition
    }
    this.redraw = Math.max(40, Math.min(120, Math.exp(Math.log(70) + 0.3 * gaussian(this.random))))
  }

  /** Draws each arm's re-settle for a new weight shift (`SETTLE`). */
  private drawSettle(): void {
    const draw = () => 2 * this.settleRandom() - 1
    for (const side of SIDES) {
      const start = ARM_START[side]
      this.settleTarget[start + 5] = draw() * SETTLE.elbow * DEG
      this.settleTarget[start + 6] = draw() * SETTLE.pron * DEG
      this.settleTarget[start + 7] = draw() * SETTLE.wflex * DEG
      const curl = draw() * SETTLE.curl
      for (let j = 9; j < 24; j++)
        this.settleTarget[start + j] = curl * this.desired[start + j]
    }
  }

  /**
   * `shoulderSupport` is the support transfer as the weight chain delivers it to the shoulders; `shifts` counts the
   * posture's support targets, so each new shift re-settles the arms.
   */
  generate(input: BodyPerformanceInput, out: Float64Array, shoulderSupport: number, shifts = 0): void {
    const support = this.elbowWeight.step(shoulderSupport)[0]
    this.redraw -= BODY_TICK
    if (this.redraw <= 0)
      this.drawRest()
    if (shifts !== this.settledShifts) {
      this.settledShifts = shifts
      this.drawSettle()
    }
    // The settle follows the shoulder's arrival: its goal moves mostly while the weight still travels, and the arm
    // follows the goal with a lag of its own, so the hands settle after the upper arm has moved.
    const travel = Math.min(1, Math.abs(support - this.lastSupport) / (BODY_TICK * 0.8))
    this.lastSupport = support
    const gate = (1 - Math.exp(-BODY_TICK / SETTLE.seconds)) * Math.max(travel, 0.15)
    const ease = 1 - Math.exp(-BODY_TICK / SETTLE.seconds)
    for (let c = 0; c < this.settle.length; c++) {
      this.settleGoal[c] += (this.settleTarget[c] - this.settleGoal[c]) * gate
      this.settle[c] += (this.settleGoal[c] - this.settle[c]) * ease
    }
    for (const side of SIDES) {
      const start = ARM_START[side]
      const gate = this.gates[side].step(BODY_TICK) * input.posture.amplitude
      this.hands.step(side, input, gate, start, this.handBase, this.handRide)
      for (let j = 0; j < 26; j++) {
        let noise: number
        if (j < 9) {
          this.rest[start + j] = this.desired[start + j] + (this.rest[start + j] - this.desired[start + j]) * Math.exp(-BODY_TICK / 3)
          noise = this.noises[side][j].step(BODY_TICK) * gate * ARM_NOISE_DEGREES[j] * DEG
        }
        else {
          // The hand's life is already eased. Its rest, moves, fidgets and articulation are the rest a posing layer
          // replaces; its tremor rides under any layer as the noise does.
          this.rest[start + j] = this.handBase[start + j]
          noise = this.handRide[start + j]
        }
        this.noise[start + j] = noise
        // The settle belongs to a one-leg stance: it grows as she goes over onto one leg and is gone standing even.
        out[start + j] += this.rest[start + j] + noise + this.settle[start + j] * Math.abs(support)
      }
      // Positive support stands her on the right foot. The clavicles take the support as it reaches the shoulders, the
      // hanging arm the elbow's later arrival of it.
      const sign = side === 'right' ? 1 : -1
      const shoulders = sign * shoulderSupport
      out[start] += (Math.max(0, shoulders) * CONTRAPPOSTO.stance.clavElev + Math.max(0, -shoulders) * CONTRAPPOSTO.free.clavElev) * DEG
      const arm = sign * support
      for (let k = 0; k < CONTRAPPOSTO_JOINTS.length; k++) {
        const key = CONTRAPPOSTO_KEYS[k]
        const goal = (Math.max(0, arm) * CONTRAPPOSTO.stance[key] + Math.max(0, -arm) * CONTRAPPOSTO.free[key]) * DEG
        advanceSecondOrder(this.hang[side][k], goal, CONTRAPPOSTO_FOLLOW)
        out[start + CONTRAPPOSTO_JOINTS[k]] += this.hang[side][k].y
      }
      out[start + 3] += input.armLift[side]
    }
  }

  /**
   * `activation` is the stack's override weight per channel; `fed` the share of it a layer feeds forward through the
   * followers' inverse (`LayerOutput.fed`), which passes the wrist-placing joints' cascade links; `unlinked` the part of
   * each base target that passes its link, the walk's own timed swing (zero elsewhere).
   */
  follow(input: BodyPerformanceInput, targets: Float64Array, activation: Float64Array, fed: Float64Array, unlinked: Float64Array): void {
    this.tension = Math.max(0, Math.min(1, input.mood.tension + this.tensionOffset))
    for (const side of SIDES) {
      const start = ARM_START[side]
      for (let j = 0; j < 2; j++)
        targets[start + j] = this.advance(start + j, this.cascade(start + j, targets[start + j], activation, fed, unlinked), activation[start + j])
    }
    // Shoulder velocity comes from the followed clavicle, not its unfiltered target.
    this.skeleton.update(targets)
    const pitch = targets[7] + targets[10] + targets[13]
    const roll = targets[8] + targets[11] + targets[14]
    this.trunkPitchRate = this.warm ? (pitch - this.trunkPitch) / BODY_TICK : 0
    this.trunkPitch = pitch
    const tau = Math.exp(-BODY_TICK / 0.03)
    for (const side of SIDES) {
      const start = ARM_START[side]
      const sigma = side === 'left' ? 1 : -1
      const position = this.skeleton.arm(side, targets).shoulder
      const previous = this.shoulder[side]
      const arm = this.traits.arms[side]
      const length = (Math.hypot(arm.upperArm.x, arm.upperArm.y, arm.upperArm.z) + Math.hypot(arm.forearm.x, arm.forearm.y, arm.forearm.z)) / 2
      const vx = this.warm ? (position.x - previous.x) / BODY_TICK + input.rootVelocity.x : 0
      const vy = this.warm ? (position.y - previous.y) / BODY_TICK + input.rootVelocity.y : 0
      const vz = this.warm ? (position.z - previous.z) / BODY_TICK + input.rootVelocity.z : 0
      previous.vx = vx + (previous.vx - vx) * tau
      previous.vy = vy + (previous.vy - vy) * tau
      previous.vz = vz + (previous.vz - vz) * tau
      previous.x = position.x
      previous.y = position.y
      previous.z = position.z
      targets[start + 2] += (1 - activation[start + 2]) * (0.85 * pitch + clampDrag(-0.09 * previous.vz / length, 10))
      targets[start + 3] += (1 - activation[start + 3]) * (-sigma * 0.85 * roll + clampDrag(-0.09 * sigma * previous.vx / length, 10))
      this.followSide(side, targets, activation, fed, unlinked, input.gait?.walkForm ? input.gait.weight : 0)
    }
    this.warm = true
  }

  /**
   * Passes a channel's shared target (everything but its own noise) through its cascade link, so a term several arm
   * joints receive at once (breath, weight, gait swing) reaches the followers in proximal-to-distal order by
   * construction: link delay `s_j + max(0, tau_upper - tau_j)` cancels a faster distal follower's head start and adds
   * the 4a start offset `s_j`. Plan 3.1; the faster distal followers made the lower arm lead (goal-2 finding).
   *
   * The wrist-placing joints (flex, abduct, twist, elbow) take a layer's target past the link where the layer feeds
   * them forward (`fed`): the gesture layer inverts their followers, and a link left in front of an inverted follower
   * is not a delay but a lag that rounds every fast segment's end into a slow approach (a stroke's elbow landed 100 to
   * 150 ms late). The layer feeds a prepared arm only, so a preparation keeps the links' order. The link's state
   * follows what it passes on, so the joint goes back to the link without a step and the link filters the retraction
   * and a clip's claim. With nothing fed the arithmetic is the link's exactly.
   *
   * The walk's elbow swing skips the link (`unlinked`) in the share of the base the layers leave: the gait has timed it
   * behind the upper arm already, and the link put the forearm a further 45 ms behind. The rest of the target keeps it.
   */
  private cascade(index: number, target: number, activation: Float64Array, fed: Float64Array, unlinked: Float64Array): number {
    const j = (index - ARM_START.left) % 28
    const upper = index - j + 2
    // An override layer replaced `activation` of the noise along with the base; the joint keeps all of its own noise,
    // so a held gesture pose stays a moving hold (4a: "the 3b noise keeps running under it").
    const blended = (1 - activation[index]) * this.noise[index]
    // The base's gait swing that skips the link, in the share of the base the layers left.
    const skipped = (1 - activation[index]) * unlinked[index]
    target -= skipped
    const own = this.noise[index]
    const delay = armCascadeDelay(j, activation[upper], activation[index], this.tension)
    const link = this.links[index]
    if (delay === 0) {
      link.y = link.x = target - blended
      link.v = 0
      return (activation[index] === 0 ? target : target - blended + own) + skipped
    }
    if (Math.abs(delay - this.linkDelays[index]) > 0.01 * delay) {
      this.linkCoefficients[index] = secondOrderCoefficients({ f: 1 / (Math.PI * delay), zeta: 1, r: 0 }, BODY_TICK)
      this.linkDelays[index] = delay
    }
    const input = target - blended
    const previous = link.x
    advanceSecondOrder(link, input, this.linkCoefficients[index])
    // The link carries what it passes on, so a falling activation hands the joint back to it without a step.
    const past = j >= 2 && j <= 5 ? fed[index] : 0
    if (past > 0) {
      link.y += past * (input - link.y)
      link.v += past * ((input - previous) / BODY_TICK - link.v)
    }
    return link.y + own + skipped
  }

  private advance(index: number, target: number, used: number): number {
    const j = (index - ARM_START.left) % 28
    const [f, zeta] = armResponse(j, used, this.tension)
    if (Math.abs(f - this.frequencies[index]) > 0.01 * f || Math.abs(zeta - this.zetas[index]) > 0.01 * zeta) {
      this.coefficients[index] = secondOrderCoefficients({ f, zeta, r: 0 }, BODY_TICK)
      this.frequencies[index] = f
      this.zetas[index] = zeta
    }
    advanceSecondOrder(this.states[index], target, this.coefficients[index])
    return this.states[index].y
  }

  /**
   * The passive follow-through of finger joint `j` (3a drag, plan H6): each segment trails the angular velocity of the
   * segment it hangs from in the curl plane, the hand's (the wrist flexion follower) plus the joints of the same digit
   * nearer the palm, so the trail grows and arrives later from knuckle to tip. Loose fingers trail most: the gain falls
   * with the followers' tension (`FINGER_DRAG.looseness`), and with how far the digit's target already curls toward a
   * fist, which leaves a closed hand no room to flop.
   */
  private fingerDrag(start: number, j: number, targets: Float64Array): number {
    const first = 9 + Math.floor((j - 9) / 3) * 3
    let parent = this.states[start + 7].v
    for (let k = first; k < j; k++)
      parent += this.states[start + k].v
    const curl = targets[start + first] + targets[start + first + 1] + targets[start + first + 2]
    const open = Math.max(0, 1 - curl / FINGER_DRAG.closed)
    const loose = Math.max(0, FINGER_DRAG.looseness - this.tension)
    return clampDrag(-FINGER_DRAG.gains[j - first] * loose * open * parent, FINGER_DRAG.clamp)
  }

  /**
   * The hand's passive trail (3a drag) on wrist channel `j`: it lags the forearm's swing in the world, the upper arm's
   * flexion rate plus the elbow's less the trunk's pitch rate, so it bends back while the forearm swings forward and
   * flops through as the swing turns. The swing turns about the elbow's axis, which is the wrist's deviation axis while
   * the palm faces the thigh; pronation turns the hand about the forearm, so `sin(pron)` of the trail goes to flexion.
   * A loose hand trails most; tension stiffens it as it does the fingers. The drag once followed the elbow alone with
   * the opposite sign, which bent the hand forward and up at the front of a fast swing: a wave at every stride.
   */
  private wristTrail(start: number, j: number): number {
    const swing = this.states[start + 2].v + this.states[start + 5].v - this.trunkPitchRate
    const loose = Math.max(0, FINGER_DRAG.looseness - this.tension)
    const trail = clampDrag(WRIST_TRAIL.gain * loose * swing, WRIST_TRAIL.clamp)
    const pron = this.states[start + 6].y
    return j === 8 ? trail * Math.cos(pron) : trail * Math.sin(pron)
  }

  private followSide(side: BodySide, targets: Float64Array, activation: Float64Array, fed: Float64Array, unlinked: Float64Array, walking: number): void {
    const start = ARM_START[side]
    for (let j = 2; j < 26; j++) {
      const index = start + j
      let drag = 0
      // The forearm trails the upper arm's swing in the world (3a drag), less the trunk pitch: the plumb line's
      // counter-rotation is stillness. A walk times the elbow itself (`WALK_ARM_FIT.elbowLag`), so the trail yields to it; kept, it
      // added 49 to 94 ms of lag, growing with the swing (Ellen, 2026-12-04).
      if (j === 5)
        drag = (1 - walking) * clampDrag(-0.045 * (this.states[start + 2].v - this.trunkPitchRate), 8)
      else if (j === 7 || j === 8)
        drag = this.wristTrail(start, j)
      else if (j >= 9 && j < 24)
        drag = this.fingerDrag(start, j, targets)
      // An actively driven joint does not flop: like the upper arm's plumb line and pendulum, the passive trail yields
      // to a layer's activation, and returns as the activation falls (4a: on retraction the wrist drags).
      if (activation[index] > 0)
        drag *= 1 - activation[index]
      targets[index] = this.advance(index, this.cascade(index, targets[index], activation, fed, unlinked) + drag, activation[index])
    }
  }
}
