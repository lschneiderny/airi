import type { BrowserWindow } from 'electron'

import type { FullscreenMode, FullscreenSurfaceId } from '../shared/eventa'
import type { ComputerUseApprovalRequest } from './services/airi/computer-use/requests'
import type { AutoUpdater } from './services/electron/auto-updater'
import type { GlobalShortcutServiceOptions } from './services/electron/global-shortcut'
import type { LinuxDesktopBridge } from './services/linux-desktop'
import type { ChatWindowManager } from './windows/chat'
import type { SettingsWindow } from './windows/settings'
import type { OpenSettings } from './windows/settings/open-settings'
import type { FullscreenPlace } from './windows/shared/fullscreen'
import type { UiAction } from './windows/shared/ui-action'
import type { StageWindowHost } from './windows/stage'
import type { WorkspaceWindowManager } from './windows/workspace'

import process, { env, platform } from 'node:process'

import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import messages from '@proj-airi/i18n/locales'

import { electronApp, is, optimizer } from '@electron-toolkit/utils'
import { useLogg } from '@guiiai/logg'
import { defineInvokeHandler } from '@moeru/eventa'
import { hasSelectedScreenCaptureSource, initScreenCaptureForMain } from '@proj-airi/electron-screen-capture/main'
import { ExtensionHost } from '@proj-airi/plugin-sdk/plugin-host'
import { isEnvTruthy } from '@proj-airi/stage-shared'
import { app, protocol, session } from 'electron'
import { createLoggLogger, injeca } from 'injeca'
import { isLinux } from 'std-env'

import devIcon from '../../resources/icon-dev.png?asset'

import { electronErrorReportingSet } from '../shared/eventa'
import { openDebugger, setupDebugger } from './app/debugger'
import { installDevelopmentDesktopEntry, resolveDataHome, resolveLinuxAppId } from './app/desktop-entry'
import { ErrorReporting } from './app/error-reporting'
import { AppExit } from './app/exit'
import { FileLog, setupGlobalLog } from './app/file-logger'
import { resolveIsWayland } from './app/ozone'
import { installSingleInstanceGuard } from './app/single-instance'
import { installBrokenPipeGuard } from './app/stdout-pipe-guard'
import { trustSystemCACertificates } from './app/system-ca'
import { createArtistryConfig } from './configs/artistry'
import { createGlobalAppConfig } from './configs/global'
import { createIOTraceHubConfig } from './configs/io-trace-hub'
import { createIOTraceRecordingConfig } from './configs/io-trace-recording'
import { createPerfRecordingConfig } from './configs/perf-recording'
import { createWindowHistoryConfig } from './configs/window-history'
import { emitAppBeforeQuit, emitAppWindowAllClosed, onAppBeforeQuit } from './libs/bootkit/lifecycle'
import { getRendererRoot, setElectronMainDirname } from './libs/electron/location'
import { onWindowClosed } from './libs/electron/on-window-closed'
import { createAppContext } from './libs/electron/window-context'
import { createI18n } from './libs/i18n'
import { setupAppleSpeechTranscriptionService } from './services/airi/apple-speech-transcription'
import { setupAppleVisionService } from './services/airi/apple-vision'
import { setupServerChannel } from './services/airi/channel-server'
import { setupComputerUse } from './services/airi/computer-use'
import { PendingActionManager } from './services/airi/computer-use/action-manager'
import { setupHostApprovals } from './services/airi/computer-use/host-approvals'
import { setupChatRequests } from './services/airi/computer-use/requests'
import { setupGodotStageManager } from './services/airi/godot-stage'
import { setupHomeAssistant } from './services/airi/home-assistant'
import { setupBuiltInServer } from './services/airi/http-server'
import { IOTraceHub } from './services/airi/io-trace-hub'
import { registerIOTraceHub } from './services/airi/io-trace-hub/register'
import { IOTraceRecordingService } from './services/airi/io-trace-recording'
import { recordHubRecords } from './services/airi/io-trace-recording/hub'
import { setupMcpManager } from './services/airi/mcp-servers'
import { reviewAutoApproval } from './services/airi/mcp-servers/auto-review-client'
import { deliverTerminalNotice } from './services/airi/mcp-servers/terminal-notice'
import { createGoNetworkService } from './services/airi/opencode-go'
import { createElectronPerfRecording, createElectronPerfRetention, watchPerfPower } from './services/airi/perf-recording/electron'
import { setupExtensionHost } from './services/airi/plugins'
import { createBuiltInExtensionKits } from './services/airi/plugins/kits'
import { setupStoredData } from './services/airi/stored-data'
import { setupArtistryBridge } from './services/airi/widgets/artistry-bridge'
import { setupWindowHistory } from './services/airi/window-history'
import { setupInspectionControls } from './services/airi/window-inspection/controls'
import { inspectionSocketBase } from './services/airi/window-inspection/files'
import { WindowLayouts } from './services/airi/window-inspection/layout'
import { InspectionSession } from './services/airi/window-inspection/session'
import { setupAutoUpdater } from './services/electron/auto-updater'
import { setupSherpawModelAssetsProtocol } from './services/electron/bundled-sherpaw-assets'
import { attachLinuxCoordinates } from './services/electron/coordinates'
import { setupGlobalShortcutService } from './services/electron/global-shortcut'
import { setupPermissionHandlers } from './services/electron/media-permissions'
import { watchScreenLock } from './services/electron/screen-lock'
import { setupSherpawModelAssets } from './services/electron/sherpaw-model-assets'
import { createLinuxDesktopBridge } from './services/linux-desktop'
import { setupTray } from './tray'
import { setupAboutWindowReusable } from './windows/about'
import { setupBeatSync } from './windows/beat-sync'
import { setupCaptionWindowManager } from './windows/caption'
import { openCapturePreview } from './windows/capture-preview'
import { setupChatWindowManager } from './windows/chat'
import { setupControlsMenuWindowManager } from './windows/controls-menu'
import { isDesktopOverlayEnabled, setupDesktopOverlayWindow } from './windows/desktop-overlay'
import { setupDevtoolsWindow } from './windows/devtools'
import { setupEditorWindowManager } from './windows/editor'
import { setupInlayWindowReusable } from './windows/inlay'
import { setupMainWindow } from './windows/main'
import { motionQaBridgeAllowed } from './windows/main/query'
import { setupNoticeWindowManager } from './windows/notice'
import { setupOnboardingWindowManager } from './windows/onboarding'
import { setupSettingsWindowReusableFunc } from './windows/settings'
import { followSettings } from './windows/settings/open-settings'
import { moveFullscreen } from './windows/shared/fullscreen'
import { setupSpotlightWindowManager } from './windows/spotlight'
import { createStageConfig, createStageStateBroadcast, defaultStageConfig, isLinuxStageEligible, selectHostMode, setupStageWindow, setupWindowStageInvokes } from './windows/stage'
import { setupWidgetsWindowManager } from './windows/widgets'
import { setupWorkspaceWindowManager } from './windows/workspace'

