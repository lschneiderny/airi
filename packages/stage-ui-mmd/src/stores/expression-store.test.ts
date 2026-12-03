import type { ExpressionDocumentStorage, ExpressionDocumentStore } from '@proj-airi/stage-shared/expression-documents'

import type { ExpressionMorphSink } from './expression-store'

import { createMemoryExpressionDocumentStorage, setExpressionDocumentStorage } from '@proj-airi/stage-shared/expression-documents'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isReactive } from 'vue'

import { chisaMorphs, ellenLikeMorphs, morphInfos } from '../utils/expression-catalog/pmx-morph-fixtures'
import { useMMDExpressionStore } from './expression-store'

type SinkCall = ['set', string, string, number] | ['clear', string, string]

function fakeRuntime() {
  const calls: SinkCall[] = []
  const sink: ExpressionMorphSink = {
    setChannel: (layer, morphName, weight) => calls.push(['set', layer, morphName, weight]),
    clearChannel: (layer, morphName) => calls.push(['clear', layer, morphName]),
  }
  return { sink, calls }
}

/** Rounds weights so cosine easing at half time compares exactly. */
function rounded(calls: SinkCall[]) {
  return calls.map(call => call[0] === 'set' ? ['set', call[1], call[2], Math.round(call[3] * 1000) / 1000] : call)
}

