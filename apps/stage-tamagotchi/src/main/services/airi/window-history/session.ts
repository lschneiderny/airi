import type { StageHostMode } from '../../../../shared/eventa'
import type { WindowHistoryHeader } from '../../../../shared/window-history/recording'

import { randomBytes } from 'node:crypto'
import { versions } from 'node:process'

import { activeBundle } from '@ergosphere-it/electron/main'
import { sha } from '~build/git'
import { safeParse } from 'valibot'

import { windowHistoryBuildSchema } from '../../../../shared/window-history/recording'
import { getCurrentHostCapabilities } from '../../electron/host-capabilities'

/** When something was observed: the UTC time and the monotonic age of the app session. */
export type WindowHistoryInstant = Pick<WindowHistoryHeader, 'at' | 'elapsedMs'>

/** The part of a segment header that describes the running app. */
export type WindowHistoryContext = Pick<WindowHistoryHeader, 'session' | 'build' | 'os' | 'displayBackend' | 'stageMode'>

type Build = WindowHistoryHeader['build']

/** One app session of window history: its random name, its clock, and what runs in it. Create one for each app start. */
export class WindowHistorySession {
  readonly #id = randomBytes(8).toString('hex')
  readonly #stageMode: StageHostMode
  /** The release whose main process runs. `sha` belongs to this release only. */
  readonly #mainReleaseId = activeBundle.releaseId

  constructor(options: { stageMode: StageHostMode }) {
    this.#stageMode = options.stageMode
  }

  /** Read it when the fact is observed, not when it is written. */
  now(): WindowHistoryInstant {
    return { at: new Date().toISOString(), elapsedMs: Math.floor(performance.now()) }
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

  #build(): Build {
    const { version, releaseId, commit, electron } = windowHistoryBuildSchema.entries
    const bundle = { version: activeBundle.version, releaseId: activeBundle.releaseId }
    const build: Build = {
      version: safeParse(version, bundle.version).success ? bundle.version : 'unavailable',
      releaseId: safeParse(releaseId, bundle.releaseId).success ? bundle.releaseId : 'unavailable',
      commit: bundle.releaseId === this.#mainReleaseId && safeParse(commit, sha).success ? sha : 'unavailable',
      electron: safeParse(electron, versions.electron).success ? versions.electron : 'unavailable',
    }
    // Each value is valid now, so only a nightly version that the commit does not confirm can fail here.
    return safeParse(windowHistoryBuildSchema, build).success ? build : { ...build, version: 'unavailable' }
  }
}
