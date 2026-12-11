import type { StandKey, StandReading } from './read'
import type { StandSourceReadings } from './sources'

import { readFileSync } from 'node:fs'

import * as v from 'valibot'

import { percentile } from '../gate/bands'
import { STAND_KEYS, standLegs, standMeasure } from './read'
import { STAND_SOURCE_IDS, STAND_SOURCES } from './sources'

const finite = v.pipe(v.number(), v.finite())
const spread = v.strictObject({ value: finite, p5: finite, p95: finite })
const band = v.nullable(v.strictObject({ p5: finite, p50: finite, p95: finite, takes: finite }))
const sourceId = v.picklist(STAND_SOURCE_IDS)
const bySource = <T extends v.GenericSchema>(schema: T) => v.strictObject(Object.fromEntries(STAND_SOURCE_IDS.map(id => [id, schema])) as Record<typeof STAND_SOURCE_IDS[number], T>)
const standFitSchema = v.strictObject({
  kind: v.literal('stand-fit'),
  version: v.literal(1),
  source: v.strictObject({
    manifestSha256: v.string(),
    /** Each capture source with its licence, how many of its takes hold a planted stand, and those stands' seconds. */
    datasets: v.array(v.strictObject({ id: sourceId, dataset: v.string(), licence: v.string(), url: v.string(), trust: v.string(), takes: finite, read: finite, seconds: finite })),
  }),
  /** Every reading's spread over each source's takes: derived statistics only, never a take's frames. */
  bands: bySource(v.record(v.string(), band)),
  /** How the weight stays and shifts, over each source's stays together. A cut stay or leg counts at the length seen. */
  weight: bySource(v.nullable(v.strictObject({
    stays: finite,
    stay: v.strictObject({ p10: finite, p50: finite, p90: finite, longest: finite }),
    legs: finite,
    leg: v.strictObject({ p10: finite, p50: finite, p90: finite, longest: finite }),
    crossings: finite,
    crossing: v.strictObject({ p10: finite, p50: finite, p90: finite }),
  }))),
  /** What the generators hold, each with the source it is fitted to and its spread there. */
  fit: v.strictObject({
    /**
     * How long the weight is on one leg between two shifts, a log-normal fitted to the relaxed actor's legs. `median`
     * is the most likely one where a leg the end of its stretch cuts is counted as lasting at least that long.
     * `sigma` is the deviation at which the log-normal's mean is `mean`, her planted time for each shift less the
     * shift's own time: the deviation that is most likely with that median is wider (`likelySigma`), because a few
     * legs of a second or two stretch it, and its long legs make her shift less often than she does. `shortest` is the
     * legs' 10th percentile and `longest` the longest seen: a leg is drawn between them.
     */
    leg: v.strictObject({ source: sourceId, median: finite, sigma: finite, mean: finite, likelySigma: finite, shortest: finite, longest: finite, legs: finite, cut: finite }),
    /** How long a shift takes between the two parked thresholds, seconds: the relaxed actor's shifts together, and her takes' medians. */
    crossing: v.strictObject({ source: sourceId, seconds: spread, crossings: finite }),
    /**
     * How far the pelvis parks, half ankle spacings, where 1 is over the ankle: the offsets of the people's stays that
     * last `least` seconds or more, which is the relaxed actor's median leg. `value` is their median, and `p5` and `p95`
     * are of each person's own median. `own` is how one person's stays differ from each other: each stay's offset over
     * that person's median, among the people with two such stays or more. A stay's depth is drawn from it, since one
     * character stands as one person does, not as fifty do.
     */
    offset: v.strictObject({ source: sourceId, least: finite, stays: finite, people: finite, value: finite, p5: finite, p95: finite, own: v.strictObject({ stays: finite, people: finite, p5: finite, p25: finite, p50: finite, p75: finite, p95: finite }) }),
    /**
     * How far from the middle of the feet the pelvis parks, leg lengths: the relaxed actor's takes, who stands wider
     * than the people do and so parks furthest. The pelvis channel's sideways bound leaves that far free.
     */
    pelvis: v.strictObject({ source: sourceId, parked: spread }),
    /**
     * The trunk's answer to the weight, degrees for each half ankle spacing the pelvis is toward the left foot, link by
     * link as the lab solver reads the performer's channels: the hips and the lower trunk against the world, the mid and
     * upper links each against the link below, `chestYaw` the yaw of those two together, and how much higher the left
     * clavicle is raised than the right.
     */
    answer: v.strictObject({ source: sourceId, hipsYaw: spread, hipsRoll: spread, lowerRoll: spread, midRoll: spread, upperRoll: spread, chestYaw: spread, clavicleLift: spread }),
    /**
     * The lower trunk's pitch slower than the slow band's edge, the performer's channel, degrees root mean square in a
     * window. One take, so no spread.
     */
    lean: v.strictObject({ source: sourceId, slowDegrees: finite, takes: finite }),
  }),
})
export type StandFit = v.InferOutput<typeof standFitSchema>

