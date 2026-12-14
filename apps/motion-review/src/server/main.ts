import process from 'node:process'

import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { errorMessageFrom } from '@moeru/std'
import { FolderReviewStore } from '@proj-airi/lab-tools/t2-3d/review/folder-store'
import { loadQaEnv } from '@proj-airi/qa-tools/env/load'

import { readConfig } from './config'
import { ModelIndex } from './model-index'
import { ReplayFolder } from './replays'
import { BUILT_PAGE, ReviewSite } from './site'

/** Serves the motion review site until interrupted. Its configuration is the environment; see the README. */
async function main(): Promise<void> {
  // `AIRI_QA_STORE` may come from the repository's `.env.qa`, as it does for the command that makes a scene.
  loadQaEnv(join(import.meta.dirname, '../../../..'))
  const config = readConfig(process.env)
  const site = new ReviewSite({
    store: new FolderReviewStore([config.store]),
    models: new ModelIndex(config.modelFolders),
    judge: config.judge,
    page: BUILT_PAGE,
    replays: new ReplayFolder(config.replays),
  })
  const url = await site.listen(config.port, config.host)
  console.info(`motion review: ${url}`)
  console.info(`  scenes from ${config.store}`)
  console.info(`  replays from ${config.replays}`)
  console.info(config.modelFolders.length ? `  models from ${config.modelFolders.join(', ')}` : '  no model folder is set, so no scene can show its model; set AIRI_MOTION_REVIEW_MODELS')
  if (!existsSync(join(BUILT_PAGE, 'index.html')))
    console.info('  the page is not built; run `pnpm -F @proj-airi/motion-review build`')
  const stop = () => void site.close().then(() => process.exit(0))
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}

main().catch((error: unknown) => {
  console.error(`motion review: ${errorMessageFrom(error) ?? 'failed to start'}`)
  process.exit(1)
})
