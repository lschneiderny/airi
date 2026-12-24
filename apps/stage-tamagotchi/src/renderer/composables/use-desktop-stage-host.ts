import type { DesktopStageHost } from '@proj-airi/stage-ui/components/scenarios/settings/model-settings/desktop-stage'
import type { Ref } from 'vue'

import type { StageHostState } from '../../shared/eventa'

import { errorMessageFrom } from '@moeru/std'
import { followElectronMainState, useElectronEventaContext, useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { desktopStageNeedsRelaunch } from '@proj-airi/stage-ui/components/scenarios/settings/model-settings/desktop-stage'
import { computed, onScopeDispose, shallowRef } from 'vue'

import {
  electronStageGetState,
  electronStageRelaunch,
  electronStageSetExperimental,
  electronStageSetFollowMe,
  electronStageSetHomeDisplay,
  electronStageStateChanged,
} from '../../shared/eventa'

export interface DesktopStageSettingsHost {
  host: DesktopStageHost
  /**
   * True while the desktop stage cannot show the stage model (neither MMD nor Live2D) and the desktop stage setting is on
   * or the desktop stage runs. The next launch builds the classic window; the page shows
   * `settings.mmd.stage.non-mmd-notice`.
   */
  unsupportedRendererNotice: Readonly<Ref<boolean>>
  /** True while the next launch would build a different host than the running one, so a relaunch is needed. */
  needsRelaunch: Readonly<Ref<boolean>>
}

/**
 * Implements the desktop stage settings port over the stage eventa contracts, for the settings window.
 *
 * Only an MMD or a Live2D model can stand on the desktop stage. The stage pages record the stage model's renderer in the
 * host state (`activeRenderer`, see `useStageActiveRenderer`). While it is another renderer and the setting is on,
 * `unsupportedRendererNotice` is on until an MMD, a VRM or a Live2D model is selected again.
 */
export function useDesktopStageHost(): DesktopStageSettingsHost {
  const context = useElectronEventaContext()
  const getState = useElectronEventaInvoke(electronStageGetState)
  const setExperimentalInvoke = useElectronEventaInvoke(electronStageSetExperimental)
  const setHomeDisplayInvoke = useElectronEventaInvoke(electronStageSetHomeDisplay)
  const setFollowMeInvoke = useElectronEventaInvoke(electronStageSetFollowMe)
  const relaunchInvoke = useElectronEventaInvoke(electronStageRelaunch)

  const state = shallowRef<StageHostState | null>(null)
  const unsupportedRendererNotice = computed(() => state.value?.activeRenderer === 'other' && (state.value.experimental || state.value.running === 'desktop'))
  const needsRelaunch = computed(() => state.value !== null && desktopStageNeedsRelaunch(state.value))

  // Main broadcasts a change to every window before an action replies, so an action's answer never beats a newer state.
  const hostState = followElectronMainState(context.value, electronStageStateChanged, (next) => {
    state.value = next
  })
  onScopeDispose(hostState.stop)
  hostState.read(getState)
    .catch(error => console.warn('[Stage] Failed to read the stage state:', errorMessageFrom(error)))

  return {
    host: {
      state,
      setExperimental: async (enabled) => {
        state.value = await setExperimentalInvoke(enabled)
      },
      setHomeDisplay: async (displayId) => {
        state.value = await setHomeDisplayInvoke(displayId)
      },
      setFollowMe: async (enabled) => {
        state.value = await setFollowMeInvoke(enabled)
      },
      relaunch: () => relaunchInvoke(),
    },
    unsupportedRendererNotice,
    needsRelaunch,
  }
}
