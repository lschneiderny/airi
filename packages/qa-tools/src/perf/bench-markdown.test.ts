import { describe, expect, it } from 'vitest'

import { formatBenchMarkdown } from './bench-markdown'

describe('formatBenchMarkdown', () => {
  it('keeps lowConfidence and stale beside the verdict and adds the stage attribution of a regression', () => {
    const moved = { timed: true, noStageMoved: false, stages: [{ id: 'physics', deltaMsPerFrame: 0.42 }] }
    const text = formatBenchMarkdown([{
      scenario: 'mmd-idle',
      status: 'compared',
      comparisons: [{ metric: 'p95FrameMsApprox', medianA: 16, medianB: 18.5, difference: 2.5, practicalFloor: 1, verdict: 'regression', lowConfidence: true, stale: true }],
      attribution: { regression: moved, improvement: { timed: true, noStageMoved: true, stages: [] } },
    }])
    expect(text).toContain('| mmd-idle | p95FrameMsApprox | 16.00 | 18.50 | +2.50 | 1 | regression (lowConfidence, stale) |')
    expect(text).toContain('- mmd-idle p95FrameMsApprox regression, stage attribution (informational): physics +0.42 ms/frame')
  })

  it('shows a refused scenario with its reasons', () => {
    expect(formatBenchMarkdown([{ scenario: 'mmd-idle', status: 'refused', refusals: [{ reason: 'no-runs', detail: 'abc has no eligible runs' }] }]))
      .toContain('| mmd-idle | - | - | - | - | - | refused: no-runs (abc has no eligible runs) |')
  })
})
