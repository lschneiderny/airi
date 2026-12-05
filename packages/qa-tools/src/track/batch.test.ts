import type { PrLanding } from './batch'
import type { TrackEvent } from './findings'

import { describe, expect, it } from 'vitest'

import { costReportLine } from '../cost/report'
import { batchFindings, batchLandings, benchedBatches, renderBatchComment, slowerDespiteCostChecks } from './batch'

const sha = (digit: string) => digit.repeat(40)
const [A, B, C, D] = ['a', 'b', 'c', 'd'].map(sha)
const okCost = { verdict: 'ok', tip: C, base: A, machine: 'linux x64, fixture-cpu' } as const

function main(subject: string, outcome: Extract<TrackEvent, { event: 'subject' }>['outcome'], kind: 'main' | 'manual' = 'main'): TrackEvent {
  return { v: 1, t: 1, event: 'subject', tickId: 'tick', subject: { kind, sha: subject }, baseline: null, scenarios: [], outcome }
}

describe('benchedBatches', () => {
  it('pairs consecutive benched main tips, skipping repeats, deferred tips and manual subjects', () => {
    const events = [main(A, 'benched'), main(A, 'already-benched'), main(B, 'deferred'), main(D, 'benched', 'manual'), main(C, 'benched')]

    expect(benchedBatches(events)).toEqual([{ baseSha: A, tipSha: C }])
  })
})

describe('batchLandings', () => {
  const [P1, P2, DIRECT, P3, P4, SYNC] = ['1', '2', '3', '4', '5', '6'].map(sha)
  const paths: Record<string, string> = {
    [`${A} ${P2}`]: 'packages/stage-ui-mmd/src/body.ts\npackages/stage-ui-mmd/src/body.test.ts\n',
    [`${DIRECT} ${P3}`]: 'packages/stage-ui-live2d/src/model.ts\n',
    [`${P3} ${P4}`]: 'docs/ai/context/testing.md\n',
    [`${P2} ${DIRECT}`]: 'packages/stage-ui-three/src/scene.ts\n',
    [`${P4} ${SYNC}`]: 'apps/stage-web/src/main.ts\n',
  }
  const git = async (args: readonly string[]) => {
    if (args[0] === 'rev-list')
      return [P1, P2, DIRECT, P3, P4, SYNC].join('\n')
    if (args[0] === 'log')
      return args[2] === '--format=%s' ? `subject of ${args[3].slice(0, 1)}\n` : '1795000000\n'
    if (args[0] === 'diff')
      return args.includes('--no-renames') ? paths[`${args.at(-2)} ${args.at(-1)}`] ?? '' : 'packages/stage-ui-mmd/src/renamed-target.ts\n'
    throw new Error(`unexpected git ${args.join(' ')}`)
  }
  const merged = [
    { number: 4, mergeCommit: { oid: P4 }, body: '' },
    { number: 3, mergeCommit: { oid: P3 }, body: 'No cost check yet.' },
    { number: 2, mergeCommit: { oid: sha('9') }, body: '' },
    { number: 1, mergeCommit: { oid: P2 }, body: `## Evidence\n\n${costReportLine({ ...okCost, verdict: 'off' })}\n\n${costReportLine(okCost)}\n` },
    { number: 9, mergeCommit: null, body: '' },
  ]
  const gh = (counts: Record<string, number>) => async (args: readonly string[]) => args[0] === 'api' ? `${counts[args[1]]}\n` : JSON.stringify(merged)

  it('finds each render-loop pull request\'s landing and the commit before it, and the render-loop commits outside pull requests', async () => {
    const landings = await batchLandings({ batch: { baseSha: A, tipSha: SYNC }, repo: 'example/airi', git, gh: gh({ 'repos/example/airi/pulls/1': 2, 'repos/example/airi/pulls/3': 1, 'repos/example/airi/pulls/4': 1 }) })

    expect(landings).toEqual({
      prs: [
        { pr: 1, sha: P2, beforeSha: A, scenarios: ['mmd-idle', 'mmd-talk'], cost: okCost },
        { pr: 3, sha: P3, beforeSha: DIRECT, scenarios: ['live2d-idle'], cost: null },
      ],
      outside: [{ sha: DIRECT, subject: 'subject of 3' }],
    })
  })

  it('refuses a full page of merged pull requests, which may have left out one of the batch', async () => {
    const full = async (args: readonly string[]) => args[0] === 'api' ? '1\n' : JSON.stringify(Array.from({ length: 500 }, (_, index) => ({ number: index + 100, mergeCommit: null, body: '' })))

    await expect(batchLandings({ batch: { baseSha: A, tipSha: SYNC }, repo: 'example/airi', git, gh: full })).rejects.toThrow('more than 499 pull requests')
  })

  it('refuses a commit count that reaches past the batch base', async () => {
    await expect(batchLandings({ batch: { baseSha: A, tipSha: SYNC }, repo: 'example/airi', git, gh: gh({ 'repos/example/airi/pulls/1': 3, 'repos/example/airi/pulls/3': 1, 'repos/example/airi/pulls/4': 1 }) })).rejects.toThrow('pr #1')
  })
})

