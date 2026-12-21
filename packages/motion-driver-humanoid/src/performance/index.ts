import type { Vec3 } from '../types'
import type { BodyCapabilities, BodyCollider, BodyPerformanceFrame, BodyPerformanceInput, BodyRigTraits } from './contracts'
import type { PerformanceContext, PerformanceLayer } from './stack'

import { createLagChain } from '../dynamics'
import { createTurnPlanner } from '../look-at'
import { BodyArms } from './arms'
import { BodyBreath } from './breath'
import { ARM_START, BODY_CHANNELS, BODY_TICK, channelIndex, DEG, limitChannel, NECK_HEAD_SPLIT, ONE_BONE_TRUNK_SHARE, SIDES } from './channels'
import { BodyCollision, easeBackSwing, guardBody } from './collision'
import { BodyRigError } from './contracts'
import { BodyGaze } from './gaze'
import { followerInverse } from './gesture-arms'
import { BodyPosture } from './posture'
import { bodyReach } from './reach'
import { BodySkeleton } from './skeleton'
import { NEUTRAL_K, PerformanceStack } from './stack'

export type { ActPhase, ActPose, ActScript } from './act-scripts'
export { ACT_SCRIPTS } from './act-scripts'
export type { ArmAngles, ArmKey, ArmKeyRig } from './arm-key'
export { solveArmKey } from './arm-key'
export type { ArmRestPose } from './arms'
export { ARM_NOISE_DEGREES, DEFAULT_ARM_REST_POSE } from './arms'
export type { BodyChannel, BodySide } from './channels'
export { BODY_CHANNELS, BODY_TICK, channelGroup, channelIndex, HIPS_ROLL_FREE, JOINT_LIMITS, limitChannel, PELVIS_SIDE_FREE } from './channels'
export { BodyColliders, BodyCollision, colliderDistance, fitBody, proxyColliders } from './collision'
export { BodyRigError } from './contracts'
export type * from './contracts'
export type { BodyEmotionSpec } from './emotions'
export { BODY_EMOTIONS } from './emotions'
export { writeGaitChannels, writeWalkHand } from './gait-channels'
export type { GestureFormSpec, SpeechGestureForm } from './gesture-forms'
export { ARM_FORMS, GESTURE_FORMS, writeArmFormHand } from './gesture-forms'
export type { GestureLayerOptions } from './gestures'
export { createGestureLayers } from './gestures'
export type { HandStyle, RestKind } from './hand-life'
export { HAND_FIT, HAND_STYLES, REST_KINDS } from './hand-life'
export type { DigitCurl, HandShape, HandShapeSpec } from './hand-shapes'
export { addHandShape, blendHand, HAND_SHAPES, writeHandShape } from './hand-shapes'
export type { PerformanceLayerOptions } from './layers'
export { createPerformanceLayers } from './layers'
export { DRIFT_SLOW_SHARE, STAND_FIT } from './posture'
export type { ArmPose } from './reach'
export { BodyReach, bodyReach } from './reach'
export type { BodyTransform } from './skeleton'
export { BodySkeleton, spineControls, spineWeights } from './skeleton'
export type { LayerOutput, MergedPerformancePlan, PerformanceContext, PerformanceLayer, PerformanceModulation, PerformancePlan } from './stack'
export type { TalkForm } from './talk-head'
export { TALK_FORM, TALK_HEAD_AXES, TALK_HEAD_BANDS, TALK_HEAD_FIT, TALK_HEAD_VIGOUR, TalkHead } from './talk-head'
export type { TalkTrunkBand, TalkTrunkFit } from './talk-trunk'
export { TALK_TRUNK_AXIS_BANDS, TALK_TRUNK_BANDS, TALK_TRUNK_FIT, TALK_TRUNK_SPLIT, TalkTrunk } from './talk-trunk'

