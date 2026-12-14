import { SECONDARY_REPORT_KIND, SECONDARY_REPORT_VERSION } from '@proj-airi/qa-tools/t2-3d/contact/report'

import * as v from 'valibot'

/**
 * The kinds of worst moment a secondary report holds, each from the reading that measures it:
 *
 * - `crossing-depth`, `crossing-duration`: the deepest and the longest crossing of a case, on the deformed surface
 *   (`surface`, model units) or of an arm's centreline through a garment (`armGarment`, the share of the arm beyond it).
 * - `spike`: a bone's swing against its parent between two frames faster than the report's fast swing (`movement.flips`).
 * - `limit-excess`: a bone's turn past its hang joint's limit (`movement.limits`).
 * - `jitter`: the anchor-relative vertex travel over the last two seconds of a turn's hold, when the run should be still.
 * - `slow-recovery`: the time a turn's hold takes to settle; a hold that never settles ranks first.
 * - `collapse`: the narrowest skirt, as a share of its bind width.
 * - `frozen`: a tip that stood still against its moving anchor: follow-through lost.
 */
export const WORST_KINDS = ['crossing-depth', 'crossing-duration', 'spike', 'limit-excess', 'jitter', 'slow-recovery', 'collapse', 'frozen'] as const
export type WorstKind = typeof WORST_KINDS[number]

/** How many moments of one kind and one measure a reading keeps, worst first. */
export const WORST_PER_KIND = 3
/** The length of the ordinary comparison window, scored frames at 60 Hz. */
export const ORDINARY_FRAMES = 180

/** The unit of a moment's value. */
export type WorstUnit = 'model-unit' | 'arm-share' | 'degrees' | 'bind-heights-per-second' | 'seconds' | 'bind-width-share' | 'frames' | 'per-tip-second'

/** One worst moment of a run. Frames are scored frames at 60 Hz; add the report's `frames.warmup` for the run frame. */
export interface WorstMoment {
  /** Stable within a report: kind, measure, part and peak frame. */
  readonly id: string
  readonly kind: WorstKind
  /** The report section the moment comes from, such as `surface.contact.cases[2].deepest`. */
  readonly source: string
  /** What moved: a pair of parts, a bone, or a part such as `hair`. */
  readonly part: string
  readonly value: number | null
  readonly unit: WorstUnit
  /** The worst frame, and the interval it lies in, first and last inclusive. */
  readonly peak: number
  readonly from: number
  readonly to: number
  /** True when the report wrote this fault into its own measure (`--inject-fault`): the recorded footage does not show it. */
  readonly injected: boolean
}

/** A reading the report holds without a time, so it cannot be opened; listed so its absence from the moments is plain. */
export interface UntimedReading {
  readonly kind: WorstKind
  readonly part: string
  readonly value: number
  readonly unit: WorstUnit
  readonly reason: string
}

/** The worst moments of one report, with what it could not measure. */
/** The report sections moments and totals come from; `missing` entries start with their section's name. */
export type WorstSection = 'surface' | 'armGarment' | 'movement'

/** A reading a value needs, named as its `missing` entries start: a report section, or the skirt that collapse reads. */
export type WorstNeed = WorstSection | 'collapse'

/**
 * Whether a reading measured everything a value needs: false when the report did not parse or lists a needed reading
 * as missing. A section the report marks missing, such as one measured over too few frames, may still hold values.
 */
export function measuredAll(reading: Pick<WorstReading, 'missing'>, needs: readonly WorstNeed[]): boolean {
  return !reading.missing.some(entry => entry.startsWith('report:') || needs.some(need => entry.startsWith(`${need}:`)))
}

