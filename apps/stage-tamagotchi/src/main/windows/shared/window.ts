import type { createContext } from '@moeru/eventa/adapters/electron/main'
import type { ResizeDirection } from '@proj-airi/electron-eventa'
import type { BrowserWindow, BrowserWindowConstructorOptions, Rectangle } from 'electron'
import type { ProvidedBy } from 'injeca'

import type { I18n } from '../../libs/i18n'
import type { ServerChannel } from '../../services/airi/channel-server'
import type { LinuxDesktopBridge } from '../../services/linux-desktop'

import { isRendererUnavailable } from '@proj-airi/electron-vueuse/main'
import { shell } from 'electron'
import { injeca } from 'injeca'
import { isLinux, isMacOS, isWindows } from 'std-env'

import { focusWindow } from '../../libs/electron/focus'
import { createServerChannelService } from '../../services/airi/channel-server'
import { createI18nService } from '../../services/airi/i18n'
import { createAppService, createAppVersionService, createDesktopActivityService, createForegroundWindowService, createHostCapabilitiesService, createPowerMonitorService, createPresenceHidesService, createScreenService, createSystemPreferencesService, createWindowService } from '../../services/electron'
import { readWindowRect } from '../../services/electron/coordinates'
import { WindowBackdropService } from '../../services/electron/window-backdrop'
import { requestPin } from './pin'
import { placeWindow } from './placement'
import { beginWindowMovement } from './window-movement'
import { askHost, stepWindowOperation } from './window-operation'

export function toggleWindowShow(window?: BrowserWindow | null): void {
  if (!window) {
    return
  }
  if (isRendererUnavailable(window)) {
    return
  }

  if (window?.isMinimized()) {
    window?.restore()
  }

  focusWindow(window)
}

export function transparentWindowConfig(): BrowserWindowConstructorOptions {
  return {
    frame: false,
    titleBarStyle: isMacOS ? 'hidden' : undefined,
    transparent: true,
    hasShadow: false,
  }
}

/**
 * Blocks renderer navigation while allowing safe links to open in the system browser.
 *
 * Use when:
 * - Creating an Electron window that receives the shared privileged preload
 *
 * Expects:
 * - The window loads only AIRI-controlled renderer content
 *
 * Returns:
 * - Nothing; installs navigation and popup guards on the window's web contents
 */
