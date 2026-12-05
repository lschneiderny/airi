import type { PrLanding } from './batch'
import type { TrackEvent } from './findings'

import { describe, expect, it } from 'vitest'

import { batchFindings, batchLandings, benchedBatches, renderBatchComment } from './batch'

const sha = (digit: string) => digit.repeat(40)
const [A, B, C, D] = ['a', 'b', 'c', 'd'].map(sha)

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
  const [P1, P2, DIRECT, P3, P4] = ['1', '2', '3', '4', '5'].map(sha)
  const paths: Record<string, string> = {
    [`${A} ${P2}`]: 'packages/stage-ui-mmd/src/body.ts\npackages/stage-ui-mmd/src/body.test.ts\n',
    [`${DIRECT} ${P3}`]: 'packages/stage-ui-live2d/src/model.ts\n',
    [`${P3} ${P4}`]: 'docs/ai/context/testing.md\n',
  }
  const git = async (args: readonly string[]) => {
    if (args[0] === 'rev-list')
      return [P1, P2, DIRECT, P3, P4].join('\n')
    if (args[0] === 'log')
      return '1795000000\n'
    if (args[0] === 'diff')
      return paths[`${args[2]} ${args[3]}`] ?? ''
    throw new Error(`unexpected git ${args.join(' ')}`)
  }
  const merged = [
    { number: 4, mergeCommit: { oid: P4 } },
    { number: 3, mergeCommit: { oid: P3 } },
    { number: 2, mergeCommit: { oid: sha('9') } },
    { number: 1, mergeCommit: { oid: P2 } },
    { number: 9, mergeCommit: null },
  ]
  const gh = (counts: Record<string, number>) => async (args: readonly string[]) => args[0] === 'api' ? `${counts[args[1]]}\n` : JSON.stringify(merged)

  it('finds each render-loop pull request\'s landing and the commit before it, in landing order', async () => {
    const landings = await batchLandings({ batch: { baseSha: A, tipSha: P4 }, repo: 'example/airi', git, gh: gh({ 'repos/example/airi/pulls/1': 2, 'repos/example/airi/pulls/3': 1, 'repos/example/airi/pulls/4': 1 }) })

    expect(landings).toEqual([
      { pr: 1, sha: P2, beforeSha: A, scenarios: ['mmd-idle', 'mmd-talk'] },
      { pr: 3, sha: P3, beforeSha: DIRECT, scenarios: ['live2d-idle'] },
    ])
  })

  it('refuses a commit count that reaches past the batch base', async () => {
    await expect(batchLandings({ batch: { baseSha: A, tipSha: P4 }, repo: 'example/airi', git, gh: gh({ 'repos/example/airi/pulls/1': 3, 'repos/example/airi/pulls/3': 1, 'repos/example/airi/pulls/4': 1 }) })).rejects.toThrow('pr #1')
  })
})

describe('renderBatchComment', () => {
  const batch = { baseSha: A, tipSha: B }
  const landings: PrLanding[] = [
    { pr: 7, sha: C, beforeSha: A, scenarios: ['mmd-idle'] },
    { pr: 8, sha: D, beforeSha: C, scenarios: ['live2d-idle'] },
  ]
  const events: TrackEvent[] = [
    { v: 1, t: 1, event: 'observed-again', id: 'live2d-idle:fps:aaaaaaa..bbbbbbb', tickId: 'tick', subject: { kind: 'main', sha: B }, baselineSha: A, difference: 2 },
    { v: 1, t: 1, event: 'observed-again', id: 'mmd-idle:fps:ccccccc..ddddddd', tickId: 'tick', subject: { kind: 'main', sha: D }, baselineSha: C, difference: 2 },
  ]

  it('names the batch, the pull request\'s place in it, its scenario\'s findings, and the commands', () => {
    const body = renderBatchComment({ batch, landing: landings[1], landings, scenarios: [{ scenario: 'live2d-idle', status: 'refused', refusals: [{ reason: 'no-runs', detail: 'fixture' }] }], findings: batchFindings(batch, events) })

    expect(body).toMatch(/^<!-- airi-perf-batch -->\n/)
    expect(body).toContain('Its 2 render-loop pull requests, in landing order: #7, **#8**.')
    expect(body).toContain('Findings on this batch: `live2d-idle:fps:aaaaaaa..bbbbbbb`.')
    expect(body).toContain(`--subject ${D.slice(0, 12)} --baseline ${C.slice(0, 12)}`)
  })
})
