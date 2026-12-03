import type { ItemExpressionDocument, StageItemPlacement } from '@proj-airi/stage-shared/expression-performance'

import type { StageItemFormat } from '../../../utils/stage-item-validator'

import { MAX_SHOWN_LIVE2D_ITEMS } from '@proj-airi/stage-shared/expression-performance'
import { isEqual } from 'es-toolkit'

/** The fields of a shown item that decide whether the layer loads it again or places it again. */
export interface Live2DItemFields {
  url: string
  format: StageItemFormat
  link: ItemExpressionDocument['link']
  placement: StageItemPlacement
  hides: readonly string[]
}

/** An item the scene wants to show, by its document id. */
export interface Live2DWantedItem extends Live2DItemFields {
  id: string
}

/** What the layer does to show exactly the wanted items. */
export interface Live2DItemChanges<S extends Live2DItemFields, T extends Live2DWantedItem> {
  /** Ids of shown items to release: gone from the list, past the cap, or loading again. Runs first. */
  remove: string[]
  /** Items to load, in list order: new ones, and those whose file URL or link changed. */
  load: T[]
  /** Shown items whose placement or hide list changed in value, with the wanted fields to place them with. */
  place: { shown: S, wanted: T }[]
  /** Ids of Live2D items past `MAX_SHOWN_LIVE2D_ITEMS`, in list order; they never load. */
  overCap: string[]
}

/**
 * Plans how the item layer goes from the items it shows to the wanted ones.
 *
 * - A change of file URL, or of a Live2D item's parameter link, loads the item again; a link means nothing to an
 *   image or a GIF.
 * - A change of placement or hide list in value places it again. Fields compare by value, because windows that read
 *   items from the runtime snapshot get fresh copies of unchanged documents on every snapshot, and placing again drops
 *   a held pose and blanks the hit tests for a frame.
 * - Live2D items past `MAX_SHOWN_LIVE2D_ITEMS`, in list order, never load, and one already shown is removed. The
 *   expression store refuses them before they get here, so this guards only a caller that skipped it.
 *
 * `shown` maps each shown item's id to its fields as they were last loaded or placed.
 */
export function planLive2DItemChanges<S extends Live2DItemFields, T extends Live2DWantedItem>(
  shown: ReadonlyMap<string, S>,
  wanted: readonly T[],
): Live2DItemChanges<S, T> {
  const changes: Live2DItemChanges<S, T> = { remove: [], load: [], place: [], overCap: [] }
  const kept = new Map<string, T>()
  let live2dItems = 0
  for (const item of wanted) {
    if (item.format === 'live2d-zip' && ++live2dItems > MAX_SHOWN_LIVE2D_ITEMS)
      changes.overCap.push(item.id)
    else
      kept.set(item.id, item)
  }

  for (const [id, fields] of shown) {
    const next = kept.get(id)
    if (!next || next.url !== fields.url || (fields.format === 'live2d-zip' && next.link !== fields.link))
      changes.remove.push(id)
  }
  const removed = new Set(changes.remove)
  for (const [id, item] of kept) {
    const fields = shown.get(id)
    if (!fields || removed.has(id))
      changes.load.push(item)
    else if (!isEqual(fields.placement, item.placement) || !isEqual(fields.hides, item.hides))
      changes.place.push({ shown: fields, wanted: item })
  }
  return changes
}
