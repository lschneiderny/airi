import type { BrowserWindow, MenuItemConstructorOptions, Rectangle } from 'electron'

import type { globalAppConfigSchema } from '../configs/global'
import type { Config } from '../libs/electron/persistence'
import type { I18n } from '../libs/i18n'
import type { setupWindowHistory } from '../services/airi/window-history'
import type { InspectionSession } from '../services/airi/window-inspection/session'
import type { setupBeatSync } from '../windows/beat-sync'
import type { setupCaptionWindowManager } from '../windows/caption'
import type { SettingsWindowManager } from '../windows/settings'
import type { WidgetsWindowManager } from '../windows/widgets'

import { defineInvokeHandler } from '@moeru/eventa'
import { isRendererUnavailable } from '@proj-airi/electron-vueuse/main'
import { effect } from 'alien-signals'
import { app, Menu, nativeImage, Tray } from 'electron'
import { debounce, once } from 'es-toolkit'
import { isMacOS } from 'std-env'

import icon from '../../../resources/icon.png?asset'
import macOSTrayIcon from '../../../resources/tray-icon-macos.png?asset'

import { electronAppIconGet, electronAppIconSet } from '../../shared/eventa'
import { findDominantDisplayArea } from '../../shared/utils/electron/display'
import { onAppBeforeQuit } from '../libs/bootkit/lifecycle'
import { shouldOpenDevTools } from '../libs/electron/devtools'
import { showWindow } from '../libs/electron/focus'
import { showNotification } from '../libs/electron/notification'
import { createAppContext } from '../libs/electron/window-context'
import { displayMatching, readDisplays, readPrimaryDisplay, readWindowRect } from '../services/electron/coordinates'
import { presenceHides } from '../services/electron/presence-hides'
import { Animator } from '../windows/shared/animator'
import { AppIconVisibility } from '../windows/shared/app-icon'
import { computeResizedBoundsAnchoredToDominantDisplay } from '../windows/shared/display'
import { requestPlacement, requestSize } from '../windows/shared/placement'
import { beginUiAction } from '../windows/shared/ui-action'
import { toggleWindowShow } from '../windows/shared/window'
import { isStageWindow, showUserFacingWindow } from '../windows/stage/identity'
import { liveInspectionMenuItems } from './live-inspection'
import { presenceMenuItems } from './presence-menu'
import { resolveAlignedWindowBounds, windowLayoutMenuItems } from './window-layout'

function applyWindowSize(window: BrowserWindow, width: number, height: number, x?: number, y?: number): void {
  window.setResizable(true)

  const currentBounds = readWindowRect(window)
  if (!currentBounds) {
    requestSize(window, Math.round(width), Math.round(height), x === undefined || y === undefined ? 'tray-layout' : 'tray-layout-without-place')
    showWindow(window)
    return
  }

  const bounds = x !== undefined && y !== undefined
    ? {
        x: Math.round(x),
        y: Math.round(y),
        width: Math.round(width),
        height: Math.round(height),
      }
    : computeResizedBoundsAnchoredToDominantDisplay({
        currentBounds,
        targetSize: { width, height },
        displays: readDisplays(),
      })

  requestPlacement(window, bounds, 'tray-layout')
  showWindow(window)
}

/** What the items that open, show, or place a window need. */
interface TrayWindows {
  mainWindow: BrowserWindow
  settingsWindow: SettingsWindowManager
  captionWindow: ReturnType<typeof setupCaptionWindowManager>
  widgetsWindow: WidgetsWindowManager
  beatSyncBgWindow: Awaited<ReturnType<typeof setupBeatSync>>
  aboutWindow: () => Promise<BrowserWindow>
  inlayWindow: () => Promise<BrowserWindow>
}

interface SetupTrayParams {
  windowMarkers: ReturnType<typeof setupWindowHistory>['markers']
  liveInspection: InspectionSession
  i18n: I18n
  appConfig: Config<typeof globalAppConfigSchema>
}

