import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { PhysicsReferenceReport } from '../physics-reference/report'

import process from 'node:process'

import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

import { errorMessageFrom } from '@moeru/std'

import { fixtures } from '../physics-reference/fixtures'
import { buildPhysicsReferenceReport, DEFAULT_RESOLUTIONS } from '../physics-reference/report'

export const usage = 'Usage: lab:motion3d physics-reference [--fixture <id>]... [--resolutions <n,n,...>] [--out <report.json>]'
const DEFAULT_OUT = '.temp/physics-reference/report.json'

/**
 * Compares the secondary solver with the offline reference on the synthetic fixtures and writes the report. It measures
 * and never judges: the exit code says only whether the comparison ran.
 */
export async function physicsReferenceMotion3d(args: string[], context: Motion3dCliContext): Promise<number> {
  const only: string[] = []
  let resolutions: number[] = [...DEFAULT_RESOLUTIONS]
  let out = resolve(context.repoRoot, DEFAULT_OUT)
  for (let k = 0; k < args.length; k++) {
    const value = args[k + 1]
    if (args[k] === '--fixture' && value !== undefined) {
      only.push(value)
      k++
    }
    else if (args[k] === '--resolutions' && value !== undefined) {
      resolutions = value.split(',').map(Number)
      k++
    }
    else if (args[k] === '--out' && value !== undefined) {
      out = resolve(context.cwd, value)
      k++
    }
    else {
      console.error(usage)
      return 2
    }
  }
  const known = fixtures().map(fixture => fixture.id)
  const unknown = only.filter(id => !known.includes(id))
  if (unknown.length > 0) {
    console.error(`lab:motion3d physics-reference: unknown fixture ${unknown.join(', ')}; known: ${known.join(', ')}`)
    return 2
  }
  let report: PhysicsReferenceReport
  try {
    report = buildPhysicsReferenceReport({ resolutions, only })
  }
  catch (error) {
    console.error(`lab:motion3d physics-reference: ${errorMessageFrom(error) ?? 'failed'}`)
    return 2
  }
  // Run facts stay outside the digest, so the same build gives the same digest on every run.
  const run = {
    revision: git(context.repoRoot, ['rev-parse', 'HEAD']),
    dirty: git(context.repoRoot, ['status', '--porcelain', '--untracked-files=no']) !== '',
    node: process.version,
    command: ['pnpm lab:motion3d physics-reference', ...args].join(' '),
  }
  await mkdir(dirname(out), { recursive: true })
  await writeFile(out, `${JSON.stringify({ ...report, run }, null, 2)}\n`)
  for (const line of summary(report))
    console.info(line)
  console.info(`digest ${report.digest}`)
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

/** One line per fixture with its headline readings and any flags. */
function summary(report: PhysicsReferenceReport): string[] {
  return report.fixtures.flatMap((fixture) => {
    const flags: string[] = 'flags' in fixture.numerical ? fixture.numerical.flags : []
    let line: string
    switch (fixture.kind) {
      case 'pendulum':
        line = `max angle error vs closed form: solver ${fixed(fixture.solver.maxAngleError)} rad, reference ${fixed(fixture.reference.maxAngleError)} rad; period solver ${fixed(fixture.solver.period)} s, closed form ${fixed(fixture.analytic.period)} s`
        break
      case 'chain':
        line = `tip delta max ${fixed(fixture.comparison.maxTipDelta)} (${fixed(fixture.comparison.maxTipDeltaShare * 100)}% of chain); peak swing solver ${fixed(fixture.solver.peakSwing)}, reference ${fixed(fixture.reference.peakSwing)}; settle solver ${fixed(fixture.solver.settleTimeAfterMotion)} s, reference ${fixed(fixture.reference.settleTimeAfterMotion)} s; reference uncertainty ${fixed(fixture.numerical.uncertainty)}`
        break
      case 'contact':
        line = `${fixture.classification}: solver substep states touching ${fixture.solver.overlappingSubstepStates}, between-step misses ${fixture.solver.betweenStepMisses.length}, solver response ${fixture.solverResponse}; reference contact ${JSON.stringify(fixture.reference.contactIntervals.map(interval => interval.map(fixed)))}`
    }
    return [`${fixture.id}: ${line}`, ...flags.map(flag => `  flag: ${flag}`)]
  })
}

function fixed(value: unknown): string {
  return typeof value === 'number' ? Number(value.toPrecision(4)).toString() : String(value)
}
