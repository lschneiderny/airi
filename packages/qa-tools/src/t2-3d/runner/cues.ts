import type { MotionTraceEvent } from '@proj-airi/motion-driver-humanoid/motion-trace'
import type { NaturalChatInput, NaturalMotionVoice } from '@proj-airi/motion-driver-natural/natural-motion'
import type { PerformanceState } from '@proj-airi/stage-shared/performance-state'
import type { MMDStanceWorld } from '@proj-airi/stage-ui-mmd/composables/mmd/stance'
import type { StagePerformanceConductor } from '@proj-airi/stage-ui/composables/performance/use-stage-performance-conductor'

import type { Motion3dCue, Motion3dMood } from '../scenarios'

import { defaultExpressionPerformanceSettings } from '@proj-airi/stage-shared/expression-performance'

/**
 * A hand resting on the mouse: a held scripted cursor circles its target by this visual angle, in radians, at this
 * rate. Natural's cursor attention keeps interest only while the cursor moves (`moveStep`, `restHold`), as a user's
 * cursor does in the app. The circle runs in angle space because cursors map to angles by `asin(x / 3)`, so an offset
 * in head widths would leave that domain at the 80-degree targets.
 */
const HAND = { radius: Math.PI / 180, hz: 1 }

/** Label prefix of the marker an `energy` cue records, followed by the level: `energy:0.05`. */
export const ENERGY_MARKER = 'energy:'
/** Label prefix of the marker a `mood` cue records, followed by `valence,arousal,tension`: `mood:0.8,0.8,0.15`. */
export const MOOD_MARKER = 'mood:'

/** The runner's 60 Hz frame counts: the warm-up's and the whole run's, warm-up included. */
export function runFrames(warmupSeconds: number, seconds: number): { warmupFrames: number, frames: number } {
  return { warmupFrames: Math.round(warmupSeconds * 60), frames: Math.round((warmupSeconds + seconds) * 60) }
}

/** Whether the runner applies a cue at scored second `at` on run frame `frame`, warm-up included. */
export function cueDue(at: number, frame: number, warmupSeconds: number): boolean {
  return at <= frame / 60 - warmupSeconds + 1e-9
}

/** The first run frame, warm-up included, on which the runner applies a cue at scored second `at`. */
export function cueFrame(at: number, warmupSeconds: number): number {
  // No frame before this one is due: its time is at least a frame short of the cue's.
  let frame = Math.max(0, Math.floor((at + warmupSeconds) * 60) - 1)
  while (!cueDue(at, frame, warmupSeconds))
    frame++
  return frame
}

/** The runner's synthetic clip; the driver only says when it claims and releases the arm. */
export interface Motion3dClipControl {
  claim: () => void
  release: () => void
}

/** What the cue player hands the run's stage (`Motion3dStage`). */
export interface Motion3dCueStage {
  /**
   * The app conductor's stimulus methods: every emotion, gesture, touch, chat unfold, and idle play reaches the
   * character mind as in the app, and the conductor's one dispatch performs the mind's answer.
   */
  readonly conductor: Pick<StagePerformanceConductor, 'emotion' | 'gesture' | 'touch' | 'chat' | 'idlePlay'>
  /** Holds the hand of a pet cue, which Natural gets only while the mind grants the pet; null withdraws it. */
  holdPet: (hand: { x: number, y: number } | null) => void
}

/**
 * Owns the scenario's mutable performer inputs and labels every applied cue. Emotion, gesture, touch, chat-unfold and
 * idle-play cues are stimuli for the run's character mind, sent as the motion lab's devtools would send them; the cue
 * player decides nothing about them.
 */
