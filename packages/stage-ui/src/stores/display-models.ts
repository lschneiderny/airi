import { useExpressionDocuments } from '@proj-airi/stage-shared/expression-documents'
import { removeDisplayModelSettings } from '@proj-airi/stage-shared/storage'
import { useMMDPerformanceSettings } from '@proj-airi/stage-ui-mmd/stores'
import { useVRMMotionSettings } from '@proj-airi/stage-ui-three/stores/vrm-motion'
import { createEventHook, until } from '@vueuse/core'
import { nanoid } from 'nanoid'
import { defineStore } from 'pinia'
import { ref } from 'vue'

import { displayModelsRepo } from '../database/repos/display-models.repo'

export enum DisplayModelFormat {
  Live2dZip = 'live2d-zip',
  Live2dDirectory = 'live2d-directory',
  VRM = 'vrm',
  SpineZip = 'spine-zip',
  TachieZip = 'tachie-zip',
  PMXZip = 'pmx-zip',
  PMXDirectory = 'pmx-directory',
  PMD = 'pmd',
}

/** The name of each format for users. Several file layouts of one format share a name. */
export const displayModelFormatNames: Record<DisplayModelFormat, string> = {
  [DisplayModelFormat.Live2dZip]: 'Live2D',
  [DisplayModelFormat.Live2dDirectory]: 'Live2D',
  [DisplayModelFormat.VRM]: 'VRM',
  [DisplayModelFormat.SpineZip]: 'Spine',
  [DisplayModelFormat.TachieZip]: 'Tachie',
  [DisplayModelFormat.PMXDirectory]: 'MMD',
  [DisplayModelFormat.PMXZip]: 'MMD',
  [DisplayModelFormat.PMD]: 'MMD',
}

export type DisplayModel
  = | DisplayModelFile
    | DisplayModelURL

const presetLive2dProUrl = new URL('../assets/live2d/models/hiyori_pro_zh.zip', import.meta.url).href
const presetLive2dFreeUrl = new URL('../assets/live2d/models/hiyori_free_zh.zip', import.meta.url).href
const presetLive2dPreview = new URL('../assets/live2d/models/hiyori/preview.png', import.meta.url).href
const presetVrmAvatarAUrl = new URL('../assets/vrm/models/AvatarSample-A/AvatarSample_A.vrm', import.meta.url).href
const presetVrmAvatarAPreview = new URL('../assets/vrm/models/AvatarSample-A/preview.png', import.meta.url).href
const presetVrmAvatarBUrl = new URL('../assets/vrm/models/AvatarSample-B/AvatarSample_B.vrm', import.meta.url).href
const presetVrmAvatarBPreview = new URL('../assets/vrm/models/AvatarSample-B/preview.png', import.meta.url).href

export interface DisplayModelFile {
  id: string
  format: DisplayModelFormat
  type: 'file'
  file: File
  name: string
  previewImage?: string
  importedAt: number
}

export interface DisplayModelURL {
  id: string
  format: DisplayModelFormat
  type: 'url'
  url: string
  name: string
  previewImage?: string
  importedAt: number
}

const displayModelsPresets: DisplayModel[] = [
  { id: 'preset-live2d-1', format: DisplayModelFormat.Live2dZip, type: 'url', url: presetLive2dProUrl, name: 'Hiyori (Pro)', previewImage: presetLive2dPreview, importedAt: 1733113886840 },
  { id: 'preset-live2d-2', format: DisplayModelFormat.Live2dZip, type: 'url', url: presetLive2dFreeUrl, name: 'Hiyori (Free)', previewImage: presetLive2dPreview, importedAt: 1733113886840 },
  { id: 'preset-vrm-1', format: DisplayModelFormat.VRM, type: 'url', url: presetVrmAvatarAUrl, name: 'AvatarSample_A', previewImage: presetVrmAvatarAPreview, importedAt: 1733113886840 },
  { id: 'preset-vrm-2', format: DisplayModelFormat.VRM, type: 'url', url: presetVrmAvatarBUrl, name: 'AvatarSample_B', previewImage: presetVrmAvatarBPreview, importedAt: 1733113886840 },
]

