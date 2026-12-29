import type { BrowserWindow, Display, Rectangle } from 'electron'

import type { StageDisplayInfo } from '../../../shared/eventa'
import type { WindowOperation } from '../shared/window-operation'
import type { StageConfig } from './config'

import { onWindowClosed } from '../../libs/electron/on-window-closed'
import { acceptCurrentPlace, readCurrentWindowRect, readVerifiedDisplays } from '../../services/electron/coordinates'
import { beginWindowOperation } from '../shared/window-operation'
import { resolveHomeDisplay } from './config'

/** How long a move to another display waits for the window's rectangle to arrive there before it is undone. */
export const stageMoveTimeoutMs = 1500

function toStageDisplayInfos(displays: readonly Display[], primaryId: number): StageDisplayInfo[] {
  return displays.map(display => ({
    id: String(display.id),
    bounds: { ...display.bounds },
    workArea: { ...display.workArea },
    scaleFactor: display.scaleFactor,
    primary: display.id === primaryId,
  }))
}

export interface StageScreen {
  getAllDisplays: () => Display[]
  getPrimaryDisplay: () => Display
  on: ((event: 'display-added', listener: () => void) => unknown)
    & ((event: 'display-removed', listener: () => void) => unknown)
    & ((event: 'display-metrics-changed', listener: () => void) => unknown)
  off: ((event: 'display-added', listener: () => void) => unknown)
    & ((event: 'display-removed', listener: () => void) => unknown)
    & ((event: 'display-metrics-changed', listener: () => void) => unknown)
}

export interface StageBoundWindow extends Pick<BrowserWindow, 'getBounds'> {
  isDestroyed: () => boolean
  once: (event: 'closed', listener: () => void) => unknown
}

export function readStageDisplays(screen: Pick<StageScreen, 'getAllDisplays' | 'getPrimaryDisplay'>): StageDisplayInfo[] {
  return toStageDisplayInfos(screen.getAllDisplays(), screen.getPrimaryDisplay().id)
}

export interface StageDisplayBinding {
  /**
   * The display the window is confirmed to cover. It is the home display at launch and after every display change, and
   * another display after a confirmed {@link StageDisplayBinding.moveToDisplay}. Runtime state, never persisted.
   */
  stageDisplayId: () => string
  /** Moves the window to the home display's work area now, for a config change such as a new home display. */
  applyHomeBounds: () => void
  /**
   * Moves the window to the work area of `displayId`, for the character walking there.
   *
   * Resolves `true` once the window's rectangle is read back on that work area, and that display is then the stage
   * display. Resolves `false` when the rectangle did not arrive within {@link stageMoveTimeoutMs} (the window is then
   * placed on the display it came from), when a display change or a newer request ended the move, or when the window
   * is destroyed. Rejects for a display that is not connected.
   */
  moveToDisplay: (displayId: string) => Promise<boolean>
  /** Places the window on the stage display's work area again when its rectangle differs, as after a resume. */
  recheck: () => void
  /** Removes the listeners. They are also removed when the window closes. */
  dispose: () => void
}

function sameRect(a: Rectangle, b: Rectangle): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

/** A placed window can be off by a pixel after rounding to another display's scale. */
function nearRect(a: Rectangle, b: Rectangle): boolean {
  return Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1 && Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1
}

function coversRect(a: Rectangle, b: Rectangle): boolean {
  return a.x <= b.x && a.y <= b.y && a.x + a.width >= b.x + b.width && a.y + a.height >= b.y + b.height
}

/**
 * Keeps the stage window on the work area of the stage display: the home display, or the display the character walked
 * to.
 *
 * Use when:
 * - The stage window exists, created on the home display's work area; call once per window
 *
 * Expects:
 * - `getConfig` returns the current stage config
 * - `readRect` and `displays` report the same coordinate space
 *
 * Returns:
 * - The binding. See {@link StageDisplayBinding}.
 *
 * On `display-added` and `display-removed` the home display is resolved again (falling back to the primary display
 * when the saved one is gone) and becomes the stage display, so a display that arrives or leaves brings the window
 * home, whichever display the character had walked to; the renderer teleports her home on the same change. On
 * `display-metrics-changed` the stage display stays while it is connected, as when a panel or Dock changes height, and
 * the home display takes over only when it is gone. Either way the window takes the stage display's work area when it
 * differs, and `onDisplaysChanged` runs so the renderer receives the new state.
 */
