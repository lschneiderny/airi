import type { WindowHistoryState } from '../../../../shared/eventa'
import type { WindowHistoryNoticeAction } from './notice'

import { followElectronMainState, useElectronEventaContext, useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { onScopeDispose, ref, shallowRef } from 'vue'

import { windowHistoryChanged, windowHistoryClear, windowHistoryGet, windowHistoryMark, windowHistoryRetry, windowHistorySetEnabled } from '../../../../shared/eventa'

/** Everything the section can do. `clear` deletes the history, so only a confirmed press may run it. */
type WindowHistoryAction = WindowHistoryNoticeAction | 'clear' | 'mark'

/**
 * The state of window history from main, and the actions on it. Every window shows the same state.
 *
 * No action waits for another one, so a stop goes out while a start or a clear is still under way. The outcome comes
 * with the state, never with the answer to an action.
 */
export function useWindowHistory() {
  const context = useElectronEventaContext()
  const get = useElectronEventaInvoke(windowHistoryGet)
  const setEnabled = useElectronEventaInvoke(windowHistorySetEnabled)
  const clear = useElectronEventaInvoke(windowHistoryClear)
  const retry = useElectronEventaInvoke(windowHistoryRetry)
  const mark = useElectronEventaInvoke(windowHistoryMark)

  /** `undefined` until main answers. */
  const state = shallowRef<WindowHistoryState>()
  /** Main did not take the last request, so `state` can be wrong. */
  const unreachable = ref(false)

  const follow = () => followElectronMainState(context.value, windowHistoryChanged, (next) => {
    state.value = next
    unreachable.value = false
  })
  let followed = follow()
  onScopeDispose(() => followed.stop())

  async function send(request: () => Promise<void>): Promise<void> {
    try {
      await request()
    }
    catch {
      unreachable.value = true
    }
  }

  function load(): Promise<void> {
    followed.stop()
    followed = follow()
    return send(() => followed.read(get))
  }

  const actions: Record<WindowHistoryAction, () => Promise<void>> = {
    'start': () => send(() => setEnabled({ enabled: true })),
    'stop': () => send(() => setEnabled({ enabled: false })),
    'save-off': () => send(() => setEnabled({ enabled: false })),
    'clear': () => send(() => clear()),
    'retry': () => send(() => retry()),
    'mark': () => send(() => mark()),
    'reload': load,
  }

  void load()
  return { state, unreachable, run: (action: WindowHistoryAction) => actions[action]() }
}
