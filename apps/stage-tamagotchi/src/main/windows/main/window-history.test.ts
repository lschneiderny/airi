import type { FakeBrowserWindow } from '../../libs/electron/testing/electron-host'
import type { FullscreenPlace } from '../shared/fullscreen'
import type { UiAction } from '../shared/ui-action'

import { capabilitiesForHost } from '@proj-airi/stage-shared/host-capabilities'
import { screen } from 'electron'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { electronFullscreenExit, electronFullscreenSetMode, electronFullscreenSurfaceChanged, electronMainWindowEnterFullscreen, electronMainWindowSetFullscreenBounds } from '../../../shared/eventa'
import { electronHost, FakeBrowserWindow as FakeWindow } from '../../libs/electron/testing/electron-host'
import { electronDisplays, FakeKwin } from '../../services/airi/window-history/fake-kwin.test-helper'
import { afterBusy, RecordedHistory } from '../../services/airi/window-history/recorded-history.test-helper'
import { attachLinuxCoordinates, readWindowRect } from '../../services/electron/coordinates'
import { getCurrentHostCapabilities, reportLinuxDesktop } from '../../services/electron/host-capabilities'
import { followSettings } from '../settings/open-settings'
import { setupMainWindow } from './index'

const mocks = vi.hoisted(() => ({
  handlers: new Map<unknown, (payload?: unknown) => unknown>(),
  drawGlide: () => {},
  finishGlide: () => {},
}))

