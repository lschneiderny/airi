import type { WindowHistoryBodyRecord, WindowHistoryHeader, WindowRole } from '../../shared/window-history/recording'
import type { HistoryEntry } from './reader'

import { isEqual } from 'es-toolkit'

import { DETAIL_LIMIT } from './problems'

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
  /** What the lists above leave out past their limit. `windowRecords` counts the records of windows without an entry. */
  omitted: { runs: number, windowRecords: number, markers: number }
}

function windowsOf(record: WindowHistoryBodyRecord): { id: number, role: WindowRole }[] {
  if ('windows' in record)
    return record.windows
  return 'window' in record && record.window ? [record.window] : []
}

/** Counts the entries of one session at a time as they are read. Its size does not depend on the length of a history. */
export class HistorySummary {
  #summary: SessionSummary | undefined
  #windows = new Map<number, WindowSummary>()
  #lastRun: SessionSummary['runs'][number] | undefined

  /** Returns the finished summary of the session before when `entry` starts another one. */
  add({ session, segment, record }: HistoryEntry): SessionSummary | undefined {
    const finished = this.#summary?.session === session ? undefined : this.finish()
    const summary = this.#summary ??= { session, firstAt: null, lastAt: null, segments: 0, runs: [], windows: [], records: {}, outcomes: {}, lostRecords: 0, markers: [], omitted: { runs: 0, windowRecords: 0, markers: 0 } }

    if (record.type === 'header') {
      const { build, os, displayBackend, stageMode } = record
      const run = { build, os, displayBackend, stageMode }
      summary.segments += 1
      if (!isEqual(this.#lastRun, run)) {
        if (summary.runs.length < DETAIL_LIMIT)
          summary.runs.push(run)
        else
          summary.omitted.runs += 1
      }
      this.#lastRun = run
      return finished
    }

    summary.firstAt = summary.firstAt === null || record.at < summary.firstAt ? record.at : summary.firstAt
    summary.lastAt = summary.lastAt === null || record.at > summary.lastAt ? record.at : summary.lastAt
    summary.records[record.type] = (summary.records[record.type] ?? 0) + 1
    if ('outcome' in record)
      summary.outcomes[record.outcome] = (summary.outcomes[record.outcome] ?? 0) + 1
    if (record.type === 'gap')
      summary.lostRecords += record.dropped
    if (record.type === 'marker') {
      if (summary.markers.length < DETAIL_LIMIT)
        summary.markers.push({ segment, seq: record.seq, at: record.at, source: record.source })
      else
        summary.omitted.markers += 1
    }

    for (const { id, role } of windowsOf(record)) {
      let window = this.#windows.get(id)
      if (!window) {
        if (summary.windows.length >= DETAIL_LIMIT) {
          summary.omitted.windowRecords += 1
          continue
        }
        window = { id, role, records: 0, closed: false }
        this.#windows.set(id, window)
        summary.windows.push(window)
      }
      window.records += 1
      window.closed ||= record.type === 'window-changed' && record.change === 'closed'
    }
    return finished
  }

  /** Ends the current session and returns its summary, or `undefined` when there is none. */
  finish(): SessionSummary | undefined {
    const summary = this.#summary
    this.#summary = undefined
    this.#windows = new Map()
    this.#lastRun = undefined
    return summary
  }
}
