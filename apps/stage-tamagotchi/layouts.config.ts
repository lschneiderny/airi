import { resolve } from 'node:path'

import Layouts from 'vite-plugin-vue-layouts'

/**
 * The layouts of the renderer routes, for the app and for the browser tests that render a page in its real layout.
 *
 * The last directory wins for a name that both have, so `settings` is the shared layout of `packages/stage-layouts`.
 * See https://github.com/JohnCampionJr/vite-plugin-vue-layouts.
 */
export function rendererLayouts() {
  return Layouts({
    layoutsDirs: [
      resolve(import.meta.dirname, 'src', 'renderer', 'layouts'),
      resolve(import.meta.dirname, '..', '..', 'packages', 'stage-layouts', 'src', 'layouts'),
    ],
    pagesDirs: [resolve(import.meta.dirname, 'src', 'renderer', 'pages')],
  })
}
