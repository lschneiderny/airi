import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { ComparedResults } from '../clearance/results'
import type { GateLine } from '../secondary/gate'
import type { SecondarySweep } from '../secondary/sweep'

import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { errorMessageFrom } from '@moeru/std'

import * as v from 'valibot'

import { clearanceResultsSchema } from '../clearance/results'
import { CLEARANCE_SEEDS, clearanceGate, formatGate, formatReports, secondaryGate, sweepFileSchema } from '../secondary/gate'
import { Refusal } from './clearance'

const usage = 'Usage: qa:motion3d secondary-gate --solver <secondary.json> --bullet <secondary.json or baseline.json> [--clearance <clearance.json> --bullet-clearance <clearance.json>, once each for seeds 1, 2 and 3]'

async function readParsed<T extends v.GenericSchema>(schema: T, path: string, flag: string): Promise<v.InferOutput<T>> {
  try {
    return v.parse(schema, JSON.parse(await readFile(path, 'utf8')))
  }
  catch (error) {
    throw new Refusal(`${flag} ${path}: ${errorMessageFrom(error) ?? 'unreadable'}`)
  }
}

/** A `qa:motion3d secondary` sweep, or the `bullet` sweep of a baseline file. */
export function readSweepFile(path: string, flag = '--compare'): Promise<SecondarySweep> {
  return readParsed(sweepFileSchema, path, flag)
}

/** Prints the gate, the rig reader's reports and each failed line; true when every line passed. */
export function printGate(solver: SecondarySweep, bullet: SecondarySweep, clearance: readonly GateLine[] = []): boolean {
  const lines = [...secondaryGate(solver, bullet), ...clearance]
  const failed = lines.filter(line => !line.pass)
  console.info(`cutover gate: ${solver.backend} at ${solver.gitSha?.slice(0, 9) ?? 'unknown'}${solver.dirty ? ' (dirty)' : ''} against ${bullet.backend} at ${bullet.gitSha?.slice(0, 9) ?? 'unknown'}${bullet.dirty ? ' (dirty)' : ''}`)
  console.info(formatGate(lines))
  console.info(`\nrig reader:\n${formatReports(solver)}`)
  console.info(`\ncutover gate: ${failed.length ? `${failed.length} of ${lines.length} lines failed` : `all ${lines.length} lines pass`}`)
  return failed.length === 0
}

/**
 * `qa:motion3d secondary-gate`: compares a solver sweep with a Bullet sweep, and optionally the arm clearance sweeps of each seed,
 * and prints a verdict per rig, run and measure. Exit 0 when every line passes, 1 when one fails, 2 on a refusal.
 */
export async function secondaryGateMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  try {
    const { values } = parseArgs({ args: [...args], strict: true, allowPositionals: false, options: {
      'solver': { type: 'string' },
      'bullet': { type: 'string' },
      'clearance': { type: 'string', multiple: true, default: [] },
      'bullet-clearance': { type: 'string', multiple: true, default: [] },
    } })
    if (!values.solver || !values.bullet || values.clearance.length !== values['bullet-clearance'].length)
      throw new Refusal(usage)
    const solver = await readSweepFile(resolve(context.cwd, values.solver), '--solver')
    const bullet = await readSweepFile(resolve(context.cwd, values.bullet), '--bullet')
    let clearance: GateLine[] = []
    if (values.clearance.length > 0) {
      const read = (paths: readonly string[], flag: string) => Promise.all(paths.map((path): Promise<ComparedResults> => readParsed(clearanceResultsSchema, resolve(context.cwd, path), flag)))
      clearance = clearanceGate(await read(values.clearance, '--clearance'), await read(values['bullet-clearance'], '--bullet-clearance'), { seeds: CLEARANCE_SEEDS, rigs: solver.rigs.map(rig => rig.label) })
    }
    return printGate(solver, bullet, clearance) ? 0 : 1
  }
  catch (error) {
    const refused = error instanceof Refusal || (error instanceof TypeError && 'code' in error && String(error.code).startsWith('ERR_PARSE_ARGS'))
    console.error(`qa:motion3d secondary-gate: ${errorMessageFrom(error) ?? 'unknown failure'}`)
    return refused ? 2 : 1
  }
}
