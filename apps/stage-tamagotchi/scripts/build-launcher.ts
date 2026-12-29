import process from 'node:process'

import { writeFile } from 'node:fs/promises'
import { Socket } from 'node:net'
import { join } from 'node:path'

import { resolveConfig } from 'electron-vite'
import { build } from 'vite'

/**
 * Builds the launcher as `electron-vite build` does, from the main target of `electron.vite.config.ts`, for
 * `check-launcher.test.ts` and `build-diagnostics-wrapper.test.ts`. That target names the launcher plugin and its entry, and the plugin loads `ergo.config.ts`.
 *
 *   node scripts/build-launcher.ts <existing empty directory>
 *
 * Run it in the app's directory, in a process of its own: Node loads `ergo.config.ts` only once per process, and that
 * file reads the update settings from the environment. The output goes to `out/` in the given directory. An empty main
 * entry replaces the one of the app. The entry of the diagnostic command stays. The renderer target, which downloads models, is not
 * built.
 */
const [directory] = process.argv.slice(2)
if (!directory)
  throw new Error('Usage: node scripts/build-launcher.ts <existing empty directory>')

// Nothing here needs the network. A step that starts to need it has to fail, not to download.
Socket.prototype.connect = () => {
  throw new Error('[build-launcher] the launcher build must stay offline')
}

process.env.NODE_ENV_ELECTRON_VITE = 'production'
const { config } = await resolveConfig({ root: process.cwd() }, 'build', 'production')
const main = config?.main
if (!main)
  throw new Error('[build-launcher] electron.vite.config.ts has no main target')

const entry = join(directory, 'main.mjs')
await writeFile(entry, 'export {}\n')
const configured = main.build?.lib
if (!configured || typeof configured.entry !== 'object' || !('diagnostics' in configured.entry))
  throw new Error('[build-launcher] electron.vite.config.ts has no diagnostics entry')
const { diagnostics } = configured.entry
main.logLevel = 'error'
main.build = { ...main.build, lib: { entry: { index: entry, diagnostics } } }
main.plugins = [main.plugins, {
  name: 'build-launcher:output',
  enforce: 'post',
  // The launcher plugin sets the output to `out/` of the app, which may hold a real build.
  config: (resolved) => {
    resolved.build = { ...resolved.build, outDir: join(directory, 'out') }
  },
}]
await build(main)
