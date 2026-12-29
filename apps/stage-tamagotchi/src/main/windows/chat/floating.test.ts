import type { Rectangle } from 'electron'

import type { ChatAnchor } from './anchor'

import { capabilitiesForHost } from '@proj-airi/stage-shared/host-capabilities'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { electronChatFloatingContentHidden, electronChatFloatingMoveEnd, electronChatFloatingMoveTo, electronChatFloatingResizeBy } from '../../../shared/eventa'
import { electronHost, FakeBrowserWindow } from '../../libs/electron/testing/electron-host'
import { electronDisplays, FakeKwin } from '../../services/airi/window-history/fake-kwin.test-helper'
import { RecordedHistory } from '../../services/airi/window-history/recorded-history.test-helper'
import { attachLinuxCoordinates, onCompositorWindowRect, placeOwnWindow, placesThroughKWin, readHeldPoint, readRendererWindowBounds, readWindowRect, requestKeepAbove } from '../../services/electron/coordinates'
import { getCurrentHostCapabilities } from '../../services/electron/host-capabilities'
import { registerWindowRole } from '../shared/identity'
import { onWindowMovement } from '../shared/window-movement'
import { createCharacterAnchor, createMainWindowAnchor } from './anchor'
import { chatAttentionTargetOf } from './attention-target'
import { setupFloatingChatWindow } from './floating'

const mocks = vi.hoisted(() => {
  const handlers = new Map<unknown, (payload?: unknown) => unknown>()
  /** Glides that have started and not finished. A test ends them with `finishGlides`. */
  const glides = new Set<() => void>()
  return { load: async (): Promise<void> => {}, handlers, glides, workArea: { x: 0, y: 25, width: 1440, height: 801 } }
})

vi.mock('electron', async () => (await import('../../libs/electron/testing/electron-host')).createElectronHost({
  switches: { 'ozone-platform': 'x11', 'ozone-platform-hint': 'x11' },
  displays: [{ bounds: mocks.workArea, workArea: mocks.workArea }],
}))
vi.mock('std-env', () => ({ isMacOS: false }))
vi.mock('animejs', () => ({
  animate: (target: Record<string, number>, options: Record<string, unknown> & { onComplete?: () => void }) => {
    const finish = () => {
      mocks.glides.delete(finish)
      target.x = options.x as number
      target.y = options.y as number
      options.onComplete?.()
    }
    mocks.glides.add(finish)
    return { pause: () => mocks.glides.delete(finish) }
  },
}))
vi.mock('../../../../resources/icon.png?asset', () => ({ default: 'icon.png' }))
vi.mock('@moeru/eventa', async importOriginal => ({
  ...await importOriginal<object>(),
  defineInvokeHandler: (_context: object, definition: unknown, handler: (payload?: unknown) => unknown) => {
    mocks.handlers.set(definition, handler)
  },
}))
vi.mock('@ergosphere-it/electron/main', () => ({ activeBundle: { version: '2026.12.0', releaseId: 7 } }))
vi.mock('../../libs/electron/window-context', () => ({ createWindowContext: () => ({ context: { emit: () => {} } }) }))
vi.mock('../../libs/electron/location', () => ({
  baseUrl: () => 'http://localhost',
  getElectronMainDirname: () => '/main',
  getPreloadPath: () => '/main/preload/index.mjs',
  getRendererRoot: () => '/main/renderer',
  withHashRoute: (_base: string, route: string) => route,
  load: () => mocks.load(),
}))
vi.mock('../shared/window', async importOriginal => ({
  resizeBoundsByDelta: (await importOriginal<typeof import('../shared/window')>()).resizeBoundsByDelta,
  protectPrivilegedWindowNavigation: () => {},
  transparentWindowConfig: () => ({}),
}))
vi.mock('../shared/app-icon', () => ({ showWindowOnAllWorkspaces: () => {} }))
vi.mock('../../services/electron/coordinates', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/electron/coordinates')>()
  return {
    ...actual,
    placeOwnWindow: vi.fn(actual.placeOwnWindow),
    placesThroughKWin: vi.fn(actual.placesThroughKWin),
    readHeldPoint: vi.fn(actual.readHeldPoint),
    readWindowRect: vi.fn(actual.readWindowRect),
    requestKeepAbove: vi.fn(),
    onCompositorWindowRect: vi.fn(() => () => {}),
    readRendererWindowBounds: vi.fn((window: { getBounds: () => Rectangle }) => window.getBounds()),
  }
})

