import type { BrowserWindow } from 'electron'

import { EventEmitter } from 'node:events'

import { createContext as createRendererContext } from '@moeru/eventa/adapters/electron/renderer'

let nextWebContentsId = 1

/**
 * The renderer side of one window. It sends with `sender` as the IPC sender, and hears what `incoming` emits, so the
 * `send` of the window's `webContents` has to emit there.
 */
export function createPageIpc(ipcMain: EventEmitter, sender: { mainFrame: unknown }, incoming: EventEmitter) {
  // The fake carries only the members that the Eventa renderer adapter calls.
  const ipcRenderer = {
    on: (channel: string, listener: (...args: unknown[]) => void) => {
      incoming.on(channel, listener)
      return () => incoming.off(channel, listener)
    },
    send: (channel: string, payload: unknown) => ipcMain.emit(channel, { sender, senderFrame: sender.mainFrame }, payload),
  }
  return { ipcRenderer, context: createRendererContext(ipcRenderer as never).context }
}

/**
 * Connects one fake window to a shared fake `ipcMain`, as Electron connects a renderer to the main process.
 *
 * The renderer side sends with the window's `webContents` as the IPC sender. The main side sends to the window
 * through `webContents.send`. `close()` destroys the window and then emits `closed`, in Electron's order.
 *
 * @example
 * vi.mock('electron', async () => ({ ipcMain: new (await import('node:events')).EventEmitter() }))
 *
 * const { ipcMain } = await import('electron')
 * const main = createWindowIpc(ipcMain)
 * defineInvokeHandler(createWindowContext(main.window).context, someInvoke, handler)
 * await defineInvoke(main.context, someInvoke)()
 */
export function createWindowIpc(ipcMain: EventEmitter) {
  const rendererIpc = new EventEmitter()
  let destroyed = false
  const window = Object.assign(new EventEmitter(), {
    isDestroyed: () => destroyed,
    isVisible: () => !destroyed,
    getWindowButtonPosition: () => null,
    webContents: Object.assign(new EventEmitter(), {
      id: nextWebContentsId++,
      isCrashed: () => false,
      isDestroyed: () => destroyed,
      mainFrame: {},
      send: (channel: string, payload: unknown) => rendererIpc.emit(channel, {}, payload),
    }),
  })
  const { context, ipcRenderer } = createPageIpc(ipcMain, window.webContents, rendererIpc)

  // The fake carries only the members that the window services read when they register.
  const browserWindow: BrowserWindow = window as never
  return {
    window: browserWindow,
    context,
    ipcRenderer,
    close() {
      destroyed = true
      window.emit('closed')
    },
  }
}
