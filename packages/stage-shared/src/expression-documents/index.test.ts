import type { ExpressionDocuments } from '.'
import type { CuratedCatalogDocument, ItemExpressionDocument } from '../expression-performance'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { createMemoryExpressionDocumentStorage, ExpressionDocumentStore, restOfExisting, withoutEntries, withoutItemAssets } from '.'

function item(id: string, assetId: string): ItemExpressionDocument {
  return {
    id,
    assetId,
    label: id,
    kind: 'prop',
    mappings: [],
    exposedToLlm: false,
    placement: { x: 0, y: 0, rotation: 0, scale: 1, flipX: false, anchor: { x: 0.5, y: 0.5 }, layer: { kind: 'front' } },
    hides: [],
    link: 'none',
  }
}

function combo(id: string, members: string[]) {
  return { id, label: id, members: members.map(expressionId => ({ expressionId, strength: 1 })), mappings: [], exposedToLlm: false }
}

const custom = { id: 'custom:blush', label: 'Blush', kind: 'effect' as const, parameterId: 'ParamCheek', delta: 1, mappings: [], exposedToLlm: false }

function documents(rest: string[] | null = ['item:hat', 'combo:hat-only', 'combo:outfit', 'smile']): ExpressionDocuments {
  return {
    catalog: {
      version: 1,
      overrides: [{ id: 'smile', label: 'Grin' }],
      items: [item('item:hat', 'asset-hat'), item('item:book', 'asset-book')],
      customs: [custom],
      combos: [combo('combo:hat-only', ['item:hat']), combo('combo:outfit', ['item:hat', 'item:book'])],
    },
    rest,
  }
}

describe('expression document transforms', () => {
  it('drops a removed asset\'s items, their combo members, the combos left empty, and all of them from the rest set', () => {
    const { documents: next, removedIds } = withoutItemAssets(documents(), new Set(['asset-hat']))

    expect([...removedIds]).toEqual(['item:hat', 'combo:hat-only'])
    expect(next.catalog.items?.map(entry => entry.id)).toEqual(['item:book'])
    expect(next.catalog.combos).toEqual([combo('combo:outfit', ['item:book'])])
    expect(next.rest).toEqual(['combo:outfit', 'smile'])
    expect(next.catalog.overrides).toEqual([{ id: 'smile', label: 'Grin' }])
  })

  it('applies the same rule to a deleted custom, and keeps a combo that has members left', () => {
    const base = documents(['custom:blush', 'combo:blush'])
    base.catalog.combos = [combo('combo:blush', ['custom:blush']), combo('combo:mixed', ['custom:blush', 'smile'])]

    const { documents: next, removedIds } = withoutEntries(base, new Set(['custom:blush']))

    expect([...removedIds]).toEqual(['custom:blush', 'combo:blush'])
    expect(next.catalog.customs).toEqual([])
    expect(next.catalog.combos).toEqual([combo('combo:mixed', ['smile'])])
    expect(next.rest).toEqual([])
  })

  it('removes a deleted combo from the catalog and the rest set', () => {
    const { documents: next } = withoutEntries(documents(), new Set(['combo:outfit']))

    expect(next.catalog.combos?.map(entry => entry.id)).toEqual(['combo:hat-only'])
    expect(next.rest).toEqual(['item:hat', 'combo:hat-only', 'smile'])
  })

  it('returns the documents unchanged when no id names a document, and keeps an unsaved rest set unsaved', () => {
    const base = documents(null)

    expect(withoutEntries(base, new Set(['smile', 'item:gone']))).toEqual({ documents: base, removedIds: new Set() })
    expect(withoutItemAssets(base, new Set(['asset-hat'])).documents.rest).toBeNull()
  })

  it('does not add list keys that the catalog leaves out', () => {
    const catalog: CuratedCatalogDocument = { version: 1, overrides: [], items: [item('item:hat', 'asset-hat')] }

    expect(withoutItemAssets({ catalog, rest: null }, new Set(['asset-hat'])).documents.catalog).toEqual({ version: 1, overrides: [], items: [] })
  })

  it('restricts a rest set to existing entries, after mapping each stored id to the entry it names now', () => {
    const existing = new Set(['smile', 'item:hat'])
    const canonical = (id: string) => id === 'old-smile' ? 'smile' : id

    expect(restOfExisting(['old-smile', 'smile', 'item:hat', 'gone'], existing, canonical)).toEqual(['smile', 'item:hat'])
    expect(restOfExisting(['old-smile', 'smile'], existing)).toEqual(['smile'])
  })
})