export interface BodyPerformerOptions {
  readonly traits: BodyRigTraits
  readonly seed: number
  /** Performer owns these instances and calls reset on construction and reset. */
  readonly layers?: readonly PerformanceLayer[]
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] }
type MutableFrame = Mutable<Omit<BodyPerformanceFrame, 'pelvis' | 'gaze' | 'eyes' | 'startle' | 'diagnostics'>> & {
  pelvis: Vec3
  startle: { seq: number, strength: number }
  gaze: { yaw: number, pitch: number }
  eyes: { yaw: number, pitch: number, aimYaw: number, aimPitch: number }
  diagnostics: Mutable<BodyPerformanceFrame['diagnostics']>
}

/**
 * Share of the trunk's unintended yaw, pitch and roll the head cancels. Head stabilisation below 1 Hz is incomplete;
 * roll and pitch have a gravity reference and hold better than yaw, and the eyes absorb the rest.
 */
const STEADY_GAIN = [0.5, 0.6, 0.6] as const
/** Vestibulo- and cervico-collic reflex latency, seconds. */
const STEADY_LAG = 0.08
/**
 * How far a turn's square-up leans her onto the foot that stepped last: enough to free the other foot visibly, short of
 * a full shift, which carries the hips past the stance foot's reach while the other foot is in the air.
 */
const SQUARE_UP_SUPPORT = 0.7
/**
 * How near the viewer a held gaze goal counts as looking at her, radians: within the eyes' reach of the facing a home
 * turn leaves (Natural's glances at the viewer land within a few degrees), and inside the 15 degree glances the gaze
 * scenario takes aside.
 */
const VIEWER_GOAL = 8 * DEG
/** The trunk channels another writer may show (`BodyPerformanceInput.trunk`): hips, spine, neck and head. */
const TRUNK_FIRST = channelIndex('hipsYaw')
const TRUNK_LAST = channelIndex('headRoll')
/** A held gaze's eye residue. */
const HELD_MICRO = Object.freeze({ yaw: 0, pitch: 0 })
const GAIT_SHAPED_CHANNELS: ReadonlySet<number> = new Set(SIDES.flatMap(side => [channelIndex(`${side}Abduct`), channelIndex(`${side}Flex`)]))

/**
 * The arm channels the gait swings, each with its index in its side's arm block. The gait already times each joint (the
 * upper arm behind the shoulder girdle, the elbow behind the upper arm), and a relaxed follower driven at the stride
 * rate, which is near its own resonance, lags a further third to half of a stride. That lag put each arm forward with
 * the leg of its own side (measured on the walk scenario, 2026-11-23: upper arm and same-side ankle peaked together).
 * So the swing reaches the followers through their inverse, as a gesture's planned motion does: the followed arm keeps
 * the gait's timing, and the wrist and fingers still trail it.
 */
/** The arm block index of the abduction channel: the gait's value there is a floor on the arm's hang, not an offset. */
const ABDUCT_JOINT = 3
/**
 * How far a walking arm opens beyond its rest hang at least, radians. The rest hang clears the rig's bodies while she
 * stands; a walk sways and lists the hips into the arm and keeps a soft skin around every body, and without this room
 * the arm rode the skin on rigs with a tail, wings or a flared skirt (18 velocity steps a minute on one, 2026-11-23).
 * A clearance probed per rig against the skin asked for up to 10 degrees and held the arms wider still. Once the body
 * proxies were fitted to the rest hang, 6 degrees held walking arms 18 to 25 degrees out on ten rigs against 12 to 15 in
 * walking adults; at 1.5 the same ten rigs walk 40 s with no collision, hold or pop (2026-11-24).
 */
