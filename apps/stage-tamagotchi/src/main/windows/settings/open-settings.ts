import type { BrowserWindow } from 'electron'

import type { Asked, UiAction } from '../shared/ui-action'

import { isRendererUnavailable } from '@proj-airi/electron-vueuse/main'
import { is, optional, string } from 'valibot'

import { WindowClosedDuringCreationError } from '../../libs/electron/window-closed'
import { beginUiAction } from '../shared/ui-action'

/** Opens settings, at `route` when it is set, for a control that the user pressed. */
export type OpenSettings = (route: string | undefined, asked: Asked) => Promise<void>

const settingsRoute = optional(string())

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

/**
 * Whether `window` shows the page at `route`, or `null` while its address cannot be read. The page routes with the URL
 * hash, so the hash names the page that shows.
 */
export function showsRoute(window: BrowserWindow, route: string): boolean | null {
  const url = URL.parse(window.webContents.getURL())
  return url && pathOf(url.hash.slice(1)) === pathOf(route)
}

/**
 * Runs `open`, and tells window history whether settings then show where they belong. The route is only compared here:
 * window history never gets it.
 *
 * A page sends `route`, so its type is only a claim. Any other value is refused before a window or the request under way
 * notices it.
 */
export async function followSettings(options: {
  route: string | undefined
  asked: Asked
  /** The window that shows settings now, in the fullscreen mode that the user chose. */
  shownIn: () => BrowserWindow | undefined
  open: (action: UiAction) => Promise<void> | void
}): Promise<void> {
  const { route, asked, shownIn, open } = options
  if (!is(settingsRoute, route))
    throw new TypeError('The settings route is not a string')
  const action = beginUiAction({
    action: 'open-settings',
    asked,
    read: (destinationOf) => {
      const window = shownIn()
      if (!window || window.isDestroyed() || !window.isVisible() || window.isMinimized())
        return false
      const destination = destinationOf(window)
      if (destination === 'unavailable' || !window.webContents || isRendererUnavailable(window))
        return null
      if (destination !== 'settings' && destination !== 'developers')
        return false
      return route === undefined || showsRoute(window, route)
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
