import type { BenchRunRecord } from '@proj-airi/stage-shared/perf/usage'

import type { BenchScenarioId } from '../bench/matrix'
import type { CostReportLine } from '../cost/report'
import type { BenchMarkdownScenario } from '../perf/bench-markdown'
import type { TrackEvent } from './findings'

import { TZDate } from '@date-fns/tz'
import { addDays, format } from 'date-fns'
import { array, nullable, number, object, parse, pipe, safeInteger, string } from 'valibot'

import { costReportLine, parseCostReportLines } from '../cost/report'
import { compareBenchRefs } from '../perf/bench'
import { formatBenchMarkdown } from '../perf/bench-markdown'
import { scenariosForPaths, touchesRenderLoop } from './paths'
import { eligibleRuns } from './plan'

/** Opens the tracker's batch comment on a merged pull request; the open-PR comment keeps its own marker. */
export const BATCH_COMMENT_MARKER = '<!-- airi-perf-batch -->'

/** The commits between two consecutive benched `main` tips: what landed between two nightly benches. */
export interface Batch {
  readonly baseSha: string
  readonly tipSha: string
}

/** A merged render-loop pull request in a batch: where it landed on `main`, and the commit before its first one. */
export interface PrLanding {
  readonly pr: number
  readonly sha: string
  readonly beforeSha: string
  readonly scenarios: readonly BenchScenarioId[]
  /** The last `pnpm perf:cost check` line in the pull request body, or `null` when the body has none. */
  readonly cost: CostReportLine | null
}

/** A render-loop change that landed on `main` outside a pull request, such as an upstream sync or a direct commit. */
export interface OutsideLanding {
  readonly sha: string
  readonly subject: string
}

/** The batches of the benched `main` tips in the tracker log, oldest first. A deferred or broken night adds no tip. */
export function benchedBatches(events: readonly TrackEvent[]): Batch[] {
  const tips: string[] = []
  for (const event of events) {
    if (event.event === 'subject' && event.subject.kind === 'main' && (event.outcome === 'benched' || event.outcome === 'already-benched') && !tips.includes(event.subject.sha))
      tips.push(event.subject.sha)
  }
  return tips.slice(1).map((tipSha, index) => ({ baseSha: tips[index], tipSha }))
}

const MergedSchema = array(object({ number: pipe(number(), safeInteger()), mergeCommit: nullable(object({ oid: string() })), body: string() }))
const MERGED_LIMIT = 500
const lines = (text: string) => text.split('\n').map(line => line.trim()).filter(Boolean)

/**
 * The render-loop pull requests that landed in `batch`, and the render-loop commits of its other first-parent
 * commits, each in landing order. The fork merges by rebase, so a pull request's merge commit is the last of its
 * rebased commits on `main`, and its commit count says where it starts. Each other first-parent commit, an upstream
 * sync merge included, is read against its first parent.
 */
export async function batchLandings(input: {
  readonly batch: Batch
  readonly repo: string
  readonly git: (args: readonly string[]) => Promise<string>
  readonly gh: (args: readonly string[]) => Promise<string>
}): Promise<{ readonly prs: PrLanding[], readonly outside: OutsideLanding[] }> {
  const { batch, git, gh } = input
  const firstParent = lines(await git(['rev-list', '--first-parent', '--reverse', `${batch.baseSha}..${batch.tipSha}`]))
  if (firstParent.length === 0)
    return { prs: [], outside: [] }
  // GitHub reads the dates in UTC; a day around the base and tip commits covers every pull request that landed
  // between them, and the window keeps newer merges from crowding the batch's own out of the result.
  const day = async (sha: string, shift: number) => format(addDays(new TZDate(Number((await git(['log', '-1', '--format=%ct', sha])).trim()) * 1000, 'UTC'), shift), 'yyyy-MM-dd')
  const merged = parse(MergedSchema, JSON.parse(await gh(['pr', 'list', '--repo', input.repo, '--state', 'merged', '--base', 'main', '--search', `merged:${await day(batch.baseSha, -1)}..${await day(batch.tipSha, 1)}`, '--json', 'number,mergeCommit,body', '--limit', String(MERGED_LIMIT)])))
  // A full page may have left out a pull request of the batch, whose commits would then read as outside landings.
  if (merged.length >= MERGED_LIMIT)
    throw new Error(`more than ${MERGED_LIMIT - 1} pull requests merged around ${batch.baseSha.slice(0, 7)}..${batch.tipSha.slice(0, 7)}`)
  const landings: (PrLanding & { readonly index: number })[] = []
  const claimed = new Set<number>()
  for (const pr of merged) {
    const landingSha = pr.mergeCommit?.oid
    const index = landingSha === undefined ? -1 : firstParent.indexOf(landingSha)
    if (landingSha === undefined || index === -1)
      continue
    const commits = Number((await gh(['api', `repos/${input.repo}/pulls/${pr.number}`, '--jq', '.commits'])).trim())
    const first = index - commits + 1
    if (!Number.isSafeInteger(commits) || commits < 1 || first < 0)
      throw new Error(`pr #${pr.number}: ${commits} commits do not fit in ${batch.baseSha.slice(0, 7)}..${batch.tipSha.slice(0, 7)}`)
    for (let at = first; at <= index; at++)
      claimed.add(at)
    const beforeSha = first === 0 ? batch.baseSha : firstParent[first - 1]
    // Without renames, a move out of a render-loop path still shows its source path.
    const scenarios = scenariosForPaths(lines(await git(['diff', '--name-only', '--no-renames', beforeSha, landingSha])))
    if (scenarios.length > 0)
      landings.push({ pr: pr.number, sha: landingSha, beforeSha, scenarios, cost: parseCostReportLines(pr.body).at(-1) ?? null, index })
  }
  const outside: OutsideLanding[] = []
  for (const [index, sha] of firstParent.entries()) {
    if (claimed.has(index))
      continue
    if (touchesRenderLoop(lines(await git(['diff', '--name-only', '--no-renames', index === 0 ? batch.baseSha : firstParent[index - 1], sha]))))
      outside.push({ sha, subject: (await git(['log', '-1', '--format=%s', sha])).trim() })
  }
  return { prs: landings.sort((a, b) => a.index - b.index).map(({ index: _index, ...landing }) => landing), outside }
}

