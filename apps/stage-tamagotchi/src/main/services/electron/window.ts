import type { createContext } from '@moeru/eventa/adapters/electron/main'
import type { BrowserWindow, Rectangle } from 'electron'

import type { ElectronWindowLifecycleState } from '../../../shared/eventa'

import { defineInvokeHandler } from '@moeru/eventa'
import { bounds, startLoopGetBounds } from '@proj-airi/electron-eventa'
import { createRendererLoop } from '@proj-airi/electron-vueuse/main'
import { isWindows } from 'std-env'

import {
  electron,
  electronGetWindowLifecycleState,
  electronWindowLifecycleChanged,
  electronWindowSetAlwaysOnTop,
} from '../../../shared/eventa'
import { onAppBeforeQuit, onAppWindowAllClosed } from '../../libs/bootkit/lifecycle'
import { onWindowClosed } from '../../libs/electron/on-window-closed'
import { requestPlacement } from '../../windows/shared/placement'
import { resizeWindowByDelta, setWindowAlwaysOnTop } from '../../windows/shared/window'
import { readRendererWindowBounds } from './coordinates'
import { createWindowControlsService } from './window-controls'

export function createWindowService(params: {
  context: ReturnType<typeof createContext>['context']
  window: BrowserWindow
  /** Owns the window's pin when the window decides more than the renderer asks, like the main window in fullscreen mode. */
  setAlwaysOnTop?: (flag: boolean) => void
}) {
  createWindowControlsService(params)

  function getWindowLifecycleState(reason: ElectronWindowLifecycleState['reason']): ElectronWindowLifecycleState {
    return {
      focused: params.window.isFocused(),
      minimized: params.window.isMinimized(),
      reason,
      updatedAt: Date.now(),
      visible: params.window.isVisible(),
    }
  }

  function emitWindowLifecycle(reason: ElectronWindowLifecycleState['reason']) {
    params.context.emit(electronWindowLifecycleChanged, getWindowLifecycleState(reason))
  }

  // The last rectangle that the renderer received; `null` announces a withheld one, so the renderer stops using its
  // cached origin. The renderer keeps the last one, so an unchanged rectangle needs no message. Every message waits in
  // the window's one IPC queue, which the renderer drains between frames, so a message each tick delays the others,
  // the cursor among them.
  let sent: Rectangle | null | undefined
  const { start, stop } = createRendererLoop({
    window: params.window,
    run: () => {
      const rect = readRendererWindowBounds(params.window)
      if (rect === null ? sent === null : sent && rect.x === sent.x && rect.y === sent.y && rect.width === sent.width && rect.height === sent.height)
        return
      sent = rect && { ...rect }
      params.context.emit(bounds, rect)
    },
  })

  // The loop stops with its window; these cover the app closing first.
  const offAllClosed = onAppWindowAllClosed(() => stop())
  const offBeforeQuit = onAppBeforeQuit(() => stop())
  onWindowClosed(params.window, () => {
    offAllClosed()
    offBeforeQuit()
  })
  // A reloaded renderer starts the loop again with no rectangle, so the next tick sends it even if it did not change.
  defineInvokeHandler(params.context, startLoopGetBounds, () => {
    sent = undefined
    start()
  })
  defineInvokeHandler(params.context, electronGetWindowLifecycleState, (_, options) => {
    if (params.window.webContents.id === options?.raw.ipcMainEvent.sender.id)
      return getWindowLifecycleState('snapshot')
  })

  params.window.on('show', () => emitWindowLifecycle('show'))
  params.window.on('hide', () => emitWindowLifecycle('hide'))
  params.window.on('minimize', () => emitWindowLifecycle('minimize'))
  params.window.on('restore', () => emitWindowLifecycle('restore'))
  params.window.on('focus', () => emitWindowLifecycle('focus'))
  params.window.on('blur', () => emitWindowLifecycle('blur'))

  defineInvokeHandler(params.context, electron.window.getBounds, (_, options) => {
    if (params.window.webContents.id === options?.raw.ipcMainEvent.sender.id) {
      return readRendererWindowBounds(params.window)
    }

    return {
      x: 0,
      y: 0,
      width: 0,
      height: 0,
    }
  })

  defineInvokeHandler(params.context, electron.window.setBounds, (newBounds, options) => {
    if (newBounds && params.window.webContents.id === options?.raw.ipcMainEvent.sender.id) {
      requestPlacement(params.window, newBounds[0])
    }
  })

  defineInvokeHandler(params.context, electron.window.setIgnoreMouseEvents, (opts, options) => {
    if (opts && params.window.webContents.id === options?.raw.ipcMainEvent.sender.id) {
      params.window.setIgnoreMouseEvents(...opts)
    }
  })

  defineInvokeHandler(params.context, electronWindowSetAlwaysOnTop, (flag, options) => {
    if (params.window.webContents.id === options?.raw.ipcMainEvent.sender.id) {
      if (params.setAlwaysOnTop)
        params.setAlwaysOnTop(Boolean(flag))
      else
        setWindowAlwaysOnTop(params.window, Boolean(flag))
    }
  })

  defineInvokeHandler(params.context, electron.window.setVibrancy, (vibrancy, options) => {
    if (vibrancy && params.window.webContents.id === options?.raw.ipcMainEvent.sender.id) {
      params.window.setVibrancy(vibrancy[0])
    }
  })

  defineInvokeHandler(params.context, electron.window.setBackgroundMaterial, (backgroundMaterial, options) => {
    if (isWindows && backgroundMaterial && params.window.webContents.id === options?.raw.ipcMainEvent.sender.id) {
      params.window.setBackgroundMaterial(backgroundMaterial[0])
    }
  })

  defineInvokeHandler(params.context, electron.window.resize, (payload, options) => {
    if (!payload || params.window.webContents.id !== options?.raw.ipcMainEvent.sender.id) {
      return
    }

    resizeWindowByDelta({
      window: params.window,
      deltaX: payload.deltaX,
      deltaY: payload.deltaY,
      direction: payload.direction,
    })
  })
}
