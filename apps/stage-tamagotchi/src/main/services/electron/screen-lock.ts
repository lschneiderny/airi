import type { LinuxDesktopBridge } from '../linux-desktop'

import { powerMonitor } from 'electron'
import { isLinux } from 'std-env'

/** Whether the user's screen is locked, for a permission of main that has to end with a lock. */
export interface ScreenLock {
  /** `null` when this host cannot tell, now or at all. */
  locked: () => boolean | null
  /** Calls `listener` in the event that changed the answer of `locked`. Returns a function that stops it. */
  onChange: (listener: (locked: boolean | null) => void) => () => void
}

/**
 * Follows the screen lock for the lifetime of the app. Call it once, after the Linux desktop bridge exists.
 *
 * Only a source that answered counts on Linux. macOS reports changes and no state, so its screen counts as unlocked until
 * the first one.
 */
export function watchScreenLock(bridge?: Pick<LinuxDesktopBridge, 'screenLocked' | 'onScreenLocked'>): ScreenLock {
  if (isLinux) {
    return {
      locked: () => bridge?.screenLocked() ?? null,
      onChange: listener => bridge?.onScreenLocked(listener) ?? (() => {}),
    }
  }

  let locked = false
  const listeners = new Set<(locked: boolean) => void>()
  const change = (next: boolean) => () => {
    locked = next
    for (const listener of listeners)
      listener(next)
  }
  powerMonitor.on('lock-screen', change(true))
  powerMonitor.on('unlock-screen', change(false))
  return {
    locked: () => locked,
    onChange: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