installBrokenPipeGuard([process.stdout, process.stderr])

setElectronMainDirname(dirname(fileURLToPath(import.meta.url)))
setupGlobalLog()
setupDebugger()
trustSystemCACertificates()

const log = useLogg('main').useGlobalConfig()

const appUserDataPath = env.APP_USER_DATA_PATH?.trim()
if (appUserDataPath) {
  app.setPath('userData', appUserDataPath)
}

// The config and the error reports start after the user data path is final, because both store files under it.
// The SDK must start before the app is ready, so that it can start the Electron crash reporter.
const globalAppConfig = createGlobalAppConfig()
const errorReporting = new ErrorReporting(globalAppConfig)
// A build without its own DSN sends no error reports, see `src/shared/error-report-source.ts`.
const errorReportDsn = import.meta.env.AIRI_ERROR_REPORT_DSN
if (errorReportDsn && isEnvTruthy(import.meta.env.VITE_ENABLE_ANALYTICS))
  errorReporting.start(errorReportDsn)

// NOTICE:
// Register model schemes after error reporting starts. Each call to registerSchemesAsPrivileged
// replaces secure, CORS and fetch privileges; Sentry's wrapper intercepts subsequent calls and
// merges sentry-ipc so both custom schemes and error reports work.
// Source: https://github.com/moeru-ai/airi/issues/3574
// Removal condition: upstream Electron preserves privileged scheme registrations across multiple calls.
protocol.registerSchemesAsPrivileged([{
  scheme: 'airi-model',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
}, {
  scheme: 'airi-sherpaw',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
}])

// Thanks to [@blurymind](https://github.com/blurymind),
//
// When running Electron on Linux, navigator.gpu.requestAdapter() fails.
// In order to enable WebGPU and process the shaders fast enough, we need the following
// command line switches to be set.
//
// https://github.com/electron/electron/issues/41763#issuecomment-2051725363
// https://github.com/electron/electron/issues/41763#issuecomment-3143338995
if (isLinux) {
  // NOTICE:
  // All enabled features must be joined into a single comma-separated string
  // instead of calling appendSwitch('enable-features', ...) once per feature.
  // Root cause: Chromium's commandLine stores switches by key, so each
  // appendSwitch('enable-features', ...) call overwrites the previous value and
  // only the last feature survives.
  // Source: Chromium base::CommandLine behavior; see
  // https://github.com/electron/electron/issues/41763 for the WebGPU setup this supports.
  // Removal condition: never for the join itself; this block can be deleted once
  // WebGPU works on Linux Electron without manual feature switches.
  const enabledFeatures = [
    'SharedArrayBuffer',
  ]

  app.commandLine.appendSwitch('enable-unsafe-webgpu')

  // Check explicit command-line switches before falling back to session environment variables.
  // When running with XWayland (e.g. '--ozone-platform=x11'), session variables like WAYLAND_DISPLAY
  // are still inherited from the Wayland desktop, but Chromium uses the explicitly specified Ozone backend.
  // Treat explicit 'auto' as an unresolved platform selection and resolve using session environment variables.
  const isWayland = resolveIsWayland({
    explicitOzonePlatform: app.commandLine.getSwitchValue('ozone-platform'),
    ozonePlatformHint: app.commandLine.getSwitchValue('ozone-platform-hint'),
    env,
  })

  if (isWayland) {
    enabledFeatures.push('GlobalShortcutsPortal', 'UseOzonePlatform', 'WaylandWindowDecorations')
    if (!app.commandLine.hasSwitch('ozone-platform-hint')) {
      app.commandLine.appendSwitch('ozone-platform-hint', 'auto')
    }
  }
  else {
    // NOTICE:
    // Vulkan must only be enabled on non-Wayland sessions, otherwise GPU
    // initialization fails or rendering glitches appear.
    // Root cause: Vulkan is incompatible with '--ozone-platform=wayland' in
    // Chromium's surface factory; the Wayland Ozone backend cannot present
    // Vulkan surfaces.
    // Source: Chromium Ozone/Wayland surface factory; workaround tracked via
    // https://github.com/electron/electron/issues/41763 (WebGPU on Linux).
    // Removal condition: when Chromium/Electron supports Vulkan with the Wayland
    // Ozone backend, drop the isWayland guard and always push 'Vulkan'.
    enabledFeatures.push('Vulkan')
  }

  app.commandLine.appendSwitch('enable-features', enabledFeatures.join(','))
}

