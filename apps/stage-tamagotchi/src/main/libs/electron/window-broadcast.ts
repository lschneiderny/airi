import type { Eventa } from '@moeru/eventa'
import type { BrowserWindow } from 'electron'

import { createWindowContext } from './window-context'

/**
 * Emits one Eventa event to each of a set of windows, for an event that has no call sender, such as a progress update.
 *
 * NOTICE:
 * An unbound Eventa main context sends only to the sender of an incoming call, so the event goes out on the context
 * of each window.
 * Source: @moeru/eventa/adapters/electron/main createContext.
 * Remove when Eventa supports broadcasts from an unbound main context.
 */
export function createWindowBroadcast(onError: (error: unknown) => void) {
  return function broadcast<T>(windows: Iterable<BrowserWindow>, event: Eventa<T>, body: T) {
    for (const window of windows) {
      if (window.isDestroyed())
        continue
      void createWindowContext(window).context.emit(event, body).catch(onError)
    }
  }
}