export function bindStageWindowToDisplay(params: {
  /** Display change events. */
  screen: Pick<StageScreen, 'on' | 'off'>
  /** Display geometry in the same space as `readRect`. */
  displays: Pick<StageScreen, 'getAllDisplays' | 'getPrimaryDisplay'>
  window: StageBoundWindow
  /** The window's trusted rectangle, or `null` while its origin cannot be read. */
  readRect: () => Rectangle | null
  /** Places the window, through the compositor where Electron cannot, and passes on what the host answers. */
  place: (bounds: Rectangle, operation: WindowOperation) => void
  /** Calls `listener` whenever the window's trusted rectangle may have changed. Returns the function that stops it. */
  onRectChange: (listener: () => void) => () => void
  getConfig: () => StageConfig
  onDisplaysChanged: () => void
  /** Runs after each confirmed move to another display, before the move resolves. */
  onMoved?: () => void
}): StageDisplayBinding {
  const homeDisplay = () => resolveHomeDisplay(readStageDisplays(params.displays), params.getConfig())
  let stageDisplayId = homeDisplay().id
  /** Ends the move in flight as unconfirmed. */
  let abortMove: (() => void) | null = null

  /**
   * The display that the window covers, for window history, or `null` while it covers none for sure. It takes only what
   * the host vouches for, so it can be `null` for a move that {@link StageDisplayBinding.moveToDisplay} confirms.
   */
  function readDisplay(): number | null {
    const rect = readCurrentWindowRect(params.window)
    if (!rect)
      return null
    // The work area of a display can be all of it, so while it is unknown, a window that lacks one DIP proves nothing.
    const covered = readVerifiedDisplays()?.filter(({ bounds, workArea }) => workArea ? nearRect(rect, workArea) : coversRect(rect, bounds)) ?? []
    const [display] = covered
    // Mirrored displays share their place, so the rectangle does not tell which one it is.
    return display && covered.length === 1 && nearRect(rect, display.workArea ?? display.bounds) ? display.id : null
  }

  /** Tells window history that the window goes to `displayId`. It ends the hand-off before it as superseded. */
  function beginHandOff(displayId: string): WindowOperation {
    return beginWindowOperation(params.window, {
      action: 'display-hand-off',
      target: { property: 'display', display: Number(displayId) },
      read: readDisplay,
      deadlineMs: stageMoveTimeoutMs,
    })
  }

  function bindTo(display: StageDisplayInfo) {
    const current = params.readRect()
    const operation = !current || !sameRect(current, display.workArea) ? beginHandOff(display.id) : null
    abortMove?.()
    stageDisplayId = display.id
    if (operation)
      params.place({ ...display.workArea }, operation)

    params.onDisplaysChanged()
  }

  function applyHomeBounds() {
    if (!params.window.isDestroyed())
      bindTo(homeDisplay())
  }

  function recheck() {
    if (params.window.isDestroyed())
      return
    bindTo(readStageDisplays(params.displays).find(display => display.id === stageDisplayId) ?? homeDisplay())
  }

  function moveToDisplay(displayId: string): Promise<boolean> {
    const target = readStageDisplays(params.displays).find(display => display.id === displayId)
    if (!target)
      return Promise.reject(new Error(`electronStageMoveToDisplay: display ${JSON.stringify(displayId)} is not connected`))
    if (params.window.isDestroyed())
      return Promise.resolve(false)

    // A newer request replaces the move in flight.
    const operation = beginHandOff(target.id)
    abortMove?.()
    const fromId = stageDisplayId
    return new Promise<boolean>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      let stopWatching = () => {}
      const arrived = () => {
        const rect = params.readRect()
        return rect !== null && nearRect(rect, target.workArea)
      }
      let settled = false
      const settle = (confirmed: boolean) => {
        if (settled)
          return
        settled = true
        abortMove = null
        clearTimeout(timer)
        stopWatching()
        if (confirmed) {
          stageDisplayId = target.id
          params.onMoved?.()
        }
        resolve(confirmed)
      }
      abortMove = () => {
        operation.end('cancelled')
        settle(false)
      }

      stopWatching = params.onRectChange(() => {
        if (arrived())
          settle(true)
      })
      timer = setTimeout(() => {
        settle(false)
        // The window may be anywhere between the two displays; the display it came from is still the stage display.
        const from = readStageDisplays(params.displays).find(display => display.id === fromId)
        if (from && !params.window.isDestroyed())
          params.place({ ...from.workArea }, beginHandOff(from.id))
      }, stageMoveTimeoutMs)

      // The stage can arrive by the work of an earlier request, so for window history only the answer to this one counts.
      // A stage that is there already asks for nothing.
      if (arrived())
        acceptCurrentPlace(params.window, operation)
      else
        params.place({ ...target.workArea }, operation)
      if (arrived())
        settle(true)
    })
  }

  params.screen.on('display-added', applyHomeBounds)
  params.screen.on('display-removed', applyHomeBounds)
  params.screen.on('display-metrics-changed', recheck)

  function dispose() {
    abortMove?.()
    params.screen.off('display-added', applyHomeBounds)
    params.screen.off('display-removed', applyHomeBounds)
    params.screen.off('display-metrics-changed', recheck)
  }

  onWindowClosed(params.window, dispose)
  return { stageDisplayId: () => stageDisplayId, applyHomeBounds, moveToDisplay, recheck, dispose }
}