const GAIT_ARM_CLEARANCE = 1.5 * DEG
/** The arm block index of the flexion channel, and the gait's constant in it: the back swing is what falls below it. */
const FLEX_JOINT = 2
const GAIT_FLEX_REST = 2 * DEG
const GAIT_ARM_CHANNELS: readonly (readonly [channel: number, joint: number, side: (typeof SIDES)[number]])[] = SIDES.flatMap(side =>
  (['ClavElev', 'ClavProt', 'Flex', 'Abduct', 'Twist', 'Elbow', 'Pron'] as const).map((joint) => {
    const channel = channelIndex(`${side}${joint}`)
    return [channel, channel - ARM_START[side], side] as const
  }),
)
/**
 * The arm block indices of the swung joints whose gait swing also skips its cascade link (`BodyArms.cascade`): the
 * elbow. The gait times the elbow behind the upper arm (`WALK_ARM_FIT.elbowLag` in the locomotion module) and the upper
 * arm has no link, so the elbow's link put the forearm a further 45 ms behind (Ellen walk, 2026-12-04). The other swung
 * joints keep their links, with which their timing was tuned; skipping theirs too moved the forearm's lag by 1 ms.
 */
const GAIT_UNLINKED_JOINTS: ReadonlySet<number> = new Set([5])
/** The arm block index of the elbow channel. */
const ELBOW_JOINT = 5

/** The most projections `clearArms` gives one drawn arm: up to 12 steps of at most 6 degrees. */
const CLEAR_PASSES = 4

/** Pure state owner. Each step advances exactly one tick; the host owns accumulation/interpolation. */
class BodyPerformer {
  private state
  private context: Mutable<PerformanceContext> | null = null
  private mapped: Mutable<BodyPerformanceInput> | null = null
  private readonly plannedPosture: Mutable<BodyPerformanceInput['posture']> = { amplitude: 0, shiftRate: 0, support: null }
  private readonly turnInput = { targetYaw: 0, facingYaw: 0, allowTurn: false, home: false }
  /** The saccade count a held gaze keeps (`PerformancePlan.holdGaze`); null while the gaze is free to move. */
  private heldSaccade: number | null = null
  /** The foot the turn planner had her stand on at the last tick (`TurnFrame.stance`), as a support. */
  private turnSupport: number | null = null
  /** The performer's own trunk channels while the corrector clears the arms against a trunk another writer shows. */
  private readonly ownTrunk = new Float32Array(TRUNK_LAST - TRUNK_FIRST + 1)

  constructor(private readonly options: BodyPerformerOptions) {
    const { traits } = options
    if (!Number.isFinite(traits.legLength) || traits.legLength <= 0)
      throw new BodyRigError('legLength')
    if (traits.spineChain.length < 1 || traits.spineChain.length > 4)
      throw new BodyRigError('spineChain')
    for (const side of SIDES) {
      const arm = traits.arms[side]
      if (!(Math.hypot(arm.upperArm.x, arm.upperArm.y, arm.upperArm.z) > 0) || !(Math.hypot(arm.forearm.x, arm.forearm.y, arm.forearm.z) > 0))
        throw new BodyRigError(`${side} arm lengths`)
      if (arm.parentLink !== undefined && (!Number.isInteger(arm.parentLink) || !(arm.parentLink >= 0) || !(arm.parentLink < traits.spineChain.length)))
        throw new BodyRigError(`${side} arm parentLink`)
    }
    this.state = this.createState()
  }

