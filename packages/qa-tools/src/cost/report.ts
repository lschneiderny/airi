import type { CostOff, CostRun, ScenarioComparison } from './compare'

/** The 60 Hz frame budget a starting profile is printed against. */
export const FRAME_BUDGET_MS = 1000 / 60

/** The facts the first line of a cost check report carries. */
export interface CostReportLine {
  readonly verdict: 'ok' | 'off'
  readonly tip: string
  readonly base: string
  readonly machine: string
}

const LINE = /^Cost check: (ok|off), tip ([0-9a-f]{40}) against base ([0-9a-f]{40}) on (.+?) \(pnpm perf:cost check\)\s*$/gm

/** The fixed first line of a report, which `pnpm evidence status` reads back with {@link parseCostReportLines}. */
export function costReportLine(line: CostReportLine): string {
  return `Cost check: ${line.verdict}, tip ${line.tip} against base ${line.base} on ${line.machine} (pnpm perf:cost check)`
}

/** Every report line in a pull request body, in order. */
export function parseCostReportLines(body: string): CostReportLine[] {
  return [...body.matchAll(LINE)].map(([, verdict, tip, base, machine]) => ({ verdict: verdict as 'ok' | 'off', tip, base, machine }))
}

/** Platform, architecture and CPU model, so a reader knows which absolute timings sit together. No host name. */
export function machineLabel(host: { readonly platform: string, readonly arch: string, readonly cpuModel: string }): string {
  const cpu = host.cpuModel.replace(/\s+/g, ' ').trim() || 'unknown CPU'
  return `${host.platform} ${host.arch}, ${cpu}`
}

/** The PMX a run used: its file name and the fingerprint `qa:bench` records for it. */
export interface CostModel {
  readonly name: string
  readonly fingerprint: string
}

const ms = (value: number) => `${value.toFixed(2)} ms`
const ratio = (base: number, tip: number) => base > 0 ? `${(tip / base).toFixed(2)}x` : tip > 0 ? 'new' : '1.00x'

function describeOff(off: CostOff): string {
  const what = off.rule === 'total' ? 'summed frame steps' : `frame step \`${off.id}\``
  return `${what} rose from ${ms(off.baseMs)} to ${ms(off.tipMs)} (${ratio(off.baseMs, off.tipMs)})`
}

/** How many frame steps each scenario table lists besides the sum and the steps that are off. */
const MOVED_STEPS = 3

function scenarioBlock(comparison: ScenarioComparison): string[] {
  if (comparison.status === 'not-compared')
    return [`### ${comparison.scenario}`, '', `Not compared: ${comparison.reason}.`]
  const offIds = new Set(comparison.off.flatMap(off => off.rule === 'step' ? [off.id] : []))
  const moved = Object.keys(comparison.base)
    .filter(id => !offIds.has(id))
    .sort((a, b) => Math.abs(comparison.tip[b] - comparison.base[b]) - Math.abs(comparison.tip[a] - comparison.base[a]))
    .slice(0, MOVED_STEPS)
  const rows = [...offIds, ...moved].map(id => `| \`${id}\` | ${ms(comparison.base[id])} | ${ms(comparison.tip[id])} | ${ratio(comparison.base[id], comparison.tip[id])} |`)
  return [
    `### ${comparison.scenario}`,
    '',
    '| Frame step | Base | Tip | Ratio |',
    '| --- | --- | --- | --- |',
    `| Sum | ${ms(comparison.baseTotalMs)} | ${ms(comparison.tipTotalMs)} | ${ratio(comparison.baseTotalMs, comparison.tipTotalMs)} |`,
    ...rows,
    ...comparison.off.map(off => `\nOff: ${describeOff(off)}.`),
  ]
}

/** The Markdown report a PR body carries. Its first line is {@link costReportLine}. */
export function renderCostReport(report: CostReportLine & { readonly model: CostModel, readonly comparisons: readonly ScenarioComparison[] }): string {
  return [
    costReportLine(report),
    '',
    `Median frame-step means of two alternated runs per side, model \`${report.model.name}\` (${report.model.fingerprint}). Absolute times hold on this machine only.`,
    '',
    ...report.comparisons.flatMap(comparison => [...scenarioBlock(comparison), '']),
  ].join('\n').trimEnd()
}

/** A starting profile: one run per cost scenario at one commit, printed against the frame budget. */
export function renderCostProfile(profile: { readonly sha: string, readonly machine: string, readonly model: CostModel, readonly runs: readonly CostRun[] }): string {
  const lines = [`Starting profile of ${profile.sha} on ${profile.machine}, model \`${profile.model.name}\` (${profile.model.fingerprint})`, '']
  for (const run of profile.runs) {
    const steps = Object.entries(run.stages).sort(([, a], [, b]) => b - a)
    const total = steps.reduce((sum, [, value]) => sum + value, 0)
    lines.push(`${run.scenario}: ${ms(total)} of the ${ms(FRAME_BUDGET_MS)} frame budget (${Math.round(total / FRAME_BUDGET_MS * 100)}%)`)
    const shown = steps.filter(([, value]) => value >= 0.005)
    for (const [id, value] of shown)
      lines.push(`  ${id.padEnd(28)} ${ms(value)}`)
    if (shown.length < steps.length)
      lines.push(`  ${steps.length - shown.length} more frame steps under 0.01 ms`)
    lines.push('')
  }
  return lines.join('\n').trimEnd()
}
