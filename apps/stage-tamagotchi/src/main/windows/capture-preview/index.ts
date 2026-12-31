import type { CaptureReview } from '../../../shared/eventa'
import type { CapturePreview } from '../../services/airi/window-inspection/captures'

import { defineInvokeHandler } from '@moeru/eventa'
import { BrowserWindow } from 'electron'

import icon from '../../../../resources/icon.png?asset'

import { capturePreviewApprove, capturePreviewGet, capturePreviewReject } from '../../../shared/eventa'
import { focusWindow } from '../../libs/electron/focus'
import { baseUrl, getPreloadPath, getRendererRoot, load } from '../../libs/electron/location'
import { onWindowClosed } from '../../libs/electron/on-window-closed'
import { createWindowContext, requireMainFrameSender } from '../../libs/electron/window-context'
import { captureVisibilityOf } from '../../services/airi/window-inspection/captures'
import { followPage } from '../../services/airi/window-inspection/follow-page'
import { createWindowControlsService } from '../../services/electron/window-controls'
import { registerWindowRole } from '../shared/identity'
import { customTitleBarWindowConfig, protectPrivilegedWindowNavigation } from '../shared/window'

/**
 * Opens a window that shows one screenshot to the user, with its own small page: no stores, no router, and nothing that
 * records. It opens without taking the focus where the desktop allows that, so that no key press meant for another
 * window answers the review.
 *
 * `decide` hears the answer of the user, and of a page that cannot show the image. A closed window is a rejection. Main
 * alone keeps the time. `close` first takes the image back, by emptying `review.image`, and then closes the window at
 * once. It calls `decide` no more. When the system cannot close the window, it hides it, empties its page and throws.
 * `show` also gives it the focus, which lands on the image.
 */
export function openCapturePreview(review: CaptureReview, decide: (decision: 'approved' | 'capture-rejected' | 'capture-failed') => void): CapturePreview {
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
  // The listeners of the window reach the image, and `decide` with what it holds, through this alone. The window can
  // outlive the review, so `close` empties it.
  let open: { review: CaptureReview, decide: typeof decide } | undefined = { review, decide }
  const requireOpen = (options: Parameters<typeof requireMainFrameSender>[0]): NonNullable<typeof open> => {
    requireMainFrameSender(options)
    if (!open)
      throw new Error('This review is over.')
    return open
  }
  let pageHasImage = false
  // A reload is allowed, and the new page has to get the image itself.
  followPage(window, () => {
    pageHasImage = false
  })
  defineInvokeHandler(context, capturePreviewGet, (_, options) => {
    const { review } = requireOpen(options)
    pageHasImage = true
    return review
  })
  defineInvokeHandler(context, capturePreviewApprove, (_, options) => {
    const { decide } = requireOpen(options)
    if (!pageHasImage || captureVisibilityOf(window) !== 'shown')
      throw new Error('Only a review that shows its image can approve it.')
    decide('approved')
  })
  defineInvokeHandler(context, capturePreviewReject, (_, options) => requireOpen(options).decide('capture-rejected'))

  window.once('ready-to-show', () => {
    if (open)
      window.showInactive()
  })
  window.webContents.on('render-process-gone', () => open?.decide('capture-failed'))
  onWindowClosed(window, () => open?.decide('capture-rejected'))
  load(window, baseUrl(getRendererRoot(), 'capture-preview.html')).catch(() => open?.decide('capture-failed'))
  return {
    show: () => focusWindow(window),
    close: () => {
      // An answer to `capturePreviewGet` can be on its way to the page, and it holds the same object.
      if (open)
        open.review.image = new Uint8Array()
      open = undefined
      // This also runs after the user closed the window, and Electron throws at a second destroy.
      if (window.isDestroyed())
        return
      try {
        window.destroy()
      }
      catch (error) {
        try {
          window.hide()
        }
        finally {
          // The page got its own copy of the image.
          window.loadURL('about:blank').catch(() => {})
        }
        throw error
      }
    },
  }
}