export interface WorstReading {
  /** `incomplete` when any reading is missing or the report cannot be read: such a run passes nothing. */
  readonly status: 'complete' | 'incomplete'
  readonly missing: readonly string[]
  readonly warmupFrames: number
  readonly scoredFrames: number
  /** Worst first within each kind and measure, in `WORST_KINDS` order. */
  readonly moments: readonly WorstMoment[]
  readonly untimed: readonly UntimedReading[]
  /**
   * A window of `ORDINARY_FRAMES` as far as the run allows from every moment, for comparison; `overlaps` counts the
   * moment intervals it still overlaps, as a long crossing can cover the whole run. Null in a shorter run.
   */
  readonly ordinary: { readonly from: number, readonly to: number, readonly clearFrames: number, readonly overlaps: number } | null
  /**
   * The faults the report injected into its own measure: every moment is then a detector check of a clean run. A fault
   * the measure found no episode of says so, as a frozen tip reads only while its anchor moves.
   */
  readonly injectedFaults: readonly string[]
  /** The production stages the headless run left out, and the vertex morphs that move a tested or crossed triangle. */
  readonly omitted: readonly string[]
  readonly morphs: { readonly vertexMorphs: number, readonly movingTested: readonly string[], readonly movingCrossed: readonly string[] } | null
  /** Whole-run counts and levels to compare two runs by, null where the report has no reading. */
  readonly totals: Readonly<Record<string, number | null>>
}

const moment = v.object({ frame: v.number(), seconds: v.number() })
const episode = v.object({ bone: v.string(), part: v.string(), from: moment, to: moment, frames: v.number(), peak: v.object({ ...moment.entries, value: v.number() }) })
const interval = v.object({ from: v.number(), to: v.number(), seconds: v.number(), peakDepth: v.number() })
const deepest = v.object({ depth: v.number(), at: v.number() })
const travel = v.nullable(v.object({ anchor: v.object({ peak: v.nullable(v.object({ ...moment.entries, value: v.number() })), p99: v.number() }) }))
const windowPart = v.nullable(v.object({ travel }))
const parts = <T extends v.GenericSchema>(schema: T) => v.object({ hair: schema, cloth: schema })
const fault = v.union([
  v.object({ kind: v.literal('flip'), bone: v.string(), frame: v.number() }),
  v.object({ kind: v.literal('freeze'), bone: v.string(), from: v.number(), to: v.number() }),
])

/** The parts of a `motion3d-secondary-report` the ranking reads. Other fields are left as the report holds them. */
export const WorstReportSchema = v.object({
  kind: v.literal(SECONDARY_REPORT_KIND),
  version: v.literal(SECONDARY_REPORT_VERSION),
  recipe: v.object({ hz: v.literal(60) }),
  frames: v.object({ warmup: v.number(), scored: v.number(), measured: v.number() }),
  observations: v.object({
    omitted: v.array(v.string()),
    morphs: v.nullable(v.object({ vertexMorphs: v.number(), movingTested: v.array(v.string()), movingCrossed: v.array(v.string()) })),
  }),
  armGarment: v.object({
    status: v.picklist(['crossed', 'clean', 'missing']),
    missing: v.array(v.string()),
    contact: v.nullable(v.object({
      crossedFrames: v.number(),
      cases: v.array(v.object({ side: v.string(), segment: v.string(), piece: v.string(), deepest, longest: interval, intervals: v.array(interval) })),
    })),
  }),
  surface: v.object({
    status: v.picklist(['crossed', 'clean', 'missing']),
    missing: v.array(v.string()),
    contact: v.nullable(v.object({
      cases: v.array(v.object({ check: v.string(), kind: v.string(), a: v.object({ part: v.string() }), b: v.object({ part: v.string() }), deepest, longest: interval, intervals: v.array(interval) })),
    })),
  }),
  movement: v.object({
    status: v.picklist(['measured', 'missing']),
    missing: v.array(v.string()),
    faults: v.array(fault),
    reading: v.nullable(v.object({
      frames: v.number(),
      turns: v.array(v.object({
        degrees: v.number(),
        frame: v.number(),
        final: v.object({ from: v.number(), to: v.number(), parts: parts(windowPart) }),
        settle: parts(v.nullable(v.object({ level: v.number(), seconds: v.nullable(v.number()) }))),
      })),
      follow: parts(v.nullable(v.object({
        lag: v.object({ median: v.number(), p95: v.number() }),
        rebound: v.object({ perSecond: v.number() }),
        frozen: v.object({ frames: v.number(), longest: v.array(episode) }),
      }))),
      flips: parts(v.object({ episodes: v.number(), worst: v.array(episode) })),
      skirt: v.nullable(v.object({ min: v.object({ ...moment.entries, share: v.number() }) })),
      limits: v.object({
        readings: v.array(v.object({
          bone: v.string(),
          part: v.string(),
          max: v.object({ ...moment.entries, degrees: v.number() }),
          longest: v.nullable(v.object({ from: moment, to: moment, frames: v.number() })),
        })),
      }),
      faults: v.array(v.object({ flips: v.array(episode), frozen: v.array(episode) })),
    })),
  }),
})
export type WorstReport = v.InferOutput<typeof WorstReportSchema>

