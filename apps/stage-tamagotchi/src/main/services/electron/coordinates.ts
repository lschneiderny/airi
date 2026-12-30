import type { CursorSample } from '@proj-airi/electron-eventa'
import type { BrowserWindow, Display, Point, Rectangle, Size } from 'electron'

import type { LinuxDesktopBridge, LinuxDesktopBridgeState } from '../linux-desktop'
import type { KeepAboveEntry } from '../linux-desktop/geometry/actuators'
import type { OwnWindowProof } from '../linux-desktop/geometry/binding'
import type { PointerSample } from '../linux-desktop/geometry/verification'

import { useLogg } from '@guiiai/logg'
import { acceptCursorReading, acceptOrigin } from '@proj-airi/stage-shared/host-capabilities'
import { app, BrowserWindow as ElectronBrowserWindow, screen } from 'electron'
import { isEqual } from 'es-toolkit'

import { findDominantDisplayArea } from '../../../shared/utils/electron/display'
import { onWindowClosed } from '../../libs/electron/on-window-closed'
import { KeepAboveVerifier, LatestValueActuator } from '../linux-desktop/geometry/actuators'
import { OwnWindowBinder } from '../linux-desktop/geometry/binding'
import { mapDisplaysToOutputs, mapDisplaysWithoutTies } from '../linux-desktop/geometry/outputs'
import { coordinateOwners } from '../linux-desktop/geometry/ownership'
import { CoordinateVerifier } from '../linux-desktop/geometry/verification'
import { getCurrentHostCapabilities, onHostCapabilitiesChange, reportLinuxDesktop, setPointerSampleSink } from './host-capabilities'

export type CoordinateWindow = Pick<BrowserWindow, 'getBounds'>

export type LinuxCoordinateBridge = Pick<LinuxDesktopBridge, 'backend' | 'ready' | 'cursor' | 'cursorAt' | 'ownWindows' | 'outputs' | 'onCursor' | 'onOwnWindows' | 'onOutputs' | 'onState' | 'setCursorStreaming' | 'requestCursor' | 'setKeepAbove' | 'placeWindow'>

/** Hears what the compositor answered. A request that a newer one replaced, or that has no window left, hears nothing. */
export interface HostRequestListener {
  /** The compositor accepted the request, which does not say that it did it. */
  applied: () => void
  /**
   * The compositor window that accepted the request is gone. A pin is asked for again once the window has a new one, a
   * placement is not.
   */
  withdrawn?: () => void
  failed: () => void
}

interface PlacementRequest { rect: Rectangle, listener?: HostRequestListener }
/** `listener` is the one that the placement was asked for with. */
type SentPlacementListener = (window: object, rect: Rectangle, listener?: HostRequestListener) => void
interface KeepAboveRequest { on: boolean, listener?: HostRequestListener }

type OwnWindowEntry = NonNullable<ReturnType<LinuxCoordinateBridge['ownWindows']>>[number]

const log = useLogg('linux-desktop').useGlobalConfig()
const cursorLoops = new Set<object>()
const rectListeners = new WeakMap<object, Set<() => void>>()
const coordinateListeners = new Set<() => void>()
const sentPlacementListeners = new Set<SentPlacementListener>()
const displayEvents = ['display-added', 'display-removed', 'display-metrics-changed'] as const
const placementSettleMs = 1000
/** Windows that {@link setSizeBeforePlacement} registered. */
const sizedBeforePlacement = new WeakSet<object>()
/** Listeners that {@link skipConfirmedPlacements} registered. */
const skipsConfirmed = new WeakSet<HostRequestListener>()
let linux: LinuxCoordinates | undefined

function notifyCoordinates() {
  for (const listener of coordinateListeners)
    listener()
}

function owners() {
  return coordinateOwners(getCurrentHostCapabilities().host, linux?.bridge.ready() ? linux.bridge.backend : null)
}

/**
 * Owns the Linux bridge's part of the coordinate contract: which compositor
 * window is which AIRI window, the display mapping, and the verification
 * facts. Facts live only in this process.
 */
class LinuxCoordinates {
  private readonly windows = new Set<BrowserWindow>()
  private readonly verifier = new CoordinateVerifier({
    report: patch => reportLinuxDesktop(patch),
    // A disagreeing sample means the window identities or spaces are wrong; prove them again.
    onRevoke: () => {
      this.binder.clear()
      this.rebindAll = true
    },
    log: message => log.warn(message),
    now: () => Date.now(),
  })

