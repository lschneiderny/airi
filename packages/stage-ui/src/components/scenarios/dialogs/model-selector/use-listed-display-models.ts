import type { DisplayModelFormat } from '../../../../stores/display-models'

import { storeToRefs } from 'pinia'
import { computed } from 'vue'

import { useDisplayModelsStore } from '../../../../stores/display-models'

/** One display model in a list. */
export interface ListedDisplayModel {
  id: string
  name: string
  format: DisplayModelFormat
  previewImage?: string
}

/** Gives the display models that a list shows: the models on this device. */
export function useListedDisplayModels() {
  const { displayModels, displayModelsFromIndexedDBLoading } = storeToRefs(useDisplayModelsStore())

  const listedModels = computed<ListedDisplayModel[]>(() => displayModels.value.map(model => ({ id: model.id, name: model.name, format: model.format, previewImage: model.previewImage })))

  return { listedModels, loading: displayModelsFromIndexedDBLoading }
}
