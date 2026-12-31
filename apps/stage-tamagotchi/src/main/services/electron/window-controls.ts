import type { createContext } from '@moeru/eventa/adapters/electron/main'
import type { BrowserWindow } from 'electron'

import type { ElectronWindowControlsState } from '../../../shared/eventa'

import { defineInvokeHandler } from '@moeru/eventa'
import { safeClose } from '@proj-airi/electron-vueuse/main'
import { isMacOS } from 'std-env'

import {
  electronGetWindowControlsState,
  electronWindowCenterSystemControls,
  electronWindowClose,
  electronWindowControlsStateChanged,
  electronWindowMinimize,
  electronWindowToggleMaximize,
} from '../../../shared/eventa'

/** `customTitleBarWindowConfig` puts the traffic lights at y 15 to center them in a 44px title bar, so half of them is 7px. */
const TRAFFIC_LIGHTS_HALF_HEIGHT = 7
/** The x of `customTitleBarWindowConfig`, for a window that has the system position. */
const TRAFFIC_LIGHTS_DEFAULT_X = 16

/** Serves the window buttons that `Window/TitleBar.vue` draws. `createWindowService` includes it. */
export function createWindowControlsService(params: {
  context: ReturnType<typeof createContext>['context']
  window: BrowserWindow
}) {
  function getWindowControlsState(): ElectronWindowControlsState {
    return {
      systemControls: isMacOS,
      fullscreen: params.window.isFullScreen(),
      maximized: params.window.isMaximized(),
      minimizable: params.window.isMinimizable(),
      maximizable: params.window.isMaximizable(),
      closable: params.window.isClosable(),
    }
  }

  function emitWindowControlsState() {
    params.context.emit(electronWindowControlsStateChanged, getWindowControlsState())
  }

  params.window.on('maximize', emitWindowControlsState)
  params.window.on('unmaximize', emitWindowControlsState)
  params.window.on('enter-full-screen', emitWindowControlsState)
  params.window.on('leave-full-screen', emitWindowControlsState)

  defineInvokeHandler(params.context, electronWindowClose, (_, options) => {
    if (params.window.webContents.id === options?.raw.ipcMainEvent.sender.id) {
      safeClose(params.window)
    }
  })

  defineInvokeHandler(params.context, electronWindowMinimize, (_, options) => {
    if (params.window.webContents.id === options?.raw.ipcMainEvent.sender.id) {
      params.window.minimize()
    }
  })

  defineInvokeHandler(params.context, electronWindowToggleMaximize, (_, options) => {
    if (params.window.webContents.id !== options?.raw.ipcMainEvent.sender.id) {
      return
    }

    if (params.window.isMaximized())
      params.window.unmaximize()
    else
      params.window.maximize()
  })

  defineInvokeHandler(params.context, electronGetWindowControlsState, (_, options) => {
    if (params.window.webContents.id === options?.raw.ipcMainEvent.sender.id)
      return getWindowControlsState()
  })

  // The window options set the first position. A page that centers the traffic lights elsewhere restores it on leave.
  const createdButtonPosition = isMacOS ? params.window.getWindowButtonPosition() : null
  defineInvokeHandler(params.context, electronWindowCenterSystemControls, (payload, options) => {
    if (!isMacOS || params.window.webContents.id !== options?.raw.ipcMainEvent.sender.id)
      return

    if (payload?.centerY === undefined) {
      params.window.setWindowButtonPosition(createdButtonPosition)
      return
    }

    params.window.setWindowButtonPosition({
      x: createdButtonPosition?.x ?? TRAFFIC_LIGHTS_DEFAULT_X,
      y: Math.round(payload.centerY - TRAFFIC_LIGHTS_HALF_HEIGHT),
    })
  })
}
