import { expect, it } from 'vitest'

import { secondaryCostRun, secondaryRigRow, secondaryRunRow, sweepFailures } from './sweep'

const secondary = { frames: 1800, simulatedBones: 3, piercing: { headHung: 'no pair', bodyHung: 'no pair' }, layerCrossing: 'no pair' }
const summary = (extra: object = {}, physics = { meanMs: 1, p95Ms: 2 }) => ({ provenance: { assetSha256: 'a'.repeat(64) }, timing: { stages: { 'physics.update': physics } }, ...extra })
const cost = (run: string, meanMs: number, p95Ms: number) => secondaryCostRun({ run, exitCode: 0, summary: summary({}, { meanMs, p95Ms }) })

it('measures a run that exits 1 for arm ticks, and fails a settle run without rest jitter', () => {
  const walk = secondaryRunRow({ scenario: 'walk', run: 'runs/rig--walk', exitCode: 1, summary: summary({ secondary }), performerSha256: 'p' })
  const settle = secondaryRunRow({ scenario: 'settle', run: 'runs/rig--settle', exitCode: 0, summary: summary({ secondary }), performerSha256: 'p' })

  expect(walk).toMatchObject({ error: null, secondary: { frames: 1800 } })
  expect(settle).toMatchObject({ error: 'the settle run has no rest jitter', secondary: null })
})

it('takes the median of the cost runs, and fails a rig whose walk runs give different performer digests', () => {
  const walk = secondaryRunRow({ scenario: 'walk', run: 'runs/rig--walk', exitCode: 0, summary: summary({ secondary }), performerSha256: 'p' })
  const runs = [cost('a', 3, 9), cost('b', 1, 7), cost('c', 2, 8)]

  const agreed = secondaryRigRow('rig', [walk], runs, ['p', 'p', 'p'])
  const changed = secondaryRigRow('rig', [walk], runs, ['p', 'q', 'p'])

  expect(agreed.cost).toMatchObject({ meanMs: 2, p95Ms: 8 })
  expect(sweepFailures([agreed])).toEqual([])
  expect(sweepFailures([changed])).toEqual(['rig: the walk runs give different performer digests'])
})

it('leaves the cost out when a cost run has no physics timing', () => {
  const missing = secondaryCostRun({ run: 'c', exitCode: 1, summary: null })
  const rig = secondaryRigRow('rig', [], [cost('a', 1, 2), missing], [])

  expect(rig.cost).toMatchObject({ meanMs: null, p95Ms: null })
  expect(sweepFailures([rig])).toEqual(['rig cost c: the run wrote no summary'])
})