  private readonly binder: OwnWindowBinder<BrowserWindow, OwnWindowEntry>
  private readonly disposers: Array<() => void> = []
  /** The last keep-above value each window asked for, applied again whenever the window (re)binds. */
  private readonly keepAboveWanted = new WeakMap<object, KeepAboveRequest>()
  private readonly keepAbove = new KeepAboveVerifier({ report: verified => reportLinuxDesktop({ keepAboveVerified: verified }) })
  private readonly keepAboveActuator = new LatestValueActuator<BrowserWindow, KeepAboveRequest>({
    apply: (window, request) => this.applyKeepAbove(window, request),
    onError: error => log.withError(error).warn('linux-desktop: keep-above request failed'),
  })

  private readonly placer = new LatestValueActuator<BrowserWindow, PlacementRequest>({
    apply: (window, request) => this.applyPlacement(window, request),
    onError: error => log.withError(error).warn('linux-desktop: placement request failed'),
    onIdle: notifyCoordinates,
  })

  /**
   * Who asked last where a window goes. An acceptance holds only as long as the compositor window that gave it, and the
   * late answer to an earlier request must not decide who hears of its end.
   */
  private readonly placementListeners = new WeakMap<object, HostRequestListener>()
  /** The last placement that each window got, while the compositor window that accepted it exists. */
  private readonly acceptedPlacements = new WeakMap<object, PlacementRequest>()
  private readonly lastRects = new WeakMap<BrowserWindow, string>()
  /** Placements asked for before the window proved its compositor identity; applied when it binds. */
  private readonly deferredPlacements = new WeakMap<BrowserWindow, PlacementRequest>()
  /** The rectangle a placement asked for; rectangle listeners wait for it, so an interim one is never persisted. */
  private readonly placementTargets = new WeakMap<BrowserWindow, { rect: Rectangle, timer: ReturnType<typeof setTimeout> }>()
  /** Set by a revocation: the next show or focus proves every visible window again, not just that one. */
  private rebindAll = false
  /** A batch of handshakes in flight; geometry is not granted until every one of them settles. */
  private batch: object | undefined

  constructor(readonly bridge: LinuxCoordinateBridge) {
    this.binder = new OwnWindowBinder<BrowserWindow, OwnWindowEntry>({
      source: bridge,
      onUnbound: (window, id) => {
        this.keepAbove.forget(id)
        this.keepAboveWanted.get(window)?.listener?.withdrawn?.()
        this.acceptedPlacements.delete(window)
        this.placementListeners.get(window)?.withdrawn?.()
      },
    })
    const onCreated = (_event: unknown, window: BrowserWindow) => this.track(window)
    const refresh = () => this.refresh()
    app.on('browser-window-created', onCreated)
    for (const event of displayEvents)
      screen.on(event as 'display-added', refresh)
    this.disposers.push(
      () => app.off('browser-window-created', onCreated),
      () => {
        for (const event of displayEvents)
          screen.off(event as 'display-added', refresh)
      },
      bridge.onOwnWindows(refresh),
      bridge.onOwnWindows(windows => this.keepAbove.observe(windows)),
      bridge.onOutputs(refresh),
      bridge.onCursor(point => this.verifier.observeCursor(point)),
      bridge.onState(state => this.onState(state)),
      () => this.binder.dispose(),
    )
    for (const window of ElectronBrowserWindow.getAllWindows())
      this.track(window)
    if (bridge.ready())
      this.onState('ready')
  }

  dispose() {
    for (const dispose of this.disposers.splice(0))
      dispose()
  }

  entryFor(window: CoordinateWindow): OwnWindowEntry | undefined {
    return this.windows.has(window as BrowserWindow) ? this.binder.entryFor(window as BrowserWindow) : undefined
  }

  /** Like {@link entryFor}, but nothing for a window that was hidden and has not proved its identity again since. */
  currentEntryFor(window: object): OwnWindowEntry | undefined {
    return this.windows.has(window as BrowserWindow) ? this.binder.currentEntryFor(window as BrowserWindow) : undefined
  }

  mappedDisplays(): Display[] | null {
    return mapDisplaysToOutputs(screen.getAllDisplays(), this.bridge.outputs() ?? [])
  }

  /** The mapping without its guesses, for a reader that says which display is which. */
  identifiedDisplays(): Display[] | null {
    return mapDisplaysWithoutTies(screen.getAllDisplays(), this.bridge.outputs() ?? [])
  }