  private createState() {
    const { traits, seed } = this.options
    const arms = new BodyArms(traits, seed)
    const rest = arms.rest.slice()
    for (let c = 0; c < rest.length; c++)
      rest[c] = limitChannel(c, rest[c])
    this.degrade(rest)
    const reach = bodyReach(traits, rest)
    const collision = new BodyCollision(traits, rest, guardBody(traits, rest, reach.body))
    const fingered = traits.arms.left.fingers !== 'none' && traits.arms.right.fingers !== 'none'
    const fullHands = traits.arms.left.fingers === 'full' && traits.arms.right.fingers === 'full'
    const capabilities: BodyCapabilities = {
      ...collision.capabilities,
      get clasp() { return reach.reaches('clasp') },
      // 4e act 8 requires head clearance: the tuck's own keys, clear of the proxies at the side of the head, are it.
      get hairTouch() { return reach.reaches('hair-sweep') },
      // Architecture 7.2 removes 4e act 5 from selection on a rig without finger bones: the hand shows nothing to look at.
      get handInspect() { return traits.arms.left.fingers !== 'none' && traits.arms.right.fingers !== 'none' && reach.reaches('nail-curl') && reach.reaches('nail-flat') },
      // The self-touch acts touch with the fingers, so a rig without finger bones does not perform them; the lip tap,
      // the drum and the nape scratch play in the finger joints themselves, so they need every finger bone of both hands.
      selfTouch: {
        get 'eye-rub'() { return fingered && reach.reaches('eye-rub') },
        get 'cheek-scratch'() { return fingered && reach.reaches('cheek-scratch') },
        get 'lip-tap'() { return fullHands && reach.reaches('lip-tap') },
        get 'thigh-drum'() { return fullHands && reach.reaches('thigh-drum') },
        get 'nape-scratch'() { return fullHands && reach.reaches('nape-scratch') },
        get 'head-rub'() { return fingered && reach.reaches('head-rub') },
      },
      // The hands-together acts hold their two-hand key; the rub and the wring play in the elbows and forearms, and the
      // twiddle in the thumbs, so it needs every finger bone.
      hands: {
        get 'hand-rub'() { return reach.reaches('clasp') },
        get 'hand-wring'() { return reach.reaches('clasp') },
        get 'thumb-twiddle'() { return fullHands && reach.reaches('clasp') },
        get 'clap'() { return reach.reaches('clap') },
        get 'push-stretch'() { return reach.reaches('push-stretch') },
        get 'clasp-hold'() { return reach.reaches('clasp') },
        get 'hands-on-hips'() { return reach.reaches('hip') },
        get 'hands-behind'() { return reach.reaches('back-hold') },
      },
      get wristGlance() { return reach.reaches('wrist-glance') },
    }
    const stack = new PerformanceStack(this.options.layers ?? [])
    const frame: MutableFrame = {
      tick: 0,
      channels: rest.slice(),
      pelvis: { x: 0, y: 0, z: 0 },
      support: 0,
      gaze: { yaw: 0, pitch: 0 },
      eyes: { yaw: 0, pitch: 0, aimYaw: 0, aimPitch: 0 },
      facingYaw: 0,
      turning: false,
      turnStarted: false,
      turnSteps: [],
      footSteps: [],
      startle: { seq: 0, strength: 0 },
      lidClose: 0,
      mouthOpen: 0,
      act: null,
      capabilities,
      diagnostics: {
        shiftTarget: 0,
        dwell: 0,
        speechLift: 0,
        inhales: 0,
        gazeShifts: 0,
        blinks: 0,
        correction: collision.correction,
        penetration: collision.penetration,
        headPenetration: collision.headPenetration,
        collisions: collision.collisions,
        corrector: collision.corrector,
        gesture: stack.gesture,
        cue: stack.cue,
        emotion: stack.emotion,
        reaction: stack.reaction,
      },
    }
    for (const layer of this.options.layers ?? [])
      layer.reset()
    return {
      arms,
      rest,
      reach,
      collision,
      frame,
      posture: new BodyPosture(traits, seed),
      breath: new BodyBreath(),
      gaze: new BodyGaze(seed),
      stack,
      skeleton: new BodySkeleton(traits),
      turns: createTurnPlanner(),
      targets: new Float64Array(BODY_CHANNELS.length),
      steady: [0, 1, 2].map(() => createLagChain([STEADY_LAG], BODY_TICK)),
      /** The gait's arm swing of the last two ticks, by `GAIT_ARM_CHANNELS` index, for its rate and curvature. */
      gaitSwing: { warm: false, last: new Float64Array(GAIT_ARM_CHANNELS.length), before: new Float64Array(GAIT_ARM_CHANNELS.length) },
      /** Per channel, this tick's gait swing that skips its cascade link (`GAIT_UNLINKED_JOINTS`); zero elsewhere. */
      unlinked: new Float64Array(BODY_CHANNELS.length),
      sighs: 0,
    }
  }