describe('renderBatchComment', () => {
  const batch = { baseSha: A, tipSha: B }
  const landings: PrLanding[] = [
    { pr: 7, sha: C, beforeSha: A, scenarios: ['mmd-idle'], cost: okCost },
    { pr: 8, sha: D, beforeSha: C, scenarios: ['live2d-idle'], cost: null },
  ]
  const events: TrackEvent[] = [
    { v: 1, t: 1, event: 'observed-again', id: 'live2d-idle:fps:aaaaaaa..bbbbbbb', tickId: 'tick', subject: { kind: 'main', sha: B }, baselineSha: A, difference: 2 },
    { v: 1, t: 1, event: 'observed-again', id: 'mmd-idle:fps:ccccccc..ddddddd', tickId: 'tick', subject: { kind: 'main', sha: D }, baselineSha: C, difference: 2 },
  ]

  it('names the batch, the pull request\'s place in it, its scenario\'s findings, and the commands', () => {
    const body = renderBatchComment({ batch, landing: landings[1], landings, outside: [{ sha: sha('e'), subject: 'chore: merge upstream/main into the fork (9 first-parent commits)' }], scenarios: [{ scenario: 'live2d-idle', status: 'refused', refusals: [{ reason: 'no-runs', detail: 'fixture' }] }], findings: batchFindings(batch, events), slowerDespiteCostChecks: false })

    expect(body).toMatch(/^<!-- airi-perf-batch -->\n/)
    expect(body).toContain('Its 2 render-loop pull requests, in landing order: #7, **#8**.')
    expect(body).toContain('Also landed in this batch outside a pull request, touching render-loop paths: `eeeeeee` chore: merge upstream/main into the fork (9 first-parent commits).')
    expect(body).toContain('Findings on this batch: `live2d-idle:fps:aaaaaaa..bbbbbbb`.')
    expect(body).toContain(`--subject ${D.slice(0, 12)} --baseline ${C.slice(0, 12)}`)
    expect(body).toContain('This pull request\'s body has no `pnpm perf:cost check` line.')
    expect(body).not.toContain('outside the headless MMD frame steps')
    expect(body).not.toContain('were not confirmed')
  })

  it('says that regression verdicts without a finding were not confirmed', () => {
    const scenarios = [{ scenario: 'mmd-idle', status: 'compared', comparisons: [{ metric: 'fps', medianA: 50, medianB: 40, difference: -10, practicalFloor: 1, verdict: 'regression', lowConfidence: true, stale: false }] }] as const
    const body = renderBatchComment({ batch, landing: landings[0], landings, outside: [], scenarios, findings: [], slowerDespiteCostChecks: false })

    expect(body).toContain('No finding was opened on this batch in these scenarios. A finding opens only after fresh alternated runs of both tips confirm a regression, so the regression verdicts above were not confirmed.')
  })

  it('quotes the pull request\'s cost check line and says when the batch got slower despite ok cost checks', () => {
    const body = renderBatchComment({ batch, landing: landings[0], landings, outside: [], scenarios: [], findings: [], slowerDespiteCostChecks: true })

    expect(body).toContain(`This pull request's cost check: \`${costReportLine(okCost)}\``)
    expect(body).toContain('so the cost is likely outside the headless MMD frame steps: GPU, Live2D, CPU or memory.')
  })
})

describe('slowerDespiteCostChecks', () => {
  const landing = { pr: 7, sha: C, beforeSha: A, scenarios: ['mmd-idle'], cost: okCost } as const
  const row = (verdict: 'regression' | 'within-noise') => ({ scenario: 'mmd-idle', status: 'compared', comparisons: [{ metric: 'fps', medianA: 60, medianB: 55, difference: -5, practicalFloor: 1, verdict, lowConfidence: false, stale: false }] }) as const

  it('holds only for a slower batch whose render-loop changes all carried ok cost checks', () => {
    expect(slowerDespiteCostChecks({ landings: [landing], outside: [], comparisons: [row('regression')], findings: [] })).toBe(true)
    expect(slowerDespiteCostChecks({ landings: [landing], outside: [], comparisons: [row('within-noise')], findings: ['mmd-idle:fps:aaaaaaa..bbbbbbb'] })).toBe(true)
    expect(slowerDespiteCostChecks({ landings: [landing], outside: [], comparisons: [row('within-noise')], findings: [] })).toBe(false)
    expect(slowerDespiteCostChecks({ landings: [landing, { ...landing, pr: 8, cost: null }], outside: [], comparisons: [row('regression')], findings: [] })).toBe(false)
    expect(slowerDespiteCostChecks({ landings: [landing], outside: [{ sha: D, subject: 'chore: merge upstream/main into the fork' }], comparisons: [row('regression')], findings: [] })).toBe(false)
  })
})
