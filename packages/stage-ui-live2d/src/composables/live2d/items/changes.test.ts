import type { StageItemPlacement } from '@proj-airi/stage-shared/expression-performance'

import type { StageItemFormat } from '../../../utils/stage-item-validator'
import type { Live2DItemFields, Live2DWantedItem } from './changes'

import { MAX_SHOWN_LIVE2D_ITEMS } from '@proj-airi/stage-shared/expression-performance'
import { describe, expect, it } from 'vitest'

import { planLive2DItemChanges } from './changes'

function placement(overrides: Partial<StageItemPlacement> = {}): StageItemPlacement {
  return { x: 10, y: 20, rotation: 0, scale: 1, flipX: false, anchor: { x: 0.5, y: 0.5 }, layer: { kind: 'front' }, ...overrides }
}

function item(id: string, format: StageItemFormat = 'image', overrides: Partial<Live2DItemFields> = {}): Live2DWantedItem {
  return { id, url: `blob:${id}`, format, link: 'none', placement: placement(), hides: [], ...overrides }
}

/** The layer's view of items it already shows: the fields each was last loaded or placed with. */
function shownAs(items: readonly Live2DWantedItem[]) {
  return new Map<string, Live2DItemFields>(items.map(({ id, ...fields }) => [id, fields]))
}

const ids = (items: readonly { id: string }[]) => items.map(entry => entry.id)

describe('planLive2DItemChanges', () => {
  it('plans nothing for a fresh copy of every shown document, so the layer keeps its draw segments', () => {
    const hat = item('item:hat', 'image', { placement: placement({ pin: { drawableId: 'Face', vertices: [0, 1, 2], weights: [1, 0, 0], reference: [0, 0, 1, 0, 0, 1], vertexCount: 3, modelPoint: { x: 1, y: 2 } } }), hides: ['PartHair'] })
    const shown = shownAs([hat])

    // A window that reads the runtime snapshot gets new objects with the same values.
    const changes = planLive2DItemChanges(shown, [structuredClone(hat)])

    expect(changes).toEqual({ remove: [], load: [], place: [], overCap: [] })
  })

  it('places an item again when its placement or hide list changes in value, without loading it again', () => {
    const moved = item('item:moved')
    const unhidden = item('item:unhidden', 'image', { hides: ['PartHair'] })
    const shown = shownAs([moved, unhidden])

    const changes = planLive2DItemChanges(shown, [
      { ...moved, placement: placement({ x: 11 }) },
      { ...unhidden, hides: [] },
    ])

    expect(changes.place.map(change => change.wanted.id)).toEqual(['item:moved', 'item:unhidden'])
    expect(changes.place[0].shown).toBe(shown.get('item:moved'))
    expect(changes.remove).toEqual([])
    expect(changes.load).toEqual([])
  })

  it('loads an item again when its file URL changes', () => {
    const card = item('item:card')

    const changes = planLive2DItemChanges(shownAs([card]), [{ ...card, url: 'blob:replaced' }])

    expect(changes.remove).toEqual(['item:card'])
    expect(ids(changes.load)).toEqual(['item:card'])
    expect(changes.place).toEqual([])
  })

  it('loads a Live2D item again when its link changes, and ignores a link on an image', () => {
    const twin = item('item:twin', 'live2d-zip')
    const badge = item('item:badge', 'image')

    const changes = planLive2DItemChanges(shownAs([twin, badge]), [
      { ...twin, link: 'parameters' },
      { ...badge, link: 'parameters' },
    ])

    expect(changes.remove).toEqual(['item:twin'])
    expect(ids(changes.load)).toEqual(['item:twin'])
    expect(changes.place).toEqual([])
  })

  it('removes items gone from the list and loads new ones in list order', () => {
    const kept = item('item:kept')

    const changes = planLive2DItemChanges(shownAs([item('item:gone'), kept]), [item('item:b'), kept, item('item:a')])

    expect(changes.remove).toEqual(['item:gone'])
    expect(ids(changes.load)).toEqual(['item:b', 'item:a'])
  })

  it('caps Live2D items in list order, keeps loading images past the cap, and removes a shown one pushed past it', () => {
    const models = Array.from({ length: MAX_SHOWN_LIVE2D_ITEMS + 1 }, (_, index) => item(`item:model-${index}`, 'live2d-zip'))
    const last = models[MAX_SHOWN_LIVE2D_ITEMS]
    // The last model shows now; the new order moves it to the end, past the cap.
    const shown = shownAs([last])

    const changes = planLive2DItemChanges(shown, [...models.slice(0, MAX_SHOWN_LIVE2D_ITEMS), item('item:after'), last])

    expect(changes.overCap).toEqual([last.id])
    expect(changes.remove).toEqual([last.id])
    expect(ids(changes.load)).toEqual([...ids(models.slice(0, MAX_SHOWN_LIVE2D_ITEMS)), 'item:after'])
  })
})
