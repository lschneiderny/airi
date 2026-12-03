import type { EffectScope } from 'vue'

import { errorMessageFrom } from '@moeru/std'
import { effectScope } from 'vue'

/** The part of the synced Pinia runtime that a tenure reads: the leader role, reported at once and on each change. */
export interface LeadershipSource {
  onLeadershipChange: (listener: (isLeader: boolean) => void) => () => void
}

/** Work that a window runs only while it leads. */
export interface LeaderTenureHolder {
  /**
   * Starts the holder's leader work for one term. It runs inside `term`, so the watches it creates and the
   * `onScopeDispose` callbacks it registers end with the term. Work that continues after an `await` checks
   * `term.active` first, and creates watches through `term.run`.
   */
  lead: (term: EffectScope) => void
}

/**
 * Runs a window's leader work for each leadership term. A term starts when the window becomes the leader and ends when
 * it stops leading or the tenure is disposed. Each term gives every holder a new scope. Holders start in the order
 * given and stop in the reverse order, so a holder may rely on every holder before it during its whole term.
 *
 * A holder whose `lead` throws keeps its scope until the term ends, and the holders after it still start. A holder
 * whose stop throws does not keep the holders before it from stopping.
 */
export class LeaderTenure {
  /** The scopes of the current term in start order, or `undefined` while the window does not lead. */
  private terms: EffectScope[] | undefined
  private readonly stopListening: () => void

  constructor(leadership: LeadershipSource, private readonly holders: readonly LeaderTenureHolder[]) {
    // The runtime calls the listener at once with the current role, so a window that already leads starts here.
    this.stopListening = leadership.onLeadershipChange(isLeader => isLeader ? this.start() : this.stop())
  }

  /** Stops listening for leadership, then ends the current term. */
  dispose() {
    this.stopListening()
    this.stop()
  }

  private start() {
    if (this.terms)
      return
    const terms: EffectScope[] = []
    this.terms = terms
    for (const holder of this.holders) {
      // Detached: the term belongs to the tenure, not to the component or store scope that is active when it starts.
      const term = effectScope(true)
      terms.push(term)
      try {
        term.run(() => holder.lead(term))
      }
      catch (error) {
        console.error('[leader-tenure] A holder failed to start leading:', errorMessageFrom(error) ?? 'unknown error')
      }
    }
  }

  private stop() {
    const terms = this.terms
    if (!terms)
      return
    this.terms = undefined
    for (const term of terms.toReversed()) {
      // A failing stop must not keep the holders before it, such as the character state's final save, from stopping.
      try {
        term.stop()
      }
      catch (error) {
        console.error('[leader-tenure] A holder failed to stop leading:', errorMessageFrom(error) ?? 'unknown error')
      }
    }
  }
}
