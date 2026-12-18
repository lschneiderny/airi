import type { Display, screen as electronScreen, Point, Rectangle } from 'electron'

import { defineEventa, defineInvokeEventa } from '@moeru/eventa'

/**
 * A cursor reading in screen DIP. `sampledAt` is when its source read the position, in epoch milliseconds from
 * `Date.now()`, so a renderer can order it against its own events: the compositor's stamp for a Linux bridge reading,
 * however late its message arrived, and the time main first read the position for a live Electron reading.
 */
export interface CursorSample extends Point {
  sampledAt: number
}

/** Null means the host cannot vouch for the cursor, not that it stopped moving. */
export const cursorScreenPoint = defineEventa<CursorSample | null>('eventa:event:electron:screen:cursor-screen-point')
export const startLoopGetCursorScreenPoint = defineInvokeEventa('eventa:event:electron:screen:start-loop-get-cursor-screen-point')

const getAllDisplays = defineInvokeEventa<Display[]>('eventa:invoke:electron:screen:get-all-displays')
const getPrimaryDisplay = defineInvokeEventa<Display>('eventa:invoke:electron:screen:get-primary-display')
const getCursorScreenPoint = defineInvokeEventa<Point | null>('eventa:invoke:electron:screen:get-cursor-screen-point')
const dipToScreenPoint = defineInvokeEventa<Point | null, Parameters<typeof electronScreen.dipToScreenPoint>[0] | undefined>('eventa:invoke:electron:screen:dip-to-screen-point')
const dipToScreenRect = defineInvokeEventa<Rectangle | null, Parameters<typeof electronScreen.dipToScreenRect>[1] | undefined>('eventa:invoke:electron:screen:dip-to-screen-rect')
const screenToDipPoint = defineInvokeEventa<Point | null, Parameters<typeof electronScreen.screenToDipPoint>[0] | undefined>('eventa:invoke:electron:screen:screen-to-dip-point')
const screenToDipRect = defineInvokeEventa<Rectangle | null, Parameters<typeof electronScreen.screenToDipRect>[1] | undefined>('eventa:invoke:electron:screen:screen-to-dip-rect')

export const screen = {
  getAllDisplays,
  getPrimaryDisplay,
  getCursorScreenPoint,
  dipToScreenPoint,
  dipToScreenRect,
  screenToDipPoint,
  screenToDipRect,
}
