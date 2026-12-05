import type { InferOutput } from 'valibot'

import type { CostReportLine } from '../cost/report'

import { number, object, picklist, string } from 'valibot'

import { mmdBodyPaths, naturalMotionPaths, testFile } from '../../../../scripts/dev-tools/verify-plan'
import { parseCostReportLines } from '../cost/report'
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

/** Whether the paths change code a frame runs; tests do not. A cost check report covers changes outside these. */
export function changesRenderLoop(changedPaths: readonly string[]): boolean {
  return touchesRenderLoop(changedPaths.filter(path => !testFile.test(path)))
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
  if (changesRenderLoop(paths))
    needs.push({ need: 'perf', reason: 'render-loop code changed: a `pnpm perf:cost check` report against the merge base' })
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
  /** `pnpm perf:cost check` report lines, in order. */
  readonly costReports: readonly CostReportLine[]
  /** The reason on an `Accepted cost: <reason>` line, or `null`. */
  readonly acceptedCost: string | null
  /** `Not run (<need>): <reason>` lines, by need. */
  readonly notRun: ReadonlyMap<EvidenceNeed, string>
}

const attachmentUrl = String.raw`https://github\.com/user-attachments/assets/[\w-]+`
const imageLine = new RegExp(String.raw`!\[[^\]]*\]\(${attachmentUrl}\)`, 'g')
const videoLine = new RegExp(String.raw`^\s*${attachmentUrl}\s*$`, 'gm')
const identityLine = /^\s*pairs: \d+;/m
const notRunLine = /^\W*not run \((\w+)\):[ \t]*(\S.*)$/gim
const acceptedCostLine = /^\W*accepted cost:[ \t]*(\S.*)$/im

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
    costReports: parseCostReportLines(body),
    acceptedCost: acceptedCostLine.exec(body)?.[1].trim() ?? null,
    notRun,
  }
}

export interface EvidenceRow extends Need {
  readonly state: 'present' | 'missing' | 'not-run'
  readonly detail: string
}

export interface StatusInput {
  readonly needs: readonly Need[]
  readonly head: string
  readonly verify: VerifyAtHead
  /** The open pull request's body, or `null` when the branch has none. */
  readonly body: BodyEvidence | null
  /** The merge base the needs were computed from; a cost check report must compare against it. */
  readonly mergeBase: string
  /** Whether a report made at `tip` still holds at HEAD: `tip` is HEAD, or an ancestor with no render-loop change since. */
  readonly tipCovers: (tip: string) => boolean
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

function perfRow(need: Need, body: BodyEvidence, input: StatusInput): EvidenceRow {
  const reports = body.costReports
  if (reports.length === 0)
    return { ...need, state: 'missing', detail: 'no `pnpm perf:cost check` report line in the body' }
  const onBase = reports.filter(report => report.base === input.mergeBase)
  if (onBase.length === 0)
    return { ...need, state: 'missing', detail: `the report's base is not the merge base ${input.mergeBase.slice(0, 9)}; run pnpm perf:cost check again` }
  const report = onBase.findLast(line => input.tipCovers(line.tip))
  if (!report)
    return { ...need, state: 'missing', detail: 'render-loop code changed after the report\'s tip; run pnpm perf:cost check again' }
  const at = `tip ${report.tip.slice(0, 9)} on ${report.machine}`
  if (report.verdict === 'ok')
    return { ...need, state: 'present', detail: `cost check ok, ${at}` }
  return body.acceptedCost
    ? { ...need, state: 'present', detail: `cost check off and accepted (${body.acceptedCost}), ${at}` }
    : { ...need, state: 'missing', detail: `cost check off, ${at}; reduce the cost or add an \`Accepted cost: <reason>\` line` }
}

function bodyRow(need: Need, body: BodyEvidence, input: StatusInput): EvidenceRow {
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
      return perfRow(need, body, input)
  }
}

/**
 * One row per need. A `Not run (<need>): <reason>` line in the body stands in for missing evidence, never for checks or
 * perf: a render-loop change always carries a cost check, with an accepted cost when it is off. With no pull request,
 * every need but checks is missing.
 */
export function evidenceRows(input: StatusInput): EvidenceRow[] {
  return input.needs.map((need) => {
    if (need.need === 'checks')
      return checksRow(need, input)
    if (!input.body)
      return { ...need, state: 'missing', detail: 'no open pull request for this branch' }
    const row = bodyRow(need, input.body, input)
    const notRun = need.need === 'perf' ? undefined : input.body.notRun.get(need.need)
    return notRun && row.state !== 'present' ? { ...row, state: 'not-run', detail: notRun } : row
  })
}

export function formatStatusRows(rows: readonly EvidenceRow[]): string {
  return rows.map(row => `${row.state.toUpperCase().padEnd(8)} ${row.need.padEnd(8)} ${row.detail} (${row.reason})`).join('\n')
}