export function protectPrivilegedWindowNavigation(window: BrowserWindow): void {
  function openSafeExternalUrl(rawUrl: string): void {
    try {
      const url = new URL(rawUrl)
      if (url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'mailto:')
        void shell.openExternal(url.toString())
    }
    catch {
      // Ignore malformed navigation targets.
    }
  }

  window.webContents.setWindowOpenHandler((details) => {
    openSafeExternalUrl(details.url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, navigationUrl) => {
    // Renderer-initiated reloads keep the exact current URL in both packaged
    // (`file:`) and Vite (`http:`) builds. Let those through without widening
    // navigation to other local files or development-server paths.
    if (navigationUrl === window.webContents.getURL())
      return

    event.preventDefault()
    openSafeExternalUrl(navigationUrl)
  })
}

/**
 * Removes the native title bar from an opaque window, so the renderer can draw its own.
 *
 * Use when:
 * - The window page renders `Window/TitleBar.vue` or `Window/window-controls.vue`
 *
 * Expects:
 * - The window receives `createWindowService` or `createWindowControlsService`, which serve the window controls
 *
 * Returns:
 * - Options that keep the system traffic lights on macOS, and remove all window buttons on Windows and Linux
 */
export function customTitleBarWindowConfig(): BrowserWindowConstructorOptions {
  return {
    titleBarStyle: 'hidden',
    // Centers the traffic lights in the 44px title bar.
    ...(isMacOS ? { trafficLightPosition: { x: 16, y: 15 } } : {}),
  }
}

/**
 * A window whose page draws the window glass on macOS, as the chat window. The window is transparent there, so the
 * backdrop of the page shows behind its frame. Other platforms keep an opaque window.
 *
 * Expects:
 * - `showGlassWindowButtons` runs on the new window.
 */
export function glassWindowConfig(): BrowserWindowConstructorOptions {
  return isMacOS ? { transparent: true, backgroundColor: '#00000000' } : {}
}

/** Shows the traffic lights of a window that `glassWindowConfig` made, on macOS. */
export function showGlassWindowButtons(window: BrowserWindow): void {
  if (isMacOS)
    window.setWindowButtonVisibility(true)
}

export function blurryWindowConfig(): BrowserWindowConstructorOptions {
  return {
    vibrancy: 'hud',
    backgroundMaterial: 'acrylic',
  }
}

export function spotlightLikeWindowConfig(): BrowserWindowConstructorOptions {
  return {
    ...blurryWindowConfig(),
    titleBarStyle: isMacOS ? 'hidden' : undefined,
  }
}

/**
 * Sets the window always-on-top level according to the host platform.
 *
 * macOS and Windows support the screen-saver level and relative level layering,
 * while Linux (X11/Wayland) works reliably with standard always-on-top.
 * On KDE native Wayland, where Electron's request has no effect, a KWin
 * actuator also writes keep-above on the window's bound compositor window.
 */
export function setWindowAlwaysOnTop(
  window: Pick<BrowserWindow, 'setAlwaysOnTop'>,
  flag: boolean,
  relativeLevel = 1,
): void {
  requestPin(window, flag, () => {
    if (!flag)
      window.setAlwaysOnTop(false)
    else if (isMacOS || isWindows)
      window.setAlwaysOnTop(true, 'screen-saver', relativeLevel)
    else
      window.setAlwaysOnTop(true)
  })
}

interface ResizeByDeltaOptions {
  deltaX: number
  deltaY: number
  direction: ResizeDirection
  minWidth?: number
  minHeight?: number
}

/**
 * Bounds after an edge or corner drag of `direction` by the cursor movement.
 * The edges opposite `direction` stay in place, and the size stops at the
 * minimum instead of moving those edges.
 *
 * @example
 * resizeBoundsByDelta({ x: 100, y: 100, width: 400, height: 500 }, { deltaX: -20, deltaY: -30, direction: 'nw' })
 * // => { x: 80, y: 70, width: 420, height: 530 }
 */
export function resizeBoundsByDelta(bounds: Rectangle, params: ResizeByDeltaOptions): Rectangle {
  const minWidth = params.minWidth ?? 100
  const minHeight = params.minHeight ?? 200

  let { x, y, width, height } = bounds

  if (params.direction.includes('e')) {
    width = Math.max(minWidth, width + params.deltaX)
  }
  if (params.direction.includes('w')) {
    const newWidth = Math.max(minWidth, width - params.deltaX)
    if (newWidth !== width) {
      x = x + (width - newWidth)
      width = newWidth
    }
  }

  if (params.direction.includes('s')) {
    height = Math.max(minHeight, height + params.deltaY)
  }
  if (params.direction.includes('n')) {
    const newHeight = Math.max(minHeight, height - params.deltaY)
    if (newHeight !== height) {
      y = y + (height - newHeight)
      height = newHeight
    }
  }

  return { x, y, width, height }
}

export function resizeWindowByDelta(params: ResizeByDeltaOptions & { window: BrowserWindow }): void {
  const rect = readWindowRect(params.window)
  const { width, height } = params.window.getBounds()
  const bounds = resizeBoundsByDelta(rect ?? { x: 0, y: 0, width, height }, params)
  beginWindowMovement(params.window, 'resize')
  if (rect) {
    placeWindow(params.window, bounds, stepWindowOperation(params.window, { action: 'resize', target: { property: 'bounds', ...bounds } }))
    return
  }
  const operation = stepWindowOperation(params.window, { action: 'resize', target: { property: 'size', width: bounds.width, height: bounds.height } })
  askHost(operation, () => params.window.setSize(bounds.width, bounds.height))
  operation.applied()
}

export async function setupBaseWindowElectronInvokes(params: {
  context: ReturnType<typeof createContext>['context']
  window: BrowserWindow
  serverChannel: ServerChannel
  i18n: I18n
  /** The Godot stage sidecar's pid, for windows that own the sidecar; see `createForegroundWindowService`. */
  getSidecarPid?: () => number | null
  /** Owns the window's pin instead of the renderer request applying it directly. */
  setAlwaysOnTop?: (flag: boolean) => void
}) {
  createHostCapabilitiesService({ context: params.context, window: params.window })
  createScreenService({ context: params.context, window: params.window })
  createWindowService({ context: params.context, window: params.window, setAlwaysOnTop: params.setAlwaysOnTop })
  createAppService({ context: params.context, window: params.window })
  createAppVersionService({ window: params.window })
  const { bridge } = isLinux
    ? await injeca.resolve({ bridge: 'services:linux-desktop' as ProvidedBy<LinuxDesktopBridge> })
    : { bridge: undefined }
  createPowerMonitorService({ context: params.context, window: params.window, bridge })
  createDesktopActivityService({ context: params.context, window: params.window })
  createForegroundWindowService({ context: params.context, window: params.window, getSidecarPid: params.getSidecarPid, bridge })
  createPresenceHidesService({ context: params.context, window: params.window })
  createSystemPreferencesService({ context: params.context, window: params.window })
  WindowBackdropService.install(params.window)

  await createI18nService({ context: params.context, window: params.window, i18n: params.i18n })

  createServerChannelService({ serverChannel: params.serverChannel })
}