/** Scored seconds of a 60 Hz report to its scored frame. */
const frameOf = (seconds: number) => Math.round(seconds * 60)

/** The interval of `intervals` that holds frame `at`, or the frame alone. */
function intervalAt(intervals: readonly v.InferOutput<typeof interval>[], at: number): { from: number, to: number } {
  const found = intervals.find(entry => frameOf(entry.from) <= at && at <= frameOf(entry.to))
  return found ? { from: frameOf(found.from), to: frameOf(found.to) } : { from: at, to: at }
}

type Draft = Omit<WorstMoment, 'id' | 'injected'>

/** The worst `WORST_PER_KIND` drafts by `score`, highest first; ties keep the earlier peak. */
function worst(drafts: readonly Draft[], score: (draft: Draft) => number): Draft[] {
  return [...drafts].sort((a, b) => score(b) - score(a) || a.peak - b.peak).slice(0, WORST_PER_KIND)
}

function crossings(report: WorstReport): Draft[] {
  const sources = [
    { name: 'surface', unit: 'model-unit' as const, cases: (report.surface.contact?.cases ?? []).map(entry => ({ ...entry, part: `${entry.a.part} × ${entry.b.part}${entry.kind === 'deeper-than-rest' ? ' (deeper than rest)' : ''}` })) },
    { name: 'armGarment', unit: 'arm-share' as const, cases: (report.armGarment.contact?.cases ?? []).map(entry => ({ ...entry, part: `${entry.segment}:${entry.side} × ${entry.piece} (centreline)` })) },
  ]
  return sources.flatMap(({ name, unit, cases }) => {
    const depth = cases.map((entry, index): Draft => {
      const peak = frameOf(entry.deepest.at)
      return { kind: 'crossing-depth', source: `${name}.contact.cases[${index}].deepest`, part: entry.part, value: entry.deepest.depth, unit, peak, ...intervalAt(entry.intervals, peak) }
    })
    const duration = cases.map((entry, index): Draft => {
      const from = frameOf(entry.longest.from)
      return { kind: 'crossing-duration', source: `${name}.contact.cases[${index}].longest`, part: entry.part, value: entry.longest.seconds, unit: 'seconds', peak: from, from, to: frameOf(entry.longest.to) }
    })
    return [...worst(depth, draft => draft.value ?? 0), ...worst(duration, draft => draft.value ?? 0)]
  })
}

function episodes(kind: 'spike' | 'frozen', source: string, list: readonly v.InferOutput<typeof episode>[], unit: WorstUnit): Draft[] {
  return list.map(entry => ({ kind, source, part: `${entry.part} ${entry.bone}`, value: kind === 'frozen' ? entry.frames : entry.peak.value, unit, peak: entry.peak.frame, from: entry.from.frame, to: entry.to.frame }))
}

