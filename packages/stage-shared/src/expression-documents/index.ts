import type { CuratedCatalogDocument } from '../expression-performance'
import type { ExpressionDocumentStorage } from './storage'
import type { ExpressionDocuments } from './transforms'

import { errorMessageFrom } from '@moeru/std'

import { parseCuratedCatalogDocument, parseRestSet } from '../expression-performance'
import { createLocalExpressionDocumentStorage } from './storage'
import { withoutItemAssets } from './transforms'

export { createLocalExpressionDocumentStorage, createMemoryExpressionDocumentStorage } from './storage'
export type { ExpressionDocumentKind, ExpressionDocumentStorage } from './storage'
export { restOfExisting, withoutEntries, withoutItemAssets } from './transforms'
export type { ExpressionDocuments } from './transforms'

/** A catalog with no curation, which a model without a valid stored catalog starts from. */
function emptyCatalog(): CuratedCatalogDocument {
  return { version: 1, overrides: [] }
}

/**
 * Every model's expression documents, loaded or not, on one storage. The stage window owns the writes: its expression
 * stores save the loaded model's documents, and it strips removed library assets from every model. The one other
 * writer removes a deleted display model's documents, which no stage holds. Settings code reads through
 * {@link ExpressionDocumentReader}.
 *
 * It keeps no cache: each call reads the storage, so a write from another window is seen at the next call, and
 * `subscribe` says when to make it.
 */
export class ExpressionDocumentStore {
  constructor(private readonly storage: ExpressionDocumentStorage) {}

  /**
   * The model's documents. A catalog that is missing or fails to parse loads as an empty one, and a rest set that fails
   * to parse loads as an empty saved one; both failures are reported, and the stored text stays until the next save.
   */
  load(modelId: string): ExpressionDocuments {
    let catalog = emptyCatalog()
    try {
      const raw = this.storage.read('catalog', modelId)
      if (raw !== null) {
        const parsed = parseCuratedCatalogDocument(JSON.parse(raw))
        if (!parsed.success)
          throw new Error(JSON.stringify(parsed.issues))
        catalog = parsed.value
      }
    }
    catch (error) {
      console.warn('[expression-documents] Invalid curated catalog discarded:', modelId, errorMessageFrom(error))
    }
    let rest: string[] | null = null
    try {
      const raw = this.storage.read('rest', modelId)
      if (raw !== null) {
        rest = []
        const parsed = parseRestSet(JSON.parse(raw))
        if (parsed.success)
          rest = parsed.value.active
        else
          console.warn('[expression-documents] Invalid rest set:', modelId, parsed.issues)
      }
    }
    catch (error) {
      console.warn('[expression-documents] Failed to load rest set:', modelId, errorMessageFrom(error))
    }
    return { catalog, rest }
  }

  /** Saves the catalog as given; the caller validates documents that come from outside the stage. Throws when the storage refuses. */
  saveCatalog(modelId: string, catalog: CuratedCatalogDocument) {
    this.storage.write('catalog', modelId, JSON.stringify(catalog))
  }

  /** Saves the resting look. Throws when the storage refuses. */
  saveRest(modelId: string, rest: readonly string[]) {
    this.storage.write('rest', modelId, JSON.stringify({ version: 1, active: rest }))
  }

  /** Removes both documents of a model whose display model is deleted, so no stage holds them. */
  removeModel(modelId: string) {
    this.storage.remove(modelId)
  }

  /**
   * Strips the given library assets from every model's stored documents with {@link withoutItemAssets}. A catalog that
   * fails to parse is left for its model's load to discard, and a rest set that fails to parse is left as it is. A
   * loaded model applies the same transform to the documents it holds.
   */
  removeItemAssets(assetIds: readonly string[]) {
    const assets = new Set(assetIds)
    for (const modelId of this.storage.modelIds()) {
      try {
        const catalog = this.storedCatalog(modelId)
        if (!catalog)
          continue
        const rest = this.storedRest(modelId)
        const { documents, removedIds } = withoutItemAssets({ catalog, rest }, assets)
        if (removedIds.size === 0)
          continue
        this.saveCatalog(modelId, documents.catalog)
        if (rest && documents.rest && documents.rest.length !== rest.length)
          this.saveRest(modelId, documents.rest)
      }
      catch (error) {
        console.warn('[expression-documents] Failed to remove deleted item assets:', modelId, errorMessageFrom(error))
      }
    }
  }

  /**
   * How many items the model's stored catalog holds. The settings window reads it while the expression system is off,
   * because the stage then disposes its store and its snapshot carries no items.
   */
  itemCount(modelId: string): number {
    return modelId ? this.storedCatalog(modelId)?.items?.length ?? 0 : 0
  }

  /** How many models place the library asset, so a removal confirmation can name them. */
  modelsPlacingAsset(assetId: string): number {
    return this.storage.modelIds().filter(modelId => this.storedCatalog(modelId)?.items?.some(item => item.assetId === assetId)).length
  }

  /** Calls `listener` after any model's documents change, in this window or another; returns the unsubscribe. */
  subscribe(listener: (modelId: string | null) => void): () => void {
    return this.storage.subscribe(listener)
  }

  /** The stored catalog without reporting; `undefined` when it is missing or fails to parse, which the model's load reports. */
  private storedCatalog(modelId: string): CuratedCatalogDocument | undefined {
    try {
      const parsed = parseCuratedCatalogDocument(JSON.parse(this.storage.read('catalog', modelId) ?? 'null'))
      return parsed.success ? parsed.value : undefined
    }
    catch {
      return undefined
    }
  }

  private storedRest(modelId: string): string[] | null {
    try {
      const parsed = parseRestSet(JSON.parse(this.storage.read('rest', modelId) ?? 'null'))
      return parsed.success ? parsed.value.active : null
    }
    catch {
      return null
    }
  }
}

/** What settings code may do with the documents: count what the stage stored, and hear when it changes. */
export type ExpressionDocumentReader = Pick<ExpressionDocumentStore, 'itemCount' | 'modelsPlacingAsset' | 'subscribe'>

let shared: ExpressionDocumentStore | undefined

/** This window's expression documents, on localStorage unless {@link setExpressionDocumentStorage} chose another storage. */
export function useExpressionDocuments(): ExpressionDocumentStore {
  shared ??= new ExpressionDocumentStore(createLocalExpressionDocumentStorage())
  return shared
}

/** This window's expression documents, read-only, for settings code. */
export function useExpressionDocumentReader(): ExpressionDocumentReader {
  return useExpressionDocuments()
}

/**
 * Puts this window's expression documents on another storage and returns them. Tests keep documents in memory with
 * it; call it before creating a store that reads them, because a store keeps the documents it started with.
 */
export function setExpressionDocumentStorage(storage: ExpressionDocumentStorage): ExpressionDocumentStore {
  shared = new ExpressionDocumentStore(storage)
  return shared
}
