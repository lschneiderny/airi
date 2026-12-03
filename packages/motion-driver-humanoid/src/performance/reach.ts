import type { Vec3 } from '../types'
import type { ArmAngles, ArmKey } from './arm-key'
import type { BodySide } from './channels'
import type { FittedBody } from './collision'
import type { BodyArmForm, BodyRigTraits } from './contracts'
import type { ReadyOffset, SpeechGestureForm } from './gesture-forms'

import { softLimit } from '../dynamics'
import { otherShoulderBranch, solveArmKey } from './arm-key'
import { ARM_START, channelIndex, DEG, JOINT_LIMITS, SIDES } from './channels'
import { BodyCollision, KEY_HEADROOM } from './collision'
import { ARM_FORMS, BACK_HOLD_VIA, GESTURE_FORMS, NO_OFFSET } from './gesture-forms'
import { BodySkeleton } from './skeleton'

/** Arm and hand channels of one side: 26 values in `BODY_CHANNELS` order from that side's `ClavElev`. */
export type ArmPose = Float64Array

const PUSH_STEPS = 8
const PUSH_STEP = 0.02
const PATH_SAMPLES = 10
/** The step in which a settled key's elbow swings out from hanging as low as the joint limits let it (`settledKey`). */
const SETTLE_SWIVEL_STEP = 5 * DEG
/**
 * Architecture 6.3's anchor march, in arm lengths: the hand point starts this far in front of the seed, steps in, and
 * stops this far beyond the hand capsule's radius from the nearest collider. A key then backs off from the anchor in
 * steps, as far as `backOff`, while the elbow swings out from the form's swivel to `swivel`.
 */
/**
 * Architecture 4e act 5's hand inspect key, arm lengths from the shoulder joint: toward the midline, up (negative, so
 * below the shoulder) and forward. The seed of the `face-front` forms (`ARM_FORMS`).
 */
const FACE_FRONT = [0.10, -0.30, 0.45] as const
const ANCHOR = { start: 1, step: 0.005, clearance: 0.01, backOffStep: 0.01, backOff: 0.2, swivelStep: 5 * DEG, swivel: 80 * DEG } as const
/**
 * The front-low anchor's height above the hip joints, in leg lengths: one hand breadth under the waist on ANSUR II's
 * women, waist (omphalion) minus trochanterion minus hand breadth over trochanterion minus lateral malleolus height
 * (`ARM_FORMS`).
 */
const FRONT_LOW_HEIGHT = (98.01 - 84.54 - 7.82) / (84.54 - 6.27)
/**
 * The hand on the hip (`hip`), ANSUR II's women (public female data, means of 1,986, cm): the palm's middle stands one
 * hand breadth (7.82) under the iliac crest (iliocristale height 99.57), on the pelvis between the crest and the hip
 * joint, in leg lengths above the hip joints as `FRONT_LOW_HEIGHT` is.
 */
const HIP_HEIGHT = (99.57 - 84.54 - 7.82) / (84.54 - 6.27)
/**
 * The hip key's search, degrees and arm lengths: the palm comes in toward the hips' axis from `around` forward of her
 * own side, the side first, and backs off the surface as far as `backOff`. The fingers point `turn` past the surface's
 * tangent toward the front, round the hip, tilted down by `tilts`; the palm may roll `roll` from facing the axis.
 */
const HIP = { around: [0, 15, 30, 45, 60], backOff: 0.03, turn: 20, tilts: [30, 45, 15], roll: 30 * DEG } as const
/**
 * The hands behind the back (`back-hold`), leg lengths above the hip joints, arm lengths and degrees: the wrist low on
 * her back at `heights`, `across` toward her own side of the midline, backed off the body by up to `backOff`, the
 * swivels from `swivels[0]` to `swivels[1]`. The shoulder's 35 degree extension limit reaches no higher on the fixture
 * rigs. The right wrist lies `CLASP.layer` forearms further back, so its hand lies over the left one.
 */
const BACK = { heights: [0.03, 0.06], across: [0, 0.05, -0.05], backOff: 0.3, swivels: [-120, 10] } as const
/**
 * The hair tuck's anchor on ANSUR II's women (Gordon et al. 2014, NATICK/TR-15/007, female means, cm): head breadth
 * 14.78 (p. 134), the widest span of the head above the ears; tragion to top of head 12.65 (p. 208); ear breadth 3.32
 * (p. 104). The rig's head breadth is the widest span of its head proxies across the head bone, which scales the other
 * two: the tragion stands that far under the top of the proxies over the head bone, and the sweep carries the
 * fingertips that far back, from the front of the ear to behind it. The depth is 6.3's temple seed's, the head bone's.
 * The fingertips are the end of the hand, a hand length from the wrist along the hand as the wrist bends it.
 */
const TUCK = { headBreadth: 14.78, tragionTop: 12.65, earBreadth: 3.32 } as const
/**
 * The eye and cheek seeds of the self-touch forms on ANSUR II's women (Gordon et al. 2014, female means, cm),
 * scaled to the rig as the tuck's are, by its head breadth against 14.78: interpupillary breadth 6.17 (p. 150), so the
 * eye on the arm's side stands half of it from the midline at the eye bones' height; menton-sellion length 11.31
 * (p. 166), the face from the root of the nose to the chin, of which the cheek seed stands `cheek` below the eyes. The
 * share is the layer's: the soft cheek below the cheekbone, under the pupil.
 */
const FACE = { interpupillary: 6.17, mentonSellion: 11.31, cheek: 0.3 } as const
/**
 * The behind-the-head keys' search, arm lengths: the fingertip backs off the head 0.03 at most, so the hand touches (at
 * the face's 0.2 Ellen's left head rub held it 0.061 off), and where no key touches at the form's anchor the anchor
 * moves along the head, up to 0.1 further toward the arm's side or 0.04 toward the midline.
 */
const BEHIND = { backOff: 0.03, asides: [0, -0.02, 0.02, 0.04, -0.04, 0.06, 0.08, 0.1] } as const
/**
 * Architecture 4e act 8's head tilt: the act layer rolls the head this many degrees toward the hand while the tuck holds,
 * this share of it in the neck (`acts.ts`), and the tuck's keys are solved against the head so rolled. Solved against
 * the upright head, the held hand met the rolled one, and the corrector's push stepped the upper arm (51 deg/s).
 */
export const TUCK_TILT = { degrees: 4, neck: 0.35 } as const
/**
 * How far the tuck's palm may roll about the hand from facing the side of the head when the wrist turns it there in
 * full (`bentHand`). Keys whose palm faces the head go first (Moore 1985: the palm runs along the hair); by least joint
 * change alone the tuck chose hands held up beside the head palm forward, a salute rather than a touch.
 */
const TUCK_PALM_ROLL = 50 * DEG
/**
 * The most the tuck's palm may turn toward the viewer on its way in and out, as the forward share of its normal:
 * sin 45 degrees, so it faces the head's side more than the viewer. Straight from the via to a key held with the wrist
 * pronated and bent back, the hand passed upright beside the head with the palm forward, a wave.
 */
const TUCK_PALM_OUT = Math.SQRT1_2
/**
 * Where the hair tuck's reach passes on its way between the rest arm and a tuck key, as each channel's share of the way
 * from the rest arm: flex, abduct, twist and elbow, then the clavicles and fingers (`hand`). The elbow and the forward
 * flex lead while the upper arm stays low, so the hand comes up in front of the chest and then out to the temple.
 * Straight from rest, every joint at once, the arm swung out to the side with the elbow high and the palm forward, a
 * wave, the wrist 0.3 to 0.4 arm lengths out beyond where the touch holds it; through this via, 0.15 to 0.24. A
 * stronger lead asks the elbow for more than the act layer's easing allows (0.25 degrees per tick per tick) in the
 * reach's time: 0.62 did once the keys cleared the rolled head (`TUCK_TILT`). At the via the wrist holds the hand
 * straight along the forearm, the fingers leading, with the palm toward the head's side, rolled from it by up to `roll`;
 * half the key's pronation and wrist extension stood the hand upright with the palm to the viewer.
 */
const TUCK_VIA = { flex: 0.75, abduct: 0.2, twist: 0.2, elbow: 0.58, hand: 0.5, roll: 90 * DEG } as const
/** Directions from the fingertips in which the tuck tries the wrist. */
const WRIST_DIRECTIONS = 600
/** No joint of an arm form sits within this of its limit. */
const LIMIT_MARGIN = 2 * DEG
/** The corrector's capsule radius as a share of its segment: the hand is the extended forearm's capsule. */
const HAND_RADIUS = 0.15
/**
 * The clasp's wrists, hand lengths out from the hips' midline: from half a hand (the hands overlap whole) out to
 * `out` (the fingers still overlap by a fifth of a hand) in `outStep` steps. The right hand lies `layer` of the forearm
 * in front of the left one: a hand's thickness, the corrector's hand capsule radius less its margin (`HAND_RADIUS`).
 * Both hands point across the body, tilted down from level by as little as the wrists allow, up to `tilt`, the palms
 * rolled from facing the body by as little as the wrists allow, up to `roll`: with the palms held flat to the body the
 * wrists ran out of deviation on most rigs, which then clasped at the widest spacing, the hands meeting tip to tip in a
 * V.
 */
/** The symmetric two-hand keys (`pair`): heights below the shoulders, depths and steps arm lengths, tilts degrees. */
const PAIR = {
  clap: { down: 0.35, out: 0.15, steps: 20, tilts: [30, 45, 15, 60, 0], yaws: [0] },
  push: { down: 0.05, reach: 1.35, overlap: 0.25, steps: 75, tilts: [0, 20, 40, 60, 80], yaws: [0, 15, 30, 45, 60] },
} as const
const CLASP = { out: 0.9, outStep: 0.1, layer: 0.12, tilt: 60 * DEG, tiltStep: 15 * DEG, roll: 30 * DEG } as const
/**
 * A rig without forearm twist bones holds pronation inside 60 degrees (the performer clamps it there); keys stay 5
 * degrees inside, the active forearm follower's overshoot (zeta 0.7, about 5 % of a 90 degree turn).
 */
