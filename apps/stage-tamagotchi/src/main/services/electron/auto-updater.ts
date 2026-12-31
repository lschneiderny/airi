import type { BundleInfo, LauncherEvent, Updater, UpdaterStatus } from '@ergosphere-it/electron/main'
import type { createContext } from '@moeru/eventa/adapters/electron/main'
import type { AutoUpdaterState } from '@proj-airi/electron-eventa/electron-updater'
import type { BrowserWindow } from 'electron'

import type { ElectronUpdaterChannel } from '../../../shared/eventa'

import process from 'node:process'

import { appendFile, mkdir } from 'node:fs/promises'
import { dirname, join, normalize } from 'node:path'

import { activeBundle, updater as ergosphereUpdater } from '@ergosphere-it/electron/main'
import { useLogg } from '@guiiai/logg'
import { defineInvokeHandler } from '@moeru/eventa'
import { tryCatch } from '@moeru/std'
import { errorMessageFromValue } from '@proj-airi/stage-shared'
import { app } from 'electron'
import { isWindows } from 'std-env'

import {
  autoUpdater as autoUpdaterEventa,
  electronAutoUpdaterStateChanged,
  electronGetUpdaterPreferences,
  electronSetUpdaterPreferences,
} from '../../../shared/eventa'
import { channelOfVersion, updateChannels } from '../../../shared/update-channels'
import { onWindowClosed } from '../../libs/electron/on-window-closed'
import { changesUrlOf, fetchGitHubReleaseNotes, hasGitHubRelease } from './release-notes'

const UPDATE_CHANNEL_ENV_KEY = 'AIRI_UPDATE_CHANNEL'

/**
 * The updater log is next to the session logs of `app/file-logger.ts`, in the user data directory. So an install with
 * its own user data directory, for example a test build, writes its own log.
 */
function updaterLogFile() {
  return join(app.getPath('userData'), 'logs', 'updater-log.txt')
}

async function logToFile(level: 'INFO' | 'WARN' | 'ERROR', message: string) {
  const file = updaterLogFile()
  await mkdir(dirname(file), { recursive: true }).catch(() => {})
  await appendFile(file, `${new Date().toISOString()} [${level}] ${message}\n`).catch(() => {})
}

export type UpdateLane = ElectronUpdaterChannel

function normalizeLane(value: string | undefined): UpdateLane | undefined {
  const lane = value?.toLowerCase()
  return updateChannels.find(channel => channel === lane)
}

/**
 * The lane that the user or the environment chose: `AIRI_UPDATE_CHANNEL`, then the channel that the user chose.
 * Without one, the app follows the channel of its version, see `channelOfVersion`, so a nightly build follows `nightly`.
 *
 * Each lane is a channel of the ergosphere-it release store with the same name.
 */
export function getChosenUpdateLane(storedLane: UpdateLane | undefined): UpdateLane | undefined {
  return normalizeLane(process.env[UPDATE_CHANNEL_ENV_KEY]?.trim()) ?? storedLane
}

function isPathInside(parentPath: string, targetPath: string) {
  const normalizedParent = normalize(parentPath)
  const normalizedTarget = normalize(targetPath)
  const parentWithSeparator = normalizedParent.endsWith('\\') ? normalizedParent : `${normalizedParent}\\`
  return normalizedTarget === normalizedParent || normalizedTarget.startsWith(parentWithSeparator)
}

function getWindowsProtectedInstallRoots() {
  return [
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
    process.env.ProgramW6432,
    process.env.SystemRoot,
    process.env.windir,
  ]
    .filter((value): value is string => Boolean(value))
    .map(value => normalize(value))
}

function requiresAdminForInstallPath(executablePath: string) {
  if (!isWindows)
    return false

  const installDirectory = dirname(executablePath)
  return getWindowsProtectedInstallRoots().some(root => isPathInside(root, installDirectory))
}

/**
 * The update info that the renderer shows. The release ID of a build is its time in milliseconds, so it gives the
 * release date.
 */
function infoOf(bundle: BundleInfo): NonNullable<AutoUpdaterState['info']> {
  return {
    version: bundle.version,
    files: [],
    releaseDate: new Date(bundle.releaseId).toISOString(),
  }
}

