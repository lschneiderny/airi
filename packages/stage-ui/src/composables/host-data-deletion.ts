import type { InjectionKey } from 'vue'

import { inject } from 'vue'

/** Deletes what the host keeps outside the renderer's storage, such as files its main process wrote. */
export interface HostDataDeletion {
  /** The host step of "Delete all data". */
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
