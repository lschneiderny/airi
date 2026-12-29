import type { WindowHistoryRecord } from '../../shared/window-history/recording'
import type { HistoryFilter } from './arguments'
import type { HistoryEntry } from './reader'

import { parseISO } from 'date-fns'

/** The time that a record describes. Most records describe one moment; `at` is the end of the others. */
function intervalOf(record: WindowHistoryRecord): { startMs: number, endMs: number } {
  if (record.type === 'gap')
    return { startMs: parseISO(record.from.at).getTime(), endMs: parseISO(record.to.at).getTime() }
  const endMs = parseISO(record.at).getTime()
  return { startMs: 'durationMs' in record ? endMs - record.durationMs : endMs, endMs }
}

/** Whether any part of what the record describes is in the range. */
export function inRange(record: WindowHistoryRecord, { sinceMs, untilMs }: Pick<HistoryFilter, 'sinceMs' | 'untilMs'>): boolean {
  const { startMs, endMs } = intervalOf(record)
  return (sinceMs === null || endMs >= sinceMs) && (untilMs === null || startMs < untilMs)
}

/** The part of a record that concerns the chosen roles, or `null`. A record about no single window concerns every role. */
function selectRoles(record: WindowHistoryRecord, { roles }: HistoryFilter): WindowHistoryRecord | null {
  if (!roles)
    return record
  if ('windows' in record)
    return { ...record, windows: record.windows.filter(window => roles.has(window.role)) }
  return !('window' in record) || record.window === null || roles.has(record.window.role) ? record : null
}

/**
 * Applies a filter to entries in the order in which they were read.
 *
 * A header outside the time range comes along once an entry of its segment is chosen, because only the header tells
 * which build wrote the entry.
 */
export class EntrySelector {
  #header: HistoryEntry | undefined

  constructor(private readonly filter: HistoryFilter) {}

  select(entry: HistoryEntry): HistoryEntry[] {
    if (entry.record.type === 'header')
      this.#header = entry
    const record = inRange(entry.record, this.filter) ? selectRoles(entry.record, this.filter) : null
    if (!record)
      return []
    const selected = this.#header && this.#header !== entry ? [this.#header] : []
    this.#header = undefined
    return [...selected, { ...entry, record }]
  }
}
