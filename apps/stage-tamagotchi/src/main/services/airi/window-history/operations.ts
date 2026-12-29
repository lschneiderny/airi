import type { BrowserWindow, Rectangle, Size } from 'electron'

import type { WindowHistoryBodyRecord } from '../../../../shared/window-history/recording'
import type { PlaceBeforeFullscreen, WindowOperation, WindowOperationRequest } from '../../../windows/shared/window-operation'
import type { WindowMovement } from './movement'
import type { WindowHistoryInstant } from './session'

import { millisecondsInSecond } from 'date-fns/constants'
import { isEqual } from 'es-toolkit'
import { is } from 'valibot'

import { operationValue } from '../../../../shared/window-history/recording'
import { placementUnanswered, readAlwaysOnTop, readConfirmedSize, readCurrentWindowRect, setsSizeBeforePlacement, showsPlacesLate } from '../../electron/coordinates'
import { MOVEMENT_QUIET_MS } from './movement'

type RecordOf<Type extends WindowHistoryBodyRecord['type']> = Extract<WindowHistoryBodyRecord, { type: Type }>
type Requested = RecordOf<'operation-requested'>
type Finished = RecordOf<'operation-finished'>
type OperationValue = Requested['target']

/** The parts of a record that belong to the operation itself, with the instant from which its duration counts or ends. */
export type OperationFacts = WindowHistoryInstant & (Pick<Requested, 'type' | 'operation' | 'action' | 'target'> | Pick<Finished, 'type' | 'operation' | 'action' | 'outcome' | 'durationMs' | 'observed'>)

/** How a layout ended for the user, which is not a success when AIRI could ask only for a part of it. */
export type LayoutFacts = WindowHistoryInstant & Pick<Finished, 'operation' | 'outcome' | 'durationMs'>

interface WindowOperationsOptions {
  window: BrowserWindow
  movement: Pick<WindowMovement, 'attribute' | 'release'>
  /** Counts the operations of the session. */
  nextNumber: () => number
  /** The number that stands for Electron's display id in the records of the session. */
  displayNumberOf: (id: number) => number
  /** Milliseconds from a clock that never moves back. */
  elapsedMs: () => number
  /** The time for a record, with its `elapsedMs` from the same clock. */
  now: () => WindowHistoryInstant
  report: (facts: OperationFacts) => void
  /** Called after the record of a layout that the user chose in the tray. */
  layoutFinished: (layout: LayoutFacts) => void
}

/** Operations on different properties of a window do not supersede each other. Every action but the pin sets its place. */
type Channel = 'place' | 'pin'

interface Gesture {
  /** The host can refuse a step after the next one replaced it, and that refuses the whole gesture. */
  refused: boolean
  /** When no other step can join it, on the clock of `elapsedMs`. */
  overAtMs: number
}

/** A size or a place that AIRI asked the host for. */
interface Asked {
  readonly request: WindowOperationRequest
  readonly target: OperationValue
  /** The last time at which the host can have got it, on the clock of `elapsedMs`. */
  askedAtMs: number
  /** The placement that KWin got for it. Absent while it waits, and for what Electron alone takes. */
  sent?: Rectangle
}

interface Tracked extends Asked {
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

/** More than the host leaves unshown at a time, unless it does not show what AIRI asks for. */
const MAX_UNSHOWN = 32

/**
 * Follows what AIRI asks of one window until a trusted reading shows it, or until it is certain that none will.
 *
 * It never polls: it reads when the host answers, when the window or the coordinates change, and at the deadline.
 */
export class WindowOperations {
  readonly #current = new Map<Channel, Tracked>()
  /** By what the owner of each operation holds. */
  readonly #tracked = new WeakMap<object, Tracked>()
  /** The only way from there to here. It ends with the observation. */
  readonly #link: { operations?: WindowOperations } = { operations: this }
  /** The resize by hand that the next step can go on with. A lost position records its first part before it is over. */
  #resize: Gesture | undefined
  /**
   * What the host can still show, in the order in which it got it, with the current request. A reading that matches the
   * current request can be from before any of the others. Each counts for as long as a request has by default. No record
   * holds it.
   */
  #unshown: Asked[] = []
  /** Until when the host can show something that `#unshown` had no room for, or 0. No reading tells what it shows then. */
  #overflowEndsAtMs = 0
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
    const gesture = step && this.#resize && nowMs < this.#resize.overAtMs ? this.#resize : { refused: false, overAtMs: 0 }
    const tracked: Tracked = { request, target, askedAtMs: nowMs, opened: null, applied: false, gesture, timer: undefined, expiresAtMs: Infinity }
    this.#current.set(channel, tracked)
    if (channel === 'place') {
      this.#resize = step ? gesture : undefined
      this.#addUnshown(tracked)
    }
    if (step) {
      gesture.overAtMs = nowMs + MOVEMENT_QUIET_MS
      tracked.timer = setTimeout(() => this.#open(tracked), MOVEMENT_QUIET_MS)
    }
    else {
      this.#open(tracked)
    }

    const operation = WindowOperations.#handle(this.#link)
    this.#tracked.set(operation, tracked)
    return operation
  }

