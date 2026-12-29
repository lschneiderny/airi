import type { MenuItemConstructorOptions } from 'electron'

import { capabilitiesForHost } from '@proj-airi/stage-shared/host-capabilities'
import { afterEach, expect, it, vi } from 'vitest'

import { emitAppBeforeQuit } from '../libs/bootkit/lifecycle'
import { FakeBrowserWindow } from '../libs/electron/testing/electron-host'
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
vi.mock('../libs/electron/window-context', () => ({ createAppContext: () => ({ context: {} }) }))
vi.mock('@moeru/eventa', async original => ({
  ...await original<typeof import('@moeru/eventa')>(),
  defineInvokeHandler: () => () => {},
}))
vi.mock('../windows/shared/app-icon', () => ({ AppIconVisibility: class { hidden = false } }))
vi.mock('../windows/shared/window', () => ({ toggleWindowShow: () => {} }))

const history = new RecordedHistory()

afterEach(async () => {
  history.observations.stop()
  await emitAppBeforeQuit()
  vi.useRealTimers()
})

/** Presses an item of a submenu that the tray built last. */
function press(submenu: string, item: string) {
  const items = mocks.menu.find(({ label }) => label === submenu)?.submenu
  const click = Array.isArray(items) ? items.find(({ label }) => label === item)?.click : undefined
  if (!click)
    throw new Error(`The tray has no ${submenu} > ${item}`)
  click({} as never, {} as never, {} as never)
}

it('records an alignment as one layout until the last frame, and a size that cuts it as the next one', async () => {
  vi.useFakeTimers()
  Object.assign(getCurrentHostCapabilities(), capabilitiesForHost('windows'))
  const window = Object.assign(new FakeBrowserWindow({ x: 500, y: 300, width: 450, height: 600 }), { setResizable: () => {} })
  registerWindowRole(window, 'main')
  setupTray({
    mainWindow: window,
    captionWindow: { isVisible: () => false, getIsFollowingWindow: () => true, onVisibilityChanged: () => () => {} },
    i18n: { t: (key: string) => key.split('.').at(-1), locale: () => 'en' },
  } as never)
  await vi.advanceTimersByTimeAsync(50)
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
})