  /** What KWin last pushed about a bound window, or `undefined` for a window whose pin KWin does not own. */
  keepAboveOf(window: object): boolean | undefined {
    const entry: KeepAboveEntry | undefined = this.kwinRoute(window) ? this.currentEntryFor(window) : undefined
    return entry?.keepAbove
  }

  syncCursorStreaming() {
    if (!this.bridge.ready())
      return
    this.bridge.setCursorStreaming(cursorLoops.size > 0).catch((error: unknown) => {
      log.withError(error).warn('linux-desktop: cursor streaming request failed')
    })
  }

  acceptPlacement(window: object, listener: HostRequestListener) {
    if (!this.currentEntryFor(window))
      return
    this.placementListeners.set(window, listener)
    listener.applied()
  }

  requestKeepAbove(window: object, request: KeepAboveRequest) {
    this.keepAboveWanted.set(window, request)
    if (this.currentTarget(window))
      this.keepAboveActuator.submit(window as BrowserWindow, request)
  }

  placeOwnWindow(window: object, request: PlacementRequest): boolean {
    if (!windowOriginTrusted() || !this.kwinRoute(window))
      return false
    const target = window as BrowserWindow
    const { rect, listener } = request
    if (listener)
      this.placementListeners.set(target, listener)
    if (!this.binder.entryFor(target)) {
      // Electron applies the size now; KWin moves the window once it proves its identity.
      this.deferredPlacements.set(target, request)
      this.expectPlacement(target, rect)
      return false
    }
    this.deferredPlacements.delete(target)
    this.expectPlacement(target, rect)
    this.placer.submit(target, request)
    return true
  }

  placementUnanswered(window: object): boolean {
    return this.placer.busy(window as BrowserWindow)
  }

  recordPointerSample(window: CoordinateWindow, sample: PointerSample) {
    if (!this.binds())
      return
    if (owners().windowRect === 'electron') {
      const { x, y } = window.getBounds()
      this.verifier.observeWindowOrigin(window, { x, y })
    }
    if (this.verifier.comparePointer(window, sample) === 'revoked')
      notifyCoordinates()
  }

  private binds() {
    const { backend } = this.bridge
    return this.bridge.ready() && (backend === 'kwin' || backend === 'sway' || backend === 'hyprland')
  }

  /**
   * The compositor window of a bound AIRI window that KWin actuators may write, or
   * `undefined`. Actuators run only on kwin in a native Wayland session, where
   * Electron cannot apply keep-above or a position itself.
   */
  private kwinTarget(window: object): OwnWindowProof | undefined {
    return this.kwinRoute(window) ? this.binder.proofFor(window as BrowserWindow) : undefined
  }

  /**
   * Like {@link kwinTarget}, but `undefined` for a hidden window, whose pin waits for its next compositor window. An
   * answer that belongs to any other proof says nothing about this one, also when KWin gave it for the same id.
   */
  private currentTarget(window: object): OwnWindowProof | undefined {
    return this.kwinRoute(window) ? this.binder.currentProofFor(window as BrowserWindow) : undefined
  }

  /** Whether the app places this window through KWin. It does not wait for the window to prove its compositor identity. */
  kwinRoute(window: object): boolean {
    if (!this.windows.has(window as BrowserWindow) || (window as BrowserWindow).isDestroyed())
      return false
    return this.bridge.ready() && this.bridge.backend === 'kwin' && getCurrentHostCapabilities().host === 'linux-wayland'
  }

  private expectPlacement(window: BrowserWindow, rect: Rectangle) {
    clearTimeout(this.placementTargets.get(window)?.timer)
    const timer = setTimeout(() => {
      if (this.placementTargets.get(window)?.timer !== timer)
        return
      this.placementTargets.delete(window)
      this.refresh()
    }, placementSettleMs)
    this.placementTargets.set(window, { rect, timer })
  }

  /** Runs once a window binds: actuator requests made before its identity was proved apply now. */
  private afterBind(window: BrowserWindow) {
    this.reapplyKeepAbove(window)
    const request = this.deferredPlacements.get(window)
    if (request && this.kwinTarget(window)) {
      this.deferredPlacements.delete(window)
      this.placer.submit(window, request)
    }
  }

  private async applyKeepAbove(window: BrowserWindow, { on, listener }: KeepAboveRequest) {
    // The binding may have ended while this request waited behind another one.
    const target = this.currentTarget(window)
    if (!target)
      return
    const { id } = target
    this.keepAbove.expect(id, on)
    try {
      await this.bridge.setKeepAbove(id, on)
    }
    catch (error) {
      if (this.currentTarget(window) === target) {
        this.keepAbove.failed(id, on)
        listener?.failed()
      }
      throw error
    }
    if (this.currentTarget(window) !== target)
      return
    this.keepAbove.applied(id, on, this.bridge.ownWindows())
    listener?.applied()
  }

