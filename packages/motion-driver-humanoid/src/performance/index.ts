import type { CapturedLibrary } from '../captured/library'
import type { Vec3 } from '../types'
import type { CapturedLife } from './captured-base'
import type { BodyCapabilities, BodyCollider, BodyPerformanceFrame, BodyPerformanceInput, BodyRigTraits } from './contracts'
import type { PerformanceContext, PerformanceLayer } from './stack'

import { createLagChain } from '../dynamics'
import { createTurnPlanner } from '../look-at'
import { BodyArms } from './arms'
import { BodyBreath } from './breath'
import { BodyCapturedBase } from './captured-base'
import { ARM_START, BODY_CHANNELS, BODY_TICK, DEG, limitChannel, NECK_HEAD_SPLIT, SIDES } from './channels'
import { BodyCollision, easeBackSwing } from './collision'
import { BodyRigError } from './contracts'
import { BodyGaze } from './gaze'
import { BodyPosture } from './posture'
import { bodyReach } from './reach'
import { BodySkeleton } from './skeleton'
import { NEUTRAL_K, PerformanceStack } from './stack'

export type { ActPhase, ActPose, ActScript } from './act-scripts'
export { ACT_SCRIPTS } from './act-scripts'
export type { ArmAngles, ArmKey, ArmKeyRig } from './arm-key'
export { solveArmKey } from './arm-key'
export type { ArmRestPose } from './arms'
export { DEFAULT_ARM_REST_POSE } from './arms'
export type { BodyChannel, BodySide } from './channels'
export { BODY_CHANNELS, BODY_TICK, channelGroup, channelIndex, JOINT_LIMITS, limitChannel } from './channels'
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
export type { ArmPose } from './reach'
export { BodyReach, bodyReach } from './reach'
export type { BodyTransform } from './skeleton'
export { BodySkeleton, spineWeights } from './skeleton'
export type { LayerOutput, MergedPerformancePlan, PerformanceContext, PerformanceLayer, PerformanceModulation, PerformancePlan } from './stack'