export class Motion3dCueDriver {
  directedLook = false
  cursor: { x: number, y: number } | null = null
  /** User energy for Natural and the body; 0.5 until an `energy` cue. */
  energy = 0.5
  /** The mood the body reads instead of Natural's; null until a `mood` cue. */
  bodyMood: Motion3dMood | null = null
  /** Natural's chat input; null until a `chat` cue shows the panel. */
  chat: NaturalChatInput | null = null
  private held: { readonly cursor: { readonly x: number, readonly y: number }, readonly since: number } | null = null
  debugGoal: MMDStanceWorld['debugGoal'] = null
  goalCancelled = false
  /** Set by a `hold` cue: the runner holds every bone the skeleton places, and her place, from then on. */
  holding = false
  /** The sum of the `hold-turn` cues so far: how far the held upper body has turned, degrees. */
  holdTurnDegrees = 0
  private sequence = 0
  private activity: PerformanceState = { mode: 'idle', attention: 'camera', away: false }
  private speech: { cue: Extract<Motion3dCue, { kind: 'voice' }>, start: number, peak: number } | null = null
  private currentVoice: NaturalMotionVoice = { speaking: false, speechActiveOrRecent: false, level: 0 }
  /** When the pet a `pet-start` cue holds started, on the run's clock. */
  private petSince: number | null = null

  constructor(
    private readonly stage: Motion3dCueStage,
    private readonly legLength: number,
    private readonly event: (event: MotionTraceEvent) => void,
    private readonly clip: Motion3dClipControl | null = null,
  ) {}

  get voice(): NaturalMotionVoice { return this.currentVoice }
  /**
   * The voice cue that plays and when it started, on the run's clock; a new object for each cue and null once it ends.
   * Its emphasis peaks are the stresses the app would find in the played audio before they sound.
   */
  get speaking(): { readonly cue: Extract<Motion3dCue, { kind: 'voice' }>, readonly start: number } | null { return this.speech }
  get performance(): PerformanceState {
    return { ...this.activity, mode: this.currentVoice.speaking ? 'talking' : this.activity.mode }
  }

