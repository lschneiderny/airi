import type { ExpressionDocumentStorage } from '@proj-airi/stage-shared/expression-documents'

import { createMemoryExpressionDocumentStorage, setExpressionDocumentStorage } from '@proj-airi/stage-shared/expression-documents'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DisplayModelFormat, useDisplayModelsStore } from './display-models'

const records = vi.hoisted(() => new Map<string, unknown>())
// Each mocked module adds its name when it is imported. A module is imported once for the whole file, so only one test
// reads this log.
const importedModules = vi.hoisted(() => [] as string[])
const listDeviceKeys = vi.hoisted(() => vi.fn(() => [...records.keys()]))

// Node has no IndexedDB. The `device` mount reads and writes `records` instead.
// IndexedDB returns a copy of each record, so a change is not visible until a write.
vi.mock('../database/storage', async (importOriginal) => {
  const { createStorage } = await import('unstorage')
  const storage = createStorage()
  const read = (key: string) => records.has(key) ? { ...records.get(key) as object } : null
  storage.mount('device', {
    name: 'device-records',
    hasItem: key => records.has(key),
    getItem: read,
    getItemRaw: read,
    setItemRaw: (key, value) => {
      records.set(key, value)
    },
    removeItem: (key) => {
      records.delete(key)
    },
    getKeys: listDeviceKeys,
    clear: () => records.clear(),
  })
  return { ...await importOriginal<typeof import('../database/storage')>(), storage }
})
vi.mock('@proj-airi/stage-ui-live2d/utils/live2d-zip-loader', () => {
  importedModules.push('live2d-zip-loader')
  return {}
})
vi.mock('@proj-airi/stage-ui-live2d/utils/live2d-opfs-registration', () => {
  importedModules.push('live2d-opfs-registration')
  return {}
})
vi.mock('@proj-airi/stage-ui-live2d/utils/live2d-preview', () => {
  importedModules.push('live2d-preview')
  return { loadLive2DModelPreview: async () => 'live2d-preview' }
})
vi.mock('@proj-airi/stage-ui-three/utils/vrm-preview', () => {
  importedModules.push('vrm-preview')
  return { loadVrmModelPreview: async () => 'vrm-preview' }
})
vi.mock('@proj-airi/stage-ui-spine/utils/spine-preview', () => {
  throw new Error('Spine preview chunk is missing')
})
vi.mock('@proj-airi/stage-ui-tachie/utils/tachie-preview', () => {
  importedModules.push('tachie-preview')
  return { loadTachieModelPreview: async () => 'tachie-preview' }
})
vi.mock('@proj-airi/stage-ui-mmd/utils/mmd-preview', () => {
  importedModules.push('mmd-preview')
  return { loadMMDModelPreview: async () => 'mmd-preview' }
})

describe('display models store', () => {
  // Model removal deletes the model's expression documents, which these tests keep in memory.
  let expressionDocuments: ExpressionDocumentStorage
  let activePinia: ReturnType<typeof createPinia> | undefined
  beforeEach(() => {
    activePinia = createPinia()
    setActivePinia(activePinia)
    vi.clearAllMocks()
    records.clear()
    expressionDocuments = createMemoryExpressionDocumentStorage()
    setExpressionDocumentStorage(expressionDocuments)
  })

  afterEach(() => {
    if (activePinia) {
      disposePinia(activePinia)
      activePinia = undefined
    }
  })

  it('resolves newly imported display models from memory before IndexedDB', async () => {
    const store = useDisplayModelsStore()
    const model = {
      id: 'display-model-pending-idb-write',
      format: DisplayModelFormat.Live2dZip,
      type: 'file' as const,
      file: new File(['model'], 'model.zip'),
      name: 'model.zip',
      importedAt: 1,
    }

    store.displayModels = [model]

    const resolved = await store.getDisplayModel(model.id)

    expect(resolved).toEqual(model)
  })

  // https://github.com/lschneiderny/airi/issues/619
  it('registers the Live2D loaders before the first preview and imports each preview module on first use', async () => {
    const store = useDisplayModelsStore()

    // Startup has not called initialize() yet, so the import itself must register the loaders.
    const live2d = await store.addDisplayModel(DisplayModelFormat.Live2dZip, new File(['model'], 'model.zip'))
    expect(live2d.previewImage).toBe('live2d-preview')
    expect(importedModules).toEqual(['live2d-zip-loader', 'live2d-opfs-registration', 'live2d-preview'])

    const vrm = await store.addDisplayModel(DisplayModelFormat.VRM, new File(['model'], 'model.vrm'))
    expect(vrm.previewImage).toBe('vrm-preview')
    expect(importedModules.slice(3)).toEqual(['vrm-preview'])

    const mmd = await store.addDisplayModel(DisplayModelFormat.PMXZip, new File(['model'], 'model.zip'))
    expect(mmd.previewImage).toBe('mmd-preview')
    expect(importedModules.slice(3)).toEqual(['vrm-preview', 'mmd-preview'])
  })

  it('stores a Spine model without a thumbnail when its preview module does not load', async () => {
    const store = useDisplayModelsStore()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})

    const model = await store.addDisplayModel(DisplayModelFormat.SpineZip, new File(['model'], 'model.zip'))

    expect(logged).toHaveBeenCalledOnce()
    logged.mockRestore()
    expect(model.previewImage).toBeUndefined()
    expect(store.displayModels).toContainEqual(model)
    expect(records.size).toBe(1)
  })

  it('reports a model that is removed from this device as deleted', async () => {
    const store = useDisplayModelsStore()
    const deleted = vi.fn()
    store.onDisplayModelsDeleted(deleted)

    await store.removeDisplayModel('display-model-local')

    expect(deleted.mock.calls).toEqual([[['display-model-local']]])
  })

  it('removes the expression documents of a removed model and keeps those of other models', async () => {
    const store = useDisplayModelsStore()
    expressionDocuments.write('catalog', 'display-model-local', '{}')
    expressionDocuments.write('rest', 'display-model-local', '{}')
    expressionDocuments.write('catalog', 'display-model-other', '{}')

    await store.removeDisplayModel('display-model-local')

    expect(expressionDocuments.read('catalog', 'display-model-local')).toBeNull()
    expect(expressionDocuments.read('rest', 'display-model-local')).toBeNull()
    expect(expressionDocuments.modelIds()).toEqual(['display-model-other'])
  })

  it('loads stored models once when several callers initialize at the same time', async () => {
    const store = useDisplayModelsStore()

    await Promise.all([
      store.loadDisplayModelsFromIndexedDB(),
      store.loadDisplayModelsFromIndexedDB(),
      store.loadDisplayModelsFromIndexedDB(),
    ])

    expect(listDeviceKeys).toHaveBeenCalledTimes(1)
  })
})
