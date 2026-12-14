import type { ReplaySideKey, ReplayView } from '../replay-view'
import type { WorstMoment, WorstNeed, WorstReading, WorstSection } from '../worst-moments'

import { itemAddress } from '../page/address'
import { formatValue, measuredAll, momentWindow, ORDINARY_FRAMES, ordinaryWindow, totalNeeds, WORST_KIND_NAMES } from '../worst-moments'

export const WORST_PACKAGE_KIND = 'motion-review-worst-package'
export const WORST_PACKAGE_VERSION = 1

/**
 * Two moments of one kind and part on the two sides overlap when their intervals come within this many frames, so a
 * fault that starts a few frames later on the candidate counts as the same fault.
 */
export const SAME_MOMENT_FRAMES = 30

/** What a moment of one side found on the other side. */
export type MomentMatch
  = | { readonly kind: 'both', readonly other: string }
    | { readonly kind: 'shifted', readonly other: string, readonly otherPeak: number }
    | { readonly kind: 'not-among-the-other-worst' }
    | { readonly kind: 'other-unmeasured' }
    | { readonly kind: 'detector-check' }

/** One moment in a package, with where to see it. Run frames count the warm-up; scored frames do not. */
export interface PackageMoment extends WorstMoment {
  readonly side: 'baseline' | 'candidate'
  readonly match: MomentMatch
  /** The run frames to look at: a second either side of the peak, grown to the whole interval up to five seconds. */
  readonly window: { readonly peak: number, readonly from: number, readonly to: number }
  /** The review site's address hash that pauses the replay at the peak and loops the window. */
  readonly address: string
  /** Its clips, once rendered: paths relative to the package. */
  clips?: { readonly realTime: string, readonly frames: string, readonly peak: string, readonly shownFrames: readonly number[] }
}

type ComparisonValue = number | 'never settles' | null

function comparisonValue(moment: WorstMoment | undefined): ComparisonValue {
  if (moment?.kind === 'slow-recovery' && moment.value === null)
    return 'never settles'
  return moment?.value ?? null
}

/** One case of a package: one replay, which holds the baseline and the candidate run of one recipe on one rig. */
export interface PackageCase {
  readonly replay: string
  readonly scenario: { readonly id: string, readonly seed: number | null }
  readonly assetSha256: string
  readonly hz: number
  readonly warmupFrames: number
  readonly frames: number
  readonly sides: Record<'baseline' | 'candidate', {
    readonly key: ReplaySideKey
    readonly gitSha: string | null
    readonly solver: string
    readonly hangDegrees: number | null
    readonly omitted: readonly string[]
    /** Null without a secondary report: the side's moments are unmeasured. */
    readonly reading: WorstReading | null
  }>
  /** `complete` only when both sides carry a complete report. */
  readonly status: 'complete' | 'incomplete'
  readonly missing: readonly string[]
  readonly moments: readonly PackageMoment[]
  /**
   * One window for both sides, in run frames, as far as the run allows from every moment of either side; `overlaps`
   * counts the moment intervals it still overlaps.
   */
  readonly ordinary: { readonly from: number, readonly to: number, readonly overlaps: number, readonly address: string } | null
  /** Per kind, the worst value of each side, and per whole-run total, each side's value. */
  /**
   * `needs` names the readings a row's values come from. A side whose report lacks one reads unmeasured, or its value
   * is marked incomplete; a missing movement value of a faulted report reads as a detector check, and none otherwise.
   */
  readonly regression: readonly { readonly measure: string, readonly unit: string, readonly needs: readonly WorstNeed[], readonly baseline: ComparisonValue, readonly candidate: ComparisonValue }[]
  readonly reproduce: readonly string[]
}

/** The inputs of one case: the replay as the site lists it, and each side's secondary report, read or absent. */
export interface CaseInput {
  readonly view: ReplayView & { problem: null }
  readonly reports: Record<ReplaySideKey, unknown | null>
  /** The `--inject-fault` arguments each side's report was run with, from its `movement.faults`. */
  readonly faults: Record<ReplaySideKey, readonly string[]>
  /** Each side's recipe as `qa:motion3d` arguments, from its capture's recorded scenario, lengths and knobs. */
  readonly recipes: Record<ReplaySideKey, readonly string[] | string>
}

const SOURCES = [['surface', 'surface'], ['armGarment', 'arm centreline'], ['movement', 'movement']] as const satisfies readonly (readonly [WorstSection, string])[]

/**
 * What the other side holds of a moment. A detector check matches nothing: it describes the measure's faulted copy.
 * A movement moment of footage meets a side whose movement reading is a detector check as unmeasured.
 */
