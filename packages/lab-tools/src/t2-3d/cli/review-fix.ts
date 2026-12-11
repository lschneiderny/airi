import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { FixReview } from '../review/store'

import process from 'node:process'

import { execFile } from 'node:child_process'
import { join, resolve } from 'node:path'
import { parseArgs, promisify } from 'node:util'

import { errorMessageFrom } from '@moeru/std'

import * as v from 'valibot'

import { faultOf, fixReviewLines } from '../review/fix-reviews'
import { FolderReviewStore, writeFixReview } from '../review/folder-store'
import { REVIEW_DIRECTORY } from '../review/pair'
import { ReviewRefusal } from '../review/store'

export const REVIEW_FIX_USAGE = 'lab:motion3d review fix <run before the fix> <run after the fix> --issue <number> [--fault <the owner\'s words>] [--store <motion-review directory>]'
export const REVIEW_ANSWERS_USAGE = 'lab:motion3d review answers [--store <motion-review or QA store directory>]'

/** The fork's tracker, as `docs/agents/issue-tracker.md` names it. The command reads one issue and changes nothing. */
const TRACKER = 'lschneiderny/airi'

const issueSchema = v.object({ number: v.number(), title: v.string(), url: v.string(), body: v.string(), comments: v.array(v.object({ body: v.string() })) })

function readFixArguments(args: readonly string[]) {
  try {
    const { values, positionals } = parseArgs({ args: [...args], allowPositionals: true, strict: true, options: { issue: { type: 'string' }, fault: { type: 'string' }, store: { type: 'string' } } })
    if (positionals.length !== 2)
      throw new Error('two run directories are required: the run before the fix, then the run after it')
    if (!values.issue || !/^[1-9]\d*$/.test(values.issue))
      throw new Error('--issue takes the number of the issue the fix answers')
    return { before: positionals[0], after: positionals[1], issue: Number(values.issue), fault: values.fault, store: values.store }
  }
  catch (error) {
    throw new ReviewRefusal(`${errorMessageFrom(error) ?? 'the arguments cannot be read'}\nUsage: ${REVIEW_FIX_USAGE}`)
  }
}

async function readIssue(number: number, signal: AbortSignal): Promise<v.InferOutput<typeof issueSchema>> {
  try {
    const { stdout } = await promisify(execFile)('gh', ['issue', 'view', String(number), '-R', TRACKER, '--json', 'number,title,url,body,comments'], { signal, maxBuffer: 16 * 1024 * 1024 })
    return v.parse(issueSchema, JSON.parse(stdout))
  }
  catch (error) {
    throw new Error(`issue #${number} of ${TRACKER} cannot be read with gh: ${errorMessageFrom(error) ?? 'unknown error'}`)
  }
}

/**
 * `review fix`: makes a fix review from the runs before and after one fix and the issue the fix answers, and prints it
 * as the review store reads it back. It reads the issue's title and keys with `gh` and stores them, so the site never
 * asks the tracker. It does not print which side shows which recording: whoever runs it may talk to the owner before
 * the answer is saved. Exits 2 when the fix review is refused or the arguments are wrong.
 */
export async function reviewFixMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  try {
    const given = readFixArguments(args)
    const reviewDirectory = resolve(context.cwd, given.store ?? join(context.repoRoot, '.temp/qa', REVIEW_DIRECTORY))
    const store = new FolderReviewStore([reviewDirectory])
    const { dir, fixReview } = await writeFixReview(
      reviewDirectory,
      { before: resolve(context.cwd, given.before), after: resolve(context.cwd, given.after) },
      async (subject) => {
        const issue = await readIssue(given.issue, context.signal)
        return faultOf({
          issue,
          comments: issue.comments.map(comment => comment.body),
          scenario: subject.scenario,
          assetSha256: subject.rig.assetSha256,
          scenes: await store.scenes(),
          words: given.fault,
        })
      },
    )
    const listed = await store.fixReviews().catch((error) => {
      throw new Error(`the fix review was written to ${dir}, and the store at ${reviewDirectory} then failed to list its fix reviews: ${errorMessageFrom(error) ?? 'unknown error'}`)
    })
    if (!listed.some(stored => stored.fixReview.id === fixReview.id))
      throw new Error(`the fix review was written to ${dir}, and the store at ${reviewDirectory} does not list it`)
    const describe = (side: FixReview['before']) => `${side.commit?.slice(0, 9) ?? 'no commit'}${side.dirty ? ', dirty' : ''}`
    const { fault } = fixReview
    console.info([
      `FIX REVIEW ${dir}`,
      `  scenario ${fixReview.scenario}, rig ${fixReview.rig.assetSha256.slice(0, 12)}, seed ${fixReview.before.seed ?? 'none'}`,
      `  before the fix: ${describe(fixReview.before)}`,
      `  after the fix: ${describe(fixReview.after)}`,
      `  answers issue #${fault.issue.number} ${fault.issue.title}`,
      `  the fault as the page states it: ${[
        fault.words && `"${fault.words}"`,
        ...fault.marks.map(mark => `${mark.part}${mark.word ? `, ${mark.word}` : ''}${mark.note ? `: "${mark.note}"` : ''}`),
      ].filter(Boolean).join('; ') || 'the issue\'s title only: the issue cites no scene and session of this store with a mark on its body part, and no --fault describes it'}`,
      `The store at ${reviewDirectory} lists ${listed.length} ${listed.length === 1 ? 'fix review' : 'fix reviews'}.`,
    ].join('\n'))
    return 0
  }
  catch (error) {
    console.error(`lab:motion3d review fix: ${errorMessageFrom(error) ?? 'failed'}`)
    return error instanceof ReviewRefusal ? 2 : 1
  }
}

/**
 * `review answers`: every fix review of the store with the owner's answer, read back into the recordings before and
 * after the fix, and what to do with its issue. It writes no file and changes no issue. Exits 2 on wrong arguments.
 */
export async function reviewAnswersMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  let storeDirectory: string
  try {
    const { values } = parseArgs({ args: [...args], strict: true, options: { store: { type: 'string' } } })
    storeDirectory = resolve(context.cwd, values.store ?? process.env.AIRI_QA_STORE ?? join(context.repoRoot, '.temp/qa', REVIEW_DIRECTORY))
  }
  catch (error) {
    console.error(`lab:motion3d review answers: ${errorMessageFrom(error) ?? 'the arguments cannot be read'}\nUsage: ${REVIEW_ANSWERS_USAGE}`)
    return 2
  }
  try {
    const fixReviews = await new FolderReviewStore([storeDirectory]).fixReviews()
    console.info([
      `FIX REVIEWS of ${storeDirectory}: ${fixReviews.length}, ${fixReviews.filter(stored => stored.answer).length} answered`,
      ...fixReviewLines(fixReviews),
      'This command changes no issue. The motion-qa skill says what an answer does to its issue.',
    ].join('\n'))
    return 0
  }
  catch (error) {
    console.error(`lab:motion3d review answers: ${errorMessageFrom(error) ?? 'failed'}`)
    return 1
  }
}
