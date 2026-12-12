import process from 'node:process'

import { fileURLToPath } from 'node:url'

import { TALK_HEAD_AXES, TALK_HEAD_FIT, TALK_HEAD_VIGOUR, TalkHead } from '@proj-airi/motion-driver-humanoid/performance'
import { describe, expect, it } from 'vitest'

import { readManifest } from '../reference/manifest'
import { takeName, talkTakes } from './capture'
import { fitTalk, fitTalkFromCapture, readTalkFit, readTalkHead } from './fit'
import { TALK_QUANTITIES } from './reading'

const manifestPath = fileURLToPath(new URL('../../../fixtures/motion3d/realism-clips.json', import.meta.url))
const mocapDir = process.env.AIRI_QA_MOCAP_DIR

describe('the talking head', () => {
  it('moves by the gains and the vigour of the committed fit', () => {
    const { head, headVigour } = readTalkFit().fit
    expect(TALK_HEAD_FIT).toEqual(Object.fromEntries(TALK_HEAD_AXES.map(axis => [axis, { mid: head[axis].mid.value, fast: head[axis].fast.value }])))
    expect(TALK_HEAD_VIGOUR).toEqual({ spread: headVigour.spread.value, seconds: headVigour.seconds.value })
  })

  // The fit reads seeds 1 to 4. Other seeds' motion must read the same, or the fit holds for those seeds only.
  it('alone reads the takes\' median in every band and in its vigour, at seeds the fit did not read', () => {
    const { bands } = readTalkFit()
    const seeds = [5, 6, 7, 8].map(seed => readTalkHead(new TalkHead(seed), 600))
    const mean = (read: (reading: typeof seeds[number]) => number) => seeds.reduce((sum, reading) => sum + read(reading), 0) / seeds.length
    const medians = { turn: [bands.headTurnMid, bands.headTurnFast], nod: [bands.headNodMid, bands.headNodFast], tilt: [bands.headTiltMid, bands.headTiltFast] }
    const read = [
      ...TALK_HEAD_AXES.flatMap(axis => [
        [`${axis} mid`, mean(reading => reading.bands[axis].mid) / medians[axis][0].p50],
        [`${axis} fast`, mean(reading => reading.bands[axis].fast) / medians[axis][1].p50],
      ] as const),
      ['vigour variety', mean(reading => reading.variety) / bands.headVigourVariety.p50] as const,
      ['vigour carry', mean(reading => reading.carry) / bands.headVigourCarry.p50] as const,
    ]
    // Within a tenth of each median.
    expect(read.filter(([, ratio]) => Math.abs(ratio - 1) > 0.1)).toEqual([])
  })
})

describe('the committed talk fit', () => {
  it('lists one take for each talk take of the realism manifest and is the fit of those takes', async () => {
    const committed = readTalkFit()
    const manifest = await readManifest(manifestPath)
    expect(committed.takes.map(take => take.clip)).toEqual(talkTakes(manifest).map(takeName))
    const fitted = fitTalk(committed.takes)
    expect(fitted.fit).toEqual(committed.fit)
    for (const band of ['mid', 'fast'] as const) {
      expect(fitted.headUnit[band].mid, band).toBeCloseTo(committed.headUnit[band].mid, 9)
      expect(fitted.headUnit[band].fast, band).toBeCloseTo(committed.headUnit[band].fast, 9)
    }
    for (const quantity of TALK_QUANTITIES) {
      expect(fitted.bands[quantity].p5, quantity).toBeCloseTo(committed.bands[quantity].p5, 9)
      expect(fitted.bands[quantity].p50, quantity).toBeCloseTo(committed.bands[quantity].p50, 9)
      expect(fitted.bands[quantity].p95, quantity).toBeCloseTo(committed.bands[quantity].p95, 9)
    }
  }, 120000)

  it.runIf(mocapDir)('is what the capture takes read', async () => {
    const committed = readTalkFit()
    const rebuilt = await fitTalkFromCapture(mocapDir ?? '', await readManifest(manifestPath), new AbortController().signal)
    expect(rebuilt.takes.map(take => take.clip)).toEqual(committed.takes.map(take => take.clip))
    for (const [i, take] of rebuilt.takes.entries()) {
      expect(take.seconds, take.clip).toBeCloseTo(committed.takes[i].seconds, 9)
      for (const quantity of TALK_QUANTITIES) {
        const [value, stored] = [take.values[quantity], committed.takes[i].values[quantity]]
        if (value === null || stored === null)
          expect(value, `${take.clip} ${quantity}`).toBe(stored)
        else
          expect(value, `${take.clip} ${quantity}`).toBeCloseTo(stored, 9)
      }
    }
    expect(rebuilt.fit).toEqual(committed.fit)
  }, 900000)
})
