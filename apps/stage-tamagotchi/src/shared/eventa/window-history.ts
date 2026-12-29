import type { PageReport } from '../window-history/page-report'
import type { WindowHistoryBodyRecord } from '../window-history/recording'

import { defineEventa, defineInvokeEventa } from '@moeru/eventa'

type Gap = Extract<WindowHistoryBodyRecord, { type: 'gap' }>
type Marker = Extract<WindowHistoryBodyRecord, { type: 'marker' }>

/** Observations that are not in the history: how many, the first and the last one, and why. */
export type WindowHistoryLoss = Pick<Gap, 'reason' | 'dropped' | 'from' | 'to'>

/** What the recorder does now. It holds no error text, because that can name a path with the user's login. */
export interface WindowHistoryStatus {
  /**
   * - `starting`: the first records are not stored yet. It stays so while the disk refuses them after an app start.
   * - `stopping`: nothing is observed any more, and what was observed is still being stored.
   */
  state: 'off' | 'starting' | 'recording' | 'stopping' | 'clearing'
  /** Whether the windows are observed, or will be as soon as a clear is done. A stop turns it off at once. */
  enabled: boolean
  /** The latest failure, until something is stored again. */
  failure: {
    /** `restart`: a clear deleted the history, and then the recording could not go on. */
    during: 'start' | 'write' | 'stop' | 'clear' | 'restart' | 'retention'
    /** The reasons of a `gap`, so a lost observation can be reported as is. */
    reason: Exclude<Gap['reason'], 'queue-full'>
    /** The recorder tries again by itself. Otherwise the user has to repeat the action. */
    retrying: boolean
  } | null
  /** What no `gap` record reports yet, at most one entry for each reason. */
  unreported: WindowHistoryLoss[]
  /** Every lost observation since the app started or the history was cleared, also the ones that a `gap` reports. */
  lost: number
}

/** The recorder and the user's saved choice. Main owns both. */
export interface WindowHistoryState extends WindowHistoryStatus {
  /**
   * Whether the next app start does what the user sees now.
   *
   * - `saving-on`, `saving-off`: the newest choice is not on disk yet. If AIRI ends now, the next start can do the
   *   opposite.
   * - `still-on`: recording is off, but the saved choice is on or cannot be read, so it can start again with the app.
   */
  choice: 'saved' | 'saving-on' | 'saving-off' | 'still-on'
  /**
   * Recording did not start, because the choice to record could not be saved. It holds until the next choice, and says
   * nothing about the file: `choice` can be `still-on` as well.
   */
  startNotSaved: boolean
  /** The newest window marker since the app started or the history was cleared. It says nothing about earlier ones. */
  marker: Pick<Marker, 'at' | 'source'> & { state: 'saving' | 'saved' | 'failed' } | null
  /** Rises when the saved markers can have changed, so that a window knows when to ask for them again. */
  markersRevision: number
  /** Rises when saved markers are gone. A list from before must not be shown any longer, also not until the next one comes. */
  markerRemovals: number
}

export interface WindowMarkerList {
  /** The newest first, up to a limit. `id` is the one that `airi-diagnostics history --marker` takes. */
  markers: (Pick<Marker, 'at' | 'source'> & { id: string })[]
  total: number
  /** A part of the history cannot be read, so saved markers can be missing here. */
  incomplete: boolean
}

export interface WindowHistoryErased {
  /** No recorded history is left. */
  historyDeleted: boolean
  /** The saved choice is off, so recording does not start again with the app. */
  offSaved: boolean
}

/** What a window report covers: the time around a saved marker, or a range. Both ends of a range are UTC milliseconds. */
export type WindowReportRequest = (
  | { marker: string, minutes: number }
  | { sinceMs: number, untilMs: number }
) & {
  /** Adds the UTC times, and the versions that hold a date. Without it, the report has only offsets from the marker or the start. */
  utc: boolean
}

export type WindowReportPreview
  = | {
    status: 'ready'
    /** Names this report for {@link windowReportSave}. */
    id: string
    /** The exact content of the file that a save writes. */
    json: string
    events: number
    /** A part of the history cannot be read or is not written yet, so events can be missing. */
    incomplete: boolean
  }
  /** Nothing that can be read holds the marker any longer. */
  | { status: 'marker-gone' }
  | { status: 'too-large' }
  | { status: 'unreadable' }
  /** The range starts after now. */
  | { status: 'future-range' }
  /** A newer request, a discard or a deletion of the history came first. */
  | { status: 'superseded' }

/** `gone`: main no longer holds the report, for example because the history was deleted. Preview it again. */
export type WindowReportSaved = 'saved' | 'cancelled' | 'failed' | 'gone'

export const windowHistoryGet = defineInvokeEventa<WindowHistoryState>('eventa:invoke:electron:window-history:get')
export const windowHistoryChanged = defineEventa<WindowHistoryState>('eventa:event:electron:window-history:changed')

/** Resolves when the change is done or has failed. {@link windowHistoryChanged} says which. */
export const windowHistorySetEnabled = defineInvokeEventa<void, { enabled: boolean }>('eventa:invoke:electron:window-history:set-enabled')
/** Deletes the history and keeps the choice. It resolves as {@link windowHistorySetEnabled} does. */
export const windowHistoryClear = defineInvokeEventa<void>('eventa:invoke:electron:window-history:clear')
/** Saves the state of the windows as they are when main gets this, also while recording is off. {@link windowHistoryChanged} says whether it worked. */
export const windowHistoryMark = defineInvokeEventa<void>('eventa:invoke:electron:window-history:mark')
/**
 * Reads the saved markers, or `null` when nothing of the history can be read. With `ifChanged`, main reads the disk only
 * if a marker was saved since the last read. It takes removed ones out of that read without another one.
 */
export const windowHistoryMarkers = defineInvokeEventa<WindowMarkerList | null, void | { ifChanged: true }>('eventa:invoke:electron:window-history:markers')
/** Tries a failed start or write again now. */
export const windowHistoryRetry = defineInvokeEventa<void>('eventa:invoke:electron:window-history:retry')
/** For "Delete all data": stops, saves that recording is off, and deletes the history. The answer says what worked. */
export const windowHistoryErase = defineInvokeEventa<WindowHistoryErased>('eventa:invoke:electron:window-history:erase')

/** A page reports its place whether or not anything records. Main keeps only the latest one, and checks every report. */
export const windowHistoryPageReport = defineEventa<PageReport>('eventa:event:electron:window-history:page-report')
/** Builds a report from what is saved now, and holds it for the window that asks until it asks for another one. */
export const windowReportPreview = defineInvokeEventa<WindowReportPreview, WindowReportRequest>('eventa:invoke:electron:window-history:report-preview')
/** Asks the user for a file and writes the previewed report there. The report stays for another try. */
export const windowReportSave = defineInvokeEventa<WindowReportSaved, { id: string }>('eventa:invoke:electron:window-history:report-save')
/** Ends a preview or its reading. */
export const windowReportDiscard = defineInvokeEventa<void>('eventa:invoke:electron:window-history:report-discard')