const UNTWISTED_PRONATION = 55 * DEG
/** The step in which a contact hand rolls about its direction away from its preferred palm (`orientHand`). */
const HAND_ROLL_STEP = 10 * DEG
/** How far the thinking hand's palm may roll from facing the head: across, palm down to palm up. */
const FINGERTIP_ROLL = 90 * DEG

/**
 * A rig's reach, fitted to its rest pose: the colliders fitted once (`body`), and the arm keys every layer that moves
 * an arm solves against them (architecture 4a, 6.3). A key is solved by two-bone IK into the 3f arm angles. When the
 * pose or its sampled angle path penetrates the proxies, the hand moves outward in 0.02 A steps, at most eight. A key
 * that stays unreachable, outside the joint limits or inside the proxies is refused. Measured against the rest trunk.
 * The fit and `reaches` depend only on the traits and the rest, so one instance serves every performer on them
 * (`bodyReach`). The solved and refused keys it keeps also depend on the poses callers pass, so a layer solves through
 * its own `fork`. The keys cannot all be the rest's instead: the hand to chest must fit the shoulders where they stand,
 * or her settled key does not clear from it while she speaks. The fingertip keys, the thinking hand's among them, are
 * the rest's (`fingertip`), and a fork keeps them because their search costs tens of milliseconds.
 */
export class BodyReach {
  private readonly skeleton: BodySkeleton
  private readonly collision: BodyCollision
  private readonly lengths: Record<BodySide, { readonly upper: number, readonly forearm: number }>
  private readonly scratch: Float32Array
  /** Each arm's rest pose, where an arm form's path starts. */
  private readonly restArms: Record<BodySide, ArmPose>
  /** The corrector's proxies as the live body poses them, and its channels (`clearOfBody`). */
  private readonly live: BodyCollision
  private readonly liveChannels: Float32Array
  /**
   * Arm forms this rig cannot reach (`armForm` false). The answer depends only on the rig and its rest trunk, so a
   * refused form is not searched again while a layer keeps requesting it (the rest requests its clasp for minutes).
   */
  private readonly unreachable = new Set<`${BodySide}:${BodyArmForm}`>()
  /** The head proxies' top over the head bone and their widest span across it, measured at the first hair tuck. */
  private headSize: { readonly top: number, readonly breadth: number } | null | undefined
  /** The hair tuck's solved keys (arm joints flex to wrist deviation), which depend only on the rig and its rest trunk. */
  private readonly tucked = new Map<`${BodySide}:${BodyArmForm}`, Float64Array>()
  /** The fingertip forms' solved keys, the thinking hand's among them (arm joints flex to wrist deviation), searched once per side. */
  private readonly solved = new Map<`${BodySide}:${BodyArmForm}`, Float64Array>()
  /**
   * The two-hand keys (`clasp`, `pair`), which start from the rest clavicles and so depend only on the rig and its
   * rest trunk. A reach shares them with its forks: the act layer plays the keys the capability probe (`reaches`) has
   * already searched. A fingertip key starts from the clavicles it is given, so it stays per reach.
   */
  private readonly pairs: Map<`${BodySide}:${BodyArmForm}`, Float64Array>
  /** Whether both arms reach each arm form (`reaches`). */
  private readonly reached = new Map<BodyArmForm, boolean>()
  /** The fork `reaches` solves on, so no posed solve's refusal answers it. */
  private reachProbe: BodyReach | null = null
  private readonly rest: Float32Array

  constructor(private readonly traits: BodyRigTraits, rest: Float32Array, body?: FittedBody, pairs = new Map<`${BodySide}:${BodyArmForm}`, Float64Array>()) {
    this.pairs = pairs
    rest = rest.slice()
    this.rest = rest
    this.skeleton = new BodySkeleton(traits)
    this.collision = new BodyCollision(traits, rest, body ?? true)
    this.scratch = rest.slice()
    const lengths = (side: BodySide) => {
      const arm = traits.arms[side]
      return { upper: Math.hypot(arm.upperArm.x, arm.upperArm.y, arm.upperArm.z), forearm: Math.hypot(arm.forearm.x, arm.forearm.y, arm.forearm.z) }
    }
    this.lengths = { left: lengths('left'), right: lengths('right') }
    this.restArms = { left: Float64Array.from(rest.subarray(ARM_START.left, ARM_START.left + 26)), right: Float64Array.from(rest.subarray(ARM_START.right, ARM_START.right + 26)) }
    this.collision.prepare(rest)
    this.live = new BodyCollision(traits, rest.slice(), this.collision.body)
    this.liveChannels = rest.slice()
    this.skeleton.update(rest)
  }

  /** The colliders fitted to the rest, which the performer's corrector starts from. */
  get body(): FittedBody {
    return this.collision.body
  }

  /** A reach on the same fitted body with no refused keys yet, for one layer's own solves; it shares the two-hand keys. */
  fork(): BodyReach {
    return new BodyReach(this.traits, this.rest, this.body, this.pairs)
  }

  /** Whether both arms reach `form` from their rest hang, as `armForm` solves it. */
  reaches(form: BodyArmForm): boolean {
    let found = this.reached.get(form)
    if (found === undefined) {
      const probe = this.reachProbe ??= this.fork()
      found = SIDES.every(side => probe.armForm(side, form, this.restArms[side].slice()))
      this.reached.set(form, found)
    }
    return found
  }

  /**
   * 4a's ready key at `energy`, moved by `offset` (a phrase's place, a float within it). The wrist comes up in line
   * with the forearm, 10 degrees out of the rest's extension, so the preparation still moves the wrist after the elbow
   * and the hand hovers relaxed in front of the body; held 20 degrees extended, the relaxed fingers read as a claw on a
   * calibrated hand.
   */
  readyKey(energy: number, offset: ReadyOffset = NO_OFFSET): ArmKey {
    const lift = Math.max(0, Math.min(1, energy))
    return { hand: [-0.05 + offset.out, -0.6 + 0.22 * lift + offset.up, 0.42 + offset.forward], swivel: 20 * DEG + offset.swivel, pron: 20 * DEG, wflex: 0, wdev: 0 }
  }

  /**
   * The stroke key of `form` from `ready`, by size factor `size` (gain x scale x amplitude), yawed by `yaw` radians,
   * along `path` (the form's stroke unless given: a beat's from `BEAT_PATHS`).
   */
  strokeKey(ready: ArmKey, form: SpeechGestureForm, size: number, yaw = 0, path: readonly [number, number, number] = GESTURE_FORMS[form].stroke): ArmKey {
    const spec = GESTURE_FORMS[form]
    const [x, y, z] = path
    const out = x * Math.cos(yaw) + z * Math.sin(yaw)
    const forward = -x * Math.sin(yaw) + z * Math.cos(yaw)
    return { hand: [ready.hand[0] + size * out, ready.hand[1] + size * y, ready.hand[2] + size * forward], swivel: ready.swivel, pron: spec.pron, wflex: spec.wflex, wdev: spec.wdev }
  }