// Packaged builds use the bundle icon (`build/icon.icon` or `build/icon.icns`).
// Dev runs use the Electron default icon, so replace it with a marked dev icon.
if (is.dev)
  app.dock?.setIcon(devIcon)
electronApp.setAppUserModelId('ai.moeru.airi')
// The XDG portals and the compositor identify AIRI by this desktop file, which carries the app id.
const linuxAppId = resolveLinuxAppId(import.meta.env.DEV)
if (isLinux)
  app.setDesktopName(`${linuxAppId}.desktop`)

// Track the real user-facing AIRI window because the process also owns hidden utility windows.
// The second-instance handler should restore the main UI instead of accidentally surfacing internals.
let userFacingMainWindow: BrowserWindow | undefined
let chatWindowManager: ChatWindowManager | undefined
let settingsWindowManager: SettingsWindow | undefined
/** The desktop stage host, set when the launch builds the desktop stage. The chat attaches to its character placement. */
let stageHost: StageWindowHost | undefined
let workspaceWindowManager: WorkspaceWindowManager | undefined
/** The fullscreen mode that the user chose, as the main window page reports it. */
let fullscreenMode: FullscreenMode = 'off'
/** Shows a surface in the fullscreen mode of the main window, and returns `false` unless the mode is `single-window`. */
let openFullscreenInMainWindow: ((surface: FullscreenSurfaceId, route?: string, action?: UiAction) => boolean) | undefined
/** The main window as a place of the fullscreen mode, once it exists. */
let mainWindowPlace: FullscreenPlace | undefined
/** Keeps the main window above the others, for the window of the `multi-window` mode that covers the screen under it. */
let keepMainWindowAbove: ((above: boolean) => void) | undefined
let extensionManagementWebContentsId: number | undefined
/** Set once the app start knows the host, just before the first window. */
let windowHistory: ReturnType<typeof setupWindowHistory> | undefined
/** Set with the window history, whose facts it reads. */
let inspection: InspectionSession | undefined

/** Opens settings where the fullscreen mode says: in the main window, in the window of the `multi-window` mode, or in the settings window. */
const openSettings: OpenSettings = (route, asked) => followSettings({
  route,
  asked,
  shownIn: () => placeOf(fullscreenMode)?.settingsShownIn(),
  open: async (action) => {
    if (openFullscreenInMainWindow?.('settings', route, action))
      return
    if (fullscreenMode === 'multi-window' && workspaceWindowManager) {
      await workspaceWindowManager.open('settings', { route, action })
      return
    }
    await settingsWindowManager?.openWindow(route, action)
  },
})

/** The settings window as a place of the fullscreen mode. It shows settings while the mode is off. */
const settingsWindowPlace: FullscreenPlace = {
  pack: async () => {
    const route = settingsWindowManager?.shownRoute()
    return route ? { surface: 'settings', surfaces: [{ id: 'settings', state: route }] } : undefined
  },
  close: async () => {
    settingsWindowManager?.closeWindow()
    return true
  },
  // Settings carry the route that shows. The settings window shows only settings, so other surfaces stay behind.
  open: async (pack) => {
    const settings = pack.surfaces.find(entry => entry.id === 'settings')
    if (settings)
      await settingsWindowManager?.openWindow(typeof settings.state === 'string' ? settings.state : undefined)
  },
  settingsShownIn: () => settingsWindowManager?.getOpenWindow(),
}

/** The move in progress. Each change of the window mode waits for the move before it, so two moves never interleave. */
let fullscreenMove: Promise<void> = Promise.resolve()

/** The place where the fullscreen mode shows in a mode. */
function placeOf(mode: FullscreenMode): FullscreenPlace | undefined {
  if (mode === 'single-window')
    return mainWindowPlace
  if (mode === 'multi-window')
    return workspaceWindowManager?.place
  return settingsWindowPlace
}

/** Shows the chat in the fullscreen mode, in the window that the mode names. */
async function openFullscreenChat() {
  if (fullscreenMode === 'multi-window')
    await workspaceWindowManager?.open('chat')
  else
    openFullscreenInMainWindow?.('chat')
}

/** Lets only the window that shows the settings interface manage extensions, until that window closes. */
function trackExtensionManagementWindow(window: BrowserWindow) {
  const webContentsId = window.webContents.id
  extensionManagementWebContentsId = webContentsId
  onWindowClosed(window, () => {
    if (extensionManagementWebContentsId === webContentsId)
      extensionManagementWebContentsId = undefined
  })
}
const shouldStartMainProcess = installSingleInstanceGuard({ app, getWindow: () => userFacingMainWindow })

