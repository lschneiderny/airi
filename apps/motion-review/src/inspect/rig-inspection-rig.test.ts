import process from 'node:process'

import { loadHeadlessMMD } from '@proj-airi/qa-tools/t2-3d/runner/loader'
import { readMMDSecondaryRig } from '@proj-airi/stage-ui-mmd/composables/mmd/secondary'
import { describe, expect, it } from 'vitest'

import { inspectModel } from './model-inspection'

const model = process.env.AIRI_QA_MMD_MODEL

describe.runIf(model)('the rig inspector on a real rig', () => {
  it('reads the pairs the solver reads, from a model without physics, and leaves that model as it was', async () => {
    const drawn = await loadHeadlessMMD(model!, 'secondary', { physics: false })
    const simulated = await loadHeadlessMMD(model!, 'secondary')
    try {
      const authored = drawn.mmd.pmx.rigidBodies.map(body => [body.collisionGroup, body.collisionMask])
      const inspection = inspectModel(drawn.mmd)
      // The page's model keeps its author's groups and masks; the inspector changed a copy.
      expect(drawn.mmd.pmx.rigidBodies.map(body => [body.collisionGroup, body.collisionMask])).toEqual(authored)
      // The copy holds what the loader's setup gave the simulated model, so the solver's tables match.
      expect(inspection.source.rigidBodies.map(body => [body.collisionGroup, body.collisionMask])).toEqual(simulated.mmd.pmx.rigidBodies.map(body => [body.collisionGroup, body.collisionMask]))
      const solver = readMMDSecondaryRig(simulated.mmd.pmx).rig.samples
      const shown = inspection.rig.tables.rig.samples
      expect([...shown.candidates]).toEqual([...solver.candidates])
      expect([...shown.allowance]).toEqual([...solver.allowance])
      // No pair is both allowed and reported disabled, and every sample names a body.
      const allowed = new Set(inspection.rig.bodies.flatMap(body => body.allowed.map(entry => `${body.index}|${entry.collider}`)))
      for (const finding of inspection.rig.findings) {
        if (finding.kind === 'disabled-pair')
          expect(allowed.has(`${finding.body}|${finding.collider}`)).toBe(false)
      }
      expect(inspection.rig.sampleBodies.every(bodies => bodies.length > 0)).toBe(true)
    }
    finally {
      drawn.dispose()
      simulated.dispose()
    }
  }, 120_000)
})