  /** Whether KWin accepted this request already and still shows the window at its whole rectangle. */
  private isConfirmed(window: BrowserWindow, { rect, listener }: PlacementRequest): boolean {
    const accepted = this.acceptedPlacements.get(window)
    if (!listener || !skipsConfirmed.has(listener) || accepted?.listener !== listener || !isEqual(accepted.rect, rect))
      return false
    const shown = readCurrentWindowRect(window)
    return shown !== null && isSamePixel(shown, rect)
  }

  private async applyPlacement(window: BrowserWindow, request: PlacementRequest) {
    const { rect, listener } = request
    const target = this.kwinTarget(window)
    // Asked here and not when the request came, because it can have waited for the answer that confirms it.
    if (!target || this.isConfirmed(window, request))
      return
    this.acceptedPlacements.delete(window)
    for (const onSent of sentPlacementListeners)
      onSent(window, rect, listener)
    try {
      if (sizedBeforePlacement.has(window)) {
        const { width, height } = window.getBounds()
        // Not `setSize`: it never goes below the minimum size, which for a non-resizable window is its current size.
        if (width !== rect.width || height !== rect.height)
          window.setBounds({ width: rect.width, height: rect.height })
      }
      await this.bridge.placeWindow(target.id, rect)
    }
    catch (error) {
      if (this.currentTarget(window) === target)
        listener?.failed()
      throw error
    }
    if (this.currentTarget(window) !== target)
      return
    this.acceptedPlacements.set(window, request)
    listener?.applied()
  }

  private reapplyKeepAbove(window: BrowserWindow) {
    const request = this.keepAboveWanted.get(window)
    if (request)
      this.requestKeepAbove(window, request)
  }

  private track(window: BrowserWindow) {
    if (this.windows.has(window))
      return
    this.windows.add(window)
    const bind = () => this.bind(window)
    const bindUnbound = () => {
      if (!this.binder.currentEntryFor(window))
        this.bind(window)
    }
    const expire = () => this.expire(window)
    window.on('show', bind)
    window.on('focus', bindUnbound)
    window.on('hide', expire)
    onWindowClosed(window, () => {
      window.off('show', bind)
      window.off('focus', bindUnbound)
      window.off('hide', expire)
      this.placer.cancel(window)
      this.keepAboveActuator.cancel(window)
      this.deferredPlacements.delete(window)
      clearTimeout(this.placementTargets.get(window)?.timer)
      this.placementTargets.delete(window)
      const entry = this.binder.entryFor(window)
      if (entry)
        this.keepAbove.forget(entry.id)
      rectListeners.delete(window)
      this.windows.delete(window)
      this.binder.unbind(window)
      this.verifier.forgetWindow(window)
      this.refresh()
    })
    if (window.isVisible())
      this.bind(window)
  }

  private bind(window: BrowserWindow) {
    if (!this.binds() || window.isDestroyed())
      return
    if (this.rebindAll) {
      this.bindVisible()
      return
    }
    void this.binder.bind(window).then((id) => {
      if (id)
        this.afterBind(window)
      this.refresh()
    })
  }

  /**
   * On native Wayland, a hidden window loses its compositor window, and the next show makes a new one. KWin can list the
   * old one until something else changes the list, so nothing it says about a pin, a size or a place counts as proof from
   * here on. AIRI still places windows by it.
   */
  private expire(window: BrowserWindow) {
    if (getCurrentHostCapabilities().host !== 'linux-wayland')
      return
    this.binder.expire(window)
    notifyCoordinates()
  }

  private bindVisible() {
    this.rebindAll = false
    const visible = [...this.windows].filter(window => !window.isDestroyed() && window.isVisible())
    // Set before the first handshake: a compositor push during it must not grant early.
    const batch = {}
    this.batch = batch
    void Promise.allSettled(visible.map(window => this.binder.bind(window))).then(() => {
      if (this.batch === batch)
        this.batch = undefined
      for (const window of visible)
        this.afterBind(window)
      this.refresh()
    })
  }

