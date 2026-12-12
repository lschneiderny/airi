import type { TalkForm } from '@proj-airi/motion-driver-humanoid/performance'

import process from 'node:process'

import { fileURLToPath } from 'node:url'

import { BODY_TICK, TALK_FORM, TALK_HEAD_AXES, TALK_HEAD_FIT, TALK_HEAD_VIGOUR, TALK_TRUNK_AXIS_BANDS, TALK_TRUNK_FIT, TALK_TRUNK_SPLIT, TalkHead, TalkTrunk } from '@proj-airi/motion-driver-humanoid/performance'
import { HZ } from '@proj-airi/qa-tools/t2-3d/metrics/math'
import { describe, expect, it } from 'vitest'

import { percentile } from '../gate/bands'
import { readManifest } from '../reference/manifest'
import { SPEAKERS, speakerTakeName, speakerTakes, takeName, talkTakes } from './capture'
import { fitTalk, readPerformerTake, readSpeakerTake, readTalkFit, readTalkHead, readTalkTrunk, trunkFitOf, trunkSplitOf } from './fit'
import { angularSpeed, linkedMotion, smoothed, swings, TALK_BANDS, TALK_QUANTITIES, talkWindows, vigour, vigourTogether } from './reading'

const manifestPath = fileURLToPath(new URL('../../../fixtures/motion3d/realism-clips.json', import.meta.url))
const mocapDir = process.env.AIRI_QA_MOCAP_DIR
/** The seeds the fit did not read: the generators must read the same at them, or the fit holds for its own seeds only. */
const OTHER_SEEDS = [5, 6, 7, 8]
const meanOf = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length

describe('the talking head', () => {
  it('moves by the gains and the vigour of the committed fit', () => {
    const { head, headVigour } = readTalkFit().fit
    expect(TALK_HEAD_FIT).toEqual(Object.fromEntries(TALK_HEAD_AXES.map(axis => [axis, { mid: head[axis].mid.value, fast: head[axis].fast.value }])))
    expect(TALK_HEAD_VIGOUR).toEqual({ spread: headVigour.spread.value, seconds: headVigour.seconds.value })
  })

  it('alone reads the speakers\' median in every band and in its vigour, at seeds the fit did not read', () => {
    const { bands } = readTalkFit()
    const seeds = OTHER_SEEDS.map(seed => readTalkHead(new TalkHead(seed), 600))
    const mean = (read: (reading: typeof seeds[number]) => number) => meanOf(seeds.map(read))
    const medians = { turn: [bands.headTurnMid, bands.headTurnFast], nod: [bands.headNodMid, bands.headNodFast], tilt: [bands.headTiltMid, bands.headTiltFast] }
    const read = [
      ...TALK_HEAD_AXES.flatMap(axis => [
        [`${axis} mid`, mean(reading => reading.bands[axis].mid) / medians[axis][0].speakers!.p50],
        [`${axis} fast`, mean(reading => reading.bands[axis].fast) / medians[axis][1].speakers!.p50],
      ] as const),
      ['vigour variety', mean(reading => reading.variety) / bands.headVigourVariety.speakers!.p50] as const,
      ['vigour carry', mean(reading => reading.carry) / bands.headVigourCarry.speakers!.p50] as const,
    ]
    // Within a tenth of each median.
    expect(read.filter(([, ratio]) => Math.abs(ratio - 1) > 0.1)).toEqual([])
  })
})

