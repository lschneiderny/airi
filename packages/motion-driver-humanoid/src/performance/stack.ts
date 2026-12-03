import type { BodySide } from './channels'
import type { BodyActFeedback, BodyArmForm, BodyCapabilities, BodyCueReport, BodyEmotionReport, BodyFootStep, BodyGazeGoal, BodyGestureHand, BodyGestureReport, BodyPerformanceFrame, BodyPerformanceInput, BodyReactionReport, BodyRigTraits } from './contracts'
import type { BodyReach } from './reach'

import { createInertializer, minJerk } from '../dynamics'
import { ARM_START, BODY_CHANNELS, BODY_TICK, SIDES } from './channels'

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

/** Every layer's plan merged for this tick, before any generator runs. */
export interface MergedPerformancePlan {
  readonly support: number | null
  readonly gaze: BodyGazeGoal | null
  /**
   * `both` holds a two-hand form on both arms; a request for one side of a held two-hand form lets the other hand go.
   * `settle` is how far, from 0 to 1, the arm holding a form that settles (`ARM_FORMS[form].settle`) goes on from the
   * form's key toward its settled key (`BodyReach.settledKey`). `seconds` times the reach from rest and `home` the way
   * home once the request ends, each in place of the gesture tempo's time, so an act that Natural times reaches its key
   * and comes home on Natural's phases.
   */
  readonly armForm: { readonly side: BodyGestureHand, readonly form: BodyArmForm, readonly settle?: number, readonly seconds?: number, readonly home?: number } | null
  /**
   * An act's motion on the form an arm holds or brings home (`armForm`), radians by body channel: the arm holding
   * `form`, or bringing it home, adds channels 2 to 25 of its arm block to its target. They are fed forward through
   * the active followers' inverse already.
   */
  readonly armOffsets: { readonly form: BodyArmForm, readonly channels: ArrayLike<number> } | null
  readonly suppressHeadCue: boolean
  readonly suppressHeadEmphasis: boolean
  readonly holdGaze: boolean
  readonly holdHead: boolean
}

export interface PerformanceContext {
  readonly input: BodyPerformanceInput
  readonly traits: BodyRigTraits
  readonly capabilities: BodyCapabilities
  readonly rest: Float32Array
  /**
   * The arm generator's rest this tick. Its hand (9 to 25 of each arm block) lives (`HandLife`), where `rest` holds the
   * hand the performer started with; a layer that adds a hand shape adds it from here, so the hand's life does not leak
   * into the shape it holds.
   */
  readonly hand: Float32Array
  /** The rig's reach fitted to `rest`. A layer that solves arm keys solves them on its own `fork`. */
  readonly reach: BodyReach
  /** The last tick's channels and support, as its frame carried them. */
  readonly previous: Pick<BodyPerformanceFrame, 'channels' | 'support'>
  /**
   * The posture's support target before this tick's generators: the scheduler's latest draw or the latest planned
   * support. A plan that moves the support resumes from it, not from the frame's support, which a walk's gait moves
   * from step to step.
   */
  readonly shiftTarget: number
  /**
   * The latest gesture report a layer returned (`LayerOutput.gesture`), and the largest weight the stack applied
   * through gesture-order layers to each arm (`activation`). The report changes as each layer that returns one steps,
   * in stack order, so a plan reads the last tick's and a step reads whatever the layers before it wrote. `activation`
   * returns to 0 as the stack's step starts and grows as each gesture-order layer steps: a plan reads the last tick's
   * value, a step before the gesture layers reads 0, and a step after them reads this tick's.
   */
  readonly gesture: Readonly<BodyGestureReport> & { readonly activation: Readonly<Record<BodySide, number>> }
  readonly plan: MergedPerformancePlan
  readonly tick: number
  readonly time: number
  readonly dt: number
  /**
   * The arm followers' tension before their clamp to [0, 1], which `armResponse` applies: Natural's mood tension moved by
   * the stack's K from its neutral (`NEUTRAL_K`), the previous tick's, like the other modulation. Every layer that
   * inverts the followers reads this, so at the neutral K it is Natural's mood tension exactly.
   */
  readonly tension: number
}