  step(input: BodyPerformanceInput): BodyPerformanceFrame {
    const state = this.state
    const { traits } = this.options
    const { frame, targets, stack } = state
    this.context ??= {
      input,
      traits,
      capabilities: frame.capabilities,
      rest: state.rest,
      hand: state.arms.rest,
      reach: state.reach,
      previous: frame,
      shiftTarget: 0,
      gesture: stack.gesture,
      plan: stack.plan,
      tick: 0,
      time: 0,
      dt: BODY_TICK,
      tension: 0,
    }
    this.context.input = input
    this.context.tick = frame.tick + 1
    this.context.time = this.context.tick * BODY_TICK
    // 4c's K as an offset from its neutral (the lead's reading): exactly Natural's mood tension at the neutral K.
    const offset = stack.modulation.followerK - NEUTRAL_K
    this.context.tension = input.mood.tension + offset
    state.arms.tensionOffset = offset
    this.context.shiftTarget = state.posture.target
    stack.prepare(this.context)
    let effective = input
    this.heldSaccade = stack.plan.holdGaze ? this.heldSaccade ?? input.gaze.saccadeSeq : null
    // While another writer carries her feet she stands centred, whatever a layer plans, so her free heel rises about its
    // ball only when her own weight shift comes after the hand-back (#437). Otherwise a layer's planned support comes
    // first. A turn centres her weight while its steps go, since stepping in place from a full weight shift leaves the
    // stance leg straight and short of the swing foot's target, then leans her on the foot that stepped last for the
    // square-up; both quickly.
    const support = input.feetCarried ? 0 : stack.plan.support ?? this.turnSupport
    state.posture.quick = stack.plan.support === null && this.turnSupport !== null
    if (support !== null || stack.plan.gaze !== null || this.heldSaccade !== null) {
      this.mapped ??= { ...input, posture: { ...input.posture }, gaze: { ...input.gaze } }
      const posture = this.mapped.posture
      const gaze = this.mapped.gaze
      Object.assign(posture, input.posture)
      Object.assign(gaze, input.gaze)
      if (support !== null) {
        this.plannedPosture.amplitude = input.posture.amplitude
        this.plannedPosture.shiftRate = input.posture.shiftRate
        this.plannedPosture.support = support
        Object.assign(posture, this.plannedPosture)
      }
      if (stack.plan.gaze !== null)
        Object.assign(gaze, stack.plan.gaze)
      if (this.heldSaccade !== null)
        Object.assign(gaze, { saccadeSeq: this.heldSaccade, micro: HELD_MICRO })
      Object.assign(this.mapped, input)
      this.mapped.posture = posture
      this.mapped.gaze = gaze
      effective = this.mapped
    }
    targets.fill(0)
    state.posture.gazeShifting = state.gaze.shifting
    // The frame still holds the last tick's turn.
    state.posture.turning = frame.turning
    // The cue layer plays the head cue itself (4b). The emotion modulation (4c) is the previous tick's: the stack runs
    // after the generators, so its tempo, sway, breath depth and sighs reach them one tick later.
    state.posture.suppressHeadCue = stack.plan.suppressHeadCue
    state.posture.suppressHeadEmphasis = stack.plan.suppressHeadEmphasis
    state.posture.tempo = stack.modulation.tempo
    state.posture.amplitude = stack.modulation.amplitude
    state.breath.depth = stack.modulation.breath
    if (stack.sighs !== state.sighs) {
      state.sighs = stack.sighs
      state.breath.sigh()
    }
    state.posture.step(effective, targets)
    state.breath.step(effective, targets)
    this.steadyHead(targets, 1 - (input.gait?.weight ?? 0))
    state.arms.generate(effective, targets, state.posture.shoulderSupport, state.posture.shifts)
    state.gaze.holdHead = stack.plan.holdHead
    state.gaze.step(effective, targets)
    const gait = input.gait
    if (gait) {
      for (let c = 0; c < targets.length; c++) {
        if (gait.walkForm && GAIT_SHAPED_CHANNELS.has(c))
          continue
        const lower = c < 6 || c === 47 || c === 48 || c === 75 || c === 76
        targets[c] += gait.weight * (gait.channels[c] - (lower ? targets[c] : 0))
      }
    }
    state.unlinked.fill(0)
    // Another writer's walk swing (`armSwing`) takes the gait's path while no gait carries her. Its other joints were
    // not added above: its elbow is a floor on the arm's own bend, and it swings nothing else.
    const carried = gait ? null : input.armSwing ?? null
    const walk = gait?.walkForm ? gait : carried
    if (walk) {
      // The followers' inverse of the swing: x = y + lead y' + curvature y'', from the swing's last three ticks.
      const swing = state.gaitSwing
      const tension = this.context.tension
      GAIT_ARM_CHANNELS.forEach(([c, joint, side], k) => {
        // The arm opens by its walking clearance, or to the gait's angle where that is wider, through a soft corner of 2
        // degrees, and eases its back swing into the room the rig has behind the hip.
        const short = (carried && joint === ABDUCT_JOINT ? 0 : walk.channels[c]) - targets[c]
        const room = state.collision.backSwing[side]
        const swung = walk.channels[c] - GAIT_FLEX_REST
        const beyond = short - GAIT_ARM_CLEARANCE
        const shaped = joint === ABDUCT_JOINT
          ? GAIT_ARM_CLEARANCE + (beyond + Math.sqrt(beyond * beyond + (2 * DEG) ** 2)) / 2
          : joint === FLEX_JOINT
            ? GAIT_FLEX_REST + easeBackSwing(swung, room)
            : !carried
                ? walk.channels[c]
                : joint === ELBOW_JOINT ? Math.max(0, short) : 0
        const y = walk.weight * shaped
        // A carried elbow's floor moves with the arm's own bend, whose noise the inverse would amplify, so it leads by the
        // carried bend itself, as the gait's elbow does.
        const led = carried && joint === ELBOW_JOINT ? walk.weight * walk.channels[c] : y
        const [lead, curvature] = followerInverse(joint, tension, 0)
        const first = swing.warm ? swing.last[k] : led
        const second = swing.warm ? swing.before[k] : led
        if (joint === ABDUCT_JOINT || joint === FLEX_JOINT || carried)
          targets[c] += y
        const inverse = lead * (led - first) / BODY_TICK + curvature * (led - 2 * first + second) / BODY_TICK ** 2
        targets[c] += inverse
        if (GAIT_UNLINKED_JOINTS.has(joint))
          state.unlinked[c] = y + inverse
        swing.before[k] = first
        swing.last[k] = led
      })
      swing.warm = true
    }
    else {
      state.gaitSwing.warm = false
    }
    stack.step(targets, this.context)
    if (traits.spineChain.length === 1) {
      for (let c = 6; c < 15; c++)
        targets[c] *= ONE_BONE_TRUNK_SHARE
    }
    state.arms.follow(effective, targets, stack.activation, stack.fed, state.unlinked)
    for (let c = 0; c < targets.length; c++)
      frame.channels[c] = limitChannel(c, targets[c])
    this.degrade(frame.channels)
    // The arms clear the trunk she shows; the frame keeps the performer's own trunk for whatever writes it.
    const shown = input.trunk
    if (shown) {
      for (let c = TRUNK_FIRST; c <= TRUNK_LAST; c++) {
        this.ownTrunk[c - TRUNK_FIRST] = frame.channels[c]
        frame.channels[c] = shown[c]
      }
    }
    state.collision.correct(frame.channels, frame.tick + 1, gait)
    if (shown) {
      for (let c = TRUNK_FIRST; c <= TRUNK_LAST; c++)
        frame.channels[c] = this.ownTrunk[c - TRUNK_FIRST]
    }
    frame.tick++
    frame.pelvis.x = frame.channels[0] * traits.legLength
    frame.pelvis.y = frame.channels[1] * traits.legLength
    frame.pelvis.z = frame.channels[2] * traits.legLength
    frame.support = state.posture.support + (gait ? gait.weight * (gait.support - state.posture.support) : 0)
    frame.gaze.yaw = state.gaze.line.yaw + 0.3 * effective.gaze.micro.yaw
    frame.gaze.pitch = state.gaze.line.pitch + 0.3 * effective.gaze.micro.pitch
    // The viewer is the body's home (architecture 3e): for a free goal, or one held on the viewer, the feet face her,
    // so after a far look they step back instead of staying torqued under a head that has returned. A free glance never
    // turns them.
    const offViewer = effective.gaze.yaw - input.viewerYaw
    const home = effective.gaze.kind === 'free' || Math.abs(Math.atan2(Math.sin(offViewer), Math.cos(offViewer))) <= VIEWER_GOAL
    this.turnInput.targetYaw = home ? input.viewerYaw : effective.gaze.yaw
    this.turnInput.facingYaw = input.facingYaw
    this.turnInput.home = home
    this.turnInput.allowTurn = input.allowTurn && (!gait || gait.mode === 'idle')
    const turn = state.turns.step(this.turnInput, BODY_TICK)
    frame.facingYaw = turn.facingYaw
    frame.turning = turn.turning
    frame.turnStarted = turn.turnStarted
    frame.turnSteps = turn.turnSteps
    this.turnSupport = turn.stance !== null ? (turn.stance === 'right' ? 1 : -1) * SQUARE_UP_SUPPORT : turn.turning ? 0 : null
    frame.footSteps = stack.footSteps
    frame.startle.seq = stack.startles
    frame.startle.strength = stack.startle
    frame.lidClose = Math.max(state.gaze.lidClose, stack.lidClose)
    frame.mouthOpen = stack.mouthOpen
    frame.act = stack.act
    this.aimEyes(input)
    frame.diagnostics.shiftTarget = state.posture.target
    frame.diagnostics.dwell = state.posture.dwell
    frame.diagnostics.speechLift = state.breath.speechLift
    frame.diagnostics.inhales = state.breath.inhales
    frame.diagnostics.gazeShifts = state.gaze.shifts
    frame.diagnostics.blinks = state.gaze.blinks
    return frame
  }

