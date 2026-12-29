import type { FakeBrowserWindow } from '../../libs/electron/testing/electron-host'

import { capabilitiesForHost } from '@proj-airi/stage-shared/host-capabilities'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { electronFullscreenExit, electronMainWindowEnterFullscreen, electronMainWindowSetFullscreenBounds } from '../../../shared/eventa'
import { FakeBrowserWindow as FakeWindow } from '../../libs/electron/testing/electron-host'
import { RecordedHistory } from '../../services/airi/window-history/recorded-history.test-helper'
import { getCurrentHostCapabilities } from '../../services/electron/host-capabilities'
import { setupMainWindow } from './index'

const mocks = vi.hoisted(() => ({
  handlers: new Map<unknown, (payload?: unknown) => unknown>(),
  finishGlide: () => {},
}))

vi.mock('electron', async () => (await import('../../libs/electron/testing/electron-host')).createElectronHost())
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
vi.mock('std-env', () => ({ isMacOS: false, isLinux: true }))
vi.mock('@ergosphere-it/electron/main', () => ({ activeBundle: { version: '2026.12.0', releaseId: 7 } }))
// Eventa is the IPC boundary. The test calls the handlers as the page does.
vi.mock('@moeru/eventa', async importOriginal => ({
  ...await importOriginal<object>(),
  defineInvokeHandler: (_context: object, definition: unknown, handler: (payload?: unknown) => unknown) => {
    mocks.handlers.set(definition, handler)
    return () => {}
  },
  defineInvoke: () => async () => undefined,
}))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
vi.mock('@proj-airi/electron-screen-capture/main', () => ({ initScreenCaptureForWindow: () => {} }))
vi.mock('../../libs/electron/window-context', () => ({ createWindowContext: () => ({ context: {} }) }))
vi.mock('../../../../resources/icon.png?asset', () => ({ default: 'icon.png' }))
vi.mock('../../libs/electron/persistence', () => ({
  createConfig: () => ({ setup: () => {}, get: () => ({ windows: [{ title: 'AIRI', tag: 'main', x: 100, y: 200, width: 450, height: 600 }] }), update: () => {} }),
}))
vi.mock('../../libs/electron/location', () => ({
  baseUrl: () => 'http://localhost',
  getElectronMainDirname: () => '/main',
  getPreloadPath: () => '/main/preload/index.mjs',
  getRendererRoot: () => '/main/renderer',
  withHashRoute: (_base: string, route: string) => route,
  load: async () => {},
}))
vi.mock('../shared', () => ({ protectPrivilegedWindowNavigation: () => {}, setWindowAlwaysOnTop: () => {}, transparentWindowConfig: () => ({}) }))
vi.mock('./hide-on-close', () => ({ hideOnClose: () => {} }))
vi.mock('./rpc/index.electron', () => ({ setupMainWindowElectronInvokes: async () => {} }))
vi.mock('../settings/rpc/index.electron', () => ({ setupSettingsPageInvokes: () => {} }))

describe('the fullscreen mode in window history', () => {
  const home = { x: 100, y: 200, width: 450, height: 600 }
  const workArea = { x: 0, y: 25, width: 1920, height: 1055 }
  const mode = (enabled: boolean) => ({ property: 'fullscreen', enabled })
  const enter = () => mocks.handlers.get(electronMainWindowEnterFullscreen)!()
  const exit = () => mocks.handlers.get(electronFullscreenExit)!({ reason: 'canary-reason' })
  const setBounds = (payload: object) => mocks.handlers.get(electronMainWindowSetFullscreenBounds)!(payload)

  let history: RecordedHistory
  let window: FakeBrowserWindow

  beforeEach(async () => {
    vi.useFakeTimers()
    Object.assign(getCurrentHostCapabilities(), capabilitiesForHost('windows'))
    window = await setupMainWindow({
      controlsMenuWindow: { prepare: async () => {} },
      inlayWindow: async () => new FakeWindow(),
      chatWindow: { attachFullscreen: () => () => {}, setMainWindowCovered: () => {} },
    } as never) as never
    history = new RecordedHistory()
    history.start()
  })

  afterEach(() => {
    window.close()
    history.observations.stop()
    vi.useRealTimers()
  })

  it('succeeds once the window covers the work area after the steps of the page, and again once it is back', async () => {
    enter()
    vi.advanceTimersByTime(600)
    setBounds({ bounds: { ...workArea, x: home.x, y: home.y } })
    vi.advanceTimersByTime(600)
    const glided = setBounds({ bounds: workArea, duration: 350 })
    expect(history.ends()).toEqual([])
    vi.advanceTimersByTime(350)
    mocks.finishGlide()
    await glided
    exit()

    expect(history.operations().filter(fact => fact.moved === undefined)).toEqual([
      { asked: 1, action: 'fullscreen', target: mode(true) },
      { ended: 1, action: 'fullscreen', outcome: 'succeeded', observed: mode(true), durationMs: 1550 },
      { asked: 2, action: 'fullscreen', target: mode(false) },
      { ended: 2, action: 'fullscreen', outcome: 'succeeded', observed: mode(false), durationMs: 0 },
    ])
    expect(JSON.stringify(history.records())).not.toContain('canary')
  })

  it('times out when the page never brings the window there', () => {
    enter()
    vi.advanceTimersByTime(1000)

    expect(history.ends()).toEqual([{ ended: 1, action: 'fullscreen', outcome: 'timed-out', observed: mode(false), durationMs: 1000 }])
  })

  it('is superseded when the mode ends on the way', () => {
    enter()
    setBounds({ bounds: { ...workArea, x: home.x, y: home.y } })
    void setBounds({ bounds: workArea, duration: 350 })
    exit()
    mocks.finishGlide()

    expect(history.ends()).toMatchObject([
      { ended: 1, outcome: 'superseded' },
      { ended: 2, outcome: 'succeeded', observed: mode(false) },
    ])
  })
})