/**
 * Architecture 4c's neutral tension K. The lead's reading of 4c (idle agency ADR, idle body unit): the followers read
 * `mood tension + (K - NEUTRAL_K)`, so a layer's K acts as an offset and a neutral K leaves today's tension unchanged.
 */
export const NEUTRAL_K = 0.4

/** The generator modulation of an emotion layer (architecture 4c), each 1 at baseline. */
export interface PerformanceModulation {
  readonly tempo: number
  readonly amplitude: number
  readonly breath: number
  /** Increments once per sighing onset. */
  readonly sighSeq: number
  /**
   * Increments once per startle: a surprise the walk answers by checking its stride (`BodyPerformanceFrame.startle`).
   * `startle` is that startle's strength in [0, 1]. Every change counts, whatever the layer's weight: a pulse's posture
   * starts from zero weight on the tick it raises the startle. An emotion layer raises it; standing, nothing reads it.
   */
  readonly startleSeq?: number
  readonly startle?: number
  /**
   * 4c's tension K for the arm followers (`PerformanceContext.tension`), `NEUTRAL_K` at baseline. Only the clip-free
   * rest and doze set it (4f: 0.2 and 0.1); an emotion's own K is not wired to the followers.
   */
  readonly followerK?: number
}

export interface LayerOutput {
  /** BODY_CHANNELS-sized borrowed targets and analytic velocities, radians or L per second. */
  readonly channels: ArrayLike<number>
  readonly velocities?: ArrayLike<number>
  /** Desired weight [0,1]; the stack provides minimum-jerk entry and exit. */
  readonly weight: number
  /** Changes on a cut between performances; weight changes alone are not cuts. */
  readonly sequence: number
  /** Additional channels for mixed layers, e.g. override arms plus additive torso. */
  readonly additive?: ArrayLike<number>
  /**
   * The share of an override layer's arm channels it feeds forward through the arm followers' inverse; the followers'
   * wrist-placing joints then take its target past their cascade links (`BodyArms.follow`). 0 when omitted.
   */
  readonly fed?: number
  readonly lidClose?: number
  readonly mouthOpen?: number
  readonly act?: BodyActFeedback | null
  readonly footSteps?: readonly BodyFootStep[]
  /** Increments once per deep breath the layer starts: the breath takes 4c's sigh inhale, as an emotion's `sighSeq`. */
  readonly deepBreaths?: number
  /** Reports that replace the stack's latest report of that kind; later layers in stack order win. */
  readonly gesture?: BodyGestureReport
  readonly cue?: BodyCueReport
  readonly emotion?: BodyEmotionReport
  readonly reaction?: BodyReactionReport
  /** Weighted by the layer's ramped weight into `PerformanceStack.modulation`; a later layer in stack order wins. */
  readonly modulation?: PerformanceModulation
}

/** Intent overrides are sampled before generators; targets still blend in stack order afterwards. */
export interface PerformancePlan {
  readonly support?: number
  readonly gaze?: BodyGazeGoal
  /** An arm form for the gesture layer to perform as a held form, an emotion's or an act's; the latest layer wins. */
  readonly armForm?: MergedPerformancePlan['armForm']
  /** An act's motion on the arm form it requested; the latest layer wins. */
  readonly armOffsets?: MergedPerformancePlan['armOffsets']
  /** The cue layer plays the head cue itself, so the head posture drops Natural's cue term; any layer may set it. */
  readonly suppressHeadCue?: boolean
  /** The gesture layers play the speech head beat, so the head posture drops Natural's emphasis term; any layer may set it. */
  readonly suppressHeadEmphasis?: boolean
  /**
   * The gaze holds still: Natural's saccades and its eye residue no longer move the line, so only a change of the goal
   * itself starts a shift (sleep holds the goal); any layer may set it.
   */
  readonly holdGaze?: boolean
  /** The head and neck stay on the facing while the eyes take the gaze goal; any layer may set it. */
  readonly holdHead?: boolean
}

export interface PerformanceLayer {
  readonly id: string
  readonly order: 'emotion' | 'act' | 'gesture' | 'cue' | 'reaction'
  readonly mode: 'additive' | 'override'
  readonly mask: ArrayLike<number>
  readonly enterSeconds?: number
  readonly exitSeconds?: number
  plan?: (context: PerformanceContext) => PerformancePlan
  step: (context: PerformanceContext) => LayerOutput
  reset: () => void
}