  apply(cue: Motion3dCue, t: number): void {
    switch (cue.kind) {
      case 'gaze':
        this.directedLook = cue.directed === true && cue.cursor !== null
        this.cursor = cue.cursor
        this.held = cue.cursor && !this.directedLook ? { cursor: cue.cursor, since: t } : null
        this.activity.attention = cue.cursor ? 'cursor' : 'camera'
        this.event(cue.cursor
          ? { t, kind: 'gaze-jump', yaw: Math.asin(cue.cursor.x / 3), pitch: Math.asin(cue.cursor.y / 3), source: 'scenario' }
          : { t, kind: 'marker', label: 'gaze-clear' })
        // Trace v1 has no field for it, so a staged look is told apart from an ordinary attention request here.
        if (this.directedLook)
          this.event({ t, kind: 'marker', label: 'directed-look' })
        return
      case 'voice':
        this.speech = { cue, start: t, peak: 0 }
        this.event({ t, kind: 'marker', label: 'voice-start' })
        return
      case 'emotion':
        // The band's nominal, which the mind bands and jitters into an episode, or answers with nothing for a repeat.
        this.stage.conductor.emotion(cue.emotion, defaultExpressionPerformanceSettings.intensity[cue.band], 'devtools')
        this.event({ t, kind: 'emotion', emotion: cue.emotion, band: cue.band, phase: 'pulse', ...(cue.trialId ? { trialId: cue.trialId } : {}) })
        return
      case 'placebo':
        this.event({ t, kind: 'emotion', emotion: 'neutral', band: 'clear', phase: 'placebo', trialId: cue.trialId })
        return
      case 'gesture':
        this.stage.conductor.gesture(cue.gesture, cue.count ?? 1, 'devtools')
        this.event({ t, kind: 'gesture', gesture: cue.gesture })
        return
      case 'touch':
        switch (cue.touch) {
          case 'poke':
            this.stage.conductor.touch({ gesture: 'poke', region: cue.region, point: { x: cue.x, y: cue.y } })
            break
          case 'pet-start':
            this.petSince = t
            this.stage.holdPet({ x: cue.x, y: cue.y })
            this.stage.conductor.touch({ gesture: 'pet-start', region: 'head' })
            break
          case 'pet-end':
            if (this.petSince === null)
              throw new TypeError('a pet-end cue needs a pet-start cue before it')
            this.stage.conductor.touch({ gesture: 'pet-end', region: 'head', durationMs: (t - this.petSince) * 1000 })
            this.stage.holdPet(null)
            this.petSince = null
            break
          default: cue satisfies never
        }
        this.event({ t, kind: 'touch', touch: cue.touch, region: cue.region })
        return
      case 'goal':
        this.debugGoal = cue.x === null ? null : { seq: ++this.sequence, x: cue.x * this.legLength, urgency: cue.urgency }
        this.goalCancelled = cue.x === null
        this.event({ t, kind: 'goal', x: this.debugGoal?.x ?? null, urgency: this.debugGoal?.urgency ?? null })
        return
      case 'activity':
        this.activity.mode = cue.mode
        this.activity.away = cue.away ?? false
        this.event({ t, kind: 'mode', mode: this.activity.away ? 'away' : cue.mode })
        return
      case 'marker':
        this.event({ t, kind: 'marker', label: cue.label })
        return
      case 'energy':
        this.energy = cue.level
        this.event({ t, kind: 'marker', label: `${ENERGY_MARKER}${cue.level}` })
        return
      case 'mood':
        this.bodyMood = cue.mood
        this.event({ t, kind: 'marker', label: `${MOOD_MARKER}${cue.mood.valence},${cue.mood.arousal},${cue.mood.tension}` })
        return
      case 'chat': {
        this.chat = cue.target ? { target: { ...cue.target }, typing: false } : null
        // The mind answers an unfold with a read and an approach to the chat.
        if (cue.target && cue.unfold)
          this.stage.conductor.chat('unfold')
        this.event({ t, kind: 'marker', label: cue.target ? `chat:show${cue.unfold ? ':unfold' : ''}` : 'chat:hide' })
        return
      }
      case 'idle-play':
        this.stage.conductor.idlePlay(cue.act)
        this.event({ t, kind: 'marker', label: `play:${cue.act}` })
        return
      case 'clip-claim':
      case 'clip-release':
        if (!this.clip)
          throw new TypeError(`${cue.kind} needs the runner's clip`)
        if (cue.kind === 'clip-claim')
          this.clip.claim()
        else
          this.clip.release()
        this.event({ t, kind: 'marker', label: cue.kind })
        return
      case 'hold':
        this.holding = true
        this.event({ t, kind: 'marker', label: 'hold' })
        return
      case 'hold-turn':
        if (!this.holding)
          throw new TypeError('a hold-turn cue needs an earlier hold cue')
        this.holdTurnDegrees += cue.degrees
        this.event({ t, kind: 'marker', label: `hold-turn:${cue.degrees}` })
        return
      default:
        cue satisfies never
    }
  }

  step(t: number): void {
    if (this.held) {
      const phase = 2 * Math.PI * HAND.hz * (t - this.held.since)
      const yaw = Math.asin(this.held.cursor.x / 3) + HAND.radius * (Math.cos(phase) - 1) * Math.sign(this.held.cursor.x || 1)
      const pitch = Math.asin(this.held.cursor.y / 3) + HAND.radius * Math.sin(phase)
      this.cursor = { x: 3 * Math.sin(yaw), y: 3 * Math.sin(pitch) }
    }
    const speech = this.speech
    if (!speech)
      return
    const elapsed = t - speech.start
    while (speech.peak < speech.cue.emphasis.length && speech.cue.emphasis[speech.peak].at <= elapsed + 1e-9) {
      const peak = speech.cue.emphasis[speech.peak++]
      this.event({ t, kind: 'emphasis', strength: peak.strength, source: 'scenario' })
    }
    const speaking = elapsed + 1e-9 < speech.cue.seconds
    this.currentVoice = {
      speaking,
      speechActiveOrRecent: speaking,
      level: speaking ? speech.cue.envelope[Math.floor(elapsed * 60 + 1e-9)] ?? 0 : 0,
    }
    if (!speaking) {
      this.speech = null
      this.event({ t, kind: 'marker', label: 'voice-end' })
    }
  }
}
