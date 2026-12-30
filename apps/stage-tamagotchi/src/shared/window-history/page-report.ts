import type { InferOutput } from 'valibot'

import { integer, literal, maxValue, minValue, number, picklist, pipe, safeParse, strictObject, variant } from 'valibot'

import { DESTINATIONS, DIALOGS } from './recording'

/** Counts the reports of one document, so that main can refuse one that it has seen. */
const sequence = pipe(number(), integer(), minValue(1), maxValue(Number.MAX_SAFE_INTEGER))

/** How a page can end a navigation. The recording format has more outcomes, for what main follows itself. */
const NAVIGATION_OUTCOMES = ['succeeded', 'failed', 'superseded', 'cancelled'] as const

const pageReportSchema = variant('type', [
  strictObject({ sequence, type: literal('navigation'), destination: picklist(DESTINATIONS), outcome: picklist(NAVIGATION_OUTCOMES) }),
  strictObject({ sequence, type: literal('dialog'), dialog: picklist(DIALOGS), change: picklist(['opened', 'closed']) }),
])

/**
 * What a page tells main for window history: codes of recording format 1, and never a route, a parameter or a text. It
 * names no window and no time, because main takes both from the message itself.
 */
export type PageReport = InferOutput<typeof pageReportSchema>

/** Returns the report that `value` holds, or `null` when anything in it is outside the lists. */
export function parsePageReport(value: unknown): PageReport | null {
  const parsed = safeParse(pageReportSchema, value)
  return parsed.success ? parsed.output : null
}
