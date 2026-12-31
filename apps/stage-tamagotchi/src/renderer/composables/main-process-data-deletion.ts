import type { HostDataDeletion, HostDataLeftover } from '@proj-airi/stage-ui/composables/host-data-deletion'

import { useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { HostDataLeftError } from '@proj-airi/stage-ui/composables/host-data-deletion'

import { electronApplyServerChannelConfig, windowHistoryBeforeErase, windowHistoryErase } from '../../shared/eventa'
import { homeAssistantSetConfig } from '../../shared/eventa/home-assistant'
import { goClearConfigurations } from '../../shared/eventa/opencode-go'
import { storedDataDeleteActivity } from '../../shared/eventa/stored-data'
import { useServerChannelSettingsStore } from '../stores/settings/server-channel'

/**
 * The host step of "Delete all data" for what the main process owns: the Home Assistant address and token, the
 * desktop server channel's address and token, the OpenCode Go keys, session logs, IO traces, computer-use captures, and
 * window history. A live inspection ends before the window deletes its own data.
 * "Reset provider settings" removes the OpenCode Go keys alone.
 */
export function createMainProcessDataDeletion(): HostDataDeletion {
  const setHomeAssistantConfig = useElectronEventaInvoke(homeAssistantSetConfig)
  const applyServerChannelConfig = useElectronEventaInvoke(electronApplyServerChannelConfig)
  const clearGoConfigurations = useElectronEventaInvoke(goClearConfigurations)
  const deleteActivityRecords = useElectronEventaInvoke(storedDataDeleteActivity)
  const endInspection = useElectronEventaInvoke(windowHistoryBeforeErase)
  const eraseWindowHistory = useElectronEventaInvoke(windowHistoryErase)

  /** Each step waits for the one before it, and the first failure skips the rest. */
  async function deleteOtherRecords() {
    // An empty address clears the stored token with it.
    await setHomeAssistantConfig({ baseUrl: '' })
    // An empty token makes the main process generate a new one, so the old token no longer opens the channel. This
    // window's settings then read the new config, so a later edit here cannot apply the old token again.
    await applyServerChannelConfig({ tlsConfig: null, hostname: '127.0.0.1', authToken: '' })
    await useServerChannelSettingsStore().refreshServerChannelConfig()
    await clearGoConfigurations()
    await deleteActivityRecords()
  }

  return {
    endAccess: () => endInspection(),
    all: async () => {
      // Recording must stop although another step fails or hangs, so this one starts first and waits for none.
      const [erased, others] = await Promise.allSettled([eraseWindowHistory(), deleteOtherRecords()])
      const otherFailures = others.status === 'rejected' ? [others.reason] : []
      // Without an answer from main, both parts can be left.
      const { historyDeleted, offSaved } = erased.status === 'fulfilled' ? erased.value : { historyDeleted: false, offSaved: false }
      const left: HostDataLeftover[] = []
      if (!historyDeleted)
        left.push('window-history')
      if (!offSaved)
        left.push('window-history-recording')
      if (left.length)
        throw new HostDataLeftError(left, otherFailures, erased.status === 'rejected' ? { cause: erased.reason } : undefined)
      if (otherFailures.length)
        throw otherFailures[0]
    },
    providerKeys: async () => {
      await clearGoConfigurations()
    },
  }
}
