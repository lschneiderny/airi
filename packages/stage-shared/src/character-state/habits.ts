import type { IdleHabitFamily, IdleHabits } from './types'

import { IDLE_HABIT_FAMILIES, IDLE_SIGNATURE_LIMIT } from './types'

/**
 * `habits` as a card stores them: each family's odds clamped to [0, 2], a family at 1 dropped, the signature without
 * blanks or repeats and cut to `IDLE_SIGNATURE_LIMIT`; `undefined` when nothing differs from Natural's own weights, so a
 * card without habits stores none. An editor rounds the value it edits, so the others keep what the card stored.
 */
export function normalizeHabits(habits: IdleHabits): IdleHabits | undefined {
  const families: Partial<Record<IdleHabitFamily, number>> = {}
  for (const family of IDLE_HABIT_FAMILIES) {
    const value = habits.families?.[family]
    if (value === undefined || !Number.isFinite(value))
      continue
    const odds = Math.min(2, Math.max(0, value))
    if (odds !== 1)
      families[family] = odds
  }
  const signature = [...new Set(habits.signature?.filter(kind => kind !== ''))].slice(0, IDLE_SIGNATURE_LIMIT)
  const normalized: IdleHabits = {
    ...Object.keys(families).length > 0 && { families },
    ...signature.length > 0 && { signature },
  }
  return Object.keys(normalized).length > 0 ? normalized : undefined
}
