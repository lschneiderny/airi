import type { Motion3dCliContext } from '../../../bin/motion3d'

import { REVIEW_EXAMPLES_USAGE, reviewExamplesMotion3d } from './review-examples'
import { REVIEW_FINDINGS_USAGE, reviewFindingsMotion3d } from './review-findings'
import { REVIEW_ANSWERS_USAGE, REVIEW_FIX_USAGE, reviewAnswersMotion3d, reviewFixMotion3d } from './review-fix'
import { REVIEW_SCENE_USAGE, reviewSceneMotion3d } from './review-scene'

export const usage = [
  `Usage: ${REVIEW_SCENE_USAGE}`,
  `       ${REVIEW_FINDINGS_USAGE}`,
  `       ${REVIEW_FIX_USAGE}`,
  `       ${REVIEW_ANSWERS_USAGE}`,
  `       ${REVIEW_EXAMPLES_USAGE}`,
].join('\n')

/**
 * `lab:motion3d review`: `scene` makes a scene for the motion review site, `findings` prints a scene's marks as
 * findings, `fix` makes a fix review from the runs before and after a fix, `answers` prints the fix reviews with the
 * owner's answers, and `examples` builds the word examples.
 */
export async function reviewMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  const [command, ...rest] = args
  if (command === 'scene')
    return reviewSceneMotion3d(rest, context)
  if (command === 'findings')
    return reviewFindingsMotion3d(rest, context)
  if (command === 'fix')
    return reviewFixMotion3d(rest, context)
  if (command === 'answers')
    return reviewAnswersMotion3d(rest, context)
  if (command === 'examples')
    return reviewExamplesMotion3d(rest, context)
  console.error(`lab:motion3d review: ${command ? `unknown review command ${command}` : 'a review command is required'}\n${usage}`)
  return 2
}
