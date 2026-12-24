import { errorMessageFrom } from '@moeru/std'
import { electron, electronEvents } from '@proj-airi/electron-eventa'
import { followElectronMainState, useElectronEventaContext, useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { useHostCapabilitiesStore } from '@proj-airi/stage-shared/stores/host-capabilities'
import { onScopeDispose } from 'vue'

/** Keeps this window's capabilities current for the lifetime of its App scope. */
export function useHostCapabilitiesProducer() {
  const store = useHostCapabilitiesStore()
  const context = useElectronEventaContext()
  const get = useElectronEventaInvoke(electron.hostCapabilities.get)
  // Subscribe before requesting the snapshot: a runtime change wins over an older reply.
  const capabilities = followElectronMainState(context.value, electronEvents.hostCapabilities.changed, snapshot => store.set(snapshot))
  onScopeDispose(capabilities.stop)
  void capabilities.read(get).catch(error => console.warn('[HostCapabilities] Failed to read the host snapshot:', errorMessageFrom(error)))
}