function describeBundle(bundle: BundleInfo) {
  return `${bundle.version} (${bundle.releaseId})`
}

/**
 * Maps the status of the ergosphere-it updater to the state that the AIRI renderer knows.
 *
 * With automatic downloads on, the updater downloads an update by itself after a check. With them off, a check stops at
 * `available` until `downloadUpdate`. `ready` is `downloaded`, and `quitAndInstall` applies it: a page reload, a restart,
 * or an installer.
 */
export function stateFromStatus(status: UpdaterStatus): AutoUpdaterState {
  switch (status.status) {
    case 'idle':
    case 'checking':
      return { status: status.status }
    case 'disabled':
      return { status: 'disabled' }
    case 'up-to-date':
      return { status: 'not-available', info: infoOf(activeBundle) }
    case 'available':
      return { status: 'available', info: infoOf(status.update) }
    case 'manual-install-required':
      return { status: 'manual-install-required', info: infoOf(status.update) }
    case 'downloading':
      return {
        status: 'downloading',
        info: infoOf(status.update),
        progress: { percent: status.percent, bytesPerSecond: status.bytesPerSecond, transferred: status.downloadedBytes, total: status.totalBytes },
      }
    case 'preparing':
      // Work after a download, for example a Sparkle patch, has a percentage and no bytes.
      return {
        status: 'downloading',
        info: infoOf(status.update),
        progress: { percent: status.percent, bytesPerSecond: 0, transferred: 0, total: 0 },
      }
    case 'ready':
    case 'applying':
      return { status: 'downloaded', info: infoOf(status.update) }
    case 'download-failed':
      return { status: 'error', info: infoOf(status.update), error: { message: `${status.error.message} The updater tries again at ${status.retryAt}.` } }
    case 'error':
    case 'verification-failed':
      return { status: 'error', error: { message: status.error.message } }
    case 'rolled-back':
      // A rollback runs a bundle that works, and nothing waits. The service logs it and dismisses it.
      return { status: 'not-available', info: infoOf(activeBundle) }
  }
}

export interface AutoUpdater {
  state: AutoUpdaterState
  checkForUpdates: () => Promise<void>
  downloadUpdate: () => Promise<void>
  cancelDownload: () => Promise<void>
  quitAndInstall: () => Promise<void>
  /** Main started every module. With the page of the main window, the running bundle reports healthy. */
  markMainReady: () => void
  /** The main window mounted its page, also after a page-only update reloaded it. */
  markMainPageMounted: () => void
  getPreferredUpdateLane: () => UpdateLane | undefined
  setPreferredUpdateLane: (lane: UpdateLane | undefined) => Promise<void>
  /** Whether a check downloads the update that it finds. The ergosphere-it updater saves it for the next launches. */
  getAutoDownload: () => boolean
  setAutoDownload: (autoDownload: boolean) => void
  subscribe: (callback: (state: AutoUpdaterState) => void) => () => void
}

/** What has to happen before the launcher ends the process, for an update that needs a restart. */
export interface RestartPreparation {
  /** Read it in the same task as the restart. With `false`, the update stays ready, and the user can apply it again. */
  mayRestart: () => boolean
  /** Undoes the preparation, for an update that did not end the app. */
  undo: () => void
}

export interface AutoUpdaterOptions {
  /** Reads the release channel persisted by the application configuration. */
  getStoredUpdateLane?: () => UpdateLane | undefined
  /** Persists a release-channel change requested through updater IPC. */
  setStoredUpdateLane?: (lane: UpdateLane | undefined) => void
  /**
   * Ends what must not outlive the running bundle. Called in the task in which the app or the launcher begins to leave
   * it: for a restart, which can come unasked and without a quit, an installer, new pages or a rollback. It is called again
   * when the pages have changed, because the app runs meanwhile. An update that then fails also called it. It must not
   * throw.
   */
  onLeaveBundle?: () => void
  /**
   * Stores what a quit would store. The launcher restarts the app with `app.exit()`, which emits no `before-quit`. It must
   * not reject, and the update waits for it.
   */
  beforeRestart?: () => Promise<RestartPreparation | undefined>
  /** The updater of `@ergosphere-it/electron/main`. Tests pass their own. */
  updater?: Updater
  /** Reads the release notes of a version. Tests pass their own. */
  fetchReleaseNotes?: (version: string) => Promise<string | undefined>
}