const setupTrayOnce = once((params: SetupTrayParams) => {
  let windows: TrayWindows | undefined
  let windowItems = (): MenuItemConstructorOptions[] => []
  let detachWindows = (): void => {}

  /** The menu closes on the press and no window may be there, so the result comes as a notification. */
  function notifyResult(body: string): void {
    showNotification({ title: 'AIRI', body, silent: true })
  }

  async function markWindowProblem() {
    const saved = await params.windowMarkers.mark('tray')
    notifyResult(params.i18n.t(saved ? 'tamagotchi.electron.tray.window_marker.saved' : 'tamagotchi.electron.tray.window_marker.failed'))
  }

  /** The language of the menu, which can be unset while the app starts. */
  function readLocale(): string {
    const locale = (params.i18n.locale as Extract<I18n['locale'], () => unknown>)()
    return typeof locale === 'string' ? locale : 'en'
  }

  const trayImage = nativeImage.createFromPath(isMacOS ? macOSTrayIcon : icon).resize({ width: 16 })
  trayImage.setTemplateImage(isMacOS)

  const appTray = new Tray(trayImage)

  const rebuildContextMenu = debounce((): void => {
    const contextMenu = Menu.buildFromTemplate([
      ...windowItems(),
      { label: params.i18n.t('tamagotchi.electron.tray.window_marker.mark'), click: () => void markWindowProblem() },
      ...liveInspectionMenuItems({
        session: params.liveInspection,
        t: (key, named) => named ? params.i18n.t(key, named) : params.i18n.t(key),
        locale: readLocale(),
        notify: notifyResult,
      }),
      { type: 'separator' },
      ...windows && shouldOpenDevTools()
        ? [
            { type: 'header', label: params.i18n.t('tamagotchi.electron.tray.menu.labels.label.devtools') },
            { label: params.i18n.t('tamagotchi.electron.tray.menu.labels.label.troubleshoot_beatsync'), click: () => windows?.beatSyncBgWindow.webContents.openDevTools({ mode: 'detach' }) },
            { type: 'separator' },
          ] as const
        : [],
      { label: params.i18n.t('tamagotchi.electron.tray.menu.labels.label.quit'), click: () => app.quit() },
    ])

    appTray.setContextMenu(contextMenu)
  }, 50)

  const presenceHidesUnListener = presenceHides.onChange(rebuildContextMenu)
  const liveInspectionUnListener = params.liveInspection.onChange(rebuildContextMenu)

  rebuildContextMenu()

  const stopLocaleEffect = effect(() => {
    readLocale()
    rebuildContextMenu()
  })

  onAppBeforeQuit(() => {
    // Stop every menu rebuild source before canceling its pending trailing call.
    // The tray must remain alive until no callback can reach it.
    detachWindows()
    presenceHidesUnListener()
    liveInspectionUnListener()
    stopLocaleEffect()

    rebuildContextMenu.cancel()

    appTray.destroy()
  })

  appTray.setToolTip('Project AIRI')
  appTray.addListener('click', () => showUserFacingWindow(windows?.mainWindow))

  // On macOS, there's a special double-click event
  if (isMacOS) {
    appTray.addListener('double-click', () => showUserFacingWindow(windows?.mainWindow))
  }

  /** Adds the items that need the windows. Call it once, when every window is there. */
  function attachWindows(attached: TrayWindows): void {
    windows = attached
    const mainWindowAnimator = new Animator(attached.mainWindow)

    /** Ends the glide under way, and returns whether the main window can take a layout that the user pressed. */
    function beginLayout(): boolean {
      if (isStageWindow(attached.mainWindow))
        return false
      mainWindowAnimator.stop('superseded')
      if (!isRendererUnavailable(attached.mainWindow))
        return true
      // Nothing is asked of the window, so no operation tells window history about it.
      beginUiAction({ action: 'apply-window-layout', asked: { by: null }, read: () => false }).end('cancelled')
      return false
    }

    function animateMainWindowTo(workArea: Rectangle, position: Parameters<typeof resolveAlignedWindowBounds>[2]) {
      if (!beginLayout())
        return
      const bounds = resolveAlignedWindowBounds(attached.mainWindow, workArea, position)
      mainWindowAnimator.windowBoundsAnimateTo(bounds, { action: 'tray-layout' })
      showWindow(attached.mainWindow)
    }

    function applyMainWindowSize(width: number, height: number, x?: number, y?: number) {
      if (!beginLayout())
        return
      applyWindowSize(attached.mainWindow, width, height, x, y)
    }

    windowItems = () => {
      // Without the main window the rest of the menu still works, and the user needs it most then.
      const hasMainWindow = !attached.mainWindow.isDestroyed()
      const mainWindowBounds = hasMainWindow ? readWindowRect(attached.mainWindow) : null
      const currentDisplay = mainWindowBounds
        ? findDominantDisplayArea(mainWindowBounds, readDisplays()) ?? displayMatching(mainWindowBounds)
        : readPrimaryDisplay()
      return [
        { label: params.i18n.t('tamagotchi.electron.tray.menu.labels.label.show'), click: () => showUserFacingWindow(attached.mainWindow) },
        ...hasMainWindow
          ? windowLayoutMenuItems({
              window: attached.mainWindow,
              workArea: currentDisplay.workArea,
              t: key => params.i18n.t(key),
              resize: applyMainWindowSize,
              align: position => animateMainWindowTo(currentDisplay.workArea, position),
            })
          : [],
        { type: 'separator' },
        {
          type: 'submenu',
          label: params.i18n.t('tamagotchi.electron.tray.menu.presence.title'),
          submenu: Menu.buildFromTemplate(presenceMenuItems({
            state: presenceHides.state(),
            t: (key, named) => named ? params.i18n.t(key, named) : params.i18n.t(key),
            add: (scope, durationMs) => presenceHides.add(scope, durationMs),
            remove: id => presenceHides.remove(id),
            openSettings: () => void attached.settingsWindow.openWindow('/settings/presence', { by: null }),
          })),
        },
        { label: params.i18n.t('tamagotchi.electron.tray.menu.labels.label.settings'), click: () => void attached.settingsWindow.openWindow('/settings', { by: null }) },
        { label: params.i18n.t('tamagotchi.electron.tray.menu.labels.label.about'), click: () => attached.aboutWindow().then(window => toggleWindowShow(window)) },
        { type: 'separator' },
        { label: params.i18n.t('tamagotchi.electron.tray.menu.labels.label.open_inlay'), click: () => attached.inlayWindow().then(window => toggleWindowShow(window)) },
        { label: params.i18n.t('tamagotchi.electron.tray.menu.labels.label.open_widgets'), click: () => attached.widgetsWindow.getWindow().then(window => toggleWindowShow(window)) },
        {
          label: params.i18n.t(attached.captionWindow.isVisible()
            ? 'tamagotchi.electron.tray.menu.labels.label.close_caption'
            : 'tamagotchi.electron.tray.menu.labels.label.open_caption'),
          click: () => {
            void attached.captionWindow.toggleVisibility().then(() => rebuildContextMenu())
          },
        },
        {
          type: 'submenu',
          label: params.i18n.t('tamagotchi.electron.tray.menu.labels.label.caption_overlay'),
          submenu: Menu.buildFromTemplate([
            { type: 'checkbox', label: params.i18n.t('tamagotchi.electron.tray.menu.labels.label.follow_window'), checked: attached.captionWindow.getIsFollowingWindow(), click: async menuItem => await attached.captionWindow.setFollowWindow(Boolean(menuItem.checked)) },
            { label: params.i18n.t('tamagotchi.electron.tray.menu.labels.label.reset_position'), click: async () => await attached.captionWindow.resetToSide() },
          ]),
        },
        { type: 'separator' },
      ]
    }

    attached.mainWindow.on('resize', rebuildContextMenu)
    attached.mainWindow.on('move', rebuildContextMenu)
    const visibilityChangeUnListener = attached.captionWindow.onVisibilityChanged(rebuildContextMenu)
    detachWindows = () => {
      attached.mainWindow.off('resize', rebuildContextMenu)
      attached.mainWindow.off('move', rebuildContextMenu)
      visibilityChangeUnListener()
      mainWindowAnimator.stop()
    }
    rebuildContextMenu()

    // The main window shows the macOS Dock icon again when it goes to all workspaces, so a hidden icon waits for it.
    const appIcon = new AppIconVisibility(params.appConfig)
    const { context } = createAppContext()
    defineInvokeHandler(context, electronAppIconGet, () => appIcon.hidden)
    defineInvokeHandler(context, electronAppIconSet, async (payload) => {
      await appIcon.setHidden(Boolean(payload))
      return appIcon.hidden
    })
  }

  return { attachWindows }
})

/**
 * Shows the tray with the items that main answers alone: the window marker, the live inspection, and quit. They have to
 * work while the first load of a window hangs or after it failed, so nothing here may wait for a window.
 */
export function setupTray(params: SetupTrayParams): { attachWindows: (windows: TrayWindows) => void } {
  return setupTrayOnce(params)
}
