import type { CharacterMind, MindIntent, MindStep, MindStimulus, VoiceLine } from '@proj-airi/character-mind'
import type { GateOutcome, ReturnObservation, TouchObservation, TouchVoiceView, UrgeGateDecision, UrgeGateMemory, WakeObservation } from '@proj-airi/stage-shared/situation'

import { errorMessageFrom } from '@moeru/std'
import { nextVoiceWakeAt } from '@proj-airi/character-mind'

/** The stimuli the voice port sends to the connected mind. A `voice-outcome` reports a touch line the port no longer tracked. */
export type VoiceStimulus = Extract<MindStimulus, { kind: 'voice-tick' | 'user-turn' | 'voice-request' | 'notice-request' | 'voice-outcome' }>

/**
 * The voice channel the mind can reach: the leader's situation store. It senses and folds the situation, runs the
 * lines the mind decides, and stores what the mind publishes; the mind decides whether and when she speaks.
 */
export interface VoicePort {
  /** Records the touch in the situation and returns what the mind may see of it, or null when nobody could speak a line. */
  observeTouch: (observation: TouchObservation) => TouchVoiceView | null
  /** Records a return or a desktop wake in the situation. Does nothing in a follower window. */
  observeReturn: (observation: ReturnObservation | WakeObservation) => void
  /**
   * Starts the line's turn and resolves with what became of it: at the first spoken literal, at a decline, or with
   * the turn's result. Resolves `refused` without sending while another unprompted turn is pending, and `failed` in
   * a follower window, while the gate loop does not run, or when a touch line's event is gone.
   */
  speak: (turnId: string, line: VoiceLine) => Promise<GateOutcome | 'refused'>
  /** Cancels the chat turn of a widget line that has not spoken by its caller's deadline; its caller gets `cancelled`. */
  cancel: (turnId: string) => void
  /** Answers the caller of a widget request that the mind gave up before it started, with `cancelled`. */
  drop: (turnId: string) => void
  /**
   * Mirrors, saves, and publishes the voice state after a step that touched it. `wakeAtMs` is the mind's next widget
   * deadline, or null without one: the port ticks the mind then, so the deadline does not wait for the next interval.
   */
  publishVoice: (update: { runId: number, memory: UrgeGateMemory, decision: UrgeGateDecision | null, wakeAtMs: number | null }) => void
  /** Hands the port the mind's way to send it a voice stimulus. The newest connection wins; the result disconnects. */
  connect: (send: (stimulus: VoiceStimulus) => void) => () => void
}

/**
 * The voice side of one character mind. It listens to every step, whoever stepped the mind: after a step that changed
 * the voice state it publishes the new gate memory and gate decision, and it runs the step's voice intents. A `speak`
 * intent's outcome returns to the mind as a `voice-outcome` stimulus with the same `turnId`. The cues around a line are
 * stage intents, which the mind's host routes.
 */
export class MindVoice {
  private readonly stop: () => void
  /** The voice state after the step before, which the next step's is compared with. */
  private previous: MindStep['state']['voice']

  constructor(
    private readonly mind: CharacterMind,
    private readonly voice: () => VoicePort | undefined,
  ) {
    this.previous = mind.state.voice
    this.stop = mind.onStep(step => this.follow(step))
  }

  /** Answers one stimulus of the voice port; its intents run like those of any other step. */
  answer(stimulus: VoiceStimulus): void {
    this.mind.receive(stimulus)
  }

  dispose(): void {
    this.stop()
  }

  private follow({ intents, state }: MindStep) {
    const before = this.previous
    const after = state.voice
    this.previous = after
    const decision = after.lastGate !== before.lastGate ? after.lastGate : null
    const wakeAtMs = nextVoiceWakeAt(after)
    if (after.gate !== null && after.runId !== null && (after.gate !== before.gate || decision !== null || wakeAtMs !== nextVoiceWakeAt(before)))
      this.voice()?.publishVoice({ runId: after.runId, memory: after.gate, decision, wakeAtMs })
    for (const intent of intents) {
      if (intent.kind === 'speak')
        void this.speak(intent)
      else if (intent.kind === 'cancel')
        this.voice()?.cancel(intent.turnId)
      else if (intent.kind === 'drop')
        this.voice()?.drop(intent.turnId)
    }
  }

  /** Runs the line and tells the mind what became of it, so its line always settles. */
  async speak(intent: Extract<MindIntent, { kind: 'speak' }>): Promise<void> {
    let outcome: GateOutcome | 'refused' = 'failed'
    try {
      outcome = await this.voice()?.speak(intent.turnId, intent.line) ?? 'failed'
    }
    catch (error) {
      console.error('[mind-voice] Voice line failed:', errorMessageFrom(error) ?? 'unknown error')
    }
    this.mind.receive({ kind: 'voice-outcome', turnId: intent.turnId, outcome })
  }
}