function matchOf(moment: WorstMoment, other: WorstReading | null): MomentMatch {
  if (moment.injected)
    return { kind: 'detector-check' }
  const source = SOURCES.find(([name]) => moment.source.startsWith(name))?.[0] ?? 'movement'
  if (!other || !measuredAll(other, moment.kind === 'collapse' ? [source, 'collapse'] : [source]) || (source === 'movement' && other.injectedFaults.length))
    return { kind: 'other-unmeasured' }
  const peers = other.moments.filter(entry => !entry.injected && entry.kind === moment.kind && entry.part === moment.part)
  const near = peers.find(entry => entry.from - SAME_MOMENT_FRAMES <= moment.to && moment.from <= entry.to + SAME_MOMENT_FRAMES)
  if (near)
    return { kind: 'both', other: near.id }
  if (peers.length)
    return { kind: 'shifted', other: peers[0].id, otherPeak: peers[0].peak }
  return { kind: 'not-among-the-other-worst' }
}

/** Per kind, the worst value of a reading: the first moment of the kind, which is the worst of its measure. */
function worstOf(reading: WorstReading | null, kind: WorstMoment['kind'], source: string): WorstMoment | undefined {
  return reading?.moments.find(entry => entry.kind === kind && entry.source.startsWith(source) && !entry.injected)
}

/**
 * Builds one case from a replay: side `baselineKey` is the baseline and the other the candidate. Every moment of each
 * side is kept, so a baseline failure stays in the package when the candidate's worst moves elsewhere.
 */
export function buildCase(input: CaseInput, baselineKey: ReplaySideKey, readingOf: (json: unknown) => WorstReading): PackageCase {
  const { view } = input
  const candidateKey: ReplaySideKey = baselineKey === 'a' ? 'b' : 'a'
  const warmupFrames = Math.round(view.scoredFrom * view.hz)
  const side = (key: ReplaySideKey) => {
    const listed = view.sides.find(entry => entry.key === key)!
    const report = input.reports[key]
    return { key, gitSha: listed.gitSha, solver: listed.solver, hangDegrees: listed.hangDegrees, omitted: listed.omitted, reading: report === null ? null : readingOf(report) }
  }
  const sides = { baseline: side(baselineKey), candidate: side(candidateKey) }
  const missing = (['baseline', 'candidate'] as const).flatMap((name) => {
    const { reading } = sides[name]
    if (!reading)
      return [`${name}: no secondary report, so its moments are unmeasured`]
    if (reading.warmupFrames !== warmupFrames)
      return [`${name}: its report counts ${reading.warmupFrames} warm-up frames, the replay ${warmupFrames}`]
    return reading.missing.map(entry => `${name}: ${entry}`)
  })
  const moments = (['baseline', 'candidate'] as const).flatMap((name) => {
    const { reading } = sides[name]
    const other = sides[name === 'baseline' ? 'candidate' : 'baseline'].reading
    return (reading?.moments ?? []).map((entry): PackageMoment => {
      const window = momentWindow(entry, reading!)
      return { ...entry, side: name, match: matchOf(entry, other), window, address: itemAddress(view.id, { frame: window.peak, loop: [window.from, window.to] }) }
    })
  })
  const shared = ordinaryWindow(moments.filter(entry => !entry.injected), Math.round(view.frames - warmupFrames), ORDINARY_FRAMES)
  const ordinary = shared && {
    from: warmupFrames + shared.from,
    to: warmupFrames + shared.to,
    overlaps: shared.overlaps,
    address: itemAddress(view.id, { frame: warmupFrames + shared.from, loop: [warmupFrames + shared.from, warmupFrames + shared.to] }),
  }
  // A detector check's moments describe the measure's faulted copy, not the run, so they make no row.
  const kinds = [...new Set(moments.filter(entry => !entry.injected).map(entry => `${entry.kind}|${SOURCES.find(([source]) => entry.source.startsWith(source))?.[0] ?? 'movement'}`))]
  const regression = [
    ...kinds.map((key) => {
      const [kind, source] = key.split('|') as [WorstMoment['kind'], WorstSection]
      const baseline = worstOf(sides.baseline.reading, kind, source)
      const candidate = worstOf(sides.candidate.reading, kind, source)
      return { measure: `${WORST_KIND_NAMES[kind]}, ${SOURCES.find(([name]) => name === source)?.[1] ?? source}`, unit: (baseline ?? candidate)!.unit, needs: kind === 'collapse' ? [source, 'collapse'] as const : [source] as const, baseline: comparisonValue(baseline), candidate: comparisonValue(candidate) }
    }),
    ...[...new Set([...Object.keys(sides.baseline.reading?.totals ?? {}), ...Object.keys(sides.candidate.reading?.totals ?? {})])].map(measure => ({
      measure,
      unit: '',
      needs: totalNeeds(measure),
      baseline: sides.baseline.reading?.totals[measure] ?? null,
      candidate: sides.candidate.reading?.totals[measure] ?? null,
    })),
  ]
  const recipe = (key: ReplaySideKey) => {
    const listed = sides[key === baselineKey ? 'baseline' : 'candidate']
    const args = input.recipes[key]
    if (typeof args === 'string')
      return [`# side ${key.toUpperCase()} at ${listed.gitSha ?? 'an unrecorded commit'}: no reproduction command, ${args}`]
    const common = `--model <the model with SHA-256 ${view.assetSha256}> ${args.join(' ')} --solver ${listed.solver}`
    return [
      `# side ${key.toUpperCase()} (${key === baselineKey ? 'baseline' : 'candidate'}) at a clean checkout of ${listed.gitSha ?? 'an unrecorded commit'}`,
      `pnpm qa:motion3d capture ${common}${listed.hangDegrees === null ? '' : ` --hang ${listed.hangDegrees}`} --out <capture ${key}>`,
      ...listed.reading ? [`pnpm qa:motion3d run ${common} --secondary-report${input.faults[key].map(fault => ` --inject-fault ${fault}`).join('')} --out <report ${key}>`] : [],
    ]
  }
  return {
    replay: view.id,
    scenario: { id: view.scenario.id, seed: view.scenario.seed },
    assetSha256: view.assetSha256,
    hz: view.hz,
    warmupFrames,
    frames: view.frames,
    sides,
    status: missing.length ? 'incomplete' : 'complete',
    missing,
    moments,
    ordinary,
    regression,
    reproduce: [
      ...recipe('a'),
      ...recipe('b'),
      `pnpm -F @proj-airi/motion-review replay <capture a> <capture b>${(['a', 'b'] as const).filter(key => input.reports[key] !== null).map(key => ` --report-${key} <report ${key}>/secondary-report.json`).join('')}`,
    ],
  }
}

