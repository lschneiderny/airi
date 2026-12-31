import type { LauncherEvent, Updater } from '@ergosphere-it/electron/main'

import process from 'node:process'

import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { startLauncher } from '@ergosphere-it/electron/launcher'
import { minutesToMilliseconds } from 'date-fns'
import { app } from 'electron'
import { vi } from 'vitest'

import { nativeVersion } from '../../../../native-version'

interface Release { descriptor: object }

// The packages that the pinned updater itself uses, as in `scripts/check-launcher.ts`. The app does not depend on them.
const requireFromUpdater = createRequire(createRequire(import.meta.url).resolve('@ergosphere-it/electron/config'))
const { createKeyPair } = requireFromUpdater('@ergosphere-it/protocol') as { createKeyPair: () => Promise<{ signingKey: object, trustedKey: { keyId: string, publicKey: string } }> }
const { buildBundleRelease, buildChannelFile, uploadStages } = requireFromUpdater('@ergosphere-it/publish') as {
  buildBundleRelease: (input: object) => Promise<Release>
  buildChannelFile: (input: object) => Promise<object>
  uploadStages: (releases: Release[], channels: object[]) => { key: string, bytes: Uint8Array<ArrayBuffer> }[][]
}

const product = 'com.example.app'
const channel = 'test'

/**
 * Starts the launcher of the installed `@ergosphere-it/electron` in `directory`, with an update that changes only the
 * pages. The feed is in memory, and Electron is the mock of the test, which never gets ready, so nothing checks unasked.
 */
export async function startLauncherWithNewPages(directory: string, reloadHealthTimeoutMs: number) {
  const { signingKey, trustedKey } = await createKeyPair()
  const release = async (releaseId: number, page: string) => {
    const files = Object.entries({ 'main/index.mjs': 'export {}\n', 'renderer/index.html': page })
      .map(([path, text]) => ({ path, bytes: new TextEncoder().encode(text) }))
    const built = await buildBundleRelease({
      components: [{ dir: 'main', entry: 'main/index.mjs', type: 'electron-main' }, { dir: 'renderer', entry: 'renderer/index.html', type: 'web' }],
      files,
      host: 'electron',
      nativeVersion: { min: nativeVersion, max: nativeVersion },
      product,
      releaseId,
      signingKey,
      version: `1.0.${releaseId}`,
    })
    return { built, files }
  }
  const installed = await release(1, '<title>installed</title>')
  const update = await release(2, '<title>new</title>')

  const out = join(directory, 'out')
  for (const { path, bytes } of installed.files) {
    mkdirSync(dirname(join(out, 'bundle', path)), { recursive: true })
    writeFileSync(join(out, 'bundle', path), bytes)
  }
  writeFileSync(join(out, 'bundle.json'), JSON.stringify({ ...installed.built.descriptor, installerReleaseId: 1, nativeVersion, product }))
  const feed = new Map(uploadStages([update.built], [await buildChannelFile({ bundle: { releaseId: 2 }, channel, product, signingKey })]).flat().map(({ key, bytes }) => [key, bytes]))

  Object.assign(app, { requestSingleInstanceLock: () => true, whenReady: () => new Promise(() => {}) })
  vi.mocked(app.isReady).mockReturnValue(false)
  const events: LauncherEvent[] = []
  await startLauncher({
    applyMode: 'prompt',
    channel,
    checkIntervalMs: minutesToMilliseconds(60),
    dataDir: join(directory, 'data'),
    disabled: false,
    feedUrl: 'https://updates.example.com',
    fetch: async (url: string) => {
      const bytes = feed.get(new URL(url).pathname.slice(1))
      return new Response(bytes, { status: bytes ? 200 : 404 })
    },
    installer: false,
    installers: { darwin: false, linux: false, win32: false },
    launchHealthTimeoutMs: minutesToMilliseconds(5),
    launcherUrl: pathToFileURL(join(out, 'launcher/index.mjs')).href,
    maxLaunchAttempts: 3,
    nativeVersion,
    onEvent: (event) => { events.push(event) },
    platform: `${process.platform}-${process.arch}`,
    product,
    reloadHealthTimeoutMs,
    singleInstance: false,
    trustedKeys: [trustedKey],
  })
  const { updater } = await vi.importActual<{ updater: Updater }>('@ergosphere-it/electron/main')
  return { updater, events }
}
