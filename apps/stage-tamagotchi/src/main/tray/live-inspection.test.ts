import type { ElectronMainContextExtensions, ElectronMainEmitOptions } from '@moeru/eventa/adapters/electron/main'
import type { MenuItemConstructorOptions } from 'electron'

import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import messages from '@proj-airi/i18n/locales'

import { createContext } from '@moeru/eventa'
import { capabilitiesForHost } from '@proj-airi/stage-shared/host-capabilities'
import { app, BrowserWindow } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { createWindowHistoryConfig } from '../configs/window-history'
import { connectInspection } from '../diagnostics/inspection/client'
import { emitAppBeforeQuit } from '../libs/bootkit/lifecycle'
import { FakeBrowserWindow } from '../libs/electron/testing/electron-host'
import { createI18n } from '../libs/i18n'
import { setupWindowHistory } from '../services/airi/window-history'
import { InspectionSession } from '../services/airi/window-inspection/session'
import { makeSocketTestRoot } from '../services/airi/window-inspection/socket-root.test-helper'
import { getCurrentHostCapabilities } from '../services/electron/host-capabilities'
import { registerWindowRole } from '../windows/shared/identity'
import { setupTray } from './index'

const mocks = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  const image = { resize: () => image, setTemplateImage: () => {} }
  const shown = { menu: [] as MenuItemConstructorOptions[], notifications: [] as string[] }
  class Tray extends EventEmitter {
    setContextMenu = (menu: MenuItemConstructorOptions[]) => shown.menu = menu
    setToolTip = () => {}
    destroy = () => {}
  }
  class Notification extends EventEmitter {
    constructor(private readonly options: { body?: string }) {
      super()
    }

    show = () => shown.notifications.push(this.options.body ?? '')
  }
  return { image, Tray, Notification, shown }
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

const START = 'Start live inspection (15 minutes)'
const RENEW = 'Renew live inspection'
const STOP = 'Stop live inspection'
const TRUST = 'Lets all programs of your user account read the state of AIRI\'s windows'
const NO_LOCK_DETECTION = 'AIRI cannot tell when the screen locks'

let root: string
let profile: string
let runtimeDir: string
let main: FakeBrowserWindow
let history: ReturnType<typeof setupWindowHistory>
let session: InspectionSession
let locked: boolean | null
let lockChanged: (locked: boolean | null) => void

beforeEach(() => {
  Object.assign(getCurrentHostCapabilities(), capabilitiesForHost('linux-x11'))
  root = makeSocketTestRoot()
  profile = join(root, 'profile')
  runtimeDir = join(root, 'run')
  mkdirSync(profile, { mode: 0o700 })
  mkdirSync(runtimeDir, { mode: 0o700 })
  vi.mocked(app.getPath).mockReturnValue(profile)
  main = new FakeBrowserWindow()
  registerWindowRole(main, 'main')
  const context = createContext<ElectronMainContextExtensions, ElectronMainEmitOptions>()
  history = setupWindowHistory({ context, config: createWindowHistoryConfig(), stageMode: 'window', settingsShownIn: () => undefined, beforeErase: () => {} })
  history.restore()
  locked = null
  session = new InspectionSession({
    profileDir: profile,
    socketBase: () => runtimeDir,
    source: { ...history.inspected, layout: async () => ({ ok: false, code: 'layout-unavailable' }) },
    openPreview: () => ({ show: () => {}, close: () => {} }),
    screenLock: { locked: () => locked, onChange: (listener) => {
      lockChanged = listener
      return () => {}
    } },
  })
})

afterEach(async () => {
  vi.useRealTimers()
  chmodSync(profile, 0o700)
  await emitAppBeforeQuit()
  session.dispose()
  await history.shutdown()
  for (const window of BrowserWindow.getAllWindows())
    window.close()
  rmSync(root, { recursive: true, force: true })
})

const items = () => mocks.shown.menu.flatMap(({ label, enabled }) => label && [START, RENEW, STOP, TRUST, NO_LOCK_DETECTION, 'Live inspection until'].some(text => label.startsWith(text)) ? [enabled === false ? `(${label})` : label] : [])

/** Returns the press of an item of the menu that the tray shows. */
function itemOf(label: string): () => void {
  const click = mocks.shown.menu.find(item => item.label === label)?.click
  if (!click)
    throw new Error(`The tray has no ${label}`)
  return () => click({} as never, {} as never, {} as never)
}

const press = (label: string) => itemOf(label)()

const until = (ms: number) => new Intl.DateTimeFormat('en', { timeStyle: 'medium' }).format(ms)

// The tray is set up once for each process, so all of it shares one test.
it('starts, renews and stops a live inspection without the main renderer or window, and keeps the menu current', async () => {
  main.webContents.isCrashed.mockReturnValue(true)
  setupTray({
    windowMarkers: history.markers,
    liveInspection: session,
    i18n: createI18n({ locale: 'en', fallbackLocale: 'en', messages }),
  } as never).attachWindows({
    mainWindow: main,
    captionWindow: { isVisible: () => false, getIsFollowingWindow: () => true, onVisibilityChanged: () => () => {} },
  } as never)
  await vi.waitFor(() => expect(items()).toEqual([`(${TRUST})`, START, `(${NO_LOCK_DETECTION})`]))
  locked = false
  lockChanged(false)
  await vi.waitFor(() => expect(items()).toEqual([`(${TRUST})`, START]))

  press(START)
  const { expiresAtMs } = session.state()
  await vi.waitFor(() => expect(items()).toEqual([`(Live inspection until ${until(expiresAtMs!)})`, `(${TRUST})`, RENEW, STOP]))
  expect(mocks.shown.notifications).toEqual([expect.stringContaining(until(expiresAtMs!))])
  // The boundary of the permission.
  expect(mocks.shown.notifications[0]).toContain('your user account')
  const client = await connectInspection(profile)
  await expect(client.call('status', {})).resolves.toMatchObject({ ok: true, expiresAt: new Date(expiresAtMs!).toISOString() })

  main.close()
  // Less than the idle time that ends the connection.
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 20_000 })
  press(RENEW)
  const renewedMs = session.state().expiresAtMs!
  expect(renewedMs).toBeGreaterThanOrEqual(expiresAtMs! + 20_000)
  await vi.waitFor(() => expect(items()[0]).toBe(`(Live inspection until ${until(renewedMs)})`))
  await expect(client.call('status', {})).resolves.toMatchObject({ ok: true, expiresAt: new Date(renewedMs).toISOString() })

  press('Mark window problem')
  await vi.waitFor(() => expect(mocks.shown.notifications.at(-1)).toContain('Window marker saved'))
  expect(existsSync(join(profile, 'window-history-options.json'))).toBe(false)

  // The user can press an item of a menu that opened before the end.
  const pressStaleRenew = itemOf(RENEW)
  press(STOP)
  expect(readdirSync(runtimeDir)).toEqual([])
  expect(mocks.shown.notifications.at(-1)).toBe('Live inspection is off.')
  await expect(client.call('status', {})).rejects.toMatchObject({ code: 'connection-lost' })
  await vi.waitFor(() => expect(items()).toEqual([`(${TRUST})`, START]))
  pressStaleRenew()
  expect(session.state().expiresAtMs).toBeNull()
  expect(mocks.shown.notifications.at(-1)).toContain('already over')

  chmodSync(profile, 0o777)
  press(START)
  expect(session.state().expiresAtMs).toBeNull()
  expect(mocks.shown.notifications.at(-1)).toContain('AIRI\'s data folder')
})
