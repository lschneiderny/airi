import type { LocaleDetector } from '@intlify/core'
import type { BrowserWindow, Rectangle } from 'electron'

import type { globalAppConfigSchema } from '../configs/global'
import type { Config } from '../libs/electron/persistence'
import type { I18n } from '../libs/i18n'
import type { ServerChannel } from '../services/airi/channel-server'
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

interface SetupTrayParams {
  mainWindow: BrowserWindow
  settingsWindow: SettingsWindowManager
  captionWindow: ReturnType<typeof setupCaptionWindowManager>
  widgetsWindow: WidgetsWindowManager
  beatSyncBgWindow: Awaited<ReturnType<typeof setupBeatSync>>
  aboutWindow: () => Promise<BrowserWindow>
  inlayWindow: () => Promise<BrowserWindow>
  serverChannel: ServerChannel
  windowMarkers: ReturnType<typeof setupWindowHistory>['markers']
  liveInspection: InspectionSession
  i18n: I18n
  appConfig: Config<typeof globalAppConfigSchema>
}

const setupTrayOnce = once((params: SetupTrayParams): void => {
  const mainWindowAnimator = new Animator(params.mainWindow)

  /** Ends the glide under way, and returns whether the main window can take a layout that the user pressed. */
  function beginLayout(): boolean {
    if (isStageWindow(params.mainWindow))
      return false
    mainWindowAnimator.stop('superseded')
    if (!isRendererUnavailable(params.mainWindow))
      return true
    // Nothing is asked of the window, so no operation tells window history about it.
    beginUiAction({ action: 'apply-window-layout', asked: { by: null }, read: () => false }).end('cancelled')
    return false
  }

  function animateMainWindowTo(workArea: Rectangle, position: Parameters<typeof resolveAlignedWindowBounds>[2]) {
    if (!beginLayout())
      return
    const bounds = resolveAlignedWindowBounds(params.mainWindow, workArea, position)
    mainWindowAnimator.windowBoundsAnimateTo(bounds, { action: 'tray-layout' })
    showWindow(params.mainWindow)
  }

  function applyMainWindowSize(width: number, height: number, x?: number, y?: number) {
    if (!beginLayout())
      return
    applyWindowSize(params.mainWindow, width, height, x, y)
  }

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
    const locale = (params.i18n.locale as (() => string | LocaleDetector<any[]> | undefined))()
    return typeof locale === 'string' ? locale : 'en'
  }

  const trayImage = nativeImage.createFromPath(isMacOS ? macOSTrayIcon : icon).resize({ width: 16 })
  trayImage.setTemplateImage(isMacOS)

  const appTray = new Tray(trayImage)

  const rebuildContextMenu = debounce((): void => {
    // Without the main window the rest of the menu still works, and the user needs it most then.
    const hasMainWindow = !params.mainWindow.isDestroyed()
    const mainWindowBounds = hasMainWindow ? readWindowRect(params.mainWindow) : null
    const currentDisplay = mainWindowBounds
      ? findDominantDisplayArea(mainWindowBounds, readDisplays()) ?? displayMatching(mainWindowBounds)
      : readPrimaryDisplay()
    const contextMenu = Menu.buildFromTemplate([
      { label: params.i18n.t('tamagotchi.electron.tray.menu.labels.label.show'), click: () => showUserFacingWindow(params.mainWindow) },
      ...hasMainWindow
        ? windowLayoutMenuItems({
            window: params.mainWindow,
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
          openSettings: () => void params.settingsWindow.openWindow('/settings/presence', { by: null }),
        })),
      },
      { label: params.i18n.t('tamagotchi.electron.tray.menu.labels.label.settings'), click: () => void params.settingsWindow.openWindow('/settings', { by: null }) },
      { label: params.i18n.t('tamagotchi.electron.tray.menu.labels.label.about'), click: () => params.aboutWindow().then(window => toggleWindowShow(window)) },
      { type: 'separator' },
      { label: params.i18n.t('tamagotchi.electron.tray.menu.labels.label.open_inlay'), click: () => params.inlayWindow().then(window => toggleWindowShow(window)) },
      { label: params.i18n.t('tamagotchi.electron.tray.menu.labels.label.open_widgets'), click: () => params.widgetsWindow.getWindow().then(window => toggleWindowShow(window)) },
      {
        label: params.i18n.t(params.captionWindow.isVisible()
          ? 'tamagotchi.electron.tray.menu.labels.label.close_caption'
          : 'tamagotchi.electron.tray.menu.labels.label.open_caption'),
        click: () => {
          void params.captionWindow.toggleVisibility().then(() => rebuildContextMenu())
        },
      },
      {
        type: 'submenu',
        label: params.i18n.t('tamagotchi.electron.tray.menu.labels.label.caption_overlay'),
        submenu: Menu.buildFromTemplate([
          { type: 'checkbox', label: params.i18n.t('tamagotchi.electron.tray.menu.labels.label.follow_window'), checked: params.captionWindow.getIsFollowingWindow(), click: async menuItem => await params.captionWindow.setFollowWindow(Boolean(menuItem.checked)) },
          { label: params.i18n.t('tamagotchi.electron.tray.menu.labels.label.reset_position'), click: async () => await params.captionWindow.resetToSide() },
        ]),
      },
      { type: 'separator' },
      { label: params.i18n.t('tamagotchi.electron.tray.window_marker.mark'), click: () => void markWindowProblem() },
      ...liveInspectionMenuItems({
        session: params.liveInspection,
        t: (key, named) => named ? params.i18n.t(key, named) : params.i18n.t(key),
        locale: readLocale(),
        notify: notifyResult,
      }),
      { type: 'separator' },
      ...shouldOpenDevTools()
        ? [
            { type: 'header', label: params.i18n.t('tamagotchi.electron.tray.menu.labels.label.devtools') },
            { label: params.i18n.t('tamagotchi.electron.tray.menu.labels.label.troubleshoot_beatsync'), click: () => params.beatSyncBgWindow.webContents.openDevTools({ mode: 'detach' }) },
            { type: 'separator' },
          ] as const
        : [],
      { label: params.i18n.t('tamagotchi.electron.tray.menu.labels.label.quit'), click: () => app.quit() },
    ])

    appTray.setContextMenu(contextMenu)
  }, 50)

  params.mainWindow.on('resize', rebuildContextMenu)
  params.mainWindow.on('move', rebuildContextMenu)
  const visibilityChangeUnListener = params.captionWindow.onVisibilityChanged(rebuildContextMenu)
  const presenceHidesUnListener = presenceHides.onChange(rebuildContextMenu)
  const liveInspectionUnListener = params.liveInspection.onChange(rebuildContextMenu)

  rebuildContextMenu()

  const stopLocaleEffect = effect(() => {
    readLocale()
    rebuildContextMenu()
  })

  const appIcon = new AppIconVisibility(params.appConfig)
  const { context } = createAppContext()
  defineInvokeHandler(context, electronAppIconGet, () => appIcon.hidden)
  defineInvokeHandler(context, electronAppIconSet, async (payload) => {
    await appIcon.setHidden(Boolean(payload))
    return appIcon.hidden
  })

  onAppBeforeQuit(() => {
    // Stop every menu rebuild source before canceling its pending trailing call.
    // The tray must remain alive until no callback can reach it.
    params.mainWindow.off('resize', rebuildContextMenu)
    params.mainWindow.off('move', rebuildContextMenu)

    visibilityChangeUnListener()
    presenceHidesUnListener()
    liveInspectionUnListener()
    stopLocaleEffect()

    rebuildContextMenu.cancel()
    mainWindowAnimator.stop()

    appTray.destroy()
  })

  appTray.setToolTip('Project AIRI')
  appTray.addListener('click', () => showUserFacingWindow(params.mainWindow))

  // On macOS, there's a special double-click event
  if (isMacOS) {
    appTray.addListener('double-click', () => showUserFacingWindow(params.mainWindow))
  }
})

export function setupTray(params: SetupTrayParams): void {
  setupTrayOnce(params)
}
