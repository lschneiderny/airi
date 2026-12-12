import type { TalkForm, TalkTrunkFit } from '@proj-airi/motion-driver-humanoid/performance'

import type { ReferenceClip, ReferenceManifest } from '../reference/manifest'
import type { SpeakerTake } from './capture'
import type { TalkQuantity, TalkReading } from './reading'

import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { BODY_TICK, TALK_FORM, TALK_HEAD_AXES, TALK_TRUNK_AXIS_BANDS, TalkHead, TalkTrunk } from '@proj-airi/motion-driver-humanoid/performance'
import { HZ } from '@proj-airi/qa-tools/t2-3d/metrics/math'
import { parseTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import * as v from 'valibot'

import { percentile } from '../gate/bands'
import { ingestClip } from '../reference/ingest'
import { ingestSpeakerTake, SPEAKERS, speakerTakeName, speakerTakes, takeName, takeVoiceLevel, talkTakes, VOICE_LOUD_LEVEL, voiceLevel } from './capture'
import { angularSpeed, bandDeviation, linkedMotion, readTalk, smoothed, TALK_BANDS, TALK_QUANTITIES, talkWindows, vigour, vigourTogether } from './reading'

const RAD = 180 / Math.PI
type Axis = typeof TALK_HEAD_AXES[number]
type Band = keyof typeof TALK_BANDS
const HEAD_BANDS = ['mid', 'fast'] as const
const TRUNK_BANDS = ['slow', 'mid', 'fast'] as const
/** The seeds and the seconds of the motion the fit reads to learn what one degree of gain reads. */
const UNIT = { seeds: [1, 2, 3, 4], seconds: 600 } as const
/** The ranges the vigour's two values are searched in, and how finely. */
const VIGOUR_FIT = { spread: [0, 2], seconds: [0.25, 8], steps: 8, rounds: 2 } as const
/** A speaker has a value of their own for a quantity from this many takes that give it. */
const SPEAKER_TAKES = 3
/** The reading each gain of the head's motion is fitted to. */
const HEAD_QUANTITY = {
  turn: { mid: 'headTurnMid', fast: 'headTurnFast' },
  nod: { mid: 'headNodMid', fast: 'headNodFast' },
  tilt: { mid: 'headTiltMid', fast: 'headTiltFast' },
} as const satisfies Record<Axis, Record<typeof HEAD_BANDS[number], TalkQuantity>>
/** The reading each gain of the chest's and the hips' motion is fitted to, and the reading of their link. */
const TRUNK_QUANTITY = {
  trunk: {
    turn: { mid: 'trunkTurnMid', fast: 'trunkTurnFast' },
    nod: { slow: 'trunkNodSlow', mid: 'trunkNodMid', fast: 'trunkNodFast' },
    tilt: { slow: 'trunkTiltSlow', mid: 'trunkTiltMid', fast: 'trunkTiltFast' },
  },
  hips: {
    turn: { mid: 'hipsTurnMid', fast: 'hipsTurnFast' },
    nod: { slow: 'hipsNodSlow', mid: 'hipsNodMid', fast: 'hipsNodFast' },
    tilt: { slow: 'hipsTiltSlow', mid: 'hipsTiltMid', fast: 'hipsTiltFast' },
  },
} as const satisfies Record<'trunk' | 'hips', Record<Axis, Partial<Record<Band, TalkQuantity>>>>
const LINK_QUANTITY = { turn: 'hipsTrunkTurn', nod: 'hipsTrunkNod', tilt: 'hipsTrunkTilt' } as const satisfies Record<Axis, TalkQuantity>
const TRUNK_LINKS = ['lower', 'mid', 'upper'] as const
/** The reading of the share of the chest's motion each link of the trunk carries, on each axis. */
const SPLIT_QUANTITY = {
  turn: { lower: 'trunkLowerTurn', mid: 'trunkMidTurn', upper: 'trunkUpperTurn' },
  nod: { lower: 'trunkLowerNod', mid: 'trunkMidNod', upper: 'trunkUpperNod' },
  tilt: { lower: 'trunkLowerTilt', mid: 'trunkMidTilt', upper: 'trunkUpperTilt' },
} as const satisfies Record<Axis, Record<typeof TRUNK_LINKS[number], TalkQuantity>>

const finite = v.pipe(v.number(), v.finite())
const spread = v.strictObject({ value: finite, p5: finite, p95: finite })
const range = { p5: finite, p50: finite, p95: finite }
const each = <const K extends string, S extends v.GenericSchema>(keys: readonly K[], schema: S) => v.strictObject(Object.fromEntries(keys.map(key => [key, schema])) as Record<K, S>)
const trunkGains = v.strictObject({
  turn: each(TALK_TRUNK_AXIS_BANDS.turn, spread),
  nod: each(TALK_TRUNK_AXIS_BANDS.nod, spread),
  tilt: each(TALK_TRUNK_AXIS_BANDS.tilt, spread),
})
/**
 * One take: derived statistics only, never its frames. `seconds` is the talk that was read, and `values` holds the
 * quantities in the file's `quantities` order, each to six significant digits. A value is null when the take has too
 * few strokes or swings to give it, and that take has no vote on it.
 */
const rowFields = { clip: v.string(), seconds: finite, values: v.pipe(v.array(v.nullable(finite)), v.length(TALK_QUANTITIES.length)) }
const talkFitSchema = v.strictObject({
  kind: v.literal('talk-fit'),
  version: v.literal(2),
  source: v.strictObject({
    manifestSha256: v.string(),
    datasets: v.array(v.strictObject({ id: v.string(), licence: v.string(), url: v.string() })),
    /** The loud level each take's recorded voice was scaled to before the app's lip-sync read it. */
    loudLevel: finite,
  }),
  quantities: v.pipe(v.array(v.string()), v.check(names => names.join() === TALK_QUANTITIES.join(), 'the quantities are not the reading\'s, in its order')),
  takes: v.strictObject({
    /** The takes of the set with many speakers, each speaker a number. */
    speakers: v.array(v.strictObject({ ...rowFields, speaker: v.pipe(v.number(), v.integer()) })),
    /** The takes of the one performer whose range the first fit was. */
    performer: v.array(v.strictObject(rowFields)),
  }),
  /**
   * What `talk-form` judges a talk run against, for each quantity. `over` says whose: `speakers` is the 5th, 50th and
   * 95th percentile over every take of every speaker, each speaker with the same number of takes, because a run is
   * one take; `performer` is the one performer's range over their takes, used where fewer than half of the speakers
   * give the quantity. `speakers` is the range over the speakers of each one's median, which the generators are
   * fitted to. `performer` is the one performer's range whichever is judged, and `rank` the share of the speakers
   * whose median lies under that performer's.
   */
  bands: each(TALK_QUANTITIES, v.strictObject({
    over: v.picklist(['speakers', 'performer']),
    ...range,
    speakers: v.nullable(v.strictObject(range)),
    performer: v.strictObject({ ...range, rank: v.nullable(finite) }),
  })),
  /**
   * The values the generators use, each beside the 5th and 95th percentile over the speakers in the same unit.
   *
   * - `head`: the gain in degrees of the talking head's motion in each band of each axis. The gains of an axis are
   *   those with which the motion alone reads the median over the speakers in every band, by `headUnit`. Their `p5`
   *   and `p95` are the gain times the speakers' 5th and 95th percentile over their median.
   * - `headVigour`: the spread and the seconds of the vigour, with which the head's motion alone reads the speakers'
   *   median `headVigourVariety` and `headVigourCarry`. Each one's `p5` and `p95` is the value that reads the
   *   speakers' 5th and 95th percentile with the other held, inside the range the fit searches.
   * - `hands.together`: the share of strokes the other hand makes too, one less the speakers' median `handsAlone`.
   * - `trunk` and `hips`: the gains of the talking trunk's motion (`TalkTrunk`) for the chest and the hips, as `head`
   *   is the head's, by `trunkUnit`.
   * - `hipsTrunk`: the share of the chest's motion that is the hips' own on each axis, the speakers' median
   *   correlation of the two.
   * - `trunkSplit`: the share of the chest's motion the lower, mid and upper trunk carry on each axis: the speakers'
   *   median of each link's share, scaled so the three add to one, the upper link taking what the two below leave.
   *   Its `p5` and `p95` are the speakers' 5th and 95th percentile of that link's share, not scaled.
   */
  fit: v.strictObject({
    head: each(TALK_HEAD_AXES, each(HEAD_BANDS, spread)),
    headVigour: v.strictObject({ spread, seconds: spread }),
    hands: v.strictObject({ together: spread }),
    trunk: trunkGains,
    hips: trunkGains,
    hipsTrunk: each(TALK_HEAD_AXES, spread),
    trunkSplit: each(TALK_HEAD_AXES, each(TRUNK_LINKS, spread)),
  }),
  /**
   * What the talking head's motion reads in each band at a gain of one degree in one band alone, at the fitted
   * vigour. A band's motion also reads in the other bands, because the reading's filters have soft edges.
   * `trunkUnit` is the same for the talking trunk's three bands.
   */
  headUnit: each(HEAD_BANDS, each(HEAD_BANDS, finite)),
  trunkUnit: each(TRUNK_BANDS, each(TRUNK_BANDS, finite)),
})
export type TalkFit = v.InferOutput<typeof talkFitSchema>
export type TalkTake = TalkFit['takes']['performer'][number]
export type TalkSpeakerTake = TalkFit['takes']['speakers'][number]

/** Fitted values are stored to a thousandth, so a generator's copy is exact. */
const stored = (value: number) => Math.round(value * 1000) / 1000 + 0
/** A take's value as a fixture holds it. */
const kept = (value: number) => Number.isFinite(value) ? Number(value.toPrecision(6)) : null

type Gains<B extends string> = Record<Axis, Record<B, number>>
interface HeadVigour { spread: number, seconds: number }
interface Motion<B extends string> {
  /** Degrees root mean square in each band of each axis. */
  readonly bands: Gains<B>
  /** `vigour` of `readTalk`, of the part's speed. */
  readonly variety: number
  readonly carry: number
}

/** Yaw, pitch and roll in degrees over `seconds`, one row each, read as `readTalk` reads a part. */
function readMotion<const B extends Band>(series: readonly (readonly number[])[], bands: readonly B[], seconds: number) {
  const span = { from: 0, to: seconds * HZ }
  const windows = talkWindows(span)
  const smooth = series.map(smoothed)
  const speed = angularSpeed(smooth)
  return {
    smooth,
    speed,
    span,
    windows,
    motion: {
      bands: Object.fromEntries(TALK_HEAD_AXES.map((axis, a) => [axis, Object.fromEntries(bands.map(band => [band, bandDeviation(smooth[a], TALK_BANDS[band], windows)]))])) as Gains<B>,
      ...vigour(speed, [span]),
    } satisfies Motion<B>,
  }
}

/** The talking head's and trunk's values over `seconds`, in degrees, at the lab's frame rate. */
function play(head: TalkHead, trunk: TalkTrunk | null, seconds: number) {
  const series = { head: TALK_HEAD_AXES.map((): number[] => []), chest: TALK_HEAD_AXES.map((): number[] => []), hips: TALK_HEAD_AXES.map((): number[] => []) }
  const ticks = Math.round(1 / HZ / BODY_TICK)
  for (let frame = 0; frame < seconds * HZ; frame++) {
    for (let tick = 0; tick < ticks; tick++) {
      head.advance(BODY_TICK)
      trunk?.advance(BODY_TICK, head.level)
    }
    TALK_HEAD_AXES.forEach((_, axis) => {
      series.head[axis].push(head.value[axis] * RAD)
      series.chest[axis].push((trunk?.chest[axis] ?? 0) * RAD)
      series.hips[axis].push((trunk?.hips[axis] ?? 0) * RAD)
    })
  }
  return series
}

/**
 * What a talking head's motion reads over `seconds`, read as `readTalk` reads a head: smoothed, split by rate, the
 * median deviation over the windows, and the vigour of its speed.
 */
export function readTalkHead(head: TalkHead, seconds: number): Motion<typeof HEAD_BANDS[number]> {
  return readMotion(play(head, null, seconds).head, HEAD_BANDS, seconds).motion
}

/**
 * What a talking trunk's motion reads over `seconds` beside the head whose vigour it moves by, read as `readTalk`
 * reads a chest and hips: each one's bands, the chest's vigour, how far the head's and the chest's vigour go together
 * (`headTrunkVigour`), and how far the chest's motion is the hips' on each axis (`hipsTrunkTurn`, `hipsTrunkNod`,
 * `hipsTrunkTilt`).
 */
export function readTalkTrunk(head: TalkHead, trunk: TalkTrunk, seconds: number) {
  const series = play(head, trunk, seconds)
  const [above, chest, hips] = [readMotion(series.head, HEAD_BANDS, seconds), readMotion(series.chest, TRUNK_BANDS, seconds), readMotion(series.hips, TRUNK_BANDS, seconds)]
  return {
    chest: chest.motion,
    hips: hips.motion,
    headTrunkVigour: vigourTogether(above.speed, chest.speed, [chest.span]),
    link: Object.fromEntries(TALK_HEAD_AXES.map((axis, a) => [axis, linkedMotion(hips.smooth[a], chest.smooth[a], TALK_BANDS[TALK_TRUNK_AXIS_BANDS[axis][0]][0], chest.windows)])) as Record<Axis, number>,
  }
}

const meanOf = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length
const headReadings = (gains: Gains<'mid' | 'fast'>, vigour: HeadVigour, form: TalkForm) => UNIT.seeds.map(seed => readTalkHead(new TalkHead(seed, gains, vigour, form), UNIT.seconds))
const QUIET_HEAD = { turn: { mid: 0, fast: 0 }, nod: { mid: 0, fast: 0 }, tilt: { mid: 0, fast: 0 } } as const

/**
 * What the talking head's motion reads at a gain of one degree in one band alone, with the given vigour: the mean
 * over the three axes of `UNIT.seeds`, each axis a draw of its own of the same form.
 */
export function headUnitReading(vigour: HeadVigour, form: TalkForm = TALK_FORM): TalkFit['headUnit'] {
  const alone = (band: 'mid' | 'fast') => {
    const gains = { mid: band === 'mid' ? 1 : 0, fast: band === 'fast' ? 1 : 0 }
    const axes = headReadings({ turn: gains, nod: gains, tilt: gains }, vigour, form).flatMap(reading => Object.values(reading.bands))
    return { mid: meanOf(axes.map(axis => axis.mid)), fast: meanOf(axes.map(axis => axis.fast)) }
  }
  return { mid: alone('mid'), fast: alone('fast') }
}

/** The same for the talking trunk: the hips' three axes with a gain of one degree in one band alone, at the head's vigour. */
export function trunkUnitReading(vigour: HeadVigour, form: TalkForm = TALK_FORM): TalkFit['trunkUnit'] {
  const alone = (band: Band) => {
    const gains = Object.fromEntries(TRUNK_BANDS.map(own => [own, own === band ? 1 : 0]))
    const axes = UNIT.seeds.flatMap((seed) => {
      const trunk = new TalkTrunk(seed, { chest: QUIET_HEAD, hips: { turn: gains, nod: gains, tilt: gains }, link: { turn: 0, nod: 0, tilt: 0 } }, form)
      return Object.values(readTalkTrunk(new TalkHead(seed, QUIET_HEAD, vigour, form), trunk, UNIT.seconds).hips.bands)
    })
    return Object.fromEntries(TRUNK_BANDS.map(read => [read, meanOf(axes.map(axis => axis[read]))])) as Record<Band, number>
  }
  return Object.fromEntries(TRUNK_BANDS.map(band => [band, alone(band)])) as TalkFit['trunkUnit']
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
function headVigour(gains: Gains<'mid' | 'fast'>, variety: number, carry: number, form: TalkForm): HeadVigour {
  const fitted: HeadVigour = { spread: 0, seconds: VIGOUR_FIT.seconds[0] }
  for (let round = 0; round < VIGOUR_FIT.rounds; round++) {
    fitted.spread = solve(spread => meanOf(headReadings(gains, { ...fitted, spread }, form).map(reading => reading.variety)), variety, VIGOUR_FIT.spread)
    fitted.seconds = solve(seconds => meanOf(headReadings(gains, { ...fitted, seconds }, form).map(reading => reading.carry)), carry, VIGOUR_FIT.seconds)
  }
  return fitted
}

/**
 * The gains with which a motion reads `targets` degrees in `bands`. The bands' oscillators are independent, so their
 * squared readings add: the squared gains solve as many sums as there are bands. A gain whose square solves under
 * zero is zero.
 */
function bandGains<B extends string>(bands: readonly B[], targets: Record<B, number>, unit: Record<B, Record<B, number>>): Record<B, number> {
  const rows = bands.map(read => [...bands.map(from => unit[from][read] ** 2), targets[read] ** 2])
  for (let pivot = 0; pivot < bands.length; pivot++) {
    for (let row = 0; row < bands.length; row++) {
      if (row === pivot)
        continue
      const factor = rows[row][pivot] / rows[pivot][pivot]
      for (let column = pivot; column <= bands.length; column++)
        rows[row][column] -= factor * rows[pivot][column]
    }
  }
  return Object.fromEntries(bands.map((band, b) => [band, Math.sqrt(Math.max(0, rows[b][bands.length] / rows[b][b]))])) as Record<B, number>
}

/**
 * The bands and the fit. Each speaker has one vote on a fitted value, the median over their takes, and each fitted
 * value is the median over the speakers. A band is over every take of every speaker, because a run is judged as one
 * take is read.
 *
 * The head is fitted in three steps: its gains with a steady vigour, the vigour at those gains, then the gains again
 * at that vigour, because a head whose vigour rises and falls reads less in a window's median than a steady one. The
 * trunk's gains are fitted at the head's vigour, which it moves by.
 */
export function fitTalk(takes: TalkFit['takes'], form: TalkForm = TALK_FORM): Pick<TalkFit, 'bands' | 'fit' | 'headUnit' | 'trunkUnit'> {
  if (!takes.speakers.length || !takes.performer.length)
    throw new Error('the fit needs takes of the speakers and of the one performer')
  const column = (rows: readonly TalkTake[], quantity: TalkQuantity) => rows.flatMap(row => row.values[TALK_QUANTITIES.indexOf(quantity)] ?? [])
  const speakers = [...new Set(takes.speakers.map(take => take.speaker))].map(speaker => takes.speakers.filter(take => take.speaker === speaker))
  const medians = (quantity: TalkQuantity) => speakers.flatMap((own) => {
    const values = column(own, quantity)
    return values.length >= SPEAKER_TAKES ? [percentile(values, 0.5)] : []
  })
  const rangeOf = (values: readonly number[]) => ({ p5: percentile(values, 0.05), p50: percentile(values, 0.5), p95: percentile(values, 0.95) })
  const bands = Object.fromEntries(TALK_QUANTITIES.map((quantity) => {
    const [own, one] = [medians(quantity), column(takes.performer, quantity)]
    const over = own.length * 2 >= speakers.length ? 'speakers' : 'performer'
    const performer = rangeOf(one)
    return [quantity, {
      over,
      ...(over === 'speakers' ? rangeOf(column(takes.speakers, quantity)) : performer),
      speakers: over === 'speakers' ? rangeOf(own) : null,
      performer: { ...performer, rank: over === 'speakers' ? own.filter(value => value < performer.p50).length / own.length : null },
    }]
  })) as TalkFit['bands']
  /** What a generator is fitted to: the percentile over the speakers, or over the one performer's takes without them. */
  const at = (quantity: TalkQuantity, share: 0.05 | 0.5 | 0.95) => (bands[quantity].speakers ?? bands[quantity].performer)[share === 0.05 ? 'p5' : share === 0.5 ? 'p50' : 'p95']
  const beside = (gain: number, quantity: TalkQuantity) => ({ value: stored(gain), p5: stored(gain * at(quantity, 0.05) / at(quantity, 0.5)), p95: stored(gain * at(quantity, 0.95) / at(quantity, 0.5)) })

  const headGainsAt = (unit: TalkFit['headUnit']) => Object.fromEntries(TALK_HEAD_AXES.map(axis => [axis, bandGains(HEAD_BANDS, { mid: at(HEAD_QUANTITY[axis].mid, 0.5), fast: at(HEAD_QUANTITY[axis].fast, 0.5) }, unit)])) as Gains<'mid' | 'fast'>
  const steady = headGainsAt(headUnitReading({ spread: 0, seconds: 1 }, form))
  const fitted = headVigour(steady, at('headVigourVariety', 0.5), at('headVigourCarry', 0.5), form)
  const vigour = { spread: stored(fitted.spread), seconds: stored(fitted.seconds) }
  const headUnit = headUnitReading(vigour, form)
  const headGains = headGainsAt(headUnit)
  const varietyAt = (spread: number) => meanOf(headReadings(steady, { ...vigour, spread }, form).map(reading => reading.variety))
  const carryAt = (seconds: number) => meanOf(headReadings(steady, { ...vigour, seconds }, form).map(reading => reading.carry))

  const trunkUnit = trunkUnitReading(vigour, form)
  const trunkGains = (part: 'trunk' | 'hips') => Object.fromEntries(TALK_HEAD_AXES.map((axis) => {
    const quantities: Partial<Record<Band, TalkQuantity>> = TRUNK_QUANTITY[part][axis]
    const axisBands: readonly Band[] = TALK_TRUNK_AXIS_BANDS[axis]
    const gains = bandGains(axisBands, Object.fromEntries(axisBands.map(band => [band, at(quantities[band]!, 0.5)])) as Record<Band, number>, trunkUnit)
    return [axis, Object.fromEntries(axisBands.map(band => [band, beside(gains[band], quantities[band]!)]))]
  })) as TalkFit['fit']['trunk']
  return {
    bands,
    fit: {
      head: Object.fromEntries(TALK_HEAD_AXES.map(axis => [axis, { mid: beside(headGains[axis].mid, HEAD_QUANTITY[axis].mid), fast: beside(headGains[axis].fast, HEAD_QUANTITY[axis].fast) }])) as TalkFit['fit']['head'],
      headVigour: {
        spread: { value: vigour.spread, p5: stored(solve(varietyAt, at('headVigourVariety', 0.05), VIGOUR_FIT.spread)), p95: stored(solve(varietyAt, at('headVigourVariety', 0.95), VIGOUR_FIT.spread)) },
        seconds: { value: vigour.seconds, p5: stored(solve(carryAt, at('headVigourCarry', 0.05), VIGOUR_FIT.seconds)), p95: stored(solve(carryAt, at('headVigourCarry', 0.95), VIGOUR_FIT.seconds)) },
      },
      hands: { together: { value: stored(1 - at('handsAlone', 0.5)), p5: stored(1 - at('handsAlone', 0.95)), p95: stored(1 - at('handsAlone', 0.05)) } },
      trunk: trunkGains('trunk'),
      hips: trunkGains('hips'),
      hipsTrunk: Object.fromEntries(TALK_HEAD_AXES.map((axis) => {
        const share = (percentile: 0.05 | 0.5 | 0.95) => stored(at(LINK_QUANTITY[axis], percentile))
        return [axis, { value: share(0.5), p5: share(0.05), p95: share(0.95) }]
      })) as TalkFit['fit']['hipsTrunk'],
      trunkSplit: Object.fromEntries(TALK_HEAD_AXES.map((axis) => {
        const quantities = SPLIT_QUANTITY[axis]
        const whole = TRUNK_LINKS.reduce((sum, link) => sum + at(quantities[link], 0.5), 0)
        const [lower, mid] = [stored(at(quantities.lower, 0.5) / whole), stored(at(quantities.mid, 0.5) / whole)]
        const values = { lower, mid, upper: stored(1 - lower - mid) }
        return [axis, Object.fromEntries(TRUNK_LINKS.map(link => [link, { value: values[link], p5: stored(at(quantities[link], 0.05)), p95: stored(at(quantities[link], 0.95)) }]))]
      })) as TalkFit['fit']['trunkSplit'],
    },
    headUnit,
    trunkUnit,
  }
}

/** The split of the talking chest over the lower, mid and upper trunk as the generator takes it (`TALK_TRUNK_SPLIT`). */
export function trunkSplitOf(fit: TalkFit['fit']): Record<Axis, readonly [number, number, number]> {
  return Object.fromEntries(TALK_HEAD_AXES.map(axis => [axis, [fit.trunkSplit[axis].lower.value, fit.trunkSplit[axis].mid.value, fit.trunkSplit[axis].upper.value] as const])) as Record<Axis, readonly [number, number, number]>
}

/** The talking trunk's fit as the generator takes it, from a fit file's values. */
export function trunkFitOf(fit: TalkFit['fit']): TalkTrunkFit {
  const gains = (part: TalkFit['fit']['trunk']) => Object.fromEntries(TALK_HEAD_AXES.map(axis => [axis, Object.fromEntries(Object.entries(part[axis]).map(([band, { value }]) => [band, value]))])) as TalkTrunkFit['chest']
  return { chest: gains(fit.trunk), hips: gains(fit.hips), link: { turn: fit.hipsTrunk.turn.value, nod: fit.hipsTrunk.nod.value, tilt: fit.hipsTrunk.tilt.value } }
}

/**
 * A take's row. With `readings`, a folder, the row is kept there under the take's name and read from there when it
 * is: a full read of the capture takes more than an hour, and the folder lets a fit go on where it stopped. Empty the
 * folder when the reading changes.
 */
async function takeRow<const T extends { clip: string }>(base: T, readings: string | undefined, read: () => Promise<TalkReading>): Promise<T & { seconds: number, values: (number | null)[] }> {
  const file = readings ? join(readings, `${base.clip}.json`) : undefined
  if (file && existsSync(file))
    return { ...base, ...v.parse(v.strictObject({ seconds: rowFields.seconds, values: rowFields.values }), JSON.parse(await readFile(file, 'utf8'))) }
  const reading = await read()
  const { values } = reading
  if (!values)
    throw new Error(`${base.clip} has no stretch of talk to read`)
  const row = { seconds: kept(reading.seconds) ?? 0, values: TALK_QUANTITIES.map(quantity => kept(values[quantity])) }
  if (file)
    await writeFile(file, JSON.stringify(row))
  return { ...base, ...row }
}

/** The one performer's take as a fixture row, read inside the stretches of talk of its recorded voice. */
export function readPerformerTake(directory: string, clip: ReferenceClip, readings?: string): Promise<TalkTake> {
  return takeRow({ clip: takeName(clip) }, readings, async () => {
    const input = parseTrace(await ingestClip(directory, clip))
    return readTalk(input, await takeVoiceLevel(directory, clip, input.trace.frames))
  })
}

/** A speaker's take as a fixture row, read the same way. */
export function readSpeakerTake(directory: string, take: SpeakerTake, readings?: string): Promise<TalkSpeakerTake> {
  return takeRow({ clip: speakerTakeName(take), speaker: take.speaker }, readings, async () => {
    const input = parseTrace(await ingestSpeakerTake(directory, take))
    return readTalk(input, await voiceLevel(join(directory, take.voice), input.trace.frames))
  })
}

/**
 * Reads every talk take of the manifest that has a voice, and every take of `SPEAKERS` the reference directory
 * holds, inside the stretches of talk of each one's recorded voice.
 */
export async function fitTalkFromCapture(directory: string, manifest: ReferenceManifest, signal: AbortSignal, readings?: string): Promise<Pick<TalkFit, 'takes' | 'bands' | 'fit' | 'headUnit' | 'trunkUnit'>> {
  if (readings)
    await mkdir(readings, { recursive: true })
  const takes: TalkFit['takes'] = { speakers: [], performer: [] }
  for (const clip of talkTakes(manifest)) {
    signal.throwIfAborted()
    takes.performer.push(await readPerformerTake(directory, clip, readings))
  }
  for (let speaker = 1; speaker <= SPEAKERS.count; speaker++) {
    for (const take of await speakerTakes(directory, speaker)) {
      signal.throwIfAborted()
      takes.speakers.push(await readSpeakerTake(directory, take, readings))
    }
  }
  return { takes, ...fitTalk(takes) }
}

export const TALK_SOURCE = { loudLevel: VOICE_LOUD_LEVEL }

export const TALK_FIT_FILE = new URL('../../../fixtures/motion3d/talk-v2.json', import.meta.url)

export function readTalkFit(file: URL | string = TALK_FIT_FILE): TalkFit {
  return v.parse(talkFitSchema, JSON.parse(readFileSync(file, 'utf8')))
}

/** A fit file's text: each take on one line. */
export function formatTalkFit(file: TalkFit): string {
  const rows = (takes: readonly object[]) => `[\n${takes.map(take => `      ${JSON.stringify(take)}`).join(',\n')}\n    ]`
  const text = JSON.stringify({ ...file, takes: { speakers: '@speakers', performer: '@performer' } }, null, 2)
  return `${text.replace('"@speakers"', () => rows(file.takes.speakers)).replace('"@performer"', () => rows(file.takes.performer))}\n`
}
