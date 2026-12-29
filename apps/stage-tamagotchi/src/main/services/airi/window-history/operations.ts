import type { BrowserWindow, Rectangle, Size } from 'electron'

import type { WindowHistoryBodyRecord } from '../../../../shared/window-history/recording'
import type { PlaceBeforeFullscreen, WindowOperation, WindowOperationRequest } from '../../../windows/shared/window-operation'
import type { WindowMovement } from './movement'

import { millisecondsInSecond } from 'date-fns/constants'
import { isEqual } from 'es-toolkit'
import { is } from 'valibot'

import { operationValue } from '../../../../shared/window-history/recording'
import { placementUnanswered, readAlwaysOnTop, readConfirmedSize, readCurrentWindowRect, showsPlacesLate } from '../../electron/coordinates'
import { MOVEMENT_QUIET_MS } from './movement'

type RecordOf<Type extends WindowHistoryBodyRecord['type']> = Extract<WindowHistoryBodyRecord, { type: Type }>
type Requested = RecordOf<'operation-requested'>
type Finished = RecordOf<'operation-finished'>
type OperationValue = Requested['target']

/** The parts of a record that belong to the operation itself. */
export type OperationFacts = Pick<Requested, 'type' | 'operation' | 'action' | 'target'> | Pick<Finished, 'type' | 'operation' | 'action' | 'outcome' | 'durationMs' | 'observed'>

interface WindowOperationsOptions {
  window: BrowserWindow
  movement: Pick<WindowMovement, 'attribute' | 'release'>
  /** Counts the operations of the session. */
  nextNumber: () => number
  /** The number that stands for Electron's display id in the records of the session. */
  displayNumberOf: (id: number) => number
  /** Milliseconds from a clock that never moves back. */
  elapsedMs: () => number
  report: (facts: OperationFacts) => void
}

/** Operations on different properties of a window do not supersede each other. Every action but the pin sets its place. */
type Channel = 'place' | 'pin'

interface Gesture {
  /** The host can refuse a step after the next one replaced it, and that refuses the whole gesture. */
  refused: boolean
  /** When no other step can join it, on the clock of `elapsedMs`. */
  overAtMs: number
}

interface Tracked {
  readonly request: WindowOperationRequest
  readonly target: OperationValue
  /** `null` while more steps of its gesture can come. Nothing is recorded until then. */
  opened: { number: number, atMs: number } | null
  applied: boolean
  /** Shared by the steps of one gesture. Any other operation has its own. */
  readonly gesture: Gesture
  timer: NodeJS.Timeout | undefined
  /** On the clock of `elapsedMs`. A busy main process runs `timer` later than this. */
  expiresAtMs: number
}

interface Reading {
  observed: Finished['observed']
  /** Whether the host vouches for the property that the operation sets. */
  trusted: boolean
}

const DEFAULT_DEADLINE_MS = millisecondsInSecond

/**
 * Follows what AIRI asks of one window until a trusted reading shows it, or until it is certain that none will.
 *
 * It never polls: it reads when the host answers, when the window or the coordinates change, and at the deadline.
 */
export class WindowOperations {
  readonly #current = new Map<Channel, Tracked>()
  /** The resize by hand that the next step can go on with. A lost position records its first part before it is over. */
  #resize: Gesture | undefined
  /**
   * Requests that ended before the host showed them, oldest first. The host can still show them, so a reading that
   * matches the current request can be from before them. Each counts for as long as a request has by default.
   */
  #unshown: { request: Tracked, endedAtMs: number }[] = []
  /** The last size and place that the host vouched for, to notice a new one. */
  #shown: { size: Size | null, rect: Rectangle | null } = { size: null, rect: null }
  /** Only for the end of the mode. No request and no record holds it, so it goes away with the observation. */
  #beforeFullscreen: PlaceBeforeFullscreen | null = null

  constructor(private readonly options: WindowOperationsOptions) {
    this.#followShown()
  }