/**
 * Whether the launcher begins to leave the running bundle with this event. Withdrawn bundles and rollbacks skip `applying`.
 *
 * `rollback` comes only after the launcher wrote its state. `health-timeout` and `boot-failed` come before that. The
 * bundle of the installer goes on after them, because nothing is older.
 */
function leavesBundle(event: LauncherEvent): boolean {
  switch (event.type) {
    case 'status':
      return event.status.status === 'applying'
    case 'restart':
    case 'reload':
    case 'health-timeout':
    case 'boot-failed':
    case 'rollback':
      return true
    default:
      return false
  }
}

/** After a failed request for release notes, the service asks again only after this time. */
const RELEASE_NOTES_RETRY_MS = 10 * 60 * 1000

/** The statuses that show an update to the user, so the renderer shows its changes. */
const statusesWithChanges: ReadonlyArray<AutoUpdaterState['status']> = ['available', 'manual-install-required', 'downloading', 'downloaded']

/**
 * Serves the AIRI updater contract with the ergosphere-it updater, which the launcher runs. It checks at launch and
 * then every hour by itself, downloads bundles and installers, and rolls back a bundle that does not report healthy.
 *
 * The launcher alone decides whether updates are off, see `isUpdaterDisabled` in `src/shared/update-source.ts`. This
 * service reads the decision from the status of the updater: with `disabled`, it reports `disabled` and never reaches
 * the updater.
 */
