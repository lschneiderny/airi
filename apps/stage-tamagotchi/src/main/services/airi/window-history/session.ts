import type { StageHostMode } from '../../../../shared/eventa'
import type { WindowHistoryBuild, WindowHistoryHeader } from '../../../../shared/window-history/recording'

import { randomBytes } from 'node:crypto'
import { versions } from 'node:process'

import { activeBundle } from '@ergosphere-it/electron/main'
import { sha } from '~build/git'

import { windowHistoryBuildOf } from '../../../../shared/window-history/recording'
import { getCurrentHostCapabilities } from '../../electron/host-capabilities'

/** When something was observed: the UTC time and the monotonic age of the app session. */
export type WindowHistoryInstant = Pick<WindowHistoryHeader, 'at' | 'elapsedMs'>

/** The part of a segment header that describes the running app. */
export type WindowHistoryContext = Pick<WindowHistoryHeader, 'session' | 'build' | 'os' | 'displayBackend' | 'stageMode'>

/** One app session of window history: its random name, its clock, and what runs in it. Create one for each app start. */
export class WindowHistorySession {
  readonly #id = randomBytes(8).toString('hex')
  readonly #stageMode: StageHostMode
  /** The release whose main process runs. `sha` belongs to this release only. */
  readonly #mainReleaseId = activeBundle.releaseId
  /** The least `elapsedMs` of the next observation. */
  #nextElapsedMs = 0

  constructor(options: { stageMode: StageHostMode }) {
    this.#stageMode = options.stageMode
  }

  /** Read it when the fact is observed, not when it is written. */
  now(): WindowHistoryInstant {
    return { at: new Date().toISOString(), elapsedMs: Math.max(Math.floor(performance.now()), this.#nextElapsedMs) }
  }

  /**
   * An instant that divides the session: `elapsedMs` of everything observed before this call is at most this one, and of
   * everything after it is greater. An observation later in the same millisecond therefore counts as one millisecond on.
   */
  cutoff(): WindowHistoryInstant {
    const instant = this.now()
    this.#nextElapsedMs = instant.elapsedMs + 1
    return instant
  }

  /**
   * Read it for every segment, and compare `build` before a write: an update of the pages changes the running bundle
   * without a restart, and then a new segment has to start.
   */
  context(): WindowHistoryContext {
    const { host } = getCurrentHostCapabilities()
    return {
      session: this.#id,
      build: this.#build(),
      os: host === 'macos' || host === 'windows' ? host : 'linux',
      displayBackend: host,
      stageMode: this.#stageMode,
    }
  }

  #build(): WindowHistoryBuild {
    const { version, releaseId } = activeBundle
    return windowHistoryBuildOf({ version, releaseId, commit: releaseId === this.#mainReleaseId ? sha : null, electron: versions.electron })
  }
}