  /**
   * Solves an emotion arm form into `pose` the way a person reaches it (architecture 6.3, plan 3.1):
   *
   * - The anchor: a hand point marches from 1 A in front of the form's seed toward it until it is the hand capsule's
   *   radius plus 0.01 A from the nearest collider, so the hand stops at the body's surface (with no collider near,
   *   at the seed). Chest seed: between the shoulder joints, 0.15 A lower; chin seed: the head bone pushed forward and
   *   down by 0.6 of the neck-to-head length; front-low seed: the hips' midline and depth at `FRONT_LOW_HEIGHT` above
   *   the hip joints (none without leg joints); face-front seed: the arm's own shoulder joint moved by `FACE_FRONT`;
   *   hang seed: the rest arm's wrist, which the hand point reaches from 1 A out to the arm's own side instead of from
   *   in front (no key without a surface there); each moved by the form's `anchor` toward the
   *   arm's own side and up, and a two-hand form's wrist half a hand length further to its own side.
   * - The key: from the anchor (the thinking hand `short` of it) the hand backs off along the approach in 0.01 A
   *   steps, and at each step the elbow swings out from the form's swivel to 80 degrees. A key counts when every joint
   *   is 2 degrees inside its limit and the pose and the angle path from the rest arm clear the proxies' margin; the
   *   first step with one wins, with the swivel that leaves the most limit margin. A form at the chest seed also keeps
   *   the settling headroom (`KEY_HEADROOM`): the trunk breathes, sways and bends under the held hand, and its forearm
   *   lies across volumes that move with the lower spine, not with the shoulder. The chin and front-low contacts take
   *   none.
   * - A fingertip form (`tip`) first puts the index fingertip on the face (`fingertip`), searched from the rest
   *   clavicles; the thinking hand takes the wrist anchor above only where no such key exists, the self-touch forms
   *   none; the clasp solves both hands together (`clasp`), the hair tuck its two keys (`tuck`), and the hand on the hip
   *   its own search (`hip`).
   *
   * False when no step within 0.2 A of the anchor has such a key. Solved and refused forms are kept per side.
   */
  armForm(side: BodySide, form: BodyArmForm, pose: ArmPose): boolean {
    if (this.unreachable.has(`${side}:${form}`))
      return false
    const spec = ARM_FORMS[form]
    const known = this.solved.get(`${side}:${form}`) ?? this.pairs.get(`${side}:${form}`)
    if (known) {
      pose.set(known, 2)
      return true
    }
    if (spec.tip) {
      const work = pose.slice()
      work.set(this.restArms[side].subarray(0, 2))
      if (this.fingertip(side, form, work)) {
        pose.set(work.subarray(2, 9), 2)
        this.solved.set(`${side}:${form}`, pose.slice(2, 9))
        return true
      }
    }
    if (spec.tip === 'only') {
      this.unreachable.add(`${side}:${form}`)
      return false
    }
    const special = spec.seed === 'tragion'
      ? this.tuck(side, form, pose)
      : form === 'clasp'
        ? this.clasp(side, pose)
        : form === 'clap' || form === 'push-stretch'
          ? this.pair(side, form, pose)
          : spec.seed === 'hip' ? this.hip(side, pose) : spec.seed === 'lower-back' ? this.backHold(side, pose) : null
    if (special !== null) {
      if (!special)
        this.unreachable.add(`${side}:${form}`)
      return special
    }
    const length = this.lengths[side].upper + this.lengths[side].forearm
    const shoulder = this.skeleton.arm(side, this.rest).shoulder
    const sigma = side === 'left' ? 1 : -1
    const { traits } = this
    const neckToHead = Math.hypot(traits.head.x - traits.neck.x, traits.head.y - traits.neck.y, traits.head.z - traits.neck.z)
    const legs = traits.legs
    const hang = spec.seed === 'hang' ? this.skeleton.arm(side, this.rest).wrist : null
    const seed = hang
      ? { x: hang.x, y: hang.y, z: hang.z }
      : spec.seed === 'chest'
        ? { x: 0, y: (traits.arms.left.shoulder.y + traits.arms.right.shoulder.y) / 2 - 0.15 * length, z: (traits.arms.left.shoulder.z + traits.arms.right.shoulder.z) / 2 }
        : spec.seed === 'chin'
          ? { x: 0, y: traits.head.y - 0.6 * neckToHead, z: traits.head.z + 0.6 * neckToHead }
          : spec.seed === 'face-front'
            ? { x: shoulder.x - sigma * FACE_FRONT[0] * length, y: shoulder.y + FACE_FRONT[1] * length, z: shoulder.z + FACE_FRONT[2] * length }
            : legs ? { x: traits.hips.x, y: (legs.left.hip.y + legs.right.hip.y) / 2 + FRONT_LOW_HEIGHT * traits.legLength, z: traits.hips.z } : null
    if (!seed) {
      this.unreachable.add(`${side}:${form}`)
      return false
    }
    seed.x += sigma * (spec.anchor.side * length + (spec.hands === 'both' ? 0.5 * traits.arms[side].handLength : 0))
    seed.y += spec.anchor.up * length
    const reach = HAND_RADIUS * this.lengths[side].forearm + ANCHOR.clearance * length
    const headroom = spec.seed === 'chest' ? KEY_HEADROOM : 0
    // The hanging hand comes in from its own side to the body; every other seed's from in front of her.
    let surface = hang ? Number.NaN : seed.z
    if (hang) {
      for (let x = seed.x + sigma * ANCHOR.start * length; sigma * (x - traits.hips.x) > 0; x -= sigma * ANCHOR.step * length) {
        if (this.collision.distance(x, seed.y, seed.z) <= reach) {
          surface = x
          break
        }
      }
      if (Number.isNaN(surface)) {
        this.unreachable.add(`${side}:${form}`)
        return false
      }
    }
    else {
      for (let z = seed.z + ANCHOR.start * length; z > seed.z; z -= ANCHOR.step * length) {
        if (this.collision.distance(seed.x, seed.y, z) <= reach) {
          surface = z
          break
        }
      }
    }
    for (let back = spec.short; back <= spec.short + ANCHOR.backOff + 1e-9; back += ANCHOR.backOffStep) {
      const hand: [number, number, number] = hang
        ? [(surface + sigma * back * length - shoulder.x) * sigma / length, (seed.y - shoulder.y) / length, (seed.z - shoulder.z) / length]
        : [sigma * (seed.x - shoulder.x) / length, (seed.y - shoulder.y) / length, (surface + back * length - shoulder.z) / length]
      let margin = -1
      let swivel = spec.swivel
      for (let candidate = spec.swivel; candidate <= ANCHOR.swivel + 1e-9; candidate += ANCHOR.swivelStep) {
        if (!this.solveOnce(side, { hand, swivel: candidate, pron: spec.pron, wflex: spec.wflex, wdev: 0 }, pose))
          continue
        const inside = this.limitMargin(side, pose)
        if (inside >= LIMIT_MARGIN && inside > margin && this.deepest(side, pose, this.restArms[side], headroom) === null) {
          margin = inside
          swivel = candidate
        }
      }
      if (margin >= 0)
        return this.solveOnce(side, { hand, swivel, pron: spec.pron, wflex: spec.wflex, wdev: 0 }, pose)
    }
    this.unreachable.add(`${side}:${form}`)
    return false
  }

  /**
   * The clasp (6.3's two-hand contact at the front-low anchor), solved for both arms together so the hands meet: each
   * wrist stands `out` hand lengths to its own side of the hips' midline, from half a hand length (the hands overlap
   * whole) out to `CLASP.out`, times the tilt's cosine, and each hand points across the body past the midline, palm
   * toward the body (rolled up to `CLASP.roll`), turned at the wrist and tilted down from level by the least of 0, 15,
   * 30, 45 and 60 degrees that both wrists reach. The left hand lies on a plane at the body's surface (the hand point
   * marched in at each wrist, the outer of the two) and the right one a hand's thickness (`CLASP.layer`) in front of it, so it lies
   * over the left; both planes back off together. The first spacing, then back-off step, at which both arms have a key
   * clear of the margin with its path from rest, inside the limits, wins, each by limit margin among swivels; both keys
   * are kept. False without leg joints or without such a pair.
   */
  private clasp(side: BodySide, pose: ArmPose): boolean {
    const { traits } = this
    const legs = traits.legs
    if (!legs)
      return false
    const y = (legs.left.hip.y + legs.right.hip.y) / 2 + FRONT_LOW_HEIGHT * traits.legLength
    const hand = (traits.arms.left.handLength + traits.arms.right.handLength) / 2
    const forearm = (this.lengths.left.forearm + this.lengths.right.forearm) / 2
    const length = (this.lengths.left.upper + this.lengths.right.upper) / 2 + forearm
    const reach = HAND_RADIUS * forearm + ANCHOR.clearance * length
    const surfaceAt = (x: number) => {
      for (let z = traits.hips.z + ANCHOR.start * length; z > traits.hips.z; z -= ANCHOR.step * length) {
        if (this.collision.distance(x, y, z) <= reach)
          return z
      }
      return traits.hips.z
    }
    const palm = { x: 0, y: 0, z: -1 }
    const keys = { left: pose.slice(), right: pose.slice() }
    for (const s of SIDES)
      keys[s].set(this.restArms[s].subarray(0, 2))
    const tilts = Array.from({ length: Math.round(CLASP.tilt / CLASP.tiltStep) + 1 }, (_, k) => k * CLASP.tiltStep)
    for (let out = 0.5; out <= CLASP.out + 1e-9; out += CLASP.outStep) {
      // A tilted pair stands its wrists closer by the tilt's cosine, so the hands overlap across the midline by the same
      // share of their length as level ones do, rather than meeting tip to tip in a V.
      const asides = tilts.map(tilt => out * hand * Math.cos(tilt))
      const planes = asides.map(aside => Math.max(surfaceAt(traits.hips.x + aside), surfaceAt(traits.hips.x - aside)))
      for (let back = 0; back <= ANCHOR.backOff + 1e-9; back += ANCHOR.backOffStep) {
        let solved = false
        for (let k = 0; k < tilts.length && !solved; k++) {
          const [tilt, aside, plane] = [tilts[k], asides[k], planes[k]]
          solved = SIDES.every((s) => {
            const sigma = s === 'left' ? 1 : -1
            const wrist = { x: traits.hips.x + sigma * aside, y, z: plane + back * length + (s === 'right' ? CLASP.layer * forearm : 0) }
            return this.claspKey(s, wrist, { x: -sigma * Math.cos(tilt), y: -Math.sin(tilt), z: 0 }, palm, keys[s])
          })
        }
        if (solved) {
          for (const s of SIDES)
            this.pairs.set(`${s}:clasp`, keys[s].slice(2, 9))
          pose.set(keys[side].subarray(2, 9), 2)
          return true
        }
      }
    }
    this.unreachable.add(`${side === 'left' ? 'right' : 'left'}:clasp`)
    return false
  }

  /** One arm's clasp key at `wrist`, the hand along `direction` with the palm toward `palm`: the swivel with the most limit margin whose pose and path from rest clear the margin. */
  private claspKey(side: BodySide, wrist: Readonly<Vec3>, direction: Readonly<Vec3>, palm: Readonly<Vec3>, pose: ArmPose, form: BodyArmForm = 'clasp', roll: number = CLASP.roll): boolean {
    const spec = ARM_FORMS[form]
    const length = this.lengths[side].upper + this.lengths[side].forearm
    const shoulder = this.skeleton.arm(side, this.rest).shoulder
    const sigma = side === 'left' ? 1 : -1
    const key: ArmKey = { hand: [sigma * (wrist.x - shoulder.x) / length, (wrist.y - shoulder.y) / length, (wrist.z - shoulder.z) / length], swivel: spec.swivel, pron: 0, wflex: 0, wdev: 0 }
    let best: Float64Array | null = null
    let margin = LIMIT_MARGIN
    for (let swivel = spec.swivel; swivel <= ANCHOR.swivel + 1e-9; swivel += ANCHOR.swivelStep) {
      if (!this.solveOnce(side, { ...key, swivel }, pose) || !this.orientHand(side, pose, direction, palm, roll))
        continue
      const inside = this.limitMargin(side, pose)
      if (inside >= margin && this.deepest(side, pose, this.restArms[side]) === null) {
        margin = inside
        best = pose.slice(2, 9)
      }
    }
    if (best)
      pose.set(best, 2)
    return best !== null
  }

