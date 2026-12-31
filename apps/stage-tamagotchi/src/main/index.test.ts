import type { MenuItemConstructorOptions } from 'electron'
import type { Container } from 'injeca'

import { rm } from 'node:fs/promises'

import { LogLevel, setGlobalLogLevel } from '@guiiai/logg'
import { createContainer, createNoopLogger } from 'injeca'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { temporaryDirectory } from './diagnostics/command.test-helper'

const host = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  const image = { resize: () => image, setTemplateImage: () => {} }
  const state = {
    profile: '',
    container: {} as Container,
    /** `null` without a tray. */
    menu: null as MenuItemConstructorOptions[] | null,
    notifications: [] as string[],
    ended: false,
    load: async (_url: string): Promise<void> => {},
    markMainReady: vi.fn(),
  }
  class Tray extends EventEmitter {
    setContextMenu = (menu: MenuItemConstructorOptions[]) => state.menu = menu
    setToolTip = () => {}
    destroy = () => state.menu = null
  }
  class Notification extends EventEmitter {
    constructor(private readonly options: { body: string }) {
      super()
    }

    show = () => state.notifications.push(this.options.body)
  }
  return { image, state, Tray, Notification }
})

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  const { createElectronHost, FakeBrowserWindow } = await import('./libs/electron/testing/electron-host')
  const electron = createElectronHost()
  const { app } = electron
  app.getPath.mockImplementation(() => host.state.profile)
  Object.assign(app.commandLine, { appendSwitch: () => {}, hasSwitch: () => false })
  return {
    ...electron,
    app: Object.assign(app, {
      whenReady: async () => {},
      requestSingleInstanceLock: () => true,
      setDesktopName: () => {},
      getVersion: () => '0.0.0',
      // Electron quits unless a listener prevents it.
      quit: () => {
        let prevented = false
        app.emit('before-quit', { preventDefault: () => prevented = true })
        host.state.ended = !prevented
      },
    }),
    BrowserWindow: class extends FakeBrowserWindow {
      setSkipTaskbar = () => {}
      loadURL = (url: string) => host.state.load(url)
    },
    autoUpdater: new EventEmitter(),
    protocol: { registerSchemesAsPrivileged: () => {} },
    session: {},
    dialog: {},
    Menu: { buildFromTemplate: (menu: MenuItemConstructorOptions[]) => menu },
    Tray: host.Tray,
    Notification: host.Notification,
    nativeImage: { createFromPath: () => host.image },
  }
})
// A process has one container, and each case here starts the app anew.
vi.mock('injeca', async (original) => {
  const actual = await original<typeof import('injeca')>()
  const own = (run: (...args: never[]) => unknown) => (...args: unknown[]) => run(...[host.state.container, ...args] as never[])
  const { provide, invoke, resolve, start, stop } = actual
  return { ...actual, injeca: { ...actual.injeca, provide: own(provide), invoke: own(invoke), resolve: own(resolve), start: own(start), stop: own(stop), getContainer: () => host.state.container } }
})
// No desktop bridge.
vi.mock('std-env', () => ({ isLinux: false, isMacOS: false, isWindows: false }))
vi.mock('electron-click-drag-plugin', () => ({ default: {} }))
vi.mock('@electron-toolkit/utils', () => ({ electronApp: { setAppUserModelId: () => {} }, is: { dev: false }, optimizer: {} }))
vi.mock('@ergosphere-it/electron/main', () => ({
  activeBundle: { version: '2026.12.0', releaseId: 7, preloadOf: () => 'preload.mjs', pageUrl: ({ page } = { page: 'index.html' }) => `airi://app/${page}` },
}))
vi.mock('./services/airi/godot-stage', () => ({ setupGodotStageManager: () => ({ getStatus: () => ({ state: 'stopped' }), subscribe: () => () => {} }) }))
vi.mock('./services/electron/auto-updater', () => ({ setupAutoUpdater: () => ({ markMainReady: host.state.markMainReady }) }))
vi.mock('./services/electron/screen-lock', () => ({ watchScreenLock: () => ({ locked: () => false, onChange: () => () => {} }) }))
vi.mock('./windows/controls-menu', () => ({ setupControlsMenuWindowManager: () => ({ prepare: async () => {} }) }))
vi.mock('./windows/inlay', () => ({ setupInlayWindowReusable: () => async () => ({ isDestroyed: () => true }) }))