  /**
   * The neck and head counter-rotate a share of the trunk's world rotation from posture and breath (sway, transfer,
   * drift, set-point), 80 ms late; the trunk's shares of Natural's head yaw and of pep's sway roll are intent and are
   * not cancelled. `hipsShare` is the share of the posture's hips that the gait leaves on the hips' channels: a spine
   * under the hips turns with that much of them.
   */
  private steadyHead(targets: Float64Array, hipsShare: number): void {
    const { traits } = this.options
    for (let axis = 0; axis < 3; axis++) {
      let trunk = targets[6 + axis] + targets[9 + axis] + targets[12 + axis]
      if (traits.spineParent === 'hips')
        trunk += hipsShare * targets[3 + axis]
      if (axis === 0)
        trunk -= this.state.posture.trunkIntentYaw
      if (axis === 2 && this.state.posture.trunkSwayRoll !== 0)
        trunk -= this.state.posture.trunkSwayRoll
      const steady = this.state.steady[axis].step(-STEADY_GAIN[axis] * trunk)[0]
      targets[15 + axis] += NECK_HEAD_SPLIT.neck * steady
      targets[18 + axis] += NECK_HEAD_SPLIT.head * steady
    }
  }

  private degrade(channels: Float32Array): void {
    const { traits } = this.options
    if (!traits.legIk)
      channels[0] = channels[1] = channels[2] = 0
    for (const side of SIDES) {
      const start = ARM_START[side]
      const arm = traits.arms[side]
      if (!arm.clavicle)
        channels[start] = channels[start + 1] = 0
      if (!arm.twist)
        channels[start + 6] = Math.max(-60 * DEG, Math.min(60 * DEG, channels[start + 6]))
      if (arm.fingers === 'none')
        channels.fill(0, start + 9, start + 26)
      if (!traits.feet[side].toeBend)
        channels[start + 27] = 0
      if (!traits.feet[side].toe)
        channels[start + 26] = Math.max(-10 * DEG, Math.min(10 * DEG, channels[start + 26]))
      if (!traits.legIk)
        channels[start + 26] = channels[start + 27] = 0
    }
  }

