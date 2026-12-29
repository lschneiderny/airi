import type { WindowHistoryState, WindowMarkerList } from '../../../../shared/eventa'

import { useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { ref, shallowRef, watch } from 'vue'

import { windowHistoryMarkers } from '../../../../shared/eventa'

/** The saved window markers. They are read again when main says in `state` that they can have changed. */
export function useWindowMarkers(state: () => WindowHistoryState | undefined) {
  const read = useElectronEventaInvoke(windowHistoryMarkers)
  /** `undefined` until the first answer. A failed read keeps the last list. */
  const list = shallowRef<WindowMarkerList>()
  const failed = ref(false)
  let newest = 0

  async function load(): Promise<void> {
    newest += 1
    const call = newest
    const answer = await read().catch(() => null)
    // A slow read from before a clear must not bring its markers back.
    if (call !== newest)
      return
    failed.value = !answer
    if (answer)
      list.value = answer
  }

  watch(() => state()?.markersRevision, revision => revision !== undefined && void load(), { immediate: true })
  return { list, failed, load }
}
