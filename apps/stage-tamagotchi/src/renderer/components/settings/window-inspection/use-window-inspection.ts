import type { CaptureSelection, InspectionView } from '../../../../shared/eventa'
import type { WindowInspectionRefusal } from './notice'

import { followElectronMainState, useElectronEventaContext, useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { onScopeDispose, ref, shallowRef } from 'vue'

import { windowInspectionChanged, windowInspectionClearSelection, windowInspectionGet, windowInspectionRenew, windowInspectionSelect, windowInspectionShowReview, windowInspectionStart, windowInspectionStop } from '../../../../shared/eventa'

type WindowInspectionAction = 'start' | 'renew' | 'stop' | 'reload'

/** The live inspection as main reports it, and the actions on it. Every window shows the same session. */
export function useWindowInspection() {
  const context = useElectronEventaContext()
  const get = useElectronEventaInvoke(windowInspectionGet)
  const start = useElectronEventaInvoke(windowInspectionStart)
  const renew = useElectronEventaInvoke(windowInspectionRenew)
  const stop = useElectronEventaInvoke(windowInspectionStop)
  const selectWindow = useElectronEventaInvoke(windowInspectionSelect)
  const clearWindows = useElectronEventaInvoke(windowInspectionClearSelection)
  const bringReview = useElectronEventaInvoke(windowInspectionShowReview)

  /** `undefined` until main answers. */
  const state = shallowRef<InspectionView>()
  /** The answer to the last action of this window. It goes when a session starts, is renewed, or ends anywhere. */
  const refusal = shallowRef<WindowInspectionRefusal | null>(null)
  /** Main did not take the last request, so `state` can be wrong. */
  const unreachable = ref(false)

  const follow = () => followElectronMainState(context.value, windowInspectionChanged, (next) => {
    if (next.expiresAtMs !== state.value?.expiresAtMs)
      refusal.value = null
    state.value = next
    unreachable.value = false
  })
  let followed = follow()
  let closed = false
  onScopeDispose(() => {
    closed = true
    followed.stop()
  })

  function reload(): Promise<void> {
    followed.stop()
    followed = follow()
    return followed.read(get)
  }

  const actions: Record<WindowInspectionAction, () => Promise<void>> = {
    start: async () => {
      const reason = await start()
      refusal.value = reason && { action: 'start', reason }
    },
    renew: async () => {
      const reason = await renew()
      refusal.value = reason && { action: 'renew', reason }
    },
    stop: async () => {
      await stop()
      // Main announces nothing when no session was on, so a page that lost the state has to ask for it.
      if (unreachable.value && !closed)
        await reload()
    },
    reload,
  }

  async function attempt(action: () => Promise<void>): Promise<void> {
    refusal.value = null
    try {
      await action()
      unreachable.value = false
    }
    catch {
      unreachable.value = true
    }
  }

  const run = (action: WindowInspectionAction): Promise<void> => attempt(actions[action])

  void run('reload')
  return {
    state,
    refusal,
    unreachable,
    run,
    /** Selects a window for screenshots, or removes it. `state` tells what main made of it. */
    select: (selection: CaptureSelection) => attempt(() => selectWindow(selection)),
    clearSelection: () => attempt(clearWindows),
    /** Brings the review of the screenshot that waits to the front. */
    showReview: () => attempt(bringReview),
  }
}