/** Stored values keep four significant digits, so a generator's copy is exact. */
const stored = (value: number) => Number(value.toPrecision(4)) + 0

function spreadOf(values: readonly number[], value = percentile(values, 0.5)): { value: number, p5: number, p95: number } {
  return { value: stored(value), p5: stored(percentile(values, 0.05)), p95: stored(percentile(values, 0.95)) }
}

/** The standard normal's upper tail, by the complementary error function of Abramowitz and Stegun 7.1.26 (error under 2e-7). */
function upperTail(z: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2)
  const erfc = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-z * z / 2)
  return z >= 0 ? erfc / 2 : 1 - erfc / 2
}

/**
 * The log-normal that makes the durations most likely, where a cut one is only known to have lasted at least its
 * length. A search that halves its step from the plain mean and deviation of the logarithms, which it returns when no
 * duration is cut.
 */
export function fitLogNormal(durations: readonly { readonly seconds: number, readonly cut: boolean }[]): { median: number, sigma: number } {
  const logs = durations.map(duration => Math.log(duration.seconds))
  let mu = logs.reduce((sum, log) => sum + log, 0) / logs.length
  let sigma = Math.sqrt(logs.reduce((sum, log) => sum + (log - mu) ** 2, 0) / logs.length)
  const likelihood = (m: number, s: number) => durations.reduce((sum, duration, k) => {
    const z = (logs[k] - m) / s
    return sum + (duration.cut ? Math.log(Math.max(1e-300, upperTail(z))) : -Math.log(s) - z * z / 2)
  }, 0)
  let best = likelihood(mu, sigma)
  for (let step = 0.5; step > 1e-6; step /= 2) {
    let moved = true
    while (moved) {
      moved = false
      for (const [dm, ds] of [[step, 0], [-step, 0], [0, step], [0, -step]] as const) {
        const m = mu + dm
        const s = sigma * Math.exp(ds)
        const now = likelihood(m, s)
        if (now > best + 1e-12) {
          best = now
          mu = m
          sigma = s
          moved = true
        }
      }
    }
  }
  return { median: Math.exp(mu), sigma }
}

const present = (value: number | null): value is number => value !== null

/** The offsets of a reading's stays that last `least` seconds or more, half ankle spacings. */
export function longStayOffsets(reading: StandReading, least: number): number[] {
  return reading.stays.filter(stay => stay.seconds >= least).map(stay => stay.side)
}

