import { createRequire, isBuiltin } from 'node:module'
import { join, resolve } from 'node:path'

import { build } from 'vite'

import { checkLauncher } from './check-launcher'

// NOTICE:
// The wrapper bundles the updater's own client and protocol package, to choose the same bundle as the launcher.
// The app does not depend on them, and `@ergosphere-it/electron` 0.0.17 does not export them.
// Source: node_modules/@ergosphere-it/electron/dist/launcher.mjs, `createClient`.
// Remove when `@ergosphere-it/electron` exports them, or when the app depends on the client.
const requireFromUpdater = createRequire(createRequire(import.meta.url).resolve('@ergosphere-it/electron/config'))

/**
 * Builds the wrapper of the diagnostic command to `out/diagnostics/index.mjs`, one file that needs only Node.js.
 *
 * Call it after `electron-vite build` and before packaging. It reads its settings from the launcher in `out/`, after
 * the same check that `beforePack` runs, so the two trust the same keys. It throws when that launcher must not ship.
 */
export async function buildDiagnosticsWrapper(projectDir: string) {
  const { disabled, installers, maxLaunchAttempts, nativeVersion, product, trustedKeys } = await checkLauncher(projectDir)
  const modules: Record<string, string> = {
    'virtual:airi-diagnostics/settings': `export default ${JSON.stringify({ disabled, installers, maxLaunchAttempts, nativeVersion, product, trustedKeys })}`,
    'virtual:airi-diagnostics/updater': [
      `export { UpdateClient } from ${JSON.stringify(requireFromUpdater.resolve('@ergosphere-it/client'))}`,
      `export { createNodeFileSystem } from ${JSON.stringify(requireFromUpdater.resolve('@ergosphere-it/client/node'))}`,
      `export { isSafeManifestPath } from ${JSON.stringify(requireFromUpdater.resolve('@ergosphere-it/protocol'))}`,
    ].join('\n'),
  }

  await build({
    configFile: false,
    envDir: false,
    logLevel: 'warn',
    publicDir: false,
    root: resolve(import.meta.dirname, '..'),
    ssr: { noExternal: true },
    build: {
      emptyOutDir: true,
      outDir: join(projectDir, 'out/diagnostics'),
      rolldownOptions: { output: { codeSplitting: false, entryFileNames: 'index.mjs', format: 'es' } },
      ssr: 'src/diagnostics-wrapper/index.ts',
      target: 'esnext',
    },
    plugins: [{
      name: 'airi-diagnostics-wrapper',
      resolveId: id => id in modules ? `\0${id}` : undefined,
      load: id => modules[id.slice(1)],
      generateBundle(_, output) {
        const chunks = Object.values(output)
        const imports = chunks.flatMap(chunk => chunk.type === 'chunk' ? [...chunk.imports, ...chunk.dynamicImports] : [])
        // Anything else would load code that nothing verifies, or Electron.
        if (chunks.length !== 1 || !imports.every(isBuiltin))
          throw new Error(`[build-diagnostics-wrapper] the wrapper must be one file without packages, and it has ${chunks.map(chunk => chunk.fileName).join(', ')} with ${imports.join(', ')}`)
      },
    }],
  })
}
