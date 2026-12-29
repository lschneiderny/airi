import type { I18n } from '../../libs/i18n'
import type { ServerChannel } from '../../services/airi/channel-server'
import type { GodotStageManager } from '../../services/airi/godot-stage'
import type { IOTraceRecordingService } from '../../services/airi/io-trace-recording'
import type { McpManager } from '../../services/airi/mcp-servers'
import type { PerfRecordingService } from '../../services/airi/perf-recording'
import type { AutoUpdater } from '../../services/electron/auto-updater'
import type { GlobalShortcutService } from '../../services/electron/global-shortcut'
import type { DevtoolsWindowManager } from '../devtools'
import type { EditorWindowManager } from '../editor'
import type { UiAction } from '../shared/ui-action'
import type { SpotlightWindowManager } from '../spotlight'
import type { WidgetsWindowManager } from '../widgets'
import type { OpenSettings } from './open-settings'

import { defineInvokeHandler } from '@moeru/eventa'
import { initScreenCaptureForWindow } from '@proj-airi/electron-screen-capture/main'
import { BrowserWindow } from 'electron'

import icon from '../../../../resources/icon.png?asset'

import { electronOpenMainDevtools, electronSettingsNavigate } from '../../../shared/eventa'
import { SETTINGS_WINDOW_WIDTH } from '../../../shared/settings-window'
import { showWindow } from '../../libs/electron/focus'
import { baseUrl, getPreloadPath, getRendererRoot, load, withHashRoute } from '../../libs/electron/location'
import { onWindowClosed } from '../../libs/electron/on-window-closed'
import { ignoreWindowClosedDuringCreation } from '../../libs/electron/window-closed'
import { createWindowContext } from '../../libs/electron/window-context'
import { createReusableWindow } from '../../libs/electron/window-manager'
import { customTitleBarWindowConfig, protectPrivilegedWindowNavigation, toggleWindowShow } from '../shared'
import { registerWindowRole } from '../shared/identity'
import { setupWindowStageInvokes } from '../stage'
import { setupSettingsWindowInvokes } from './rpc/index.electron'

/** The settings window itself, which shows settings while the fullscreen mode is off. */
export interface SettingsWindow {
  getWindow: () => Promise<BrowserWindow>
  /** Returns the window without creating one. */
  getOpenWindow: () => BrowserWindow | undefined
  /** Shows the window. `action` is what the user asked for, or absent when AIRI moves settings here by itself. */
  openWindow: (route?: string, action?: UiAction) => Promise<void>
  /** The route that the open settings window shows, or `undefined` while it is closed. */
  shownRoute: () => string | undefined
  /** Closes the settings window when it is open. */
  closeWindow: () => void
}

/** What every settings entry point asks. The fullscreen mode decides where settings open. */
export interface SettingsWindowManager extends Omit<SettingsWindow, 'openWindow'> {
  openWindow: OpenSettings
}

export function setupSettingsWindowReusableFunc(params: {
  widgetsManager: WidgetsWindowManager
  autoUpdater: AutoUpdater
  devtoolsWindow: DevtoolsWindowManager
  editorWindow: EditorWindowManager
  getMainWindow?: () => BrowserWindow | undefined
  onWindowCreated?: (window: BrowserWindow) => void
  serverChannel: ServerChannel
  godotStageManager: GodotStageManager
  mcpManager: McpManager
  i18n: I18n
  globalShortcut: GlobalShortcutService
  spotlightWindow: SpotlightWindowManager
  ioTraceRecording: IOTraceRecordingService
  perfRecording: PerfRecordingService
  /** The stage config and the host this launch built, so the settings page can edit the mode and the home display. */
  stage: Omit<Parameters<typeof setupWindowStageInvokes>[0], 'window'>
}): SettingsWindow {
  const defaultRoute = '/settings'
  let currentRoute = defaultRoute
  /** The latest request of the user for this window. It ends with the window. */
  let opening: UiAction | undefined
  let settingsContext: Awaited<ReturnType<typeof setupSettingsWindowInvokes>> | undefined

  const reusable = createReusableWindow(async () => {
    const window = new BrowserWindow({
      title: 'Settings',
      width: SETTINGS_WINDOW_WIDTH,
      height: 800.0,
      show: false,
      icon,
      ...customTitleBarWindowConfig(),
      webPreferences: {
        preload: getPreloadPath(),
        sandbox: false,
      },
    })
    registerWindowRole(window, 'settings')

    if (params.onWindowCreated) {
      params.onWindowCreated(window)
    }

    window.on('ready-to-show', () => showWindow(window))
    protectPrivilegedWindowNavigation(window)

    settingsContext = await setupSettingsWindowInvokes({
      settingsWindow: window,
      widgetsManager: params.widgetsManager,
      autoUpdater: params.autoUpdater,
      devtoolsWindow: params.devtoolsWindow,
      editorWindow: params.editorWindow,
      getMainWindow: params.getMainWindow,
      serverChannel: params.serverChannel,
      godotStageManager: params.godotStageManager,
      mcpManager: params.mcpManager,
      i18n: params.i18n,
      globalShortcut: params.globalShortcut,
      spotlightWindow: params.spotlightWindow,
      ioTraceRecording: params.ioTraceRecording,
      perfRecording: params.perfRecording,
    })
    setupWindowStageInvokes({ window, ...params.stage })
    // The Developer page asks for the devtools of the main window. The workspace window shows the same page and opens
    // its own devtools instead, so this handler is not in `setupSettingsWindowInvokes`.
    defineInvokeHandler(settingsContext, electronOpenMainDevtools, () => params.getMainWindow?.()?.webContents.openDevTools({ mode: 'detach' }))

    await load(window, withHashRoute(baseUrl(getRendererRoot()), currentRoute, {
      query: { 'synced-leader': 'false' },
    }))

    onWindowClosed(window, () => {
      if (settingsContext)
        settingsContext = undefined
      opening?.end('cancelled')
    })

    initScreenCaptureForWindow(window, createWindowContext(window).context)

    return window
  })

  async function openWindow(route?: string, action?: UiAction) {
    opening = action
    if (route) {
      currentRoute = route
    }

    const window = await reusable.getWindow().catch(ignoreWindowClosedDuringCreation)
    if (!window) {
      action?.end('cancelled')
      return
    }

    if (route && settingsContext) {
      settingsContext.emit(electronSettingsNavigate, { route })
    }

    toggleWindowShow(window)
  }

  function shownRoute() {
    const window = reusable.getOpenWindow()
    // The page routes with the URL hash, so the hash names the page that shows.
    return window ? new URL(window.webContents.getURL()).hash.slice(1) || defaultRoute : undefined
  }

  return {
    getWindow: reusable.getWindow,
    getOpenWindow: reusable.getOpenWindow,
    openWindow,
    shownRoute,
    closeWindow: reusable.close,
  }
}
