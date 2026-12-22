import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { SavedReport, SettingsReport } from '../secondary-settings/compare'
import type { SettingsConfig } from '../secondary-settings/settings'

import os from 'node:os'
import process from 'node:process'

import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

import { errorMessageFrom } from '@moeru/std'

import { buildSettingsReport, mergeSettingsReports } from '../secondary-settings/compare'
import { BASELINE, DEFAULT_CONFIGS, parseConfig } from '../secondary-settings/settings'
import { allCases } from '../secondary-stress/report'

export const usage = 'Usage: lab:motion3d secondary-settings [--list] [--case <case or rig>]... [--seed <n>] [--rates <hz,hz,...>] [--config <name:key=value,...> | --config baseline]... [--repeats <n>] [--out <report.json>]\n       lab:motion3d secondary-settings --merge <report.json> <report.json>... [--out <report.json>]'
const DEFAULT_OUT = '.temp/secondary-settings/report.json'
const DEFAULT_REPEATS = 2

function git(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  }
  catch {
    return null
  }
}

/**
 * `lab:motion3d secondary-settings`: runs the baseline and each configuration on the same stress inputs and writes a
 * side-by-side comparison. Exit 0 when the report is written and every repeat matched, 1 when a repeat read
 * differently, 2 on a usage error or a refused merge.
 */
export async function secondarySettingsMotion3d(args: string[], context: Motion3dCliContext): Promise<number> {
  const only: string[] = []
  const configs: SettingsConfig[] = []
  const merging = args.includes('--merge')
  const merge: string[] = []
  let baselineOnly = false
  let seed = 1
  let rates = [60]
  let repeats = DEFAULT_REPEATS
  let out = resolve(context.repoRoot, DEFAULT_OUT)
  try {
    for (let k = 0; k < args.length; k++) {
      const flag = args[k]
      if (merging && flag !== '--merge' && flag !== '--out')
        throw new Error(`--merge reads saved reports and cannot use ${flag}`)
      if (flag === '--list') {
        for (const stressCase of allCases())
          console.info(stressCase.id)
        return 0
      }
      if (flag === '--merge') {
        while (k + 1 < args.length && !args[k + 1].startsWith('--'))
          merge.push(resolve(context.cwd, args[++k]))
        continue
      }
      const value = args[++k]
      if (value === undefined || value.startsWith('--'))
        throw new Error(`${flag} needs a value`)
      if (flag === '--case')
        only.push(value)
      else if (flag === '--seed')
        seed = Number(value)
      else if (flag === '--rates')
        rates = value.split(',').map(Number)
      else if (flag === '--repeats')
        repeats = Number(value)
      else if (flag === '--config' && value === BASELINE)
        baselineOnly = true
      else if (flag === '--config')
        configs.push(parseConfig(value))
      else if (flag === '--out')
        out = resolve(context.cwd, value)
      else
        throw new Error(`unknown flag ${flag}`)
    }
    if (merging && merge.length < 2)
      throw new Error('--merge needs at least two reports')
    if (merge.includes(out))
      throw new Error('--out would overwrite a source report')
    if (baselineOnly && configs.length > 0)
      throw new Error('--config baseline runs the baseline alone; leave out the other configurations')
  }
  catch (error) {
    console.error(`lab:motion3d secondary-settings: ${errorMessageFrom(error) ?? 'bad arguments'}`)
    console.error(usage)
    return 2
  }

  const revision = git(context.repoRoot, ['rev-parse', 'HEAD'])
  const dirty = git(context.repoRoot, ['status', '--porcelain', '--untracked-files=no'])
  const command = ['pnpm lab:motion3d secondary-settings', ...args].join(' ')
  let report: SettingsReport
  let run: Record<string, unknown>
  let code = 0
  try {
    if (merging) {
      const saved: SavedReport[] = await Promise.all(merge.map(async (path) => {
        const { run: _run, ...savedReport } = JSON.parse(await readFile(path, 'utf8')) as SettingsReport & { run: unknown }
        return { path, report: savedReport }
      }))
      report = mergeSettingsReports(saved)
      run = { command, merged: saved.map(entry => ({ path: entry.path, digest: entry.report.digest })), timings: 'kept in each merged report' }
    }
    else {
      const build = { revision, dirty: dirty === null ? null : dirty !== '' }
      const built = buildSettingsReport({ seed, rates, only, configs: baselineOnly ? [] : configs.length > 0 ? configs : [...DEFAULT_CONFIGS], repeats, build })
      report = built.report
      code = report.determinism.identical ? 0 : 1
      run = {
        node: process.version,
        cpu: os.cpus()[0]?.model ?? null,
        loadAverage: os.loadavg().map(value => Number(value.toFixed(2))),
        command,
        timings: built.timings,
      }
    }
  }
  catch (error) {
    console.error(`lab:motion3d secondary-settings: ${errorMessageFrom(error) ?? 'failed'}`)
    return 2
  }
  await mkdir(dirname(out), { recursive: true })
  await writeFile(out, `${JSON.stringify({ ...report, run }, null, 2)}\n`)
  for (const line of summary(report))
    console.info(line)
  if (code !== 0)
    console.error('repeats read differently; see determinism')
  console.info(`digest ${report.digest}`)
  console.info(`report ${out}`)
  return code
}

const fixed = (value: number | null): string => value === null ? 'n/a' : Number(value.toPrecision(3)).toString()

/** One line per case, rate and configuration: contact, motion, settling and work against the baseline, and its highlights. */
function summary(report: SettingsReport): string[] {
  return report.comparisons.flatMap((group) => {
    const baseline = report.rows.find(row => row.case === group.case && row.hz === group.hz && row.key === '')
    if (!baseline)
      return [`${group.case} ${group.hz}Hz | ${group.missing.map(entry => entry.reason).join('; ')}`]
    const line = (name: string, row: typeof baseline, extra: string) => {
      const r = row.readings
      return `${group.case} ${group.hz}Hz ${name} | pen states ${r.contact.penetratingPairStates} worst ${fixed(r.contact.worstDepthShare * 100)}% | swing ${fixed(r.motion.peakSwingShare * 100)}% tip ${fixed(r.motion.peakTipSpeed)} | settle ${r.settling.slowest === null ? `never (${r.settling.unsettled.length})` : `${fixed(r.settling.slowest)}s`} | tests ${r.work.colliderTests + r.work.contactPairTests}${extra}`
    }
    return [
      line(BASELINE, baseline, ''),
      ...group.configs.map((entry) => {
        const row = report.rows.find(candidate => candidate.case === group.case && candidate.hz === group.hz && candidate.key === entry.key)!
        return line(entry.config, row, entry.highlights.length > 0 ? ` | ${entry.highlights.join(', ')}` : '')
      }),
    ]
  })
}
