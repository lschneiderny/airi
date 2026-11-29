import type { InferOutput } from 'valibot'

import { number, object, picklist, string } from 'valibot'

import { mmdBodyPaths, naturalMotionPaths, testFile } from '../../../../scripts/dev-tools/verify-plan'
import { touchesRenderLoop } from '../track/paths'

/** The evidence a change can need, in the order `pnpm evidence status` lists it. */
export const evidenceNeeds = ['checks', 'shots', 'clip', 'identity', 'perf'] as const
export type EvidenceNeed = typeof evidenceNeeds[number]

/** Vue components and style sheets; a story or a test shows nothing a user sees. */
const visibleUiPaths = /^(?:apps|packages)\/[^/]+\/src\/.+\.(?:vue|css|scss)$/
const storyFile = /\.story\.vue$/

/** The `qa:motion3d affected` verdict between the merge base and HEAD. */
export type MotionAffected = 'affected' | 'not-affected' | 'cannot-tell'

export interface Need {
  readonly need: EvidenceNeed
  /** Why the change needs it and what meets it. */
  readonly reason: string
}

/**
 * The evidence the changed paths need, in `evidenceNeeds` order. The motion and render-loop rules are the ones
 * `pnpm verify` lists follow-ups from. `mmdAffected` runs `qa:motion3d affected` and is called only when an MMD body
 * path changed; identity verdicts are left out only when it answers `not-affected`.
 */
export function changeNeeds(changedPaths: readonly string[], mmdAffected: () => MotionAffected): Need[] {
  const paths = changedPaths.filter(path => !testFile.test(path))
  const mmd = paths.some(path => mmdBodyPaths.test(path))
  const natural = paths.some(path => naturalMotionPaths.test(path))
  const needs: Need[] = [{ need: 'checks', reason: 'every change: `pnpm verify` at HEAD' }]
  if (paths.some(path => visibleUiPaths.test(path) && !storyFile.test(path)))
    needs.push({ need: 'shots', reason: 'a Vue component or style changed: before and after screenshots' })
  if (mmd)
    needs.push({ need: 'clip', reason: 'MMD body motion changed: an MP4 of `pnpm lab:motion3d clip --compare` of base and tip' })
  else if (natural)
    needs.push({ need: 'clip', reason: 'Natural or Live2D motion changed: a short MP4 of the motion' })
  const affected = mmd ? mmdAffected() : 'not-affected'
  if (affected !== 'not-affected')
    needs.push({ need: 'identity', reason: `MMD body motion changed and \`qa:motion3d affected\` printed ${affected === 'cannot-tell' ? 'CANNOT TELL' : 'AFFECTED'}: the \`qa:motion3d diff\` output for the scenarios the change must not move` })
  if (touchesRenderLoop(paths))
    needs.push({ need: 'perf', reason: 'render-loop code changed: the nightly perf tracker\'s comment' })
  return needs
}

/** One `pnpm verify` history line, as `scripts/dev-tools/verify-history.ts` appends it; only the fields read here. */
export const VerifyRunSchema = object({
  ts: number(),
  worktree: string(),
  head: string(),
  tree: string(),
  step: string(),
  status: picklist(['pass', 'fail', 'cached', 'skipped']),
})
export type VerifyRunLine = InferOutput<typeof VerifyRunSchema>

const verifySteps = ['lint', 'typecheck', 'test'] as const
export type VerifyAtHead = Partial<Record<typeof verifySteps[number], VerifyRunLine['status']>>

/** Each step's latest status for this worktree at exactly this commit and tree; a step never run there is absent. */
export function verifyAtHead(lines: readonly VerifyRunLine[], at: { worktree: string, head: string, tree: string }): VerifyAtHead {
  const latest = new Map<string, VerifyRunLine>()
  for (const line of lines) {
    if (line.worktree !== at.worktree || line.head !== at.head || line.tree !== at.tree)
      continue
    const seen = latest.get(line.step)
    if (!seen || line.ts >= seen.ts)
      latest.set(line.step, line)
  }
  const steps: VerifyAtHead = {}
  for (const step of verifySteps) {
    const line = latest.get(step)
    if (line)
      steps[step] = line.status
  }
  return steps
}

