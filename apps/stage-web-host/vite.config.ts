import { join, resolve } from 'node:path'
import { env } from 'node:process'

import Vue from '@vitejs/plugin-vue'
import Unocss from 'unocss/vite'

import { Download } from '@proj-airi/unplugin-fetch'
import { DownloadLive2DSDK } from '@proj-airi/unplugin-live2d-sdk'
import { defineConfig, loadEnv } from 'vite'

import { Bench } from './bench/plugin'

const publicDir = resolve(join(import.meta.dirname, 'public'))
const sharedCacheDir = resolve(join(import.meta.dirname, '..', '..', '.cache'))

const repoRoot = resolve(join(import.meta.dirname, '..', '..'))

/**
 * Host names that may reach the dev server through a reverse proxy, as a comma-separated list. A proxy with a
 * trusted certificate gives a phone a secure page; Vite refuses a host name it does not know. Read from the
 * environment or from `.env.qa`, because a host name is private.
 */
const proxiedHosts = (env.AIRI_QA_WEB_HOST_HOSTS ?? loadEnv('qa', repoRoot, 'AIRI_').AIRI_QA_WEB_HOST_HOSTS ?? '')
  .split(',')
  .map(host => host.trim())
  .filter(Boolean)

export default defineConfig({
  root: import.meta.dirname,
  server: {
    port: 5190,
    strictPort: true,
    allowedHosts: proxiedHosts,
  },
  plugins: [
    Vue(),
    Bench(),
    Unocss(),
    DownloadLive2DSDK(),
    // The test page's stock model, for a comparison with a model from a file.
    Download('https://dist.ayaka.moe/live2d-models/hiyori_free_zh.zip', 'hiyori_free_zh.zip', 'assets/live2d/models', { parentDir: publicDir, cacheDir: sharedCacheDir }),
  ],
})