/** The bands, the weight's statistics and the fit of the capture's readings. */
export function fitStand(sources: StandSourceReadings): Pick<StandFit, 'bands' | 'weight' | 'fit'> {
  const { readings } = sources
  const bands = Object.fromEntries(STAND_SOURCE_IDS.map(id => [id, Object.fromEntries(STAND_KEYS.map((key) => {
    const values = readings[id].map(reading => reading.values[key]).filter(present)
    return [key, values.length ? { p5: stored(percentile(values, 0.05)), p50: stored(percentile(values, 0.5)), p95: stored(percentile(values, 0.95)), takes: values.length } : null]
  }))])) as StandFit['bands']
  const weight = Object.fromEntries(STAND_SOURCE_IDS.map((id) => {
    const stays = readings[id].flatMap(reading => reading.stays.map(stay => stay.seconds))
    const legs = readings[id].flatMap(reading => standLegs(reading.stays).map(leg => leg.seconds))
    const crossings = readings[id].flatMap(reading => reading.crossings)
    const tenths = (values: readonly number[]) => ({ p10: stored(percentile(values, 0.1)), p50: stored(percentile(values, 0.5)), p90: stored(percentile(values, 0.9)) })
    // A source whose weight does not shift says nothing of how it shifts.
    return [id, crossings.length < 10
      ? null
      : {
          stays: stays.length,
          stay: { ...tenths(stays), longest: stored(Math.max(...stays)) },
          legs: legs.length,
          leg: { ...tenths(legs), longest: stored(Math.max(...legs)) },
          crossings: crossings.length,
          crossing: tenths(crossings),
        }]
  })) as StandFit['weight']

  const legs = readings.relaxed.flatMap(reading => standLegs(reading.stays))
  const leg = fitLogNormal(legs)
  const crossings = readings.relaxed.flatMap(reading => reading.crossings)
  const crossing = percentile(crossings, 0.5)
  const shifts = readings.relaxed.reduce((sum, reading) => sum + reading.shifts, 0)
  const mean = readings.relaxed.reduce((sum, reading) => sum + reading.seconds, 0) / shifts - crossing
  const least = stored(leg.median)
  const perPerson = readings.people.map(reading => longStayOffsets(reading, least)).filter(offsets => offsets.length)
  const offsets = perPerson.flat()
  const several = perPerson.filter(own => own.length >= 2)
  const own = several.flatMap(stays => stays.map(offset => offset / percentile(stays, 0.5)))
  const parked = readings.relaxed.map(reading => reading.values.parkedPelvis).filter(present)
  const answer = (key: StandKey) => spreadOf(readings.relaxed.map(reading => reading.values[key]).filter(present))
  const lean = readings.atEase.map(reading => reading.values['lowerPitch.slow']).filter(present)
  if (!legs.length || !crossings.length || !own.length || !parked.length || !lean.length || mean <= leg.median)
    throw new Error('the capture holds no leg, no shift, no long stay or no slow lean to fit')
  return {
    bands,
    weight,
    fit: {
      leg: {
        source: 'relaxed',
        median: stored(leg.median),
        // A log-normal's mean is its median times exp(sigma squared over two).
        sigma: stored(Math.sqrt(2 * Math.log(mean / leg.median))),
        mean: stored(mean),
        likelySigma: stored(leg.sigma),
        shortest: stored(percentile(legs.map(one => one.seconds), 0.1)),
        longest: stored(Math.max(...legs.map(one => one.seconds))),
        legs: legs.length,
        cut: legs.filter(one => one.cut).length,
      },
      crossing: { source: 'relaxed', seconds: spreadOf(readings.relaxed.map(reading => reading.values.crossingSeconds).filter(present), crossing), crossings: crossings.length },
      offset: {
        source: 'people',
        least,
        stays: offsets.length,
        people: perPerson.length,
        ...spreadOf(perPerson.map(own => percentile(own, 0.5)), percentile(offsets, 0.5)),
        own: { stays: own.length, people: several.length, p5: stored(percentile(own, 0.05)), p25: stored(percentile(own, 0.25)), p50: stored(percentile(own, 0.5)), p75: stored(percentile(own, 0.75)), p95: stored(percentile(own, 0.95)) },
      },
      pelvis: { source: 'relaxed', parked: spreadOf(parked) },
      answer: {
        source: 'relaxed',
        hipsYaw: answer('hipsYawAnswer'),
        hipsRoll: answer('hipsRollAnswer'),
        lowerRoll: answer('lowerRollAnswer'),
        midRoll: answer('midRollAnswer'),
        upperRoll: answer('upperRollAnswer'),
        chestYaw: answer('chestYawAnswer'),
        clavicleLift: answer('clavicleLiftAnswer'),
      },
      lean: { source: 'atEase', slowDegrees: stored(percentile(lean, 0.5)), takes: lean.length },
    },
  }
}

