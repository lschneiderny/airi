import type { NativeImage } from 'electron'

import type { CaptureFailure, CaptureRequestState, CaptureReview, CaptureWindow } from '../../../../shared/eventa'
import type { CapturableRole } from '../../../../shared/window-inspection/capturable-roles'
import type { InspectionReply } from '../../../../shared/window-inspection/protocol'

import { Buffer } from 'node:buffer'

import { useLogg } from '@guiiai/logg'
import { minutesToMilliseconds, secondsToMilliseconds } from 'date-fns'
import { BrowserWindow } from 'electron'

import { isCapturableRole } from '../../../../shared/window-inspection/capturable-roles'
import { MAX_IMAGE_BYTES } from '../../../../shared/window-inspection/protocol'
import { isKnownWindowId, onWindowRoleRegistered, windowIdentityOf } from '../../../windows/shared/identity'
import { onShownSurfaceChanged } from '../../../windows/shared/shown-surface'
import { followPage } from './follow-page'

/** How long the system may take for the picture. */
const PICTURE_TIMEOUT_MS = secondsToMilliseconds(10)
const REVIEW_TIMEOUT_MS = minutesToMilliseconds(1)
/** How long an approved image waits for the program to take its next part. No other call of that program counts. */
const TRANSFER_TIMEOUT_MS = secondsToMilliseconds(30)

type CaptureRefusal = Extract<InspectionReply<'requestCapture'>, { ok: false }>
type CaptureEnd = CaptureRefusal['code']

/** What Developers tells the user. The other ends are a decision of the user, or the end of the session. */
const FAILURES: Partial<Record<CaptureEnd, CaptureFailure>> = {
  'capture-timeout': 'timeout',
  'window-changed': 'window-changed',
  'window-closed': 'window-changed',
  'capture-unavailable': 'window-hidden',
  'capture-too-large': 'too-large',
  'capture-failed': 'failed',
}

export interface CapturePreview {
  /** Brings the review to the front, for a user who asked for that. */
  show: () => void
  /** Takes the review away at once. */
  close: () => void
}

/**
 * Shows `review` to the user, and calls `decide` with the answer or when it cannot show. Only the first call of `decide`
 * counts, so a window that closes after an answer can call it again.
 */
export type OpenCapturePreview = (review: CaptureReview, decide: (decision: 'approved' | CaptureEnd) => void) => CapturePreview

/**
 * One image that the user approved. Only the program that asked gets this, so keep it with the connection of that program.
 * It holds the image no longer than the approval stands.
 */
export interface ApprovedCapture {
  ok: true
  window: number
  width: number
  height: number
  /** The size of the whole image. */
  bytes: number
  /**
   * Hands over a copy of the next bytes, at most `maxBytes`, after a check that the approval still stands. It answers
   * `null` when the approval ended, and after the last byte. The approval ends `TRANSFER_TIMEOUT_MS` after the last part.
   */
  read: (maxBytes: number) => Buffer | null
}

/** The one capture, review or transfer of a session. */
interface CaptureRequest {
  window: BrowserWindow
  id: number
  preview?: CapturePreview
  /** The approved image, until the program has all of it. */
  image?: Buffer
  /** Ends the request with `code` after `ms`, in place of the limit before. */
  limit: (ms: number, code: CaptureEnd) => void
  /** Takes the review away and stops its time. */
  dismiss: () => void
  /** Lets go of everything, without an answer. */
  release: () => void
  /** Does the same, and refuses the request unless the user approved it before. */
  end: (code: CaptureEnd, failure?: CaptureFailure) => void
}

const refuse = (code: CaptureEnd): CaptureRefusal => ({ ok: false, code })

/**
 * Whether the user can have `window` in front of them, for a screenshot of it and for the review of one. It needs a clear
 * yes from Electron, on Wayland too, where window history and Developers ignore what Electron says about a minimized
 * window. Without an answer, the window counts as hidden.
 */