/** A saved chat size at the minimum width, so the chat opens at this size. */
const chatSize = { width: 440, height: 560 }
const characterSize = { width: 156, height: 558 }

/** An anchor that a test moves by hand, as the stage publishes a new home. */
function createManualAnchor(initial: Rectangle | null) {
  let rect = initial
  const listeners = new Set<() => void>()
  const anchor: ChatAnchor = {
    getRect: () => rect && { ...rect },
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    nativeChild: false,
  }
  return {
    anchor,
    listenerCount: () => listeners.size,
    moveTo(next: Rectangle | null) {
      rect = next
      for (const listener of [...listeners])
        listener()
    },
  }
}

/** Ends every glide that has started, as if its animation had run to the end. */
function finishGlides() {
  for (const finish of [...mocks.glides])
    finish()
}

/** A character home rectangle standing on the work-area floor, left edge at `x`. */
function homeAt(x: number): Rectangle {
  return { x, y: mocks.workArea.y + mocks.workArea.height - 8 - characterSize.height, ...characterSize }
}

/** Chats that a test set up, closed after it so no debounced follow outlives the test. */
const opened: { close: () => void }[] = []

function setup(anchor: () => ChatAnchor | undefined) {
  const onWindowChange = vi.fn()
  const floating = setupFloatingChatWindow({
    getMainWindow: () => new FakeBrowserWindow() as never,
    getAnchor: anchor,
    getPlacement: () => 'attached',
    getDanmaku: () => false,
    getPinned: () => true,
    getBounds: () => chatSize,
    saveBounds: () => {},
    savePlacement: () => {},
    setupChatInvokes: async () => {},
    onFoldedChange: () => {},
    onMagnetChange: () => {},
    onWindowChange,
  })
  opened.push(floating)
  return { floating, onWindowChange }
}

