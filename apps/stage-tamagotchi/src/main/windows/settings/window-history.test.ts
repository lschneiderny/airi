import type { Destination } from '../../../shared/window-history/recording'

import { capabilitiesForHost } from '@proj-airi/stage-shared/host-capabilities'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { electronHost, FakeBrowserWindow } from '../../libs/electron/testing/electron-host'
import { createWindowContext } from '../../libs/electron/window-context'
import { afterBusy, RecordedHistory } from '../../services/airi/window-history/recorded-history.test-helper'
import { getCurrentHostCapabilities } from '../../services/electron/host-capabilities'
import { registerWindowRole } from '../shared/identity'
import { setupSettingsWindowReusableFunc } from './index'
import { followSettings } from './open-settings'

const loading = vi.hoisted(() => ({ load: async (): Promise<void> => {} }))
vi.mock('electron', async () => (await import('../../libs/electron/testing/electron-host')).createElectronHost())
vi.mock('@ergosphere-it/electron/main', () => ({ activeBundle: { version: '2026.12.0', releaseId: 7 } }))
vi.mock('@proj-airi/electron-screen-capture/main', () => ({ initScreenCaptureForWindow: () => {} }))
vi.mock('../../../../resources/icon.png?asset', () => ({ default: 'icon.png' }))
vi.mock('../../libs/electron/location', () => ({
  baseUrl: () => 'http://localhost',
  getPreloadPath: () => '/main/preload/index.mjs',
  getRendererRoot: () => '/main/renderer',
  withHashRoute: (_base: string, route: string) => route,
  load: () => loading.load(),
}))
vi.mock('../stage', () => ({ setupWindowStageInvokes: () => {} }))
vi.mock('./rpc/index.electron', () => ({ setupSettingsWindowInvokes: async ({ settingsWindow }: { settingsWindow: never }) => createWindowContext(settingsWindow).context }))

const CARD = '/settings/airi-card/canary%3A7f3a'

let history: RecordedHistory
let main: FakeBrowserWindow
let settings: ReturnType<typeof setupSettingsWindowReusableFunc>
let sequence: number

beforeEach(() => {
  vi.useFakeTimers()
  loading.load = async () => {}
  sequence = 0
  Object.assign(getCurrentHostCapabilities(), capabilitiesForHost('windows'))
  main = new FakeBrowserWindow()
  registerWindowRole(main, 'main')
  settings = setupSettingsWindowReusableFunc({ stage: {} } as never)
  history = new RecordedHistory()
  history.start()
})

afterEach(() => {
  history.observations.stop()
  for (const window of FakeBrowserWindow.getAllWindows())
    window.close()
  vi.useRealTimers()
})

/** Presses a control of the main window that opens settings. */
function press(route?: string, by: FakeBrowserWindow | null = main) {
  return followSettings({ route, asked: { by }, shownIn: () => settings.getOpenWindow(), open: action => settings.openWindow(route, action) })
}

/** The settings page arrives at `route`, as Electron and the page itself report it. */
function arrive(route: string, destination: Destination = 'settings') {
  const window = electronHost().lastWindow()
  window.webContents.getURL.mockReturnValue(`http://localhost/index.html?synced-leader=false#${route}`)
  window.webContents.emit('did-navigate-in-page')
  sequence += 1
  history.observations.receivePageReport(window as never, { sequence, type: 'navigation', destination, outcome: 'succeeded' })
}

function actions() {
  const recorded = history.records()
  expect(JSON.stringify(recorded)).not.toContain('canary')
  return recorded.flatMap(record => record.type === 'action' ? [{ by: record.window?.role ?? null, action: record.action, outcome: record.outcome, durationMs: record.durationMs }] : [])
}

const opened = { by: 'main', action: 'open-settings', outcome: 'succeeded' }