  private aimEyes(input: BodyPerformanceInput): void {
    const { frame, skeleton } = this.state
    skeleton.update(frame.channels)
    const head = skeleton.frames.head
    const yaw = frame.gaze.yaw - input.facingYaw
    const pitch = frame.gaze.pitch
    const x = Math.sin(yaw) * Math.cos(pitch)
    const y = -Math.sin(pitch)
    const z = Math.cos(yaw) * Math.cos(pitch)
    const localX = head[0] * x + head[3] * y + head[6] * z
    const localY = head[1] * x + head[4] * y + head[7] * z
    const localZ = head[2] * x + head[5] * y + head[8] * z
    const { eyeYawLimit, eyePitchLimit } = this.options.traits
    frame.eyes.aimYaw = Math.atan2(localX, localZ)
    frame.eyes.aimPitch = Math.atan2(-localY, Math.hypot(localX, localZ))
    frame.eyes.yaw = Math.max(-eyeYawLimit, Math.min(eyeYawLimit, frame.eyes.aimYaw))
    frame.eyes.pitch = Math.max(-eyePitchLimit, Math.min(eyePitchLimit, frame.eyes.aimPitch))
  }

  /** Owned snapshot of the seed's collision-cleared reference, independent of live buffers. */
  restChannels(): Float32Array {
    return this.state.rest.slice()
  }

