import type { BrowserWindow } from 'electron'

import type { McpManager } from '../../services/airi/mcp-servers'

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { defineInvoke } from '@moeru/eventa'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  electronAppGetVersion,
  electronAppOpenUserDataFolder,
  electronAppQuit,
  electronMcpApplyAndRestart,
  electronMcpCallTool,
  ioTraceRecordingChanged,
  ioTraceRecordingSetEnabled,
} from '../../../shared/eventa'
import { IOTraceRecordingService } from '../../services/airi/io-trace-recording'
import { registerIOTraceRecording } from '../../services/airi/io-trace-recording/register'
import { createMcpServersService } from '../../services/airi/mcp-servers'
import { createAppService, createAppVersionService } from '../../services/electron/app'
import { setupBaseWindowElectronInvokes } from '../../windows/shared/window'
import { createWindowIpc } from './testing/window-ipc'
import { createAppContext, createWindowContext } from './window-context'

const appMock = vi.hoisted(() => ({
  commandLine: { getSwitchValue: () => '' },
  getAppMetrics: () => [],
  getPath: vi.fn(() => '/tmp/airi-user-data'),
  getVersion: vi.fn(() => '0.0.0'),
  isReady: () => true,
  quit: vi.fn(),
}))

// The app version service serves the version of the running bundle, which the update launcher knows.
const bundleVersion = vi.hoisted(() => vi.fn(() => '0.0.0'))

vi.mock('@ergosphere-it/electron/main', () => ({
  activeBundle: {
    get version() {
      return bundleVersion()
    },
  },
}))

const shellMock = vi.hoisted(() => ({
  openPath: vi.fn(async () => ''),
  showItemInFolder: vi.fn(),
}))

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: appMock,
    BrowserWindow: { getAllWindows: () => [] },
    ipcMain: new EventEmitter(),
    powerMonitor: new EventEmitter(),
    screen: { on: vi.fn(), off: vi.fn() },
    shell: shellMock,
    systemPreferences: {},
  }
})

// The base window setup resolves the app config and, on Linux, the desktop bridge. This window has neither.
vi.mock('injeca', () => ({
  injeca: { resolve: async () => ({ bridge: undefined, config: { get: () => ({}), update: vi.fn() } }) },
}))
// The barrel of the Electron services also loads these two, which need the updater and the native shortcut hook.
vi.mock('../../services/electron/auto-updater', () => ({}))
vi.mock('../../services/electron/global-shortcut', () => ({}))
vi.mock('../../services/airi/channel-server', () => ({ createServerChannelService: vi.fn() }))

function createMcpManagerMock() {
  return {
    ensureConfigFile: vi.fn<McpManager['ensureConfigFile']>(),
    openConfigFile: vi.fn<McpManager['openConfigFile']>(),
    applyAndRestart: vi.fn<McpManager['applyAndRestart']>(async () => ({ path: '', started: [], failed: [], skipped: [] })),
    listTools: vi.fn<McpManager['listTools']>(),
    callTool: vi.fn<McpManager['callTool']>(async () => ({})),
    stopAll: vi.fn<McpManager['stopAll']>(),
    getRuntimeStatus: vi.fn<McpManager['getRuntimeStatus']>(),
    readConfigText: vi.fn<McpManager['readConfigText']>(),
    writeConfigText: vi.fn<McpManager['writeConfigText']>(),
    testServer: vi.fn<McpManager['testServer']>(),
    readBundledTerminalCwd: vi.fn<McpManager['readBundledTerminalCwd']>(async () => undefined),
    readBundledForeground: vi.fn<McpManager['readBundledForeground']>(async () => undefined),
    readGroundingCandidate: vi.fn<McpManager['readGroundingCandidate']>(async () => undefined),
  } satisfies McpManager
}

const opened: Array<ReturnType<typeof createWindowIpc>> = []

async function openWindow() {
  const { ipcMain } = await import('electron')
  const window = createWindowIpc(ipcMain)
  opened.push(window)
  return window
}

/**
 * Opens the main, settings, and about windows. Each window gets its own context and registers the same services,
 * as the window setup functions in `src/main/windows` do.
 */
async function openWindows(register: (context: ReturnType<typeof createWindowContext>['context'], window: BrowserWindow) => void) {
  const windows = [await openWindow(), await openWindow(), await openWindow()]
  for (const { window } of windows)
    register(createWindowContext(window).context, window)

  return windows
}