/**
 * The batch comparison in each scenario: its base tip against its tip, on the runs of the tip's environment, so an
 * older batch still compares after the host or model changed. A scenario either side lacks runs for is refused.
 */
export function batchComparisons(batch: Batch, scenarios: readonly BenchScenarioId[], runs: readonly BenchRunRecord[]): BenchMarkdownScenario[] {
  const eligible = eligibleRuns(runs, runs.filter(run => run.sha === batch.tipSha))
  return scenarios.map((scenario) => {
    const result = compareBenchRefs({
      runs: eligible,
      a: { kind: 'sha', text: batch.baseSha, prefix: batch.baseSha },
      b: { kind: 'sha', text: batch.tipSha, prefix: batch.tipSha },
      local: null,
      scenario,
      metric: null,
    })
    const [compared] = result.ok ? result.scenarios : []
    return compared ?? { scenario, status: 'refused', refusals: [{ reason: 'no-runs', detail: result.ok ? 'no comparison' : result.message }] }
  })
}

/** The findings the tracker opened or observed again on exactly this batch's base and tip. */
export function batchFindings(batch: Batch, events: readonly TrackEvent[]): string[] {
  const ids = events.flatMap((event) => {
    if (event.event === 'finding-open' && event.subject.sha === batch.tipSha && event.baseline.sha === batch.baseSha)
      return [event.id]
    if (event.event === 'observed-again' && event.subject.sha === batch.tipSha && event.baselineSha === batch.baseSha)
      return [event.id]
    return []
  })
  return [...new Set(ids)]
}

/**
 * Whether a batch got slower although every render-loop change in it carried an `ok` cost check: then the cost lies
 * where the headless MMD frame steps do not look. A change outside a pull request carries no cost check.
 */
export function slowerDespiteCostChecks(input: {
  readonly landings: readonly PrLanding[]
  readonly outside: readonly OutsideLanding[]
  readonly comparisons: readonly BenchMarkdownScenario[]
  readonly findings: readonly string[]
}): boolean {
  const slower = input.findings.length > 0 || input.comparisons.some(scenario => scenario.comparisons?.some(row => row.verdict === 'regression'))
  return slower && input.landings.length > 0 && input.outside.length === 0 && input.landings.every(landing => landing.cost?.verdict === 'ok')
}

const short = (sha: string) => sha.slice(0, 12)

/**
 * The batch comment for one merged pull request. It names no tick, so a later tick with the same numbers leaves it
 * alone.
 */
export function renderBatchComment(input: {
  readonly batch: Batch
  readonly landing: PrLanding
  readonly landings: readonly PrLanding[]
  readonly outside: readonly OutsideLanding[]
  readonly scenarios: readonly BenchMarkdownScenario[]
  readonly findings: readonly string[]
  /** From `slowerDespiteCostChecks` over the whole batch. */
  readonly slowerDespiteCostChecks: boolean
}): string {
  const { batch, landing } = input
  const order = input.landings.map(row => row.pr === landing.pr ? `**#${row.pr}**` : `#${row.pr}`).join(', ')
  const findings = input.findings.filter(id => input.scenarios.some(scenario => id.startsWith(`${scenario.scenario}:`)))
  const unconfirmed = input.scenarios.some(scenario => scenario.comparisons?.some(row => row.verdict === 'regression'))
  return [
    BATCH_COMMENT_MARKER,
    '### Perf: nightly batch',
    '',
    `This pull request landed in the batch \`${short(batch.baseSha)}..${short(batch.tipSha)}\`, the commits between two nightly benches of \`main\`. Its ${input.landings.length} render-loop pull request${input.landings.length === 1 ? '' : 's'}, in landing order: ${order}. The table compares the two benches in the scenarios this pull request touches, on the runs of the tip's host and model.`,
    ...(input.outside.length > 0 ? ['', `Also landed in this batch outside a pull request, touching render-loop paths: ${input.outside.map(row => `\`${row.sha.slice(0, 7)}\` ${row.subject}`).join('; ')}.`] : []),
    '',
    formatBenchMarkdown(input.scenarios),
    '',
    landing.cost ? `This pull request's cost check: \`${costReportLine(landing.cost)}\`` : 'This pull request\'s body has no `pnpm perf:cost check` line.',
    ...(input.slowerDespiteCostChecks ? ['', 'This batch got slower although every render-loop change in it carried an `ok` cost check, so the cost is likely outside the headless MMD frame steps: GPU, Live2D, CPU or memory.'] : []),
    '',
    findings.length > 0 ? `Findings on this batch: ${findings.map(id => `\`${id}\``).join(', ')}.` : `No finding was opened on this batch in these scenarios.${unconfirmed ? ' A finding opens only after fresh alternated runs of both tips confirm a regression, so the regression verdicts above were not confirmed.' : ''}`,
    '',
    `On the tracker machine, \`pnpm perf:track tick --subject ${short(landing.sha)} --baseline ${short(landing.beforeSha)}\` benches this pull request alone, and \`pnpm perf status\` lists open findings and accepted costs.`,
  ].join('\n')
}
