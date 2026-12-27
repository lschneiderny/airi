import type { CaptionChannelEvent } from '@proj-airi/stage-shared'

import { readonly, shallowRef } from 'vue'

export interface CaptionItem {
  /** Stable render key and timer owner for one broadcast caption event. */
  id: number
  /** Caption source, used for styling and explicit type-level clears. */
  type: CaptionChannelEvent['type']
  /** Text payload rendered by the overlay. */
  text: string
  /** The turn that the text belongs to, which a clear can name. */
  turnKey?: string
}

export interface UseCaptionItemsOptions {
  /**
   * How long one caption event should stay visible before removing itself.
   *
   * @default 5000
   */
  ttlMs?: number
}

const defaultCaptionItemsOptions = {
  ttlMs: 5_000,
} satisfies Required<UseCaptionItemsOptions>

/**
 * Manages caption overlay items with per-event expiry.
 *
 * Use when:
 * - Broadcast caption updates should age out independently.
 * - Empty caption events should clear only the matching caption source, or only the text of the turn that they name.
 *
 * Expects:
 * - Callers pass plain caption broadcast events.
 * - Callers call `dispose()` when the owner outlives Vue component cleanup.
 *
 * Returns:
 * - Readonly caption items plus actions for adding events and clearing timers.
 */
export function useCaptionItems(options: UseCaptionItemsOptions = {}) {
  const { ttlMs } = { ...defaultCaptionItemsOptions, ...options }
  const items = shallowRef<CaptionItem[]>([])
  const expiryTimers = new Map<CaptionItem['id'], ReturnType<typeof setTimeout>>()
  let nextId = 1

  function clearTimer(id: CaptionItem['id']) {
    const timer = expiryTimers.get(id)
    if (!timer)
      return

    clearTimeout(timer)
    expiryTimers.delete(id)
  }

  function remove(id: CaptionItem['id']) {
    clearTimer(id)
    items.value = items.value.filter(item => item.id !== id)
  }

  /** Removes the text of a caption source, or only the text of one of its turns. */
  function clearType(type: CaptionChannelEvent['type'], turnKey?: string) {
    const matches = (item: CaptionItem) => item.type === type && (turnKey === undefined || item.turnKey === turnKey)
    for (const item of items.value.filter(matches))
      clearTimer(item.id)
    items.value = items.value.filter(item => !matches(item))
  }

  function scheduleExpiry(item: CaptionItem) {
    expiryTimers.set(item.id, setTimeout(() => {
      remove(item.id)
    }, ttlMs))
  }

  function replace(event: CaptionChannelEvent) {
    const matchedItems = items.value.filter(item => item.type === event.type)
    const currentItem = matchedItems.at(-1)
    if (!currentItem) {
      const item: CaptionItem = {
        id: nextId++,
        type: event.type,
        text: event.text,
        turnKey: event.turnKey,
      }
      items.value = [...items.value, item]
      scheduleExpiry(item)
      return
    }

    for (const item of matchedItems)
      clearTimer(item.id)

    const replacement = { ...currentItem, text: event.text, turnKey: event.turnKey }
    items.value = items.value
      .filter(item => item.type !== event.type || item.id === currentItem.id)
      .map(item => item.id === currentItem.id ? replacement : item)
    scheduleExpiry(replacement)
  }

  function add(event: CaptionChannelEvent) {
    if (!event.text.trim()) {
      clearType(event.type, event.turnKey)
      return
    }

    if (event.operation === 'replace') {
      replace(event)
      return
    }

    const item: CaptionItem = {
      id: nextId++,
      type: event.type,
      text: event.text,
      turnKey: event.turnKey,
    }
    items.value = [...items.value, item]
    scheduleExpiry(item)
  }

  function dispose() {
    for (const timer of expiryTimers.values()) {
      clearTimeout(timer)
    }
    expiryTimers.clear()
    items.value = []
  }

  return {
    items: readonly(items),
    add,
    clearType,
    dispose,
  }
}