  private onState(state: LinuxDesktopBridgeState) {
    if (state !== 'ready') {
      this.binder.clear()
      this.verifier.reset()
      this.keepAbove.reset()
      this.batch = undefined
      this.rebindAll = false
      notifyCoordinates()
      return
    }
    this.syncCursorStreaming()
    if (this.binds())
      this.bindVisible()
  }

  private refresh() {
    if (!this.binds())
      return
    const bridgeRects = owners().windowRect === 'bridge'
    const reported: Array<[BrowserWindow, Rectangle]> = []
    let sizeMatches = false
    for (const window of this.windows) {
      const entry = this.binder.entryFor(window)
      if (!entry || window.isDestroyed())
        continue
      if (bridgeRects) {
        this.verifier.observeWindowOrigin(window, { x: entry.x, y: entry.y })
        reported.push([window, entry])
      }
      const { width, height } = window.getBounds()
      if (Math.abs(entry.width - width) <= 1 && Math.abs(entry.height - height) <= 1)
        sizeMatches = true
    }
    const displaysKnown = owners().displays === 'bridge'
      ? this.mappedDisplays() !== null
      : (this.bridge.outputs()?.length ?? 0) > 0
    // Displays that stop mapping revoke at once; a grant waits for the whole handshake batch.
    this.verifier.observeGeometry({ sizeMatches: sizeMatches && !this.batch, displaysKnown })
    // After the grant above, so a listener can read the first rectangle of its window.
    for (const [window, rect] of reported)
      this.notifyRect(window, rect)
    notifyCoordinates()
  }

  private notifyRect(window: BrowserWindow, rect: Rectangle) {
    const key = `${rect.x},${rect.y},${rect.width},${rect.height}`
    const target = this.placementTargets.get(window)
    if (target) {
      const wanted = target.rect
      if (key !== `${Math.round(wanted.x)},${Math.round(wanted.y)},${Math.round(wanted.width)},${Math.round(wanted.height)}`)
        return
      clearTimeout(target.timer)
      this.placementTargets.delete(window)
    }
    if (this.lastRects.get(window) === key)
      return
    this.lastRects.set(window, key)
    for (const listener of rectListeners.get(window) ?? [])
      listener()
  }
}

/**
 * Starts the Linux bridge's coordinate ownership and verification. Returns the
 * function that stops it. Call once, before the first window.
 */
export function attachLinuxCoordinates(bridge: LinuxCoordinateBridge): () => void {
  getCurrentHostCapabilities()
  const attached = new LinuxCoordinates(bridge)
  linux = attached
  setPointerSampleSink((window, sample) => recordPointerSample(window, sample))
  return () => {
    attached.dispose()
    if (linux === attached) {
      linux = undefined
      setPointerSampleSink(undefined)
    }
  }
}

/** Renderer samples cross a process boundary, so their shape is checked here. */
export function recordPointerSample(window: CoordinateWindow, sample: PointerSample) {
  if (typeof sample !== 'object' || sample === null)
    return
  const { clientX, clientY, atMs } = sample
  if (![clientX, clientY, atMs].every(value => typeof value === 'number' && Number.isFinite(value)))
    return
  linux?.recordPointerSample(window, { clientX, clientY, atMs })
}

/**
 * Asks the compositor to keep a window above others. Only kwin on native
 * Wayland acts on it, on the window's proved compositor id; the request is
 * remembered and applied again whenever the window binds, so `listener` can
 * hear of it more than once. On native Wayland without KWin, nobody takes the
 * request, and `listener` hears nothing. Everywhere else Electron's own request
 * was all there is, and `listener` hears at once that it was applied.
 */
export function requestKeepAbove(window: object, on: boolean, listener?: HostRequestListener) {
  linux?.requestKeepAbove(window, { on, listener })
  if (getCurrentHostCapabilities().host !== 'linux-wayland')
    listener?.applied()
}

/**
 * Places a bound AIRI window through KWin when kwin on native Wayland owns a
 * live origin. Returns `false` when the caller must place it through Electron.
 * `listener` hears what KWin answers, also when the placement had to wait for
 * the window to prove its identity.
 */
export function placeOwnWindow(window: object, rect: Rectangle, listener?: HostRequestListener): boolean {
  return linux?.placeOwnWindow(window, { rect, listener }) ?? false
}

/**
 * Tells `listener` that a window stays where it is, because it is there already. That is no request, so the compositor
 * window that proved itself stands in for the answer, for as long as it exists.
 */
export function acceptCurrentPlace(window: object, listener: HostRequestListener) {
  if (getCurrentHostCapabilities().host === 'linux-wayland')
    linux?.acceptPlacement(window, listener)
  else
    listener.applied()
}