  /**
   * The hand on the hip (`HIP`): the palm's middle marches in toward the hips' axis at `HIP_HEIGHT` until it is 0.01 A
   * from the body, and the wrist turns the hand onto it (`claspKey`). The corrector's hand is the forearm's straight
   * extension (`HAND_RADIUS`), so where it cannot clear at her side the palm moves forward round the hip. Keys whose
   * joints all stay inside the soft limits' band (`softLimit`) go first. False without leg joints or a key.
   */
  private hip(side: BodySide, pose: ArmPose): boolean {
    const { traits } = this
    const legs = traits.legs
    if (!legs)
      return false
    const length = this.lengths[side].upper + this.lengths[side].forearm
    const sigma = side === 'left' ? 1 : -1
    const hand = traits.arms[side].handLength
    const y = (legs.left.hip.y + legs.right.hip.y) / 2 + HIP_HEIGHT * traits.legLength
    const work = pose.slice()
    work.set(this.restArms[side].subarray(0, 2))
    const start = ARM_START[side]
    const banded = () => [2, 3, 4, 5, 6, 7, 8].every(j => softLimit(work[j], ...JOINT_LIMITS[start + j]) === work[j])
    for (const band of [true, false]) {
      for (const around of HIP.around) {
        const [out, forward] = [sigma * Math.cos(around * DEG), Math.sin(around * DEG)]
        let surface: number | null = null
        for (let t = ANCHOR.start * length; t > 0; t -= ANCHOR.step * length) {
          if (this.collision.distance(traits.hips.x + out * t, y, traits.hips.z + forward * t) <= ANCHOR.clearance * length) {
            surface = t
            break
          }
        }
        if (surface === null)
          continue
        const yaw = (around + HIP.turn) * DEG
        for (let back = 0; back <= HIP.backOff + 1e-9; back += ANCHOR.backOffStep) {
          const at = surface + back * length
          for (const tilt of HIP.tilts) {
            const direction = { x: -sigma * Math.sin(yaw) * Math.cos(tilt * DEG), y: -Math.sin(tilt * DEG), z: Math.cos(yaw) * Math.cos(tilt * DEG) }
            const wrist = { x: traits.hips.x + out * at - hand / 2 * direction.x, y: y - hand / 2 * direction.y, z: traits.hips.z + forward * at - hand / 2 * direction.z }
            // The palm faces the axis and a little down, onto the top of the pelvis.
            if (this.claspKey(side, wrist, direction, { x: -out, y: -0.3, z: -forward }, work, 'hip', HIP.roll) && (!band || banded())) {
              this.solved.set(`${side}:hip`, work.slice(2, 9))
              pose.set(work.subarray(2, 9), 2)
              return true
            }
          }
        }
      }
    }
    return false
  }

  /**
   * The hands behind the back (`BACK`), solved for both arms together as the clasp is: the wrists stand on a plane
   * behind the body's surface (the outer of the two wrists' surfaces), the right one a hand's thickness
   * (`CLASP.layer`) further back so its hand lies behind the left, and both step back together until each arm has a key,
   * with the wrist neutral, whose path from rest through its via (`BACK_HOLD_VIA`) clears the body; of the swivels at
   * that distance, the one with the most limit margin. Both keys are kept. False without leg joints or such a pair.
   */
  private backHold(side: BodySide, pose: ArmPose): boolean {
    const { traits } = this
    const legs = traits.legs
    if (!legs)
      return false
    const keys = { left: pose.slice(), right: pose.slice() }
    for (const s of SIDES)
      keys[s].set(this.restArms[s].subarray(0, 2))
    const length = (this.lengths.left.upper + this.lengths.right.upper + this.lengths.left.forearm + this.lengths.right.forearm) / 2
    const key = (s: BodySide, x: number, y: number, z: number): boolean => {
      const shoulder = this.skeleton.arm(s, this.rest).shoulder
      const sigma = s === 'left' ? 1 : -1
      const arm = this.lengths[s].upper + this.lengths[s].forearm
      const hand: [number, number, number] = [sigma * (x - shoulder.x) / arm, (y - shoulder.y) / arm, (z - shoulder.z) / arm]
      const work = keys[s]
      let best: Float64Array | null = null
      let margin = LIMIT_MARGIN
      for (let swivel = BACK.swivels[0] * DEG; swivel <= BACK.swivels[1] * DEG + 1e-9; swivel += ANCHOR.swivelStep) {
        if (!this.solveOnce(s, { hand, swivel, pron: 0, wflex: 0, wdev: 0 }, work))
          continue
        const inside = this.limitMargin(s, work)
        const via = work.slice()
        via[3] += BACK_HOLD_VIA.abduct * DEG
        via[4] += BACK_HOLD_VIA.twist * DEG
        if (inside >= margin && this.deepest(s, via, this.restArms[s]) === null && this.deepest(s, work, via) === null) {
          margin = inside
          best = work.slice(2, 9)
        }
      }
      if (best)
        work.set(best, 2)
      return best !== null
    }
    for (const height of BACK.heights) {
      const y = (legs.left.hip.y + legs.right.hip.y) / 2 + height * traits.legLength
      for (const across of BACK.across) {
        const xs = { left: traits.hips.x + across * length, right: traits.hips.x - across * length }
        const surfaces = SIDES.map((s) => {
          for (let t = ANCHOR.start * length; t > 0; t -= ANCHOR.step * length) {
            if (this.collision.distance(xs[s], y, traits.hips.z - t) <= ANCHOR.clearance * length)
              return t
          }
          return null
        })
        if (surfaces.includes(null))
          continue
        const surface = Math.max(...surfaces as number[])
        for (let back = 0; back <= BACK.backOff + 1e-9; back += ANCHOR.backOffStep) {
          const z = traits.hips.z - surface - back * length
          if (SIDES.every(s => key(s, xs[s], y, z - (s === 'right' ? CLASP.layer * this.lengths.right.forearm : 0)))) {
            for (const s of SIDES)
              this.pairs.set(`${s}:back-hold`, keys[s].slice(2, 9))
            pose.set(keys[side].subarray(2, 9), 2)
            return true
          }
        }
      }
    }
    this.unreachable.add(`${side === 'left' ? 'right' : 'left'}:back-hold`)
    return false
  }

  /**
   * A symmetric two-hand key (idle variance plan S4b), solved for both arms together as the clasp is. `clap`: the palms
   * meet at the midline, the hands half a hand's thickness (`CLASP.layer`) to each side of it, `PAIR.clap.down` below the
   * shoulders, pointing forward and tilted up by the first of `PAIR.clap.tilts` both wrists reach; the wrists start
   * `PAIR.clap.out` in front of the body's surface there and move forward in 0.01 A steps. `push-stretch`: the hands
   * cross the midline by `PAIR.push.overlap` of a hand length at the fingertips, as fingers interlace, at shoulder
   * height, palms out, pointing across, tilted up by `PAIR.push.tilts` and turned forward by `PAIR.push.yaws`; the
   * fingertips start `PAIR.push.reach` in front of the shoulders and come back in 0.01 A steps. The clap's palms face
   * each other exactly (no roll), the push's may roll as the clasp's do. The first step at which both arms have a key (`claspKey`) wins. False
   * without one.
   */
  private pair(side: BodySide, form: 'clap' | 'push-stretch', pose: ArmPose): boolean {
    const { traits } = this
    const shoulders = { y: (traits.arms.left.shoulder.y + traits.arms.right.shoulder.y) / 2, z: (traits.arms.left.shoulder.z + traits.arms.right.shoulder.z) / 2 }
    const forearm = (this.lengths.left.forearm + this.lengths.right.forearm) / 2
    const length = (this.lengths.left.upper + this.lengths.right.upper) / 2 + forearm
    const hand = (traits.arms.left.handLength + traits.arms.right.handLength) / 2
    const keys = { left: pose.slice(), right: pose.slice() }
    for (const s of SIDES)
      keys[s].set(this.restArms[s].subarray(0, 2))
    const clap = form === 'clap'
    const spec = clap ? PAIR.clap : PAIR.push
    const y = shoulders.y - (clap ? PAIR.clap.down : PAIR.push.down) * length
    let start: number
    if (clap) {
      const reach = HAND_RADIUS * forearm + ANCHOR.clearance * length
      let surface = shoulders.z
      for (let z = shoulders.z + ANCHOR.start * length; z > shoulders.z; z -= ANCHOR.step * length) {
        if (this.collision.distance(traits.hips.x, y, z) <= reach) {
          surface = z
          break
        }
      }
      start = surface + PAIR.clap.out * length
    }
    else {
      start = shoulders.z + PAIR.push.reach * length
    }
    for (let step = 0; step <= spec.steps; step++) {
      const z = start + (clap ? 1 : -1) * step * ANCHOR.backOffStep * length
      for (const [tilt, yaw] of spec.tilts.flatMap(tilt => spec.yaws.map(yaw => [tilt, yaw] as const))) {
        const solved = SIDES.every((s) => {
          const sigma = s === 'left' ? 1 : -1
          const up = Math.sin(tilt * DEG)
          const flat = Math.cos(tilt * DEG)
          const direction = clap ? { x: 0, y: up, z: flat } : { x: -sigma * flat * Math.cos(yaw * DEG), y: up, z: flat * Math.sin(yaw * DEG) }
          const palm = clap ? { x: -sigma, y: 0, z: 0 } : { x: 0, y: 0, z: 1 }
          // The clap's palm middle stands at the midline's side, the wrist half a hand back along the hand; the push's
          // fingertips stand past the midline, the wrist a whole hand back, so they cross it however the hand tilts.
          const wrist = clap
            ? { x: traits.hips.x + sigma * CLASP.layer / 2 * forearm, y: y - direction.y * hand / 2, z: z - direction.z * hand / 2 }
            : { x: traits.hips.x - sigma * PAIR.push.overlap * hand - direction.x * hand, y: y - direction.y * hand, z: z - direction.z * hand }
          // The clap's palms meet face to face, so neither hand rolls off its palm's direction.
          return this.claspKey(s, wrist, direction, palm, keys[s], form, clap ? 0 : CLASP.roll)
        })
        if (solved) {
          for (const s of SIDES)
            this.pairs.set(`${s}:${form}`, keys[s].slice(2, 9))
          pose.set(keys[side].subarray(2, 9), 2)
          return true
        }
      }
    }
    return false
  }

