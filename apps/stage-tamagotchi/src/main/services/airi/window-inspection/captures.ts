import type { Buffer } from 'node:buffer'

import type { NativeImage } from 'electron'

import type { CaptureReview, CaptureWindow } from '../../../../shared/eventa'
import type { CapturableRole } from '../../../../shared/window-inspection/capturable-roles'
import type { InspectionReply } from '../../../../shared/window-inspection/protocol'

import { useLogg } from '@guiiai/logg'
import { minutesToMilliseconds, secondsToMilliseconds } from 'date-fns'
import { BrowserWindow } from 'electron'

import { isCapturableRole } from '../../../../shared/window-inspection/capturable-roles'
import { MAX_IMAGE_BYTES } from '../../../../shared/window-inspection/protocol'
import { isKnownWindowId, onWindowRoleRegistered, windowIdentityOf } from '../../../windows/shared/identity'
import { followPage } from './follow-page'

/** How long the system may take for the picture. */
const PICTURE_TIMEOUT_MS = secondsToMilliseconds(10)
const REVIEW_TIMEOUT_MS = minutesToMilliseconds(1)

type CaptureRefusal = Extract<InspectionReply<'requestCapture'>, { ok: false }>
type CaptureEnd = CaptureRefusal['code']

/**
 * Shows `review` to the user, calls `end` when the user refuses it or it cannot show, and returns a function that takes
 * it away at once.
 */
export type OpenCapturePreview = (review: CaptureReview, end: (code: CaptureEnd) => void) => () => void

const refuse = (code: CaptureEnd): CaptureRefusal => ({ ok: false, code })

/**
 * Whether a screenshot can show what the user has in front of them. It needs a clear yes from Electron, on Wayland too,
 * where window history and Developers ignore what Electron says about a minimized window. Without an answer, the window
 * counts as hidden.
 */
function captureVisibilityOf(window: BrowserWindow): CaptureWindow['visibility'] {
  try {
    if (window.isMinimized())
      return 'minimized'
    return window.isVisible() ? 'shown' : 'hidden'
  }
  catch {
    return 'hidden'
  }
}

/** Counts the pages of all sessions, so that a row of an older list names no page of this one. */
let nextPage = 1

interface FollowedWindow {
  id: number
  role: CapturableRole
  /** See `CaptureWindow`. */
  page: number
  unfollow: () => void
}

/**
 * The windows that the user selected for screenshots, in one live inspection. Create one for each session, so that every
 * session starts with none.
 *
 * A selection is for the page that the user saw. It goes when that page navigates, reloads or crashes, and when the
 * window closes. A request that waits ends with it, and nothing keeps the picture then.
 */
export class InspectionCaptures {
  readonly #selected = new Set<BrowserWindow>()
  /** Every open window that can be captured, with the function that stops listening to it. */
  readonly #followed = new Map<BrowserWindow, FollowedWindow>()
  readonly #offRegistered: () => void
  /** The one request that waits for its picture or for the user. `end` does everything at once. */
  #pending: { window: BrowserWindow, end: (code: CaptureEnd) => void } | undefined
  /** Whether Electron still takes a picture. It cannot be cancelled, so it can outlast its request. */
  #capturing = false

