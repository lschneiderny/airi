import type { WindowHistoryRecord } from '../../shared/window-history/recording'
import type { HistoryFilter } from './arguments'
import type { HistoryEntry } from './reader'

import { parseISO } from 'date-fns'

type TimeRange = Pick<HistoryFilter, 'sinceMs' | 'untilMs'>
type Losses = Pick<Extract<WindowHistoryRecord, { type: 'gap' }>, 'from' | 'to'>

function overlaps(startMs: number, endMs: number, { sinceMs, untilMs }: TimeRange): boolean {
  return (sinceMs === null || endMs >= sinceMs) && (untilMs === null || startMs < untilMs)
}

/** Whether losses can be in the range. When the clock was set back between them, the last one has the earlier time. */
export function lossesInRange({ from, to }: Losses, range: TimeRange): boolean {
  const times = [parseISO(from.at).getTime(), parseISO(to.at).getTime()]
  return overlaps(Math.min(...times), Math.max(...times), range)
}

/** Whether any part of what the record describes is in the range. Most records describe one moment; `at` is the end of the others. */
export function inRange(record: WindowHistoryRecord, range: TimeRange): boolean {
  if (record.type === 'gap')
    return lossesInRange(record, range)
  const endMs = parseISO(record.at).getTime()
  return overlaps('durationMs' in record ? endMs - record.durationMs : endMs, endMs, range)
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