  /**
   * A fingertip form's key (the thinking hand, `tip` in `ARM_FORMS`) with its index fingertip on the face: the fingertip
   * point marches in from 1 A in front of its seed (the chin seed moved by the form's `anchor`; the eye or cheek
   * seed, `FACE`; each moved toward the midline in 0.01 A steps where the face is narrower) until
   * it is `ANCHOR.clearance` from the head proxies, so the extended index rests on the surface; the nape and occiput
   * seeds march in from behind her. The wrist then stands a
   * hand length from it, in each of `WRIST_DIRECTIONS` directions, and the hand turns at the wrist to point there, palm
   * toward the head bone or rolled from it by up to `FINGERTIP_ROLL`. A candidate's palm (to half the hand length)
   * clears the proxies by the hand capsule's radius, and its pose and path from rest clear the margin inside the
   * limits; the most upright hand wins. Each back-off step moves the fingertip 0.01 A off the surface, as far as 0.2 A.
   * For the thinking hand, a hand whose fingers point up from the wrist wins over one that points down at a nearer
   * step, which counts only where no step has one. The first step with any key often holds only a few, edge cases of
   * the limits and the proxies, and Chisa's thinking hand took one at her rest shoulders: the hand hanging down onto the
   * chin from an elbow out at shoulder height, the upper arm 49 degrees from the key a step further out. The self-touch
   * forms keep the first step's key; fingers up first turned Ellen's nape scratch 42 degrees. Behind the head the
   * elbow swings anywhere round the shoulder-hand ray, and the shoulder takes its other branch (`otherShoulderBranch`)
   * where the first leaves the limits: an arm raised up and back reads as abduction past 90 degrees inside them. False
   * without such a key.
   *
   * `armForm` passes the rest clavicles. The key's angles do not depend on them, since the fingertip is placed from
   * the rest shoulder, but its clearance does, so a search from the clavicles of the moment chose between candidates
   * by where the shoulders stood: 0.4 degrees of clavicle elevation turned her held upper arm by up to 56 degrees.
   */
  private fingertip(side: BodySide, form: BodyArmForm, pose: ArmPose): boolean {
    const spec = ARM_FORMS[form]
    const { traits } = this
    const length = this.lengths[side].upper + this.lengths[side].forearm
    const shoulder = this.skeleton.arm(side, this.rest).shoulder
    const sigma = side === 'left' ? 1 : -1
    const neckToHead = Math.hypot(traits.head.x - traits.neck.x, traits.head.y - traits.neck.y, traits.head.z - traits.neck.z)
    let seed = { x: 0, y: traits.head.y - 0.6 * neckToHead + spec.anchor.up * length, z: traits.head.z + 0.6 * neckToHead }
    let out = spec.anchor.side
    // The behind-the-head seeds are reached from behind her, every other from in front: the nape at the head bone, the
    // base of the skull on these rigs, and the back of the head halfway from the tragion to the top.
    const facing = spec.seed === 'nape' || spec.seed === 'occiput' ? -1 : 1
    if (spec.seed === 'nape') {
      seed = { x: 0, y: traits.head.y, z: traits.head.z }
    }
    else if (spec.seed === 'occiput') {
      this.headSize ??= this.measureHead()
      if (!this.headSize)
        return false
      const scale = this.headSize.breadth / TUCK.headBreadth
      seed = { x: 0, y: this.headSize.top - TUCK.tragionTop / 2 * scale, z: traits.head.z }
    }
    else if (spec.seed === 'eye' || spec.seed === 'cheek') {
      this.headSize ??= this.measureHead()
      if (!traits.eyes || !this.headSize)
        return false
      const scale = this.headSize.breadth / TUCK.headBreadth
      out = FACE.interpupillary / 2 * scale / length
      seed = { x: 0, y: traits.eyes.y - (spec.seed === 'cheek' ? FACE.cheek * FACE.mentonSellion * scale : 0), z: traits.eyes.z }
    }
    const touch = ANCHOR.clearance * length
    // Behind the head a key must touch (`BEHIND`): where none does at the anchor, the fingertips try beside it.
    const starts = facing < 0 ? BEHIND.asides.map(offset => out + offset).filter(aside => aside >= 0) : [out]
    const backOff = facing < 0 ? BEHIND.backOff : ANCHOR.backOff
    for (const lowest of form === 'thinking-hand' ? [0, -Infinity] : [-Infinity]) {
      for (const start of starts) {
        let surface: number | null = null
        // A face narrower than the seed's side offset is touched nearer the midline.
        for (let aside = start; aside >= -1e-9 && surface === null; aside -= ANCHOR.backOffStep) {
          seed.x = traits.head.x + sigma * Math.max(0, aside) * length
          for (let z = seed.z + facing * ANCHOR.start * length; facing * (z - seed.z) > -ANCHOR.start * length; z -= facing * ANCHOR.step * length) {
            if (this.collision.distance(seed.x, seed.y, z) <= touch) {
              surface = z
              break
            }
          }
        }
        if (surface === null)
          continue
        const hand = traits.arms[side].handLength
        const radius = HAND_RADIUS * this.lengths[side].forearm
        for (let back = 0; back <= backOff + 1e-9; back += ANCHOR.backOffStep) {
          const tip = { x: seed.x, y: seed.y, z: surface + facing * back * length }
          const palm = { x: traits.head.x - tip.x, y: traits.head.y - tip.y, z: traits.head.z - tip.z }
          let best: Float64Array | null = null
          let upright = lowest
          for (let i = 0; i < WRIST_DIRECTIONS; i++) {
            // A Fibonacci sphere from its top down: the most upright hand comes first.
            const up = 1 - 2 * (i + 0.5) / WRIST_DIRECTIONS
            const around = Math.sqrt(1 - up * up)
            const turn = i * Math.PI * (3 - Math.sqrt(5))
            const direction = { x: around * Math.cos(turn), y: up, z: around * Math.sin(turn) }
            if (direction.y <= upright)
              continue
            const wrist = { x: tip.x - hand * direction.x, y: tip.y - hand * direction.y, z: tip.z - hand * direction.z }
            // The palm, to the knuckles half a hand from the wrist, clears the proxies by the hand capsule's radius; the
            // extended index beyond it is thin and ends at the fingertip.
            let clear = true
            for (let k = 0; k <= 2 && clear; k++)
              clear = this.collision.distance(wrist.x + hand * direction.x * k / 4, wrist.y + hand * direction.y * k / 4, wrist.z + hand * direction.z * k / 4) >= radius
            if (!clear)
              continue
            const key: ArmKey = { hand: [sigma * (wrist.x - shoulder.x) / length, (wrist.y - shoulder.y) / length, (wrist.z - shoulder.z) / length], swivel: spec.swivel, pron: 0, wflex: 0, wdev: 0 }
            // Behind the head the elbow goes up and out, anywhere round the shoulder-hand ray.
            const [first, last] = facing < 0 ? [-Math.PI, Math.PI - 1e-9] : [spec.swivel, ANCHOR.swivel + 1e-9]
            for (let swivel = first; swivel <= last; swivel += ANCHOR.swivelStep) {
              if (!this.solveOnce(side, { ...key, swivel }, pose, facing < 0) || !this.orientHand(side, pose, direction, palm, FINGERTIP_ROLL))
                continue
              if (this.limitMargin(side, pose) >= LIMIT_MARGIN && this.deepest(side, pose, this.restArms[side]) === null) {
                upright = direction.y
                best = pose.slice(2, 9)
                break
              }
            }
          }
          if (best) {
            pose.set(best, 2)
            return true
          }
        }
      }
    }
    return false
  }