export function captureVisibilityOf(window: BrowserWindow): CaptureWindow['visibility'] {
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
 * A selection is for the page that the user saw. It goes when that page navigates, reloads, crashes or shows another
 * surface of the fullscreen mode, and when the window closes. A request ends with it, also during the transfer of an
 * approved image, and nothing keeps the picture then.
 */
export class InspectionCaptures {
  readonly #selected = new Set<BrowserWindow>()
  /** Every open window that can be captured, with the function that stops listening to it. */
  readonly #followed = new Map<BrowserWindow, FollowedWindow>()
  readonly #offRegistered: () => void
  #pending: CaptureRequest | undefined
  /** Whether Electron still takes a picture. It cannot be cancelled, so it can outlast its request. */
  #capturing = false
  #lastRequest: CaptureRequestState | null = null

  constructor(private readonly options: {
    /** Called after `windows` or `lastRequest` can have another answer. */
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

  /** What Developers shows about the request under way, or about the last one. */
  get lastRequest(): CaptureRequestState | null {
    return this.#lastRequest
  }

  /** Brings the review that waits to the front. */
  showReview(): void {
    this.#pending?.preview?.show()
  }

  /**
   * Takes one picture of the page of a selected window, shows it to the user, and answers with the decision. It never
   * rejects, and answers within `PICTURE_TIMEOUT_MS` and `REVIEW_TIMEOUT_MS`.
   *
   * `signal` is the connection of the program that asked. The request and an approved image end with it.
   */
  async request(id: number, signal: AbortSignal): Promise<CaptureRefusal | ApprovedCapture> {
    // A signal that aborted before tells no listener.
    if (signal.aborted)
      return refuse('capture-failed')
    const target = this.#pending || this.#capturing ? 'capture-busy' : this.#targetOf(id)
    if (typeof target === 'string')
      return refuse(target)
    const { window, role } = target

    const { promise, resolve } = Promise.withResolvers<CaptureRefusal | ApprovedCapture>()
    let timeout: NodeJS.Timeout | undefined
    // The listener goes with the request, so the one under way is this one.
    const onAbort = (): void => this.#pending?.end('capture-failed', 'requester-left')
    const pending: CaptureRequest = {
      window,
      id,
      limit: (ms, code) => {
        clearTimeout(timeout)
        timeout = setTimeout(pending.end, ms, code)
      },
      dismiss: () => {
        clearTimeout(timeout)
        const { preview } = pending
        pending.preview = undefined
        try {
          preview?.close()
        }
        catch {
          // The answer stands all the same. The error can hold private text.
          useLogg('window-inspection').useGlobalConfig().warn('The review of a screenshot did not close')
        }
      },
      release: () => {
        this.#pending = undefined
        pending.image = undefined
        signal.removeEventListener('abort', onAbort)
        pending.dismiss()
      },
      end: (code, failure = FAILURES[code]) => {
        if (this.#pending !== pending)
          return
        const approved = pending.image !== undefined
        pending.release()
        resolve(refuse(code))
        // The program can have a part of an approved image, so the user must not read that AIRI sent none.
        this.#report(failure ? { state: 'failed', reason: approved ? 'interrupted' : failure } : null)
      },
    }
    pending.limit(PICTURE_TIMEOUT_MS, 'capture-failed')
    this.#pending = pending
    signal.addEventListener('abort', onAbort)
    this.#report(null)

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
      // Wayland can minimize a window without an event, so this looks again.
      if (!this.#stands(pending))
        return
      const image = picture.toPNG()
      if (image.length === 0 || image.length > MAX_IMAGE_BYTES) {
        pending.end(image.length === 0 ? 'capture-failed' : 'capture-too-large')
        return
      }
      const size = sizeOfPng(image)
      const expiresAtMs = Date.now() + REVIEW_TIMEOUT_MS
      pending.limit(REVIEW_TIMEOUT_MS, 'capture-timeout')
      let decided = false
      pending.preview = this.options.openPreview({ image, ...size, window: id, role, expiresAtMs }, (decision) => {
        if (decided)
          return
        decided = true
        if (decision !== 'approved') {
          pending.end(decision)
          return
        }
        if (!this.#stands(pending))
          return
        // The timer can be late.
        if (Date.now() >= expiresAtMs) {
          pending.end('capture-timeout')
          return
        }
        pending.image = image
        pending.dismiss()
        resolve(this.#approve(pending, image.length, size))
        this.#report(null)
      })
      this.#report({ state: 'review', window: id, role, expiresAtMs })
    }
    // A picture can come late or never, so the answer does not wait for it. Its error can hold private text.
    review().catch(() => pending.end('capture-failed'))
    return promise
  }

  #report(state: CaptureRequestState | null): void {
    this.#lastRequest = state
    this.options.onChange()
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
    if (!isKnownWindowId(id))
      return 'window-not-found'
    const window = BrowserWindow.getAllWindows().find(open => !open.isDestroyed() && windowIdentityOf(open).id === id)
    if (!window)
      return 'window-closed'
    const { role } = windowIdentityOf(window)
    if (!isCapturableRole(role))
      return 'capture-unavailable'
    if (!this.#selected.has(window))
      return 'capture-not-selected'
    return captureVisibilityOf(window) === 'shown' ? { window, role } : 'capture-unavailable'
  }

  /**
   * Whether the session, the selection and the window still allow `pending`. If not, it is over when this returns. An
   * event ends most requests at once, and this is for a timer or an event that comes late.
   */
  #stands(pending: CaptureRequest): boolean {
    // `isOver` can end the session, and with it the request.
    if (this.options.isOver() || this.#pending !== pending)
      return false
    const target = this.#targetOf(pending.id)
    if (typeof target === 'string')
      pending.end(target)
    return typeof target !== 'string'
  }

  /** Apart from `request`, so that what the program keeps holds the image through `pending` alone. */
  #approve(pending: CaptureRequest, bytes: number, size: { width: number, height: number }): ApprovedCapture {
    let sent = 0
    let deadlineMs = 0
    const awaitNext = (): void => {
      deadlineMs = Date.now() + TRANSFER_TIMEOUT_MS
      pending.limit(TRANSFER_TIMEOUT_MS, 'capture-timeout')
    }
    awaitNext()
    return {
      ok: true,
      window: pending.id,
      ...size,
      bytes,
      read: (maxBytes) => {
        const image = this.#stands(pending) && pending.image
        if (!image)
          return null
        // The timer can be late.
        if (Date.now() >= deadlineMs) {
          pending.end('capture-timeout')
          return null
        }
        const part = image.subarray(sent, sent + maxBytes)
        // `part` shares the memory of the image, and `Buffer.from` can share a pool. `alloc` never does.
        const chunk = Buffer.alloc(part.length)
        part.copy(chunk)
        sent += chunk.length
        if (sent === bytes)
          pending.release()
        else
          awaitNext()
        return chunk
      },
    }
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
    const endPage = (code: 'window-changed' | 'window-closed'): void => {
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
    }
    const offPage = followPage(window, endPage)
    const offSurface = onShownSurfaceChanged(window, () => endPage('window-changed'))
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
        offSurface()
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
