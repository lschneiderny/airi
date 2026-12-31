import type { InspectedSurface } from '../../../../shared/window-inspection/page-layout'
import type { InspectionReply } from '../../../../shared/window-inspection/protocol'
import type { PageState } from '../window-history/pages'

import { defineInvoke } from '@moeru/eventa'
import { millisecondsInSecond } from 'date-fns/constants'
import { BrowserWindow } from 'electron'

import { windowLayoutPull } from '../../../../shared/eventa/window-layout'
import { parsePageLayout } from '../../../../shared/window-inspection/page-layout'
import { onWindowClosed } from '../../../libs/electron/on-window-closed'
import { createWindowContext } from '../../../libs/electron/window-context'
import { isKnownWindowId, windowIdentityOf } from '../../../windows/shared/identity'

export interface WindowLayoutOptions {
  /** The page that a window shows, as it last reported. */
  destinationOf: (window: BrowserWindow) => PageState['destination']
  /** The window that shows the settings pages now, where the fullscreen mode puts them. */
  settingsShownIn: () => BrowserWindow | undefined
}

type LayoutFailureCode = Extract<InspectionReply<'layout'>, { ok: false }>['code']

const PULL_TIMEOUT_MS = millisecondsInSecond

const failure = (code: LayoutFailureCode) => ({ ok: false, code }) as const

/**
 * Asks the pages of AIRI's own windows for their layout, for a live inspection. Create one for the app.
 *
 * It names a page one of three surfaces and sends nothing else, so no client can choose what a page measures. An answer
 * counts only while its window, its document and its page are the ones that main asked. Nothing of it is stored.
 */
export class WindowLayouts {
  /** The windows whose page is asked now. */
  readonly #asked = new Set<BrowserWindow>()

  constructor(private readonly options: WindowLayoutOptions) {}

  /** Answers within one second and never rejects. After `signal` aborted, its answer means nothing. */
  async measure(id: number, signal: AbortSignal): Promise<InspectionReply<'layout'>> {
    const window = BrowserWindow.getAllWindows().find(open => !open.isDestroyed() && windowIdentityOf(open).id === id)
    if (!window)
      return failure(isKnownWindowId(id) ? 'window-closed' : 'window-not-found')
    // The review of a screenshot is no subject of an inspection.
    if (windowIdentityOf(window).role === 'capture-preview')
      return failure('window-not-found')
    const surface = this.#surfaceOf(window)
    if (!surface)
      return failure('layout-unavailable')
    if (this.#asked.has(window))
      return failure('layout-busy')
    this.#asked.add(window)
    try {
      return await this.#pull(window, surface, signal)
    }
    finally {
      this.#asked.delete(window)
    }
  }

  async #pull(window: BrowserWindow, surface: InspectedSurface, signal: AbortSignal): Promise<InspectionReply<'layout'>> {
    const { id } = windowIdentityOf(window)
    const pull = new AbortController()
    let ended: LayoutFailureCode | undefined
    const end = (code: LayoutFailureCode): void => {
      ended ??= code
      pull.abort()
    }
    const unfollow = followPage(window, end)
    const timeout = setTimeout(end, PULL_TIMEOUT_MS, 'layout-timeout')
    try {
      const { context } = createWindowContext(window)
      const answer = await defineInvoke(context, windowLayoutPull)({ surface }, { signal: AbortSignal.any([signal, pull.signal]) })
      // The answer can have arrived just before the event that ended the pull.
      if (ended)
        return failure(ended)
      if (this.#surfaceOf(window) !== surface)
        return failure('window-changed')
      if (answer === null)
        return failure('layout-unavailable')
      const layout = parsePageLayout(answer)
      return layout ? { ok: true, window: id, ...layout } : failure('internal-error')
    }
    catch {
      // The error of a page can hold private text.
      return failure(ended ?? 'internal-error')
    }
    finally {
      clearTimeout(timeout)
      unfollow()
    }
  }

  /** The part of its page that AIRI measures, or `null` for every other page. */
  #surfaceOf(window: BrowserWindow): InspectedSurface | null {
    const { role } = windowIdentityOf(window)
    const destination = this.options.destinationOf(window)
    // Nothing answers before the page reported, and after it crashed.
    if (destination === 'unavailable')
      return null
    if (role === 'floating-chat')
      return role
    // The settings pages stay mounted in the main and the workspace window behind another surface, and keep their
    // destination there. So main has to say that they show, and the page which of them.
    if (role === 'settings' || this.options.settingsShownIn() === window)
      return destination === 'developers' ? 'developers' : null
    return role === 'main' || role === 'stage' ? 'stage' : null
  }
}

/** Calls `end` when the page of `window` is no longer the one that was asked. */
function followPage(window: BrowserWindow, end: (code: LayoutFailureCode) => void): () => void {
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
  // A navigation that began before the pull, to another document or in the same one.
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