/**
 * Whether the compositor still has to answer a placement of this window, so it can still refuse one. A placement that a
 * newer one replaced, or that waits for the window to prove its identity, needs no answer. {@link onCoordinatesChange}
 * tells when the last answer came.
 */
export function placementUnanswered(window: object): boolean {
  return linux?.placementUnanswered(window) ?? false
}

/**
 * For an owner that asks for the same place on every frame, each time with `listener`. KWin does not get a request that
 * it accepted already while it still shows the window at that whole rectangle, because it would show nothing for it. It
 * gets the request again after a refusal, a move, a new size, or a new compositor window. Register a listener that
 * belongs to one intent only. It changes nothing for a window that Electron places.
 */
export function skipConfirmedPlacements(listener: HostRequestListener) {
  skipsConfirmed.add(listener)
}

/**
 * Calls `listener` when KWin gets a placement of a window. One that waited for an earlier answer can come long after it
 * was asked for, and after a newer size that Electron took at once. It can run while that window is being placed, so the
 * listener must not block or throw.
 */
export function onPlacementSent(listener: SentPlacementListener): () => void {
  sentPlacementListeners.add(listener)
  return () => {
    sentPlacementListeners.delete(listener)
  }
}

/**
 * Registers a window whose size changes although it is not resizable. KWin keeps such a window at the size that its
 * client asks for and refuses any other, so each KWin placement of it asks Electron for a new size first. Call it once,
 * when the window is created. It changes nothing for a window that Electron places.
 */
export function setSizeBeforePlacement(window: object) {
  sizedBeforePlacement.add(window)
}

/** Whether Electron sets the size of each KWin placement of `window` first, so that size can show before the placement. */
export function setsSizeBeforePlacement(window: object): boolean {
  return sizedBeforePlacement.has(window)
}

/**
 * Calls `listener` when the compositor reports a new rectangle for the bound
 * window, including its first after binding. Electron emits no `move` there,
 * because it never learns a native Wayland window's position. Listeners end
 * when the window closes.
 */
