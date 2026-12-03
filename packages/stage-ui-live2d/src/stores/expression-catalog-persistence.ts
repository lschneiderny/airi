import type { ExpressionDocuments, ExpressionDocumentStore } from '@proj-airi/stage-shared/expression-documents'
import type { CatalogEntry, ComboDocument, CuratedCatalogDocument, CuratedOverride, CustomExpressionDocument, ItemExpressionDocument } from '@proj-airi/stage-shared/expression-performance'
import type { Ref } from 'vue'

import { withoutEntries } from '@proj-airi/stage-shared/expression-documents'
import { entrySlots, parseCuratedCatalogDocument, resolveAlias, validateComboDocument } from '@proj-airi/stage-shared/expression-performance'

export type CreateComboInput = Pick<ComboDocument, 'label' | 'members'> & Partial<Pick<ComboDocument, 'mappings' | 'area'>> & { emotion?: ComboDocument['mappings'][number]['emotion'] }
/** `area: null` clears a stored area so the combo falls back to the area derived from its members. */
export type ComboPatch = Partial<Pick<ComboDocument, 'label' | 'members' | 'mappings' | 'exposedToLlm'>> & { area?: ComboDocument['area'] | null }
/** `area: null` clears a stored area override so the entry falls back to its derived area; an absent key leaves it unchanged. */
export type EntryPatch = Omit<CuratedOverride, 'id' | 'area'> & { area?: CuratedOverride['area'] | null }
/** `area: null` clears a stored custom area so the custom falls back to the area derived from its kind; an absent key leaves it unchanged. */
export type CustomPatch = Partial<Omit<CustomExpressionDocument, 'id' | 'parameterId' | 'area'>> & { area?: CustomExpressionDocument['area'] | null }
/** A new item; `exposedToLlm` defaults to false because its label comes from a file name, and `hides` and `link` take their schema defaults. */
export type CreateItemInput = Omit<ItemExpressionDocument, 'id' | 'exposedToLlm' | 'hides' | 'link'> & Partial<Pick<ItemExpressionDocument, 'exposedToLlm' | 'hides' | 'link'>>
/** `area: null` clears a stored item area; an absent key leaves it unchanged. */
export type ItemPatch = Partial<Omit<ItemExpressionDocument, 'id' | 'area'>> & { area?: ItemExpressionDocument['area'] | null }

/** A model holds at most this many item entries, so its catalog and the panel stay bounded. */
export const MAX_MODEL_ITEMS = 32

export interface CatalogPersistenceContext {
  documents: ExpressionDocumentStore
  modelId: Ref<string>
  /** The entries the rig itself yields, which an override may name. */
  derived: { readonly value: CatalogEntry[] }
  curated: Ref<CuratedCatalogDocument>
  catalog: Readonly<Ref<CatalogEntry[]>>
}