  /** Returns `undefined` for a target that no record can hold, such as a number that a page made up. */
  begin(request: WindowOperationRequest, step: boolean): WindowOperation | undefined {
    const target = this.#targetOf(request)
    if (!is(operationValue, target))
      return undefined

    this.#followShown()
    const channel = channelOf(request)
    const previous = this.#current.get(channel)
    // A step replaces the step before it, and only the last one of a gesture is an operation.
    if (previous && step && !this.#gestureOver(previous)) {
      clearTimeout(previous.timer)
      this.#keepUnshown(previous)
    }
    else if (previous) {
      this.#end(previous, 'superseded')
    }
    if (request.action === 'fullscreen' && request.target.enabled)
      this.#beforeFullscreen = request.readPlace()

    const nowMs = this.options.elapsedMs()
    this.#unshown = this.#unshown.filter(({ endedAtMs }) => nowMs - endedAtMs < DEFAULT_DEADLINE_MS)
    const gesture = step && this.#resize && nowMs < this.#resize.overAtMs ? this.#resize : { refused: false, overAtMs: 0 }
    const tracked: Tracked = { request, target, opened: null, applied: false, gesture, timer: undefined, expiresAtMs: Infinity }
    this.#current.set(channel, tracked)
    if (channel === 'place')
      this.#resize = step ? gesture : undefined
    if (step) {
      gesture.overAtMs = nowMs + MOVEMENT_QUIET_MS
      tracked.timer = setTimeout(() => this.#open(tracked), MOVEMENT_QUIET_MS)
    }
    else {
      this.#open(tracked)
    }

    return {
      applied: () => {
        tracked.applied = true
        this.#check(tracked)
      },
      withdrawn: () => {
        tracked.applied = false
      },
      failed: () => {
        tracked.gesture.refused = true
        const current = this.#current.get(channel)
        if (current?.gesture === tracked.gesture && !this.#expireIfLate(current))
          this.#finish(current, 'failed')
      },
      end: outcome => this.#end(tracked, outcome),
      extend: (deadlineMs) => {
        if (tracked.opened && this.#isCurrent(tracked) && !this.#expireIfLate(tracked))
          this.#expireIn(tracked, deadlineMs)
      },
    }
  }

  /** Compares every operation with the window. Call it whenever a reading can have changed. */
  update(): void {
    this.#followShown()
    for (const tracked of this.#current.values())
      this.#check(tracked)
  }

  /** The user takes hold of the window. The steps of a resize under way are not another gesture. */
  yieldTo(gesture: 'drag' | 'resize'): void {
    const tracked = this.#current.get('place')
    if (tracked && (this.#gestureOver(tracked) || gesture === 'drag'))
      this.#end(tracked, 'superseded')
    // The steps of a drag ask for places too, and the host shows them after everything from before.
    if (gesture === 'drag')
      this.#unshown = []
  }

  /** Records the operation of a gesture whose movement just ended, and returns its number. */
  completeGesture(): number | null {
    const tracked = this.#current.get('place')
    return tracked && !tracked.opened ? this.#open(tracked) : null
  }

  /** Reports every operation under way as cancelled. After it, no answer of the host and no earlier place is recorded. */
  cut(): void {
    for (const tracked of this.#current.values())
      this.#end(tracked, 'cancelled')
    this.#resize = undefined
    this.#beforeFullscreen = null
  }

  dispose(): void {
    for (const { timer } of this.#current.values())
      clearTimeout(timer)
    this.#current.clear()
    this.#unshown = []
    this.#resize = undefined
    this.#beforeFullscreen = null
  }

  #isCurrent(tracked: Tracked): boolean {
    return this.#current.get(channelOf(tracked.request)) === tracked
  }

  /** Records the request and nothing about its outcome. */
  #request(tracked: Tracked): number {
    const { request, target } = tracked
    const number = this.options.nextNumber()
    tracked.opened = { number, atMs: this.options.elapsedMs() }
    this.#expireIn(tracked, request.deadlineMs ?? DEFAULT_DEADLINE_MS)
    if (movesWindow(request))
      this.options.movement.attribute(number, completesGesture(request))
    this.options.report({ type: 'operation-requested', operation: number, action: request.action, target })
    return number
  }

  #open(tracked: Tracked): number {
    const number = this.#request(tracked)
    if (tracked.gesture.refused)
      this.#finish(tracked, 'failed')
    else
      this.#check(tracked)
    return number
  }

  #expireIn(tracked: Tracked, deadlineMs: number): void {
    clearTimeout(tracked.timer)
    tracked.expiresAtMs = this.options.elapsedMs() + deadlineMs
    tracked.timer = setTimeout(() => {
      this.#check(tracked)
      this.#expire(tracked)
    }, deadlineMs)
  }

  /** Whether no other step can join the gesture of `tracked`, also when its quiet time passed before its timer ran. */
  #gestureOver(tracked: Tracked): boolean {
    return tracked.opened !== null || this.options.elapsedMs() >= tracked.gesture.overAtMs
  }

  /**
   * Takes each new size or place for the work of the earliest request that it matches. Nothing from before that one can
   * show any more, and what was asked for after it still can.
   */
  #followShown(): void {
    const { window } = this.options
    if (window.isDestroyed() || !showsPlacesLate())
      return
    const [size, rect] = [readConfirmedSize(window), readCurrentWindowRect(window)]
    const resized = isNew(size, this.#shown.size)
    const moved = isNew(rect, this.#shown.rect)
    this.#shown = { size: resized ? size : this.#shown.size ?? size, rect: moved ? rect : this.#shown.rect ?? rect }
    if (!this.#unshown.length || (!resized && !moved))
      return
    const current = this.#current.get('place')
    const requests = [...this.#unshown.map(({ request }) => request), ...current ? [current] : []]
    this.#unshown.splice(0, 1 + requests.findIndex((request) => {
      const { observed, trusted } = this.#read(request)
      return (request.target.property === 'size' ? resized : moved) && trusted && matches(request.target, observed)
    }))
  }

  #keepUnshown(request: Tracked): void {
    if (movesWindow(request.request) && showsPlacesLate())
      this.#unshown.push({ request, endedAtMs: this.options.elapsedMs() })
  }

  /** Whether an earlier request for something else can still show after the reading of now. */
  #isAmbiguous(tracked: Tracked): boolean {
    return movesWindow(tracked.request) && this.#unshown.some(({ request }) => !isEqual(request.target, tracked.target))
  }

  #expire(tracked: Tracked): void {
    const { observed, trusted } = this.#read(tracked)
    // A match without an answer can be a reading from before the request, and a late one says nothing about the deadline.
    this.#finish(tracked, trusted && !matches(tracked.target, observed) ? 'timed-out' : 'unverifiable')
  }