  /**
   * Turns the hand of `pose` at the wrist (pronation, palmar flexion and deviation) so that it points along the unit
   * `direction` with the palm toward `palm`, or rolled about the direction from it in 10 degree steps, nearest first, as
   * far as `roll`; the first roll whose three angles stand 2 degrees inside their limits wins. False without one. With F
   * the forearm's frame before pronation and H the hand's (it points along its -y and its palm faces its -sigma x),
   * `BodySkeleton.arm` poses F^T H = Ry(-sigma pron) Rz(-sigma wflex) Rx(wdev), whose Y-Z-X Euler angles are solved here.
   */
  private orientHand(side: BodySide, pose: ArmPose, direction: Readonly<Vec3>, palm: Readonly<Vec3>, roll = 0): boolean {
    const sigma = side === 'left' ? 1 : -1
    const along = palm.x * direction.x + palm.y * direction.y + palm.z * direction.z
    const px = palm.x - along * direction.x
    const py = palm.y - along * direction.y
    const pz = palm.z - along * direction.z
    const n = Math.hypot(px, py, pz)
    if (n < 1e-6)
      return false
    // The palm's normal and the axis across the hand, both perpendicular to the direction.
    const [nx, ny, nz] = [px / n, py / n, pz / n]
    const [bx, by, bz] = [direction.y * nz - direction.z * ny, direction.z * nx - direction.x * nz, direction.x * ny - direction.y * nx]
    pose[6] = pose[7] = pose[8] = 0
    this.load(side, pose, pose, 0)
    const f = this.skeleton.arm(side, this.scratch).forearm
    const start = ARM_START[side]
    const pronLimit = this.traits.arms[side].twist ? JOINT_LIMITS[start + 6] : [-UNTWISTED_PRONATION, UNTWISTED_PRONATION] as const
    const limits = [pronLimit, JOINT_LIMITS[start + 7], JOINT_LIMITS[start + 8]]
    for (let step = 0; step <= Math.round(roll / HAND_ROLL_STEP) * 2; step++) {
      const turn = (step % 2 === 0 ? 1 : -1) * Math.ceil(step / 2) * HAND_ROLL_STEP
      const [cx, cy, cz] = [nx * Math.cos(turn) + bx * Math.sin(turn), ny * Math.cos(turn) + by * Math.sin(turn), nz * Math.cos(turn) + bz * Math.sin(turn)]
      // The hand frame's axes: x = -sigma palm, y = -direction, z = x cross y.
      const [xx, xy, xz] = [-sigma * cx, -sigma * cy, -sigma * cz]
      const [yx, yy, yz] = [-direction.x, -direction.y, -direction.z]
      const [zx, zy, zz] = [xy * yz - xz * yy, xz * yx - xx * yz, xx * yy - xy * yx]
      // M = F^T H, by rows of F's columns against H's columns.
      const m00 = f[0] * xx + f[3] * xy + f[6] * xz
      const m10 = f[1] * xx + f[4] * xy + f[7] * xz
      const m20 = f[2] * xx + f[5] * xy + f[8] * xz
      const m11 = f[1] * yx + f[4] * yy + f[7] * yz
      const m12 = f[1] * zx + f[4] * zy + f[7] * zz
      const angles = [-sigma * Math.atan2(-m20, m00), -sigma * Math.asin(Math.max(-1, Math.min(1, m10))), Math.atan2(-m12, m11)]
      if (angles.every((angle, k) => angle - limits[k][0] >= LIMIT_MARGIN && limits[k][1] - angle >= LIMIT_MARGIN)) {
        pose[6] = angles[0]
        pose[7] = angles[1]
        pose[8] = angles[2]
        return true
      }
    }
    return false
  }

  /**
   * The hair tuck's keys (`TUCK`), solved as a pair so that the sweep goes on from the touch. For each key, 6.3's march
   * turned to the side: the fingertip point starts 1 A out from the head bone at the tragion's height and the key's
   * depth and steps in until it is the hand capsule's radius plus 0.01 A from the nearest collider; from there it backs
   * off outward in 0.01 A steps, as far as 0.2 A, and the first step with candidates gives them (`tuckCandidates`). Of
   * all touch and sweep candidates, the pair whose largest joint change from touch to sweep is least, with the angle
   * path between them clear of the proxies, gives both keys. Pairs whose touch and sweep both have the palm facing the
   * side of the head (`TUCK_PALM_ROLL`) go first, so the hand slides back along the hair; a facing touch with a sweep
   * that cannot face would turn the palm out on the way back. The keys are solved from the rest clavicles, as the
   * clasp's are, so they are the rig's and do not depend on where the shoulders stand when the tuck is first asked for.
   */
  private tuck(side: BodySide, form: BodyArmForm, pose: ArmPose): boolean {
    const known = this.tucked.get(`${side}:${form}`)
    if (known) {
      pose.set(known, 2)
      return true
    }
    this.headSize ??= this.measureHead()
    if (!this.headSize)
      return false
    const work = pose.slice()
    work.set(this.restArms[side].subarray(0, 2))
    // The act layer rolls the head toward the hand while it holds the tuck (`TUCK_TILT`), so the keys clear that head.
    const tilted = this.rest.slice()
    const roll = (side === 'left' ? -1 : 1) * TUCK_TILT.degrees * DEG
    tilted[channelIndex('neckRoll')] += TUCK_TILT.neck * roll
    tilted[channelIndex('headRoll')] += (1 - TUCK_TILT.neck) * roll
    this.collision.prepare(tilted)
    const pair = this.tuckPair(side, work, this.headSize)
    this.collision.prepare(this.rest)
    if (!pair)
      return false
    this.tucked.set(`${side}:hair-touch`, pair.touch.slice(2, 9))
    this.tucked.set(`${side}:hair-sweep`, pair.sweep.slice(2, 9))
    pose.set((form === 'hair-sweep' ? pair.sweep : pair.touch).subarray(2, 9), 2)
    return true
  }

  /** The tuck's touch and sweep keys from `work`, the rest arm's clavicles and hand (`tuck`); null without a pair. */
  private tuckPair(side: BodySide, work: ArmPose, head: { readonly top: number, readonly breadth: number }): { readonly touch: ArmPose, readonly sweep: ArmPose } | null {
    const touches = this.tuckCandidates(side, 'hair-touch', work, head)
    const sweeps = touches.length ? this.tuckCandidates(side, 'hair-sweep', work, head) : []
    const pairs: { readonly touch: ArmPose, readonly sweep: ArmPose, readonly change: number, readonly facing: boolean }[] = []
    for (const touch of touches) {
      for (const sweep of sweeps) {
        let change = 0
        for (let j = 2; j <= 8; j++)
          change = Math.max(change, Math.abs(sweep.pose[j] - touch.pose[j]))
        pairs.push({ touch: touch.pose, sweep: sweep.pose, change, facing: touch.facing && sweep.facing })
      }
    }
    pairs.sort((a, b) => a.change - b.change)
    // The arm swings a little past the sweep as it lands, so a sweep with twice the key's headroom goes first. Next,
    // a pair whose way in and out hides the palm from the viewer (`TUCK_PALM_OUT`); ranked above the headroom, it let
    // one rig's arm overshoot into the head.
    const via = work.slice()
    for (const facing of [true, false]) {
      for (const headroom of [2 * KEY_HEADROOM, KEY_HEADROOM]) {
        for (const hidden of [true, false]) {
          const pair = pairs.find(pair => pair.facing === facing && this.deepest(side, pair.sweep, pair.touch, headroom) === null && (!hidden || this.palmOut(side, pair.touch, pair.sweep, via) <= TUCK_PALM_OUT))
          if (pair)
            return pair
        }
      }
    }
    return null
  }

  /**
   * The largest forward share of the palm's normal on the paths the performer moves the hand along: in from the via of
   * `touch` to it, and home from `sweep` to the sweep's own via, each via taken from the rest arm (`tuckVia`, written
   * into `via`), or straight between the key and the rest arm where its via is refused. 1 when the palm faces the
   * viewer square on.
   */
  palmOut(side: BodySide, touch: ArmPose, sweep: ArmPose, via: ArmPose): number {
    const rest = this.restArms[side]
    const sigma = side === 'left' ? 1 : -1
    let out = -1
    for (const key of [touch, sweep]) {
      // The way home runs from the sweep to its via backward; the samples are the same.
      const from = this.tuckVia(side, rest, key, via) ? via : rest
      for (let sample = 0; sample <= PATH_SAMPLES; sample++) {
        this.load(side, from, key, sample / PATH_SAMPLES)
        // The palm faces the hand frame's -sigma x; the body faces +z.
        out = Math.max(out, -sigma * this.skeleton.arm(side, this.scratch).hand[6])
      }
    }
    return out
  }

  /**
   * The candidate keys of one tuck key at the first back-off step that has any, and for the sweep at every step from
   * there to the first one with a facing candidate, or the first step's alone when none has: a sweep reached a little
   * off the hair with the palm along it beats one on the hair that turns the palm out. At each step the wrist goes a hand
   * length from the fingertips in each of `WRIST_DIRECTIONS` directions, and the elbow swings out from the form's
   * swivel to 80 degrees (`bentHand`). A candidate has every joint 2 degrees inside its limit, the hand from wrist to
   * fingertips clear of the proxies by its capsule's radius, and the pose clear of them with the settling headroom, the
   * touch's angle path from the rest arm too; each wrist direction gives its swivel with the most limit margin.
   */
  private tuckCandidates(side: BodySide, form: BodyArmForm, pose: ArmPose, head: { readonly top: number, readonly breadth: number }): { readonly pose: ArmPose, readonly facing: boolean }[] {
    const spec = ARM_FORMS[form]
    const { traits } = this
    const length = this.lengths[side].upper + this.lengths[side].forearm
    const sigma = side === 'left' ? 1 : -1
    const scale = head.breadth / TUCK.headBreadth
    const y = head.top - TUCK.tragionTop * scale
    const z = traits.head.z - (spec.sweep ?? 0) * TUCK.earBreadth * scale
    const radius = HAND_RADIUS * this.lengths[side].forearm
    const reach = radius + ANCHOR.clearance * length
    let surface: number | null = null
    for (let x = traits.head.x + sigma * ANCHOR.start * length; sigma * (x - traits.head.x) > 0; x -= sigma * ANCHOR.step * length) {
      if (this.collision.distance(x, y, z) <= reach) {
        surface = x
        break
      }
    }
    if (surface === null)
      return []
    const from = spec.after ? null : this.restArms[side]
    const hand = traits.arms[side].handLength
    const candidates: { readonly pose: ArmPose, readonly facing: boolean }[] = []
    let first: number | null = null
    for (let out = 0; out <= ANCHOR.backOff + 1e-9; out += ANCHOR.backOffStep) {
      const tip = { x: surface + sigma * out * length, y, z }
      for (let i = 0; i < WRIST_DIRECTIONS; i++) {
        // A Fibonacci sphere: evenly spread directions from the fingertips to the wrist.
        const up = 1 - 2 * (i + 0.5) / WRIST_DIRECTIONS
        const around = Math.sqrt(1 - up * up)
        const turn = i * Math.PI * (3 - Math.sqrt(5))
        const wrist = { x: tip.x + sigma * hand * around * Math.cos(turn), y: tip.y + hand * up, z: tip.z + hand * around * Math.sin(turn) }
        let clear = true
        for (let k = 0; k < 4 && clear; k++)
          clear = this.collision.distance(wrist.x + (tip.x - wrist.x) * k / 4, wrist.y + (tip.y - wrist.y) * k / 4, wrist.z + (tip.z - wrist.z) * k / 4) >= radius
        if (!clear)
          continue
        let best: { pose: ArmPose, facing: boolean } | null = null
        let margin = LIMIT_MARGIN
        for (let swivel = spec.swivel; swivel <= ANCHOR.swivel + 1e-9; swivel += ANCHOR.swivelStep) {
          const turned = this.bentHand(side, { wrist, tip, swivel }, pose)
          if (!turned || (best?.facing && turned !== 'facing'))
            continue
          const inside = this.limitMargin(side, pose)
          const facing = turned === 'facing'
          if ((inside >= margin || (facing && !best?.facing)) && inside >= LIMIT_MARGIN && this.deepest(side, pose, from, KEY_HEADROOM) === null) {
            margin = inside
            best = { pose: pose.slice(), facing }
          }
        }
        if (best)
          candidates.push(best)
      }
      first ??= candidates.length || null
      if (first !== null && (!spec.after || candidates.some(candidate => candidate.facing)))
        return candidates
    }
    return candidates.slice(0, first ?? 0)
  }

