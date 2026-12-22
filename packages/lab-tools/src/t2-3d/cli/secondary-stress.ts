import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { Fault, StressReport } from '../secondary-stress/report'

import process from 'node:process'

import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

import { errorMessageFrom } from '@moeru/std'

import { allCases, buildStressReport, DEFAULT_RATES, FAULTS } from '../secondary-stress/report'

export const usage = 'Usage: lab:motion3d secondary-stress [--list] [--case <case or rig>]... [--seed <n>] [--rates <hz,hz,...>] [--fault drop-collider-pairs] [--out <report.json>]'
const DEFAULT_OUT = '.temp/secondary-stress/report.json'

/**
 * Drives the secondary solver through generated movements on the synthetic rigs and writes the report. It measures and
 * never judges: the exit code says only whether the run finished.
 */
export async function secondaryStressMotion3d(args: string[], context: Motion3dCliContext): Promise<number> {
  const only: string[] = []
  let seed = 1
  let rates: number[] = [...DEFAULT_RATES]
  let fault: Fault | undefined
  let out = resolve(context.repoRoot, DEFAULT_OUT)
  for (let k = 0; k < args.length; k++) {
    const flag = args[k]
    if (flag === '--list') {
      for (const stressCase of allCases())
        console.info(stressCase.id)
      return 0
    }
    const value = args[++k]
    if (flag === '--case' && value !== undefined) {
      only.push(value)
    }
    else if (flag === '--seed' && value !== undefined) {
      seed = Number(value)
    }
    else if (flag === '--rates' && value !== undefined) {
      rates = value.split(',').map(Number)
    }
    else if (flag === '--fault' && (FAULTS as readonly (string | undefined)[]).includes(value)) {
      fault = value as Fault
    }
    else if (flag === '--out' && value !== undefined) {
      out = resolve(context.cwd, value)
    }
    else {
      console.error(usage)
      return 2
    }
  }
  let built: ReturnType<typeof buildStressReport>
  try {
    built = buildStressReport({ seed, rates, only, fault })
  }
  catch (error) {
    console.error(`lab:motion3d secondary-stress: ${errorMessageFrom(error) ?? 'failed'}`)
    return 2
  }
  // Run facts and timings stay outside the digest, so the same build gives the same digest on every run.
  const run = {
    revision: git(context.repoRoot, ['rev-parse', 'HEAD']),
    dirty: git(context.repoRoot, ['status', '--porcelain', '--untracked-files=no']) !== '',
    node: process.version,
    command: ['pnpm lab:motion3d secondary-stress', ...args].join(' '),
    timingsMs: built.timings,
  }
  await mkdir(dirname(out), { recursive: true })
  await writeFile(out, `${JSON.stringify({ ...built.report, run }, null, 2)}\n`)
  for (const line of summary(built.report))
    console.info(line)
  console.info(`digest ${built.report.digest}`)
  console.info(`report ${out}`)
  return 0
}

function git(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  }
  catch {
    return null
  }
}

/** One line per case and rate: penetration episodes, the largest swing and tip speed, and agreement with 60 Hz. */
function summary(report: StressReport): string[] {
  return report.cases.flatMap(stressCase => stressCase.byRate.map((rate) => {
    const { first, worst } = rate.penetration
    const swing = Math.max(...rate.chains.map(chain => chain.peakSwingShare))
    const speed = Math.max(...rate.chains.map(chain => chain.peakTipSpeed))
    const parts = [
      `${stressCase.id} ${rate.hz}Hz`,
      `episodes ${rate.penetration.episodes}${first ? ` first ${fixed(first.start)}-${fixed(first.end)}s (${first.pair})` : ''}${worst ? ` worst ${fixed(worst.peakDepthShareOfRadius * 100)}% of radius at ${fixed(worst.peakAt)}s (${worst.pair})` : ''}`,
      `swing ${fixed(swing * 100)}% of chain`,
      `tip speed ${fixed(speed)}`,
    ]
    if (rate.againstBaseline)
      parts.push(`vs ${report.settings.baselineHz}Hz ${fixed(rate.againstBaseline.largestTipOffsetDifferenceShare * 100)}% of chain`)
    if (stressCase.reference.supported) {
      const reference = stressCase.reference.byRate.find(entry => entry.hz === rate.hz)
      if (reference)
        parts.push(`vs reference ${fixed(reference.largestTipDifferenceShare * 100)}%${reference.resolved ? '' : ' (unresolved)'}`)
    }
    return parts.join(' | ')
  }))
}

function fixed(value: number): string {
  return Number(value.toPrecision(3)).toString()
}