function movement(reading: NonNullable<WorstReport['movement']['reading']>): Draft[] {
  // Retain each part's worst episodes even when the other part has several larger ones.
  const score = (draft: Draft) => draft.value ?? 0
  const drafts = (['hair', 'cloth'] as const).flatMap(part => [
    ...worst(episodes('spike', `movement.reading.flips.${part}.worst`, reading.flips[part].worst, 'degrees'), score),
    ...worst(episodes('frozen', `movement.reading.follow.${part}.frozen.longest`, reading.follow[part]?.frozen.longest ?? [], 'frames'), score),
  ]).sort((a, b) => score(b) - score(a) || a.peak - b.peak)
  drafts.push(...worst(reading.limits.readings.flatMap((entry, index): Draft[] => {
    if (entry.max.degrees <= 0)
      return []
    const over = entry.longest && entry.longest.from.frame <= entry.max.frame && entry.max.frame <= entry.longest.to.frame
    return [{ kind: 'limit-excess', source: `movement.reading.limits.readings[${index}]`, part: `${entry.part} ${entry.bone}`, value: entry.max.degrees, unit: 'degrees', peak: entry.max.frame, from: over ? entry.longest!.from.frame : entry.max.frame, to: over ? entry.longest!.to.frame : entry.max.frame }]
  }), draft => draft.value ?? 0))
  const jitter: Draft[] = []
  const recovery: Draft[] = []
  reading.turns.forEach((turn, index) => {
    // A turn's hold lasts until the next turn or the end of the run.
    const end = (reading.turns[index + 1]?.frame ?? reading.frames) - 1
    for (const part of ['hair', 'cloth'] as const) {
      const peak = turn.final.parts[part]?.travel?.anchor.peak
      if (peak)
        jitter.push({ kind: 'jitter', source: `movement.reading.turns[${index}].final.parts.${part}`, part: `${part} after the ${turn.degrees}° turn`, value: peak.value, unit: 'bind-heights-per-second', peak: peak.frame, from: turn.final.from, to: turn.final.to - 1 })
      const settle = turn.settle[part]
      if (settle) {
        const settled = settle.seconds === null ? null : turn.frame + Math.round(settle.seconds * 60)
        recovery.push({ kind: 'slow-recovery', source: `movement.reading.turns[${index}].settle.${part}`, part: `${part} after the ${turn.degrees}° turn`, value: settle.seconds, unit: 'seconds', peak: turn.frame, from: turn.frame, to: settled === null ? end : Math.min(settled, end) })
      }
    }
  })
  drafts.push(...worst(jitter, draft => draft.value ?? 0))
  drafts.push(...worst(recovery, draft => draft.value ?? Number.POSITIVE_INFINITY))
  if (reading.skirt) {
    const { min } = reading.skirt
    drafts.push({ kind: 'collapse', source: 'movement.reading.skirt.min', part: 'skirt width', value: min.share, unit: 'bind-width-share', peak: min.frame, from: min.frame, to: min.frame })
  }
  return drafts
}

/**
 * The episodes the report found of each fault it injected into its own measure. They are kept apart from the worst
 * lists, as the report keeps them, so a fault the rig already has cannot push them out.
 */
function injected(reading: NonNullable<WorstReport['movement']['reading']>): Draft[] {
  return reading.faults.flatMap((entry, index) => [
    ...episodes('spike', `movement.reading.faults[${index}].flips`, entry.flips, 'degrees'),
    ...episodes('frozen', `movement.reading.faults[${index}].frozen`, entry.frozen, 'frames'),
  ])
}

/**
 * The window of `length` scored frames farthest from every moment: its distance to the nearest moment interval, or,
 * when every window touches one, to the nearest peak, with the intervals it overlaps counted. The earliest wins ties.
 */
export function ordinaryWindow(moments: readonly Pick<WorstMoment, 'peak' | 'from' | 'to'>[], scored: number, length: number): WorstReading['ordinary'] {
  if (scored < length)
    return null
  const gap = (from: number, lo: number, hi: number) => hi < from ? from - hi : lo > from + length - 1 ? lo - (from + length - 1) : 0
  let best = { from: 0, clear: -1, overlaps: 0, byPeak: -1 }
  for (let from = 0; from + length <= scored; from++) {
    const clear = Math.min(scored, ...moments.map(entry => gap(from, entry.from, entry.to)))
    const overlaps = moments.filter(entry => gap(from, entry.from, entry.to) === 0).length
    const byPeak = Math.min(scored, ...moments.map(entry => gap(from, entry.peak, entry.peak)))
    if (clear > best.clear || (clear === best.clear && (overlaps < best.overlaps || (overlaps === best.overlaps && byPeak > best.byPeak))))
      best = { from, clear, overlaps, byPeak }
  }
  return { from: best.from, to: best.from + length - 1, clearFrames: best.clear, overlaps: best.overlaps }
}

