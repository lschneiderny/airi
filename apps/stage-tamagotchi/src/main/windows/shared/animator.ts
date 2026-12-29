import type { BrowserWindow, Rectangle } from 'electron'

import type { WindowOperation } from './window-operation'

import { animate, utils } from 'animejs'
import { millisecondsInSecond } from 'date-fns/constants'
import { isEqual } from 'es-toolkit'

import { holdsPlacement, readWindowRect, windowOriginTrusted } from '../../services/electron/coordinates'
import { placeWindow, requestSize } from './placement'
import { beginWindowMovement, endWindowMovement } from './window-movement'
import { askHost, beginWindowOperation } from './window-operation'

type AnimatableWindow = Pick<BrowserWindow, 'getBounds' | 'isDestroyed' | 'setPosition' | 'setSize'>

/**
 * Rounds an animated coordinate to a window pixel.
 *
 * `Math.round` returns `-0` for values in `[-0.5, -0]`, for example when a window slides from a negative edge
 * position to `0`. Electron accepts only int32 arguments, and V8 does not count `-0` as one, so `setPosition`
 * throws on every such frame.
 */
export function toWindowPixel(value: number): number {
  const rounded = Math.round(value)
  return rounded === 0 ? 0 : rounded
}

/** Options for one window bounds animation. */
export interface WindowBoundsAnimationOptions {
  /** Animation duration in milliseconds. @default 350 */
  duration?: number
  /** What window history calls the move. @default 'place' */
  action?: 'place' | 'tray-layout'
}

/**
 * Owns the active position animation for one Electron window.
 *
 * A new animation stops the previous animation. The class applies the target
 * size before movement. It does not animate window resizing.
 */
export class Animator {
  private animation?: ReturnType<typeof animate>
  private operation?: WindowOperation

  constructor(private readonly window: AnimatableWindow) {}

  /** Animates the window position to the target bounds. */
  windowBoundsAnimateTo(target: Rectangle, { duration = 350, action = 'place' }: WindowBoundsAnimationOptions = {}): void {
    this.stop('superseded')

    if (this.window.isDestroyed())
      return

    const current = readWindowRect(this.window)
    if (!current) {
      requestSize(this.window, target.width, target.height, action === 'place' ? 'resize' : action)
      return
    }

    const arrival = { x: toWindowPixel(target.x), y: toWindowPixel(target.y) }
    const operation = beginWindowOperation(this.window, {
      action,
      target: { property: 'bounds', ...arrival, width: target.width, height: target.height },
      deadlineMs: duration + millisecondsInSecond,
    })
    this.operation = operation
    beginWindowMovement(this.window, 'animation')
    if (current.width !== target.width || current.height !== target.height)
      askHost(operation, () => this.window.setSize(target.width, target.height))

    const state = { x: current.x, y: current.y }
    this.animation = animate(state, {
      x: target.x,
      y: target.y,
      duration,
      ease: 'outCubic',
      modifier: utils.round(0),
      onRender: () => {
        if (this.window.isDestroyed() || !windowOriginTrusted())
          return
        const point = { x: toWindowPixel(state.x), y: toWindowPixel(state.y) }
        const arrives = isEqual(point, arrival)
        // Many frames can round to the last place. Once KWin confirmed it, one more changes nothing that KWin could show,
        // so window history could not tell it from a placement that can still move the window.
        if (arrives && holdsPlacement(this.window, operation))
          return
        // Only the last place is what the operation asks for.
        placeWindow(this.window, point, arrives ? operation : undefined)
      },
      onComplete: () => endWindowMovement(this.window),
    })
  }

  /** Stops the active animation. Pass `superseded` when something else places the window next. */
  stop(outcome: 'cancelled' | 'superseded' = 'cancelled'): void {
    this.animation?.pause()
    this.animation = undefined
    this.operation?.end(outcome)
    this.operation = undefined
  }
}