  /**
   * The scale the corrector fitted each rig collider to (`FittedBody.fit`), keyed by the `traits.colliders` or
   * `traits.clothing` entry itself, and 0 for a collider fitted to nothing, which the corrector leaves out.
   */
  colliderFit(): ReadonlyMap<BodyCollider, number> {
    return this.state.collision.body.fit
  }

  /**
   * Moves the arms of a pose another writer drew out of the fitted body, in place: `channels` holds every channel of
   * `BODY_CHANNELS` as she shows them, its trunk included. Each arm in `sides` takes the corrector's projection
   * (`BodyCollision.project`) at the margin until it clears, `CLEAR_PASSES` times at most, turning the upper arm and the
   * elbow; its twist, hand and fingers are left as given, and a pose outside the performer's joint limits is not held to
   * them. It keeps no state and leaves the performer's own arms and corrections alone; the next tick prepares the
   * colliders for its own pose.
   */
  clearArms(channels: Float32Array, sides: Readonly<Record<(typeof SIDES)[number], boolean>>): void {
    const { collision } = this.state
    collision.prepare(channels)
    for (const side of SIDES) {
      if (!sides[side])
        continue
      // Each projection takes up to three capped steps; a deep or folded arm takes a few more.
      for (let pass = 0; pass < CLEAR_PASSES && collision.measure(side, channels).depth > 0; pass++)
        collision.project(side, channels, 0, 0, false)
    }
  }

  /** Rewinds random streams, time, plans, corrections and velocities; invalidates borrowed frames. */
  reset(): void {
    this.state = this.createState()
    this.context = null
    this.mapped = null
    this.turnSupport = null
  }
}

export function createBodyPerformer(options: BodyPerformerOptions) {
  return new BodyPerformer(options)
}