  /** Returns whether the time was up already, for whatever a busy main process handles before the timer. */
  #expireIfLate(tracked: Tracked): boolean {
    if (this.options.elapsedMs() <= tracked.expiresAtMs)
      return false
    this.#expire(tracked)
    return true
  }

  #check(tracked: Tracked): void {
    if (!tracked.opened || !this.#isCurrent(tracked) || this.#expireIfLate(tracked) || !tracked.applied)
      return
    if (this.#isAmbiguous(tracked))
      return
    // The host can still refuse an earlier step of the gesture, also after Electron took the last one.
    if (tracked.request.action === 'resize' && placementUnanswered(this.options.window))
      return
    const { observed, trusted } = this.#read(tracked)
    if (trusted && matches(tracked.target, observed))
      this.#finish(tracked, 'succeeded')
  }

  /**
   * Ends an operation from outside. A gesture that has not ended yet was still a request, and it is unfinished even if
   * its last step shows already. What the host refused stays refused, and what was over before stays as it was.
   */
  #end(tracked: Tracked, outcome: 'cancelled' | 'superseded'): void {
    if (!this.#isCurrent(tracked))
      return
    if (!tracked.opened && this.#gestureOver(tracked))
      this.#open(tracked)
    else if (!tracked.opened)
      this.#request(tracked)
    if (!this.#expireIfLate(tracked))
      this.#finish(tracked, tracked.gesture.refused ? 'failed' : outcome)
  }

  #finish(tracked: Tracked, outcome: Finished['outcome']): void {
    if (!tracked.opened || !this.#isCurrent(tracked))
      return
    clearTimeout(tracked.timer)
    this.#current.delete(channelOf(tracked.request))
    // A request whose time was up had its chance to show.
    if (outcome === 'superseded' || outcome === 'cancelled')
      this.#keepUnshown(tracked)
    const { number, atMs } = tracked.opened
    this.options.report({
      type: 'operation-finished',
      operation: number,
      action: tracked.request.action,
      outcome,
      durationMs: this.options.elapsedMs() - atMs,
      observed: this.#read(tracked).observed,
    })
    // A way out that AIRI gives up leaves the mode on, and it can still end at the place from before it.
    if (tracked.request.action === 'fullscreen' && !tracked.request.target.enabled && outcome !== 'cancelled')
      this.#beforeFullscreen = null
    if (movesWindow(tracked.request))
      this.options.movement.release(number, outcome === 'succeeded' && !completesGesture(tracked.request))
  }

  #targetOf({ target }: WindowOperationRequest): OperationValue {
    switch (target.property) {
      case 'position': return { property: 'position', x: target.x, y: target.y }
      case 'size': return { property: 'size', width: target.width, height: target.height }
      case 'bounds': return { property: 'bounds', x: target.x, y: target.y, width: target.width, height: target.height }
      case 'display': return { property: 'display', display: this.options.displayNumberOf(target.display) }
      case 'fullscreen':
      case 'always-on-top': return { property: target.property, enabled: target.enabled }
    }
  }

  #read({ request }: Tracked): Reading {
    const { window } = this.options
    if (window.isDestroyed())
      return { observed: 'unavailable', trusted: false }
    switch (request.action) {
      case 'pin': {
        const enabled = readAlwaysOnTop(window)
        return enabled === null ? { observed: 'unavailable', trusted: false } : { observed: { property: 'always-on-top', enabled }, trusted: true }
      }
      case 'fullscreen': {
        const enabled = request.read(this.#beforeFullscreen)
        return enabled === null ? { observed: 'unavailable', trusted: false } : { observed: { property: 'fullscreen', enabled }, trusted: true }
      }
      case 'display-hand-off': {
        const display = request.read()
        return display === null
          ? { observed: 'unavailable', trusted: false }
          : { observed: { property: 'display', display: this.options.displayNumberOf(display) }, trusted: true }
      }
      default: {
        const { property } = request.target
        const size = readConfirmedSize(window)
        if (!size)
          return { observed: 'unavailable', trusted: false }
        const rect = readCurrentWindowRect(window)
        if (property === 'size' || !rect)
          return { observed: { property: 'size', ...size }, trusted: property === 'size' }
        const { x, y } = rect
        return { observed: property === 'position' ? { property, x, y } : { property, x, y, ...size }, trusted: true }
      }
    }
  }
}

function channelOf({ action }: WindowOperationRequest): Channel {
  return action === 'pin' ? 'pin' : 'place'
}

function movesWindow(request: WindowOperationRequest): boolean {
  return channelOf(request) === 'place'
}

/** The movement of a gesture ends with the gesture, not with the operation that completes it. */
function completesGesture(request: WindowOperationRequest): boolean {
  return request.action === 'resize' || ('gesture' in request && request.gesture === true)
}

/** Within the same pixel, because a scaled display can put a window between two. */
function hasValues(read: object, wanted: object): boolean {
  const values = new Map<string, unknown>(Object.entries(read))
  return Object.entries(wanted).every(([key, value]) => {
    const other = values.get(key)
    return typeof value === 'number' && typeof other === 'number' ? Math.abs(value - other) < 1 : value === other
  })
}

function matches(target: OperationValue, observed: Finished['observed']): boolean {
  return observed !== 'unavailable' && hasValues(observed, target)
}

/** Whether the host shows something else than before. It does not say so while it vouches for nothing. */
function isNew(shown: Size | Rectangle | null, last: Size | Rectangle | null): boolean {
  return shown !== null && last !== null && !hasValues(shown, last)
}