  constructor(private readonly options: {
    /** Called after `windows` can have another answer. */
    onChange: () => void
    /** Whether the time of the session is over. Its timer can be late. */
    isOver: () => boolean
    openPreview: OpenCapturePreview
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
      .map(([window, { id, role, page }]) => ({ id, role, page, visibility: captureVisibilityOf(window), selected: this.#selected.has(window) }))
      .sort((a, b) => a.id - b.id)
  }

  /** Selects a window that shows and still has the page that the user saw in the list. It does nothing for any other. */
  select(id: number, page: number): void {
    const window = this.#windowOf(id)
    const listed = this.windows().find(open => open.id === id)
    if (window && listed?.page === page && listed.visibility === 'shown')
      this.#selected.add(window)
    this.options.onChange()
  }

  deselect(id: number): void {
    const window = this.#windowOf(id)
    if (window) {
      this.#selected.delete(window)
      this.#endFor(window, 'capture-not-selected')
    }
    this.options.onChange()
  }

  clear(): void {
    this.#selected.clear()
    this.#pending?.end('capture-not-selected')
    this.options.onChange()
  }

  /**
   * Takes one picture of the page of a selected window and shows it to the user. It never rejects, and ends within
   * `PICTURE_TIMEOUT_MS` and `REVIEW_TIMEOUT_MS`. After `signal` aborted, its answer means nothing.
   *
   * Nothing can approve a picture yet, so every answer is a refusal, and the picture leaves main only for the preview.
   */
  async request(id: number, signal: AbortSignal): Promise<CaptureRefusal> {
    // A signal that aborted before tells no listener.
    if (signal.aborted)
      return refuse('capture-failed')
    const target = this.#pending || this.#capturing ? 'capture-busy' : this.#targetOf(id)
    if (typeof target === 'string')
      return refuse(target)
    const { window, role } = target

    const { promise, resolve } = Promise.withResolvers<CaptureEnd>()
    let timeout: NodeJS.Timeout | undefined
    let closePreview: (() => void) | undefined
    // The listener goes with the request, so the one that waits is this one.
    const onAbort = (): void => this.#pending?.end('capture-failed')
    const pending = {
      window,
      end: (code: CaptureEnd): void => {
        if (this.#pending !== pending)
          return
        this.#pending = undefined
        clearTimeout(timeout)
        signal.removeEventListener('abort', onAbort)
        try {
          closePreview?.()
        }
        catch {
          // The request ends all the same. The error can hold private text.
          useLogg('window-inspection').useGlobalConfig().warn('The review of a screenshot did not close')
        }
        resolve(code)
      },
    }
    timeout = setTimeout(pending.end, PICTURE_TIMEOUT_MS, 'capture-failed')
    this.#pending = pending
    signal.addEventListener('abort', onAbort)

    const capture = async (): Promise<NativeImage> => {
      this.#capturing = true
      try {
        // An empty rectangle stands for the whole page. The window stays as it is, also when it hides meanwhile.
        return await window.webContents.capturePage({ x: 0, y: 0, width: 0, height: 0 }, { stayHidden: true })
      }
      finally {
        this.#capturing = false
      }
    }

    const review = async (): Promise<void> => {
      const picture = await capture()
      if (this.options.isOver() || this.#pending !== pending)
        return
      // Wayland can minimize a window without an event.
      if (captureVisibilityOf(window) !== 'shown') {
        pending.end('capture-unavailable')
        return
      }
      const image = picture.toPNG()
      if (image.length === 0 || image.length > MAX_IMAGE_BYTES) {
        pending.end(image.length === 0 ? 'capture-failed' : 'capture-too-large')
        return
      }
      clearTimeout(timeout)
      timeout = setTimeout(pending.end, REVIEW_TIMEOUT_MS, 'capture-timeout')
      closePreview = this.options.openPreview({ image, ...sizeOfPng(image), window: id, role, expiresAtMs: Date.now() + REVIEW_TIMEOUT_MS }, pending.end)
    }
    // A picture can come late or never, so the answer does not wait for it. Its error can hold private text.
    review().catch(() => pending.end('capture-failed'))
    return refuse(await promise)
  }

  /** Forgets the selection for good, because the session ended. */
  dispose(): void {
    this.#offRegistered()
    for (const { unfollow } of this.#followed.values())
      unfollow()
    this.#followed.clear()
    this.#selected.clear()
    this.#pending?.end('capture-not-selected')
  }

  /** The window that a request can have a picture of now, or why it can have none. */
  #targetOf(id: number): { window: BrowserWindow, role: CapturableRole } | CaptureEnd {
    const window = BrowserWindow.getAllWindows().find(open => !open.isDestroyed() && windowIdentityOf(open).id === id)
    if (!window)
      return isKnownWindowId(id) ? 'window-closed' : 'window-not-found'
    const { role } = windowIdentityOf(window)
    // The review of a screenshot is no subject of an inspection.
    if (role === 'capture-preview')
      return 'window-not-found'
    if (!isCapturableRole(role))
      return 'capture-unavailable'
    if (!this.#selected.has(window))
      return 'capture-not-selected'
    return captureVisibilityOf(window) === 'shown' ? { window, role } : 'capture-unavailable'
  }

  #endFor(window: BrowserWindow, code: CaptureEnd): void {
    if (this.#pending?.window === window)
      this.#pending.end(code)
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
      this.#endFor(window, code)
      const followed = this.#followed.get(window)
      if (code === 'window-closed') {
        followed?.unfollow()
        this.#followed.delete(window)
      }
      else if (followed) {
        followed.page = nextPage++
      }
      onChange()
    })
    const onVisibility = (): void => {
      if (captureVisibilityOf(window) !== 'shown')
        this.#endFor(window, 'capture-unavailable')
      onChange()
    }
    window.on('show', onVisibility)
    window.on('hide', onVisibility)
    window.on('minimize', onVisibility)
    window.on('restore', onVisibility)
    this.#followed.set(window, {
      id,
      role,
      page: nextPage++,
      unfollow: () => {
        offPage()
        window.off('show', onVisibility)
        window.off('hide', onVisibility)
        window.off('minimize', onVisibility)
        window.off('restore', onVisibility)
      },
    })
  }
}

/** The size in image pixels, from the header that every PNG begins with. A `NativeImage` tells its size in points. */
function sizeOfPng(image: Buffer): { width: number, height: number } {
  return { width: image.readUInt32BE(16), height: image.readUInt32BE(20) }
}
