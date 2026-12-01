import type { VoiceRun, VoiceView } from '@proj-airi/character-mind'
import type { SavedGateMemory, UrgeGateMemory } from '@proj-airi/stage-shared/situation'

import type { VoiceStimulus } from '../../composables/performance/mind-voice'

import { userGateMemoryOf } from '@proj-airi/stage-shared/situation'

type Send = (stimulus: VoiceStimulus) => void

/** A report the mind applies at its own clock, once it holds the run's gate memory. */
type VoiceReport = Extract<VoiceStimulus, { kind: 'user-turn' | 'voice-outcome' }>

/**
 * The situation store's side of the voice run protocol. A run starts at each promotion and at "Delete all data"; the
 * mind restores its gate memory at its first tick of a run. Until a connected mind received that tick, reports are
 * held, at most one of each kind, and they follow the tick in the order they arrived. What the mind publishes is
 * accepted only from the current run while it runs, and its user slice becomes the run's, which a reloaded mind
 * restores from.
 */
export class VoiceRunLink {
  /** Replaced, never mutated, so a view sent to the mind keeps the run it was built in. */
  #run: VoiceRun = { id: 0, user: null }
  #running = false
  #memory: UrgeGateMemory | null = null
  #mind: { send: Send, tickedRun: number | null } | undefined
  #held: VoiceReport[] = []

  /** The run: its id and the user's slice, from the last memory a mind published in it, else the slice saved at its start. */
  get run(): VoiceRun {
    return this.#run
  }

  /** The last gate memory the mind published in this run. */
  get memory(): UrgeGateMemory | null {
    return this.#memory
  }

  /** The user's slice to save, the floor and the ritual day; undefined before a mind published a memory in this run. */
  get saved(): SavedGateMemory | undefined {
    return this.#memory ? { lastFireAtMs: this.#memory.lastFireAtMs, day: this.#memory.day } : undefined
  }

  /** The connected mind, while the run runs. */
  get mind(): Send | undefined {
    return this.#running ? this.#mind?.send : undefined
  }

  /** Starts a new run that eases in again but restores the user's saved floor and ritual day; the hourly cap restarts. */
  start(saved: SavedGateMemory | null) {
    this.#running = true
    this.#run = { id: this.#run.id + 1, user: saved && { ...saved, fires: [] } }
    this.#memory = null
  }

  stop() {
    this.#running = false
    this.#run = { ...this.#run, user: null }
    this.#memory = null
  }

  /** "Delete all data": a new run without the user's slice, and the reports held from before it are gone. */
  forget() {
    this.#run = { id: this.#run.id + 1, user: null }
    this.#memory = null
    this.#held = []
  }

  /** Drops the held reports, at demotion. */
  dropReports() {
    this.#held = []
  }

  /** Connects a mind; the newest connection wins. The returned disconnect answers whether it disconnected this one. */
  connect(send: Send): () => boolean {
    const connection: { send: Send, tickedRun: number | null } = { send, tickedRun: null }
    this.#mind = connection
    return () => {
      if (this.#mind !== connection)
        return false
      this.#mind = undefined
      return true
    }
  }

  /**
   * Sends the connected mind a tick, which restores its gate memory when the run is new to it, then the held reports.
   * Returns whether a mind received it. `view` is built only when a mind receives the tick.
   */
  tick(forceTiming: boolean, view: () => VoiceView): boolean {
    const connected = this.#mind
    if (!connected || !this.#running)
      return false
    connected.send({ kind: 'voice-tick', forceTiming, view: view() })
    connected.tickedRun = this.#run.id
    // A mind that a newer connection replaced during the tick gets no replay; the newer one receives it after its tick.
    if (this.#held.length > 0 && this.#mind === connected) {
      const replay = this.#held
      this.#held = []
      for (const stimulus of replay)
        connected.send(stimulus)
    }
    return true
  }

  /** Tells the mind of a report, or holds it until a mind that holds this run's gate memory can receive it. */
  report(stimulus: VoiceReport) {
    if (this.#mind && this.#mind.tickedRun === this.#run.id)
      this.#mind.send(stimulus)
    else
      this.#held = [...this.#held.filter(entry => entry.kind !== stimulus.kind), stimulus]
  }

  /** Keeps a memory the mind published in the current run while it runs, and answers whether it did. */
  accept(update: { runId: number, memory: UrgeGateMemory }): boolean {
    if (!this.#running || update.runId !== this.#run.id)
      return false
    this.#memory = update.memory
    this.#run = { ...this.#run, user: userGateMemoryOf(update.memory) }
    return true
  }
}