describe('expression document store', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('loads a model without documents as an empty catalog and no saved rest set', () => {
    const store = new ExpressionDocumentStore(createMemoryExpressionDocumentStorage())

    expect(store.load('a')).toEqual({ catalog: { version: 1, overrides: [] }, rest: null })
  })

  it('reports and discards a stored catalog or rest set that fails to parse, and counts a broken rest set as saved', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const storage = createMemoryExpressionDocumentStorage()
    storage.write('catalog', 'a', '{not json')
    storage.write('rest', 'a', JSON.stringify({ version: 2, active: ['smile'] }))

    expect(new ExpressionDocumentStore(storage).load('a')).toEqual({ catalog: { version: 1, overrides: [] }, rest: [] })
    expect(warn).toHaveBeenCalledTimes(2)
    expect(storage.read('catalog', 'a')).toBe('{not json')
  })

  it('round-trips the documents a model saves', () => {
    const store = new ExpressionDocumentStore(createMemoryExpressionDocumentStorage())
    const { catalog } = documents()

    store.saveCatalog('a', catalog)
    store.saveRest('a', ['smile'])

    expect(store.load('a')).toEqual({ catalog, rest: ['smile'] })
  })

  it('strips a removed asset from every stored model with the shared transform, and leaves the rest alone', () => {
    const storage = createMemoryExpressionDocumentStorage()
    const store = new ExpressionDocumentStore(storage)
    store.saveCatalog('a', documents().catalog)
    store.saveRest('a', documents().rest!)
    store.saveCatalog('b', { version: 1, overrides: [], items: [item('item:b-book', 'asset-book')] })
    store.saveRest('b', ['item:b-book'])
    storage.write('catalog', 'broken', '{not json')
    store.saveCatalog('unsaved-rest', { version: 1, overrides: [], items: [item('item:c-hat', 'asset-hat')] })
    const changed: (string | null)[] = []
    store.subscribe(modelId => changed.push(modelId))

    store.removeItemAssets(['asset-hat'])

    expect(store.load('a')).toEqual(withoutItemAssets(documents(), new Set(['asset-hat'])).documents)
    expect(store.load('b').rest).toEqual(['item:b-book'])
    expect(store.load('unsaved-rest')).toEqual({ catalog: { version: 1, overrides: [], items: [] }, rest: null })
    expect(storage.read('catalog', 'broken')).toBe('{not json')
    expect(changed).toEqual(['a', 'a', 'unsaved-rest'])
  })

  it('counts stored items per model and the models that place an asset, and forgets a removed model', () => {
    const store = new ExpressionDocumentStore(createMemoryExpressionDocumentStorage())
    store.saveCatalog('a', documents().catalog)
    store.saveCatalog('b', { version: 1, overrides: [], items: [item('item:b-hat', 'asset-hat')] })

    expect(store.itemCount('a')).toBe(2)
    expect(store.itemCount('')).toBe(0)
    expect(store.modelsPlacingAsset('asset-hat')).toBe(2)
    expect(store.modelsPlacingAsset('asset-book')).toBe(1)

    store.removeModel('b')

    expect(store.modelsPlacingAsset('asset-hat')).toBe(1)
    expect(store.load('b')).toEqual({ catalog: { version: 1, overrides: [] }, rest: null })
  })
})