/** The `--inject-fault` arguments that reproduce a report's `movement.faults`, in scored seconds at 60 Hz. */
export function faultArguments(report: unknown): string[] {
  const faults = (report as { movement?: { faults?: unknown } } | null)?.movement?.faults
  if (!Array.isArray(faults))
    return []
  return faults.flatMap((fault: { kind?: string, bone?: string, frame?: number, from?: number, to?: number }) => {
    if (fault.kind === 'flip' && typeof fault.frame === 'number')
      return [`flip:${fault.bone}@${fault.frame / 60}`]
    if (fault.kind === 'freeze' && typeof fault.from === 'number' && typeof fault.to === 'number')
      return [`freeze:${fault.bone}@${fault.from / 60}-${fault.to / 60}`]
    return []
  })
}

const seconds = (frame: number, hz: number) => `${(frame / hz).toFixed(2)} s`

function matchText(moment: PackageMoment, hz: number): string {
  switch (moment.match.kind) {
    case 'both': return 'on both sides'
    case 'shifted': return `moved: the other side's worst of this part peaks at ${seconds(moment.match.otherPeak, hz)} scored`
    case 'not-among-the-other-worst': return 'not among the other side\'s worst'
    case 'other-unmeasured': return 'the other side is unmeasured'
    case 'detector-check': return 'detector check of the measure only; not compared'
  }
}

/**
 * The package's summary in Markdown. It names replays by id, commits and the model by hash, and no local path, so it
 * can be attached to a pull request once its clips are checked.
 */
