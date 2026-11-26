/** The stages that moved in one direction, as `attributeStages` reports them. */
export interface BenchMarkdownAttribution {
  readonly timed: boolean
  readonly noStageMoved: boolean
  readonly stages: readonly { readonly id: string, readonly deltaMsPerFrame: number }[]
}

/**
 * The part of a `compareBenchRefs` scenario that a pull request shows. `BenchScenarioComparison` satisfies it, and so
 * does the JSON that `pnpm perf compare --bench --json` prints.
 */
export interface BenchMarkdownScenario {
  readonly scenario: string
  readonly status: 'compared' | 'refused'
  readonly refusals?: readonly { readonly reason: string, readonly detail: string }[]
  readonly comparisons?: readonly {
    readonly metric: string
    readonly medianA: number
    readonly medianB: number
    readonly difference: number
    readonly practicalFloor: number
    readonly verdict: 'regression' | 'improvement' | 'within-noise'
    readonly lowConfidence: boolean
    readonly stale: boolean
  }[]
  readonly attribution?: { readonly regression: BenchMarkdownAttribution, readonly improvement: BenchMarkdownAttribution }
}

const signed = (value: number) => `${value >= 0 ? '+' : ''}${value.toFixed(2)}`

function attributionText(attribution: BenchMarkdownAttribution): string {
  if (!attribution.timed)
    return 'stage timings not recorded for this scenario'
  if (attribution.noStageMoved)
    return 'no timed stage moved: the cost is outside the timed stages'
  return attribution.stages.map(stage => `${stage.id} ${signed(stage.deltaMsPerFrame)} ms/frame`).join(', ')
}

/**
 * A Markdown table of base and tip medians, differences, practical floors, and verdicts, with `lowConfidence` and
 * `stale` kept next to the verdict they qualify. Refused scenarios get a row with their reasons, and each regression
 * or improvement is followed by its stage attribution, which is informational.
 */
export function formatBenchMarkdown(scenarios: readonly BenchMarkdownScenario[]): string {
  const rows: string[] = []
  const notes: string[] = []
  for (const scenario of scenarios) {
    if (scenario.status === 'refused') {
      const reasons = (scenario.refusals ?? []).map(refusal => `${refusal.reason} (${refusal.detail})`).join('; ')
      rows.push(`| ${scenario.scenario} | - | - | - | - | - | refused: ${reasons} |`)
      continue
    }
    for (const result of scenario.comparisons ?? []) {
      const flags = [result.lowConfidence ? 'lowConfidence' : '', result.stale ? 'stale' : ''].filter(Boolean)
      rows.push(`| ${scenario.scenario} | ${result.metric} | ${result.medianA.toFixed(2)} | ${result.medianB.toFixed(2)} | ${signed(result.difference)} | ${result.practicalFloor} | ${result.verdict}${flags.length > 0 ? ` (${flags.join(', ')})` : ''} |`)
      if (result.verdict !== 'within-noise' && scenario.attribution)
        notes.push(`- ${scenario.scenario} ${result.metric} ${result.verdict}, stage attribution (informational): ${attributionText(scenario.attribution[result.verdict])}`)
    }
  }
  return [
    '| Scenario | Metric | Base median | Tip median | Difference | Floor | Verdict |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...rows,
    ...(notes.length > 0 ? ['', ...notes] : []),
  ].join('\n')
}
