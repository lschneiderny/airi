import type { ElectronMainContextExtensions, ElectronMainEmitOptions } from '@moeru/eventa/adapters/electron/main'
import type { MenuItemConstructorOptions } from 'electron'

import { rm } from 'node:fs/promises'

import { createContext, defineInvoke } from '@moeru/eventa'
import { capabilitiesForHost } from '@proj-airi/stage-shared/host-capabilities'
import { app } from 'electron'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'

import { windowHistorySetEnabled } from '../../shared/eventa'
import { createWindowHistoryConfig } from '../configs/window-history'
import { runCommand, temporaryDirectory } from '../diagnostics/command.test-helper'
import { emitAppBeforeQuit } from '../libs/bootkit/lifecycle'
import { FakeBrowserWindow } from '../libs/electron/testing/electron-host'
import { setupWindowHistory } from '../services/airi/window-history'
import { RecordedHistory } from '../services/airi/window-history/recorded-history.test-helper'
import { getCurrentHostCapabilities } from '../services/electron/host-capabilities'
import { registerWindowRole } from '../windows/shared/identity'
import { setupTray } from './index'

const mocks = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  const image = { resize: () => image, setTemplateImage: () => {} }
  class Tray extends EventEmitter {
    setContextMenu = () => {}
    setToolTip = () => {}
    destroy = () => {}
  }
  return { image, Tray, menu: [] as MenuItemConstructorOptions[], finishGlide: () => {} }
})
vi.mock('electron', async () => ({
  ...(await import('../libs/electron/testing/electron-host')).createElectronHost({
    displays: [{ bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 25, width: 1440, height: 801 } }],
  }),
  Menu: { buildFromTemplate: (menu: MenuItemConstructorOptions[]) => mocks.menu = menu },
  Tray: mocks.Tray,
  nativeImage: { createFromPath: () => mocks.image },
}))
vi.mock('animejs', () => ({
  utils: { round: () => (value: number) => value },
  cubicBezier: () => 'curve',
  /** Draws one frame on the way, and the last one when the test finishes the glide. */
  animate: (state: { x: number, y: number }, options: { x: number, y: number, onBegin?: () => void, onRender: () => void, onComplete: () => void }) => {
    options.onBegin?.()
    state.x += 7
    options.onRender()
    const finish = () => {
      Object.assign(state, { x: options.x, y: options.y })
      options.onRender()
      options.onComplete()
    }
    mocks.finishGlide = finish
    return { pause: () => mocks.finishGlide = () => {} }
  },
}))
vi.mock('std-env', () => ({ isMacOS: false }))
vi.mock('@ergosphere-it/electron/main', () => ({ activeBundle: { version: '2026.12.0', releaseId: 7 } }))
vi.mock('../../../resources/icon.png?asset', () => ({ default: 'icon.png' }))
vi.mock('../../../resources/tray-icon-macos.png?asset', () => ({ default: 'tray.png' }))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
vi.mock('../libs/electron/window-context', () => ({ createAppContext: () => ({ context: createContext() }) }))
vi.mock('../windows/shared/app-icon', () => ({ AppIconVisibility: class { hidden = false } }))
vi.mock('../windows/shared/window', () => ({ toggleWindowShow: () => {} }))

const history = new RecordedHistory()
const openSettings = vi.fn()
let window: FakeBrowserWindow

// AIRI sets the tray up once, so the tests share it.
beforeAll(async () => {
  vi.useFakeTimers()
  Object.assign(getCurrentHostCapabilities(), capabilitiesForHost('windows'))
  window = Object.assign(new FakeBrowserWindow({ x: 500, y: 300, width: 450, height: 600 }), { setResizable: () => {} })
  registerWindowRole(window, 'main')
  setupTray({
    liveInspection: { state: () => ({ expiresAtMs: null, ended: null, lockDetection: 'available', captureWindows: [], captureRequest: null }), onChange: () => () => {} },
    i18n: { t: (key: string) => key.split('.').at(-1), locale: () => 'en' },
  } as never).attachWindows({
    mainWindow: window,
    settingsWindow: { openWindow: openSettings },
    captionWindow: { isVisible: () => false, getIsFollowingWindow: () => true, onVisibilityChanged: () => () => {} },
  } as never)
  await vi.advanceTimersByTimeAsync(50)
})

afterEach(() => {
  history.observations.stop()
  vi.useRealTimers()
})

afterAll(() => emitAppBeforeQuit())