const order = { emotion: 0, act: 1, gesture: 2, cue: 3, reaction: 4 } as const
const emptySteps: readonly BodyFootStep[] = []

/** Channels stay warm under ownership; admission decisions belong to each layer via context.input.owned. */
export class PerformanceStack {
  readonly activation = new Float64Array(BODY_CHANNELS.length)
  /** Per channel, the fed-forward share of the override that holds it (`LayerOutput.fed`). */
  readonly fed = new Float64Array(BODY_CHANNELS.length)
  readonly plan: Mutable<MergedPerformancePlan> = { support: null, gaze: null, armForm: null, armOffsets: null, suppressHeadCue: false, suppressHeadEmphasis: false, holdGaze: false, holdHead: false }
  readonly gesture: Mutable<BodyGestureReport> & { activation: Record<BodySide, number> } = { unitSeq: 0, strokeSeq: 0, form: null, hand: null, phase: 'rest', plannedHit: null, activation: { left: 0, right: 0 } }
  readonly cue: Mutable<BodyCueReport> = { seq: 0, kind: null }
  readonly emotion: Mutable<BodyEmotionReport> = { seq: 0, emotion: null, phase: null }
  readonly reaction: Mutable<BodyReactionReport> = { seq: 0, kind: null }
  /** This tick's generator modulation; the performer feeds it to the posture and breath hooks on the next tick. */
  readonly modulation = { tempo: 1, amplitude: 1, breath: 1, followerK: NEUTRAL_K }
  /** Sighing onsets of layers with weight, counted from construction. */
  sighs = 0
  /** Startles the layers raised, counted from construction, and the latest one's strength (`PerformanceModulation.startleSeq`). */
  startles = 0
  startle = 0
  lidClose = 0
  mouthOpen = 0
  act: BodyActFeedback | null = null
  footSteps: readonly BodyFootStep[] = emptySteps
  private readonly entries
  private readonly inertia = createInertializer(BODY_CHANNELS.length, BODY_TICK)
  private readonly previous = new Float64Array(BODY_CHANNELS.length)
  private readonly velocity = new Float64Array(BODY_CHANNELS.length)
  private readonly targetVelocity = new Float64Array(BODY_CHANNELS.length)
  private readonly cut = new Uint8Array(BODY_CHANNELS.length)
  private warm = false

  constructor(layers: readonly PerformanceLayer[]) {
    this.entries = [...layers].sort((a, b) => order[a.order] - order[b.order]).map(layer => ({
      layer,
      sequence: -1,
      weight: 0,
      from: 0,
      target: 0,
      elapsed: 0,
      duration: 0,
      sighSeq: 0,
      startleSeq: 0,
      deepBreaths: 0,
    }))
  }

  prepare(context: PerformanceContext): void {
    this.plan.support = null
    this.plan.gaze = null
    this.plan.armForm = null
    this.plan.armOffsets = null
    this.plan.suppressHeadCue = false
    this.plan.suppressHeadEmphasis = false
    this.plan.holdGaze = false
    this.plan.holdHead = false
    for (const { layer } of this.entries) {
      const plan = layer.plan?.(context)
      if (!plan)
        continue
      if (plan.support !== undefined)
        this.plan.support = plan.support
      if (plan.gaze !== undefined)
        this.plan.gaze = plan.gaze
      if (plan.armForm !== undefined)
        this.plan.armForm = plan.armForm
      if (plan.armOffsets !== undefined)
        this.plan.armOffsets = plan.armOffsets
      if (plan.suppressHeadCue)
        this.plan.suppressHeadCue = true
      if (plan.suppressHeadEmphasis)
        this.plan.suppressHeadEmphasis = true
      if (plan.holdGaze)
        this.plan.holdGaze = true
      if (plan.holdHead)
        this.plan.holdHead = true
    }
  }

