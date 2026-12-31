import { resolve } from 'node:path'
import { cwd } from 'node:process'

import vue from '@vitejs/plugin-vue'
import UnoCss from 'unocss/vite'
import Info from 'unplugin-info/vite'
import VueRouter from 'vue-router/vite'

import { Download } from '@proj-airi/unplugin-fetch'
import { DownloadLive2DSDK } from '@proj-airi/unplugin-live2d-sdk'
import { playwright } from '@vitest/browser-playwright'
import { loadEnv } from 'vite'
import { defineConfig } from 'vitest/config'

// eslint-disable-next-line no-restricted-syntax -- Vite's native config loader, its planned default, resolves a relative import only with its extension.
import unoConfig from './uno.config.ts'

// eslint-disable-next-line no-restricted-syntax -- Vite's native config loader resolves a relative import only with its extension.
import { domStorageExecArgv } from '../../vitest.dom-storage.ts'
// eslint-disable-next-line no-restricted-syntax -- Vite's native config loader resolves a relative import only with its extension.
import { rendererLayouts } from './layouts.config.ts'

export default defineConfig({
  root: import.meta.dirname,
  plugins: [
    Info(),
    vue(),
    UnoCss({
      ...unoConfig,
      // NOTICE:
      // Preserve the initial stylesheet scan; discovered content replaces inline content.
      // Source: loadConfig in node_modules/@unocss/config/dist/index.mjs shallow-merges config.
      // Removal condition: discovery preserves content.filesystem; remove the explicit config
      // and verify the shuffled browser suite.
      configFile: false,
      // Generate the initial stylesheet before parallel browser files mount.
      // Late utility extraction can resize controls during layout assertions.
      content: {
        ...unoConfig.content,
        // Keep these globs root-relative. On Windows, `import.meta.dirname` has backslashes that
        // tinyglobby reads as escapes, so absolute patterns match zero files.
        // Source: @unocss/vite setupContentExtractor.
        filesystem: [
          'src/**/*.vue',
          '../../packages/stage-layouts/src/**/*.vue',
          '../../packages/stage-ui/src/**/*.vue',
          '../../packages/ui/src/**/*.vue',
        ],
      },
    }),
  ],
  test: {
    env: loadEnv('test', cwd(), ''),
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          execArgv: domStorageExecArgv,
          include: ['src/**/*.test.ts', 'scripts/**/*.test.ts'],
          exclude: ['src/**/*.browser.test.ts', '**/node_modules/**', '**/.git/**'],
          setupFiles: ['../../packages/stage-ui/src/test/setup-client-storage.ts'],
          // The launcher imports Electron, and a test replaces Electron only for modules that Vitest loads itself.
          server: { deps: { inline: ['@ergosphere-it/electron'] } },
          fileParallelism: false,
          maxWorkers: 1,
          // Main-process tests read desktop sensors, so they must never reach the user's display or buses.
          setupFiles: ['../../scripts/dev-tools/vitest-isolate-host-session.ts', './src/test/setup-electron-node.ts'],
        },
      },
      {
        extends: true,
        plugins: [
          DownloadLive2DSDK(),
          // `src/test/live2d-model-fixture.ts` loads the preset model, which is gitignored.
          // The same download, destination, and cache as in electron.vite.config.ts.
          Download('https://dist.ayaka.moe/live2d-models/hiyori_free_zh.zip', 'hiyori_free_zh.zip', 'live2d/models', {
            parentDir: resolve(import.meta.dirname, '../../packages/stage-ui/src/assets'),
            cacheDir: resolve(import.meta.dirname, '../../.cache'),
          }),
          // The settings pages carry a `<route>` block, and this plugin is the
          // one that turns that block into a module. A test that imports a page
          // fails to resolve it without this plugin.
          VueRouter({ dts: false, routesFolder: ['src/renderer/pages'] }),
          rendererLayouts(),
        ],
        test: {
          name: 'browser',
          include: ['src/**/*.browser.test.ts'],
          exclude: ['**/node_modules/**', '**/.git/**'],
          setupFiles: [
            './src/test/setup-client-storage.browser.ts',
            './src/test/setup-live2d.browser.ts',
          ],
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [
              { browser: 'chromium' },
            ],
          },
        },
      },
    ],
  },
})