const ARM_CROSSED_FRAMES = 'arm centreline crossed frames'
const SURFACE_CROSSING_CASES = 'surface crossing cases'
const NARROWEST_SKIRT = 'narrowest skirt, share of bind width'
/** The readings a whole-run total needs: the crossing counts their own sections, the skirt width the skirt, every other total movement. */
export function totalNeeds(total: string): readonly WorstNeed[] {
  return total === ARM_CROSSED_FRAMES ? ['armGarment'] : total === SURFACE_CROSSING_CASES ? ['surface'] : total === NARROWEST_SKIRT ? ['movement', 'collapse'] : ['movement']
}

/**
 * The worst moments of a secondary report, per kind and measure, and an ordinary window to compare them with. A report
 * that does not parse, or a reading the report marks missing, is listed in `missing` and makes the reading incomplete.
 */
export function worstMoments(json: unknown): WorstReading {
  const parsed = v.safeParse(WorstReportSchema, json)
  if (!parsed.success)
    return { status: 'incomplete', missing: [`report: not a secondary report v${SECONDARY_REPORT_VERSION} (${v.summarize(parsed.issues)})`], warmupFrames: 0, scoredFrames: 0, moments: [], untimed: [], ordinary: null, injectedFaults: [], omitted: [], morphs: null, totals: {} }
  const report = parsed.output
  const { reading } = report.movement
  const missing = [
    ...report.frames.measured === report.frames.scored ? [] : [`frames: measured ${report.frames.measured} of ${report.frames.scored} scored`],
    ...report.armGarment.status === 'missing' ? [`armGarment: ${report.armGarment.missing.join(', ') || 'no reading'}`] : [],
    ...report.surface.status === 'missing' ? [`surface: ${report.surface.missing.join(', ') || 'no reading'}`] : [],
    ...report.movement.status === 'missing' || !reading ? [`movement: ${report.movement.missing.join(', ') || 'no reading'}`] : [],
    ...reading && !reading.skirt ? ['collapse: the rig has no skirt the measure reads'] : [],
  ]
  const faults = reading ? injected(reading) : []
  // The faults are written into the pose the whole movement measure reads, so every movement reading of a faulted
  // report is a detector check, not the footage's motion. The surface and arm readings measure the run as recorded.
  const faulted = report.movement.faults.length > 0
  const same = (a: Draft, b: Draft) => a.kind === b.kind && a.part === b.part && a.peak === b.peak
  const drafts = [
    ...crossings(report).map(draft => ({ ...draft, injected: false })),
    ...(reading ? movement(reading) : []).filter(draft => !faults.some(found => same(found, draft))).map(draft => ({ ...draft, injected: faulted })),
    ...faults.map(draft => ({ ...draft, injected: true })),
  ]
  const moments = WORST_KINDS.flatMap(kind => drafts.filter(draft => draft.kind === kind)).map((draft): WorstMoment => ({
    ...draft,
    id: `${draft.kind}:${draft.source.split('.')[0]}:${draft.part}@${draft.peak}${draft.injected ? ':injected' : ''}`,
  }))
  const untimed: UntimedReading[] = []
  if (reading && !faulted && !reading.turns.length) {
    for (const part of ['hair', 'cloth'] as const) {
      const follow = reading.follow[part]
      if (follow)
        untimed.push({ kind: 'jitter', part, value: follow.rebound.perSecond, unit: 'per-tip-second', reason: 'the run holds no turn, so jitter has no still window; the report counts swing-backs per tip and second over the run' })
    }
  }
  return {
    status: missing.some(entry => !entry.startsWith('collapse:')) ? 'incomplete' : 'complete',
    missing,
    warmupFrames: report.frames.warmup,
    scoredFrames: report.frames.scored,
    moments,
    untimed,
    ordinary: ordinaryWindow(moments, report.frames.scored, ORDINARY_FRAMES),
    injectedFaults: report.movement.faults.map((entry, index) => {
      const found = reading?.faults[index]
      const name = entry.kind === 'flip' ? `flip:${entry.bone}@frame ${entry.frame}` : `freeze:${entry.bone}@frames ${entry.from}-${entry.to}`
      return found && !found.flips.length && !found.frozen.length ? `${name} (the measure did not find it)` : name
    }),
    omitted: report.observations.omitted,
    morphs: report.observations.morphs,
    totals: {
      [ARM_CROSSED_FRAMES]: report.armGarment.contact?.crossedFrames ?? null,
      [SURFACE_CROSSING_CASES]: report.surface.contact?.cases.length ?? null,
      ...Object.fromEntries((['hair', 'cloth'] as const).flatMap(part => faulted
        ? []
        : [
            [`${part} fast swing episodes`, reading?.flips[part].episodes ?? null],
            [`${part} frozen tip frames`, reading?.follow[part]?.frozen.frames ?? null],
            [`${part} tip lag median, bind heights`, reading?.follow[part]?.lag.median ?? null],
            [`${part} tip lag p95, bind heights`, reading?.follow[part]?.lag.p95 ?? null],
            [`${part} swing-backs per tip and second`, reading?.follow[part]?.rebound.perSecond ?? null],
          ])),
      ...faulted ? {} : { [NARROWEST_SKIRT]: reading?.skirt?.min.share ?? null },
    },
  }
}

