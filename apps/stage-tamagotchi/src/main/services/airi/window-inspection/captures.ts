import type { CaptureWindow } from '../../../../shared/eventa'
import type { CapturableRole } from '../../../../shared/window-inspection/capturable-roles'

import { BrowserWindow } from 'electron'

import { isCapturableRole } from '../../../../shared/window-inspection/capturable-roles'
import { onWindowRoleRegistered, windowIdentityOf } from '../../../windows/shared/identity'
import { visibilityOf } from '../window-history/windows'
import { followPage } from './follow-page'

interface FollowedWindow {
  id: number
  role: CapturableRole
  unfollow: () => void
}

/**
 * The windows that the user selected for screenshots, in one live inspection. Create one for each session, so that every
 * session starts with none.
 *
 * A selection is for the page that the user saw. It goes when that page navigates, reloads or crashes, and when the
 * window closes.
 */
export class InspectionCaptures {
  readonly #selected = new Set<BrowserWindow>()
  /** Every open window that can be captured, with the function that stops listening to it. */
  readonly #followed = new Map<BrowserWindow, FollowedWindow>()
  readonly #offRegistered: () => void

  constructor(private readonly options: {
    /** Called after `windows` can have another answer. */
    onChange: () => void
  }) {
    for (const window of BrowserWindow.getAllWindows())
      this.#follow(window)
    this.#offRegistered = onWindowRoleRegistered((window) => {
      this.#follow(window as BrowserWindow)
      options.onChange()
    })
  }

  /** The windows that the user can select, and those that are selected, in the order of their numbers. */
  windows(): CaptureWindow[] {
    return [...this.#followed]
      // A page that crashed has nothing to show.
      .filter(([window]) => !window.isDestroyed() && !window.webContents.isCrashed())
      .map(([window, { id, role }]) => ({ id, role, visibility: visibilityOf(window), selected: this.#selected.has(window) }))
      .sort((a, b) => a.id - b.id)
  }

  /** Selects a window that shows. It does nothing for any other number. */
  select(id: number): void {
    const window = this.#windowOf(id)
    if (window && this.windows().find(listed => listed.id === id)?.visibility === 'shown')
      this.#selected.add(window)
    this.options.onChange()
  }

  deselect(id: number): void {
    const window = this.#windowOf(id)
    if (window)
      this.#selected.delete(window)
    this.options.onChange()
  }

  clear(): void {
    this.#selected.clear()
    this.options.onChange()
  }

  /** Forgets the selection for good, because the session ended. */
  dispose(): void {
    this.#offRegistered()
    for (const { unfollow } of this.#followed.values())
      unfollow()
    this.#followed.clear()
    this.#selected.clear()
  }

  #windowOf(id: number): BrowserWindow | undefined {
    return [...this.#followed].find(([, followed]) => followed.id === id)?.[0]
  }

  #follow(window: BrowserWindow): void {
    const { id, role } = windowIdentityOf(window)
    if (window.isDestroyed() || this.#followed.has(window) || !isCapturableRole(role))
      return
    const { onChange } = this.options
    const offPage = followPage(window, (code) => {
      this.#selected.delete(window)
      if (code === 'window-closed') {
        this.#followed.get(window)?.unfollow()
        this.#followed.delete(window)
      }
      onChange()
    })
    window.on('show', onChange)
    window.on('hide', onChange)
    window.on('minimize', onChange)
    window.on('restore', onChange)
    this.#followed.set(window, {
      id,
      role,
      unfollow: () => {
        offPage()
        window.off('show', onChange)
        window.off('hide', onChange)
        window.off('minimize', onChange)
        window.off('restore', onChange)
      },
    })
  }
}