describe('mmd expression store', () => {
  let storage: ExpressionDocumentStorage
  let documents: ExpressionDocumentStore
  beforeEach(() => {
    setActivePinia(createPinia())
    storage = createMemoryExpressionDocumentStorage()
    documents = setExpressionDocumentStorage(storage)
    vi.spyOn(performance, 'now').mockReturnValue(0)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('reports missing assets and entries with no slots once, with ids only', () => {
    const store = useMMDExpressionStore()
    store.registerMorphs('model', morphInfos(ellenLikeMorphs))
    const id = 'mmd:3:笑い'
    store.updateEntry(id, { kind: 'outfit', label: 'Requested face' })
    const command = { slot: 'face' as const, expressionId: 'missing', holdSeconds: 2, until: 'hold' as const }
    expect(store.applySlots([command, command, { ...command, expressionId: id }], 0)).toEqual([
      { entryId: 'missing', reason: 'missing-asset' },
      { entryId: id, reason: 'missing-asset' },
    ])
    expect(store.leases.face).toBeNull()
  })

  it('reports nothing for shown entries and preserves slot precedence over manual morph claims', () => {
    const { sink, calls } = fakeRuntime()
    const store = useMMDExpressionStore()
    store.registerMorphs('model', morphInfos(ellenLikeMorphs), sink, 0)
    store.updateEntry('mmd:3:笑い', { group: 'face' })
    store.updateEntry('mmd:18:にこり', { group: 'face' })
    store.activate('mmd:18:にこり', 0)
    expect(store.applySlots([{ slot: 'face', expressionId: 'mmd:3:笑い', holdSeconds: 3, until: 'hold' }], 0)).toEqual([])
    store.update(2)
    expect(calls).toContainEqual(['set', 'expression', '笑い', 1])
    expect(store.settingsSnapshot.entries.find(entry => entry.id === 'mmd:18:にこり')?.effective).toBe(false)
    expect(store.applySlots([{ slot: 'face', expressionId: null, holdSeconds: 0, until: 'hold' }], 2)).toEqual([])
  })

  it('fades a face lease into the expression layer, holds it, then fades out and clears the channel', () => {
    const { sink, calls } = fakeRuntime()
    const store = useMMDExpressionStore()
    store.registerMorphs('display-model-ellen', morphInfos(ellenLikeMorphs), sink, 0)
    store.setSlotSettings({ afterSpeechShare: 0.5, unstartedExpiry: 10, holdCap: 15, fadeInSeconds: 1, fadeOutSeconds: 1 })
    store.applySlots([{ slot: 'face', expressionId: 'mmd:3:笑い', holdSeconds: 2, until: 'hold' }], 0)

    const trace: [number, SinkCall[]][] = []
    for (const now of [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5]) {
      calls.length = 0
      store.update(now)
      trace.push([now, rounded(calls) as SinkCall[]])
    }

    expect(trace).toEqual([
      [0, []],
      [0.5, [['set', 'expression', '笑い', 0.5]]],
      [1, [['set', 'expression', '笑い', 1]]],
      [1.5, []],
      // The hold ends at 2 s; the release starts from full weight.
      [2, []],
      [2.5, [['set', 'expression', '笑い', 0.5]]],
      [3, [['clear', 'expression', '笑い']]],
      [3.5, []],
    ])
    expect(store.leases.face).toBeNull()
  })

  it('applies a standard-Chisa effect lease and a combo through setChannel on a fake runtime', () => {
    const { sink, calls } = fakeRuntime()
    const store = useMMDExpressionStore()
    store.registerMorphs('display-model-chisa', morphInfos(chisaMorphs), sink, 0)
    store.setSlotSettings({ afterSpeechShare: 0.5, unstartedExpiry: 10, holdCap: 15, fadeInSeconds: 0.5, fadeOutSeconds: 0.5 })
    expect(store.catalog).toHaveLength(176)

    store.applySlots([{ slot: 'effect', expressionId: 'mmd:112:eye off', holdSeconds: 5, until: 'hold' }], 0)
    store.update(0.5)
    expect(calls).toEqual([['set', 'expression', 'eye off', 1]])

    calls.length = 0
    const comboId = store.createCombo({ label: 'beam', members: [{ expressionId: 'mmd:25:笑い', strength: 0.6 }, { expressionId: 'mmd:6:にこり', strength: 1 }] })
    expect(comboId).toMatch(/^combo:/)
    store.applySlots([{ slot: 'face', expressionId: comboId!, holdSeconds: 5, until: 'hold' }], 1)
    store.update(1.5)
    expect(calls).toEqual([
      ['set', 'expression', '笑い', 0.6],
      ['set', 'expression', 'にこり', 1],
    ])
    expect(store.settingsSnapshot.activeIds).toEqual(['mmd:112:eye off', comboId])
  })

  it('ignores an unknown expression id without throwing and logs it once', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { sink, calls } = fakeRuntime()
    const store = useMMDExpressionStore()
    store.registerMorphs('display-model-ellen', morphInfos(ellenLikeMorphs), sink, 0)

    expect(() => {
      store.applySlots([{ slot: 'face', expressionId: 'mmd:999:missing', holdSeconds: 2, until: 'hold' }], 0)
      store.applySlots([{ slot: 'face', expressionId: 'mmd:999:missing', holdSeconds: 2, until: 'hold' }], 0.1)
      store.applySettingsCommand({ type: 'set-active', id: 'mmd:999:missing', active: true })
      store.update(1)
    }).not.toThrow()

    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][1]).toBe('mmd:999:missing')
    expect(store.leases).toEqual({ face: null, effect: null, prop: null })
    expect(store.manualActive).toEqual([])
    expect(calls).toEqual([])
  })

  it('round-trips curation and the rest set per model id in the documents Live2D uses', () => {
    const morphs = morphInfos(ellenLikeMorphs)
    const first = useMMDExpressionStore()
    first.registerMorphs('display-model-a', morphs)
    first.applySettingsCommand({ type: 'update-entry', id: 'mmd:3:笑い', patch: { kind: 'effect', exposedToLlm: false } })
    first.applySettingsCommand({ type: 'set-active', id: 'mmd:18:にこり', active: true })
    first.applySettingsCommand({ type: 'save-defaults' })

    expect(storage.modelIds()).toEqual(['display-model-a'])
    expect(documents.load('display-model-a')).toEqual({
      catalog: { version: 1, overrides: [{ id: 'mmd:3:笑い', kind: 'effect', exposedToLlm: false }] },
      rest: ['mmd:18:にこり'],
    })

    setActivePinia(createPinia())
    const second = useMMDExpressionStore()
    second.registerMorphs('display-model-b', morphs)
    expect(second.catalog.find(entry => entry.id === 'mmd:3:笑い')).toMatchObject({ kind: 'face', exposedToLlm: true })
    expect(second.settingsSnapshot.restIds).toEqual([])

    second.registerMorphs('display-model-a', morphs)
    expect(second.catalog.find(entry => entry.id === 'mmd:3:笑い')).toMatchObject({ kind: 'effect', exposedToLlm: false })
    expect(second.llmEligibleEntries.some(entry => entry.id === 'mmd:3:笑い')).toBe(false)
    expect(second.settingsSnapshot).toMatchObject({ modelId: 'display-model-a', activeIds: ['mmd:18:にこり'], restIds: ['mmd:18:にこり'] })
  })

  it('deletes a combo from the catalog, the claims, and the saved resting look', () => {
    const store = useMMDExpressionStore()
    store.registerMorphs('display-model-a', morphInfos(ellenLikeMorphs))
    const id = store.createCombo({ label: 'Bright', members: [{ expressionId: 'mmd:3:笑い', strength: 1 }] })!
    store.activate(id)
    store.activate('mmd:18:にこり')
    store.saveDefaults()

    store.applySettingsCommand({ type: 'delete-combo', id })

    expect(store.catalog.some(entry => entry.id === id)).toBe(false)
    expect(store.manualActive).toEqual(['mmd:18:にこり'])
    expect(store.restSet).toEqual(['mmd:18:にこり'])
    expect(documents.load('display-model-a')).toEqual({ catalog: { version: 1, overrides: [], combos: [] }, rest: ['mmd:18:にこり'] })
  })

  // Every speech event that touches a lease re-reads the catalog in the panel snapshot and the expression decision; on
  // reactive entries each field read is tracked, which cost about 9 ms on Chisa's 176 entries at the end of a turn.
  it('keeps catalog entries plain data while curation edits still replace the catalog', () => {
    const store = useMMDExpressionStore()
    store.registerMorphs('display-model-chisa', morphInfos(chisaMorphs))
    store.applySettingsCommand({ type: 'update-entry', id: 'mmd:25:笑い', patch: { label: 'Grin' } })
    store.applySettingsCommand({ type: 'create-combo', combo: { label: 'Bright', members: [{ expressionId: 'mmd:25:笑い', strength: 0.6 }, { expressionId: 'mmd:6:にこり', strength: 1 }] } })

    expect(store.catalog.find(entry => entry.id === 'mmd:25:笑い')?.label).toBe('Grin')
    expect(store.catalog.some(entry => entry.kind === 'combo' && entry.label === 'Bright')).toBe(true)
    const reactive = store.catalog.filter(entry => isReactive(entry) || isReactive(entry.parameterIds) || isReactive(entry.mappings))
    expect(reactive.map(entry => entry.id)).toEqual([])
  })

  it('discards corrupt stored documents through the schema and keeps working', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    storage.write('catalog', 'display-model-a', '{not json')
    storage.write('rest', 'display-model-a', JSON.stringify({ version: 2, active: ['mmd:3:笑い'] }))
    const store = useMMDExpressionStore()

    expect(() => store.registerMorphs('display-model-a', morphInfos(ellenLikeMorphs))).not.toThrow()
    expect(store.curated).toEqual({ version: 1, overrides: [] })
    expect(store.restSet).toEqual([])
    expect(warn).toHaveBeenCalledTimes(2)

    storage.write('catalog', 'display-model-b', JSON.stringify({ version: 1, overrides: [{ id: 'mmd:3:笑い', kind: 'not-a-kind' }] }))
    store.registerMorphs('display-model-b', morphInfos(ellenLikeMorphs))
    expect(store.catalog.find(entry => entry.id === 'mmd:3:笑い')?.kind).toBe('face')

    store.applySettingsCommand({ type: 'update-entry', id: 'mmd:3:笑い', patch: { group: 'smiles' } })
    store.applySettingsCommand({ type: 'update-entry', id: 'mmd:18:にこり', patch: { group: 'smiles' } })
    expect(documents.load('display-model-b').catalog.overrides).toHaveLength(2)
    expect(store.settingsSnapshot.groups).toEqual([{ id: 'smiles', memberIds: ['mmd:3:笑い', 'mmd:18:にこり'] }])
  })
})