export interface BodyPerformerOptions {
  readonly traits: BodyRigTraits
  readonly seed: number
  /** Performer owns these instances and calls reset on construction and reset. */
  readonly layers?: readonly PerformanceLayer[]
  /**
   * The captured motion the body's base plays (`BodyCapturedBase`). Without it the base is the rest pose, which a test
   * of one layer starts from; a host passes `defaultCapturedLibrary()`.
   */
  readonly captured?: CapturedLibrary
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] }
type MutableFrame = Mutable<Omit<BodyPerformanceFrame, 'pelvis' | 'gaze' | 'eyes' | 'startle' | 'diagnostics'>> & {
  pelvis: Vec3
  startle: { seq: number, strength: number }
  gaze: { yaw: number, pitch: number }
  eyes: { yaw: number, pitch: number }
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
/** A held gaze's eye residue. */
const HELD_MICRO = Object.freeze({ yaw: 0, pitch: 0 })
/** The channels the gait takes from the stand: the pelvis's offset and each foot's pitch and toe bend. */
const GAIT_OWNED: ReadonlySet<number> = new Set([0, 1, 2, 47, 48, 75, 76])

/** Pure state owner. Each step advances exactly one tick; the host owns accumulation/interpolation. */
class BodyPerformer {
  private state
  private context: Mutable<PerformanceContext> | null = null
  private mapped: Mutable<BodyPerformanceInput> | null = null
  private readonly life: CapturedLife = { rate: 1, amplitude: 1, shift: 1 }
  private readonly plannedPosture: Mutable<BodyPerformanceInput['posture']> = { amplitude: 0, shiftRate: 0, support: null }
  private readonly turnInput = { targetYaw: 0, facingYaw: 0, allowTurn: false, home: false }
  /** The saccade count a held gaze keeps (`PerformancePlan.holdGaze`); null while the gaze is free to move. */
  private heldSaccade: number | null = null
  /** The foot the turn planner had her stand on at the last tick (`TurnFrame.stance`), as a support. */
  private turnSupport: number | null = null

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
    const collision = new BodyCollision(traits, rest, reach.body)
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
      eyes: { yaw: 0, pitch: 0 },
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
      posture: new BodyPosture(traits),
      breath: new BodyBreath(),
      gaze: new BodyGaze(seed),
      stack,
      skeleton: new BodySkeleton(traits),
      turns: createTurnPlanner(),
      targets: new Float64Array(BODY_CHANNELS.length),
      steady: [0, 1, 2].map(() => createLagChain([STEADY_LAG], BODY_TICK)),
      captured: this.options.captured ? new BodyCapturedBase(this.options.captured, traits, seed) : null,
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
    // A layer's planned support comes first. A turn centres her weight while its steps go, since stepping in place from a
    // full weight shift leaves the stance leg straight and short of the swing foot's target, then leans her on the foot
    // that stepped last for the square-up; both quickly.
    const support = stack.plan.support ?? this.turnSupport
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
    // The frame still holds the last tick's turn.
    state.posture.turning = frame.turning
    // The cue layer plays the head cue itself (4b). The emotion modulation (4c) is the previous tick's: the stack runs
    // after the generators, so its tempo, sway, breath depth and sighs reach them one tick later.
    state.posture.suppressHeadCue = stack.plan.suppressHeadCue
    state.posture.suppressHeadEmphasis = stack.plan.suppressHeadEmphasis
    state.breath.depth = stack.modulation.breath
    if (stack.sighs !== state.sighs) {
      state.sighs = stack.sighs
      state.breath.sigh()
    }
    state.posture.step(effective, targets)
    state.breath.step(effective, targets)
    this.steadyHead(targets)
    state.arms.generate(effective, targets, state.posture.shoulderSupport)
    state.gaze.holdHead = stack.plan.holdHead
    state.gaze.step(effective, targets)
    const gait = input.gait
    if (gait) {
      // The gait plans the pelvis's travel and the feet's pitch over its own steps, which take the stand's place by its
      // weight; its lean, turn roll and style offsets add to the trunk and arms.
      for (let c = 0; c < targets.length; c++)
        targets[c] += gait.weight * (gait.channels[c] - (GAIT_OWNED.has(c) ? targets[c] : 0))
    }
    stack.step(targets, this.context)
    if (traits.spineChain.length === 1) {
      for (let c = 6; c < 15; c++)
        targets[c] *= 0.8
    }
    state.arms.follow(effective, targets, stack.activation, stack.fed)
    // The captured base goes on after the followers, which would lag it, and under every layer that overrides a channel.
    const captured = state.captured
    // A support that a layer or a turn planned has the pelvis: the captured stand gives its own weight side up to it.
    const own = 1 - state.posture.planned
    if (captured) {
      this.life.rate = stack.modulation.tempo
      this.life.amplitude = effective.posture.amplitude * stack.modulation.amplitude
      this.life.shift = effective.posture.shiftRate
      captured.step(BODY_TICK, gait, this.life)
      targets[0] += (1 - stack.activation[0]) * own * captured.offset[0]
      for (let c = 1; c < targets.length; c++)
        targets[c] += (1 - stack.activation[c]) * captured.offset[c]
      // An arm's swing behind its rest eases into the room this rig has behind the hip.
      for (const side of SIDES) {
        const flex = ARM_START[side] + 2
        targets[flex] += (1 - stack.activation[flex]) * (easeBackSwing(captured.offset[flex], state.collision.backSwing[side]) - captured.offset[flex])
      }
    }
    for (let c = 0; c < targets.length; c++)
      frame.channels[c] = limitChannel(c, targets[c])
    this.degrade(frame.channels)
    state.collision.correct(frame.channels, frame.tick + 1, gait)
    frame.tick++
    frame.pelvis.x = frame.channels[0] * traits.legLength
    frame.pelvis.y = frame.channels[1] * traits.legLength
    frame.pelvis.z = frame.channels[2] * traits.legLength
    const standing = Math.max(-1, Math.min(1, state.posture.support + own * (captured?.support ?? 0)))
    frame.support = standing + (gait ? gait.weight * (gait.support - standing) : 0)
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
    frame.diagnostics.speechLift = state.breath.speechLift
    frame.diagnostics.inhales = state.breath.inhales
    frame.diagnostics.gazeShifts = state.gaze.shifts
    frame.diagnostics.blinks = state.gaze.blinks
    return frame
  }

  /**
   * The neck and head counter-rotate a share of the trunk's world rotation from posture and breath (sway, transfer,
   * drift, set-point), 80 ms late; the trunk's shares of Natural's head yaw and of pep's sway roll are intent and are
   * not cancelled.
   */
  private steadyHead(targets: Float64Array): void {
    const { traits } = this.options
    for (let axis = 0; axis < 3; axis++) {
      let trunk = targets[6 + axis] + targets[9 + axis] + targets[12 + axis]
      if (traits.spineParent === 'hips')
        trunk += targets[3 + axis]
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
    frame.eyes.yaw = Math.max(-eyeYawLimit, Math.min(eyeYawLimit, Math.atan2(localX, localZ)))
    frame.eyes.pitch = Math.max(-eyePitchLimit, Math.min(eyePitchLimit, Math.atan2(-localY, Math.hypot(localX, localZ))))
  }

  /** Owned snapshot of the seed's collision-cleared reference, independent of live buffers. */
  restChannels(): Float32Array {
    return this.state.rest.slice()
  }

  /**
   * The scale the corrector fitted each rig collider to (`FittedBody.fit`), keyed by the `traits.colliders` entry
   * itself, and 0 for a collider fitted to nothing, which the corrector leaves out.
   */
  colliderFit(): ReadonlyMap<BodyCollider, number> {
    return this.state.reach.body.fit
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