  /**
   * Solves the arm to `wrist` with the elbow at `swivel`, and turns the hand at the wrist so that a hand length along it
   * ends at `tip` with the palm toward the head (Moore 1985: the palm runs along the hair). 'facing' when all three
   * wrist angles turn the palm to face the side of the head within `TUCK_PALM_ROLL` (`orientHand`); otherwise 'bent'
   * when pronation turns the wrist's flexion plane onto the fingertips and flexion (3f's positive `wflex` is palmar) bends
   * the hand into it, of the two ways the one whose palm faces the head bone's midline, with no deviation. False outside
   * the limits.
   */
  private bentHand(side: BodySide, target: { readonly wrist: Readonly<Vec3>, readonly tip: Readonly<Vec3>, readonly swivel: number }, pose: ArmPose): 'facing' | 'bent' | false {
    const { wrist, tip, swivel } = target
    const length = this.lengths[side].upper + this.lengths[side].forearm
    const sigma = side === 'left' ? 1 : -1
    const shoulder = this.skeleton.arm(side, this.rest).shoulder
    const key: ArmKey = { hand: [sigma * (wrist.x - shoulder.x) / length, (wrist.y - shoulder.y) / length, (wrist.z - shoulder.z) / length], swivel, pron: 0, wflex: 0, wdev: 0 }
    if (!this.solveOnce(side, key, pose))
      return false
    this.load(side, pose, pose, 0)
    // The hand's direction in the unpronated forearm frame (row-major rotation, so the frame's axes are its columns;
    // the forearm points along -y), then `Ry(-sigma pron) Rz(-sigma wflex)` of the skeleton's hand frame applied to -y
    // solved for the two angles.
    const f = this.skeleton.arm(side, this.scratch).forearm
    const span = Math.hypot(tip.x - wrist.x, tip.y - wrist.y, tip.z - wrist.z)
    const [hx, hy, hz] = [(tip.x - wrist.x) / span, (tip.y - wrist.y) / span, (tip.z - wrist.z) / span]
    const lx = f[0] * hx + f[3] * hy + f[6] * hz
    const ly = f[1] * hx + f[4] * hy + f[7] * hz
    const lz = f[2] * hx + f[5] * hy + f[8] * hz
    const bend = Math.acos(Math.max(-1, Math.min(1, -ly)))
    const turn = Math.atan2(-lz, lx)
    const reached = this.traits.arms[side].handLength
    // The palm faces the side of the head, so the sweep slides back along it instead of turning toward the head bone.
    const inward = { x: this.traits.head.x - tip.x, y: 0, z: 0 }
    if (this.orientHand(side, pose, { x: hx, y: hy, z: hz }, inward, TUCK_PALM_ROLL)) {
      this.load(side, pose, pose, 0)
      const h = this.skeleton.arm(side, this.scratch).hand
      if (Math.hypot(h[9] - reached * h[1] - tip.x, h[10] - reached * h[4] - tip.y, h[11] - reached * h[7] - tip.z) <= ANCHOR.clearance * length)
        return 'facing'
    }
    const start = ARM_START[side]
    const pronLimit = this.traits.arms[side].twist ? JOINT_LIMITS[start + 6] : [-UNTWISTED_PRONATION, UNTWISTED_PRONATION] as const
    for (const [a, b] of [[turn, bend], [turn > 0 ? turn - Math.PI : turn + Math.PI, -bend]] as const) {
      const pron = -sigma * a
      const wflex = -sigma * b
      if (pron < pronLimit[0] || pron > pronLimit[1] || wflex < JOINT_LIMITS[start + 7][0] || wflex > JOINT_LIMITS[start + 7][1])
        continue
      pose[6] = pron
      pose[7] = wflex
      pose[8] = 0
      this.load(side, pose, pose, 0)
      const h = this.skeleton.arm(side, this.scratch).hand
      // Palmar flexion turns the fingers toward the palm, which faces the hand frame's -sigma x.
      const palm = -sigma * h[0] * (this.traits.head.x - tip.x)
      const miss = Math.hypot(h[9] - reached * h[1] - tip.x, h[10] - reached * h[4] - tip.y, h[11] - reached * h[7] - tip.z)
      if (palm > 0 && miss <= ANCHOR.clearance * length)
        return 'bent'
    }
    return false
  }

  /** The head proxies' top over the head bone and their widest span across it at the head bone's depth; null without one. */
  private measureHead(): { readonly top: number, readonly breadth: number } | null {
    const { head } = this.traits
    const length = this.lengths.left.upper + this.lengths.left.forearm
    let top: number | null = null
    for (let y = head.y + length; y > head.y; y -= 0.002 * length) {
      if (this.collision.distance(head.x, y, head.z) <= 0) {
        top = y
        break
      }
    }
    if (top === null)
      return null
    let breadth = 0
    for (let y = head.y; y < top; y += 0.01 * length) {
      for (const sigma of [1, -1]) {
        for (let x = head.x + sigma * length; sigma * (x - head.x) > 0; x -= sigma * ANCHOR.step * length) {
          if (this.collision.distance(x, y, head.z) <= 0) {
            breadth = Math.max(breadth, 2 * Math.abs(x - head.x))
            break
          }
        }
      }
    }
    return breadth > 0 ? { top, breadth } : null
  }

  /**
   * Solves `key` into `pose`'s arm angles (clavicle and fingers untouched), resolving contacts until the pose and the
   * angle path from `from` clear the proxies, the pose by `headroom` more (`KEY_HEADROOM` for a key the arm settles
   * on): a forearm or hand contact pushes the hand outward along the proxy's normal; an upper-arm contact swings the
   * elbow out instead, as the arm forms reach past the body, because pushing the hand barely moves the upper arm off
   * the trunk (a downward chop's elbow hangs into the side). False when no clear, reachable, in-limit key exists.
   */
  solve(side: BodySide, key: ArmKey, pose: ArmPose, from: ArmPose | null = null, headroom = 0): boolean {
    const hand: [number, number, number] = [key.hand[0], key.hand[1], key.hand[2]]
    const sigma = side === 'left' ? 1 : -1
    let swivel = key.swivel
    for (let step = 0; step <= PUSH_STEPS; step++) {
      if (!this.solveOnce(side, { ...key, hand, swivel }, pose))
        return false
      const contact = this.deepest(side, pose, from, headroom)
      if (!contact)
        return true
      if (!contact.forearm && swivel + ANCHOR.swivelStep <= ANCHOR.swivel + 1e-9) {
        swivel += ANCHOR.swivelStep
        continue
      }
      // 6.3: push the hand along the proxy's outward normal at the deepest sample, in the key's [out, up, forward].
      hand[0] += PUSH_STEP * sigma * contact.nx
      hand[1] += PUSH_STEP * contact.ny
      hand[2] += PUSH_STEP * contact.nz
    }
    return false
  }

  /**
   * Solves `key` into `pose` as a key the arm holds, a ready key or a stroke's end, with the angle path from `from`
   * clear: with a settled key's headroom (`KEY_HEADROOM`) where one clears, otherwise to the margin, so a unit still
   * starts where the body leaves no headroom (Ellen's low ready keys sit between her skirt colliders below energy 0.85).
   * With `way`, the angle path from `way.from`, where the hand is, to the key must also clear the margin, and the
   * headroom too when `way.headroom`: the followers lag their plan, so a hand already up leaves the path it was cleared
   * on. False, with `pose` unchanged, when neither clears.
   */
  place(side: BodySide, key: ArmKey, pose: ArmPose, from: ArmPose, way?: { readonly from: ArmPose, readonly headroom: boolean }): boolean {
    const start = pose.slice()
    for (const headroom of [KEY_HEADROOM, 0]) {
      pose.set(start)
      if (this.solve(side, key, pose, from, headroom) && (!way || this.pathDepth(side, way.from, pose, way.headroom ? KEY_HEADROOM : 0) === 0))
        return true
    }
    pose.set(start)
    return false
  }