if (shouldStartMainProcess) {
  initScreenCaptureForMain()
}

const fileLog = new FileLog()

// Short enough to end before QA teardown force-kills the app (`Browser.close`, then 10 s for the root to exit).
const APP_EXIT_TIMEOUT_MS = 5_000

const appExit = new AppExit({
  shutdown: shutdownApp,
  finish: (outcome) => {
    switch (outcome) {
      case 'clean':
        app.quit()
        return
      case 'failed':
        app.exit(1)
        return
      case 'timed-out':
        log.error(`[app-exit] Shutdown did not finish within ${APP_EXIT_TIMEOUT_MS} ms; exiting anyway`)
        app.exit(1)
        return
      default: {
        const unreachable: never = outcome
        throw new Error(`Unknown app exit outcome: ${String(unreachable)}`)
      }
    }
  },
  timeoutMs: APP_EXIT_TIMEOUT_MS,
  setTimeout: (callback, ms) => {
    const handle = setTimeout(callback, ms)
    return () => clearTimeout(handle)
  },
})

app.whenReady().then(async () => {
  if (!shouldStartMainProcess) {
    return
  }

  setupSherpawModelAssetsProtocol(getRendererRoot)
  const { context: appContext } = createAppContext()
  setupSherpawModelAssets(appContext)
  defineInvokeHandler(appContext, electronErrorReportingSet, enabled => errorReporting.setEnabled(Boolean(enabled)))
  setupPermissionHandlers(session.defaultSession, hasSelectedScreenCaptureSource)

  await fileLog.start()

  injeca.setLogger(createLoggLogger(useLogg('injeca').useGlobalConfig()))
  injeca.getContainer().logging = true

  // A packaged install ships the desktop file; a development build installs it so the portals resolve the app id.
  if (isLinux && import.meta.env.DEV) {
    try {
      const written = await installDevelopmentDesktopEntry({
        dataHome: resolveDataHome(env, app.getPath('home')),
        execPath: process.execPath,
        appPath: app.getAppPath(),
      })
      if (written)
        log.log(`Installed the development desktop entry ${written}`)
    }
    catch (error) {
      log.withError(error).warn('Failed to install the development desktop entry')
    }
  }

  let shortcutPortal: GlobalShortcutServiceOptions['portal']
  let linuxBridge: LinuxDesktopBridge | undefined
  if (isLinux) {
    const linuxDesktop = injeca.provide('services:linux-desktop', () => createLinuxDesktopBridge({
      env,
      tempDir: env.XDG_RUNTIME_DIR ?? app.getPath('temp'),
    }))
    const { bridge } = await injeca.resolve({ bridge: linuxDesktop })
    if (appExit.exiting) {
      await bridge.stop()
      return
    }
    linuxBridge = bridge
    onAppBeforeQuit(() => bridge.stop())
    // Coordinate ownership observes the bridge from its first state change.
    onAppBeforeQuit(attachLinuxCoordinates(bridge))
    shortcutPortal = { appId: linuxAppId, openBus: () => bridge.openSessionBus() }
    // The bridge bounds startup, including bus connection and Hello, to 2 s.
    await bridge.start()
    if (appExit.exiting)
      return
  }

  const appConfig = injeca.provide('configs:app', () => globalAppConfig)
  const goNetwork = injeca.provide('services:opencode-go', () => {
    const service = createGoNetworkService()
    onAppBeforeQuit(() => service.dispose())
    return service
  })
  const artistryConfig = injeca.provide('configs:artistry', () => createArtistryConfig())
  const ioTraceRecordingConfig = injeca.provide('configs:io-trace-recording', () => createIOTraceRecordingConfig())
  const ioTraceHubConfig = injeca.provide('configs:io-trace-hub', () => createIOTraceHubConfig())
  const perfRecordingConfig = injeca.provide('configs:perf-recording', () => createPerfRecordingConfig())
  const electronApp = injeca.provide('host:electron:app', () => app)
  const autoUpdater = injeca.provide('services:auto-updater', {
    dependsOn: { appConfig },
    build: ({ dependsOn }) => setupAutoUpdater({
      getStoredUpdateLane: () => dependsOn.appConfig.get()?.updateChannel,
      setStoredUpdateLane: (lane) => {
        const currentConfig = dependsOn.appConfig.get()
        dependsOn.appConfig.update({
          ...currentConfig,
          updateChannel: lane,
        })
      },
      onLeaveBundle: () => inspection?.end('updating'),
      beforeRestart: async () => windowHistory?.suspend(),
    }),
  })

  const i18n = injeca.provide('libs:i18n', {
    dependsOn: { appConfig },
    // Translated locales hold only the strings that are translated, so a missing
    // key shows English, as it does in the renderers.
    build: ({ dependsOn }) => createI18n({ messages, locale: dependsOn.appConfig.get()?.language, fallbackLocale: 'en' }),
  })

  const serverChannel = injeca.provide('modules:channel-server', {
    dependsOn: { app: electronApp },
    build: async ({ on }) => setupServerChannel({ on }),
  })

  const airiHttpServer = injeca.provide('modules:airi-http-server', {
    build: async () => setupBuiltInServer({ servers: [] }),
  })

  const godotStageManager = injeca.provide('modules:godot-stage-manager', {
    build: async () => setupGodotStageManager(),
  })

  const appleSpeechTranscription = injeca.provide('modules:apple-speech-transcription', {
    build: ({ on }) => setupAppleSpeechTranscriptionService({ on }),
  })

  const appleVision = injeca.provide('modules:apple-vision', {
    build: ({ on }) => setupAppleVisionService({ on }),
  })

  const pendingActions = injeca.provide('services:pending-actions', () => new PendingActionManager())
  const hostApprovals = injeca.provide('services:host-approvals', {
    dependsOn: { actions: pendingActions, i18n },
    build: ({ dependsOn }) => setupHostApprovals({
      ...dependsOn,
      getRuntime: () => userFacingMainWindow?.webContents,
      isChatWindow: window => chatWindowManager?.owns(window) === true,
      // The approval comes from the page of the main window, so its notification acts for that window.
      openChat: () => chatWindowManager?.open(userFacingMainWindow && { by: userFacingMainWindow }),
    }),
  })
  const approvalDispatch: { presentComputerUse?: (request: ComputerUseApprovalRequest, signal?: AbortSignal) => Promise<boolean> } = {}
  const computerUse = injeca.provide('services:computer-use', {
    dependsOn: { pendingActions },
    build: ({ dependsOn }) => {
      const { context } = createAppContext()
      return setupComputerUse(context, { actionManager: dependsOn.pendingActions })
    },
  })
  const mcpManager = injeca.provide('modules:mcp-manager', {
    dependsOn: { pendingActions, computerUse, hostApprovals },
    build: async ({ dependsOn }) => {
      const manager = await setupMcpManager({
        actions: dependsOn.pendingActions,
        present: dependsOn.hostApprovals.present,
        presentComputerUse: (request, signal) => approvalDispatch.presentComputerUse?.(request, signal) ?? Promise.resolve(false),
        executeInSlot: (operation, signal) => dependsOn.computerUse.getRuntime().executeInSlot(operation, signal),
        notify: notice => deliverTerminalNotice(dependsOn.pendingActions, notice),
        reviewAuto: reviewAutoApproval(() => userFacingMainWindow?.webContents),
      })
      return manager
    },
  })
  const approvalGrantHandlers = injeca.provide('services:approval-grant-handlers', {
    dependsOn: { mcpManager, pendingActions, hostApprovals },
    build: ({ dependsOn }) => {
      const { context } = createAppContext()
      const handlers = setupChatRequests(context, dependsOn.pendingActions, {
        getRuntime: () => userFacingMainWindow?.webContents,
        isChatWindow: window => chatWindowManager?.owns(window) === true,
        presentConfirmation: (view, signal) => dependsOn.hostApprovals.ask(view, { signal }),
        readCommandWorkspace: dependsOn.mcpManager.readBundledTerminalCwd,
        readForegroundApp: dependsOn.mcpManager.readBundledForeground,
      })
      approvalDispatch.presentComputerUse = handlers.presentComputerUse
      return handlers
    },
  })

  const ioTraceHub = injeca.provide('services:io-trace-hub', {
    dependsOn: { config: ioTraceHubConfig },
    build: ({ dependsOn, on }) => {
      const hub = new IOTraceHub({
        getStoredCollecting: () => dependsOn.config.get()?.collecting ?? false,
        setStoredCollecting: collecting => dependsOn.config.update({ collecting }),
      })
      const unregister = registerIOTraceHub(hub)
      on('stop', unregister)
      return hub
    },
  })

  const ioTraceRecording = injeca.provide('services:io-trace-recording', {
    dependsOn: { config: ioTraceRecordingConfig, hub: ioTraceHub },
    build: ({ dependsOn, on }) => {
      const service = new IOTraceRecordingService({
        directory: join(app.getPath('userData'), 'io-traces'),
        getStoredEnabled: () => dependsOn.config.get()?.enabled ?? false,
        setStoredEnabled: enabled => dependsOn.config.update({ enabled }),
        sensitivityOf: dependsOn.hub.collector.sensitivityOf,
      })
      const stopFlightDumps = dependsOn.hub.onFlightDump((dump) => {
        service.writeFlightDump(dump).catch(error => log.withError(error).error('Failed to write trace flight dump'))
      })
      const stopRecording = recordHubRecords(dependsOn.hub, service, error => log.withError(error).error('Failed to record trace record'))
      on('start', async () => {
        try {
          await service.restore()
        }
        catch (error) {
          log.withError(error).error('Failed to restore IO trace recording')
        }
      })
      // injeca runs the stop hooks of one service in reverse order, so one hook keeps this order:
      // stop the record feeds, then dispose the service.
      on('stop', () => {
        stopRecording()
        stopFlightDumps()
        return service.dispose()
      })
      return service
    },
  })

  const perfRecording = injeca.provide('services:perf-recording', {
    dependsOn: { config: perfRecordingConfig },
    build: ({ dependsOn, on }) => {
      const service = createElectronPerfRecording({
        getStoredEnabled: () => dependsOn.config.get()?.enabled,
        setStoredEnabled: enabled => dependsOn.config.update({ enabled }),
      })
      const stopWatchingPower = watchPerfPower(service)
      const retention = createElectronPerfRetention(service.getState().directory)
      on('start', async () => {
        retention.start()
        try {
          await service.restore()
        }
        catch (error) {
          log.withError(error).error('Failed to restore perf recording')
        }
      })
      on('stop', async () => {
        stopWatchingPower()
        await Promise.all([service.dispose(), retention.dispose()])
      })
      return service
    },
  })

  const widgetsManager = injeca.provide('windows:widgets', {
    dependsOn: { serverChannel, i18n },
    build: ({ dependsOn }) => setupWidgetsWindowManager(dependsOn),
  })

  const extensionHost = injeca.provide('modules:extension-host', () => new ExtensionHost({ airiVersion: app.getVersion(), runtime: 'electron' }))
  const builtInExtensionKits = injeca.provide('modules:extension-host:built-in-kits', {
    dependsOn: { host: extensionHost, widgetsManager },
    build: ({ dependsOn, on }) => {
      const kits = createBuiltInExtensionKits(dependsOn)
      on('stop', () => kits.dispose())
      return kits
    },
  })
  const pluginHost = injeca.provide('modules:plugin-host', {
    dependsOn: { serverChannel, host: extensionHost, kits: builtInExtensionKits },
    build: async ({ dependsOn, on }) => {
      const service = await setupExtensionHost({
        ...dependsOn,
        getExtensionManagementWebContentsId: () => extensionManagementWebContentsId,
      })
      // Extensions stop here, before the built-in Kits unit that this unit depends on.
      on('stop', () => service.dispose())
      return service
    },
  })

  const globalShortcut = injeca.provide('services:global-shortcut', () => setupGlobalShortcutService({ portal: shortcutPortal }))

  // Beat Sync uses a background renderer because Web Audio processing needs a DOM runtime.
  const beatSync = injeca.provide('windows:beat-sync', () => setupBeatSync())

  const devtoolsMarkdownStressWindow = injeca.provide('windows:devtools:markdown-stress', () => setupDevtoolsWindow())

  const onboardingWindowManager = injeca.provide('windows:onboarding', {
    dependsOn: { serverChannel, i18n, globalShortcut },
    build: ({ dependsOn }) => setupOnboardingWindowManager(dependsOn),
  })

  const noticeWindow = injeca.provide('windows:notice', {
    dependsOn: { i18n, serverChannel },
    build: ({ dependsOn }) => setupNoticeWindowManager(dependsOn),
  })

  const aboutWindow = injeca.provide('windows:about', {
    dependsOn: { autoUpdater, i18n, serverChannel },
    build: ({ dependsOn }) => setupAboutWindowReusable(dependsOn),
  })
  const inlayWindow = injeca.provide('windows:inlay', {
    dependsOn: { i18n, serverChannel, globalShortcut },
    build: ({ dependsOn }) => setupInlayWindowReusable(dependsOn),
  })

  const chatWindow = injeca.provide('windows:chat', {
    dependsOn: { widgetsManager, serverChannel, mcpManager, i18n },
    build: ({ dependsOn }) => chatWindowManager = setupChatWindowManager({
      ...dependsOn,
      getMainWindow: () => userFacingMainWindow,
      getCharacterPlacementSource: () => stageHost,
      // NOTICE:
      // Settings, the main window, and the fullscreen window depend on Chat
      // through injeca, so Chat cannot depend on them. They exist before any
      // window takes input, so Chat resolves them lazily.
      // Removal condition: none of them depends on Chat.
      openSettingsWindow: openSettings,
      openFullscreenChat,
    }),
  })

  const spotlightWindow = injeca.provide('windows:spotlight', {
    dependsOn: { serverChannel, i18n, chatWindow, globalShortcut, appConfig },
    build: ({ dependsOn }) => setupSpotlightWindowManager(dependsOn),
  })

  const editorWindow = injeca.provide('windows:editor', {
    dependsOn: { serverChannel, i18n },
    build: ({ dependsOn }) => setupEditorWindowManager(dependsOn),
  })

  // The host is chosen once per launch: a mode change applies at the next launch.
  const stageConfig = createStageConfig()
  stageConfig.setup()
  const stageStateBroadcast = createStageStateBroadcast()
  // A launch gate, not a capability claim: the stage still waits for usable click-through before it captures input.
  const linuxStageEligible = isLinux && isLinuxStageEligible(env, process.versions.electron)
  const hostMode = selectHostMode(stageConfig.get() ?? defaultStageConfig, platform, env, { development: import.meta.env.DEV }, linuxStageEligible)
  log.log(`Building the ${hostMode === 'desktop' ? 'desktop stage' : 'classic window'} host${isLinux ? ` (Linux desktop stage eligible: ${linuxStageEligible})` : ''}`)

  // `injeca.start` below builds the windows, so a recording that the user left on observes each of them from its creation.
  const settingsShownIn = () => placeOf(fullscreenMode)?.settingsShownIn()
  const history = setupWindowHistory({
    context: appContext,
    config: createWindowHistoryConfig(),
    stageMode: hostMode,
    settingsShownIn,
    motionQaStage: () => motionQaBridgeAllowed(is.dev, env) ? userFacingMainWindow : undefined,
    beforeErase: () => inspection?.end('data-deleted'),
  })
  windowHistory = history
  history.restore()
  const layouts = new WindowLayouts({ destinationOf: history.destinationOf, settingsShownIn })
  const liveInspection = new InspectionSession({
    profileDir: app.getPath('userData'),
    socketBase: () => inspectionSocketBase({ platform, env, temporaryDir: app.getPath('temp') }),
    source: { ...history.inspected, layout: (window, signal) => layouts.measure(window, signal) },
    screenLock: watchScreenLock(linuxBridge),
    openPreview: openCapturePreview,
  })
  inspection = liveInspection
  setupInspectionControls({ context: appContext, session: liveInspection, showsDevelopers: history.showsDevelopers })

  const settingsWindow = injeca.provide('windows:settings', {
    dependsOn: { widgetsManager, beatSync, autoUpdater, devtoolsWindow: devtoolsMarkdownStressWindow, editorWindow, serverChannel, godotStageManager, mcpManager, i18n, globalShortcut, spotlightWindow, ioTraceRecording, perfRecording, goNetwork },
    build: async ({ dependsOn }) => {
      settingsWindowManager = setupSettingsWindowReusableFunc({
        ...dependsOn,
        stage: { config: stageConfig, running: hostMode, broadcast: stageStateBroadcast, applyHomeDisplay: () => stageHost?.applyHomeDisplay(), stageDisplayId: () => stageHost?.stageDisplayId() },
        getMainWindow: () => userFacingMainWindow,
        onWindowCreated: (window) => {
          dependsOn.goNetwork.bindWindow(window)
          trackExtensionManagementWindow(window)
        },
      })
      // Every settings entry point asks this manager, so the fullscreen mode decides here where settings open.
      return { ...settingsWindowManager, openWindow: openSettings }
    },
  })

  const workspaceWindow = injeca.provide('windows:workspace', {
    dependsOn: { chatWindow, widgetsManager, autoUpdater, devtoolsWindow: devtoolsMarkdownStressWindow, editorWindow, serverChannel, godotStageManager, mcpManager, i18n, globalShortcut, spotlightWindow, ioTraceRecording, perfRecording, goNetwork },
    build: ({ dependsOn }) => {
      workspaceWindowManager = setupWorkspaceWindowManager({
        ...dependsOn,
        getMainWindow: () => userFacingMainWindow,
        isActive: () => fullscreenMode === 'multi-window',
        openSettings,
        onWindowCreated: (window) => {
          // Settings pages show here too, and their resets wait for the key store.
          dependsOn.goNetwork.bindWindow(window)
          trackExtensionManagementWindow(window)
        },
        // The window covers the screen, so the main window stays above it and the character stays in view.
        onOpenChange: open => keepMainWindowAbove?.(open),
      })
      return workspaceWindowManager
    },
  })

  const controlsMenuWindow = injeca.provide('windows:controls-menu', {
    dependsOn: { serverChannel, i18n, settingsWindow, noticeWindow },
    build: ({ dependsOn }) => setupControlsMenuWindowManager({
      ...dependsOn,
      // NOTICE:
      // The main window depends on the menu through injeca, so the menu cannot
      // depend on the main window. The main window exists before it can ask for
      // the menu, so the menu resolves it lazily.
      // Removal condition: the main window no longer depends on the menu.
      getMainWindow: () => userFacingMainWindow,
    }),
  })

  const userFacingWindowDependencies = { controlsMenuWindow, editorWindow, settingsWindow, workspaceWindow, chatWindow, widgetsManager, noticeWindow, beatSync, autoUpdater, serverChannel, godotStageManager, mcpManager, i18n, onboardingWindowManager, inlayWindow, appleSpeechTranscription, appleVision, ioTraceRecording, perfRecording, globalShortcut, goNetwork, spotlightWindow, devtoolsWindow: devtoolsMarkdownStressWindow }
  const onUserFacingWindowCreated = (network: { bindWindow: (window: BrowserWindow) => void }) => (window: BrowserWindow) => {
    network.bindWindow(window)
    userFacingMainWindow = window
  }

  const mainWindow = hostMode === 'desktop'
    ? injeca.provide('windows:stage', {
        dependsOn: userFacingWindowDependencies,
        build: async ({ dependsOn }) => {
          const stage = await setupStageWindow({ ...dependsOn, config: stageConfig, broadcast: stageStateBroadcast, onWindowCreated: onUserFacingWindowCreated(dependsOn.goNetwork), isQuitting: () => appExit.exiting })
          stageHost = stage
          return stage.window
        },
      })
    : injeca.provide('windows:main', {
        dependsOn: userFacingWindowDependencies,
        build: async ({ dependsOn }) => {
          const window = await setupMainWindow({
            ...dependsOn,
            onWindowCreated: onUserFacingWindowCreated(dependsOn.goNetwork),
            onFullscreenOpener: (open) => {
              openFullscreenInMainWindow = open
            },
            // The plugin host lets only the settings interface manage extensions. Settings show in the fullscreen mode of
            // the main window, so while it lasts, that interface is the main window.
            // Settings can already show in another window when the main window leaves the mode. That window keeps the role.
            onFullscreenChange: (active) => {
              const mainWindowId = userFacingMainWindow?.webContents.id
              if (active)
                extensionManagementWebContentsId = mainWindowId
              else if (extensionManagementWebContentsId === mainWindowId)
                extensionManagementWebContentsId = undefined
            },
            onKeepAbove: (keepAbove) => {
              keepMainWindowAbove = keepAbove
            },
            onFullscreenPlace: (place) => {
              mainWindowPlace = place
            },
            // What the mode shows moves to the place of the new mode, with every surface and its state.
            onFullscreenModeChange: (mode, previous) => {
              fullscreenMode = mode
              fullscreenMove = fullscreenMove
                .then(() => moveFullscreen(placeOf(previous), placeOf(mode)))
                .catch(error => log.withError(error).error('Failed to move the fullscreen mode to the new window mode'))
            },
          })
          setupWindowStageInvokes({ window, config: stageConfig, running: 'window', broadcast: stageStateBroadcast })
          return window
        },
      })

  const captionWindow = injeca.provide('windows:caption', {
    dependsOn: { mainWindow, serverChannel, i18n },
    build: async ({ dependsOn }) => setupCaptionWindowManager(dependsOn),
  })

  // The units of the windows wait for their first page load, which can hang or fail, so the tray must not depend on one.
  const tray = injeca.provide('app:tray', {
    dependsOn: { i18n, appConfig },
    build: ({ dependsOn }) => setupTray({ ...dependsOn, windowMarkers: history.markers, liveInspection }),
  })
  const trayWindows = injeca.provide('app:tray-windows', {
    dependsOn: { tray, mainWindow, settingsWindow, captionWindow, widgetsWindow: widgetsManager, beatSyncBgWindow: beatSync, aboutWindow, inlayWindow },
    build: ({ dependsOn: { tray, ...windows } }) => tray.attachWindows(windows),
  })

  // Desktop grounding overlay — gated by AIRI_DESKTOP_OVERLAY=1
  // injeca.start() builds every registered service, so the overlay needs no consumer.
  if (isDesktopOverlayEnabled()) {
    injeca.provide('windows:desktop-overlay', {
      // The network service must hear this window's transfer of old keys, which runs before its page mounts.
      dependsOn: { mcpManager, serverChannel, i18n, goNetwork },
      build: async ({ dependsOn }) => setupDesktopOverlayWindow(dependsOn),
    })
  }

  injeca.invoke({
    dependsOn: { mainWindow, trayWindows, serverChannel, airiHttpServer, godotStageManager, pluginHost, mcpManager, approvalGrantHandlers, onboardingWindow: onboardingWindowManager, widgetsWindow: widgetsManager, spotlightWindow, artistryConfig, computerUse },
    callback: async (deps) => {
      const { context } = createAppContext()
      setupHomeAssistant(context)
      setupStoredData(context, { fileLogger: () => fileLog.handle, clearComputerUseStore: deps.computerUse.clearStore })
      await setupArtistryBridge({
        widgetsManager: deps.widgetsWindow,
        context,
        artistryConfig: deps.artistryConfig,
      })
    },
  })

  injeca.invoke({
    dependsOn: { godotStageManager },
    callback: deps => history.attachExternalStage(deps.godotStageManager),
  })

  // The update launcher keeps a new bundle only after it reports healthy, and rolls it back otherwise. The updater service
  // reports it when every module has started and the main window has mounted its page.
  let updates: AutoUpdater | undefined
  injeca.invoke({
    dependsOn: { autoUpdater },
    callback: (deps) => {
      updates = deps.autoUpdater
    },
  })

  injeca.start()
    .then(() => updates?.markMainReady())
    .catch(err => log.withError(err).error('Failed to start injeca'))

  // Extra
  openDebugger()

  // Default open or close DevTools by F12 in development
  // and ignore CommandOrControl + R in production.
  // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
  app.on('browser-window-created', (_, window) => optimizer.watchWindowShortcuts(window))
}).catch((err) => {
  log.withError(err).error('Error during app initialization')
})

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on('window-all-closed', () => {
  emitAppWindowAllClosed()

  if (platform !== 'darwin') {
    app.quit()
  }
})

