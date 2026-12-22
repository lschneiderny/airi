import type { createContext } from '@moeru/eventa/adapters/electron/main'
import type { BrowserWindow } from 'electron'

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { activeBundle } from '@ergosphere-it/electron/main'
import { defineInvokeHandler } from '@moeru/eventa'
import { app, shell } from 'electron'
import { isLinux, isMacOS, isWindows } from 'std-env'

import {
  electron,
  electronAppGetLegacyArtistryConfig,
  electronAppGetVersion,
  electronAppOpenUserDataFolder,
  electronAppQuit,
} from '../../../shared/eventa'
import { createWindowContext } from '../../libs/electron/window-context'

export function createAppService(params: { context: ReturnType<typeof createContext>['context'], window: BrowserWindow }) {
  defineInvokeHandler(params.context, electron.app.isMacOS, () => isMacOS)
  defineInvokeHandler(params.context, electron.app.isWindows, () => isWindows)
  defineInvokeHandler(params.context, electron.app.isLinux, () => isLinux)
  defineInvokeHandler(params.context, electronAppOpenUserDataFolder, async () => {
    const path = app.getPath('userData')
    const openResult = await shell.openPath(path)
    if (openResult) {
      throw new Error(openResult)
    }
    return { path }
  })
  defineInvokeHandler(params.context, electronAppQuit, () => app.quit())
  defineInvokeHandler(params.context, electronAppGetLegacyArtistryConfig, async () => {
    try {
      const raw = await readFile(join(app.getPath('userData'), 'artistry', 'options.json'), 'utf-8')
      const parsed = JSON.parse(raw) as { artistryProvider?: unknown, artistryGlobals?: unknown }
      return {
        artistryProvider: typeof parsed?.artistryProvider === 'string' ? parsed.artistryProvider : undefined,
        artistryGlobals: parsed?.artistryGlobals && typeof parsed.artistryGlobals === 'object'
          ? parsed.artistryGlobals as Record<string, unknown>
          : undefined,
      }
    }
    catch {
      return null
    }
  })
}

/**
 * Serves the app version to the renderer of one window: the version of the bundle that runs. An update of the bundle
 * changes it without a new installer, so `app.getVersion()` can be older.
 *
 * The handler lives on the window's own context, which hears only IPC from this window, so one request runs one
 * handler. The context, and with it the handler, goes when the window closes.
 */
export function createAppVersionService(params: { window: BrowserWindow }) {
  const { context } = createWindowContext(params.window)
  defineInvokeHandler(context, electronAppGetVersion, () => activeBundle.version)
}