  /** Whether the angle path from `from` to `to` keeps a settled key's headroom (`KEY_HEADROOM`) all the way. */
  keepsHeadroom(side: BodySide, from: ArmPose, to: ArmPose): boolean {
    return this.pathDepth(side, from, to, KEY_HEADROOM) === 0
  }

  /**
   * Moves `pose`'s arm (flex to elbow) out of the proxies of the body as `channels` pose it now, by the corrector's own
   * projection (architecture 6.2). Keys are cleared against the rest trunk; an arm coming home must clear the trunk it
   * comes home to. Home is a key the arm settles on, so it keeps `KEY_HEADROOM` from that body, as the rest hang keeps
   * it from the rest trunk. Cleared to the margin only, a home that the stance hip of a weight shift rolled into (the
   * retraction's own shift often brings it) left the arm no room to settle: it crossed the margin while it arrived, and
   * the corrector kicked it at 20 to 50 degrees a second (Ellen's fixture, a cut stroke; Chisa, speak seed 3).
   */
  clearOfBody(side: BodySide, pose: ArmPose, channels: ArrayLike<number>): void {
    const start = ARM_START[side]
    for (let c = 0; c < this.liveChannels.length; c++)
      this.liveChannels[c] = channels[c]
    for (let j = 2; j < 26; j++)
      this.liveChannels[start + j] = pose[j]
    this.live.prepare(this.liveChannels)
    this.live.project(side, this.liveChannels, 0, KEY_HEADROOM)
    for (let j = 2; j <= 5; j++)
      pose[j] = this.liveChannels[start + j]
  }

  /**
   * Writes into `via` where the hair tuck's reach passes between `rest`, the arm where the reach starts, and `key`, a
   * tuck key (`TUCK_VIA`), the hand straight along the forearm with its palm toward the head's side where the wrist
   * turns it there; false when either leg's angle path goes deeper into the proxies than `rest` stands, so the reach
   * goes straight. A hanging arm may start a little inside the margin, and the margin's own depth is no reason to
   * swing the hand out.
   */
  tuckVia(side: BodySide, rest: ArmPose, key: ArmPose, via: ArmPose): boolean {
    const shares = [TUCK_VIA.flex, TUCK_VIA.abduct, TUCK_VIA.twist, TUCK_VIA.elbow]
    for (let j = 0; j < 26; j++)
      via[j] = rest[j] + (j >= 2 && j <= 5 ? shares[j - 2] : TUCK_VIA.hand) * (key[j] - rest[j])
    const blend = via.slice(6, 9)
    via[6] = via[7] = via[8] = 0
    this.load(side, via, via, 0)
    const { forearm, hand } = this.skeleton.arm(side, this.scratch)
    if (!this.orientHand(side, via, { x: -forearm[1], y: -forearm[4], z: -forearm[7] }, { x: this.traits.head.x - hand[9], y: 0, z: 0 }, TUCK_VIA.roll))
      via.set(blend, 6)
    const start = this.pathDepth(side, rest, rest)
    return this.pathDepth(side, rest, via) <= start && this.pathDepth(side, via, key) <= start
  }

  /**
   * The key `form`, held at `held` on `side`, settles to while she speaks (`ARM_FORMS[form].settle`), written into
   * `pose`. The held wrist moves `down` lower on the body and `in` toward it, the elbow hangs as low as the joint limits
   * let it (the swivel from 0 in `SETTLE_SWIVEL_STEP` steps up to the form's own), and the wrist flexes `wflex` more.
   * The solve pushes the hand back out to the body's surface and swings the elbow out only until the arm clears the
   * trunk along the whole way from `held`, and the key itself with `KEY_HEADROOM`; the gesture layer checks its blended
   * path with headroom again before it moves. The largest `down` that clears with the wrist still at least half of it
   * lower wins: on a chested rig the push can lift the hand over the bust instead. False for a form that does not
   * settle, or where no `down` clears, and the hand stays where it is held.
   */
  settledKey(side: BodySide, form: BodyArmForm, held: ArmPose, pose: ArmPose): boolean {
    const spec = ARM_FORMS[form]
    const settle = spec.settle
    if (!settle)
      return false
    const [x, y, z] = this.wrist(side, held)
    const out = (side === 'left' ? 1 : -1) * x
    pose.set(held)
    for (const down of settle.down) {
      for (let swivel = 0; swivel <= spec.swivel + 1e-9; swivel += SETTLE_SWIVEL_STEP) {
        if (this.solve(side, { hand: [out, y - down, z - settle.in], swivel, pron: spec.pron, wflex: spec.wflex + settle.wflex, wdev: 0 }, pose, held, KEY_HEADROOM) && this.wrist(side, pose)[1] <= y - 0.5 * down)
          return true
      }
    }
    return false
  }

  /** Largest proxy depth along the angle path from `from` to `to`, the margin and `headroom` included, sampled at 11 points. */
  pathDepth(side: BodySide, from: ArmPose, to: ArmPose, headroom = 0): number {
    let depth = 0
    for (let sample = 0; sample <= PATH_SAMPLES; sample++) {
      this.load(side, from, to, sample / PATH_SAMPLES)
      depth = Math.max(depth, this.collision.measure(side, this.scratch, headroom).depth)
    }
    return depth
  }

  /** Wrist of `pose` from the shoulder joint, arm lengths `[x, y, z]` in the chest frame, rest trunk. */
  wrist(side: BodySide, pose: ArmPose): [number, number, number] {
    this.load(side, pose, pose, 0)
    const arm = this.skeleton.arm(side, this.scratch)
    const length = this.lengths[side].upper + this.lengths[side].forearm
    return [(arm.wrist.x - arm.shoulder.x) / length, (arm.wrist.y - arm.shoulder.y) / length, (arm.wrist.z - arm.shoulder.z) / length]
  }

  private solveOnce(side: BodySide, key: ArmKey, pose: ArmPose, overhead = false): boolean {
    const primary = solveArmKey(key, { side, upperLength: this.lengths[side].upper, forearmLength: this.lengths[side].forearm })
    const solution = overhead && primary && !this.withinLimits(side, primary) ? otherShoulderBranch(primary, side) : primary
    if (!solution)
      return false
    pose[2] = solution.flex
    pose[3] = solution.abduct
    pose[4] = solution.twist
    pose[5] = solution.elbow
    pose[6] = this.traits.arms[side].twist ? solution.pron : Math.max(-UNTWISTED_PRONATION, Math.min(UNTWISTED_PRONATION, solution.pron))
    pose[7] = solution.wflex
    pose[8] = solution.wdev
    const start = ARM_START[side]
    for (let j = 2; j <= 8; j++) {
      const [min, max] = JOINT_LIMITS[start + j]
      if (pose[j] < min || pose[j] > max)
        return false
    }
    return true
  }

  /** Whether the shoulder and elbow angles of `angles` stand inside their limits. */
  private withinLimits(side: BodySide, angles: ArmAngles): boolean {
    const start = ARM_START[side]
    return [angles.flex, angles.abduct, angles.twist, angles.elbow].every((value, i) => value >= JOINT_LIMITS[start + 2 + i][0] && value <= JOINT_LIMITS[start + 2 + i][1])
  }

  /** The smallest distance, radians, of the arm joints (flex to wrist deviation) of `pose` from their limits. */
  private limitMargin(side: BodySide, pose: ArmPose): number {
    let margin = Infinity
    for (let j = 2; j <= 8; j++) {
      const [min, max] = JOINT_LIMITS[ARM_START[side] + j]
      margin = Math.min(margin, pose[j] - min, max - pose[j])
    }
    return margin
  }

  /**
   * The outward normal at the deepest contact of `pose` or of the path to it from `from`, and whether that sample is on
   * the forearm and hand, or null when all is clear.
   */
  private deepest(side: BodySide, pose: ArmPose, from: ArmPose | null, headroom = 0): { nx: number, ny: number, nz: number, forearm: boolean } | null {
    let best: { depth: number, nx: number, ny: number, nz: number, forearm: boolean } | null = null
    for (let sample = from ? 0 : PATH_SAMPLES; sample <= PATH_SAMPLES; sample++) {
      this.load(side, from ?? pose, pose, sample / PATH_SAMPLES)
      const d = this.collision.measure(side, this.scratch, sample === PATH_SAMPLES ? headroom : 0)
      if (d.depth > 0 && (!best || d.depth > best.depth))
        best = { depth: d.depth, nx: d.nx, ny: d.ny, nz: d.nz, forearm: d.forearm }
    }
    return best
  }

  private load(side: BodySide, from: ArmPose, to: ArmPose, fraction: number): void {
    const start = ARM_START[side]
    this.scratch.set(this.rest)
    for (let j = 0; j < 26; j++)
      this.scratch[start + j] = from[j] + (to[j] - from[j]) * fraction
  }
}

const reaches = new WeakMap<BodyRigTraits, Map<string, BodyReach>>()

/**
 * The reach of `traits` fitted to `rest`, made once per rig and rest pose: the clasp's and the hair tuck's key searches
 * take up to a third of a second on a rig that refuses them, so a performer made again for the same rig, as a reset of
 * the stage makes it, does not search again, while another seed's rest does.
 */
export function bodyReach(traits: BodyRigTraits, rest: Float32Array): BodyReach {
  let byRest = reaches.get(traits)
  if (!byRest) {
    byRest = new Map()
    reaches.set(traits, byRest)
  }
  const key = rest.join(',')
  let reach = byRest.get(key)
  if (!reach) {
    reach = new BodyReach(traits, rest)
    byRest.set(key, reach)
  }
  return reach
}
