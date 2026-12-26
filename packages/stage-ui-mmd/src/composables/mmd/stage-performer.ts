import type { AttendIntent, RefractoryRemaining, TouchReactionIntent } from '@proj-airi/character-mind'
import type { BodyActionFeedback, BodyActionRequest, BodyDirectorReport } from '@proj-airi/motion-driver-humanoid/director'
import type { BodyIntent } from '@proj-airi/motion-driver-humanoid/types'
import type { IdleErrandRecord } from '@proj-airi/motion-driver-natural/idle-errands'
import type { NaturalEpisode } from '@proj-airi/motion-driver-natural/mood'
import type { EmotionHold, HoldCommand, MoodDose, SlotLeaseSettings, SpeechEvent } from '@proj-airi/stage-shared/expression-performance'
import type { PerformanceState } from '@proj-airi/stage-shared/performance-state'

import type { MMDBody } from './body'
import type { MMDNaturalAdapter, MMDNaturalInput } from './natural/adapter'
import type { MMDStanceSlots, MMDStanceWorld } from './stance'

import { EmotionHoldPerformer } from '@proj-airi/stage-shared/expression-performance'

import { directorIdleStates, MMDAttendInbox, MMDRefractoryInbox, MMDStanceDirector, wanderErrandAnswer } from './stance'

/** The world half of the director input that the host owns; the stage performer adds the body's half and Natural's wander. */
export type MMDHostWorld = Omit<MMDStanceWorld, keyof MMDBody['directorWorld'] | 'wander'>

/** What a host hands the director for one frame, besides the character mind's answers, which the stage performer keeps. */
export interface MMDStageFrame {
  /** The director clock of this frame, in milliseconds. */
  directorMs: number
  /** The body whose half of the world the director reads, and which takes this frame's locomotion goal. */
  body: Pick<MMDBody, 'directorWorld' | 'setLocomotionGoal'>
  performance: Pick<PerformanceState, 'mode'>
  slots: MMDStanceSlots
  idleMotionName: string
  isRegistered: (name: string) => boolean
  baseEligible?: (name: string) => boolean
  /** Omitted without a stage world: no ground, so the director issues no goal. */
  world?: MMDHostWorld
  actionRequest: BodyActionRequest | null
  actionFeedback: BodyActionFeedback | null
  /** True while the user drags her. */
  dragging: boolean
}

/** The host's realisation of an unasked clip: the request seq it queued, or null when it queued none. */
export type MMDIdleClipRealiser = (errand: IdleErrandRecord, intent: BodyIntent | null, directorMs: number) => number | null

/**
 * What an MMD stage performs under the Natural driver: the character mind's intents for her body and Natural, and the
 * frame step that drives the body director, the Natural adapter, and `MMDBody` from them. The MMD scene and the headless
 * QA runner are its two hosts; each supplies its world and its clips, and the stage performer keeps everything the mind
 * told her, so both perform one body. Classic runs no director (performers ADR D4), so a host steps `direct` only with
 * body declared.
 *
 * It lives as long as its stage. It keeps the mind's answers (attend, away, settle, refractories, the pet grant, the
 * emotion hold, the mood seed) across a model reload and a driver switch, unless the host ends one: the MMD scene
 * releases the hold on each model load (`releaseHold`) and withdraws the pet on a touch reset (`withdrawPet`). The
 * director and its answered errands belong to one model (`load`).
 */
export class MMDStagePerformer {
  private readonly attendInbox = new MMDAttendInbox()
  private readonly refractoryInbox = new MMDRefractoryInbox()
  private readonly holds = new EmotionHoldPerformer()
  private away = false
  private settled = false
  private petGranted = false
  private petHand: { x: number, y: number } | null = null
  private moodSource: (() => Omit<MoodDose, 'id'>) | undefined
  private adapter: MMDNaturalAdapter | undefined
  private stance: MMDStanceDirector | undefined
  private playedLookSeq = 0
  /** Natural's unasked-clip errand the host asked the director for, and the request seq that carries it. */
  private clipErrand: { seq: number, performSeq: number } | null = null
  /** The latest errand answered, so each one is answered once. */
  private answeredErrandSeq = 0
  /** Counts the user's Stop walking requests; the director reads a higher count as a new request. */
  private stopWalkingSeq = 0
  /** The drags the user ended and where the last let go; see `dragEnded`. */
  private dragEnd = { seq: 0, cursorX: null as number | null }

  constructor(private readonly realiseIdleClip?: MMDIdleClipRealiser) {}

  /** The Natural adapter she performs on now, or undefined while she has none. */
  get natural(): MMDNaturalAdapter | undefined {
    return this.adapter
  }

