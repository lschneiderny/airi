import type { BrowserWindow, Rectangle, RenderProcessGoneDetails } from 'electron'

import type { ElectronGodotStageState } from '../../../../shared/eventa'
import type { PageReport } from '../../../../shared/window-history/page-report'
import type { WindowHistoryBodyRecord } from '../../../../shared/window-history/recording'
import type { GodotStageManager } from '../godot-stage'
import type { WindowGeometry } from './movement'
import type { PageState } from './pages'
import type { WindowHistorySession } from './session'

import { app, BrowserWindow as ElectronBrowserWindow } from 'electron'
import { isEqual } from 'es-toolkit'

import { onWindowClosed } from '../../../libs/electron/on-window-closed'
import { onWindowRoleRegistered, windowIdentityOf } from '../../../windows/shared/identity'
import { observeUiActions } from '../../../windows/shared/ui-action'
import { onWindowMovement } from '../../../windows/shared/window-movement'
import { observeWindowOperations } from '../../../windows/shared/window-operation'
import { onCoordinatesChange, onPlacementSent, placesThroughKWin, readAlwaysOnTop, readVerifiedDisplays, readWindowGeometry } from '../../electron/coordinates'
import { getCurrentHostCapabilities } from '../../electron/host-capabilities'
import { UiActions } from './actions'
import { WindowMovement } from './movement'
import { WindowOperations } from './operations'
import { WindowPages } from './pages'

type RecordOf<Type extends WindowHistoryBodyRecord['type']> = Extract<WindowHistoryBodyRecord, { type: Type }>
type Without<Record, Key extends PropertyKey> = Record extends unknown ? Omit<Record, Key> : never

/** A record without its sequence number, which the writer assigns. */
export type WindowObservation = Without<RecordOf<'window-created' | 'window-changed' | 'window-loaded' | 'window-crashed' | 'geometry-changed' | 'displays-changed' | 'external-stage-changed' | 'operation-requested' | 'operation-finished' | 'navigation' | 'dialog' | 'action'>, 'seq'>

/** The facts that a `baseline` and a `marker` share, with the time at which they were read. */
export type WindowSnapshot = Omit<RecordOf<'baseline'>, 'type' | 'seq'>

export type ExternalStageSource = Pick<GodotStageManager, 'getStatus' | 'subscribe'>

type WindowState = RecordOf<'window-created'>['window']
type WindowChange = RecordOf<'window-changed'>['change']
type CrashReason = RecordOf<'window-crashed'>['reason']
type ExternalStageState = WindowSnapshot['externalStage']
type Displays = WindowSnapshot['displays']

/** What only events tell, because Electron has no way to ask for it later. */
interface EventState {
  load: WindowState['load']
  responsive: WindowState['responsive']
}

interface TrackedWindow {
  state: EventState
  movement: WindowMovement
  operations: WindowOperations
  /** Compares the facts that no event of the window reports on every host. */
  compare: () => void
  untrack: () => void
}

/** The network error of a load that something stopped, such as the next navigation. */
const ERR_ABORTED = -3

const CRASH_REASONS: Record<RenderProcessGoneDetails['reason'], CrashReason> = {
  'clean-exit': 'clean-exit',
  'abnormal-exit': 'abnormal-exit',
  'killed': 'killed',
  'crashed': 'crashed',
  'oom': 'oom',
  'launch-failed': 'launch-failed',
  'integrity-failure': 'integrity-failure',
  'memory-eviction': 'memory-eviction',
}

const EXTERNAL_STAGE_STATES: Record<ElectronGodotStageState, ExternalStageState> = {
  stopped: 'stopped',
  starting: 'starting',
  running: 'running',
  stopping: 'stopping',
  error: 'failed',
}

/** The Wayland window protocol lets an app ask to be minimized, but never tells it whether it is. */
function minimizedObservable(): boolean {
  return getCurrentHostCapabilities().host !== 'linux-wayland'
}