  step(channels: Float64Array, context: PerformanceContext): void {
    this.activation.fill(0)
    this.fed.fill(0)
    this.targetVelocity.fill(0)
    this.cut.fill(0)
    this.lidClose = this.mouthOpen = 0
    this.act = null
    this.footSteps = emptySteps
    this.modulation.tempo = this.modulation.amplitude = this.modulation.breath = 1
    this.modulation.followerK = NEUTRAL_K
    this.gesture.activation.left = this.gesture.activation.right = 0
    for (const entry of this.entries) {
      const { layer } = entry
      const output = layer.step(context)
      if (output.weight !== entry.target) {
        entry.from = entry.weight
        entry.target = output.weight
        entry.elapsed = 0
        entry.duration = output.weight > entry.weight ? layer.enterSeconds ?? 0.25 : layer.exitSeconds ?? 0.35
      }
      entry.elapsed += BODY_TICK
      entry.weight = entry.duration === 0 ? entry.target : entry.from + (entry.target - entry.from) * minJerk(entry.elapsed / entry.duration)
      const cut = entry.sequence >= 0 && output.sequence !== entry.sequence
      entry.sequence = output.sequence
      const weight = entry.weight
      for (let c = 0; c < channels.length; c++) {
        const w = weight * layer.mask[c]
        if (cut && w > 0)
          this.cut[c] = 1
        if (layer.mode === 'override') {
          channels[c] += w * (output.channels[c] - channels[c])
          this.activation[c] = Math.max(this.activation[c], w)
          if (w > 0)
            this.fed[c] = Math.max(this.fed[c], (output.fed ?? 0) * layer.mask[c])
          this.targetVelocity[c] += w * ((output.velocities?.[c] ?? 0) - this.targetVelocity[c])
        }
        else {
          channels[c] += w * output.channels[c]
          this.targetVelocity[c] += w * (output.velocities?.[c] ?? 0)
        }
        if (output.additive)
          channels[c] += weight * output.additive[c]
      }
      this.lidClose = Math.max(this.lidClose, weight * (output.lidClose ?? 0))
      this.mouthOpen = Math.max(this.mouthOpen, weight * (output.mouthOpen ?? 0))
      if (output.act)
        this.act = output.act
      if (output.footSteps?.length)
        this.footSteps = output.footSteps
      if (output.deepBreaths !== undefined) {
        if (output.deepBreaths !== entry.deepBreaths && weight > 0)
          this.sighs++
        entry.deepBreaths = output.deepBreaths
      }
      if (output.gesture)
        Object.assign(this.gesture, output.gesture)
      if (output.cue)
        Object.assign(this.cue, output.cue)
      if (output.emotion)
        Object.assign(this.emotion, output.emotion)
      if (output.reaction)
        Object.assign(this.reaction, output.reaction)
      if (output.modulation) {
        const m = output.modulation
        this.modulation.tempo = 1 + weight * (m.tempo - 1)
        this.modulation.amplitude = 1 + weight * (m.amplitude - 1)
        this.modulation.breath = 1 + weight * (m.breath - 1)
        if (m.followerK !== undefined)
          this.modulation.followerK = NEUTRAL_K + weight * (m.followerK - NEUTRAL_K)
        if (m.sighSeq !== entry.sighSeq && weight > 0)
          this.sighs++
        entry.sighSeq = m.sighSeq
        if (m.startleSeq !== undefined) {
          if (m.startleSeq !== entry.startleSeq) {
            this.startles++
            this.startle = Math.max(0, Math.min(1, m.startle ?? 0))
          }
          entry.startleSeq = m.startleSeq
        }
      }
      if (layer.order === 'gesture') {
        const activation = this.gesture.activation
        for (const side of SIDES) {
          for (let c = ARM_START[side]; c < ARM_START[side] + 26; c++)
            activation[side] = Math.max(activation[side], weight * layer.mask[c])
        }
      }
    }
    this.inertia.step()
    for (let c = 0; c < channels.length; c++) {
      if (this.cut[c] && this.warm) {
        this.inertia.cut(c, this.previous[c] - channels[c] - this.inertia.positions[c], this.velocity[c] - this.targetVelocity[c] - this.inertia.velocities[c])
      }
      channels[c] += this.inertia.positions[c]
      this.velocity[c] = this.warm && !this.cut[c] ? (channels[c] - this.previous[c]) / BODY_TICK : this.targetVelocity[c] + this.inertia.velocities[c]
      this.previous[c] = channels[c]
    }
    this.warm = true
  }
}
