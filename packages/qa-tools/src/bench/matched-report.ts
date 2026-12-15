import type { BenchRunRecord } from '@proj-airi/stage-shared/perf/usage'

import type { MatchedCase, MatchedSide, SideReadings } from './matched'
import type { MeasuredWindows } from './summarize'

/** A checkout one side ran: its commit and tree, so a reference rebuilt by cherry-pick can be proven identical. */
export interface MatchedCheckout {
  readonly sha: string
  readonly tree: string
  /** Each `--require` commit and whether the checkout contains it. */
  readonly contains: Readonly<Record<string, boolean>>
}

/** `matched.json`: labels, hashes and numbers only. Model paths, checkout paths and run logs stay in the run folders. */
export interface MatchedReport {
  readonly kind: 'qa-bench-matched'
  readonly version: 1
  readonly matrix: string
  readonly physicsBackend: 'secondary'
  readonly startedAt: string
  readonly finishedAt: string | null
  readonly sides: Readonly<Record<MatchedSide, MatchedCheckout>>
  /** The host of the first record: platform, CPU model, cores, memory and GPU labels, no host name. */
  readonly host: BenchRunRecord['host'] | null
  readonly displays: readonly MeasuredWindows['displays'][number][]
  readonly cases: readonly { readonly rig: string, readonly modelFingerprint: string, readonly scenario: string, readonly result: MatchedCase }[]
  /** Why the bench stopped early, when it did. */
  readonly stopped: string | null
}

const fixed = (value: number | null, digits: number) => value === null ? '-' : value.toFixed(digits)

function sideCells(readings: SideReadings): string[] {
  return [
    String(readings.validRuns),
    fixed(readings.medianFps, 1),
    fixed(readings.medianP95FrameMsApprox, 2),
    fixed(readings.medianP95IntervalMs, 2),
    readings.medianOverBudgetShare === null ? '-' : `${fixed(readings.medianFramesOverBudget, 0)} (${(100 * readings.medianOverBudgetShare).toFixed(1)} %)`,
    fixed(readings.worstStallMs, 1),
  ]
}

/** The report as Markdown: one row per case, group and side, then every excluded launch with its reason. */
export function formatMatchedReport(report: MatchedReport): string {
  const lines = [
    `# Matched ${report.physicsBackend} bench (${report.matrix})`,
    '',
    `Reference ${report.sides.reference.sha.slice(0, 9)} (tree ${report.sides.reference.tree.slice(0, 9)}), candidate ${report.sides.candidate.sha.slice(0, 9)} (tree ${report.sides.candidate.tree.slice(0, 9)}).`,
    ...Object.entries(report.sides.reference.contains).map(([commit]) => `Contains ${commit}: reference ${report.sides.reference.contains[commit] ? 'yes' : 'NO'}, candidate ${report.sides.candidate.contains[commit] ? 'yes' : 'NO'}.`),
    report.host ? `Host: ${report.host.platform} ${report.host.arch}, ${report.host.cpuModel}, ${report.host.cores} cores, ${Math.round(report.host.totalMemKb / 1024 / 1024)} GiB, GPU ${report.host.gpu ?? 'unknown'}.` : 'Host: no valid record.',
    `Display: ${report.displays.map(display => `${display.width}x${display.height} at scale ${display.scale}, ${display.refreshHz} Hz`).join('; ') || 'not recorded'}.`,
    ...(report.stopped ? ['', `**Stopped early:** ${report.stopped}`] : []),
    '',
    '| rig | scenario | verdict | fps | exact p95 | group | side | valid | median fps | p95 approx ms | p95 exact ms | frames > 16.67 ms | worst stall ms |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ]
  const excluded: string[] = []
  for (const { rig, scenario, result } of report.cases) {
    for (const { judgement } of result.groups) {
      for (const side of ['reference', 'candidate'] as const) {
        const head = side === 'reference' && judgement.group === 1 ? [rig, scenario, result.verdict, result.metrics.fps, result.metrics.p95IntervalMs] : ['', '', '', '', '']
        const verdicts = side === 'candidate'
          ? Object.values(judgement.metrics).map(metric => metric.status === 'compared' ? metric.verdict : 'incomparable').join(' / ')
          : ''
        lines.push(`| ${[...head, `${judgement.group}${verdicts ? ` (${verdicts})` : ''}`, side, ...sideCells(judgement.sides[side])].join(' | ')} |`)
        excluded.push(...judgement.sides[side].excluded.map(entry => `- ${rig} ${scenario} group ${judgement.group} ${side} run ${entry.run}: ${entry.reason}`))
      }
    }
  }
  lines.push('', 'Excluded launches:', '', ...(excluded.length > 0 ? excluded : ['- none']))
  return `${lines.join('\n')}\n`
}
