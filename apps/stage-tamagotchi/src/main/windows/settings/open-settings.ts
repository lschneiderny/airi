import type { BrowserWindow } from 'electron'

import type { Asked, UiAction } from '../shared/ui-action'

import { WindowClosedDuringCreationError } from '../../libs/electron/window-closed'
import { beginUiAction } from '../shared/ui-action'

/** Opens settings, at `route` when it is set, for a control that the user pressed. */
export type OpenSettings = (route: string | undefined, asked: Asked) => Promise<void>

/** The decoded path of a route, because the caller and the router can escape a parameter in different ways. */
function pathOf(route: string): string {
  const path = route.split('?')[0]!
  try {
    return decodeURIComponent(path)
  }
  catch {
    return path
  }
}

/** Whether `window` shows the page at `route`. The page routes with the URL hash, so the hash names the page that shows. */
function showsRoute(window: BrowserWindow, route: string): boolean {
  const { hash } = new URL(window.webContents.getURL())
  return pathOf(hash.slice(1)) === pathOf(route)
}

/**
 * Runs `open`, and tells window history whether settings then show where they belong. The route is only compared here:
 * window history never gets it.
 */
export async function followSettings(options: {
  route: string | undefined
  asked: Asked
  /** The window that shows settings now, in the fullscreen mode that the user chose. */
  shownIn: () => BrowserWindow | undefined
  open: (action: UiAction) => Promise<void> | void
}): Promise<void> {
  const { route, asked, shownIn, open } = options
  const action = beginUiAction({
    action: 'open-settings',
    asked,
    read: (destinationOf) => {
      const window = shownIn()
      if (!window || window.isDestroyed() || !window.isVisible() || window.isMinimized())
        return false
      const destination = destinationOf(window)
      if (destination === 'unavailable')
        return null
      return (destination === 'settings' || destination === 'developers') && (route === undefined || showsRoute(window, route))
    },
  })
  try {
    await open(action)
  }
  catch (error) {
    if (error instanceof WindowClosedDuringCreationError)
      action.end('cancelled')
    else
      action.failed()
    throw error
  }
  action.applied()
}