  /**
   * Hands her a new Natural adapter, or none with `undefined`. The new one starts from the mind's mood level and settle,
   * so a driver switch or a model reload keeps them.
   */
  attachNatural(next: MMDNaturalAdapter | undefined): void {
    if (next && this.moodSource)
      next.setMood(this.moodSource())
    next?.settle(this.settled)
    this.adapter = next
  }

  /** A new model loaded: a new director, which has answered no errand and played no look. */
  load(): MMDStanceDirector {
    this.stance = new MMDStanceDirector()
    this.playedLookSeq = 0
    this.clipErrand = null
    this.answeredErrandSeq = 0
    return this.stance
  }

  /** The model went away; its director goes with it. */
  unload(): void {
    this.stance = undefined
    this.clipErrand = null
    this.answeredErrandSeq = 0
  }

  // --- The character mind's intents, as the conductor performs them on an MMD stage.

  /** Counts the mind's attend cause; a cursor window opens on the next director frame. */
  attend(intent: AttendIntent): void {
    this.attendInbox.receive(intent)
  }

  /**
   * The user's Stop walking: the next director frame drops the goal in progress and every queued one, and she stays
   * where she stops until something new asks her to walk. A clip she plays goes on; Stop clip ends that.
   */
  stopWalking(): void {
    this.stopWalkingSeq++
  }

  /**
   * A drag ended: the next director frame settles her where she was let go, even when it never saw the drag, and only a
   * cursor that moves afterwards walks her. `cursorX` is the release point on the ground line, in stage units. Call it
   * only for a press that became a drag.
   */
  dragEnded(cursorX: number | null): void {
    this.dragEnd = { seq: this.dragEnd.seq + 1, cursorX }
  }

  /** The mind's presence answer, which the director reads as `away`. */
  setAway(away: boolean): void {
    this.away = away
  }

  /** The mind's refractories as durations left; the director stamps them on its clock at its next frame. */
  setRefractory(remaining: RefractoryRemaining): void {
    this.refractoryInbox.receive(remaining)
  }

  /** The mind's settle: the director sits or rests her on it, and Natural ends a held posture. */
  setSettled(settled: boolean): void {
    this.settled = settled
    this.adapter?.settle(settled)
  }

  /** Seeds the current and every later Natural adapter from the mind's mood. */
  seedMood(source: () => Omit<MoodDose, 'id'>): void {
    this.moodSource = source
    this.adapter?.setMood(source())
  }

  /** An emotion episode the mind decided, for Natural. */
  setEmotion(episode: NaturalEpisode): void {
    this.adapter?.impulse(episode)
  }

  /** The mind's touch reaction: a poke starts at its point; a pet start lets the held hand reach Natural, and its end withdraws it. */
  reactToTouch(intent: TouchReactionIntent): void {
    if (intent.gesture === 'poke') {
      this.adapter?.poke(intent.region, intent.point, intent.surprise)
      return
    }
    this.petGranted = intent.phase === 'start'
    this.adapter?.setPet(this.petGranted ? this.petHand : null)
  }

  /** Sets or releases the held emotion on the conductor's clock, in seconds. */
  applyHolds(commands: HoldCommand[], now: number): void {
    this.holds.applyHolds(commands, now)
  }

  /**
   * The preview of the user's latest manual expression toggle (`selectManualHold`), or null. It outranks the mind's
   * hold while it lasts, and a model load does not release it.
   */
  setManualHold(hold: EmotionHold | null): void {
    this.holds.setManual(hold)
  }

  /** Releases the held emotion, so a newly loaded model never inherits a held face. */
  releaseHold(now: number): void {
    this.holds.applyHolds([{ emotion: null, strength: 0, holdSeconds: 0, until: 'hold' }], now)
  }

  onSpeech(event: SpeechEvent, turnId: string, now: number): void {
    this.holds.onSpeech(event, turnId, now)
  }

  setMuted(muted: boolean): void {
    this.holds.setMuted(muted)
  }

  setSlotSettings(settings: SlotLeaseSettings): void {
    this.holds.setSlotSettings(settings)
  }

  // --- The host's hand and the frame step.

  /** The hand the host's touch classifier holds on her, or null; Natural gets it only while the mind grants the pet. */
  holdPet(hand: { x: number, y: number } | null): void {
    this.petHand = hand && { ...hand }
    if (this.petGranted)
      this.adapter?.setPet(this.petHand)
  }

  /** Withdraws the hand and the grant, without a report the mind would answer; a later grant waits for a fresh hand. */
  withdrawPet(): void {
    this.petGranted = false
    this.petHand = null
    this.adapter?.setPet(null)
  }

