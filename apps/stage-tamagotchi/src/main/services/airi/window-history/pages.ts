import type { ElectronMainEmitOptions } from '@moeru/eventa/adapters/electron/main'

import type { PageReport } from '../../../../shared/window-history/page-report'
import type { Destination, Dialog } from '../../../../shared/window-history/recording'

import { BrowserWindow } from 'electron'

import { requireMainFrameSender } from '../../../libs/electron/window-context'
import { windowIdentityOf } from '../../../windows/shared/identity'

/** What the page of a window last said about itself. */
export interface PageState {
  destination: Destination | 'unavailable'
  dialogs: Dialog[] | 'unavailable'
}

interface Page extends PageState {
  /** The last report of the document. A report from before it is a replay. */
  sequence: number
  dialogs: Dialog[]
}

const UNKNOWN: PageState = { destination: 'unavailable', dialogs: 'unavailable' }

/** The network error of a load that something stopped. The page from before it stays. */
const ERR_ABORTED = -3

/**
 * The window whose own page sent the message with `options`, or `null` for any other sender: another frame, a page that
 * is gone, a window that main registered no role for, or the review of a screenshot, whose use is never recorded.
 */
export function reportingWindowOf(options: unknown): BrowserWindow | null {
  try {
    const window = BrowserWindow.fromWebContents(requireMainFrameSender(options as Partial<ElectronMainEmitOptions> | undefined))
    if (!window || window.isDestroyed())
      return null
    const { role } = windowIdentityOf(window)
    return role === 'unknown' || role === 'capture-preview' ? null : window
  }
  catch {
    return null
  }
}

/**
 * Keeps the latest state that the page of each window reported, in memory alone and also while nothing records. A
 * recording or a marker starts with it, because nobody can ask for it later. It ends with the document that sent it.
 */
export class WindowPages {
  readonly #pages = new WeakMap<BrowserWindow, Page | null>()

  /** Takes a report, and returns whether it is news. */
  receive(window: BrowserWindow, report: PageReport): boolean {
    if (!this.#pages.has(window))
      this.#followDocument(window)
    const page = this.#pages.get(window) ?? { destination: 'unavailable', dialogs: [], sequence: 0 }
    if (report.sequence <= page.sequence)
      return false
    page.sequence = report.sequence
    this.#pages.set(window, page)
    if (report.type === 'dialog') {
      const isOpen = page.dialogs.includes(report.dialog)
      if (isOpen === (report.change === 'opened'))
        return false
      page.dialogs = isOpen ? page.dialogs.filter(dialog => dialog !== report.dialog) : [...page.dialogs, report.dialog]
      return true
    }
    // The page stays where it is after a navigation that did not succeed.
    if (report.outcome === 'succeeded')
      page.destination = report.destination
    return true
  }

  stateOf(window: BrowserWindow): PageState {
    return this.#pages.get(window) ?? UNKNOWN
  }

  /** Stands for the document that shows in `window` and reported there. The next document gets another object. */
  documentOf(window: BrowserWindow): object | null {
    return this.#pages.get(window) ?? null
  }

  /** The listeners stay for the life of the window, which owns them. */
  #followDocument(window: BrowserWindow): void {
    const forget = (): void => {
      this.#pages.set(window, null)
    }
    window.webContents.on('did-navigate', forget)
    window.webContents.on('render-process-gone', forget)
    window.webContents.on('did-fail-load', (_event, errorCode, _description, _url, isMainFrame) => {
      if (isMainFrame && errorCode !== ERR_ABORTED)
        forget()
    })
  }
}
