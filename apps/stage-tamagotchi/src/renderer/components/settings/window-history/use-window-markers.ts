import type { WindowHistoryState, WindowMarkerList } from '../../../../shared/eventa'

import { useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { ref, shallowRef, watch } from 'vue'

import { windowHistoryMarkers } from '../../../../shared/eventa'

/** The saved window markers. They are read again when main says in `state` that they can have changed. */
export function useWindowMarkers(state: () => WindowHistoryState | undefined) {
  const read = useElectronEventaInvoke(windowHistoryMarkers)
  /** `undefined` until the first answer, and after a removal until the next one. Any other failed read keeps the last list. */
  const list = shallowRef<WindowMarkerList>()
  const failed = ref(false)
  let newest = 0

  /** Without `ifChanged`, main reads the disk again, for example because the user tries again. */
  async function load(request?: { ifChanged: true }): Promise<void> {
    newest += 1
    const call = newest
    const answer = await read(request).catch(() => null)
    // A slow read from before a clear must not bring its markers back.
    if (call !== newest)
      return
    failed.value = !answer
    if (answer)
      list.value = answer
  }

  watch([() => state()?.markersRevision, () => state()?.markerRemovals], ([revision, removals], [lastRevision, lastRemovals]) => {
    if (revision === undefined)
      return
    if (lastRevision === undefined) {
      void load()
      return
    }
    // The next answer can fail or come late, and a removed marker must not stay on screen until then.
    if (removals !== lastRemovals)
      list.value = undefined
    void load({ ifChanged: true })
  }, { immediate: true })
  return { list, failed, load }
}
