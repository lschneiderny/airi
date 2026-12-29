import type { BrowserWindow } from 'electron'

import type { StageHostMode } from '../../../shared/eventa'
import type { setupMainWindow } from '../main'
import type { StageConfigStore, StageWindowInvokes } from './rpc/index.electron'
import type { StageStateBroadcast } from './state-broadcast'

import { env } from 'node:process'

import { is } from '@electron-toolkit/utils'
import { errorMessageFrom } from '@moeru/std'
import { initScreenCaptureForWindow } from '@proj-airi/electron-screen-capture/main'
import { HostReasons } from '@proj-airi/stage-shared/host-capabilities'
import { app, dialog, BrowserWindow as ElectronBrowserWindow, powerMonitor, screen } from 'electron'
import { once } from 'es-toolkit'

import icon from '../../../../resources/icon.png?asset'

import { baseUrl, getRendererRoot, load, withHashRoute } from '../../libs/electron/location'
import { onWindowClosed } from '../../libs/electron/on-window-closed'
import { createWindowContext } from '../../libs/electron/window-context'
import { onCompositorCursor, onCompositorWindowRect, readDisplays, readPrimaryDisplay, readWindowRect } from '../../services/electron/coordinates'
import { getCurrentHostCapabilities, onHostCapabilitiesChange } from '../../services/electron/host-capabilities'
import { hideOnClose } from '../main/hide-on-close'
import { mainWindowQuery } from '../main/query'
import { setupMainWindowElectronInvokes } from '../main/rpc/index.electron'
import { protectPrivilegedWindowNavigation, setWindowAlwaysOnTop } from '../shared'
import { registerWindowRole } from '../shared/identity'
import { placeWindow } from '../shared/placement'
import { watchStageClickThrough } from './click-through-fallback'
import { defaultStageConfig, resolveHomeDisplay } from './config'
import { bindStageWindowToDisplay, readStageDisplays } from './displays'
import { centerUserFacingWindow, markStageWindow } from './identity'
import { offerClassicWindowRelaunch } from './leave-mmd-notice'
import { setupStageWindowInvokes } from './rpc/index.electron'
import { applyStageInputIsolation, createStageWindowOptions } from './window-contract'

export { createStageConfig, defaultStageConfig } from './config'
export { centerUserFacingWindow, isStageWindow, showUserFacingWindow } from './identity'
export { isLinuxStageEligible, selectHostMode } from './mode'
export { createStageStateBroadcast } from './state-broadcast'

export interface StageWindowHost extends Pick<StageWindowInvokes, 'getCharacterPlacement' | 'onCharacterPlacementChange'> {
  window: BrowserWindow
  /** Moves the window to the home display's work area after the saved home display changed. */
  applyHomeDisplay: () => void
  /** The display the window is confirmed to cover: the home display, or the one the character walked to. */
  stageDisplayId: () => string
}

/** Electron starts one app for each call, and the user can ask again while the shutdown runs. */
const scheduleRelaunch = once(() => app.relaunch())

/** Ends the app as every other quit does, so that window history and a delete finish first. */
function relaunchApp(): void {
  scheduleRelaunch()
  app.quit()
}

/** Stage display geometry, in the same space as the window rectangles the coordinate provider reads. */
const stageDisplays = { getAllDisplays: readDisplays, getPrimaryDisplay: readPrimaryDisplay }

/**
 * Registers the stage contracts on a window other than the desktop stage: the classic main window, so its page can
 * report the active renderer, and the settings window, so its page can edit the stage settings and the home display.
 */
export function setupWindowStageInvokes(params: {
  window: BrowserWindow
  config: StageConfigStore
  running: StageHostMode
  broadcast: StageStateBroadcast
  applyHomeDisplay?: () => void
  stageDisplayId?: () => string | undefined
}): StageWindowInvokes {
  return setupStageWindowInvokes({
    window: params.window,
    config: params.config,
    defaultConfig: defaultStageConfig,
    screen: stageDisplays,
    running: params.running,
    relaunch: relaunchApp,
    broadcast: params.broadcast,
    applyHomeDisplay: params.applyHomeDisplay,
    stageDisplayId: params.stageDisplayId,
  })
}

/**
 * Builds the full-screen desktop stage in place of the classic main window.
 *
 * Use when:
 * - `selectHostMode` chose `'desktop'` for this launch
 *
 * Expects:
 * - The same dependencies as {@link setupMainWindow}, because the stage page keeps the main-window invokes, plus the
 *   stage config that was already set up
 *
 * Returns:
 * - One transparent, click-through, always-on-top window over the home display's work area, shown without focus, and
 *   the placement the renderer publishes. The window moves to another display when the character walks there
 *   (`electronStageMoveToDisplay`)
 */
