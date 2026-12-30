import type { WindowMarkerList } from '../../../../shared/eventa'
import type { SegmentFile } from '../../../../shared/window-history/recording'

import { Mutex } from 'async-mutex'
import { sortBy } from 'es-toolkit'

import { segmentExpiryMs } from '../../../../shared/window-history/recording'
import { DiagnosticsFailure } from '../../../diagnostics/failure'
import { readWindowHistory } from '../../../diagnostics/reader'

/** A list is for finding a recent problem. The command lists every marker. */
const LISTED_MARKERS = 100

/** A segment that has something to say in the list. */
interface ListedSegment {
  markers: WindowMarkerList['markers']
  /** A part of it cannot be read. */
  damaged: boolean
  expiresAtMs: number
}

type SegmentName = Pick<SegmentFile, 'session' | 'segment'>

const keyOf = ({ session, segment }: SegmentName): string => `${session}-${segment}`

/**
 * The saved markers of every session.
 *
 * A read goes through the whole history, which can take seconds. Only a new marker or a user who asks for it is worth
 * that, so a removal is taken out of what the last read found.
 */
export class WindowMarkers {
  /** One read at a time. The calls that wait meanwhile share the next one. */
  readonly #reads = new Mutex()
  /** What the last read found, or `null` before one worked. */
  #segments: Map<string, ListedSegment> | null = null
  #stale = true
  /** The segments that went while a read is under way, because it can have seen them before. */
  #removedMeanwhile: Set<string> | null = null
  /** The whole history went while a read is under way. */
  #clearedMeanwhile = false

  constructor(private readonly directory: string) {}

  /** The next list needs a read, because a marker was saved, or because a failed deletion does not say what is left. */
  expectNew(): void {
    this.#stale = true
  }

  /** Call it for every segment that is deleted. Returns whether the list changed. */
  remove(segment: SegmentName): boolean {
    const key = keyOf(segment)
    this.#removedMeanwhile?.add(key)
    return this.#segments?.delete(key) ?? false
  }

  /**
   * Call it when the history is deleted. {@link remove} hears only of the segments that were still in the folder, and
   * not of ones that the user moved away before. Returns whether the list changed.
   */
  removeAll(): boolean {
    this.#clearedMeanwhile = true
    const listed = this.#segments?.size ?? 0
    this.#segments?.clear()
    return listed > 0
  }

  /** Takes out what no read shows any longer, also when the file cannot be deleted. Returns whether the list changed. */
  removeExpired(): boolean {
    const nowMs = Date.now()
    const expired = [...this.#segments ?? []].filter(([, { expiresAtMs }]) => expiresAtMs <= nowMs)
    for (const [key] of expired)
      this.#segments?.delete(key)
    return expired.length > 0
  }

  /**
   * The newest first. `null` when nothing of the history can be read. After a read that failed, the list holds what the
   * last one found and is still there.
   */
  list({ ifChanged = false } = {}): Promise<WindowMarkerList | null> {
    this.#stale ||= !ifChanged
    return this.#reads.runExclusive(async () => {
      const failed = this.#stale && !await this.#read()
      if (!this.#segments)
        return null
      const nowMs = Date.now()
      const segments = [...this.#segments.values()].filter(({ expiresAtMs }) => expiresAtMs > nowMs)
      const markers = segments.flatMap(segment => segment.markers)
      return {
        markers: sortBy(markers, ['at']).reverse().slice(0, LISTED_MARKERS),
        total: markers.length,
        incomplete: failed || segments.some(({ damaged }) => damaged),
      }
    })
  }

  /** Returns whether it worked. */
  async #read(): Promise<boolean> {
    const segments = new Map<string, ListedSegment>()
    const removed = this.#removedMeanwhile = new Set<string>()
    // A marker that is saved from now on can be missed, so it asks for another read.
    this.#stale = false
    this.#clearedMeanwhile = false
    let header: { key: string, expiresAtMs: number } | undefined
    const listed = (name: SegmentName): ListedSegment => {
      const key = keyOf(name)
      // Without a header nothing says how old the segment is.
      const segment = segments.get(key) ?? { markers: [], damaged: false, expiresAtMs: header?.key === key ? header.expiresAtMs : Number.POSITIVE_INFINITY }
      segments.set(key, segment)
      return segment
    }
    try {
      for await (const event of readWindowHistory(this.directory, { retentionAtMs: Date.now(), markersOnly: true })) {
        // A notice names what was removed or never saved, so no saved marker is missing because of it.
        if (event.kind === 'error')
          listed(event.error).damaged = true
        if (event.kind !== 'entry')
          continue
        const { entry, entry: { session, record } } = event
        if (record.type === 'header')
          header = { key: keyOf(entry), expiresAtMs: segmentExpiryMs(record.at) }
        else if (record.type === 'marker')
          listed(entry).markers.push({ id: `${session}-${record.seq}`, at: record.at, source: record.source })
      }
    }
    catch (error) {
      // Without a segment there is nothing to list.
      if (!(error instanceof DiagnosticsFailure) || error.code !== 'recording-not-found') {
        this.#stale = true
        return false
      }
    }
    finally {
      this.#removedMeanwhile = null
    }
    for (const key of removed)
      segments.delete(key)
    // A marker that was saved after the clear asks for another read.
    if (this.#clearedMeanwhile)
      segments.clear()
    this.#segments = segments
    return true
  }
}