describe('floating chat attached to an anchor', () => {
  beforeEach(() => {
    mocks.handlers.clear()
    vi.mocked(requestKeepAbove).mockClear()
    Object.assign(getCurrentHostCapabilities(), capabilitiesForHost('windows'))
  })

  afterEach(() => {
    for (const floating of opened.splice(0))
      floating.close()
    mocks.glides.clear()
  })

  it.each(['attached', 'free'] as const)('routes %s chat pinning through the compositor while keeping the default Electron level', async (placement) => {
    const main = new FakeBrowserWindow()
    main.isAlwaysOnTop.mockReturnValue(placement !== 'free')
    const floating = setupFloatingChatWindow({
      getMainWindow: () => main as never,
      getAnchor: () => createManualAnchor(homeAt(800)).anchor,
      getPlacement: () => placement,
      getDanmaku: () => false,
      getPinned: () => true,
      getBounds: () => chatSize,
      saveBounds: () => {},
      savePlacement: () => {},
      setupChatInvokes: async () => {},
      onFoldedChange: () => {},
      onMagnetChange: () => {},
      onWindowChange: () => {},
    })
    await floating.open()
    const target = floating.getOpenWindow()
    expect(requestKeepAbove).toHaveBeenLastCalledWith(target, true, expect.anything())
    expect(target?.setAlwaysOnTop).toHaveBeenLastCalledWith(true)

    if (placement !== 'free') {
      main.emit('always-on-top-changed', {}, false)
      expect(requestKeepAbove).toHaveBeenLastCalledWith(target, false, expect.anything())
      expect(target?.setAlwaysOnTop).toHaveBeenLastCalledWith(false)
    }
    floating.close()
    const calls = vi.mocked(requestKeepAbove).mock.calls.length
    main.emit('always-on-top-changed', {}, true)
    expect(requestKeepAbove).toHaveBeenCalledTimes(calls)
  })

  it('does not place attached chat from a hidden origin, including a runtime status flip', async () => {
    const main = new FakeBrowserWindow()
    main.bounds = homeAt(800)
    const anchor = createMainWindowAnchor(main as never)
    Object.assign(getCurrentHostCapabilities(), capabilitiesForHost('linux-wayland'))
    const { floating } = setup(() => anchor)
    await floating.open()
    const target = floating.getOpenWindow()
    if (!target)
      throw new Error('Expected open chat')
    const setBounds = vi.spyOn(target, 'setBounds')
    expect(anchor.getRect()).toBeNull()
    expect(target.getBounds()).toEqual({ x: 0, y: 0, ...chatSize })
    main.emit('move')
    expect(setBounds).not.toHaveBeenCalled()

    Object.assign(getCurrentHostCapabilities(), capabilitiesForHost('windows'))
    main.emit('move')
    expect(setBounds).toHaveBeenCalledWith({ x: 800 - chatSize.width, y: 258, ...chatSize })
    setBounds.mockClear()
    Object.assign(getCurrentHostCapabilities(), capabilitiesForHost('linux-wayland'))
    main.emit('resize')
    expect(setBounds).not.toHaveBeenCalled()
    floating.close()
  })

  it('sits flush left of a home at the bottom-right of the work area', async () => {
    const home = homeAt(mocks.workArea.width - characterSize.width)
    const { floating } = setup(() => createManualAnchor(home).anchor)

    await floating.open()

    const chat = floating.getOpenWindow()!.getBounds()
    expect(chat.x + chat.width).toBe(home.x)
    expect(chat.y + chat.height).toBe(home.y + home.height)
    expect(floating.attentionSnapshot().window?.bounds).toEqual(chat)
  })

  it('sits flush left of a home in the middle of the bottom edge', async () => {
    const home = homeAt(548)
    const { floating } = setup(() => createManualAnchor(home).anchor)

    await floating.open()

    const chat = floating.getOpenWindow()!.getBounds()
    expect(chat).toEqual({ x: 548 - chatSize.width, y: home.y + home.height - chatSize.height, ...chatSize })
  })

  it('flips to the right of a home at the bottom-left, where the left side does not fit', async () => {
    const home = homeAt(100)
    const { floating } = setup(() => createManualAnchor(home).anchor)

    await floating.open()

    const chat = floating.getOpenWindow()!.getBounds()
    expect(chat.x).toBe(home.x + home.width)
    expect(chat.y + chat.height).toBe(home.y + home.height)
  })

  it('follows the home when it changes', async () => {
    const manual = createManualAnchor(homeAt(800))
    const { floating, onWindowChange } = setup(() => manual.anchor)
    await floating.open()
    const before = floating.getOpenWindow()!.getBounds()
    onWindowChange.mockClear()

    manual.moveTo(homeAt(1100))

    expect(floating.getOpenWindow()!.getBounds()).toEqual({ ...before, x: before.x + 300 })
    expect(onWindowChange).toHaveBeenCalled()
    expect(floating.attentionSnapshot().window?.bounds).toEqual(floating.getOpenWindow()!.getBounds())
  })

  it('reports an unfolded chat as shown even when showing it sends no show event', async () => {
    const { floating, onWindowChange } = setup(() => createManualAnchor(homeAt(800)).anchor)
    await floating.open()
    await floating.toggle()
    mocks.handlers.get(electronChatFloatingContentHidden)!()
    const window = floating.getOpenWindow()!
    expect(window.isVisible()).toBe(false)
    // A macOS child window can become visible without a `show` event.
    window.show = () => {
      Object.assign(window, { visible: true })
    }
    const seen: ReturnType<typeof floating.attentionSnapshot>[] = []
    onWindowChange.mockImplementation(() => seen.push(floating.attentionSnapshot()))

    await floating.toggle()

    expect(seen.at(-1)).toMatchObject({ folded: false, window: { shown: true } })
  })

  it('reports the chat when the compositor gives its first rectangle after binding, with no Electron move', async () => {
    // KWin on native Wayland: a shown window has no readable rectangle until it binds, and Electron emits no `move`.
    let bound = false
    vi.mocked(readRendererWindowBounds).mockImplementation(window => (bound ? window.getBounds() : null))
    try {
      const { floating, onWindowChange } = setup(() => createManualAnchor(homeAt(800)).anchor)
      await floating.open()
      const window = floating.getOpenWindow()!
      const listeners = vi.mocked(onCompositorWindowRect).mock.calls.filter(([target]) => target === window)
      expect(listeners).toHaveLength(1)
      expect(floating.attentionSnapshot().window).toBeUndefined()
      const seen: ReturnType<typeof floating.attentionSnapshot>[] = []
      onWindowChange.mockImplementation(() => seen.push(floating.attentionSnapshot()))

      bound = true
      listeners[0]![1]()

      expect(seen.at(-1)).toMatchObject({ folded: false, window: { shown: true, bounds: { x: window.getBounds().x, y: window.getBounds().y } } })

      // A later compositor move reaches the stage the same way.
      Object.assign(window, { bounds: { ...window.getBounds(), x: 40 } })
      listeners[0]![1]()
      expect(seen.at(-1)?.window?.bounds.x).toBe(40)

      // A closed chat is no target, and a reopened one listens once on its new window.
      floating.close()
      expect(chatAttentionTargetOf(seen.at(-1)!)).toEqual({ visible: false, bounds: null, attached: false })
      await floating.open()
      const reopened = floating.getOpenWindow()!
      expect(reopened).not.toBe(window)
      expect(vi.mocked(onCompositorWindowRect).mock.calls.filter(([target]) => target === reopened)).toHaveLength(1)
    }
    finally {
      vi.mocked(readRendererWindowBounds).mockImplementation(window => window.getBounds())
    }
  })

  it('glides a shown chat to the other side when the home leaves no room on its side', async () => {
    const manual = createManualAnchor(homeAt(500))
    const { floating } = setup(() => manual.anchor)
    await floating.open()

    manual.moveTo(homeAt(100))
    finishGlides()

    expect(floating.getOpenWindow()!.getBounds().x).toBe(100 + characterSize.width)
  })

  it('returns to the left side only with the return margin to spare', async () => {
    const manual = createManualAnchor(homeAt(chatSize.width))
    const { floating } = setup(() => manual.anchor)
    await floating.open()
    const sideOf = () => (floating.getOpenWindow()!.getBounds().x < chatSize.width ? 'left' : 'right')

    manual.moveTo(homeAt(chatSize.width - 40))
    finishGlides()
    expect(sideOf()).toBe('right')

    manual.moveTo(homeAt(chatSize.width + 10))
    finishGlides()
    expect(sideOf()).toBe('right')

    manual.moveTo(homeAt(chatSize.width + 30))
    finishGlides()
    expect(sideOf()).toBe('left')
  })

  it('leaves the chat where it is while there is no rectangle to attach to', async () => {
    const manual = createManualAnchor(null)
    const { floating } = setup(() => manual.anchor)
    await floating.open()
    const before = floating.getOpenWindow()!.getBounds()

    manual.moveTo(null)

    expect(floating.getOpenWindow()!.getBounds()).toEqual(before)
    manual.moveTo(homeAt(800))
    expect(floating.getOpenWindow()!.getBounds().x).toBe(800 - chatSize.width)
  })

  it('reads the anchor again when the chat links again, and stops listening to the old one', async () => {
    const first = createManualAnchor(homeAt(800))
    const second = createManualAnchor(homeAt(1000))
    let current = first.anchor
    const { floating } = setup(() => current)
    await floating.open()
    expect(first.listenerCount()).toBe(1)

    current = second.anchor
    // The main window covering its display and leaving it links the chat again.
    floating.setCovered(true)
    floating.setCovered(false)

    expect(first.listenerCount()).toBe(0)
    expect(second.listenerCount()).toBe(1)
    expect(floating.getOpenWindow()!.getBounds().x).toBe(1000 - chatSize.width)
  })
})

