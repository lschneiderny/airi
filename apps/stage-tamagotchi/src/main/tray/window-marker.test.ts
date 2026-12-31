import type { ElectronMainContextExtensions, ElectronMainEmitOptions } from '@moeru/eventa/adapters/electron/main'
import type { MenuItemConstructorOptions } from 'electron'

import { readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { createContext } from '@moeru/eventa'
import { capabilitiesForHost } from '@proj-airi/stage-shared/host-capabilities'
import { app, BrowserWindow } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { createWindowHistoryConfig } from '../configs/window-history'
import { runCommand, temporaryDirectory } from '../diagnostics/command.test-helper'
import { emitAppBeforeQuit } from '../libs/bootkit/lifecycle'
import { FakeBrowserWindow } from '../libs/electron/testing/electron-host'
import { setupWindowHistory } from '../services/airi/window-history'
import { getCurrentHostCapabilities } from '../services/electron/host-capabilities'
import { registerWindowRole } from '../windows/shared/identity'
import { setupTray } from './index'

const mocks = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  const image = { resize: () => image, setTemplateImage: () => {} }
  const menus: MenuItemConstructorOptions[][] = []
  const notifications: string[] = []
  class Tray extends EventEmitter {
    setContextMenu = (menu: MenuItemConstructorOptions[]) => menus.push(menu)
    setToolTip = () => {}
    destroy = () => {}
  }
  class Notification extends EventEmitter {
    constructor(private readonly options: { body?: string }) {
      super()
    }

    show = () => notifications.push(this.options.body ?? '')
  }
  return { image, Tray, Notification, menus, notifications }
})
vi.mock('electron', async () => ({
  ...(await import('../libs/electron/testing/electron-host')).createElectronHost(),
  Menu: { buildFromTemplate: (menu: MenuItemConstructorOptions[]) => menu },
  Tray: mocks.Tray,
  Notification: mocks.Notification,
  nativeImage: { createFromPath: () => mocks.image },
}))
vi.mock('std-env', () => ({ isMacOS: false }))
vi.mock('@ergosphere-it/electron/main', () => ({ activeBundle: { version: '2026.12.0', releaseId: 7 } }))
vi.mock('../../../resources/icon.png?asset', () => ({ default: 'icon.png' }))
vi.mock('../../../resources/tray-icon-macos.png?asset', () => ({ default: 'tray.png' }))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
vi.mock('../libs/electron/window-context', () => ({ createAppContext: () => ({ context: createContext() }) }))
vi.mock('../libs/electron/window-broadcast', () => ({ createWindowBroadcast: () => () => {} }))
vi.mock('../windows/shared/app-icon', () => ({ AppIconVisibility: class { hidden = false } }))
vi.mock('../windows/shared/window', () => ({ toggleWindowShow: () => {} }))

let profile: string
let main: FakeBrowserWindow
let history: ReturnType<typeof setupWindowHistory>

beforeEach(async () => {
  Object.assign(getCurrentHostCapabilities(), capabilitiesForHost('linux-x11'))
  profile = await temporaryDirectory()
  vi.mocked(app.getPath).mockReturnValue(profile)
  main = new FakeBrowserWindow({ x: 40, y: 60, width: 450, height: 600, title: 'canary title' })
  registerWindowRole(main, 'main')
  const context = createContext<ElectronMainContextExtensions, ElectronMainEmitOptions>()
  history = setupWindowHistory({ context, config: createWindowHistoryConfig(), stageMode: 'window', settingsShownIn: () => undefined, beforeErase: () => {} })
  history.restore()
})

afterEach(async () => {
  await emitAppBeforeQuit()
  await history.shutdown()
  for (const window of BrowserWindow.getAllWindows())
    window.close()
  await rm(profile, { recursive: true, force: true })
})

/** Presses the item of the menu that the tray shows. */
function pressMark(): void {
  const item = mocks.menus.at(-1)?.find(({ label }) => label === 'mark')
  if (!item?.click)
    throw new Error('The tray has no way to mark a window problem')
  item.click({} as never, {} as never, {} as never)
}

// The tray is set up once for each process, so both outcomes share one test.
it('marks a problem from the tray although the main renderer is gone, and says whether that worked', async () => {
  main.webContents.isCrashed.mockReturnValue(true)
  setupTray({
    windowMarkers: history.markers,
    liveInspection: { state: () => ({ expiresAtMs: null, ended: null, lockDetection: 'available', captureWindows: [], captureRequest: null }), onChange: () => () => {} },
    i18n: { t: (key: string) => key.split('.').at(-1), locale: () => 'en' },
  } as never).attachWindows({
    mainWindow: main,
    captionWindow: { isVisible: () => false, getIsFollowingWindow: () => true, onVisibilityChanged: () => () => {} },
  } as never)
  await vi.waitFor(() => expect(mocks.menus).not.toEqual([]))

  pressMark()
  // The marker holds what was there at the press, not what the write finds later.
  main.setBounds({ x: 900 })
  main.close()
  await vi.waitFor(() => expect(mocks.notifications).toEqual(['saved']))

  const { code, stdout } = await runCommand(['history', '--profile', profile, '--json'], { nowMs: Date.now() })
  const { entries, notices, errors } = JSON.parse(stdout)
  expect({ code, notices, errors }).toEqual({ code: 0, notices: [], errors: [] })
  expect(entries.map(({ record }: { record: object }) => record)).toMatchObject([
    { type: 'header', startedBy: 'marker', segment: 1 },
    { type: 'marker', source: 'tray', windows: [{ role: 'main', visible: true, position: { x: 40, y: 60 }, size: { width: 450, height: 600 } }] },
  ])
  expect(stdout).not.toContain('canary')
  // No choice was saved, and the segment is closed.
  expect(await readdir(profile)).toEqual(['window-history'])
  expect(await readdir(join(profile, 'window-history'))).toEqual([expect.stringMatching(/^[0-9a-f]{16}-000001\.jsonl$/)])

  await rm(join(profile, 'window-history'), { recursive: true })
  await writeFile(join(profile, 'window-history'), '')
  pressMark()
  await vi.waitFor(() => expect(mocks.notifications).toEqual(['saved', 'failed']))
})