/** Takes every call and answers with itself, for the modules that the tray and the first windows only pass on. */
const inert: object = new Proxy(class {}, {
  apply: () => inert,
  construct: () => inert,
  get: (_, key) => {
    if (key === Symbol.toPrimitive)
      return () => 'inert'
    // It is no promise and no iterable.
    return key === 'then' || typeof key === 'symbol' ? undefined : inert
  },
})
for (const path of [
  '@proj-airi/electron-screen-capture/main',
  '@proj-airi/plugin-sdk/plugin-host',
  ...['debugger', 'desktop-entry', 'error-reporting', 'file-logger', 'stdout-pipe-guard', 'system-ca'].map(name => `./app/${name}`),
  ...[
    'apple-speech-transcription',
    'apple-vision',
    'channel-server',
    'computer-use',
    'computer-use/action-manager',
    'computer-use/host-approvals',
    'computer-use/requests',
    'home-assistant',
    'http-server',
    'io-trace-hub',
    'io-trace-hub/register',
    'io-trace-recording',
    'io-trace-recording/hub',
    'mcp-servers',
    'mcp-servers/auto-review-client',
    'mcp-servers/terminal-notice',
    'opencode-go',
    'perf-recording/electron',
    'plugins',
    'plugins/kits',
    'stored-data',
    'widgets/artistry-bridge',
  ].map(name => `./services/airi/${name}`),
  ...['bundled-sherpaw-assets', 'global-shortcut', 'media-permissions', 'sherpaw-model-assets'].map(name => `./services/electron/${name}`),
  './services/linux-desktop',
  ...['about', 'chat', 'desktop-overlay', 'devtools', 'editor', 'notice', 'onboarding', 'settings', 'spotlight', 'widgets', 'workspace'].map(name => `./windows/${name}`),
  ...['main', 'settings', 'stage'].map(name => `./windows/${name}/rpc/index.electron`),
])
  vi.doMock(path, () => new Proxy({}, { has: () => true, get: (_, key) => key === 'then' ? undefined : inert }))

const labels = () => host.state.menu?.flatMap(({ label, enabled }) => label && enabled !== false ? [label] : [])

function press(label: string) {
  const click = host.state.menu?.find(item => item.label === label)?.click
  if (!click)
    throw new Error(`The tray has no ${label}`)
  click({} as never, {} as never, {} as never)
}

beforeEach(async () => {
  setGlobalLogLevel(LogLevel.Error)
  Object.assign(host.state, { profile: await temporaryDirectory(), container: createContainer({ logger: createNoopLogger() }), menu: null, notifications: [], ended: false })
  host.state.markMainReady.mockClear()
})

afterEach(async () => {
  vi.resetModules()
  vi.unstubAllEnvs()
  await rm(host.state.profile, { recursive: true, force: true })
})

it.each([
  { stage: 'window', page: 'beat-sync.html', first: 'hangs' },
  { stage: 'window', page: '#/', first: 'hangs' },
  { stage: 'window', page: '#/', first: 'fails' },
  { stage: 'desktop', page: '#/stage', first: 'hangs' },
])('has a tray that marks, inspects and quits when the first load of $page $first in the $stage host, and the rest once it loads', async ({ stage, page, first }) => {
  vi.stubEnv('AIRI_STAGE_HOST', stage)
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  const asked = new Promise<void>((loading) => {
    host.state.load = async (url) => {
      if (!url.endsWith(page))
        return
      loading()
      await promise
    }
  })
  await import('./index')
  await asked
  if (first === 'fails')
    reject(new Error('ERR_FAILED'))

  await vi.waitFor(() => expect(labels()).toEqual(['Mark window problem', 'Start live inspection (15 minutes)', 'Quit']))
  press('Mark window problem')
  await vi.waitFor(() => expect(host.state.notifications).toEqual([expect.stringContaining('Window marker saved')]))
  press('Start live inspection (15 minutes)')
  await vi.waitFor(() => expect(labels()).toEqual(['Mark window problem', 'Renew live inspection', 'Stop live inspection', 'Quit']))
  press('Renew live inspection')
  press('Stop live inspection')
  expect(host.state.notifications.at(-1)).toBe('Live inspection is off.')
  // The updater keeps a bundle only after this.
  expect(host.state.markMainReady).not.toHaveBeenCalled()

  if (first === 'hangs') {
    resolve()
    await vi.waitFor(() => expect(host.state.markMainReady).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(labels()).toEqual(expect.arrayContaining(['Show', 'Settings...', 'Mark window problem', 'Start live inspection (15 minutes)', 'Quit'])))
  }

  press('Quit')
  await vi.waitFor(() => expect(host.state.ended).toBe(true))
  expect(host.state.menu).toBeNull()
}, 20_000)