// Clean up server and intervals when app quits. Resolves whether every step succeeded.
async function shutdownApp(): Promise<boolean> {
  let exitedNormally = true

  /**
   * Safely execute fn and log any errors that occur, marking the exit as abnormal
   * if an error is caught.
   *
   * @param operation - A verb phrase describing the operation.
   * @param fn - Any function to execute. It can be either sync or async.
   * @returns A promise that resolves when the operation is complete.
   */
  async function logIfError(operation: string, fn: () => unknown): Promise<void> {
    try {
      await fn()
    }
    catch (error) {
      exitedNormally = false
      log.withError(error).error(`[app-exit] Failed to ${operation}:`)
    }
  }

  await Promise.all([
    // Every step runs up to its first wait in this order, and no client may read while the others wait.
    logIfError('end live inspection', () => inspection?.dispose()),
    // Next, so that the end of the recording precedes the windows that the other steps close.
    logIfError('end window history', () => windowHistory?.shutdown()),
    logIfError('execute onAppBeforeQuit hooks', () => emitAppBeforeQuit()),
    logIfError('stop injeca', () => injeca.stop()),
  ])

  await logIfError('flush file logs', () => fileLog.close()) // Ensure all logs are flushed

  return exitedNormally
}

// The server channel's srvx server adds its own SIGINT and SIGTERM listeners, which only close that server. Once Node
// has a listener for a signal, the signal no longer quits Electron, so both signals start the app's shutdown here.
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => appExit.request())

app.on('before-quit', (event) => {
  if (!appExit.beforeQuit())
    event.preventDefault()
})