describe('the talking trunk', () => {
  const read = () => OTHER_SEEDS.map(seed => readTalkTrunk(new TalkHead(seed), new TalkTrunk(seed), 600))

  it('moves by the gains and the link of the committed fit', () => {
    expect(TALK_TRUNK_FIT).toEqual(trunkFitOf(readTalkFit().fit))
  })

  it('spreads the chest over the lower, mid and upper trunk by the committed fit, the three adding to one on each axis', () => {
    expect(TALK_TRUNK_SPLIT).toEqual(trunkSplitOf(readTalkFit().fit))
    for (const axis of TALK_HEAD_AXES)
      expect(TALK_TRUNK_SPLIT[axis].reduce((sum, share) => sum + share, 0), axis).toBeCloseTo(1, 9)
  })

  it('alone reads the speakers\' median in every band of the chest and the hips, and their link, at seeds the fit did not read', () => {
    const { bands, fit } = readTalkFit()
    const seeds = read()
    const names = { chest: { turn: 'trunkTurn', nod: 'trunkNod', tilt: 'trunkTilt' }, hips: { turn: 'hipsTurn', nod: 'hipsNod', tilt: 'hipsTilt' } } as const
    const ratios = (['chest', 'hips'] as const).flatMap(part => TALK_HEAD_AXES.flatMap(axis => TALK_TRUNK_AXIS_BANDS[axis].map((band) => {
      const quantity = `${names[part][axis]}${band === 'slow' ? 'Slow' : band === 'mid' ? 'Mid' : 'Fast'}` as typeof TALK_QUANTITIES[number]
      return [`${part} ${axis} ${band}`, meanOf(seeds.map(reading => reading[part].bands[axis][band])) / bands[quantity].speakers!.p50] as const
    })))
    // Within a tenth of each median.
    expect(ratios.filter(([, ratio]) => Math.abs(ratio - 1) > 0.1)).toEqual([])
    // The link is a correlation: within a tenth of one.
    const links = TALK_HEAD_AXES.map(axis => [axis, meanOf(seeds.map(reading => reading.link[axis])) - fit.hipsTrunk[axis].value] as const)
    expect(links.filter(([, difference]) => Math.abs(difference) > 0.1)).toEqual([])
  })

  // The trunk has no vigour of its own: it moves by the head's level. Nothing is fitted to these readings, so they
  // are held to the speakers' range, not to their median.
  it('rises and falls with the head\'s vigour as far as speakers\' do, and changes as much from second to second', () => {
    const { bands } = readTalkFit()
    const seeds = read()
    const inside = (value: number, quantity: typeof TALK_QUANTITIES[number]) => value >= bands[quantity].speakers!.p5 && value <= bands[quantity].speakers!.p95
    expect(inside(meanOf(seeds.map(reading => reading.headTrunkVigour)), 'headTrunkVigour')).toBe(true)
    expect(inside(meanOf(seeds.map(reading => reading.chest.variety)), 'trunkVigourVariety')).toBe(true)
    expect(inside(meanOf(seeds.map(reading => reading.chest.carry)), 'trunkVigourCarry')).toBe(true)
  })
})

/**
 * What the talking head's and trunk's motion alone reads, refitted at `form`, at seeds the fit did not read: every
 * reading `talk-form` judges that the generators make and the fit does not set by construction.
 */
function readForm(form: TalkForm) {
  const { fit } = fitTalk(readTalkFit().takes, form)
  const gains = Object.fromEntries(TALK_HEAD_AXES.map(axis => [axis, { mid: fit.head[axis].mid.value, fast: fit.head[axis].fast.value }])) as Record<typeof TALK_HEAD_AXES[number], { mid: number, fast: number }>
  const seconds = 600
  const readings = OTHER_SEEDS.map((seed) => {
    const head = new TalkHead(seed, gains, { spread: fit.headVigour.spread.value, seconds: fit.headVigour.seconds.value }, form)
    const trunk = new TalkTrunk(seed, trunkFitOf(fit), form)
    const series = { head: [[], [], []] as number[][], chest: [[], [], []] as number[][], hips: [[], [], []] as number[][] }
    for (let frame = 0; frame < seconds * HZ; frame++) {
      for (let tick = 0; tick < Math.round(1 / HZ / BODY_TICK); tick++) {
        head.advance(BODY_TICK)
        trunk.advance(BODY_TICK, head.level)
      }
      for (let axis = 0; axis < 3; axis++) {
        series.head[axis].push(head.value[axis] * 180 / Math.PI)
        series.chest[axis].push(trunk.chest[axis] * 180 / Math.PI)
        series.hips[axis].push(trunk.hips[axis] * 180 / Math.PI)
      }
    }
    const span = { from: 0, to: seconds * HZ }
    const windows = talkWindows(span)
    const [above, chest, hips] = [series.head.map(smoothed), series.chest.map(smoothed), series.hips.map(smoothed)]
    const speeds = [above, chest, hips].map(angularSpeed)
    const nods = swings(chest[1], span)
    const [headVigour, chestVigour] = [vigour(speeds[0], [span]), vigour(speeds[1], [span])]
    return {
      headSpeed: meanOf(speeds[0]),
      headStill: speeds[0].filter(speed => speed < 5).length / speeds[0].length,
      headVigourVariety: headVigour.variety,
      headVigourCarry: headVigour.carry,
      trunkSpeed: meanOf(speeds[1]),
      hipsSpeed: meanOf(speeds[2]),
      trunkVigourVariety: chestVigour.variety,
      trunkVigourCarry: chestVigour.carry,
      headTrunkVigour: vigourTogether(speeds[0], speeds[1], [span]),
      trunkNodSize: percentile(nods.map(nod => nod.size), 0.5),
      trunkNodVariety: Math.sqrt(meanOf(nods.map(nod => (nod.size - meanOf(nods.map(other => other.size))) ** 2))) / meanOf(nods.map(nod => nod.size)),
      trunkNodSeconds: percentile(nods.map(nod => nod.seconds), 0.5),
      trunkNodSpeed: percentile(nods.map(nod => nod.size / nod.seconds), 0.5),
      trunkTiltSwings: swings(chest[2], span).length / (seconds / 60),
      hipsTrunkTurn: linkedMotion(hips[0], chest[0], TALK_BANDS.mid[0], windows),
      hipsTrunkNod: linkedMotion(hips[1], chest[1], TALK_BANDS.slow[0], windows),
      hipsTrunkTilt: linkedMotion(hips[2], chest[2], TALK_BANDS.slow[0], windows),
    } satisfies Partial<Record<typeof TALK_QUANTITIES[number], number>>
  })
  return Object.fromEntries(Object.keys(readings[0]).map(key => [key, meanOf(readings.map(reading => reading[key as keyof typeof reading]))])) as Record<keyof typeof readings[number], number>
}

