import type { CostRun } from './compare'

import { describe, expect, it } from 'vitest'

import { compareScenario } from './compare'
import { costReportLine, machineLabel, parseCostReportLines, renderCostReport } from './report'

const tip = 'a'.repeat(40)
const base = 'b'.repeat(40)

function run(stages: Record<string, number>): CostRun {
  return { scenario: 'walk', scenarioVersion: 1, seed: 1, warmupSeconds: 5, frames: 900, stages }
}

describe('cost report line', () => {
  it('reads back the line it writes', () => {
    const line = { verdict: 'off' as const, tip, base, machine: 'linux x64, AMD Ryzen 9 (16 cores)' }
    expect(parseCostReportLines(`Intro\n\n${costReportLine(line)}\n\nAccepted cost: worth it`)).toEqual([line])
  })

  it('ignores a line with a short sha', () => {
    expect(parseCostReportLines(`Cost check: ok, tip abc123 against base ${base} on linux x64, cpu (pnpm perf:cost check)`)).toEqual([])
  })
})

describe('machineLabel', () => {
  it('collapses the CPU model spacing', () => {
    expect(machineLabel({ platform: 'darwin', arch: 'arm64', cpuModel: 'Apple  M2 ' })).toBe('darwin arm64, Apple M2')
  })
})

describe('renderCostReport', () => {
  it('starts with the report line and names the step that is off', () => {
    const comparison = compareScenario([run({ 'physics.update': 14, 'locomotion': 0.4 })], [run({ 'physics.update': 14, 'locomotion': 1.4 })])
    const report = renderCostReport({ verdict: 'off', tip, base, machine: 'linux x64, cpu', model: { name: 'model.pmx', fingerprint: 'f1' }, comparisons: [comparison] })
    expect(parseCostReportLines(report)).toEqual([{ verdict: 'off', tip, base, machine: 'linux x64, cpu' }])
    expect(report.split('\n')[0]).toBe(costReportLine({ verdict: 'off', tip, base, machine: 'linux x64, cpu' }))
    expect(report).toContain('Off: frame step `locomotion` rose from 0.40 ms to 1.40 ms (3.50x).')
  })
})
