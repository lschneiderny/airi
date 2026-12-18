import { errorMessageFrom } from '@moeru/std'
import { useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { useSettings } from '@proj-airi/stage-ui/stores/settings'
import { storeToRefs } from 'pinia'
import { watch } from 'vue'

import { electronStageSetActiveRenderer } from '../../shared/eventa'

/**
 * Records the stage model's renderer in the stage config, so the next launch builds the desktop stage only for a model it
 * can show (MMD, VRM or Live2D). Both the classic page and the desktop stage page run it through `useStageHostWiring`, so
 * classic mode records the renderer before a relaunch.
 */
export function useStageActiveRenderer(): void {
  const { stageModelRenderer } = storeToRefs(useSettings())
  const setActiveRenderer = useElectronEventaInvoke(electronStageSetActiveRenderer)

  watch(() => {
    // Undefined is the store's unresolved state; an empty selection resolves to 'disabled'.
    if (stageModelRenderer.value === undefined)
      return undefined
    const renderer = stageModelRenderer.value
    return renderer === 'mmd' || renderer === 'vrm' || renderer === 'live2d' ? renderer : 'other'
  }, (renderer) => {
    if (renderer === undefined)
      return
    setActiveRenderer(renderer)
      .catch(error => console.warn('[Stage] Failed to record the active renderer:', errorMessageFrom(error)))
  }, { immediate: true })
}
