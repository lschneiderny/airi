import type { WindowHistoryBodyRecord, WindowHistoryHeader, WindowRole } from '../../shared/window-history/recording'
import type { HistoryEntry } from './reader'

import { isEqual } from 'es-toolkit'

interface WindowSummary {
  id: number
  role: WindowRole
  records: number
  closed: boolean
}

export interface SessionSummary {
  session: string
  /** `null` when only the header of a segment was chosen or readable. */
  firstAt: string | null
  lastAt: string | null
  segments: number
  /** What ran, in order. An update changes the build within a session. */
  runs: Pick<WindowHistoryHeader, 'build' | 'os' | 'displayBackend' | 'stageMode'>[]
  windows: WindowSummary[]
  records: Partial<Record<WindowHistoryBodyRecord['type'], number>>
  /** The outcomes of loads, moves, operations and actions. */
  outcomes: Record<string, number>
  lostRecords: number
  markers: { segment: number, seq: number, at: string, source: 'tray' | 'developers' }[]
}

function windowsOf(record: WindowHistoryBodyRecord): { id: number, role: WindowRole }[] {
  if ('windows' in record)
    return record.windows
  return 'window' in record && record.window ? [record.window] : []
}

/** Counts entries as they are read, so its size depends on the sessions and windows and not on the length of a history. */
export class HistorySummary {
  readonly sessions: SessionSummary[] = []

  add({ session, segment, record }: HistoryEntry): void {
    let summary = this.sessions.at(-1)
    if (summary?.session !== session) {
      summary = { session, firstAt: null, lastAt: null, segments: 0, runs: [], windows: [], records: {}, outcomes: {}, lostRecords: 0, markers: [] }
      this.sessions.push(summary)
    }

    if (record.type === 'header') {
      const { build, os, displayBackend, stageMode } = record
      const run = { build, os, displayBackend, stageMode }
      summary.segments += 1
      if (!isEqual(summary.runs.at(-1), run))
        summary.runs.push(run)
      return
    }

    summary.firstAt = summary.firstAt === null || record.at < summary.firstAt ? record.at : summary.firstAt
    summary.lastAt = summary.lastAt === null || record.at > summary.lastAt ? record.at : summary.lastAt
    summary.records[record.type] = (summary.records[record.type] ?? 0) + 1
    if ('outcome' in record)
      summary.outcomes[record.outcome] = (summary.outcomes[record.outcome] ?? 0) + 1
    if (record.type === 'gap')
      summary.lostRecords += record.dropped
    if (record.type === 'marker')
      summary.markers.push({ segment, seq: record.seq, at: record.at, source: record.source })

    for (const { id, role } of windowsOf(record)) {
      let window = summary.windows.find(known => known.id === id)
      if (!window) {
        window = { id, role, records: 0, closed: false }
        summary.windows.push(window)
      }
      window.records += 1
      window.closed ||= record.type === 'window-changed' && record.change === 'closed'
    }
  }
}
