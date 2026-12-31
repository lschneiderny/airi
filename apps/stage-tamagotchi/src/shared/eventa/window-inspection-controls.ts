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

export interface InspectionState {
  /** The end of the session that runs now, or `null` without one. */
  expiresAtMs: number | null
  /** Why the last session of this app start ended, or `null` while one runs and before the first. */
  ended: InspectionEnd | null
  /** Without lock detection, a session goes on behind a locked screen until its time is over. Tell the user before a start. */
  lockDetection: 'available' | 'unavailable'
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

export const windowInspectionGet = defineInvokeEventa<InspectionState>('eventa:invoke:electron:window-inspection:get')
export const windowInspectionChanged = defineEventa<InspectionState>('eventa:event:electron:window-inspection:changed')

/**
 * Starts, renews or stops the live inspection. Main rejects each one unless it comes from the page of Settings >
 * Developers, where settings show now. A start and a renewal answer `null` when they worked.
 */
export const windowInspectionStart = defineInvokeEventa<InspectionStartRefusal | null>('eventa:invoke:electron:window-inspection:start')
export const windowInspectionRenew = defineInvokeEventa<InspectionRenewRefusal | null>('eventa:invoke:electron:window-inspection:renew')
export const windowInspectionStop = defineInvokeEventa<void>('eventa:invoke:electron:window-inspection:stop')