/** Whether the user can have `window` in front of them: not hidden, and not minimized where the host tells that. */
export function isShown(window: BrowserWindow): boolean {
  return visibilityOf(window) === 'shown'
}

/** On Wayland, a minimized window counts as shown. */
export function visibilityOf(window: BrowserWindow): 'shown' | 'hidden' | 'minimized' {
  if (minimizedObservable() && window.isMinimized())
    return 'minimized'
  return window.isVisible() ? 'shown' : 'hidden'
}

/** The state of a window before its first event. */
function readEventState(window: BrowserWindow): EventState {
  const { webContents } = window
  if (webContents.isDestroyed())
    return { load: 'unavailable', responsive: 'unavailable' }
  if (webContents.isCrashed())
    return { load: 'crashed', responsive: 'unavailable' }
  return { load: webContents.isLoadingMainFrame() ? 'loading' : 'unavailable', responsive: 'unavailable' }
}

/**
 * Observes AIRI's own windows for window history, in the closed vocabulary of format 1.
 *
 * Between `start` and `stop` it reports each change as it happens. Otherwise it listens to nothing but the reports of
 * the pages, of which it keeps only the latest codes for `snapshot`. It never records a title, a URL, an Electron id, or an event argument that can hold text. Sizes,
 * positions, displays and pins come only from the owner of the coordinates, which knows what the host can vouch for.
 */
