import type { WindowRole } from '../window-history/recording'

/** Windows that no screenshot shows: without a known use, without a page to see, over other apps, or a review itself. */
const NEVER_CAPTURED = ['unknown', 'beat-sync', 'desktop-overlay', 'capture-preview'] as const satisfies WindowRole[]

export type CapturableRole = Exclude<WindowRole, typeof NEVER_CAPTURED[number]>

export function isCapturableRole(role: WindowRole): role is CapturableRole {
  return !(NEVER_CAPTURED as readonly WindowRole[]).includes(role)
}
