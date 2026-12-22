import type { PiniaPlugin } from 'pinia'
import type { SyncedOptions } from 'pinia-plugin-synced'
import type { Plugin } from 'vue'

import { createSyncedPiniaPlugin } from 'pinia-plugin-synced'

import { answerFlushRequests, settleClientStorage } from '../../persistence/window-flush'
import { onPageHide } from '../page-hide'
import { deserializeFollowerSnapshot } from './replicated-chat-history'
import { injectKeyPiniaSynced } from './synced-context'

export { injectKeyPiniaSynced, syncedRoles, usePiniaSynced } from './synced-context'

export type { LeadershipMode } from 'pinia-plugin-synced'

/**
 * Creates the Vue and Pinia plugins for one Stage synchronization runtime.
 *
 * Install both plugins on the same application. The Vue plugin provides the
 * runtime to components and releases its election channel when the page or
 * Vue application ends.
 *
 * Windows replicate only with windows of the same local profile. A window that still runs the profile before a
 * switch must not send its stores to a window of the new profile, because each window writes them into its own
 * profile database.
 *
 * @param options.profileId The boot profile of this renderer, from `bootstrapClientStorage()`.
 * @param options.leadership Leadership policy for this renderer. Defaults to the plugin's follower-preferred mode.
 */
export function setupSynced(options: Pick<SyncedOptions, 'leadership'> & { profileId: string }): { pinia: PiniaPlugin, vue: Plugin } {
  const { profileId, ...syncedOptions } = options
  const runtime = createSyncedPiniaPlugin({
    namespace: `airi:stage:pinia:${profileId}`,
    // Chat and image-generation actions can outlive the plugin's 30-second
    // default. Keep the timeout aligned with the previous Electron coordinator.
    callTimeout: 5 * 60 * 1000,
    // A completed operation record answers only a caller that retries its call, and the plugin keeps every record
    // younger than `callTimeout` for that. An older record answers no caller, so none is kept past that window. The
    // default kept the newest 128, whose results grew the replicated state.
    commandHistoryLimit: 1,
    ...syncedOptions,
    ...(syncedOptions.leadership === 'follower-only' ? { deserialize: deserializeFollowerSnapshot } : {}),
    onError(error) {
      console.error('[stage-synced-pinia] Synchronization failed:', error)
    },
  })

  let disposed = false
  let stopPageHide: (() => void) | undefined
  let stopFlushAnswers: (() => void) | undefined
  const dispose = () => {
    if (disposed)
      return

    disposed = true
    stopPageHide?.()
    stopFlushAnswers?.()
    runtime.dispose()
  }

  const vue: Plugin = {
    install(app) {
      app.provide(injectKeyPiniaSynced, runtime)
      // A deletion in another window first commits the writes that wait in this one.
      stopFlushAnswers = answerFlushRequests(settleClientStorage)
      // The runtime closes after the window's hosts are released; see onPageHide.
      stopPageHide = onPageHide('dispose-runtime', dispose)
      app.onUnmount(dispose)
    },
  }

  return {
    pinia: runtime.plugin,
    vue,
  }
}