export async function setupStageWindow(
  params: Parameters<typeof setupMainWindow>[0] & { config: StageConfigStore, broadcast: StageStateBroadcast, isQuitting: () => boolean },
): Promise<StageWindowHost> {
  const getConfig = () => params.config.get() ?? defaultStageConfig
  const home = resolveHomeDisplay(readStageDisplays(stageDisplays), getConfig())

  const window = new ElectronBrowserWindow({
    ...createStageWindowOptions({ workArea: home.workArea }),
    icon,
  })
  registerWindowRole(window, 'stage')
  markStageWindow(window)
  params.onWindowCreated?.(window)

  applyStageInputIsolation(window)
  hideOnClose(window)
  window.on('ready-to-show', () => window.showInactive())
  protectPrivilegedWindowNavigation(window)

  // The page keeps ignoring the pointer while click-through is unusable; this offers the way out, once per launch.
  window.once('show', () => {
    const stopWatching = watchStageClickThrough({
      status: () => getCurrentHostCapabilities().signals.clickThroughForward,
      // The resolver reports a failed bridge through the foreground reason.
      bridgeFailed: () => {
        const foreground = getCurrentHostCapabilities().signals.foregroundWindow
        return foreground.kind === 'unavailable' && (foreground.reason === HostReasons.LinuxBridgeFailed || foreground.reason === HostReasons.KwinApiUnsupported)
      },
      onChange: listener => onHostCapabilitiesChange(() => listener()),
      onCursor: onCompositorCursor,
      isQuitting: params.isQuitting,
      offer: () => {
        console.warn('[stage] Click-through is not usable on this desktop; offering the classic window')
        offerClassicWindowRelaunch({
          window,
          dialog,
          i18n: params.i18n,
          notice: 'click-through-notice',
          relaunch: () => {
            // The setting is the only switch between the hosts, so turning it off makes the relaunch build the classic window.
            params.config.update({ ...getConfig(), experimental: false })
            relaunchApp()
          },
        }).catch(error => console.error('[stage] Failed to show the click-through notice:', errorMessageFrom(error)))
      },
    })
    onWindowClosed(window, stopWatching)
  })

  // The stage page replaces the classic page, so it keeps every main-window invoke (controls, chat, inlay, settings).
  await setupMainWindowElectronInvokes({
    window,
    controlsMenu: params.controlsMenuWindow,
    editorWindow: params.editorWindow,
    settingsWindow: params.settingsWindow,
    chatWindow: params.chatWindow,
    widgetsManager: params.widgetsManager,
    noticeWindow: params.noticeWindow,
    autoUpdater: params.autoUpdater,
    serverChannel: params.serverChannel,
    godotStageManager: params.godotStageManager,
    mcpManager: params.mcpManager,
    i18n: params.i18n,
    onboardingWindowManager: params.onboardingWindowManager,
    ioTraceRecording: params.ioTraceRecording,
    perfRecording: params.perfRecording,
    inlayWindow: params.inlayWindow,
    globalShortcut: params.globalShortcut,
    setPinned: pinned => setWindowAlwaysOnTop(window, pinned),
    center: () => centerUserFacingWindow(window),
  })

  const display = bindStageWindowToDisplay({
    screen,
    displays: stageDisplays,
    window,
    readRect: () => readWindowRect(window),
    place: (bounds, operation) => placeWindow(window, bounds, operation),
    onRectChange(listener) {
      window.on('move', listener)
      window.on('resize', listener)
      // Electron emits neither for a native Wayland window; the compositor reports its rectangle there.
      const stopCompositor = onCompositorWindowRect(window, listener)
      return () => {
        window.off('move', listener)
        window.off('resize', listener)
        stopCompositor()
      }
    },
    getConfig,
    onDisplaysChanged: params.broadcast.emitAll,
    // The page ignores the pointer while she crosses and takes it again over her pixels on the new display.
    onMoved: () => window.setIgnoreMouseEvents(true, { forward: true }),
  })
  // A compositor can rearrange windows across a suspend without a display event.
  powerMonitor.on('resume', display.recheck)
  onWindowClosed(window, () => powerMonitor.off('resume', display.recheck))

  const invokes = setupStageWindowInvokes({
    window,
    config: params.config,
    defaultConfig: defaultStageConfig,
    screen: stageDisplays,
    running: 'desktop',
    relaunch: relaunchApp,
    broadcast: params.broadcast,
    stageDisplayId: display.stageDisplayId,
    moveToDisplay: display.moveToDisplay,
    onUnsupportedRenderer: () => {
      offerClassicWindowRelaunch({ window, dialog, i18n: params.i18n, relaunch: relaunchApp, notice: 'leave-mmd-notice' })
        .catch(error => console.error('[stage] Failed to show the relaunch notice:', errorMessageFrom(error)))
    },
  })

  await load(window, withHashRoute(baseUrl(getRendererRoot()), '/stage', {
    query: mainWindowQuery(is.dev, env),
  }))

  // The inlay loads once and stays shown, as with the classic window; showing it inactive keeps focus where it is.
  void params.inlayWindow().then((inlay) => {
    if (!inlay.isDestroyed())
      inlay.showInactive()
  }).catch(error => console.error('Failed to prepare the inlay window', error))
  // The app menu loads once and stays hidden until the user opens it, as with the classic window.
  void params.controlsMenuWindow.prepare().catch(error => console.error('Failed to prepare the controls menu window', error))

  initScreenCaptureForWindow(window, createWindowContext(window).context)

  return {
    window,
    applyHomeDisplay: display.applyHomeBounds,
    stageDisplayId: display.stageDisplayId,
    getCharacterPlacement: invokes.getCharacterPlacement,
    onCharacterPlacementChange: invokes.onCharacterPlacementChange,
  }
}
