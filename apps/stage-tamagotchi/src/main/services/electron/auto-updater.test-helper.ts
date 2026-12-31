import type { BundleInfo, LauncherEvent, Updater, UpdaterStatus } from '@ergosphere-it/electron/main'

import { vi } from 'vitest'

export const update = { fromInstaller: false, releaseId: 1776000000000, requires: 'restart', version: '0.9.0-beta.6' } as const

/** An ergosphere-it updater that a test drives with `setStatus`. */
export function createFakeUpdater(initial: UpdaterStatus = { status: 'idle' }) {
  let status = initial
  let channel = 'stable'
  let autoDownload = true
  const statusListeners = new Set<(status: UpdaterStatus) => void>()
  const eventListeners = new Set<(event: LauncherEvent) => void>()
  const bundleListeners = new Set<(bundle: BundleInfo) => void>()
  const emit = (event: LauncherEvent) => {
    for (const listener of eventListeners)
      listener(event)
  }
  const setChannel = vi.fn((next: string) => {
    channel = next
  })
  const setAutoDownload = vi.fn((next: boolean) => {
    autoDownload = next
  })

  const updater = {
    applyUpdate: vi.fn().mockResolvedValue(undefined),
    get autoDownload() {
      return autoDownload
    },
    set autoDownload(next) {
      setAutoDownload(next)
    },
    cancelDownload: vi.fn(async () => status),
    get channel() {
      return channel
    },
    set channel(next) {
      setChannel(next)
    },
    checkForUpdates: vi.fn().mockResolvedValue(undefined),
    cohorts: [],
    delayHealthCheck: vi.fn(),
    dismissRollback: vi.fn().mockResolvedValue(undefined),
    downloadUpdate: vi.fn(async () => status),
    markBundleHealthy: vi.fn(),
    onBundleChange: vi.fn((listener: (bundle: BundleInfo) => void) => {
      bundleListeners.add(listener)
      return () => bundleListeners.delete(listener)
    }),
    onEvent: vi.fn((listener: (event: LauncherEvent) => void) => {
      eventListeners.add(listener)
      return () => eventListeners.delete(listener)
    }),
    onStatus: vi.fn((listener: (status: UpdaterStatus) => void) => {
      statusListeners.add(listener)
      listener(status)
      return () => statusListeners.delete(listener)
    }),
    get status() {
      return status
    },
  } satisfies Updater

  return {
    updater,
    setAutoDownload,
    setChannel,
    emit,
    /** The launcher has moved the windows to the pages of another bundle. */
    changeBundle() {
      for (const listener of bundleListeners)
        listener(update)
    },
    /** Announces a status as the launcher does: first as an event. */
    setStatus(next: UpdaterStatus) {
      status = next
      emit({ type: 'status', status: next })
      for (const listener of statusListeners)
        listener(next)
    },
  }
}