  /**
   * What the owner of an operation holds. The host keeps the last one of each window for as long as the window lives, and
   * it can get one after the recording stopped, so it holds nothing of the recording but `link`. A closure in `begin`
   * would hold everything there.
   */
  static #handle(link: { readonly operations?: WindowOperations }): WindowOperation {
    const operation: WindowOperation = {
      applied: () => tell((operations, tracked) => {
        tracked.applied = true
        operations.#check(tracked)
      }),
      withdrawn: () => tell((_operations, tracked) => {
        tracked.applied = false
      }),
      failed: () => tell((operations, tracked) => {
        tracked.gesture.refused = true
        const current = operations.#current.get(channelOf(tracked.request))
        if (current?.gesture === tracked.gesture && !operations.#expireIfLate(current))
          operations.#finish(current, 'failed')
      }),
      end: outcome => tell((operations, tracked) => operations.#end(tracked, outcome)),
      extend: deadlineMs => tell((operations, tracked) => {
        if (tracked.opened && operations.#isCurrent(tracked) && !operations.#expireIfLate(tracked))
          operations.#expireIn(tracked, deadlineMs)
      }),
    }
    function tell(change: (operations: WindowOperations, tracked: Tracked) => void): void {
      const { operations } = link
      if (!operations)
        return
      const tracked = operations.#tracked.get(operation)
      if (tracked)
        change(operations, tracked)
    }
    return operation
  }

  /**
   * KWin gets a placement now, for `operation` or as a step that is none. It counts from here on: one that had to wait
   * can come after a newer request, and then it can still move the window away from there.
   */
  sent(rect: Rectangle, operation?: object): void {
    this.#followShown()
    const tracked = operation && this.#tracked.get(operation)
    if (tracked)
      this.#unshown = this.#unshown.filter(asked => asked !== tracked)
    if (tracked && this.#isCurrent(tracked)) {
      tracked.sent = rect
      this.#addUnshown(tracked)
      return
    }
    const { x, y, width, height } = rect
    const target = { property: 'bounds' as const, x, y, width, height }
    this.#addUnshown({ request: { action: 'place', target }, target, askedAtMs: this.options.elapsedMs(), sent: rect })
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
    this.#link.operations = undefined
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
    // Open before `attribute`, so that a movement that ends there does not open it again.
    const opened = tracked.opened = { number, atMs: this.options.elapsedMs() }
    if (movesWindow(request))
      this.options.movement.attribute(number, completesGesture(request))
    // `attribute` can record the end of a movement, and the request comes after that.
    const now = this.options.now()
    opened.atMs = now.elapsedMs
    this.#expireIn(tracked, request.deadlineMs ?? DEFAULT_DEADLINE_MS)
    this.options.report({ ...now, type: 'operation-requested', operation: number, action: request.action, target })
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
   * Takes each new size or place for the work of the earliest request that it matches. What was asked for after that one
   * can still show, and nothing from before it can, with one exception: Electron can overtake KWin, so a size from
   * Electron says nothing about a placement that KWin got before it.
   */
  #followShown(): void {
    const { window } = this.options
    if (window.isDestroyed() || !showsPlacesLate())
      return
    const [size, rect] = [readConfirmedSize(window), readCurrentWindowRect(window)]
    const { size: lastSize, rect: lastRect } = this.#shown
    const resized = isNew(size, lastSize)
    const moved = isNew(rect, lastRect)
    this.#shown = { size: resized ? size : lastSize ?? size, rect: moved ? rect : lastRect ?? rect }
    if (!this.#unshown.length || this.#overflowEndsAtMs || (!resized && !moved))
      return
    const sizedFirst = setsSizeBeforePlacement(window)
    const index = this.#unshown.findIndex((asked, at) => {
      // Electron can have set the size alone, so only the whole rectangle tells that KWin did it.
      if (asked.sent && sizedFirst)
        return moved && rect && lastRect && hasValues(rect, asked.sent) && !this.#isSizedOnly(rect, lastRect, at)
      // A placement holds both, so without a position the size alone tells that KWin did it.
      if (asked.sent && size && !rect)
        return resized && hasValues(asked.sent, size)
      const { observed, trusted } = this.#read(asked)
      return (asked.target.property === 'size' ? resized : moved) && trusted && matches(asked.target, observed)
    })
    if (index < 0)
      return
    const kept = this.#unshown.slice(index + 1)
    if (!this.#unshown[index].sent)
      this.#unshown = [...this.#unshown.slice(0, index).filter(asked => asked.sent), ...kept]
    // A size that Electron took later can look the same, and then nothing tells which of them this is.
    else if (!size || !kept.some(asked => !asked.sent && matches(asked.target, { property: 'size', ...size })))
      this.#unshown = kept
  }

  /**
   * Whether `rect` can show the size that Electron set for a placement before the one at `index`, at a place where the
   * window was before that placement moved it.
   */
  #isSizedOnly(rect: Rectangle, lastRect: Rectangle, index: number): boolean {
    const sent = this.#unshown.slice(0, index).flatMap(asked => asked.sent ?? [])
    const sizedFor = sent.findIndex(({ width, height }) => hasValues(rect, { width, height }))
    return sizedFor >= 0 && [lastRect, ...sent.slice(0, sizedFor)].some(({ x, y }) => hasValues(rect, { x, y }))
  }

  #addUnshown(asked: Asked): void {
    if (!showsPlacesLate())
      return
    this.#forgetOld()
    asked.askedAtMs = this.options.elapsedMs()
    this.#unshown.push(asked)
    if (this.#unshown.length > MAX_UNSHOWN)
      this.#overflowEndsAtMs = this.#unshown.shift()!.askedAtMs + DEFAULT_DEADLINE_MS
  }

  /**
   * The host can still show a request after its end, so its time starts again. What it got after it stays after it, and
   * one that it showed already does not come back.
   */
  #keepUnshown(tracked: Tracked): void {
    tracked.askedAtMs = this.options.elapsedMs()
  }

