import type { CapturableRole } from '../window-inspection/capturable-roles'

import { defineEventa, defineInvokeEventa } from '@moeru/eventa'

/**
 * Why a session ended.
 *
 * - `screen-lock-unknown`: AIRI could tell whether the screen is locked, and then no longer.
 * - `updating`: the running bundle ends or changes, also by a rollback.
 * - `failed`: the system closed the socket.
 */
export type InspectionEnd
  = | 'stopped'
    | 'expired'
    | 'screen-locked'
    | 'screen-lock-unknown'
    | 'suspended'
    | 'updating'
    | 'data-deleted'
    | 'quitting'
    | 'failed'

/** A window that the user can select for screenshots. Its role and number are all that names it. */
export interface CaptureWindow {
  /** The number that window history and the live inspection use. A window that opens again gets a new one. */
  id: number
  role: CapturableRole
  /** Main gives each page of the window a new number, and so does each session. A selection names the page that it is for. */
  page: number
  /** Only a window that shows can be selected. A selected one can hide, and a request for it is refused meanwhile. */
  visibility: 'shown' | 'hidden' | 'minimized'
  selected: boolean
}

/** What a press on the row of a window asks for. */
export interface CaptureSelection {
  window: number
  /** The `page` of the row. */
  page: number
  selected: boolean
}

/**
 * Why a request for a screenshot brought no whole image. It has no code for what the user did, such as a rejection.
 *
 * - `window-changed`: the window closed, or its page changed, reloaded or crashed.
 * - `requester-left`: the program that asked ended its connection.
 * - `failed`: the system took no picture, or the review could not show it.
 * - `interrupted`: the user approved the image, and its transfer ended early. The program can have a part of it.
 */
export type CaptureFailure = 'timeout' | 'window-changed' | 'window-hidden' | 'requester-left' | 'too-large' | 'failed' | 'interrupted'

/** What the user can still do about the last request for a screenshot, or has to know about it. */
export type CaptureRequestState
  = | { state: 'review', window: number, role: CapturableRole, expiresAtMs: number }
    | { state: 'failed', reason: CaptureFailure }

export interface InspectionState {
  /** The end of the session that runs now, or `null` without one. */
  expiresAtMs: number | null
  /** Why the last session of this app start ended, or `null` while one runs and before the first. */
  ended: InspectionEnd | null
  /** Without lock detection, a session goes on behind a locked screen until its time is over. Tell the user before a start. */
  lockDetection: 'available' | 'unavailable'
  /** Every window that a program could ask a screenshot of, in the order of the numbers. Empty without a session. */
  captureWindows: CaptureWindow[]
  /** `null` before the first request of a session, while a picture is taken, and after the user decided. */
  captureRequest: CaptureRequestState | null
}

/** The state as one window gets it. */
export interface InspectionView extends InspectionState {
  /** The number of the window that reads this, or `null` when main does not know it. */
  thisWindow: number | null
}

/**
 * Why AIRI could not make a private socket.
 *
 * - `unsupported-platform`: AIRI has no private socket on this system.
 * - `no-runtime-directory`: `XDG_RUNTIME_DIR`, or the temporary folder of macOS, is missing or takes no new folder.
 * - `runtime-directory-not-private`: other users can use that folder, or replace it or one above it.
 * - `socket-path-too-long`: the system takes no socket at that path.
 * - `listen-failed`: the system refused the socket.
 * - `profile-not-private`: others can replace the profile, a folder above it, or files in it, or the discovery file could
 *   not be written so that only the user can read it.
 */
export type InspectionStartFailureCode
  = | 'unsupported-platform'
    | 'no-runtime-directory'
    | 'runtime-directory-not-private'
    | 'socket-path-too-long'
    | 'listen-failed'
    | 'profile-not-private'

export type InspectionStartRefusal = InspectionStartFailureCode | 'screen-locked' | 'quitting'
/** After a failure of the system, the session keeps its earlier end. */
export type InspectionRenewRefusal = InspectionStartFailureCode | 'no-session'

export const windowInspectionGet = defineInvokeEventa<InspectionView>('eventa:invoke:electron:window-inspection:get')
export const windowInspectionChanged = defineEventa<InspectionView>('eventa:event:electron:window-inspection:changed')

/**
 * Starts, renews or stops the live inspection. Main rejects each one unless it comes from the page of Settings >
 * Developers, where settings show now. A start and a renewal answer `null` when they worked.
 */
export const windowInspectionStart = defineInvokeEventa<InspectionStartRefusal | null>('eventa:invoke:electron:window-inspection:start')
export const windowInspectionRenew = defineInvokeEventa<InspectionRenewRefusal | null>('eventa:invoke:electron:window-inspection:renew')
export const windowInspectionStop = defineInvokeEventa<void>('eventa:invoke:electron:window-inspection:stop')

/**
 * Selects windows for screenshots, or removes them, for the session that runs. Main takes these from Developers too. A
 * removal always works. A window that cannot be selected, or whose page is no longer the one of the row, stays out, and
 * the next state says so.
 */
export const windowInspectionSelect = defineInvokeEventa<void, CaptureSelection>('eventa:invoke:electron:window-inspection:select')
export const windowInspectionClearSelection = defineInvokeEventa<void>('eventa:invoke:electron:window-inspection:clear-selection')
/** Brings the review of the screenshot that waits to the front. It decides nothing. */
export const windowInspectionShowReview = defineInvokeEventa<void>('eventa:invoke:electron:window-inspection:show-review')
