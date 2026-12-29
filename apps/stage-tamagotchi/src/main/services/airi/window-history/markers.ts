import type { WindowMarkerList } from '../../../../shared/eventa'

import { sortBy } from 'es-toolkit'

import { DiagnosticsFailure } from '../../../diagnostics/failure'
import { readWindowHistory } from '../../../diagnostics/reader'

/** A list is for finding a recent problem. The command lists every marker. */
const LISTED_MARKERS = 100

/** Reads the markers of every session from the disk, the newest first. `null` when the history cannot be read. */
export async function listWindowMarkers(directory: string): Promise<WindowMarkerList | null> {
  const markers: WindowMarkerList['markers'] = []
  try {
    for await (const event of readWindowHistory(directory, { retentionAtMs: Date.now(), markersOnly: true })) {
      if (event.kind !== 'entry' || event.entry.record.type !== 'marker')
        continue
      const { session, record: { seq, at, source } } = event.entry
      markers.push({ id: `${session}-${seq}`, at, source })
    }
  }
  catch (error) {
    // Without a segment there is nothing to list.
    if (!(error instanceof DiagnosticsFailure) || error.code !== 'recording-not-found')
      return null
  }
  return { markers: sortBy(markers, ['at']).reverse().slice(0, LISTED_MARKERS), total: markers.length }
}