export function setupAutoUpdater(options: AutoUpdaterOptions = {}): AutoUpdater {
  const log = useLogg('auto-updater').useGlobalConfig()
  const updater = options.updater ?? ergosphereUpdater
  let storedPreferredLane = options.getStoredUpdateLane?.()

  /** Moves the updater to `lane`, and returns whether the channel changed. The updater saves it for the next launches. */
  function follow(lane: UpdateLane) {
    if (updater.channel === lane)
      return false

    log.log(`[auto-updater] follows the channel ${lane}`)
    updater.channel = lane
    return true
  }

  const withDiagnostics = (next: AutoUpdaterState): AutoUpdaterState => ({
    ...next,
    diagnostics: {
      platform: process.platform,
      arch: process.arch,
      channel: updater.channel,
      logFilePath: updaterLogFile(),
      executablePath: process.execPath,
      installDirectory: dirname(process.execPath),
      requiresAdminForInstallPath: requiresAdminForInstallPath(process.execPath),
      isOverrideActive: !!process.env[UPDATE_CHANNEL_ENV_KEY],
    },
  })

  const fetchReleaseNotes = options.fetchReleaseNotes ?? fetchGitHubReleaseNotes
  /** The notes of each version that has a release. `undefined` notes with a time mark a failed request. */
  const releaseNotes = new Map<string, { notes?: string, failedAt?: number }>()
  /** The last state before `withChanges`, so the notes can arrive later. */
  let latest: AutoUpdaterState = stateFromStatus(updater.status)

  /**
   * Adds the changes of the update to `next`: the page that lists them, and the release notes after they arrive.
   * The first state of a version starts the request, and its result broadcasts the state again.
   */
  function withChanges(next: AutoUpdaterState): AutoUpdaterState {
    const version = next.info?.version
    if (!next.info || !version || !statusesWithChanges.includes(next.status))
      return next

    if (hasGitHubRelease(version))
      loadReleaseNotes(version)

    return {
      ...next,
      info: { ...next.info, releaseNotes: releaseNotes.get(version)?.notes },
      changesUrl: changesUrlOf(activeBundle.version, version),
    }
  }

  function loadReleaseNotes(version: string) {
    const entry = releaseNotes.get(version)
    if (entry && (entry.failedAt === undefined || Date.now() - entry.failedAt < RELEASE_NOTES_RETRY_MS))
      return

    // An entry without a time marks a running request.
    releaseNotes.set(version, {})
    fetchReleaseNotes(version)
      .then((notes) => {
        releaseNotes.set(version, { notes })
        if (notes && latest.info?.version === version)
          broadcast(latest)
      })
      .catch((error) => {
        releaseNotes.set(version, { failedAt: Date.now() })
        log.withError(error).warn(`[auto-updater] cannot read the release notes of v${version}`)
      })
  }

  let state: AutoUpdaterState = withDiagnostics(withChanges(latest))
  const hooks = new Set<(state: AutoUpdaterState) => void>()

  function broadcast(next: AutoUpdaterState) {
    latest = next
    state = withDiagnostics(withChanges(next))

    for (const listener of hooks) {
      try {
        listener(state)
      }
      catch (error) {
        log.withError(error).error('Failed to notify listener')
      }
    }
  }

  function broadcastUpdaterError(error: unknown, reason: string) {
    broadcast({
      status: 'error',
      error: { message: errorMessageFromValue(error) },
    })
    log.withError(error).error(reason)
  }

  if (updater.status.status !== 'disabled') {
    // NOTICE:
    // Up to v0.13.0, the launcher saved `latest`, `alpha`, or `beta`, which the store never had. Each check got a 404.
    // `src/main/configs/global.ts` maps the choice of the user. This maps the channel that the launcher saved.
    // Remove it after the next stable release, with the mapping in `global.ts`.
    const savedRemovedChannel = ['latest', 'alpha', 'beta'].includes(updater.channel)
    const lane = getChosenUpdateLane(storedPreferredLane) ?? (savedRemovedChannel ? channelOfVersion(activeBundle.version) : undefined)
    if (lane)
      follow(lane)
  }

  updater.onBundleChange(() => options.onLeaveBundle?.())
  updater.onEvent((event: LauncherEvent) => {
    // First, because the launcher ends the process in the same task as a restart.
    if (leavesBundle(event))
      options.onLeaveBundle?.()

    // A download reports progress many times a second. Its start and its end are statuses of their own.
    if (event.type === 'status' && event.status.status === 'downloading')
      return

    void logToFile(event.type === 'boot-failed' || event.type === 'rollback' ? 'ERROR' : 'INFO', JSON.stringify(event))
  })

  updater.onStatus((status) => {
    if (status.status === 'rolled-back') {
      const message = `[auto-updater] left ${describeBundle(status.from)} for ${describeBundle(status.to)}: ${status.reason}`
      log.warn(message)
      void logToFile('WARN', message)
      void updater.dismissRollback()
    }
    if (status.status === 'error' || status.status === 'verification-failed' || status.status === 'download-failed')
      void logToFile('ERROR', `[auto-updater] ${status.status} ${status.error.code}: ${status.error.message}`)

    broadcast(stateFromStatus(status))
  })

  // A second click while the update applies waits for the same apply. A reload keeps the app, so a later update can
  // apply again.
  let applying: Promise<void> | undefined

  async function applyReadyUpdate() {
    options.onLeaveBundle?.()
    const { status } = updater
    // An installer quits the app the normal way, and a reload keeps it.
    if (status.status !== 'ready' || status.update.requires !== 'restart') {
      await updater.applyUpdate()
      return
    }

    const preparation = await options.beforeRestart?.()
    // A check can withdraw or replace the update meanwhile. The user agreed to the one from before.
    const { status: current } = updater
    const unchanged = current.status === 'ready' && current.update.releaseId === status.update.releaseId
    const mayRestart = preparation?.mayRestart() ?? true
    if (!mayRestart) {
      const message = '[auto-updater] did not restart, because a change to window history was under way'
      log.warn(message)
      void logToFile('WARN', message)
    }
    let restarting = false
    try {
      if (unchanged && mayRestart) {
        await updater.applyUpdate()
        restarting = updater.status.status === 'applying'
      }
    }
    finally {
      if (!restarting)
        preparation?.undo()
    }
  }

  // The launcher keeps a new bundle only when it reports healthy, and rolls it back otherwise. The bundle works when
  // main started every module and the main window finished loading its stage. After a page-only update, the reloaded
  // page reports again.
  let mainReady = false
  let pageMounted = false
  function reportHealthWhenReady() {
    if (mainReady && pageMounted && updater.status.status !== 'disabled')
      updater.markBundleHealthy()
  }

  return {
    get state() {
      return state
    },
    async checkForUpdates() {
      if (updater.status.status === 'disabled')
        return

      await updater.checkForUpdates().catch(error => broadcastUpdaterError(error, 'checkForUpdates() failed'))
    },
    async downloadUpdate() {
      // The updater does nothing when no update is available.
      await updater.downloadUpdate().catch(error => broadcastUpdaterError(error, 'downloadUpdate() failed'))
    },
    async cancelDownload() {
      if (updater.status.status === 'disabled')
        return

      await updater.cancelDownload().catch(error => broadcastUpdaterError(error, 'cancelDownload() failed'))
    },
    async quitAndInstall() {
      if (!applying && updater.status.status !== 'ready')
        return

      applying ??= applyReadyUpdate()
        .catch(error => broadcastUpdaterError(error, 'applyUpdate() failed'))
        .finally(() => {
          applying = undefined
        })
      await applying
    },
    markMainReady() {
      mainReady = true
      reportHealthWhenReady()
    },
    markMainPageMounted() {
      pageMounted = true
      reportHealthWhenReady()
    },
    getPreferredUpdateLane() {
      return storedPreferredLane
    },
    async setPreferredUpdateLane(lane) {
      if (storedPreferredLane === lane)
        return

      storedPreferredLane = lane
      options.setStoredUpdateLane?.(lane)
      const next = getChosenUpdateLane(lane) ?? channelOfVersion(activeBundle.version)
      if (updater.status.status !== 'disabled' && follow(next)) {
        // Start the check without waiting for an automatic download to finish, so the channel selector stays responsive.
        void updater.checkForUpdates().catch(error => broadcastUpdaterError(error, 'checkForUpdates() failed'))
      }
    },
    getAutoDownload() {
      return updater.autoDownload
    },
    setAutoDownload(autoDownload) {
      if (updater.status.status === 'disabled' || updater.autoDownload === autoDownload)
        return

      log.log(`[auto-updater] automatic downloads ${autoDownload ? 'on' : 'off'}`)
      updater.autoDownload = autoDownload
    },
    subscribe(callback) {
      hooks.add(callback)

      try {
        callback(state)
      }
      catch {}

      return () => {
        hooks.delete(callback)
      }
    },
  }
}