vi.mock('electron', async () => (await import('../../libs/electron/testing/electron-host')).createElectronHost())
// The Linux bridge reports only on Linux, and these tests simulate it on every runner.
vi.mock('node:process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:process')>()
  return { ...actual, default: { ...actual, platform: 'linux' } }
})
vi.mock('animejs', () => ({
  utils: { round: () => (value: number) => value },
  cubicBezier: () => 'curve',
  /** Draws one frame on the way, and the last one when the test finishes the glide. */
  animate: (state: { x: number, y: number }, options: { x: number, y: number, onBegin?: () => void, onRender: () => void, onComplete: () => void }) => {
    options.onBegin?.()
    state.x += 7
    options.onRender()
    mocks.drawGlide = () => {
      state.x += 7
      options.onRender()
    }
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
vi.mock('../../libs/electron/window-context', () => ({ createWindowContext: () => ({ context: { emit: () => {} } }) }))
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
  const refuse = () => {
    throw new Error('canary-refusal')
  }
  const setBounds = (payload: object) => mocks.handlers.get(electronMainWindowSetFullscreenBounds)!(payload)

  let history: RecordedHistory
  let window: FakeBrowserWindow
  let place: FullscreenPlace
  let openSurface: (surface: 'settings' | 'chat', route?: string, action?: UiAction) => boolean

  beforeEach(async () => {
    vi.useFakeTimers()
    vi.stubEnv('WAYLAND_DISPLAY', 'wayland-0')
    vi.stubEnv('XDG_SESSION_TYPE', 'wayland')
    Object.assign(getCurrentHostCapabilities(), capabilitiesForHost('windows'))
    window = await setupMainWindow({
      controlsMenuWindow: { prepare: async () => {} },
      inlayWindow: async () => new FakeWindow(),
      chatWindow: { attachFullscreen: () => () => {}, setMainWindowCovered: () => {} },
      onFullscreenPlace: (next: FullscreenPlace) => place = next,
      onFullscreenOpener: (open: typeof openSurface) => openSurface = open,
    } as never) as never
    history = new RecordedHistory()
    history.start()
  })

  afterEach(() => {
    // The inlay of each test too, or every later bridge listens to it.
    for (const open of FakeWindow.getAllWindows())
      open.close()
    history.observations.stop()
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  it('succeeds once the window covers the work area after the steps of the page, and again once it is back', async () => {
    enter()
    vi.advanceTimersByTime(600)
    setBounds({ bounds: { ...workArea, x: home.x, y: home.y } })
    vi.advanceTimersByTime(600)
    const glided = setBounds({ bounds: workArea, duration: 350 })
    expect(history.ends()).toEqual([])
    vi.mocked(screen.getAllDisplays).mockClear()
    mocks.drawGlide()
    expect(screen.getAllDisplays).not.toHaveBeenCalled()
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

  // Catches settings that count as open while the window still grows, or while the chat shows in their place.
  it('opens settings only when the page shows them, with the time that the steps of the mode need', async () => {
    const show = (surface: 'settings' | 'chat') => mocks.handlers.get(electronFullscreenSurfaceChanged)!({ surface, mounted: [surface] })
    const outcomes = () => history.records().flatMap(record => record.type === 'action' ? [`${record.outcome} after ${record.durationMs}`] : [])
    const open = () => followSettings({ route: '/settings', asked: { by: window }, shownIn: () => place.settingsShownIn(), open: action => void openSurface('settings', '/settings', action) })
    await mocks.handlers.get(electronFullscreenSetMode)!({ mode: 'single-window' })
    await open()
    window.webContents.getURL.mockReturnValue('http://localhost/index.html#/settings')
    history.observations.receivePageReport(window as never, { sequence: 1, type: 'navigation', destination: 'settings', outcome: 'succeeded' })
    enter()
    vi.advanceTimersByTime(900)
    void setBounds({ bounds: workArea, duration: 350 })
    vi.advanceTimersByTime(900)
    expect(outcomes()).toEqual([])
    show('settings')
    expect(outcomes()).toEqual(['succeeded after 1800'])

    show('chat')
    await open()
    vi.advanceTimersByTime(1000)
    await open()
    exit()
    expect(outcomes().slice(1)).toEqual(['timed-out after 1000', 'cancelled after 0'])

    // The page ends the mode the same way after a step into it that the host refused, and that is no cancellation.
    await open()
    enter()
    vi.advanceTimersByTime(200)
    window.setBounds.mockImplementationOnce(refuse)
    expect(() => setBounds({ bounds: workArea })).toThrow('canary-refusal')
    mocks.handlers.get(electronFullscreenExit)!({ reason: 'opening failed: canary-refusal', openingFailed: true })
    expect(outcomes().slice(3)).toEqual(['failed after 200'])
    expect(JSON.stringify(history.records())).not.toContain('canary')
  })

  it('begins the way out before the first step back, and ends it only with the mode', () => {
    enter()
    setBounds({ bounds: workArea })
    vi.advanceTimersByTime(600)
    const before = history.operations().length

    void setBounds({ bounds: { ...workArea, x: home.x, y: home.y }, duration: 400, closing: true })
    expect(history.operations().slice(before)).toEqual([{ asked: 2, action: 'fullscreen', target: mode(false) }])
    vi.advanceTimersByTime(200)
    mocks.finishGlide()
    vi.advanceTimersByTime(900)
    setBounds({ bounds: home, closing: true })
    vi.advanceTimersByTime(300)
    expect(history.ends()).toHaveLength(1)
    exit()

    expect(history.operations().slice(before + 1)).toEqual([
      { moved: 2, outcome: 'succeeded', to: { x: home.x, y: home.y } },
      { moved: 2, outcome: 'succeeded', to: { x: home.x, y: home.y } },
      { ended: 2, action: 'fullscreen', outcome: 'succeeded', observed: mode(false), durationMs: 1400 },
    ])
    expect(window.bounds).toEqual(home)
  })

  it.each([
    { refused: 'a frame of the glide back', fail: () => {
      void setBounds({ bounds: { ...workArea, x: home.x, y: home.y }, duration: 400, closing: true })
      window.setBounds.mockImplementationOnce(refuse)
      expect(mocks.drawGlide).toThrow('canary-refusal')
      mocks.finishGlide()
      setBounds({ bounds: home, closing: true })
    } },
    { refused: 'the final size', fail: () => {
      window.setBounds.mockImplementationOnce(refuse)
      expect(() => setBounds({ bounds: home, closing: true })).toThrow('canary-refusal')
    } },
    { refused: 'the restore', fail: () => {
      setBounds({ bounds: home, closing: true })
      window.setBounds.mockImplementationOnce(refuse)
      expect(exit).toThrow('canary-refusal')
    } },
  ])('fails once when the host refuses $refused, also when a later step brings the window back', ({ fail }) => {
    enter()
    setBounds({ bounds: workArea })

    fail()
    exit()

    expect(window.bounds).toEqual(home)
    expect(history.ends()).toMatchObject([
      { ended: 1, outcome: 'succeeded', observed: mode(true) },
      { ended: 2, outcome: 'failed' },
    ])
    expect(JSON.stringify(history.records())).not.toContain('canary')
  })

  it('fails when the host refuses a frame of the glide in, though the glide ends in place', () => {
    enter()
    void setBounds({ bounds: workArea, duration: 350 })
    window.setBounds.mockImplementationOnce(refuse)
    expect(mocks.drawGlide).toThrow('canary-refusal')
    mocks.finishGlide()

    expect(window.bounds).toEqual(workArea)
    expect(history.ends()).toMatchObject([{ ended: 1, outcome: 'failed' }])
  })

  it('times out when the page never brings the window there', () => {
    enter()
    vi.advanceTimersByTime(1000)

    expect(history.ends()).toEqual([{ ended: 1, action: 'fullscreen', outcome: 'timed-out', observed: mode(false), durationMs: 1000 }])
  })

  it('gets no more time from a step that comes after the time was up, before the timer of a busy process runs', async () => {
    enter()
    await afterBusy(1001, () => setBounds({ bounds: workArea }))

    expect(history.ends()).toEqual([{ ended: 1, action: 'fullscreen', outcome: 'timed-out', observed: mode(false), durationMs: 1001 }])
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

  it('compares with the work area that the display has now', () => {
    enter()
    const [display] = electronHost().displays
    const moved = { x: 0, y: 0, width: 1920, height: 1040 }
    electronHost().displays.splice(0, 1, { ...display!, workArea: moved })
    onTestFinished(() => void electronHost().displays.splice(0, 1, display!))
    setBounds({ bounds: workArea })
    expect(history.ends()).toEqual([])
    setBounds({ bounds: moved })

    expect(history.ends()).toMatchObject([{ ended: 1, outcome: 'succeeded', observed: mode(true) }])
  })

  it('reads no display while nothing is recorded', () => {
    history.observations.stop()
    vi.mocked(screen.getAllDisplays).mockClear()

    enter()
    setBounds({ bounds: workArea })
    setBounds({ bounds: home, closing: true })
    exit()

    expect(screen.getAllDisplays).not.toHaveBeenCalled()
    expect(window.bounds).toEqual(home)
  })

  it('is unverifiable while nobody vouches for the displays, also when the place of the window is known', () => {
    const { signals } = getCurrentHostCapabilities()
    Object.assign(getCurrentHostCapabilities(), { signals: { ...signals, displayOrigins: capabilitiesForHost('linux-wayland').signals.displayOrigins } })
    enter()
    setBounds({ bounds: workArea })
    vi.advanceTimersByTime(1000)

    expect(history.ends()).toEqual([{ ended: 1, action: 'fullscreen', outcome: 'unverifiable', observed: 'unavailable', durationMs: 1000 }])
  })

  describe('where KWin places the window', () => {
    /** Where KWin shows the window. Electron believes it is at `home`. */
    const place = { x: 300, y: 700, width: home.width, height: home.height }
    const output = { x: 0, y: 500, width: 1920, height: 1080 }

    let kwin: FakeKwin
    let id: string
    let detach: () => void

    beforeEach(async () => {
      electronHost().displays.splice(0, Infinity, ...electronDisplays as never[])
      reportLinuxDesktop({ backend: 'kwin', bridge: 'ready', geometryVerified: false })
      kwin = new FakeKwin()
      window.show()
      // KWin knows nothing of the inlay here.
      for (const other of electronHost().windows.filter(open => open !== window))
        other.hide()
      id = kwin.adopt(window, place)
      detach = attachLinuxCoordinates(kwin)
      await vi.advanceTimersByTimeAsync(0)
      expect(readWindowRect(window)).toEqual(place)
    })

    afterEach(() => {
      detach()
    })

    it('succeeds when the window covers a whole display, and again when it is back where KWin showed it', () => {
      enter()
      setBounds({ bounds: { ...electronDisplays[0]!.bounds } })
      kwin.change(id, output)
      exit()
      kwin.change(id, place)

      expect(history.ends()).toMatchObject([
        { ended: 1, outcome: 'succeeded', observed: mode(true) },
        { ended: 2, outcome: 'succeeded', observed: mode(false) },
      ])
    })

    it('is not confirmed by the KWin window that a hide ended, neither on the way in nor on the way out', () => {
      enter()
      setBounds({ bounds: { ...electronDisplays[0]!.bounds } })
      window.hide()
      kwin.unmap(window)
      kwin.change(id, output)
      vi.advanceTimersByTime(1000)
      exit()
      kwin.change(id, place)
      vi.advanceTimersByTime(1000)

      expect(history.ends()).toMatchObject([
        { ended: 1, outcome: 'unverifiable', observed: 'unavailable' },
        { ended: 2, outcome: 'unverifiable', observed: 'unavailable' },
      ])
    })

    it('does not know the place before the mode from a KWin window that a hide ended', async () => {
      window.hide()
      kwin.unmap(window)
      enter()
      setBounds({ bounds: { ...electronDisplays[0]!.bounds } })
      window.show()
      id = kwin.adopt(window, output)
      await vi.advanceTimersByTimeAsync(0)
      exit()
      kwin.change(id, place)
      vi.advanceTimersByTime(1000)

      expect(history.ends()).toMatchObject([
        { ended: 1, outcome: 'succeeded', observed: mode(true) },
        { ended: 2, outcome: 'unverifiable', observed: 'unavailable' },
      ])
    })

    it('is not back before KWin showed where the way in went', () => {
      enter()
      setBounds({ bounds: { ...electronDisplays[0]!.bounds } })
      exit()
      expect(history.ends()).toMatchObject([{ ended: 1, outcome: 'superseded' }])
      kwin.change(id, output)
      kwin.change(id, place)

      expect(history.ends().slice(1)).toMatchObject([{ ended: 2, outcome: 'succeeded', observed: mode(false) }])
    })

    it('is cancelled on the way out when a reloaded page takes the mode up again, and still knows the old place', () => {
      enter()
      setBounds({ bounds: { ...electronDisplays[0]!.bounds } })
      kwin.change(id, output)
      void setBounds({ bounds: { ...workArea, x: home.x, y: home.y }, duration: 400, closing: true })
      setBounds({ bounds: { ...electronDisplays[0]!.bounds } })
      exit()
      kwin.change(id, place)

      expect(history.ends()).toMatchObject([
        { ended: 1, outcome: 'succeeded', observed: mode(true) },
        { ended: 2, outcome: 'cancelled' },
        { ended: 3, outcome: 'succeeded', observed: mode(false) },
      ])
    })

    it('does not take the work area and the home that Electron claims', () => {
      enter()
      setBounds({ bounds: workArea })
      kwin.change(id, workArea)
      vi.advanceTimersByTime(1000)
      exit()
      kwin.change(id, home)
      vi.advanceTimersByTime(1000)

      expect(history.ends()).toMatchObject([
        { ended: 1, outcome: 'unverifiable', observed: 'unavailable' },
        { ended: 2, outcome: 'unverifiable', observed: 'unavailable' },
      ])
    })

    it.each([
      { began: 'before the recording', prepare: () => history.observations.stop(), interrupt: () => history.start() },
      { began: 'in an earlier recording', prepare: () => {}, interrupt: () => {
        history.observations.stop()
        history.start()
      } },
      { began: 'before a clear', prepare: () => {}, interrupt: () => history.observations.cutMovements() },
    ])('does not know the old place of a mode that began $began', ({ prepare, interrupt }) => {
      prepare()
      enter()
      setBounds({ bounds: { ...electronDisplays[0]!.bounds } })
      kwin.change(id, output)
      interrupt()
      const before = history.ends().length
      exit()
      kwin.change(id, place)
      vi.advanceTimersByTime(1000)

      expect(history.ends().slice(before)).toMatchObject([{ outcome: 'unverifiable', observed: 'unavailable' }])
      // AIRI itself brings the window back as always.
      expect(window.setBounds).toHaveBeenLastCalledWith(home)
    })

    it('does not know the old place again after the displays were rearranged', () => {
      enter()
      kwin.rearrange([{ ...output, y: 0 }, { x: 1920, y: 0, width: 1280, height: 720 }])
      exit()
      vi.advanceTimersByTime(1000)

      expect(history.ends()).toMatchObject([
        { ended: 1, outcome: 'superseded' },
        { ended: 2, outcome: 'unverifiable', observed: 'unavailable' },
      ])
    })
  })
})
