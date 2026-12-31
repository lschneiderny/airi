import type { InjectionKey } from 'vue'

import { inject } from 'vue'

/**
 * Data of the host that the Data settings page names when it is left.
 *
 * - `window-history`: some of the recorded window history.
 * - `window-history-recording`: the saved choice to record it, so recording can start again with the app.
 */
export type HostDataLeftover = 'window-history' | 'window-history-recording'

/** The host step could not delete data that the user has to hear of by name. `errors` holds the failures of its other parts. */
export class HostDataLeftError extends AggregateError {
  constructor(readonly left: HostDataLeftover[], otherFailures: unknown[], options?: ErrorOptions) {
    super(otherFailures, `The host could not delete: ${left.join(', ')}.`, options)
    this.name = 'HostDataLeftError'
  }
}

/** Deletes what the host keeps outside the renderer's storage, such as files its main process wrote. */
export interface HostDataDeletion {
  /**
   * Ends what lets another program read the data, such as a live inspection. "Delete all data" runs it before it deletes
   * anything, and only when it may start.
   */
  endAccess: () => Promise<void>
  /** The last host step of "Delete all data". Rejects with a {@link HostDataLeftError} when it can name what is left. */
  all: () => Promise<void>
  /** The host step of "Reset provider settings": the provider keys alone. */
  providerKeys: () => Promise<void>
}

/**
 * The host steps of the Data settings page. The host provides it once at the app level, so the Data settings page and the
 * QA bridge run the same steps. A host without data outside the renderer (web) provides nothing.
 *
 * This module does not import the stores, so the host app entry can provide the steps cheaply.
 */
export const hostDataDeletionKey: InjectionKey<HostDataDeletion> = Symbol('@proj-airi/stage-ui/host-data-deletion')

/** Reads the host steps. Call it in a component setup that the host app renders, so the injection resolves. */
export function useHostDataDeletion(): HostDataDeletion | undefined {
  return inject(hostDataDeletionKey, undefined)
}