/**
 * Serves the updater IPC to the renderer of one window.
 *
 * `context` must hear only this window, so one click runs one handler. Use the context from `createWindowContext`.
 *
 * Returns a cleanup that stops the state broadcast and removes the handlers before the window closes.
 */
export function createAutoUpdaterService(params: { context: ReturnType<typeof createContext>['context'], window: BrowserWindow, service: AutoUpdater }) {
  const { context, window, service } = params

  const log = useLogg('auto-updater-service').useGlobalConfig()

  const unsubscribe = service.subscribe((state) => {
    if (window.isDestroyed())
      return

    tryCatch(() => context.emit(electronAutoUpdaterStateChanged, state))
  })

  const cleanups: Array<() => void> = [
    unsubscribe,
    defineInvokeHandler(context, autoUpdaterEventa.getState, () => service.state),
    defineInvokeHandler(context, autoUpdaterEventa.checkForUpdates, async () => {
      await service.checkForUpdates().catch(error => log.withError(error).error('checkForUpdates() failed'))
      return service.state
    }),
    defineInvokeHandler(context, autoUpdaterEventa.downloadUpdate, async () => {
      await service.downloadUpdate()
      return service.state
    }),
    defineInvokeHandler(context, autoUpdaterEventa.cancelDownload, async () => {
      await service.cancelDownload()
      return service.state
    }),
    defineInvokeHandler(context, electronGetUpdaterPreferences, async () => ({
      autoDownload: service.getAutoDownload(),
      channel: service.getPreferredUpdateLane(),
    })),
    defineInvokeHandler(context, electronSetUpdaterPreferences, async (payload) => {
      // The renderer sends every preference, so a missing channel means auto. Set the download preference first, so a
      // check after a new channel follows it.
      if (payload)
        service.setAutoDownload(payload.autoDownload)
      await service.setPreferredUpdateLane(payload?.channel)
      return {
        autoDownload: service.getAutoDownload(),
        channel: service.getPreferredUpdateLane(),
      }
    }),
    defineInvokeHandler(context, autoUpdaterEventa.quitAndInstall, async () => {
      await service.quitAndInstall()
    }),
  ]

  const cleanup = () => {
    for (const fn of cleanups)
      fn()
  }

  onWindowClosed(window, cleanup)
  return cleanup
}