// Catches a success that only says that AIRI asked: before the window shows, before its page is there, or on another page.
it('succeeds once the settings window shows the page that the user asked for', async () => {
  await press(CARD)
  vi.advanceTimersByTime(300)
  arrive('/settings')
  expect(actions()).toEqual([])
  vi.advanceTimersByTime(100)
  arrive('/settings/airi-card/canary:7f3a')
  expect(actions()).toEqual([{ ...opened, durationMs: 400 }])

  await press('/settings/system/developer', null)
  arrive('/settings/system/developer', 'developers')
  await press()
  expect(actions().slice(1)).toEqual([{ ...opened, by: null, durationMs: 0 }, { ...opened, durationMs: 0 }])
})

// Catches a page that refuses to leave, such as one with unsaved changes, and counts as open settings all the same.
it('times out on another page, and does not vouch for a page that never reported or came too late', async () => {
  await press()
  vi.advanceTimersByTime(1000)
  arrive('/settings')
  await press('/settings/models')
  vi.advanceTimersByTime(1000)
  await press('/settings/models')
  await afterBusy(1500, () => arrive('/settings/models'))

  expect(actions()).toEqual([
    { ...opened, outcome: 'unverifiable', durationMs: 1000 },
    { ...opened, outcome: 'timed-out', durationMs: 1000 },
    { ...opened, outcome: 'unverifiable', durationMs: 1500 },
  ])
})

// Catches a time limit that runs while the window still loads, and an outcome that hides who ended it.
it('waits for the window to load, and tells a newer request, a closed window, a stop and an error apart', async () => {
  const load = Promise.withResolvers<void>()
  loading.load = () => load.promise
  const first = press()
  await vi.advanceTimersByTimeAsync(5000)
  const second = press('/settings/models')
  load.resolve()
  await Promise.all([first, second])
  electronHost().lastWindow().close()
  await press()
  history.observations.cutMovements()
  vi.advanceTimersByTime(5000)
  expect(actions()).toEqual([
    { ...opened, outcome: 'superseded', durationMs: 5000 },
    { ...opened, outcome: 'cancelled', durationMs: 0 },
    { ...opened, outcome: 'cancelled', durationMs: 0 },
  ])

  electronHost().lastWindow().close()
  loading.load = async () => {
    throw new Error('canary-error')
  }
  await expect(press()).rejects.toThrow('canary-error')
  expect(actions().at(-1)).toEqual({ ...opened, outcome: 'failed', durationMs: 0 })
})

// Catches a payload of a page that ends the request under way, opens a window, or throws later while main reads the page.
it.each([[7], [null], [{ path: 'canary' }]])('refuses the route %j before it asks anything of a window', async (route) => {
  await press('/settings/models')
  const window = electronHost().lastWindow()
  window.show.mockClear()
  await expect(press(route as never)).rejects.toThrow('The settings route is not a string')
  expect(window.show).not.toHaveBeenCalled()
  expect(actions()).toEqual([])

  arrive('/settings/models')
  expect(actions()).toEqual([{ ...opened, durationMs: 0 }])
})

// Catches a reading that throws in a window event or in the timer, where nothing handles it.
it.each([
  ['has no address', (window: FakeBrowserWindow) => window.webContents.getURL.mockReturnValue('')],
  ['has an address that is none', (window: FakeBrowserWindow) => window.webContents.getURL.mockReturnValue('canary')],
  ['is gone', (window: FakeBrowserWindow) => {
    window.webContents.isDestroyed.mockReturnValue(true)
    window.webContents.getURL.mockImplementation(() => {
      throw new TypeError('Object has been destroyed')
    })
  }],
  ['Electron no longer gives', (window: FakeBrowserWindow) => vi.spyOn(window, 'webContents', 'get').mockReturnValue(null as never)],
])('does not vouch for a page that %s', async (_, lose) => {
  await press('/settings/models')
  const window = electronHost().lastWindow()
  history.observations.receivePageReport(window as never, { sequence: 1, type: 'navigation', destination: 'settings', outcome: 'succeeded' })
  lose(window)
  window.emit('show')
  vi.advanceTimersByTime(1000)
  expect(actions()).toEqual([{ ...opened, outcome: 'unverifiable', durationMs: 1000 }])
})