  /** Advances Natural by `dt` seconds with the host's inputs and the emotion she holds at `nowSeconds`. */
  advanceNatural(dt: number, input: Omit<MMDNaturalInput, 'heldEmotion'>, nowSeconds: number): void {
    this.adapter?.advance(dt, { ...input, heldEmotion: this.holds.current(nowSeconds) })
  }

  /**
   * The frame step of the body: the director decides from the host's world and the mind's answers; a look it asks for
   * reaches Natural; and the body takes the locomotion goal. Returns the base motion for this frame (`null` for the rest
   * pose), whether it changed, and what the director stamped, for the mind. The host then answers Natural's errands with
   * `answerErrands`, once it has reported the frame.
   */
  direct(frame: MMDStageFrame): { motion: string | null, changed: boolean, reports: BodyDirectorReport[] } {
    const stance = this.stance
    if (!stance)
      throw new TypeError('The stage performer has no director; load a model first')
    const natural = this.adapter
    const base = stance.update({
      nowMs: frame.directorMs,
      performance: frame.performance,
      slots: frame.slots,
      idleMotionName: frame.idleMotionName,
      isRegistered: frame.isRegistered,
      baseEligible: frame.baseEligible,
      world: frame.world && { ...frame.world, ...frame.body.directorWorld, wander: this.wander() },
      idle: natural ? directorIdleStates(this.settled, natural.bodyFrame.intent.idle.behaviour) : undefined,
      interaction: {
        away: this.away,
        attend: this.attendInbox.atFrame(frame.directorMs),
        actionRequest: frame.actionRequest,
        actionFeedback: frame.actionFeedback,
        refractory: this.refractoryInbox.atFrame(frame.directorMs),
        dragging: frame.dragging,
        stopWalkingSeq: this.stopWalkingSeq,
        dragEnd: this.dragEnd,
      },
    })
    const look = stance.intent?.look
    if (look && look.seq > this.playedLookSeq) {
      this.playedLookSeq = look.seq
      natural?.look(look.target, look.holdMs / 1000)
    }
    // Sent every frame: the body drops a goal set while a clip owns the root, so the intent is the only source of truth.
    frame.body.setLocomotionGoal(stance.intent?.locomotion ?? null)
    return base
  }

  /**
   * Realises the unasked clips and wanders Natural's idle draw starts, and answers each once (idle agency ADR, amendment
   * of 2026-11-14), from this frame's director decision. The stage assembly's `answer-errands` slot calls it after the
   * host's `directed` step, because realising an unasked clip changes which clip the host reports as unasked.
   */
  answerErrands(directorMs: number): void {
    if (this.stance)
      this.realiseErrands(this.stance, directorMs)
  }

  /** Natural's wander errand while it runs, with the stay the mind drew for it, for `world.wander`; null otherwise. */
  private wander(): MMDStanceWorld['wander'] {
    const errand = this.adapter?.idleErrand
    // The mind draws every wander's stay with the errand, so its hold is set.
    return errand?.kind === 'wander' && errand.endedAt === null ? { seq: errand.seq, pick: errand.pick, lingerSeconds: errand.holdSeconds ?? 0 } : null
  }

  /**
   * An unasked clip goes through the host's clip request with the `idle` source, so the director still decides; a wander
   * reaches the director as `world.wander`, and its answer comes back in the director's diagnostics.
   */
  private realiseErrands(stance: MMDStanceDirector, directorMs: number): void {
    const adapter = this.adapter
    const errand = adapter?.idleErrand ?? null
    if (!adapter || errand === null || errand.endedAt !== null || errand.seq <= this.answeredErrandSeq)
      return
    const answer = (outcome: 'done' | 'refused') => {
      this.answeredErrandSeq = errand.seq
      this.clipErrand = null
      adapter.answerIdleErrand(errand.seq, outcome)
    }
    const diagnostics = stance.diagnostics
    if (errand.kind === 'wander') {
      // The errand runs through the walk and the stay, and ends when she leaves where it took her.
      const outcome = wanderErrandAnswer(diagnostics, errand.seq)
      if (outcome)
        answer(outcome)
      return
    }
    if (errand.kind !== 'idle-clip')
      return
    if (this.clipErrand?.seq === errand.seq) {
      // The director answers a request on the frame it reads it; a request that replaced this one also counts as a no.
      if (diagnostics.lastActionSeq >= this.clipErrand.performSeq)
        answer(diagnostics.performing?.seq === this.clipErrand.performSeq ? 'done' : 'refused')
      return
    }
    const performSeq = this.realiseIdleClip?.(errand, stance.intent, directorMs) ?? null
    if (performSeq === null) {
      answer('refused')
      return
    }
    this.clipErrand = { seq: errand.seq, performSeq }
  }
}
