import type { BrowserWindow } from 'electron'

import type { FullscreenSurfaceId } from '../../../shared/eventa'

/** What a host of the fullscreen mode shows: a surface, the way into or out of the mode, or nothing of the mode. */
type ShownSurface = FullscreenSurfaceId | 'transition' | undefined

const changeListeners = new Set<(window: BrowserWindow) => void>()

/**
 * Follows what `window` shows of the fullscreen mode, because a switch between surfaces is no navigation. Create one for
 * each window that hosts the mode, and call the result with what shows now. Only a change reaches the listeners.
 */
export function followShownSurface(window: BrowserWindow): (surface: ShownSurface) => void {
  let shown: ShownSurface
  // A new document shows nothing of the mode until it reports, also when it then shows the same surface again.
  window.webContents.on('did-navigate', () => shown = undefined)
  return (surface) => {
    if (surface === shown)
      return
    shown = surface
    for (const listener of changeListeners)
      listener(window)
  }
}

/** Runs `listener` when `window` shows another surface, and returns the function that stops it. */
export function onShownSurfaceChanged(window: BrowserWindow, listener: () => void): () => void {
  const onChange = (changed: BrowserWindow): void => {
    if (changed === window)
      listener()
  }
  changeListeners.add(onChange)
  return () => {
    changeListeners.delete(onChange)
  }
}