describe('createWindowContext', () => {
  let directory: string

  beforeEach(async () => {
    vi.clearAllMocks()
    directory = await mkdtemp(join(tmpdir(), 'airi-window-context-'))
  })

  afterEach(async () => {
    // The IPC router lives as long as this file. Closing each window removes its listeners from the router.
    for (const window of opened.splice(0))
      window.close()
    await rm(directory, { recursive: true, force: true })
  })

  // ROOT CAUSE:
  //
  // One request from one window ran the handler once in each open window. The window contexts did not set
  // `onlySameWindow`, so the Eventa 1.0.2 main adapter did not check the sender on the shared `ipcMain`.
  //
  // We fixed this with `createWindowContext`, which sets `onlySameWindow: true`.
  it('opens the user data folder once when three windows are open and one window requests it', async () => {
    const windows = await openWindows(context => createAppService({ context, window: {} as never }))

    await defineInvoke(windows[1].context, electronAppOpenUserDataFolder)()

    expect(shellMock.openPath).toHaveBeenCalledTimes(1)
  })

  it('quits the app once when one window requests the quit', async () => {
    const windows = await openWindows(context => createAppService({ context, window: {} as never }))

    await defineInvoke(windows[2].context, electronAppQuit)()

    expect(appMock.quit).toHaveBeenCalledTimes(1)
  })

  it('restarts the MCP servers once and calls an MCP tool once for one request', async () => {
    const manager = createMcpManagerMock()
    const windows = await openWindows(context => createMcpServersService({ context, manager }))

    await defineInvoke(windows[1].context, electronMcpApplyAndRestart)()
    await defineInvoke(windows[0].context, electronMcpCallTool)({ name: 'server::tool', arguments: {} })

    expect(manager.applyAndRestart).toHaveBeenCalledTimes(1)
    expect(manager.callTool).toHaveBeenCalledTimes(1)
  })

  it('changes the IO trace recording once and pushes the new state once to each window', async () => {
    const setStoredEnabled = vi.fn()
    const service = new IOTraceRecordingService({ directory, getStoredEnabled: () => false, setStoredEnabled })
    const windows = await openWindows(context => registerIOTraceRecording(context, service))
    const changes = windows.map(() => vi.fn())
    windows.forEach(({ context }, index) => context.on(ioTraceRecordingChanged, changes[index]))

    await defineInvoke(windows[1].context, ioTraceRecordingSetEnabled)({ enabled: true })

    expect(setStoredEnabled).toHaveBeenCalledTimes(1)
    for (const change of changes)
      expect(change).toHaveBeenCalledTimes(1)
  })

  it('gives every service of one window the same context, and keeps one ipcMain listener for all windows', async () => {
    const { ipcMain } = await import('electron')
    const main = await openWindow()
    const settings = await openWindow()

    // As in `src/main/windows`: the window setup and the services that reach for the window's context on their own.
    const { context } = createWindowContext(main.window)
    createAppService({ context, window: main.window })
    createAppVersionService({ window: main.window })
    createMcpServersService({ context: createWindowContext(main.window).context, manager: createMcpManagerMock() })
    createAppVersionService({ window: settings.window })

    expect(createWindowContext(main.window).context).toBe(context)
    expect(ipcMain.listenerCount('eventa-message')).toBe(1)
    expect(ipcMain.listenerCount('eventa-error')).toBe(1)

    await defineInvoke(main.context, electronAppGetVersion)()

    expect(bundleVersion).toHaveBeenCalledTimes(1)
  })

  it('stops serving a window after the window closes and keeps serving the other windows', async () => {
    const { ipcMain } = await import('electron')
    const windows = await openWindows(context => createAppService({ context, window: {} as never }))

    windows[0].close()

    expect(ipcMain.listenerCount('eventa-message')).toBe(1)
    await defineInvoke(windows[1].context, electronAppQuit)()
    expect(appMock.quit).toHaveBeenCalledTimes(1)
    // The closed window has no context any more: a new one is refused instead of the disposed one being returned.
    expect(() => createWindowContext(windows[0].window)).toThrow(TypeError)

    // The router keeps no entry for a closed window, so it leaves `ipcMain` with the last window.
    windows[1].close()
    windows[2].close()
    expect(ipcMain.listenerCount('eventa-message')).toBe(0)
    expect(ipcMain.listenerCount('eventa-error')).toBe(0)
  })
})

describe('setupBaseWindowElectronInvokes', () => {
  afterEach(() => {
    for (const window of opened.splice(0))
      window.close()
  })

  // Node warns at more than 10 listeners per event. Each window service cleans up when its window closes, and one
  // `closed` listener per service passed that limit, which the code hid with `window.setMaxListeners(32)`.
  it('keeps the closed listeners of a window under the Node warning limit and still cleans up on close', async () => {
    const { ipcMain, powerMonitor } = await import('electron')
    const { window, close } = await openWindow()
    const { context } = createWindowContext(window)

    await setupBaseWindowElectronInvokes({ context, window, serverChannel: {} as never, i18n: { locale: vi.fn() } as never })

    expect(window.listenerCount('closed')).toBeLessThan(10)
    expect(ipcMain.listenerCount('eventa-message')).toBe(1)
    expect(powerMonitor.listenerCount('suspend')).toBe(1)

    close()

    expect(powerMonitor.listenerCount('suspend')).toBe(0)
    expect(ipcMain.listenerCount('eventa-message')).toBe(0)
  })
})

describe('createAppContext', () => {
  afterEach(() => {
    for (const window of opened.splice(0))
      window.close()
  })

  it('runs one handler for an invoke from any window, next to the window contexts', async () => {
    const { ipcMain } = await import('electron')
    const windows = await openWindows(context => createAppService({ context, window: {} as never }))
    const manager = createMcpManagerMock()
    const app = createAppContext()
    createMcpServersService({ context: app.context, manager })

    await defineInvoke(windows[2].context, electronMcpApplyAndRestart)()

    expect(manager.applyAndRestart).toHaveBeenCalledTimes(1)
    expect(ipcMain.listenerCount('eventa-message')).toBe(1)

    app.dispose()
    for (const window of opened.splice(0))
      window.close()
    expect(ipcMain.listenerCount('eventa-message')).toBe(0)
  })
})
