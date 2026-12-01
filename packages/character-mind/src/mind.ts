import type { MoodLevel } from './mood'
import type { RefractoryRemaining } from './refractory'
import type { MindIntent, MindRandom, MindSlowState, MindState, MindStimulus, Refusal } from './types'

import { moodLevelAt } from './mood'
import { seededRandom } from './random'
import { refractoryRemaining } from './refractory'
import { initialMindState, step } from './step'

/** One call of the core, as a listener sees it. */
export interface MindStep { atMs: number, stimuli: readonly MindStimulus[], intents: readonly MindIntent[], refusals: readonly Refusal[], state: MindState }

/**
 * The shell around {@link step}: it owns the clock, the random source, and the state. The app constructs one, in the
 * window's `useCharacterMindStore`. It persists nothing itself: the host saves `state.slow` and hands it back through
 * the `slow` option or {@link reset}; everything else starts from the initial state.
 */
export class CharacterMind {
  private current: MindState
  private previousAtMs = Number.NEGATIVE_INFINITY
  private readonly clock: () => number
  private readonly rng: MindRandom
  private readonly listeners = new Set<(step: MindStep) => void>()
  /** Steps that listeners have yet to see, oldest first; a listener that steps the mind queues its step here. */
  private readonly unheard: MindStep[] = []
  private notifying = false

  /** `seed` starts the random source; `clock` returns epoch milliseconds; `slow` is the slow state the host loaded. */
  constructor(options: { seed: number, clock?: () => number, slow?: MindSlowState }) {
    this.clock = options.clock ?? Date.now
    this.rng = seededRandom(options.seed)
    this.current = initialMindState(options.slow)
  }

  get state(): MindState {
    return this.current
  }

  /**
   * Starts the mind over from `slow`, for a host that loaded another slow state. The random stream continues, and the
   * clock stays monotonic: the next step is never earlier than the last one. Listeners stay and see no step for it.
   */
  reset(slow: MindSlowState): void {
    this.current = initialMindState(slow)
  }

  /** Answers the stimuli now and returns the intents. */
  receive(...stimuli: MindStimulus[]): MindIntent[] {
    // The rules drop a stimulus older than the last one, so a clock that steps back must not reach them.
    const atMs = Math.max(this.previousAtMs, this.clock())
    this.previousAtMs = atMs
    const { state, intents, refusals } = step(this.current, stimuli, atMs, this.rng)
    this.current = state
    this.unheard.push({ atMs, stimuli, intents, refusals, state })
    if (!this.notifying)
      this.notify()

    return intents
  }

  /**
   * Her fast mood decayed to now, to seed a Natural performer that attaches, is rebuilt, or becomes Natural again. A
   * performer reads it once at that moment and decays its copy on its own clock afterwards; it is not a frame input.
   */
  moodLevel(): MoodLevel {
    return moodLevelAt(this.current.mood, Math.max(this.previousAtMs, this.clock()))
  }

  /**
   * Her director refractories left now, to seed a stage that attaches or gains a body. The stage stamps them once on its
   * director clock; it is not a frame input.
   */
  refractories(): RefractoryRemaining {
    return refractoryRemaining(this.current.refractory, Math.max(this.previousAtMs, this.clock()))
  }

  /** Hands every listener each step in order, so a step a listener causes reaches them after the step that caused it. */
  private notify() {
    this.notifying = true
    try {
      for (let next = this.unheard.shift(); next; next = this.unheard.shift()) {
        for (const listener of this.listeners)
          listener(next)
      }
    }
    finally {
      this.notifying = false
      this.unheard.length = 0
    }
  }

  /**
   * Calls the listener after every step, in step order: a step a listener causes reaches every listener after the step
   * it answers. Returns the function that stops it.
   */
  onStep(listener: (step: MindStep) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
}