/** What the pull request body shows. `gh pr edit --attach` writes an image as `![alt](url)` and a video as a bare URL line. */
export interface BodyEvidence {
  readonly images: number
  readonly videos: number
  /** A `pairs:` summary line of `qa:motion3d diff` output. */
  readonly identity: boolean
  /** `Not run (<need>): <reason>` lines, by need. */
  readonly notRun: ReadonlyMap<EvidenceNeed, string>
}

const attachmentUrl = String.raw`https://github\.com/user-attachments/assets/[\w-]+`
const imageLine = new RegExp(String.raw`!\[[^\]]*\]\(${attachmentUrl}\)`, 'g')
const videoLine = new RegExp(String.raw`^\s*${attachmentUrl}\s*$`, 'gm')
const identityLine = /^\s*pairs: \d+;/m
const notRunLine = /^\W*not run \((\w+)\):[ \t]*(\S.*)$/gim

export function readBody(body: string): BodyEvidence {
  const notRun = new Map<EvidenceNeed, string>()
  for (const [, need, reason] of body.matchAll(notRunLine)) {
    const known = evidenceNeeds.find(entry => entry === need.toLowerCase())
    if (known && known !== 'checks')
      notRun.set(known, reason.trim())
  }
  return {
    images: body.match(imageLine)?.length ?? 0,
    videos: body.match(videoLine)?.length ?? 0,
    identity: identityLine.test(body),
    notRun,
  }
}

export interface EvidenceRow extends Need {
  readonly state: 'present' | 'missing' | 'not-run' | 'pending'
  readonly detail: string
}

export interface StatusInput {
  readonly needs: readonly Need[]
  readonly head: string
  readonly verify: VerifyAtHead
  /** The open pull request's body, or `null` when the branch has none. */
  readonly body: BodyEvidence | null
  /** URL of the perf tracker's comment on the pull request, or `null`. */
  readonly perfComment: string | null
}

function checksRow(need: Need, input: StatusInput): EvidenceRow {
  const head = input.head.slice(0, 7)
  const failed = verifySteps.filter(step => input.verify[step] === 'fail')
  if (failed.length > 0)
    return { ...need, state: 'missing', detail: `pnpm verify failed ${failed.join(', ')} at ${head}` }
  const unrun = verifySteps.filter(step => input.verify[step] === undefined)
  if (unrun.length > 0)
    return { ...need, state: 'missing', detail: `no pnpm verify ${unrun.join(', ')} at ${head} with this tree; run pnpm verify` }
  return { ...need, state: 'present', detail: `pnpm verify at ${head}: ${verifySteps.map(step => `${step} ${input.verify[step]}`).join(', ')}` }
}

function bodyRow(need: Need, body: BodyEvidence, perfComment: string | null): EvidenceRow {
  switch (need.need) {
    case 'shots':
      return body.images >= 2
        ? { ...need, state: 'present', detail: `${body.images} image(s) attached` }
        : { ...need, state: 'missing', detail: `${body.images} image(s) attached; attach a before and an after shot` }
    case 'clip':
      return body.videos > 0
        ? { ...need, state: 'present', detail: `${body.videos} video(s) attached` }
        : { ...need, state: 'missing', detail: 'no video attached' }
    case 'identity':
      return body.identity
        ? { ...need, state: 'present', detail: 'a qa:motion3d diff summary is in the body' }
        : { ...need, state: 'missing', detail: 'no qa:motion3d diff summary (`pairs: ...`) in the body' }
    default:
      return perfComment
        ? { ...need, state: 'present', detail: `the perf tracker's comment: ${perfComment}` }
        : { ...need, state: 'pending', detail: 'the nightly perf tracker benches the open pull request and comments its result' }
  }
}

/**
 * One row per need. A `Not run (<need>): <reason>` line in the body stands in for missing or pending evidence, never
 * for checks. With no pull request, every need but checks is missing.
 */
export function evidenceRows(input: StatusInput): EvidenceRow[] {
  return input.needs.map((need) => {
    if (need.need === 'checks')
      return checksRow(need, input)
    if (!input.body)
      return { ...need, state: 'missing', detail: 'no open pull request for this branch' }
    const row = bodyRow(need, input.body, input.perfComment)
    const notRun = input.body.notRun.get(need.need)
    return notRun && row.state !== 'present' ? { ...row, state: 'not-run', detail: notRun } : row
  })
}

export function formatStatusRows(rows: readonly EvidenceRow[]): string {
  return rows.map(row => `${row.state.toUpperCase().padEnd(8)} ${row.need.padEnd(8)} ${row.detail} (${row.reason})`).join('\n')
}
