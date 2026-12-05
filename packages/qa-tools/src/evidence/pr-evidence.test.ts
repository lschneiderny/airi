import type { StatusInput } from './pr-evidence'

import { describe, expect, it } from 'vitest'

import { costReportLine } from '../cost/report'
import { changeNeeds, evidenceRows, readBody, verifyAtHead } from './pr-evidence'

const head = 'b'.repeat(40)
const mergeBase = 'c'.repeat(40)
/** An ancestor of HEAD with no render-loop change since. */
const earlierTip = 'd'.repeat(40)
/** An ancestor of HEAD with a render-loop change since. */
const staleTip = 'e'.repeat(40)
const report = (verdict: 'ok' | 'off', tip = head, base = mergeBase) => costReportLine({ verdict, tip, base, machine: 'linux x64, cpu' })
const asset = (id: string) => `https://github.com/user-attachments/assets/${id}`

function input(body: string | null, overrides: Partial<StatusInput> = {}): StatusInput {
  return {
    needs: changeNeeds(['packages/ui/src/button.vue', 'packages/stage-ui-mmd/src/body.ts'], () => 'affected'),
    head,
    verify: { lint: 'pass', typecheck: 'cached', test: 'pass' },
    body: body === null ? null : readBody(body),
    mergeBase,
    tipCovers: tip => tip === head || tip === earlierTip,
    ...overrides,
  }
}

const states = (status: StatusInput) => Object.fromEntries(evidenceRows(status).map(row => [row.need, row.state]))

describe('changeNeeds', () => {
  it('asks checks of every change, and shots, clip, identity and perf by changed path', () => {
    expect(changeNeeds(['README.md'], () => {
      throw new Error('affected runs only for an MMD body change')
    }).map(need => need.need)).toEqual(['checks'])
    expect(changeNeeds(['packages/ui/src/button.vue', 'packages/stage-ui-mmd/src/body.ts'], () => 'affected').map(need => need.need)).toEqual(['checks', 'shots', 'clip', 'identity', 'perf'])
  })

  it('leaves out stories, tests, and the identity verdicts of a change qa:motion3d affected clears', () => {
    expect(changeNeeds(['packages/ui/src/button.story.vue', 'packages/ui/src/button.browser.test.ts'], () => 'affected').map(need => need.need)).toEqual(['checks'])
    expect(changeNeeds(['packages/motion-driver-humanoid/src/gait.ts'], () => 'not-affected').map(need => need.need)).toEqual(['checks', 'clip', 'perf'])
  })
})

describe('verifyAtHead', () => {
  it('takes each step\'s latest line for this worktree, commit and tree only', () => {
    const at = { worktree: '/work/airi', head, tree: 't1' }
    const line = (ts: number, step: string, status: 'pass' | 'fail', tree = 't1') => ({ ts, worktree: '/work/airi', head, tree, step, status })
    expect(verifyAtHead([line(1, 'lint', 'fail'), line(2, 'lint', 'pass'), line(3, 'test', 'fail', 't0')], at)).toEqual({ lint: 'pass' })
  })
})

describe('evidenceRows', () => {
  it('reports checks missing until every step ran at HEAD without a failure', () => {
    const checks = (verify: StatusInput['verify']) => evidenceRows(input(null, { verify }))[0]
    expect(checks({ lint: 'pass' })).toMatchObject({ state: 'missing', detail: expect.stringContaining('typecheck, test') })
    expect(checks({ lint: 'pass', typecheck: 'fail', test: 'skipped' })).toMatchObject({ state: 'missing', detail: expect.stringContaining('failed typecheck') })
    expect(checks({ lint: 'pass', typecheck: 'cached', test: 'skipped' }).state).toBe('present')
  })

  it('reports every need but checks missing while the branch has no pull request', () => {
    expect(states(input(null))).toEqual({ checks: 'present', shots: 'missing', clip: 'missing', identity: 'missing', perf: 'missing' })
  })

  it('reads images, videos and the diff summary that gh --attach and qa:motion3d diff write', () => {
    const body = [
      '## Evidence',
      `![Before: the settings page](${asset('a1')})`,
      `![After: the settings page](${asset('a2')})`,
      '```',
      'diff a -> b: IDENTICAL',
      'pairs: 1; identical 1; all identical (exit 0)',
      '```',
      asset('v1'),
      report('ok'),
    ].join('\n')
    expect(states(input(body))).toEqual({ checks: 'present', shots: 'present', clip: 'present', identity: 'present', perf: 'present' })
  })

  it('counts an image as neither a clip nor a second shot, and an image link in prose as no video', () => {
    expect(states(input(`One shot: ![After](${asset('a1')})`))).toMatchObject({ shots: 'missing', clip: 'missing' })
  })

  it('lets a Not run line stand in for missing or pending evidence, never for checks', () => {
    const body = [
      '- Not run (clip): no display on this machine.',
      'not run (identity): urgent fix',
      'Not run (checks): skipped',
      'Not run (shots):',
      'Created with a model.',
    ].join('\n')
    const rows = evidenceRows(input(body, { verify: {} }))
    expect(Object.fromEntries(rows.map(row => [row.need, row.state]))).toEqual({ checks: 'missing', shots: 'missing', clip: 'not-run', identity: 'not-run', perf: 'missing' })
    expect(rows.find(row => row.need === 'clip')?.detail).toBe('no display on this machine.')
  })
})

describe('the perf row', () => {
  const perf = (body: string) => evidenceRows(input(body)).find(row => row.need === 'perf')

  it('takes an ok report at HEAD, or at an earlier tip with no render-loop change since', () => {
    expect(perf(report('ok'))?.state).toBe('present')
    expect(perf(report('ok', earlierTip))?.state).toBe('present')
    expect(perf(report('ok', staleTip))).toMatchObject({ state: 'missing', detail: expect.stringContaining('changed after the report') })
  })

  it('refuses a report against another base', () => {
    expect(perf(report('ok', head, 'f'.repeat(40)))).toMatchObject({ state: 'missing', detail: expect.stringContaining('not the merge base') })
  })

  it('needs an accepted cost with a reason when the report is off', () => {
    expect(perf(report('off'))?.state).toBe('missing')
    expect(perf(`${report('off')}\nAccepted cost:`)?.state).toBe('missing')
    expect(perf(`${report('off')}\n\nAccepted cost: the new gaze solver, 0.3 ms per frame`)).toMatchObject({ state: 'present', detail: expect.stringContaining('the new gaze solver') })
  })

  it('does not let a Not run line stand in for the report', () => {
    expect(perf('Not run (perf): no time')?.state).toBe('missing')
  })
})
