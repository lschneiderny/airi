import process from 'node:process'

import Vue from '@vitejs/plugin-vue'
import Unocss from 'unocss/vite'

import { defineConfig } from 'vite'

/** In `dev`, the page is Vite's and everything else is the site's server, which must be running. */
const server = `http://127.0.0.1:${process.env.AIRI_MOTION_REVIEW_PORT ?? 5183}`

export default defineConfig({
  root: import.meta.dirname,
  plugins: [Vue(), Unocss()],
  // The pose Worker is a module that imports its own chunks.
  worker: { format: 'es' },
  server: {
    proxy: { '/api': server, '/models': server },
  },
})