// The form of the talking head's and trunk's oscillators (`TALK_FORM`) is not fitted: the speakers cannot tell its
// values apart. Refitted at each end of these ranges, every reading moves by at most a quarter of the spread of the
// speakers' medians; the base form at other seeds moves them by up to 0.14 of it. Nine fits of half a minute each:
// run it with `AIRI_QA_TALK_FORM_SWEEP=1` when the form, the fit or the reading changes.
describe.runIf(process.env.AIRI_QA_TALK_FORM_SWEEP)('the talking form', () => {
  const ENDS: readonly Partial<TalkForm>[] = [{ count: 2 }, { count: 10 }, { inner: 0.5 }, { inner: 1 }, { glide: 0.1 }, { glide: 2 }, { cycles: [0.5, 1] }, { cycles: [6, 12] }]
  it('reads the same at every end of its stated ranges, as far as the speakers can tell', () => {
    const { bands } = readTalkFit()
    const base = readForm(TALK_FORM)
    const moved = ENDS.flatMap((end) => {
      const read = readForm({ ...TALK_FORM, ...end })
      return Object.entries(read).flatMap(([quantity, value]) => {
        const { p5, p95 } = bands[quantity as typeof TALK_QUANTITIES[number]].speakers!
        const shift = Math.abs(value - base[quantity as keyof typeof base]) / (p95 - p5)
        // A reading that cannot be read, at the base or at the end, is a move too.
        return !(shift <= 0.25) ? [`${JSON.stringify(end)} ${quantity} ${shift.toFixed(2)}`] : []
      })
    })
    expect(moved).toEqual([])
  }, 1800000)
})

describe('the committed talk fit', () => {
  it('lists the takes of every speaker and of the one performer, and is the fit of those takes', async () => {
    const committed = readTalkFit()
    const manifest = await readManifest(manifestPath)
    expect(committed.takes.performer.map(take => take.clip)).toEqual(talkTakes(manifest).map(takeName))
    expect(new Set(committed.takes.speakers.map(take => take.speaker))).toEqual(new Set(Array.from({ length: SPEAKERS.count }, (_, i) => i + 1)))
    // A speaker's take is named by its numbers alone, and is one of the takes the set reads.
    for (const take of committed.takes.speakers)
      expect(SPEAKERS.takes.map(number => speakerTakeName({ speaker: take.speaker, take: number }))).toContain(take.clip)
    // Every quantity is read on enough speakers to be judged over them.
    expect(TALK_QUANTITIES.filter(quantity => committed.bands[quantity].over !== 'speakers')).toEqual([])
    const fitted = fitTalk(committed.takes)
    expect(fitted.fit).toEqual(committed.fit)
    for (const unit of ['headUnit', 'trunkUnit'] as const) {
      for (const [band, reads] of Object.entries(fitted[unit])) {
        for (const [read, value] of Object.entries(reads))
          expect(value, `${unit} ${band} ${read}`).toBeCloseTo((committed[unit] as Record<string, Record<string, number>>)[band][read], 9)
      }
    }
    expect(fitted.bands).toEqual(committed.bands)
  }, 240000)

  // A full read of the capture takes an hour: one take of each speaker and every eighth of the one performer's.
  it.runIf(mocapDir)('holds what the capture takes read', async () => {
    const committed = readTalkFit()
    const manifest = await readManifest(manifestPath)
    for (const [i, clip] of talkTakes(manifest).entries()) {
      if (i % 8 === 0)
        expect(await readPerformerTake(mocapDir ?? '', clip), takeName(clip)).toEqual(committed.takes.performer[i])
    }
    for (let speaker = 1; speaker <= SPEAKERS.count; speaker++) {
      const [take] = await speakerTakes(mocapDir ?? '', speaker)
      expect(await readSpeakerTake(mocapDir ?? '', take), speakerTakeName(take)).toEqual(committed.takes.speakers.find(row => row.clip === speakerTakeName(take)))
    }
  }, 900000)
})