/** The frames shown on each side of a moment's peak, and the longest interval a window grows to hold whole. */
export const WINDOW_MARGIN_FRAMES = 60
export const WINDOW_INTERVAL_FRAMES = 300

/**
 * The run frames to look at for a moment: a second on each side of its peak, grown to hold its whole interval when that
 * lasts at most five seconds, and kept inside the scored frames. Run frames count the warm-up.
 */
export function momentWindow(moment: Pick<WorstMoment, 'peak' | 'from' | 'to'>, reading: Pick<WorstReading, 'warmupFrames' | 'scoredFrames'>): { peak: number, from: number, to: number } {
  const whole = moment.to - moment.from <= WINDOW_INTERVAL_FRAMES
  const from = Math.max(0, Math.min(moment.peak - WINDOW_MARGIN_FRAMES, whole ? moment.from : Number.POSITIVE_INFINITY))
  const to = Math.min(reading.scoredFrames - 1, Math.max(moment.peak + WINDOW_MARGIN_FRAMES, whole ? moment.to : Number.NEGATIVE_INFINITY))
  return { peak: reading.warmupFrames + moment.peak, from: reading.warmupFrames + from, to: reading.warmupFrames + to }
}

/** How a moment's value reads with its unit. */
export function formatValue(value: number | null, unit: WorstUnit): string {
  if (value === null)
    return unit === 'seconds' ? 'never settles' : 'no value'
  const units: Record<WorstUnit, string> = {
    'model-unit': 'model units',
    'arm-share': 'of the arm',
    'degrees': '°',
    'bind-heights-per-second': 'bind heights/s',
    'seconds': 's',
    'bind-width-share': 'of bind width',
    'frames': 'frames',
    'per-tip-second': 'swing-backs per tip and second',
  }
  if (unit === 'arm-share' || unit === 'bind-width-share')
    return `${(value * 100).toFixed(1)} % ${units[unit]}`
  if (unit === 'degrees')
    return `${value.toFixed(1)}°`
  return `${value.toFixed(unit === 'frames' ? 0 : 3)} ${units[unit]}`
}

/** What each kind is called on the page and in a package. */
export const WORST_KIND_NAMES: Record<WorstKind, string> = {
  'crossing-depth': 'Deepest crossing',
  'crossing-duration': 'Longest crossing',
  'spike': 'One-frame spike',
  'limit-excess': 'Past the joint limit',
  'jitter': 'Jitter at rest',
  'slow-recovery': 'Slow recovery',
  'collapse': 'Collapse',
  'frozen': 'Lost follow-through',
}
