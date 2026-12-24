import type { BrowserWindowConstructorOptions } from 'electron'

import { capabilitiesForHost } from '@proj-airi/stage-shared/host-capabilities'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { FakeBrowserWindow } from '../../libs/electron/testing/electron-host'
import { getCurrentHostCapabilities } from '../../services/electron/host-capabilities'
import { setupDashboardWindow } from '../dashboard'
import { setupMainWindow } from './index'

const mocks = vi.hoisted(() => ({
  config: { windows: [] as Array<{ title: string, tag: string, x?: number, y?: number, width?: number, height?: number }> },
}))

vi.mock('electron', async () => {
  const host = (await import('../../libs/electron/testing/electron-host')).createElectronHost({ switches: { 'ozone-platform': 'x11', 'ozone-platform-hint': 'x11' } })
  /** Opens every window at 450×600 in the top-left corner, whatever bounds the code under test asks for. */
  class FixedBoundsWindow extends host.BrowserWindow {
    constructor(options: BrowserWindowConstructorOptions = {}) {
      super({ ...options, x: 0, y: 0, width: 450, height: 600 })
    }
  }
  return { ...host, BrowserWindow: FixedBoundsWindow }
})
vi.mock('std-env', () => ({ isMacOS: false, isLinux: true }))
// Eventa is the IPC boundary. The window registers its fullscreen invokes on a context that this test does not serve.
vi.mock('@moeru/eventa', async importOriginal => ({
  ...await importOriginal<object>(),
  defineInvokeHandler: () => () => {},
  defineInvoke: () => async () => undefined,
}))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
vi.mock('@proj-airi/electron-screen-capture/main', () => ({ initScreenCaptureForWindow: vi.fn() }))
vi.mock('../../libs/electron/window-context', () => ({ createWindowContext: () => ({ context: {} }) }))
vi.mock('../../../../resources/icon.png?asset', () => ({ default: 'icon.png' }))
vi.mock('../../libs/electron/persistence', () => ({
  createConfig: () => ({ setup: vi.fn(), get: () => mocks.config, update: (next: typeof mocks.config) => mocks.config = next }),
}))
vi.mock('../../libs/electron/location', () => ({
  baseUrl: () => 'http://localhost',
  getElectronMainDirname: () => '/main',
  getPreloadPath: () => '/main/preload/index.mjs',
  getRendererRoot: () => '/main/renderer',
  withHashRoute: (_base: string, route: string) => route,
  load: async () => {},
}))
vi.mock('../shared', () => ({ protectPrivilegedWindowNavigation: vi.fn(), setWindowAlwaysOnTop: vi.fn(), transparentWindowConfig: () => ({}) }))
vi.mock('./hide-on-close', () => ({ hideOnClose: vi.fn() }))
vi.mock('./rpc/index.electron', () => ({ setupMainWindowElectronInvokes: async () => {} }))
vi.mock('../settings/rpc/index.electron', () => ({ setupSettingsPageInvokes: () => {} }))
vi.mock('../dashboard/rpc/index.electron', () => ({ setupDashboardWindowElectronInvokes: async () => {} }))

describe.each(['main', 'dashboard'] as const)('%s bounds persistence', (tag) => {
  beforeEach(() => {
    mocks.config = { windows: [] }
  })

  it.each([
    ['linux-wayland', false],
    ['linux-wayland', true],
    ['windows', false],
    ['windows', true],
  ] as const)('persists only known coordinates on %s with saved config %s', async (host, saved) => {
    Object.assign(getCurrentHostCapabilities(), capabilitiesForHost(host))
    const title = tag === 'main' ? 'AIRI' : 'AIRI Dashboard'
    if (saved)
      mocks.config.windows.push({ title, tag, x: 123, y: 456, width: 300, height: 400 })
    const window = tag === 'main'
      ? await setupMainWindow({ controlsMenuWindow: { prepare: async () => {} }, inlayWindow: async () => new FakeBrowserWindow(), chatWindow: { attachFullscreen: () => () => {} } } as never)
      : await setupDashboardWindow({} as never)
    window.emit('resize')

    expect(mocks.config.windows).toEqual([{
      title,
      tag,
      ...host === 'windows' ? { x: 0, y: 0 } : saved ? { x: 123, y: 456 } : {},
      width: 450,
      height: 600,
    }])

    Object.assign(getCurrentHostCapabilities(), capabilitiesForHost(host === 'windows' ? 'linux-wayland' : 'windows'))
    window.emit('move')
    expect(mocks.config.windows[0]).toMatchObject({
      x: 0,
      y: 0,
      width: 450,
      height: 600,
    })
    window.emit('closed')
  })
})
