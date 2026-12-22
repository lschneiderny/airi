import type { ElectronServerChannelConfig } from '../../../shared/eventa'

import { errorMessageFrom } from '@moeru/std'
import { useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { defineDeviceSetting, useDeviceSetting } from '@proj-airi/stage-shared/storage'
import { defineStore } from 'pinia'
import { shallowRef, watch } from 'vue'
import { toast } from 'vue-sonner'

import {
  electronApplyServerChannelConfig,
  electronGetServerChannelConfig,

} from '../../../shared/eventa'

// The settings that this module reads and writes.
defineDeviceSetting('server-channel', 'hostname')
defineDeviceSetting('server-channel', 'auth-token')
defineDeviceSetting('server-channel', 'websocket-tls-config')

export const useServerChannelSettingsStore = defineStore('tamagotchi-server-channel-settings', () => {
  // The main process owns this config, and the watcher below applies every change of these values to it. A window that
  // followed the values that other windows store would apply their changes too. "Delete all data" removes the stored
  // token, which each window then applies as an empty token that the main process replaces with a new one, so the
  // windows would apply each other's tokens without end. A window reads the config from the main process instead.
  const storage = { listenToChanges: false }
  const tlsConfig = useDeviceSetting<{ cert?: string, key?: string, passphrase?: string } | null | undefined>('server-channel.websocket-tls-config', null, storage)
  const hostname = useDeviceSetting<string>('server-channel.hostname', '127.0.0.1', storage)
  const authToken = useDeviceSetting<string>('server-channel.auth-token', '', storage)
  const lastApplyError = shallowRef<string | null>(null)
  const appliedConfig = shallowRef<ElectronServerChannelConfig>()

  const getServerChannelConfig = useElectronEventaInvoke(electronGetServerChannelConfig)
  const applyServerChannelConfig = useElectronEventaInvoke(electronApplyServerChannelConfig)

  function syncConfigFromServer(config: ElectronServerChannelConfig) {
    tlsConfig.value = config.tlsConfig ?? null
    if (config.hostname !== undefined) {
      hostname.value = config.hostname
    }
    if (config.authToken !== undefined) {
      authToken.value = config.authToken
    }
    // This snapshot changes only after the main process accepts the config.
    // Consumers that read runtime state must not react to the optimistic fields above.
    appliedConfig.value = config
  }

  // The watcher callback runs after the synchronous writes in `syncConfigFromServer` and in the rollback.
  // A flag that these writes set and reset is already cleared when the callback runs.
  // Compare with the accepted config instead, so that these writes do not start another apply.
  function matchesAppliedConfig(nextTls: typeof tlsConfig.value, nextHost: string, nextAuth: string) {
    const applied = appliedConfig.value
    return applied !== undefined
      && Boolean(nextTls) === Boolean(applied.tlsConfig)
      && nextHost === applied.hostname
      && nextAuth === applied.authToken
  }

  async function refreshServerChannelConfig() {
    const config = await getServerChannelConfig()
    syncConfigFromServer(config)
    return config
  }

  watch([tlsConfig, hostname, authToken], async ([newTls, newHost, newAuth], [oldTls, oldHost, oldAuth]) => {
    if (matchesAppliedConfig(newTls, newHost, newAuth) || (JSON.stringify(newTls) === JSON.stringify(oldTls) && newHost === oldHost && newAuth === oldAuth)) {
      return
    }

    lastApplyError.value = null

    try {
      // Only what changed here since the last answer of the main process. Another window can have replaced the token
      // meanwhile, as "Delete all data" does, and this window must not bring the old one back.
      const known = appliedConfig.value ?? { tlsConfig: oldTls, hostname: oldHost, authToken: oldAuth }
      const config = await applyServerChannelConfig({
        ...(Boolean(newTls) !== Boolean(known.tlsConfig) && { tlsConfig: newTls ? {} : null }),
        ...(newHost !== known.hostname && { hostname: newHost }),
        ...(newAuth !== known.authToken && { authToken: newAuth }),
      })
      syncConfigFromServer(config)
    }
    catch (error) {
      const message = errorMessageFrom(error) ?? 'Failed to apply WebSocket security setting'
      lastApplyError.value = message

      const rollback = appliedConfig.value
      tlsConfig.value = rollback ? rollback.tlsConfig ?? null : oldTls
      hostname.value = rollback?.hostname ?? oldHost
      authToken.value = rollback?.authToken ?? oldAuth

      // One id keeps one toast for this setting. A new failure replaces the earlier toast.
      toast.error(message, { id: 'server-channel-apply-error' })
    }
  })

  void refreshServerChannelConfig()

  return {
    lastApplyError,
    appliedConfig,
    refreshServerChannelConfig,
    tlsConfig,
    hostname,
    authToken,
  }
})
