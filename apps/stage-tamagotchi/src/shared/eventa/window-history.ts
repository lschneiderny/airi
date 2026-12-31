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
    /** A part of the history cannot be read, is not there or is not written yet, so events can be missing. */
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

export type WindowReportFileKind = 'image' | 'log' | 'trace'

/** A private file that the user chose in the native dialog, as it is right now, or why there is none to review. */
export type WindowReportFileReview
  = | {
    status: 'review'
    /** Names these exact bytes for {@link windowReportDecideFile}. */
    id: string
    kind: WindowReportFileKind
    /** The whole file. */
    bytes: Uint8Array<ArrayBuffer>
    /** The parts of a PNG that are not for its picture, such as metadata. Compressed text is unpacked. Data inside the pixels is not here. */
    hidden: { type: string, text: string }[]
  }
  | { status: 'cancelled' }
  /** Main no longer holds the report. */
  | { status: 'gone' }
  | { status: 'too-large' }
  | { status: 'unreadable' }
  /** Something wrote to the file while main read it. */
  | { status: 'changed' }
  /** Not a regular file, or not what its extension says. */
  | { status: 'unsupported' }
  /** The dialog did not open. */
  | { status: 'failed' }

/** What a save did with one approved file. */
export type WindowReportFileCopy = { id: string } & (
  /** The approval is used up. `name` is the new file beside the report. */
  | { status: 'saved', name: string }
  /** The file is no longer what the user approved, and main dropped it. */
  | { status: 'changed' }
  /** Still approved, so the next save tries again. */
  | { status: 'unreadable' | 'failed' }
  /** Main holds no approval for the file from before the save, or the report or the file was dropped while the save ran. */
  | { status: 'gone' }
)

export interface WindowReportSaved {
  /**
   * - `gone`: main no longer holds the report, for example because the history was deleted. Preview it again.
   * - `source`: the user chose the place of a file that they added to this report. Main changed nothing there.
   */
  status: 'saved' | 'cancelled' | 'failed' | 'gone' | 'source'
  /** One for each file that the request named. Empty unless the report itself was saved. */
  files: WindowReportFileCopy[]
}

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
 * if a marker was saved or a deletion failed since the last read. It takes removed ones out of that read without another one.
 */
export const windowHistoryMarkers = defineInvokeEventa<WindowMarkerList | null, void | { ifChanged: true }>('eventa:invoke:electron:window-history:markers')
/** Tries a failed start or write again now. */
export const windowHistoryRetry = defineInvokeEventa<void>('eventa:invoke:electron:window-history:retry')
/**
 * For "Delete all data", before a window deletes anything: ends a live inspection. {@link windowHistoryErase} comes last,
 * and ends one that began meanwhile. Main rejects it unless Settings > Data shows in the window that asks.
 */
export const windowHistoryBeforeErase = defineInvokeEventa<void>('eventa:invoke:electron:window-history:before-erase')
/**
 * For "Delete all data": stops, saves that recording is off, and deletes the history. The answer says what worked. Main
 * rejects it as {@link windowHistoryBeforeErase}, but a page that got past that one may finish after the user left it.
 */
export const windowHistoryErase = defineInvokeEventa<WindowHistoryErased>('eventa:invoke:electron:window-history:erase')

/** A page reports its place whether or not anything records. Main keeps only the latest one, and checks every report. */
export const windowHistoryPageReport = defineEventa<PageReport>('eventa:event:electron:window-history:page-report')
/** Builds a report from what is saved now, and holds it for the window that asks until it asks for another one. */
export const windowReportPreview = defineInvokeEventa<WindowReportPreview, WindowReportRequest>('eventa:invoke:electron:window-history:report-preview')
/**
 * Asks the user for a file and writes the previewed report there, then a copy of each private file in `files` beside it.
 * The report stays for another try.
 *
 * `files` has the IDs of the approved files that the page shows. Main copies no other file, also when it holds an
 * approval that the page did not hear of, and it copies none without an approval from before this request.
 */
export const windowReportSave = defineInvokeEventa<WindowReportSaved, { id: string, files: string[] }>('eventa:invoke:electron:window-history:report-save')
/** Asks the user for one private file to review for the report with this ID. An earlier file without a decision is dropped. */
export const windowReportChooseFile = defineInvokeEventa<WindowReportFileReview, { id: string }>('eventa:invoke:electron:window-history:report-choose-file')
/**
 * Approves the reviewed bytes for the next save that names the file, or drops the file, also after an approval. The answer is `false` when
 * main no longer holds a file to approve.
 */
export const windowReportDecideFile = defineInvokeEventa<boolean, { id: string, approved: boolean }>('eventa:invoke:electron:window-history:report-decide-file')
/** Ends a preview or its reading, and drops its private files. */
export const windowReportDiscard = defineInvokeEventa<void>('eventa:invoke:electron:window-history:report-discard')
/**
 * Goes to the window that got the report with this ID when main drops it for another reason than that window: the history
 * is being deleted, or a newer preview took its place. The page can no longer save it or decide about its files.
 */
export const windowReportRevoked = defineEventa<{ id: string }>('eventa:event:electron:window-history:report-revoked')
