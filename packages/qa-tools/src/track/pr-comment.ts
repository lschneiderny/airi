import type { InferOutput } from 'valibot'

import type { BenchMarkdownScenario } from '../perf/bench-markdown'

import { number, object, parse, string } from 'valibot'

import { formatBenchMarkdown } from '../perf/bench-markdown'

/** The fork the tracker benches pull requests of. */
export const TRACK_REPO = 'lschneiderny/airi'

/** Opens the tracker's one comment per pull request, so a later tick finds it and edits it in place. */
export const PERF_COMMENT_MARKER = '<!-- airi-perf-track -->'

/** `gh` arguments that print the tracker's comments on `pr` that open with `marker` as JSON lines. */
export function perfCommentQuery(pr: number, marker = PERF_COMMENT_MARKER): string[] {
  return ['api', '--paginate', `repos/${TRACK_REPO}/issues/${pr}/comments`, '--jq', `.[] | select(.body | startswith("${marker}")) | {id, url: .html_url, body}`]
}

const CommentSchema = object({ id: number(), url: string(), body: string() })
export type PerfComment = InferOutput<typeof CommentSchema>

export function parsePerfComments(output: string): PerfComment[] {
  return output.split('\n').filter(line => line.trim()).map(line => parse(CommentSchema, JSON.parse(line)))
}

/**
 * The comment for one benched pull request: its merge-base comparison, judged on the metrics the tracker judges. It
 * names no tick, so a later tick with the same numbers leaves the comment alone.
 */
export function renderPerfComment(input: { readonly baselineSha: string, readonly subjectSha: string, readonly scenarios: readonly BenchMarkdownScenario[] }): string {
  return [
    PERF_COMMENT_MARKER,
    '### Perf: nightly bench',
    '',
    `Merge base \`${input.baselineSha.slice(0, 7)}\` against the PR head \`${input.subjectSha.slice(0, 7)}\`. The verdicts come from \`pnpm perf compare --bench\`; \`lowConfidence\` and \`stale\` qualify a verdict and stay next to it. A later tick edits this comment.`,
    '',
    formatBenchMarkdown(input.scenarios),
    '',
    'Open findings and accepted costs: `pnpm perf status` on the tracker machine.',
  ].join('\n')
}

/** Whether a tracker comment compares `headSha`, so a comment on an older push is not read as the current cost. */
export function perfCommentCovers(body: string, headSha: string): boolean {
  return body.includes(`the PR head \`${headSha.slice(0, 7)}\``)
}

/** Creates the first comment, edits the tracker's newest one when its text differs, and otherwise leaves it alone. */
export function perfCommentAction(existing: readonly PerfComment[], body: string): { kind: 'create' } | { kind: 'edit', id: number } | { kind: 'none' } {
  const current = existing.at(-1)
  if (!current)
    return { kind: 'create' }
  return current.body === body ? { kind: 'none' } : { kind: 'edit', id: current.id }
}
