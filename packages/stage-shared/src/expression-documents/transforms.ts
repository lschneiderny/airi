import type { CuratedCatalogDocument } from '../expression-performance'

/**
 * A model's expression documents: its curated catalog and its saved resting look. `rest` is null while the model has
 * no saved resting look, which is not the same as a saved empty one.
 */
export interface ExpressionDocuments {
  catalog: CuratedCatalogDocument
  rest: readonly string[] | null
}

/**
 * Removes the given entries from a model's documents and keeps the pair consistent: their item, custom, and combo
 * documents go, combos drop them as members, a combo left without members goes too, and the rest set drops every entry
 * that went. Ids that name no document are ignored. `removedIds` holds every entry that went, the emptied combos
 * included; when it is empty, `documents` is the input unchanged.
 */
export function withoutEntries(documents: ExpressionDocuments, ids: ReadonlySet<string>): { documents: ExpressionDocuments, removedIds: Set<string> } {
  const { catalog } = documents
  const removedIds = new Set<string>()
  for (const entry of [...catalog.items ?? [], ...catalog.customs ?? [], ...catalog.combos ?? []]) {
    if (ids.has(entry.id))
      removedIds.add(entry.id)
  }
  if (removedIds.size === 0)
    return { documents, removedIds }
  const kept = <T extends { id: string }>(list: T[] | undefined) => list?.filter(entry => !removedIds.has(entry.id))
  const combos = kept(catalog.combos)?.map(combo => ({ ...combo, members: combo.members.filter(member => !removedIds.has(member.expressionId)) }))
  for (const combo of combos ?? []) {
    if (combo.members.length === 0)
      removedIds.add(combo.id)
  }
  const next: CuratedCatalogDocument = { ...catalog }
  if (catalog.items)
    next.items = kept(catalog.items)
  if (catalog.customs)
    next.customs = kept(catalog.customs)
  if (combos)
    next.combos = combos.filter(combo => combo.members.length > 0)
  return {
    documents: { catalog: next, rest: documents.rest?.filter(id => !removedIds.has(id)) ?? null },
    removedIds,
  }
}

/** Removes the items that place the given library assets, with everything {@link withoutEntries} removes with them. */
export function withoutItemAssets(documents: ExpressionDocuments, assetIds: ReadonlySet<string>) {
  return withoutEntries(documents, new Set((documents.catalog.items ?? []).filter(item => assetIds.has(item.assetId)).map(item => item.id)))
}

/**
 * The rest set restricted to the entries that exist. Only the renderer that loads a model knows its entries, so it
 * passes them: the Live2D store also counts an item whose asset is missing, while the MMD store counts only its
 * catalog. `canonical` maps a stored id to the entry it names now, such as an alias to its entry; a load passes it, and
 * duplicates it creates collapse to the first.
 */
export function restOfExisting(rest: readonly string[], existing: ReadonlySet<string>, canonical: (id: string) => string = id => id): string[] {
  return [...new Set(rest.map(canonical))].filter(id => existing.has(id))
}