/** Presses an item of a submenu that the tray built last. */
function press(submenu: string, item: string) {
  const items = mocks.menu.find(({ label }) => label === submenu)?.submenu
  const click = Array.isArray(items) ? items.find(({ label }) => label === item)?.click : undefined
  if (!click)
    throw new Error(`The tray has no ${submenu} > ${item}`)
  click({} as never, {} as never, {} as never)
}

/** What the user asked the tray for, with the layout operation that each one names. */
function actions() {
  const numbers = history.records().flatMap(record => record.type === 'operation-requested' ? [record.operation] : [])
  return history.records().flatMap(record => record.type === 'action'
    ? [{ by: record.window, action: record.action, outcome: record.outcome, durationMs: record.durationMs, operation: record.operation && numbers.indexOf(record.operation) + 1 }]
    : [])
}

it('records an alignment as one layout until the last frame, and a size that cuts it as the next one', () => {
  history.start()

  press('align_to', 'top_left')
  vi.advanceTimersByTime(350)
  mocks.finishGlide()
  const corner = { property: 'bounds', x: 0, y: 25, width: 450, height: 600 }
  expect(history.operations()).toEqual([
    { asked: 1, action: 'tray-layout', target: corner },
    // The mocked glide rests for longer than the quiet time between its two frames.
    { moved: 1, outcome: 'succeeded', to: { x: 507, y: 300 } },
    { ended: 1, action: 'tray-layout', outcome: 'succeeded', observed: corner, durationMs: 350 },
    { moved: 1, outcome: 'succeeded', to: { x: 0, y: 25 } },
  ])

  press('align_to', 'bottom_right')
  press('adjust_sizes', 'full_screen')
  expect(history.ends().slice(1)).toEqual([
    { ended: 2, action: 'tray-layout', outcome: 'superseded', observed: { ...corner, x: 7 }, durationMs: 0 },
    { ended: 3, action: 'tray-layout', outcome: 'succeeded', observed: { property: 'bounds', x: 0, y: 25, width: 1440, height: 801 }, durationMs: 0 },
  ])

  const layout = { by: null, action: 'apply-window-layout' }
  expect(actions()).toEqual([
    { ...layout, outcome: 'succeeded', durationMs: 350, operation: 1 },
    { ...layout, outcome: 'superseded', durationMs: 0, operation: 2 },
    { ...layout, outcome: 'succeeded', durationMs: 0, operation: 3 },
  ])

  // A window whose page crashed takes no layout, so there is no operation, and each press still leaves one record.
  window.webContents.isCrashed.mockReturnValue(true)
  const before = history.operations().length
  const asks = [window.setBounds, window.setSize, window.setPosition, window.show]
  for (const ask of asks)
    ask.mockClear()
  press('align_to', 'center')
  press('adjust_sizes', 'full_screen')
  mocks.finishGlide()
  const cancelled = { ...layout, outcome: 'cancelled', durationMs: 0, operation: null }
  expect(actions().slice(3)).toEqual([cancelled, cancelled])
  expect(history.operations()).toHaveLength(before)
  for (const ask of asks)
    expect(ask).not.toHaveBeenCalled()

  mocks.menu.find(({ label }) => label === 'settings')?.click?.({} as never, {} as never, {} as never)
  expect(openSettings).toHaveBeenCalledExactlyOnceWith('/settings', { by: null })
})

// Catches a layout that the recorder or the first reader of format 1 refuses.
it('writes the layout of a tray item to a history that the command reads', async () => {
  const profile = await temporaryDirectory()
  vi.mocked(app.getPath).mockReturnValue(profile)
  window.webContents.isCrashed.mockReturnValue(false)
  const context = createContext<ElectronMainContextExtensions, ElectronMainEmitOptions>()
  const service = setupWindowHistory({ context, config: createWindowHistoryConfig(), stageMode: 'window', settingsShownIn: () => undefined, beforeErase: () => {} })
  try {
    service.restore()
    const setEnabled = defineInvoke(context, windowHistorySetEnabled)
    press('adjust_sizes', 'half_height')
    await setEnabled({ enabled: true })
    press('adjust_sizes', 'full_screen')
    await setEnabled({ enabled: false })

    const { stdout } = await runCommand(['history', '--profile', profile], { nowMs: Date.now() })
    expect(stdout.match(/tray apply-window-layout .*/g)).toEqual([expect.stringMatching(/^tray apply-window-layout succeeded after \d+ ms.*operation 1/)])
  }
  finally {
    await service.shutdown()
    await rm(profile, { recursive: true, force: true })
  }
})