describe('floating chat resized by a held handle', () => {
  const start = { x: 600, y: 200, ...chatSize }
  const grip = { x: 4, y: 100 }

  beforeEach(() => {
    mocks.handlers.clear()
    vi.mocked(onCompositorWindowRect).mockClear()
    Object.assign(getCurrentHostCapabilities(), capabilitiesForHost('windows'))
  })

  afterEach(() => {
    for (const floating of opened.splice(0))
      floating.close()
    for (const mock of [placeOwnWindow, placesThroughKWin, readHeldPoint, readWindowRect])
      vi.mocked(mock).mockReset()
  })

  async function openChat(saved: Partial<Rectangle> = {}, anchor?: ChatAnchor) {
    const saveBounds = vi.fn()
    const main = new FakeBrowserWindow()
    const floating = setupFloatingChatWindow({
      getMainWindow: () => main as never,
      getAnchor: () => anchor,
      getPlacement: () => anchor ? 'attached' : 'free',
      getDanmaku: () => false,
      getPinned: () => true,
      getBounds: () => ({ ...chatSize, ...saved }),
      saveBounds,
      savePlacement: () => {},
      setupChatInvokes: async () => {},
      onFoldedChange: () => {},
      onMagnetChange: () => {},
      onWindowChange: () => {},
    })
    opened.push(floating)
    await floating.open()
    saveBounds.mockClear()
    return { window: floating.getOpenWindow()!, saveBounds, resize: mocks.handlers.get(electronChatFloatingResizeBy)! }
  }

  /** A chat that KWin put at `start` and reports there, also after later placements. `placed` is what KWin was last asked for. */
  async function openKwinChat(anchor?: ChatAnchor) {
    let cursor = { x: 0, y: 0 }
    vi.mocked(readWindowRect).mockReturnValue(null)
    const { resize } = await openChat({}, anchor)
    vi.mocked(readWindowRect).mockReturnValue(start)
    vi.mocked(placeOwnWindow).mockReturnValue(true)
    vi.mocked(placesThroughKWin).mockReturnValue(true)
    vi.mocked(readHeldPoint).mockImplementation((_window, held) => ({ x: cursor.x - held.x, y: cursor.y - held.y }))
    vi.mocked(onCompositorWindowRect).mock.lastCall![1]()
    return {
      /** A step in which the renderer measures no movement, because its coordinates move with the window. */
      hold(direction: 'e' | 'w', x: number) {
        cursor = { x, y: start.y + grip.y }
        resize({ deltaX: 0, deltaY: 0, direction, grip })
      },
      placed: () => vi.mocked(placeOwnWindow).mock.lastCall?.[1],
    }
  }

  it('keeps the left edge at the KWin cursor and the right edge in place, also while KWin reports an earlier step', async () => {
    const { hold, placed } = await openKwinChat()

    hold('w', 554)
    expect(placed()).toEqual({ ...start, x: 550, width: 490 })
    hold('w', 504)
    expect(placed()).toEqual({ ...start, x: 500, width: 540 })
    // Back to where KWin still reports the chat.
    hold('w', 604)
    expect(placed()).toEqual(start)
  })

  it('resizes an attached chat from where KWin reports it after its anchor loses its rectangle', async () => {
    const manual = createManualAnchor(homeAt(start.x + start.width))
    const { hold, placed } = await openKwinChat(manual.anchor)
    manual.moveTo(null)

    hold('w', 554)

    expect(placed()).toEqual({ ...start, x: 550, width: 490 })
  })

  it('stops the right edge at the work area when the KWin cursor goes past it, with the left edge in place', async () => {
    const { hold, placed } = await openKwinChat()

    hold('e', mocks.workArea.width + 300)

    expect(placed()).toEqual({ ...start, width: mocks.workArea.width - start.x })
  })

  it('resizes by the movement of the renderer on another host, and drops a step without movement', async () => {
    const { window, saveBounds, resize } = await openChat({ x: start.x, y: start.y })

    resize({ deltaX: -50, deltaY: 0, direction: 'w', grip })
    resize({ deltaX: 0, deltaY: 0, direction: 'w', grip })

    expect(window.getBounds()).toEqual({ ...start, x: 550, width: 490 })
    expect(saveBounds).toHaveBeenCalledTimes(1)
  })

  it('says that a drag moves the chat until the hand lets go, also while the magnet glides, and then an animation', async () => {
    const manual = createManualAnchor(homeAt(start.x + start.width))
    const { window } = await openChat({}, manual.anchor)
    const { x, y } = window.getBounds()
    const causes: (string | null)[] = []
    const stop = onWindowMovement((moving, cause) => moving === window && cause !== causes.at(-1) && causes.push(cause))

    const moveTo = mocks.handlers.get(electronChatFloatingMoveTo)!
    moveTo({ x: x - 10, y })
    // To the far edge of the home, where the magnet glides during the drag.
    moveTo({ x: x + 650, y })
    expect(mocks.glides.size).toBe(1)
    finishGlides()
    expect(causes).toEqual(['drag'])

    mocks.handlers.get(electronChatFloatingMoveEnd)!()
    finishGlides()
    stop()
    expect(causes).toEqual(['drag', null, 'animation', null])
  })

  describe('in window history', () => {
    let history: RecordedHistory

    beforeEach(() => {
      vi.useFakeTimers()
      history = new RecordedHistory()
    })

    afterEach(() => {
      history.observations.stop()
      vi.useRealTimers()
    })

    /** What history says about the place of the chat. Its pin has its own operation. */
    const moves = () => history.operations().filter(({ action }) => action !== 'pin')

    it('holds one move for a drag, from where the hand lets go, and none of its steps', async () => {
      await openChat({ x: start.x, y: start.y })
      history.start()

      for (const [x, y] of [[571, 171], [471, 161], [400, 130]]) {
        mocks.handlers.get(electronChatFloatingMoveTo)!({ x, y })
        vi.advanceTimersByTime(20)
      }
      expect(moves()).toEqual([])
      mocks.handlers.get(electronChatFloatingMoveEnd)!()

      const there = { property: 'bounds', x: 400, y: 130, ...chatSize }
      expect(moves()).toEqual([
        { asked: 1, action: 'floating-chat-move', target: there },
        { moved: 1, outcome: 'succeeded', to: { x: 400, y: 130 } },
        { ended: 1, action: 'floating-chat-move', outcome: 'succeeded', observed: there, durationMs: 0 },
      ])
      expect(JSON.stringify(history.records())).not.toMatch(/571|471|171|161/)
    })

    it.each([
      { placement: 'free', openThere: () => openChat({ x: start.x, y: start.y }), step: { x: -71, y: -33 }, rests: { x: -71, y: -33 } },
      // Pushed onto its anchor, the chat gives way, and it goes back once the hand lets go.
      { placement: 'attached', openThere: () => openChat({}, createManualAnchor(homeAt(start.x + start.width)).anchor), step: { x: 71, y: 0 }, rests: { x: 0, y: 0 } },
    ])('holds where a drag was to bring a $placement chat, also when the host stops vouching for it before the hand lets go', async ({ openThere, step, rests }) => {
      const { window } = await openThere()
      const { x, y } = window.getBounds()
      history.start()

      mocks.handlers.get(electronChatFloatingMoveTo)!({ x: x + step.x, y: y + step.y })
      const held = window.getBounds()
      Object.assign(getCurrentHostCapabilities(), capabilitiesForHost('linux-wayland'))
      mocks.handlers.get(electronChatFloatingMoveTo)!({ x: x + 5, y: y + 5 })
      mocks.handlers.get(electronChatFloatingMoveEnd)!()
      finishGlides()
      vi.advanceTimersByTime(1500)

      expect(moves().filter(fact => fact.moved === undefined)).toMatchObject([
        { asked: 1, action: 'floating-chat-move', target: { property: 'bounds', x: x + rests.x, y: y + rests.y, ...chatSize } },
        { ended: 1, outcome: 'unverifiable', observed: 'unavailable' },
      ])
      expect(window.getBounds()).toEqual(held)
    })

    const place = { ...start, y: 700 }

    /** Records a free chat that KWin shows at `place`. */
    async function openChatInKwin() {
      const { window } = await openChat()
      const { displays } = electronHost()
      const before = displays.splice(0, Infinity, ...electronDisplays as never[])
      onTestFinished(() => void displays.splice(0, Infinity, ...before))
      const kwin = new FakeKwin()
      // KWin knows nothing of the main windows here.
      for (const other of FakeBrowserWindow.getAllWindows().filter(open => open !== window as never))
        other.hide()
      const id = kwin.adopt(window as never, place)
      const detach = attachLinuxCoordinates(kwin)
      onTestFinished(detach)
      await vi.advanceTimersByTimeAsync(0)
      // The bridge reports its facts for the real host, so the simulated one comes after them.
      const { signals } = capabilitiesForHost('windows')
      Object.assign(getCurrentHostCapabilities(), capabilitiesForHost('linux-wayland'), { signals })
      expect(readWindowRect(window)).toEqual(place)
      history.start()
      return { kwin, id, window }
    }

    /** Drags the chat by its grip through each `x`, so fast that KWin shows nothing on the way, and lets go. */
    async function dragThrough(...xs: number[]) {
      for (const x of xs) {
        mocks.handlers.get(electronChatFloatingMoveTo)!({ x, y: place.y })
        await vi.advanceTimersByTimeAsync(0)
      }
      mocks.handlers.get(electronChatFloatingMoveEnd)!()
      await vi.advanceTimersByTimeAsync(0)
    }

    /** The ends of the moves, without the pin. */
    const moveEnds = () => history.ends().filter(({ action }) => action !== 'pin')

    it.each([
      { shows: 'follows', shown: 500, outcome: 'timed-out' },
      { shows: 'never shows', shown: place.x, outcome: 'unverifiable' },
    ])('is $outcome for a drag out and back when the way out $shows, though KWin showed the chat in place as the hand let go', async ({ shown, outcome }) => {
      const { kwin, id } = await openChatInKwin()

      await dragThrough(500, place.x)
      // The chat reads as there already, so AIRI asks for no way back.
      expect(kwin.placeWindow.mock.calls).toEqual([[id, { ...place, x: 500 }]])
      expect(moveEnds()).toEqual([])
      kwin.change(id, { x: shown })
      await vi.advanceTimersByTimeAsync(2000)

      expect(moveEnds()).toMatchObject([{ action: 'floating-chat-move', outcome, observed: { property: 'bounds', ...place, x: shown } }])
    })

    it('does not take the first pass of a drag through its last place for the last one', async () => {
      const { kwin, id } = await openChatInKwin()

      await dragThrough(500, 400, 500)
      kwin.change(id, { x: 500 })
      await vi.advanceTimersByTimeAsync(10)
      expect(moveEnds()).toEqual([])
      kwin.change(id, { x: 400 })
      kwin.change(id, { x: 500 })
      expect(moveEnds()).toMatchObject([{ outcome: 'succeeded', observed: { ...place, x: 500 } }])
      expect(JSON.stringify(history.records())).not.toMatch(/400/)
    })

    it('succeeds for a drag whose steps KWin left out, once it shows the last one', async () => {
      const { kwin, id } = await openChatInKwin()

      await dragThrough(500, 450, 400)
      expect(moveEnds()).toEqual([])
      kwin.change(id, { x: 400 })
      expect(moveEnds()).toMatchObject([{ outcome: 'succeeded', observed: { ...place, x: 400 } }])
    })

    it.each([
      { hides: false, outcome: 'succeeded' },
      { hides: true, outcome: 'unverifiable' },
    ])('is $outcome for a chat that KWin shows in place already, when it hides before the hand lets go: $hides', async ({ hides, outcome }) => {
      const { kwin, window } = await openChatInKwin()

      mocks.handlers.get(electronChatFloatingMoveTo)!({ x: place.x, y: place.y })
      if (hides) {
        window.hide()
        kwin.unmap(window as never)
      }
      mocks.handlers.get(electronChatFloatingMoveEnd)!()
      if (hides) {
        window.show()
        kwin.adopt(window as never, place)
      }
      await vi.advanceTimersByTimeAsync(2000)

      expect(kwin.placeWindow).not.toHaveBeenCalled()
      expect(moveEnds()).toMatchObject([{ action: 'floating-chat-move', outcome, observed: { property: 'bounds', ...place } }])
    })

    it.each([
      { then: 'goes there', shown: { x: 550 }, outcome: 'timed-out' },
      { then: 'never goes there', shown: {}, outcome: 'unverifiable' },
    ])('is $outcome for a chat let go where it was, when KWin shows only the size that Electron set for a placement before it, and then $then', async ({ shown, outcome }) => {
      const { kwin, id } = await openChatInKwin()
      const { signals } = getCurrentHostCapabilities()

      // The left edge changes the place and the size. Electron sets the size, and KWin moves the chat only later.
      mocks.handlers.get(electronChatFloatingResizeBy)!({ deltaX: -50, deltaY: 0, direction: 'w' })
      await vi.advanceTimersByTimeAsync(0)
      Object.assign(getCurrentHostCapabilities(), { signals: capabilitiesForHost('linux-wayland').signals })
      kwin.change(id, { width: 490 })
      Object.assign(getCurrentHostCapabilities(), { signals })
      kwin.change(id, {})
      await dragThrough(place.x)
      expect(kwin.placeWindow.mock.calls).toEqual([[id, { ...place, x: 550, width: 490 }]])
      expect(moveEnds()).toMatchObject([{ action: 'resize', outcome: 'superseded' }])
      kwin.change(id, shown)
      await vi.advanceTimersByTimeAsync(2000)

      expect(moveEnds().slice(1)).toMatchObject([{ action: 'floating-chat-move', outcome, observed: { property: 'bounds', ...place, width: 490, ...shown } }])
    })

    it('holds one resize for the steps of a held edge, once no other one comes', async () => {
      const { resize } = await openChat({ x: start.x, y: start.y })
      history.start()

      for (const deltaX of [-11, -22, -17]) {
        resize({ deltaX, deltaY: 0, direction: 'w', grip })
        vi.advanceTimersByTime(240)
      }
      expect(moves()).toEqual([])
      vi.advanceTimersByTime(10)

      const there = { property: 'bounds', ...start, x: 550, width: 490 }
      expect(moves()).toEqual([
        { asked: 1, action: 'resize', target: there },
        { ended: 1, action: 'resize', outcome: 'succeeded', observed: there, durationMs: 0 },
        { moved: 1, outcome: 'succeeded', to: { x: 550, y: 200 } },
      ])
    })

    it('ends a move as superseded when the anchor takes the chat elsewhere on the way', async () => {
      const manual = createManualAnchor(homeAt(start.x + start.width))
      const { window } = await openChat({}, manual.anchor)
      const { x, y } = window.getBounds()
      history.start()

      // Pushed onto its anchor, the chat gives way, so it has a way back.
      mocks.handlers.get(electronChatFloatingMoveTo)!({ x: x + 70, y })
      mocks.handlers.get(electronChatFloatingMoveEnd)!()
      expect(history.ends()).toEqual([])
      manual.moveTo(homeAt(start.x + start.width - 100))
      finishGlides()
      expect(history.ends()).toMatchObject([{ action: 'floating-chat-move', outcome: 'superseded' }])

      // The chat rests where the anchor took it, so nothing is left to ask for.
      vi.advanceTimersByTime(1500)
      expect(history.ends()).toHaveLength(1)
      expect(window.getBounds().x).toBe(start.x - 100)
    })
  })
})