export class WindowObservations {
  readonly #session: WindowHistorySession
  readonly #stoppers: (() => void)[] = []
  readonly #tracked = new Map<BrowserWindow, TrackedWindow>()
  readonly #pages = new WindowPages()
  readonly #actions = new UiActions({
    now: () => this.#session.now(),
    destinationOf: window => this.destinationOf(window as BrowserWindow),
    report: record => this.#observe?.(record),
  })

  /** Electron's display ids can identify a monitor, so records use numbers of this session. */
  readonly #displayNumbers = new Map<number, number>()
  /** The last operation number of the session. */
  #operations = 0
  /**
   * Windows whose constructor still runs. Electron announces a window before the constructor returns, so before its
   * role is registered. Such a window is in no snapshot, and `window-created` holds its state from after the constructor.
   */
  readonly #arriving = new Map<BrowserWindow, NodeJS.Immediate>()
  #observe: ((observation: WindowObservation) => void) | undefined
  #externalStage: ExternalStageSource | undefined
  #unsubscribeExternalStage: (() => void) | undefined

  constructor(session: WindowHistorySession) {
    this.#session = session
  }

  /**
   * Calls `observe` for every change from now on, in the event that caused it, so `observe` must not block or throw.
   * Windows that are open already are not announced: take a `snapshot` next, in the same task. A second start replaces
   * the first.
   */
  start(observe: (observation: WindowObservation) => void): void {
    this.stop()
    this.#observe = observe

    const onCreated = (_event: unknown, window: BrowserWindow): void => {
      this.#arriving.set(window, setImmediate(() => this.#arrive(window)))
    }
    app.on('browser-window-created', onCreated)
    this.#stoppers.push(
      () => app.off('browser-window-created', onCreated),
      onWindowRoleRegistered((registered) => {
        for (const window of this.#arriving.keys()) {
          if (window === registered)
            this.#arrive(window)
        }
      }),
    )
    let displays = this.#displays()
    this.#stoppers.push(onWindowMovement((moving, cause) => {
      const tracked = this.#tracked.get(moving as BrowserWindow)
      if (!tracked)
        return
      if (cause === 'drag' || cause === 'resize')
        tracked.operations.yieldTo(cause)
      if (cause)
        tracked.movement.begin(cause)
      else
        tracked.movement.end()
    }), observeUiActions(request => this.#actions.begin(request)), observeWindowOperations((window, request, step) => this.#tracked.get(window as BrowserWindow)?.operations.begin(request, step)), onPlacementSent((window, rect, operation) => this.#tracked.get(window as BrowserWindow)?.operations.sent(rect, operation)), onCoordinatesChange(() => {
      const next = this.#displays()
      if (!isEqual(next, displays)) {
        displays = next
        this.#observe?.({ type: 'displays-changed', ...this.#session.now(), displays })
      }
      for (const { compare } of this.#tracked.values())
        compare()
    }))
    for (const window of this.#openWindows())
      this.#track(window, readEventState(window))
    this.#followExternalStage(this.#externalStageState())
  }

  /**
   * Reports each action, operation and movement under way as cancelled. Call it before a `stop` whose history should hold
   * them, and before a clear, so that no later record holds a place or names an operation from before it.
   */
  cutMovements(): void {
    this.#actions.cut()
    for (const { movement, operations } of this.#tracked.values()) {
      operations.cut()
      movement.cut()
    }
  }

  /** Removes every listener. `observe` is not called again. */
  stop(): void {
    this.#observe = undefined
    this.#actions.dispose()
    this.#unsubscribeExternalStage?.()
    this.#unsubscribeExternalStage = undefined
    for (const stop of this.#stoppers.splice(0))
      stop()
    for (const timer of this.#arriving.values())
      clearImmediate(timer)
    this.#arriving.clear()
    for (const { untrack } of this.#tracked.values())
      untrack()
    this.#tracked.clear()
  }

  /** Connects the owner of the Godot stage, which starts later than a recording can. Until then its state is `unavailable`. */
  attachExternalStage(stage: ExternalStageSource): void {
    const before = this.#externalStageState()
    this.#unsubscribeExternalStage?.()
    this.#externalStage = stage
    if (this.#observe)
      this.#followExternalStage(before)
  }

  /** Takes a report that the page of `window` sent, also while nothing is recorded. */
  receivePageReport(window: BrowserWindow, report: PageReport): void {
    if (!this.#pages.receive(window, report))
      return
    const { sequence: _, ...facts } = report
    this.#observe?.({ ...this.#session.now(), window: windowIdentityOf(window), ...facts })
    this.#actions.update()
  }

  /** The page that `window` shows, as it last reported, also while nothing is recorded. */
  destinationOf(window: BrowserWindow): PageState['destination'] {
    return this.#pages.stateOf(window).destination
  }

  /** See {@link WindowPages.documentOf}. */
  documentOf(window: BrowserWindow): object | null {
    return this.#pages.documentOf(window)
  }

  /** The state of every open window now, also while nothing is recorded. */
  snapshot(): WindowSnapshot {
    return {
      ...this.#session.now(),
      windows: this.#openWindows()
        .map(window => this.#stateOf(window, this.#tracked.get(window)?.state ?? readEventState(window)))
        .sort((a, b) => a.id - b.id),
      displays: this.#displays(),
      externalStage: this.#externalStageState(),
    }
  }

  #displays(): Displays {
    const displays = readVerifiedDisplays()
    if (!displays)
      return 'unavailable'
    return displays.map(({ id, bounds, workArea, scaleFactor }) => ({
      id: this.#displayNumberOf(id),
      bounds: rectangleOf(bounds),
      workArea: workArea ? rectangleOf(workArea) : 'unavailable' as const,
      scale: scaleFactor,
    })).sort((a, b) => a.id - b.id)
  }

  #displayNumberOf(id: number): number {
    const number = this.#displayNumbers.get(id) ?? this.#displayNumbers.size + 1
    this.#displayNumbers.set(id, number)
    return number
  }

  #openWindows(): BrowserWindow[] {
    return ElectronBrowserWindow.getAllWindows().filter(window => !window.isDestroyed() && !this.#arriving.has(window))
  }

  #arrive(window: BrowserWindow): void {
    clearImmediate(this.#arriving.get(window))
    this.#arriving.delete(window)
    if (window.isDestroyed())
      return
    const state = readEventState(window)
    this.#track(window, state)
    this.#observe?.({ type: 'window-created', ...this.#session.now(), window: this.#stateOf(window, state) })
  }

  #track(window: BrowserWindow, state: EventState): void {
    const { webContents } = window
    const change = (change: WindowChange): void => {
      this.#observe?.({ type: 'window-changed', ...this.#session.now(), window: windowIdentityOf(window), change })
      this.#actions.update()
    }
    const loaded = (outcome: RecordOf<'window-loaded'>['outcome']): void => {
      this.#observe?.({ type: 'window-loaded', ...this.#session.now(), window: windowIdentityOf(window), outcome })
    }

    const movement = new WindowMovement({
      read: () => geometryOf(window),
      elapsedMs: () => this.#session.now().elapsedMs,
      reportsLate: () => placesThroughKWin(window),
      report: (summary) => {
        // The last step of a resize by hand becomes its operation here, before the record that names it.
        const operation = summary.operation ?? (summary.cause === 'resize' ? this.#tracked.get(window)?.operations.completeGesture() : null) ?? null
        this.#observe?.({ type: 'geometry-changed', ...this.#session.now(), window: windowIdentityOf(window), ...summary, operation })
      },
    })
    const operations = new WindowOperations({
      window,
      movement,
      nextNumber: () => this.#operations += 1,
      displayNumberOf: id => this.#displayNumberOf(id),
      elapsedMs: () => this.#session.now().elapsedMs,
      now: () => this.#session.now(),
      report: facts => this.#observe?.({ ...facts, window: windowIdentityOf(window) }),
      layoutFinished: layout => this.#observe?.({ ...layout, type: 'action', window: null, action: 'apply-window-layout' }),
    })
    /** The movement reads first, so that it holds the change that confirms an operation. */
    const updateGeometry = (): void => {
      movement.update()
      operations.update()
    }
    let alwaysOnTop = readAlwaysOnTop(window)
    const compare = (): void => {
      if (window.isDestroyed())
        return
      movement.update()
      const next = readAlwaysOnTop(window)
      if (next !== alwaysOnTop) {
        alwaysOnTop = next
        if (next === null)
          change('always-on-top-unavailable')
        else
          change(next ? 'always-on-top-enabled' : 'always-on-top-disabled')
      }
      operations.update()
    }

    const windowListeners = {
      'show': () => change('shown'),
      'hide': () => change('hidden'),
      'focus': () => change('focused'),
      'blur': () => change('blurred'),
      'minimize': () => minimizedObservable() && change('minimized'),
      'restore': () => minimizedObservable() && change('restored'),
      'maximize': () => change('maximized'),
      'unmaximize': () => change('unmaximized'),
      'enter-full-screen': () => change('fullscreen-entered'),
      'leave-full-screen': () => change('fullscreen-left'),
      'always-on-top-changed': compare,
      'move': updateGeometry,
      'resize': updateGeometry,
      // macOS and Windows announce each step by the user's hand. Only the end of a resize has its own event on both:
      // on macOS, `moved` is another name for `move`.
      'will-move': () => {
        operations.yieldTo('drag')
        movement.begin('drag')
      },
      'will-resize': () => {
        operations.yieldTo('resize')
        movement.begin('resize')
      },
      'resized': () => movement.end(),
      'unresponsive': () => {
        state.responsive = false
        change('unresponsive')
      },
      'responsive': () => {
        state.responsive = true
        change('responsive')
      },
    }

    const failLoad = (errorCode: number, isMainFrame: boolean): void => {
      if (!isMainFrame)
        return
      if (errorCode !== ERR_ABORTED) {
        state.load = 'failed'
        loaded('failed')
        return
      }
      // The stopped load can have made way for the next one, or have left the previous page in place.
      state.load = webContents.isLoadingMainFrame() ? 'loading' : 'unavailable'
      loaded('cancelled')
    }
    const contentsListeners = {
      'did-start-navigation': ({ isMainFrame, isSameDocument }: { isMainFrame: boolean, isSameDocument: boolean }) => {
        if (!isMainFrame || isSameDocument)
          return
        state.load = 'loading'
        change('load-started')
      },
      // The page can go to another parameter of the same page, which it does not report.
      'did-navigate-in-page': () => this.#actions.update(),
      'did-finish-load': () => {
        // After a failure, this is Chromium's own error page.
        if (state.load === 'failed')
          return
        state.load = 'loaded'
        loaded('succeeded')
      },
      'did-fail-load': (_event: unknown, errorCode: number, _description: string, _url: string, isMainFrame: boolean) => failLoad(errorCode, isMainFrame),
      // Electron reports a navigation that was stopped before its page arrived only here, and any other failure in both.
      'did-fail-provisional-load': (_event: unknown, errorCode: number, _description: string, _url: string, isMainFrame: boolean) => {
        if (errorCode === ERR_ABORTED)
          failLoad(errorCode, isMainFrame)
      },
      'did-stop-loading': () => {
        // A cancelled load can still count as loading when its failure arrives. Here only a load that replaced it does.
        if (state.load === 'loading' && !webContents.isLoadingMainFrame())
          state.load = 'unavailable'
      },
      'render-process-gone': (_event: unknown, { reason }: RenderProcessGoneDetails) => {
        state.load = 'crashed'
        state.responsive = 'unavailable'
        this.#observe?.({
          type: 'window-crashed',
          ...this.#session.now(),
          window: windowIdentityOf(window),
          reason: Object.hasOwn(CRASH_REASONS, reason) ? CRASH_REASONS[reason] : 'other',
        })
      },
    }

    const offWindow = listen(window, windowListeners)
    const offContents = listen(webContents, contentsListeners)
    const offClosed = onWindowClosed(window, () => {
      offWindow()
      offContents()
      this.#tracked.delete(window)
      operations.cut()
      movement.cut()
      change('closed')
    })
    this.#tracked.set(window, {
      state,
      movement,
      operations,
      compare,
      untrack: () => {
        operations.dispose()
        movement.dispose()
        offClosed()
        offWindow()
        offContents()
      },
    })
  }

  #externalStageState(): ExternalStageState {
    return this.#externalStage ? EXTERNAL_STAGE_STATES[this.#externalStage.getStatus().state] : 'unavailable'
  }

  /** `last` is the state that the history already holds. The stage repeats a state when only its other fields change. */
  #followExternalStage(last: ExternalStageState): void {
    const report = (): void => {
      const state = this.#externalStageState()
      if (state === last || state === 'unavailable')
        return
      last = state
      this.#observe?.({ type: 'external-stage-changed', ...this.#session.now(), state })
    }
    // The stage repeats its state inside `subscribe`. That report waits until `stop` can remove the listener, because
    // the observer can stop the recording in it.
    let subscribed = false
    this.#unsubscribeExternalStage = this.#externalStage?.subscribe(() => subscribed && report())
    subscribed = true
    report()
  }

  #stateOf(window: BrowserWindow, { load, responsive }: EventState): WindowState {
    const { destination, dialogs } = this.#pages.stateOf(window)
    return {
      ...windowIdentityOf(window),
      visible: window.isVisible(),
      focused: window.isFocused(),
      minimized: minimizedObservable() ? window.isMinimized() : 'unavailable',
      maximized: window.isMaximized(),
      fullscreen: window.isFullScreen(),
      alwaysOnTop: readAlwaysOnTop(window) ?? 'unavailable',
      responsive,
      load,
      ...geometryOf(window),
      destination,
      dialogs,
    }
  }
}

function geometryOf(window: BrowserWindow): WindowGeometry {
  const { size, position } = readWindowGeometry(window)
  return { size, position: position ?? 'unavailable' }
}

/** Only the four numbers, because Electron can add fields to its objects. */
function rectangleOf({ x, y, width, height }: Rectangle): Rectangle {
  return { x, y, width, height }
}

function listen(emitter: NodeJS.EventEmitter, listeners: Record<string, (...args: never[]) => void>): () => void {
  const entries = Object.entries(listeners) as [string, (...args: unknown[]) => void][]
  for (const [event, listener] of entries)
    emitter.on(event, listener)
  return () => {
    for (const [event, listener] of entries)
      emitter.off(event, listener)
  }
}