/** The datasets of a fit file, with what was read of each. */
export function standDatasets(sources: StandSourceReadings): StandFit['source']['datasets'] {
  return STAND_SOURCE_IDS.map((id) => {
    const read = sources.readings[id].filter(reading => reading.seconds > 0)
    return { id, ...STAND_SOURCES[id], takes: sources.readings[id].length, read: read.length, seconds: Math.round(read.reduce((sum, reading) => sum + reading.seconds, 0)) }
  })
}

export const STAND_FIT_FILE = new URL('../../../fixtures/motion3d/stand-v1.json', import.meta.url)

export function readStandFit(file: URL | string = STAND_FIT_FILE): StandFit {
  return v.parse(standFitSchema, JSON.parse(readFileSync(file, 'utf8')))
}

/**
 * The lines a generated stand is held to: each a reading of the run, the capture source whose takes' 5th to 95th
 * percentile it must lie in, and the fault it belongs to. `relaxed` is the stand the generators are fitted to, one actor
 * in five takes, so its spread is narrow; `people` is fifty people. A line is a reading that a run and a take give
 * alike. The median stay and the median leg are not lines: a take of two minutes cuts its long legs, which a run of ten
 * minutes does not, so the takes' medians are shorter than the legs they were cut from. The lower trunk's own pitch is
 * not one either: its fit is one take, which has no spread.
 */
export const STAND_LINES: readonly { readonly id: string, readonly fault: 'weight' | 'trunk' | 'lean', readonly key: StandKey | 'longStayOffset', readonly source: 'relaxed' | 'people' }[] = [
  { id: 'parked-share', fault: 'weight', key: 'parkedShare', source: 'relaxed' },
  { id: 'parked-offset', fault: 'weight', key: 'longStayOffset', source: 'people' },
  { id: 'shift-rate', fault: 'weight', key: 'shiftsPerMinute', source: 'relaxed' },
  { id: 'shift-time', fault: 'weight', key: 'crossingSeconds', source: 'relaxed' },
  { id: 'free-hip-drop', fault: 'trunk', key: 'freeHipDrop', source: 'relaxed' },
  { id: 'shoulder-line', fault: 'trunk', key: 'shoulderCounter', source: 'relaxed' },
  { id: 'hips-roll', fault: 'trunk', key: 'hipsRollAnswer', source: 'relaxed' },
  { id: 'lower-trunk-roll', fault: 'trunk', key: 'lowerRollAnswer', source: 'relaxed' },
  { id: 'chest-roll', fault: 'trunk', key: 'chestRollAnswer', source: 'relaxed' },
  { id: 'chest-yaw', fault: 'trunk', key: 'chestYawAnswer', source: 'relaxed' },
  { id: 'clavicle-lift', fault: 'trunk', key: 'clavicleLiftAnswer', source: 'relaxed' },
  { id: 'trunk-lean-slow', fault: 'lean', key: 'trunkFore.slow', source: 'people' },
]

export interface StandLine {
  readonly id: string
  readonly fault: string
  readonly label: string
  readonly unit: string
  readonly source: string
  readonly value: number | null
  readonly low: number
  readonly high: number
  /** False also where the run gives no reading: a stand that never parks has no parked offset to pass with. */
  readonly pass: boolean
}

/** A run's reading against each line of the fit. */
export function standLines(reading: StandReading, fit: StandFit): StandLine[] {
  return STAND_LINES.map((line) => {
    if (line.key === 'longStayOffset') {
      const offsets = longStayOffsets(reading, fit.fit.offset.least)
      const value = offsets.length ? percentile(offsets, 0.5) : null
      const { p5: low, p95: high } = fit.fit.offset
      return { id: line.id, fault: line.fault, label: `pelvis offset in stays of ${fit.fit.offset.least} s or more, median`, unit: 'half ankle spacings', source: line.source, value, low, high, pass: value !== null && value >= low && value <= high }
    }
    const held = fit.bands[line.source][line.key]
    if (!held)
      throw new Error(`the fit holds no ${line.key} of ${line.source}`)
    const value = reading.values[line.key]
    const { label, unit } = standMeasure(line.key)
    return { id: line.id, fault: line.fault, label, unit, source: line.source, value, low: held.p5, high: held.p95, pass: value !== null && value >= held.p5 && value <= held.p95 }
  })
}