describe('character anchor', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function createSource(homeBounds: Rectangle | null) {
    const listeners = new Set<(placement: never) => void>()
    const placement = homeBounds && { displayId: '1', bounds: homeBounds, homeBounds }
    return {
      source: {
        getCharacterPlacement: () => placement as never,
        onCharacterPlacementChange: (listener: (placement: never) => void) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      },
      publish: () => listeners.forEach(listener => listener(undefined as never)),
      listenerCount: () => listeners.size,
    }
  }

  it('reports the home rectangle in whole pixels, and null before the first placement', () => {
    expect(createCharacterAnchor(createSource(null).source).getRect()).toBeNull()

    const { source } = createSource({ x: 547.6, y: 233.4, width: 155.5, height: 558.1 })
    expect(createCharacterAnchor(source).getRect()).toEqual({ x: 548, y: 233, width: 156, height: 558 })
  })

  it('tells a listener once, 100 ms after the last placement', () => {
    const { source, publish } = createSource(homeAt(500))
    const listener = vi.fn()
    createCharacterAnchor(source).onChange(listener)

    publish()
    vi.advanceTimersByTime(60)
    publish()
    vi.advanceTimersByTime(99)
    expect(listener).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)

    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('drops a pending notification when it stops', () => {
    const { source, publish, listenerCount } = createSource(homeAt(500))
    const listener = vi.fn()
    const stop = createCharacterAnchor(source).onChange(listener)

    publish()
    stop()
    vi.advanceTimersByTime(500)

    expect(listener).not.toHaveBeenCalled()
    expect(listenerCount()).toBe(0)
  })
})

