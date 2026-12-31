import type { ScreenLock } from '../../electron/screen-lock'
import type { InspectionSource } from './endpoint'
import type { InspectionStartFailureCode } from './files'

import { minutesToMilliseconds } from 'date-fns'
import { powerMonitor } from 'electron'

import { InspectionEndpoint } from './endpoint'
import { InspectionStartFailure, removeInspectionLeftovers } from './files'

/**
 * Why a session ended.
 *
 * - `screen-lock-unknown`: AIRI could tell whether the screen is locked, and then no longer.
 * - `updating`: the running bundle ends or changes, also by a rollback.
 * - `failed`: the system closed the socket.
 */
export type InspectionEnd
  = | 'stopped'
    | 'expired'
    | 'screen-locked'
    | 'screen-lock-unknown'
    | 'suspended'
    | 'updating'
    | 'data-deleted'
    | 'quitting'
    | 'failed'

export interface InspectionState {
  /** The end of the session that runs now, or `null` without one. */
  expiresAtMs: number | null
  /** Why the last session of this app start ended, or `null` while one runs and before the first. */
  ended: InspectionEnd | null
  /** Without lock detection, a session goes on behind a locked screen until its time is over. Tell the user before a start. */
  lockDetection: 'available' | 'unavailable'
}

const SESSION_MS = minutesToMilliseconds(15)

/**
 * The one live inspection session of the profile. It is independent of window history.
 *
 * `start` and `renew` are the authorization, so call them only for a user who asked in AIRI. Nothing starts a session
 * again after its end, and a new one has a new secret.
 *
 * Everything here is synchronous. A restart for an update leaves no time for more, and a client must not get an answer
 * while the rest of a shutdown or a deletion runs.
 */
export class InspectionSession {
  readonly #stopWatching: (() => void)[]
  readonly #listeners = new Set<() => void>()
  #endpoint: InspectionEndpoint | undefined
  #ended: InspectionEnd | null = null
  #disposed = false
  #announcing: NodeJS.Immediate | undefined

  /** Removes what a crash left, so create it once in each app start, after this process got the instance lock. */
  constructor(private readonly options: {
    profileDir: string
    /** See `inspectionSocketBase`. It can throw its `InspectionStartFailure`. */
    socketBase: () => string
    source: InspectionSource
    screenLock: ScreenLock
  }) {
    removeInspectionLeftovers(options.profileDir)
    const onSuspend = (): void => this.end('suspended')
    powerMonitor.on('suspend', onSuspend)
    this.#stopWatching = [
      () => powerMonitor.off('suspend', onSuspend),
      options.screenLock.onChange((locked) => {
        if (locked !== false)
          this.end(locked ? 'screen-locked' : 'screen-lock-unknown')
        this.#announce()
      }),
    ]
  }

  state(): InspectionState {
    return {
      expiresAtMs: this.#running()?.expiresAtMs ?? null,
      ended: this.#ended,
      lockDetection: this.options.screenLock.locked() === null ? 'unavailable' : 'available',
    }
  }

  /** Starts a session of 15 minutes and returns `null`, or why it did not. A session that runs already stays as it is. */
  start(): InspectionStartFailureCode | 'screen-locked' | 'quitting' | null {
    if (this.#disposed)
      return 'quitting'
    if (this.#running())
      return null
    if (this.options.screenLock.locked())
      return 'screen-locked'
    const { profileDir, socketBase, source } = this.options
    return this.#attempt(() => {
      this.#endpoint = InspectionEndpoint.open({
        profileDir,
        socketBase: socketBase(),
        expiresAtMs: Date.now() + SESSION_MS,
        source,
        onEnd: reason => this.end(reason),
      })
      this.#ended = null
    })
  }

  /** Sets the end to 15 minutes from now and returns `null`. After a failure, the session keeps its earlier end. */
  renew(): InspectionStartFailureCode | 'no-session' | null {
    const endpoint = this.#running()
    if (!endpoint)
      return 'no-session'
    return this.#attempt(() => endpoint.renew(Date.now() + SESSION_MS))
  }

  /** Revokes the access. When it returns, no client gets another answer. It does nothing without a session, and never throws. */
  end(reason: InspectionEnd): void {
    const endpoint = this.#endpoint
    if (!endpoint)
      return
    this.#endpoint = undefined
    this.#ended = reason
    endpoint.close()
    this.#announce()
  }

  /** Ends the session for good, because the app quits. */
  dispose(): void {
    this.#disposed = true
    this.end('quitting')
    for (const stop of this.#stopWatching.splice(0))
      stop()
    this.#listeners.clear()
  }

  /** Calls `listener` in the turn after a change of the state, and once for several. Returns a function that stops it. */
  onChange(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }

  /** The endpoint, unless its time is over. Its timer can be late. */
  #running(): InspectionEndpoint | undefined {
    this.#endpoint?.isOver()
    return this.#endpoint
  }

  #attempt(change: () => void): InspectionStartFailureCode | null {
    try {
      change()
    }
    catch (error) {
      if (error instanceof InspectionStartFailure)
        return error.code
      throw error
    }
    this.#announce()
    return null
  }

  /** A listener can be slow or fail, so it must not run inside the event that ends the access. */
  #announce(): void {
    this.#announcing ??= setImmediate(() => {
      this.#announcing = undefined
      for (const listener of this.#listeners)
        listener()
    })
  }
}
