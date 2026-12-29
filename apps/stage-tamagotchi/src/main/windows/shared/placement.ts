import type { BrowserWindow, Point, Rectangle } from 'electron'

import type { WindowOperation, WindowOperationRequest } from './window-operation'

import { placeOwnWindow, placesThroughKWin, readWindowGeometry } from '../../services/electron/coordinates'
import { askHost, beginWindowOperation } from './window-operation'

type BoundsWindow = Pick<BrowserWindow, 'setBounds'>
type PositionWindow = Pick<BrowserWindow, 'setPosition' | 'getBounds'>

/**
 * Moves a window to `bounds`, or to `point` at its current size.
 *
 * On kwin in a native Wayland session with a live window origin, a KWin
 * actuator places the bound compositor window, because Electron cannot
 * position a native Wayland window. Everywhere else, and for a partial
 * rectangle, Electron places it exactly as `setBounds` or `setPosition` would.
 *
 * Pass the `operation` that this call completes, and none for a step on the way.
 */
export function placeWindow(window: BoundsWindow, bounds: Partial<Rectangle>, operation?: WindowOperation): void
export function placeWindow(window: PositionWindow, point: Point, operation?: WindowOperation): void
export function placeWindow(window: BoundsWindow | PositionWindow, target: Partial<Rectangle> | Point, operation?: WindowOperation): void {
  try {
    if (place(window, target, operation) || !operation)
      return
    // KWin alone moves its windows. It answers once the window proved its identity, or never.
    const onlyResizes = target.x === undefined && target.y === undefined
    if (onlyResizes || !placesThroughKWin(window))
      operation.applied()
  }
  catch (error) {
    operation?.failed()
    throw error
  }
}

/** Returns `true` when KWin places the window, and answers the operation later. */
function place(window: BoundsWindow | PositionWindow, target: Partial<Rectangle> | Point, operation: WindowOperation | undefined): boolean {
  const { x, y } = target
  if ('setPosition' in window && !('width' in target) && !('height' in target) && x !== undefined && y !== undefined) {
    const { width, height } = window.getBounds()
    if (placeOwnWindow(window, { x, y, width, height }, operation))
      return true
    window.setPosition(x, y)
    return false
  }
  if (!('setBounds' in window))
    return false
  if (isComplete(target) && placeOwnWindow(window, { x: target.x, y: target.y, width: target.width, height: target.height }, operation))
    return true
  window.setBounds(target)
  return false
}

function isComplete(target: Partial<Rectangle>): target is Rectangle {
  return target.x !== undefined && target.y !== undefined && target.width !== undefined && target.height !== undefined
}

/** What a rectangle asks for. The window fills in what a partial one leaves out, unless nobody can vouch for its position. */
function geometryRequest(window: Pick<BrowserWindow, 'getBounds'>, target: Partial<Rectangle>, action: 'place' | 'tray-layout'): WindowOperationRequest | null {
  if (isComplete(target))
    return { action, target: { property: 'bounds', ...target } }
  const { size, position } = readWindowGeometry(window)
  const { x = position?.x, y = position?.y, width = size.width, height = size.height } = target
  if (target.x === undefined && target.y === undefined)
    return { action: action === 'place' ? 'resize' : action, target: { property: 'size', width, height } }
  if (x === undefined || y === undefined)
    return null
  if (target.width === undefined && target.height === undefined)
    return { action, target: { property: 'position', x, y } }
  return { action, target: { property: 'bounds', x, y, width, height } }
}

/** {@link placeWindow} for a placement that is complete in itself. Window history holds the request and its outcome. */
export function requestPlacement(window: Pick<BrowserWindow, 'getBounds' | 'setBounds'>, target: Partial<Rectangle>, action: 'place' | 'tray-layout' = 'place'): void {
  const request = geometryRequest(window, target, action)
  placeWindow(window, target, request ? beginWindowOperation(window, request) : undefined)
}

/**
 * Sets the size alone, for a window whose position nobody can read. Window history holds the request and its outcome.
 * `tray-layout-without-place` is a layout that has a place too, so its size alone does not show that it worked.
 */
export function requestSize(window: Pick<BrowserWindow, 'setSize'>, width: number, height: number, action: 'resize' | 'tray-layout' | 'tray-layout-without-place' = 'resize'): void {
  const target = { property: 'size' as const, width, height }
  const operation = beginWindowOperation(window, action === 'resize'
    ? { action, target }
    : { action: 'tray-layout', target, withoutPlace: action === 'tray-layout-without-place' })
  askHost(operation, () => window.setSize(width, height))
  operation.applied()
}