describe('showing the floating chat in window history', () => {
  let history: RecordedHistory
  let main: FakeBrowserWindow

  beforeEach(() => {
    vi.useFakeTimers()
    Object.assign(getCurrentHostCapabilities(), capabilitiesForHost('windows'))
    main = new FakeBrowserWindow()
    registerWindowRole(main, 'main')
    history = new RecordedHistory()
    history.start()
  })

  afterEach(() => {
    history.observations.stop()
    for (const floating of opened.splice(0))
      floating.close()
    vi.useRealTimers()
  })

  /** The chat page of the window arrives, as the page itself reports it. */
  function arrive(floating: ReturnType<typeof setupFloatingChatWindow>) {
    history.observations.receivePageReport(floating.getOpenWindow()!, { sequence: 1, type: 'navigation', destination: 'chat', outcome: 'succeeded' })
  }

  const actions = () => history.records().flatMap(record => record.type === 'action' ? [[record.window?.role, record.action, record.outcome, record.durationMs]] : [])

  // Catches a fold that counts as showing the chat, and a chat that counts as shown before its page is there.
  it('succeeds once an unfolded chat is visible with its page, and records no fold', async () => {
    const { floating } = setup(() => undefined)
    await floating.toggle({ by: main })
    vi.advanceTimersByTime(200)
    expect(actions()).toEqual([])
    arrive(floating)
    await floating.toggle({ by: main })
    await floating.toggle({ by: main })
    await floating.open()
    expect(actions()).toEqual([
      ['main', 'show-floating-chat', 'succeeded', 200],
      ['main', 'show-floating-chat', 'succeeded', 0],
    ])
  })

  // Catches a chat that main hides, folds or closes and that history calls shown.
  it('tells a covered, a folded, a closed and a broken chat apart', async () => {
    const { floating } = setup(() => undefined)
    await floating.open()
    arrive(floating)
    floating.setCovered(true)
    await floating.open({ by: main })
    vi.advanceTimersByTime(1000)
    await floating.open({ by: main })
    await floating.toggle({ by: main })
    await floating.open({ by: main })
    floating.close()
    await floating.open({ by: main })
    vi.advanceTimersByTime(1000)
    expect(actions().map(([, , outcome]) => outcome)).toEqual(['timed-out', 'superseded', 'cancelled', 'timed-out'])

    floating.close()
    mocks.load = async () => {
      throw new Error('canary')
    }
    onTestFinished(() => void (mocks.load = async () => {}))
    await expect(floating.open({ by: main })).rejects.toThrow('canary')
    expect(actions().at(-1)?.[2]).toBe('failed')
  })
})
