import type { BrowserWindow, BrowserWindowConstructorOptions, Rectangle } from 'electron'

import { isLinux, isMacOS } from 'std-env'

import { getPreloadPath } from '../../libs/electron/location'
import { setWindowAlwaysOnTop } from '../shared/window'

/**
 * Builds BrowserWindow options for the full-screen desktop stage.
 *
 * Use when:
 * - Creating the stage window over the home display's work area
 * - Testing the stage window flags without starting Electron
 *
 * Expects:
 * - `workArea` is the home display's work area in Electron DIP screen coordinates
 *
 * Returns:
 * - Options for a frameless, transparent, hidden window that stays out of the taskbar. Unlike the desktop overlay it
 *   is focusable (the Controls Island and touch need input) and has no content protection (screenshots and OBS must
 *   see the character). The preload script is the shared one of the running bundle, as for every other window, so
 *   the page gets `window.electron`.
 */
export function createStageWindowOptions(params: {
  workArea: Rectangle
}): BrowserWindowConstructorOptions {
  return {
    title: 'AIRI',
    x: params.workArea.x,
    y: params.workArea.y,
    width: params.workArea.width,
    height: params.workArea.height,
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    roundedCorners: false,
    skipTaskbar: true,
    focusable: true,
    // KWin places the window on native Wayland and cannot resize one whose size Electron pinned, so on Linux the window
    // stays resizable to follow a display whose scale or size changed, or a crossing to a display of another size.
    // Frameless and click-through, it offers the user no edge to resize it by.
    resizable: isLinux,
    // A panel window can stay above full-screen apps on macOS, as the classic main window does.
    type: isMacOS ? 'panel' : undefined,
    webPreferences: {
      preload: getPreloadPath(),
      sandbox: false,
      backgroundThrottling: false,
    },
  }
}

/**
 * Makes the stage window click-through and keeps it above other windows on every workspace.
 *
 * The renderer captures the mouse again only over the character's pixels.
 */
export function applyStageInputIsolation(
  window: Pick<BrowserWindow, 'setAlwaysOnTop' | 'setHiddenInMissionControl' | 'setIgnoreMouseEvents' | 'setVisibleOnAllWorkspaces' | 'setWindowButtonVisibility'>,
): void {
  window.setIgnoreMouseEvents(true, { forward: true })
  setWindowAlwaysOnTop(window, true)
  window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  if (isMacOS) {
    window.setWindowButtonVisibility(false)
    window.setHiddenInMissionControl(true)
  }
}