  #forgetOld(): void {
    const nowMs = this.options.elapsedMs()
    const current = this.#current.get('place')
    this.#unshown = this.#unshown.filter(asked => asked === current || nowMs - asked.askedAtMs < DEFAULT_DEADLINE_MS)
    if (nowMs >= this.#overflowEndsAtMs)
      this.#overflowEndsAtMs = 0
  }

  /** Whether another request for something else can still show after the reading of now. */
  #isAmbiguous(tracked: Tracked): boolean {
    return this.#overflowEndsAtMs > 0 || this.#unshown.some(asked => asked !== tracked && !agrees(asked, tracked.target))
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
    // KWin can still refuse an earlier step of a resize, also after Electron took the last one. And while it has to answer
    // one placement, another can wait that it gets only then.
    if (movesWindow(tracked.request) && (placementUnanswered(this.options.window) || this.#isAmbiguous(tracked)))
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
    // A request whose time was up had its chance to show, unless KWin got it late. Its age tells.
    // What KWin got can still show after a refusal too: its script can move the window before KWin fails to unload it.
    if (outcome === 'superseded' || outcome === 'cancelled' || (outcome === 'failed' && tracked.sent))
      this.#keepUnshown(tracked)
    else if (outcome === 'succeeded' || outcome === 'failed')
      this.#unshown = this.#unshown.filter(asked => asked !== tracked)
    const { number, atMs } = tracked.opened
    const now = this.options.now()
    const durationMs = now.elapsedMs - atMs
    this.options.report({
      ...now,
      type: 'operation-finished',
      operation: number,
      action: tracked.request.action,
      outcome,
      durationMs,
      observed: this.#read(tracked).observed,
    })
    if (tracked.request.action === 'tray-layout')
      this.options.layoutFinished({ ...now, operation: number, outcome: outcome === 'succeeded' && tracked.request.withoutPlace ? 'unverifiable' : outcome, durationMs })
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

  #read({ request }: Asked): Reading {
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

/** Whether the window is at `target` also after the host did what was asked for. */
function agrees({ target: other, sent }: Asked, target: OperationValue): boolean {
  if (target.property === 'size' && sent)
    return hasValues(sent, { width: target.width, height: target.height })
  return isEqual(other, target)
}

/** Whether the host shows something else than before. It does not say so while it vouches for nothing. */
function isNew(shown: Size | Rectangle | null, last: Size | Rectangle | null): boolean {
  return shown !== null && last !== null && !hasValues(shown, last)
}