export function onCompositorWindowRect(window: object, listener: () => void): () => void {
  const listeners = rectListeners.get(window) ?? new Set()
  rectListeners.set(window, listeners)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * Calls `listener` after the host or a compositor may have changed what the readings here return, for any window or
 * display. It names no change, so the listener compares the readings itself. Unlike {@link onCompositorWindowRect}, it
 * also covers the steps of a placement and a reading that is withdrawn. A window that Electron places reports its own
 * `move` and `resize` instead. It can run inside a compositor push, so the listener must not block or throw.
 */
export function onCoordinatesChange(listener: () => void): () => void {
  coordinateListeners.add(listener)
  const offCapabilities = onHostCapabilitiesChange(listener)
  for (const event of displayEvents)
    screen.on(event as 'display-added', listener)
  return () => {
    coordinateListeners.delete(listener)
    offCapabilities()
    for (const event of displayEvents)
      screen.off(event as 'display-added', listener)
  }
}

export function setCursorLoopActive(loop: object, active: boolean) {
  const before = cursorLoops.size
  if (active)
    cursorLoops.add(loop)
  else
    cursorLoops.delete(loop)
  if ((before === 0) !== (cursorLoops.size === 0))
    linux?.syncCursorStreaming()
}

/** One tick of the cursor loop: pull-based compositors read the cursor now; the result arrives through `onCursor`. */
export function requestBridgeCursor() {
  void linux?.bridge.requestCursor()
}

// The Electron reading last published with its stamp; Electron reads live, so a position keeps the time main first read it.
let electronReading: CursorSample | null = null

/**
 * `readCursor` with when its source read it, in epoch milliseconds from `Date.now()`: the compositor's stamp for a bridge
 * reading, and the time main first read the position for Electron. A renderer compares it with its own events.
 */
export function readCursorSample(): CursorSample | null {
  // Taken before the read, so main paused between the two cannot stamp an old position as a later one.
  const readAt = Date.now()
  const point = readCursor()
  if (!point)
    return null
  const bridgeAt = owners().cursor === 'bridge' ? linux?.bridge.cursorAt() : null
  if (bridgeAt != null)
    return { x: point.x, y: point.y, sampledAt: bridgeAt }
  if (electronReading?.x !== point.x || electronReading.y !== point.y)
    electronReading = { x: point.x, y: point.y, sampledAt: readAt }
  return electronReading
}

/** The global cursor from its owner, or `null` while the host cannot vouch for it. */
export function readCursor(): Point | null {
  if (!acceptCursorReading(getCurrentHostCapabilities().signals.cursorScreenPoint))
    return null
  switch (owners().cursor) {
    case 'electron':
      return screen.getCursorScreenPoint()
    case 'bridge': {
      const point = linux?.bridge.cursor() ?? null
      // X11 reports server pixels; Electron's window rectangles, which X11 keeps, are DIP.
      return point && linux?.bridge.backend === 'x11-ewmh' ? screen.screenToDipPoint(point) : point
    }
    case 'none':
      return null
  }
}

/**
 * Calls `listener` with each compositor cursor reading, ungated by verification, while a Linux bridge is attached.
 * Use it only as a sign that the user moves the pointer, never as a position. Returns the function that stops it.
 */
export function onCompositorCursor(listener: (point: Point | null) => void): () => void {
  return linux?.bridge.onCursor(listener) ?? (() => {})
}

/** A scaled display can put a window between two pixels, and AIRI asks for whole ones. */
function isSamePixel(shown: Rectangle, asked: Rectangle): boolean {
  return (['x', 'y', 'width', 'height'] as const).every(key => Math.abs(shown[key] - asked[key]) < 1)
}

/** Global positions are usable only while the host reports a live window origin. */
export function windowOriginTrusted(): boolean {
  return acceptOrigin(getCurrentHostCapabilities().signals.windowOrigin)
}

function readRect(window: CoordinateWindow, entryOf: (window: CoordinateWindow) => OwnWindowEntry | undefined): Rectangle | null {
  if (!windowOriginTrusted())
    return null
  if (owners().windowRect === 'electron')
    return window.getBounds()
  const entry = entryOf(window)
  return entry ? { x: entry.x, y: entry.y, width: entry.width, height: entry.height } : null
}

/**
 * The window rectangle from its owner, or `null` while the origin is not live.
 * On compositor-owned rows a window that has not proved its identity also
 * reads `null`. A hidden window can still read where it was, so use
 * {@link readCurrentWindowRect} to say where a window is.
 */
export function readWindowRect(window: CoordinateWindow): Rectangle | null {
  return readRect(window, target => linux?.entryFor(target))
}

/** Like {@link readWindowRect}, but `null` for a native Wayland window that was hidden and has not proved its identity again since. */
export function readCurrentWindowRect(window: CoordinateWindow): Rectangle | null {
  return readRect(window, target => linux?.currentEntryFor(target))
}

/**
 * Whether the bounds that AIRI gives Electron are places that {@link readWindowRect} can confirm. Where a compositor
 * owns the rectangles, Electron makes up the origin, so only a rectangle that was read before is such a place.
 */
export function electronOwnsWindowPlaces(): boolean {
  return windowOriginTrusted() && owners().windowRect === 'electron'
}

/**
 * The size of a window, with its position or `null` while nobody can vouch for it. Electron knows the size of its own
 * window on every host, also where it can only make up the origin. To learn whether a resize arrived, use
 * {@link readConfirmedSize}.
 */
export function readWindowGeometry(window: CoordinateWindow): { size: Size, position: Point | null } {
  const rect = readCurrentWindowRect(window)
  const { width, height } = rect ?? window.getBounds()
  return { size: { width, height }, position: rect && { x: rect.x, y: rect.y } }
}

/**
 * The size that the window has on the screen, or `null` while nobody can vouch for it. On native Wayland, Electron
 * reports the size that AIRI asked for before the compositor has it, so only the compositor confirms one there, and only
 * for a window that proved its identity since it was last hidden. It needs no live origin and no known displays.
 */
export function readConfirmedSize(window: CoordinateWindow): Size | null {
  const rect = getCurrentHostCapabilities().host === 'linux-wayland' ? linux?.currentEntryFor(window) : window.getBounds()
  return rect ? { width: rect.width, height: rect.height } : null
}

/**
 * Whether the host can take a new size or place long before a reading shows it, so that a reading can be older than the
 * last request. Elsewhere, Electron's own bounds change with the request.
 */
export function showsPlacesLate(): boolean {
  return getCurrentHostCapabilities().host === 'linux-wayland'
}

/**
 * Whether the window stays above others, or `null` while nobody can vouch for it. On native Wayland only KWin knows,
 * and only for a window that proved its identity since it was last hidden: Electron's flag there repeats what AIRI
 * asked for.
 */
export function readAlwaysOnTop(window: Pick<BrowserWindow, 'isAlwaysOnTop'>): boolean | null {
  const { host, signals } = getCurrentHostCapabilities()
  if (signals.alwaysOnTop.kind !== 'live')
    return null
  return host === 'linux-wayland' ? linux?.keepAboveOf(window) ?? null : window.isAlwaysOnTop()
}

/** Whether the app places this window through KWin: KWin runs a native Wayland session with a ready bridge. */
export function placesThroughKWin(window: object): boolean {
  return linux?.kwinRoute(window) ?? false
}

/**
 * Where the compositor cursor puts the point of a window that a gesture moves, in whole pixels.
 *
 * `grip` is the pressed point, measured from the point that the gesture moves: from the top left corner for a drag,
 * and from the held edges for a resize. A native Wayland renderer counts its pointer events from its own window, so a
 * window that follows them moves what it follows, and it swings between the pointer and the screen origin.
 *
 * `null` while the compositor cursor is not live: skip the step. `undefined` for a window that the app does not place
 * through KWin: use the renderer's own values.
 */
export function readHeldPoint(window: object, grip: Point): Point | null | undefined {
  if (!placesThroughKWin(window))
    return undefined
  const cursor = readCursor()
  // The compositor cursor and the grip can hold fractions.
  return cursor && { x: Math.round(cursor.x - grip.x), y: Math.round(cursor.y - grip.y) }
}

/**
 * Bounds for a renderer. While the origin is not live, renderers receive
 * Electron's bounds and use only the size, as they always have. While it is
 * live, a window without a readable rectangle reads `null`; the bounds loop
 * forwards that, and the renderer drops its cached origin's availability.
 */
export function readRendererWindowBounds(window: CoordinateWindow): Rectangle | null {
  return windowOriginTrusted() ? readWindowRect(window) : window.getBounds()
}

export function readDisplays(): Display[] {
  if (owners().displays === 'electron')
    return screen.getAllDisplays()
  return linux?.mappedDisplays() ?? screen.getAllDisplays()
}

/**
 * The displays that the host vouches for, or `null`. Unlike {@link readDisplays} it never falls back to displays whose
 * arrangement is a guess, and it is also `null` when the compositor could mean either of two alike displays. `workArea`
 * is `null` where a compositor owns the arrangement: native Wayland tells no app which part of a display the panels
 * cover, so Electron returns the whole display there. A window that covers `bounds` covers the work area too.
 */
export function readVerifiedDisplays(): (Pick<Display, 'id' | 'bounds' | 'scaleFactor'> & { workArea: Rectangle | null })[] | null {
  if (getCurrentHostCapabilities().signals.displayOrigins.kind !== 'live')
    return null
  if (owners().displays === 'electron')
    return screen.getAllDisplays()
  return linux?.identifiedDisplays()?.map(display => ({ ...display, workArea: null })) ?? null
}

export function readPrimaryDisplay(): Display {
  const primary = screen.getPrimaryDisplay()
  if (owners().displays === 'electron')
    return primary
  return readDisplays().find(display => display.id === primary.id) ?? primary
}

function distanceToRect(point: Point, rect: Rectangle) {
  const dx = Math.max(rect.x - point.x, 0, point.x - (rect.x + rect.width))
  const dy = Math.max(rect.y - point.y, 0, point.y - (rect.y + rect.height))
  return Math.hypot(dx, dy)
}

export function displayNearestPoint(point: Point): Display {
  if (owners().displays === 'electron')
    return screen.getDisplayNearestPoint(point)
  const displays = readDisplays()
  return displays.reduce((best, display) => distanceToRect(point, display.bounds) < distanceToRect(point, best.bounds) ? display : best, displays[0]!)
}

/** The display that holds most of `rect`, or the one nearest its center when none does, like Electron's `getDisplayMatching`. */
export function displayMatching(rect: Rectangle): Display {
  if (owners().displays === 'electron')
    return screen.getDisplayMatching(rect)
  const overlapping = readDisplays().filter(({ bounds }) => rect.x < bounds.x + bounds.width && bounds.x < rect.x + rect.width
    && rect.y < bounds.y + bounds.height && bounds.y < rect.y + rect.height)
  return findDominantDisplayArea(rect, overlapping) ?? displayNearestPoint({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 })
}

/** A hidden origin cannot identify the window's display. */
export function displayForWindow(window: CoordinateWindow): Display {
  const rect = readWindowRect(window)
  return rect ? displayMatching(rect) : readPrimaryDisplay()
}