export const useDisplayModelsStore = defineStore('display-models', () => {
  const performanceSettings = useMMDPerformanceSettings()
  const vrmMotionSettings = useVRMMotionSettings()
  const displayModels = ref<DisplayModel[]>([])

  // Reports the IDs of models that were removed from this device. The card store removes the
  // references to reported IDs.
  const displayModelsDeleted = createEventHook<[deletedIds: string[]]>()

  const displayModelsFromIndexedDBLoading = ref(false)
  let displayModelsLoadPromise: Promise<void> | undefined

  function loadDisplayModelsFromIndexedDB() {
    if (!displayModelsLoadPromise) {
      displayModelsLoadPromise = (async () => {
        await until(displayModelsFromIndexedDBLoading).toBe(false)

        displayModelsFromIndexedDBLoading.value = true
        const models = [...displayModelsPresets]

        try {
          models.push(...await displayModelsRepo.list())
        }
        catch (err) {
          console.error(err)
        }

        displayModels.value = models.sort((a, b) => b.importedAt - a.importedAt)
        displayModelsFromIndexedDBLoading.value = false
      })().finally(() => {
        displayModelsLoadPromise = undefined
      })
    }

    return displayModelsLoadPromise
  }

  async function getDisplayModel(id: string) {
    await until(displayModelsFromIndexedDBLoading).toBe(false)
    // NOTICE:
    // Newly imported file models are inserted into displayModels before callers pick them.
    // Reading memory first keeps updateStageModel from racing an IndexedDB write and treating
    // a just-imported display-model id as missing, which used to fall back to the default model.
    // Source/context: model-selector confirmImport/handleAddVRMModel -> model-settings handleModelPick.
    // Removal condition: custom model imports and selection are handled by a single transactional API.
    const modelFromMemory = displayModels.value.find(model => model.id === id)
    if (modelFromMemory)
      return modelFromMemory

    const modelFromFile = await displayModelsRepo.get(id)
    if (modelFromFile) {
      return modelFromFile
    }

    // Fallback to in-memory presets if not found in storage
    return displayModelsPresets.find(model => model.id === id)
  }

  /** Imports only the preview module of `format`. The VRM and MMD modules load three.js, which a start without a 3D model must not. */
  async function generatePreview(format: DisplayModelFormat, file: File): Promise<string | undefined> {
    if (format === DisplayModelFormat.Live2dZip) {
      const { loadLive2DModelPreview } = await import('@proj-airi/stage-ui-live2d/utils/live2d-preview')
      return loadLive2DModelPreview(file)
    }
    else if (format === DisplayModelFormat.VRM) {
      const { loadVrmModelPreview } = await import('@proj-airi/stage-ui-three/utils/vrm-preview')
      return loadVrmModelPreview(file)
    }
    else if (format === DisplayModelFormat.SpineZip) {
      // loadSpineModelPreview logs its own failures and returns no preview. A module that does not load must end the same way.
      try {
        const { loadSpineModelPreview } = await import('@proj-airi/stage-ui-spine/utils/spine-preview')
        return await loadSpineModelPreview(file)
      }
      catch (err) {
        console.error('[display-models] Spine preview module failed to load; importing without a thumbnail:', err)
      }
    }
    else if (format === DisplayModelFormat.TachieZip) {
      const { loadTachieModelPreview } = await import('@proj-airi/stage-ui-tachie/utils/tachie-preview')
      return loadTachieModelPreview(file)
    }
    else if (format === DisplayModelFormat.PMXZip || format === DisplayModelFormat.PMXDirectory || format === DisplayModelFormat.PMD) {
      // NOTICE:
      // The MMD preview is best effort. A failure must not block the import, so the model is stored without a thumbnail.
      // Root cause: the import of the preview module can reject, and the render can throw when the browser
      // gives no WebGL context or the model file does not parse.
      // Source: loadMMDModelPreview in packages/stage-ui-mmd/src/utils/mmd-preview.ts.
      // Removal condition: addDisplayModel stores a model of any format when its preview fails.
      try {
        const { loadMMDModelPreview } = await import('@proj-airi/stage-ui-mmd/utils/mmd-preview')
        return await loadMMDModelPreview(file)
      }
      catch (err) {
        console.error('[display-models] MMD preview generation failed; importing without a thumbnail:', err)
      }
    }
    return undefined
  }

  async function addDisplayModel(format: DisplayModelFormat, file: File) {
    // A Live2D preview needs the loaders that initialize() registers; an import right after launch must wait for them.
    await initialize()
    await until(displayModelsFromIndexedDBLoading).toBe(false)
    const newDisplayModel: DisplayModelFile = { id: `display-model-${nanoid()}`, format, type: 'file', file, name: file.name, importedAt: Date.now() }

    newDisplayModel.previewImage = await generatePreview(format, file)

    displayModels.value.unshift(newDisplayModel)

    // NOTICE:
    // Keep this awaited. The settings model pick flow can call getDisplayModel immediately
    // after import; fire-and-forget persistence creates a race where the selected custom model
    // exists in the UI but is not yet readable from IndexedDB in a later route/render pass.
    // Source/context: model-selector import flow -> settings-stage-model.updateStageModel().
    // Removal condition: imported display models are persisted through a transactional queue
    // that blocks pick/navigation until the write is durably complete.
    await displayModelsRepo.save(newDisplayModel)
      .catch(err => console.error(err))

    return newDisplayModel
  }

  async function renameDisplayModel(id: string, name: string) {
    await until(displayModelsFromIndexedDBLoading).toBe(false)
    const displayModel = id.startsWith('display-model-')
      ? await displayModelsRepo.get(id)
      : displayModels.value.find(m => m.id === id)

    if (!displayModel)
      return

    displayModel.name = name

    // Update reactive state
    const index = displayModels.value.findIndex(m => m.id === id)
    if (index !== -1) {
      displayModels.value[index].name = name
    }

    if (displayModel.type === 'file')
      await displayModelsRepo.save(displayModel)
  }

  async function removeLocalCopy(id: string) {
    await until(displayModelsFromIndexedDBLoading).toBe(false)
    await displayModelsRepo.remove(id)
    displayModels.value = displayModels.value.filter(model => model.id !== id)
  }

  /** Removes the model from this device and reports it, so the card store drops its references. */
  async function removeDisplayModel(id: string) {
    await removeLocalCopy(id)
    await performanceSettings.removeModel(id)
    await vrmMotionSettings.removeModel(id)
    removeDisplayModelSettings(id)
    useExpressionDocuments().removeModel(id)
    await displayModelsDeleted.trigger([id])
  }

  async function resetDisplayModels() {
    await loadDisplayModelsFromIndexedDB()
    const userModelIds = displayModels.value.filter(model => model.type === 'file').map(model => model.id)
    for (const id of userModelIds) {
      await removeLocalCopy(id)
    }

    displayModels.value = [...displayModelsPresets].sort((a, b) => b.importedAt - a.importedAt)
    for (const id of userModelIds) {
      await performanceSettings.removeModel(id)
      await vrmMotionSettings.removeModel(id)
      removeDisplayModelSettings(id)
      useExpressionDocuments().removeModel(id)
    }
    if (userModelIds.length > 0)
      await displayModelsDeleted.trigger(userModelIds)
  }

  let initialization: Promise<void> | undefined

  /** Registers the Live2D loaders once; every caller, including an early import, awaits the same load. */
  function initialize() {
    initialization ??= loadLive2DLoaders()
    return initialization
  }

  async function loadLive2DLoaders() {
    await import('@proj-airi/stage-ui-live2d/utils/live2d-zip-loader')
    await import('@proj-airi/stage-ui-live2d/utils/live2d-opfs-registration')
  }

  return {
    displayModels,
    displayModelsFromIndexedDBLoading,

    initialize,
    loadDisplayModelsFromIndexedDB,
    getDisplayModel,
    addDisplayModel,
    renameDisplayModel,
    removeDisplayModel,
    resetDisplayModels,
    onDisplayModelsDeleted: displayModelsDeleted.on,
  }
})
