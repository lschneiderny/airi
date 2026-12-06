import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { Scene } from '../review/store'

import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { errorMessageFrom } from '@moeru/std'

import { FolderReviewStore, writeScene } from '../review/folder-store'
import { REVIEW_DIRECTORY } from '../review/pair'
import { ReviewRefusal } from '../review/store'

export const REVIEW_SCENE_USAGE = 'lab:motion3d review scene <run directory> [--reference <run directory>] [--store <motion-review directory>]'

function readArguments(args: readonly string[]) {
  try {
    const { values, positionals } = parseArgs({ args: [...args], allowPositionals: true, strict: true, options: { reference: { type: 'string' }, store: { type: 'string' } } })
    if (positionals.length !== 1)
      throw new Error('one run directory is required')
    return { run: positionals[0], ...values }
  }
  catch (error) {
    throw new ReviewRefusal(`${errorMessageFrom(error) ?? 'the arguments cannot be read'}\nUsage: ${REVIEW_SCENE_USAGE}`)
  }
}

/**
 * `review scene`: makes a scene from a headless run and an optional reference recording, and prints it as the review
 * store reads it back. Exits 2 when the scene is refused or the arguments are wrong.
 */
export async function reviewSceneMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  try {
    const given = readArguments(args)
    const reviewDirectory = resolve(context.cwd, given.store ?? join(context.repoRoot, '.temp/qa', REVIEW_DIRECTORY))
    const { dir, scene } = await writeScene(reviewDirectory, {
      recording: resolve(context.cwd, given.run),
      reference: given.reference === undefined ? undefined : resolve(context.cwd, given.reference),
    })
    const listed = await new FolderReviewStore([reviewDirectory]).scenes().catch((error) => {
      throw new Error(`the scene was written to ${dir}, and the store at ${reviewDirectory} then failed to list its scenes: ${errorMessageFrom(error) ?? 'unknown error'}`)
    })
    if (!listed.some(stored => stored.scene.id === scene.id))
      throw new Error(`the scene was written to ${dir}, and the store at ${reviewDirectory} does not list it`)
    const describe = (side: Scene['recording']) => `${side.commit?.slice(0, 9) ?? 'no commit'}${side.dirty ? ', dirty' : ''}, seed ${side.seed ?? 'none'}`
    console.info([
      `SCENE ${dir}`,
      `  scenario ${scene.scenario}, rig ${scene.rig.assetSha256.slice(0, 12)}`,
      `  recording: ${describe(scene.recording)}`,
      `  reference: ${scene.reference ? describe(scene.reference) : 'none'}`,
      `The store at ${reviewDirectory} lists ${listed.length} ${listed.length === 1 ? 'scene' : 'scenes'}.`,
    ].join('\n'))
    return 0
  }
  catch (error) {
    console.error(`lab:motion3d review scene: ${errorMessageFrom(error) ?? 'failed'}`)
    return error instanceof ReviewRefusal ? 2 : 1
  }
}
