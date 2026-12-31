import type { BrowserWindow } from 'electron'

import { onWindowClosed } from '../../../libs/electron/on-window-closed'

/** Calls `end` when the page of `window` is no longer the one that it was. Returns a function that stops it. */
export function followPage(window: BrowserWindow, end: (code: 'window-changed' | 'window-closed') => void): () => void {
  const { webContents } = window
  const changed = (): void => end('window-changed')
  // A page of the app is a place in the same document, so this counts too.
  const onNavigation = ({ isMainFrame }: { isMainFrame: boolean }): void => {
    if (isMainFrame)
      changed()
  }
  const onNavigatedInPage = (_event: unknown, _url: string, isMainFrame: boolean): void => {
    if (isMainFrame)
      changed()
  }
  webContents.on('did-start-navigation', onNavigation)
  // A navigation that began before, to another document or in the same one.
  webContents.on('did-navigate', changed)
  webContents.on('did-navigate-in-page', onNavigatedInPage)
  webContents.on('render-process-gone', changed)
  const offClosed = onWindowClosed(window, () => end('window-closed'))
  return () => {
    webContents.off('did-start-navigation', onNavigation)
    webContents.off('did-navigate', changed)
    webContents.off('did-navigate-in-page', onNavigatedInPage)
    webContents.off('render-process-gone', changed)
    offClosed()
  }
}
