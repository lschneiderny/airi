import type { ReferenceManifest } from '../reference/manifest'
import type { TalkQuantity } from './reading'

import { readFileSync } from 'node:fs'

import { BODY_TICK, TALK_HEAD_AXES, TalkHead } from '@proj-airi/motion-driver-humanoid/performance'
import { HZ } from '@proj-airi/qa-tools/t2-3d/metrics/math'
import { parseTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import * as v from 'valibot'

import { percentile } from '../gate/bands'
import { ingestClip } from '../reference/ingest'
import { takeName, takeVoiceLevel, talkTakes, VOICE_LOUD_LEVEL } from './capture'
import { angularSpeed, bandDeviation, readTalk, smoothed, TALK_BANDS, TALK_QUANTITIES, talkWindows, vigour } from './reading'

const RAD = 180 / Math.PI
/** The seeds and the seconds of the head motion the fit reads to learn what one degree of gain reads. */
const HEAD_UNIT = { seeds: [1, 2, 3, 4], seconds: 600 } as const
/** The ranges the vigour's two values are searched in, and how finely. */
const VIGOUR_FIT = { spread: [0, 2], seconds: [0.25, 8], steps: 8, rounds: 2 } as const
/** The reading each gain of the head's motion is fitted to. */
const HEAD_QUANTITY = {
  turn: { mid: 'headTurnMid', fast: 'headTurnFast' },
  nod: { mid: 'headNodMid', fast: 'headNodFast' },
  tilt: { mid: 'headTiltMid', fast: 'headTiltFast' },
} as const satisfies Record<typeof TALK_HEAD_AXES[number], Record<keyof typeof TALK_BANDS, TalkQuantity>>

const finite = v.pipe(v.number(), v.finite())
const spread = v.strictObject({ value: finite, p5: finite, p95: finite })
const each = <const K extends string, S extends v.GenericSchema>(keys: readonly K[], schema: S) => v.strictObject(Object.fromEntries(keys.map(key => [key, schema])) as Record<K, S>)
const bands = each(['mid', 'fast'], spread)
const talkFitSchema = v.strictObject({
  kind: v.literal('talk-fit'),
  version: v.literal(1),
  source: v.strictObject({
    manifestSha256: v.string(),
    datasets: v.array(v.strictObject({ id: v.string(), licence: v.string(), url: v.string() })),
    /** The loud level each take's recorded voice was scaled to before the app's lip-sync read it. */
    loudLevel: finite,
  }),
  /**
   * One take each: derived statistics only, never its frames. `seconds` is the talk that was read. A quantity is null
   * when the take has too few strokes or swings to give it, and that take has no vote on it.
   */
  takes: v.array(v.strictObject({ clip: v.string(), seconds: finite, values: each(TALK_QUANTITIES, v.nullable(finite)) })),
  /** What `talk-form` judges a talk run against: the takes' 5th, 50th and 95th percentiles of each quantity. */
  bands: each(TALK_QUANTITIES, v.strictObject({ p5: finite, p50: finite, p95: finite })),
  /**
   * The values the generators use, each beside the takes' 5th and 95th percentiles in the same unit.
   *
   * - `head`: the gain in degrees of the talking head's motion in each band of each axis. The two gains of an axis are
   *   the pair with which the motion alone reads the takes' median in both bands, by `headUnit`. Their `p5` and `p95`
   *   are the gain times the takes' 5th and 95th percentile over their median.
   * - `headVigour`: the spread and the seconds of the talking head's vigour, with which the motion alone reads the
   *   takes' median `headVigourVariety` and `headVigourCarry`. Each one's `p5` and `p95` is the value that reads the
   *   takes' 5th and 95th percentile with the other held, inside the range the fit searches.
   * - `hands.together`: the share of strokes the other hand makes too, one less the takes' median `handsAlone`. No
   *   generator uses it yet: the phrase chooser's rules do not hold at this share.
   */
  fit: v.strictObject({
    head: each(TALK_HEAD_AXES, bands),
    headVigour: v.strictObject({ spread, seconds: spread }),
    hands: v.strictObject({ together: spread }),
  }),
  /**
   * What the talking head's motion reads in each band at a gain of one degree in `mid` alone and in `fast` alone, at
   * the fitted vigour. A band's motion also reads in the other band, because the reading's filters have soft edges.
   */
  headUnit: each(['mid', 'fast'], each(['mid', 'fast'], finite)),
})
export type TalkFit = v.InferOutput<typeof talkFitSchema>
export type TalkTake = TalkFit['takes'][number]

/** Fitted values are stored to a thousandth, so a generator's copy is exact. */
const stored = (value: number) => Math.round(value * 1000) / 1000 + 0

type HeadGains = Record<typeof TALK_HEAD_AXES[number], { mid: number, fast: number }>
interface HeadVigour { spread: number, seconds: number }
interface HeadReading {
  /** Degrees root mean square in each band of each axis. */
  readonly bands: HeadGains
  /** `vigour` of `readTalk`'s head. */
  readonly variety: number
  readonly carry: number
}

/**
 * What a talking head's motion reads over `seconds`, read as `readTalk` reads a head: smoothed, split by rate, the
 * median deviation over the windows, and the vigour of its speed.
 */
export function readTalkHead(head: TalkHead, seconds: number): HeadReading {
  const series = TALK_HEAD_AXES.map((): number[] => [])
  const ticks = Math.round(1 / HZ / BODY_TICK)
  for (let frame = 0; frame < seconds * HZ; frame++) {
    for (let tick = 0; tick < ticks; tick++)
      head.advance(BODY_TICK)
    series.forEach((values, axis) => values.push(head.value[axis] * RAD))
  }
  const span = { from: 0, to: seconds * HZ }
  const windows = talkWindows(span)
  const smooth = series.map(smoothed)
  return {
    bands: Object.fromEntries(TALK_HEAD_AXES.map((axis, a) => [axis, { mid: bandDeviation(smooth[a], TALK_BANDS.mid, windows), fast: bandDeviation(smooth[a], TALK_BANDS.fast, windows) }])) as HeadGains,
    ...vigour(angularSpeed(smooth), [span]),
  }
}

const meanOf = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length
const readings = (gains: HeadGains, vigour: HeadVigour) => HEAD_UNIT.seeds.map(seed => readTalkHead(new TalkHead(seed, gains, vigour), HEAD_UNIT.seconds))

/**
 * What the talking head's motion reads at a gain of one degree in one band alone, with the given vigour: the mean
 * over the three axes of `HEAD_UNIT.seeds`, each axis a draw of its own of the same form.
 */
export function headUnitReading(vigour: HeadVigour): TalkFit['headUnit'] {
  const alone = (band: 'mid' | 'fast') => {
    const gains = { mid: band === 'mid' ? 1 : 0, fast: band === 'fast' ? 1 : 0 }
    const axes = readings({ turn: gains, nod: gains, tilt: gains }, vigour).flatMap(reading => Object.values(reading.bands))
    return { mid: meanOf(axes.map(axis => axis.mid)), fast: meanOf(axes.map(axis => axis.fast)) }
  }
  return { mid: alone('mid'), fast: alone('fast') }
}

/** The value in `[low, high]` at which a rising `read` gives `target`, by halving the range `VIGOUR_FIT.steps` times. */
function solve(read: (value: number) => number, target: number, [low, high]: readonly [number, number]): number {
  for (let step = 0; step < VIGOUR_FIT.steps; step++) {
    const middle = (low + high) / 2
    if (read(middle) < target)
      low = middle
    else
      high = middle
  }
  return (low + high) / 2
}

/**
 * The vigour with which the head's motion at `gains` reads `variety` and `carry`. The spread raises the variety and
 * the seconds raise the carry, so each is solved in turn with the other held, `VIGOUR_FIT.rounds` times.
 */
function headVigour(gains: HeadGains, variety: number, carry: number): HeadVigour {
  const fitted: HeadVigour = { spread: 0, seconds: VIGOUR_FIT.seconds[0] }
  for (let round = 0; round < VIGOUR_FIT.rounds; round++) {
    fitted.spread = solve(spread => meanOf(readings(gains, { ...fitted, spread }).map(reading => reading.variety)), variety, VIGOUR_FIT.spread)
    fitted.seconds = solve(seconds => meanOf(readings(gains, { ...fitted, seconds }).map(reading => reading.carry)), carry, VIGOUR_FIT.seconds)
  }
  return fitted
}

/**
 * The gains with which the head's motion reads `mid` and `fast` degrees in the two bands. The bands' oscillators are
 * independent, so their squared readings add: the two gains solve the pair of sums.
 */
function headGains(mid: number, fast: number, unit: TalkFit['headUnit']): { mid: number, fast: number } {
  const [mm, mf, fm, ff] = [unit.mid.mid ** 2, unit.mid.fast ** 2, unit.fast.mid ** 2, unit.fast.fast ** 2]
  const determinant = mm * ff - fm * mf
  return {
    mid: Math.sqrt(Math.max(0, (mid ** 2 * ff - fast ** 2 * fm) / determinant)),
    fast: Math.sqrt(Math.max(0, (fast ** 2 * mm - mid ** 2 * mf) / determinant)),
  }
}

/**
 * The bands and the fit over the takes, each take one vote. One performer made every take, so each band is that
 * person's range over their takes and styles, and each fitted value their median.
 *
 * The head is fitted in three steps: its gains with a steady vigour, the vigour at those gains, then the gains again
 * at that vigour, because a head whose vigour rises and falls reads less in a window's median than a steady one.
 */
export function fitTalk(takes: readonly TalkTake[]): Pick<TalkFit, 'bands' | 'fit' | 'headUnit'> {
  const at = (quantity: TalkQuantity, share: number) => percentile(takes.flatMap(take => take.values[quantity] ?? []), share)
  const gainsAt = (unit: TalkFit['headUnit']) => Object.fromEntries(TALK_HEAD_AXES.map(axis => [axis, headGains(at(HEAD_QUANTITY[axis].mid, 0.5), at(HEAD_QUANTITY[axis].fast, 0.5), unit)])) as HeadGains
  const steady = gainsAt(headUnitReading({ spread: 0, seconds: 1 }))
  const fitted = headVigour(steady, at('headVigourVariety', 0.5), at('headVigourCarry', 0.5))
  const vigour = { spread: stored(fitted.spread), seconds: stored(fitted.seconds) }
  const headUnit = headUnitReading(vigour)
  const gains = gainsAt(headUnit)
  const varietyAt = (spread: number) => meanOf(readings(steady, { ...vigour, spread }).map(reading => reading.variety))
  const carryAt = (seconds: number) => meanOf(readings(steady, { ...vigour, seconds }).map(reading => reading.carry))
  return {
    bands: Object.fromEntries(TALK_QUANTITIES.map(quantity => [quantity, { p5: at(quantity, 0.05), p50: at(quantity, 0.5), p95: at(quantity, 0.95) }])) as TalkFit['bands'],
    fit: {
      head: Object.fromEntries(TALK_HEAD_AXES.map((axis) => {
        const beside = (band: 'mid' | 'fast') => {
          const quantity = HEAD_QUANTITY[axis][band]
          return { value: stored(gains[axis][band]), p5: stored(gains[axis][band] * at(quantity, 0.05) / at(quantity, 0.5)), p95: stored(gains[axis][band] * at(quantity, 0.95) / at(quantity, 0.5)) }
        }
        return [axis, { mid: beside('mid'), fast: beside('fast') }]
      })) as TalkFit['fit']['head'],
      headVigour: {
        spread: { value: vigour.spread, p5: stored(solve(varietyAt, at('headVigourVariety', 0.05), VIGOUR_FIT.spread)), p95: stored(solve(varietyAt, at('headVigourVariety', 0.95), VIGOUR_FIT.spread)) },
        seconds: { value: vigour.seconds, p5: stored(solve(carryAt, at('headVigourCarry', 0.05), VIGOUR_FIT.seconds)), p95: stored(solve(carryAt, at('headVigourCarry', 0.95), VIGOUR_FIT.seconds)) },
      },
      hands: { together: { value: stored(1 - at('handsAlone', 0.5)), p5: stored(1 - at('handsAlone', 0.95)), p95: stored(1 - at('handsAlone', 0.05)) } },
    },
    headUnit,
  }
}

/** Reads every talk take of the manifest that has a voice, inside the stretches of talk of that voice. */
export async function fitTalkFromCapture(directory: string, manifest: ReferenceManifest, signal: AbortSignal): Promise<Pick<TalkFit, 'takes' | 'bands' | 'fit' | 'headUnit'>> {
  const takes: TalkTake[] = []
  for (const clip of talkTakes(manifest)) {
    signal.throwIfAborted()
    const input = parseTrace(await ingestClip(directory, clip))
    const reading = readTalk(input, await takeVoiceLevel(directory, clip, input.trace.frames))
    if (!reading.values)
      throw new Error(`${takeName(clip)} has no stretch of talk to read`)
    const { values } = reading
    takes.push({ clip: takeName(clip), seconds: reading.seconds, values: Object.fromEntries(TALK_QUANTITIES.map(quantity => [quantity, Number.isFinite(values[quantity]) ? values[quantity] : null])) as TalkTake['values'] })
  }
  if (!takes.length)
    throw new Error('the manifest lists no talk take with a voice')
  return { takes, ...fitTalk(takes) }
}

export const TALK_SOURCE = { loudLevel: VOICE_LOUD_LEVEL }

export const TALK_FIT_FILE = new URL('../../../fixtures/motion3d/talk-v1.json', import.meta.url)

export function readTalkFit(file: URL | string = TALK_FIT_FILE): TalkFit {
  return v.parse(talkFitSchema, JSON.parse(readFileSync(file, 'utf8')))
}