export function createCatalogPersistence(context: CatalogPersistenceContext) {
  const { documents, modelId, derived, curated, catalog } = context

  function persistCurated(document: unknown) {
    const parsed = parseCuratedCatalogDocument(document)
    if (!parsed.success)
      throw new Error(JSON.stringify(parsed.issues))
    if (!modelId.value)
      return
    documents.saveCatalog(modelId.value, parsed.value)
    curated.value = parsed.value
  }

  function updateEntry(id: string, patch: EntryPatch) {
    if (id.startsWith('combo:') || id.startsWith('custom:') || id.startsWith('item:')) {
      console.warn('[expression-store] Use the combo, custom, or item command:', id)
      return
    }
    if (!derived.value.some(entry => entry.id === id))
      throw new Error(`Unknown expression: ${id}`)
    const previous = curated.value.overrides.find(entry => entry.id === id)
    const { area, ...rest } = patch
    const merged: CuratedOverride = { ...previous, ...rest, id }
    if (area === null)
      delete merged.area
    else if (area)
      merged.area = area
    persistCurated({ ...curated.value, overrides: [
      ...curated.value.overrides.filter(entry => entry.id !== id),
      merged,
    ] })
  }

  function resetEntry(id: string) {
    persistCurated({ ...curated.value, overrides: curated.value.overrides.filter(entry => entry.id !== id) })
  }

  /** Commands are an untrusted settings-window boundary; malformed documents leave storage intact. */
  function write(document: CuratedCatalogDocument) {
    const parsed = parseCuratedCatalogDocument(document)
    if (!parsed.success) {
      console.warn('[expression-store] Invalid catalog command:', parsed.issues)
      return false
    }
    persistCurated(parsed.value)
    return true
  }

  function checkedCombo(document: ComboDocument) {
    const parsed = parseCuratedCatalogDocument({ version: 1, overrides: [], combos: [document] })
    if (!parsed.success) {
      console.warn('[expression-store] Invalid combo:', parsed.issues)
      return
    }
    const combo = parsed.value.combos![0]
    combo.members = combo.members.map(member => ({ ...member, expressionId: resolveAlias(member.expressionId, catalog.value) }))
    const validation = validateComboDocument(combo, catalog.value)
    if (!validation.success) {
      console.warn('[expression-store] Invalid combo:', validation.error)
      return
    }
    return combo
  }

  function createCombo(input: CreateComboInput) {
    const id = `combo:${crypto.randomUUID()}`
    const document = checkedCombo({
      id,
      label: input.label,
      members: input.members,
      mappings: input.mappings ?? (input.emotion ? [{ emotion: input.emotion, weight: 1, minBand: 'clear' }] : []),
      exposedToLlm: false,
      ...(input.area ? { area: input.area } : {}),
    })
    if (!document)
      return
    document.exposedToLlm = entrySlots({ ...document, kind: 'combo', mappings: [], group: null, confirmed: true, fileName: '', parameterIds: [] }, catalog.value).length > 0
    if (write({ ...curated.value, combos: [...curated.value.combos ?? [], document] }))
      return id
  }

  function updateCombo(id: string, patch: ComboPatch) {
    const previous = curated.value.combos?.find(combo => combo.id === id)
    if (!previous)
      return
    const { area, ...rest } = patch
    const merged = { ...previous, ...rest, id }
    if (area === null)
      delete merged.area
    else if (area)
      merged.area = area
    const document = checkedCombo(merged)
    if (document)
      return write({ ...curated.value, combos: curated.value.combos!.map(combo => combo.id === id ? document : combo) })
  }

  function createCustom(input: Omit<CustomExpressionDocument, 'id'>) {
    const id = `custom:${crypto.randomUUID()}`
    if (write({ ...curated.value, customs: [...curated.value.customs ?? [], { ...input, id }] }))
      return id
  }

  function updateCustom(id: string, patch: CustomPatch) {
    if (!curated.value.customs?.some(custom => custom.id === id))
      return
    const { area, ...rest } = patch
    return write({
      ...curated.value,
      customs: curated.value.customs.map((custom) => {
        if (custom.id !== id)
          return custom
        const merged = { ...custom, ...rest, id }
        if (area === null)
          delete merged.area
        else if (area)
          merged.area = area
        return merged
      }),
    })
  }

  /** Returns the new id, or undefined when the document is invalid or the model already holds {@link MAX_MODEL_ITEMS} items. */
  function createItem(input: CreateItemInput) {
    if ((curated.value.items?.length ?? 0) >= MAX_MODEL_ITEMS) {
      console.warn(`[expression-store] Item refused: a model holds at most ${MAX_MODEL_ITEMS} items.`)
      return
    }
    const id = `item:${crypto.randomUUID()}`
    if (write({ ...curated.value, items: [...curated.value.items ?? [], { exposedToLlm: false, hides: [], link: 'none', ...input, id }] }))
      return id
  }

  function updateItem(id: string, patch: ItemPatch) {
    if (!curated.value.items?.some(item => item.id === id))
      return
    const { area, ...rest } = patch
    return write({
      ...curated.value,
      items: curated.value.items.map((item) => {
        if (item.id !== id)
          return item
        const merged = { ...item, ...rest, id }
        if (area === null)
          delete merged.area
        else if (area)
          merged.area = area
        return merged
      }),
    })
  }

  /**
   * Removes entries of any kind with the shared cascade ({@link withoutEntries}) and saves the catalog. Returns the
   * documents the store now holds, with `rest` cascaded from the given one, or undefined when the catalog was refused.
   */
  function removeEntries(ids: ReadonlySet<string>, rest: readonly string[]): { documents: ExpressionDocuments, removedIds: Set<string> } | undefined {
    const result = withoutEntries({ catalog: curated.value, rest }, ids)
    if (write(result.documents.catalog))
      return result
  }

  return { persistCurated, updateEntry, resetEntry, createCombo, updateCombo, createCustom, updateCustom, createItem, updateItem, removeEntries }
}
