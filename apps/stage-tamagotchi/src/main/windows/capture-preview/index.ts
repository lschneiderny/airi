import type { CaptureReview } from '../../../shared/eventa'

import { defineInvokeHandler } from '@moeru/eventa'
import { BrowserWindow } from 'electron'

import icon from '../../../../resources/icon.png?asset'

import { capturePreviewGet, capturePreviewReject } from '../../../shared/eventa'
import { baseUrl, getPreloadPath, getRendererRoot, load } from '../../libs/electron/location'
import { onWindowClosed } from '../../libs/electron/on-window-closed'
import { createWindowContext, requireMainFrameSender } from '../../libs/electron/window-context'
import { createWindowControlsService } from '../../services/electron/window-controls'
import { registerWindowRole } from '../shared/identity'
import { customTitleBarWindowConfig, protectPrivilegedWindowNavigation } from '../shared/window'

/**
 * Opens a window that shows one screenshot to the user, with its own small page: no stores, no router, and nothing that
 * records. It opens without taking the focus where the desktop allows that, so that no key press meant for another
 * window answers the review.
 *
 * `end` hears of a rejection, which a closed window is too, and of a page that cannot show the image. Main alone keeps
 * the time. The returned function closes the window at once, and `end` can then be called again.
 */
export function openCapturePreview(review: CaptureReview, end: (code: 'capture-rejected' | 'capture-failed') => void): () => void {
  const window = new BrowserWindow({
    title: 'AIRI',
    width: 460,
    height: 680,
    minWidth: 320,
    minHeight: 620,
    show: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    icon,
    ...customTitleBarWindowConfig(),
    webPreferences: {
      preload: getPreloadPath(),
      sandbox: false,
    },
  })
  registerWindowRole(window, 'capture-preview')

  // Asks the system to leave the window out of recordings. Linux ignores it, and no system promises it.
  window.setContentProtection(true)
  protectPrivilegedWindowNavigation(window)
  const { context } = createWindowContext(window)
  createWindowControlsService({ context, window })
  defineInvokeHandler(context, capturePreviewGet, (_, options) => {
    requireMainFrameSender(options)
    return review
  })
  defineInvokeHandler(context, capturePreviewReject, (_, options) => {
    requireMainFrameSender(options)
    end('capture-rejected')
  })

  window.once('ready-to-show', () => window.showInactive())
  window.webContents.on('render-process-gone', () => end('capture-failed'))
  onWindowClosed(window, () => end('capture-rejected'))
  load(window, baseUrl(getRendererRoot(), 'capture-preview.html')).catch(() => end('capture-failed'))
  return () => {
    // `end` also runs after the user closed the window, and Electron throws at a second destroy.
    if (!window.isDestroyed())
      window.destroy()
  }
}