export function summaryMarkdown(cases: readonly PackageCase[], notes: { readonly perf: readonly string[], readonly site: string, readonly clips?: ReadonlyMap<string, { readonly renderer: string, readonly ordinary: string | null }> }): string {
  const lines = [
    '# Worst moments',
    '',
    `Package ${WORST_PACKAGE_KIND} v${WORST_PACKAGE_VERSION}. Frames are run frames at the replay's rate, warm-up included; times are scored seconds after the warm-up. Values are readings for review: no limit is approved before #337, so nothing here passes or fails.`,
    '',
    `Open a moment on the review site (${notes.site}) by appending its address to the site's URL.`,
    '',
    `Performance evidence: ${notes.perf.length ? notes.perf.join(', ') : 'none given for this package'}.`,
  ]
  for (const entry of cases) {
    const { baseline, candidate } = entry.sides
    lines.push(
      '',
      `## ${entry.scenario.id} seed ${entry.scenario.seed ?? 'none'}, replay \`${entry.replay}\``,
      '',
      `Model SHA-256 \`${entry.assetSha256}\`. Baseline side ${baseline.key.toUpperCase()} at \`${baseline.gitSha?.slice(0, 9) ?? '?'}\` (${baseline.solver}${baseline.hangDegrees === null ? '' : `, hang ${baseline.hangDegrees}°`}); candidate side ${candidate.key.toUpperCase()} at \`${candidate.gitSha?.slice(0, 9) ?? '?'}\` (${candidate.solver}${candidate.hangDegrees === null ? '' : `, hang ${candidate.hangDegrees}°`}). ${entry.warmupFrames} warm-up frames of ${entry.frames}.`,
      '',
      `Status: **${entry.status}**${entry.missing.length ? `. Missing: ${entry.missing.join('; ')}` : ''}.`,
    )
    for (const [name, side] of [['baseline', baseline], ['candidate', candidate]] as const) {
      if (side.reading?.injectedFaults.length)
        lines.push('', `The ${name} report injected ${side.reading.injectedFaults.join(', ')} into its own measure only. The footage shows the run without them, so its clips cannot show these faults, and every hair and cloth movement reading of this report is a detector check: none of them makes a row of the comparison.`)
      lines.push('', `The ${name} run left out: ${side.omitted.join(', ') || 'nothing'}${side.reading?.morphs ? `; ${side.reading.morphs.movingTested.length} of ${side.reading.morphs.vertexMorphs} vertex morphs move a tested triangle and were not driven` : ''}.`)
    }
    lines.push('', '| Measure | Baseline | Candidate |', '| --- | --- | --- |')
    for (const row of entry.regression) {
      const show = (value: ComparisonValue, side: PackageCase['sides']['baseline']) => {
        const measured = side.reading !== null && measuredAll(side.reading, row.needs)
        if (value === null)
          return !measured ? 'unmeasured' : row.needs.includes('movement') && side.reading!.injectedFaults.length ? 'detector check' : 'none'
        const shown = typeof value === 'string' ? value : row.unit ? formatValue(value, row.unit as WorstMoment['unit']) : String(Number(value.toFixed(4)))
        return measured ? shown : `${shown} (incomplete)`
      }
      lines.push(`| ${row.measure} | ${show(row.baseline, baseline)} | ${show(row.candidate, candidate)} |`)
    }
    lines.push('', '| Side | Kind | Part | Value | Peak | Window | Other side | Address | Clips |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- |')
    for (const moment of entry.moments) {
      lines.push(`| ${moment.side} | ${WORST_KIND_NAMES[moment.kind]}${moment.injected ? ' (injected, measure only)' : ''} | ${moment.part} | ${formatValue(moment.value, moment.unit)} | frame ${moment.window.peak}, ${seconds(moment.peak, entry.hz)} | ${moment.window.from}–${moment.window.to} | ${matchText(moment, entry.hz)} | \`${moment.address}\` | ${moment.clips ? `${moment.clips.realTime}, ${moment.clips.frames}, ${moment.clips.peak}` : 'not rendered'} |`)
    }
    const clips = notes.clips?.get(entry.replay)
    if (entry.ordinary)
      lines.push('', `Ordinary motion for comparison: run frames ${entry.ordinary.from}–${entry.ordinary.to}${entry.ordinary.overlaps ? `, which still overlaps ${entry.ordinary.overlaps} ranked interval(s): no window of the run is clear of them` : ''}, \`${entry.ordinary.address}\`${clips?.ordinary ? `, ${clips.ordinary}` : ''}.`)
    if (clips)
      lines.push('', `Clips drawn on the textured model by the review page with WebGL renderer ${clips.renderer}; each shows both sides and the transport row with the run frame. A real-time clip keeps its peak frame; the frame-by-frame clip shows up to 15 recorded frames on each side of it.`)
    for (const side of [baseline, candidate]) {
      for (const untimed of side.reading?.untimed ?? [])
        lines.push('', `Untimed on side ${side.key.toUpperCase()}: ${WORST_KIND_NAMES[untimed.kind]}, ${untimed.part}, ${formatValue(untimed.value, untimed.unit)} (${untimed.reason}).`)
    }
    lines.push('', 'Reproduce:', '', '```sh', ...entry.reproduce, '```')
  }
  return `${lines.join('\n')}\n`
}
