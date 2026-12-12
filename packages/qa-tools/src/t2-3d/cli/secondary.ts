import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { ClearanceModel } from '../clearance/results'
import type { HeadlessMMDSolver } from '../runner/loader'
import type { SecondaryCostRun, SecondaryRunRow, SecondarySweep } from '../secondary/sweep'

import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { loadavg } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { errorMessageFrom } from '@moeru/std'

import { readGitStateFromRepo } from '../../evidence/run'
import { modelsFromList } from '../clearance/results'
import { performerSha256 } from '../performer-digest'
import { parsePoseRecording, POSE_RECORDING_FILES } from '../pose-recording'
import { isHeadlessMMDSolver } from '../runner/loader'
import { COST_RUNS, COST_SCENARIO, formatSweep, GATE_RUN, GATE_SCENARIOS, secondaryCostRun, secondaryRigRow, secondaryRunRow, sweepFailures } from '../secondary/sweep'
import { Refusal, runChild } from './clearance'
import { printGate, readSweepFile } from './secondary-gate'

const usage = 'Usage: qa:motion3d secondary --list <file> --out <new directory> [--solver bullet|secondary] [--backend <label>] [--parallel 1-2] [--compare <Bullet secondary.json or baseline.json>]'
/** Each measured run is a heavy check; the sweep shares the machine, so it runs at most two at once. */
const MAX_PARALLEL = 2

interface Options {
  readonly models: readonly ClearanceModel[]
  readonly out: string
  readonly solver: HeadlessMMDSolver
  readonly backend: string
  readonly parallel: number
  readonly compare: string | null
}

async function parseOptions(args: readonly string[], cwd: string): Promise<Options> {
  const { values } = parseArgs({ args: [...args], strict: true, allowPositionals: false, options: {
    list: { type: 'string' },
    out: { type: 'string' },
    solver: { type: 'string', default: 'bullet' },
    backend: { type: 'string' },
    parallel: { type: 'string', default: String(MAX_PARALLEL) },
    compare: { type: 'string' },
  } })
  if (!values.list || !values.out)
    throw new Refusal(usage)
  const out = resolve(cwd, values.out)
  if (existsSync(out))
    throw new Refusal(`--out already exists: ${out}`)
  const parallel = Number(values.parallel)
  if (!Number.isSafeInteger(parallel) || parallel < 1 || parallel > MAX_PARALLEL)
    throw new Refusal(`--parallel must be 1 to ${MAX_PARALLEL}`)
  if (!isHeadlessMMDSolver(values.solver))
    throw new Refusal('--solver must be bullet or secondary')
  const backend = values.backend ?? values.solver
  if (!/^[\w-]+$/.test(backend))
    throw new Refusal('--backend must be a name of letters, digits, - and _')
  // Read before the sweep, so a wrong file is a refusal and not a failure after an hour of runs.
  const compare = values.compare === undefined ? null : resolve(cwd, values.compare)
  if (compare)
    await readSweepFile(compare)
  const list = resolve(cwd, values.list)
  let models: ClearanceModel[]
  try {
    models = modelsFromList(await readFile(list, 'utf8'), dirname(list))
  }
  catch (error) {
    throw new Refusal(`--list ${list}: ${errorMessageFrom(error) ?? 'unreadable'}`)
  }
  const missing = models.filter(model => !existsSync(model.path))
  if (!models.length || missing.length)
    throw new Refusal(models.length ? `model files not found: ${missing.map(model => model.path).join(', ')}` : 'the list names no model')
  return { models, out, solver: values.solver, backend, parallel, compare }
}

async function readJson(path: string): Promise<unknown> {
  if (!existsSync(path))
    return null
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  }
  catch (error) {
    return { unreadable: errorMessageFrom(error) ?? 'unreadable' }
  }
}

/** The performer digest of a run's pose recording, or null when it has none or it does not parse. */
async function readPerformer(dir: string): Promise<string | null> {
  try {
    const header = JSON.parse(await readFile(join(dir, POSE_RECORDING_FILES.header), 'utf8'))
    return performerSha256(parsePoseRecording(header, await readFile(join(dir, POSE_RECORDING_FILES.data))))
  }
  catch {
    return null
  }
}

/** One gate run of one model, in its own process; `secondary` adds the measures, a cost run goes without them. */
async function runOne(model: ClearanceModel, scenario: string, name: string, secondary: boolean, options: Options, signal: AbortSignal) {
  const run = join('runs', name)
  const args = ['--model', model.path, '--scenario', scenario, '--seed', String(GATE_RUN.seed), '--seconds', String(GATE_RUN.seconds), '--warmup', String(GATE_RUN.warmup), '--solver', options.solver, '--out', join(options.out, run)]
  const exitCode = await runChild(secondary ? [...args, '--secondary'] : args, join(options.out, 'logs', `${name}.log`), signal)
  return { run, exitCode, summary: await readJson(join(options.out, run, 'summary.json')), performerSha256: await readPerformer(join(options.out, run)) }
}

/**
 * `qa:motion3d secondary`: the gate runs of the secondary solver on every model of a list. Each gate scenario runs once
 * with `--secondary`, at most two at a time; then `walk` runs three more times without the measures, one at a time, for
 * the `physics.update` cost. Writes `secondary.json`, which holds labels and numbers and no path, and prints the table.
 * `--solver` picks the backend every run simulates on. With `--compare`, prints the cutover gate against that Bullet
 * sweep after the table. Exit 0 when every run was measured, every `walk` run gave one performer digest and every gate
 * line passed, 1 otherwise, 2 on a refusal, 130 when interrupted.
 */
export async function secondaryMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  try {
    const options = await parseOptions(args, context.cwd)
    const git = readGitStateFromRepo(context.repoRoot)
    await mkdir(join(options.out, 'logs'), { recursive: true })
    const jobs = options.models.flatMap(model => GATE_SCENARIOS.map(scenario => ({ model, scenario })))
    console.info(`qa:motion3d secondary: ${options.backend}, ${jobs.length} measured runs at most ${options.parallel} at a time, then ${options.models.length * COST_RUNS} ${COST_SCENARIO} cost runs one at a time`)
    const measured = new Map<string, SecondaryRunRow>()
    let next = 0
    const worker = async () => {
      while (next < jobs.length && !context.signal.aborted) {
        const { model, scenario } = jobs[next++]
        const row = secondaryRunRow({ scenario, ...await runOne(model, scenario, `${model.label}--${scenario}`, true, options, context.signal) })
        measured.set(`${model.label}\t${scenario}`, row)
        console.info(`${model.label} ${scenario}: ${row.secondary ? 'measured' : `failed (exit ${row.exitCode}): ${row.error}`}`)
      }
    }
    await Promise.all(Array.from({ length: options.parallel }, worker))
    // The cost runs take the machine one at a time, after every measured run, so no run of the sweep competes with them.
    const before = loadavg()
    const cost = new Map<string, { runs: SecondaryCostRun[], digests: (string | null)[] }>()
    for (const model of options.models) {
      const rig = { runs: [] as SecondaryCostRun[], digests: [] as (string | null)[] }
      for (let index = 1; index <= COST_RUNS && !context.signal.aborted; index++) {
        const finished = await runOne(model, COST_SCENARIO, `${model.label}--cost-${index}`, false, options, context.signal)
        rig.runs.push(secondaryCostRun(finished))
        rig.digests.push(finished.performerSha256)
      }
      cost.set(model.label, rig)
    }
    const after = loadavg()
    if (context.signal.aborted)
      return 130
    const rigs = options.models.map(model => secondaryRigRow(
      model.label,
      GATE_SCENARIOS.flatMap(scenario => measured.get(`${model.label}\t${scenario}`) ?? []),
      cost.get(model.label)?.runs ?? [],
      cost.get(model.label)?.digests ?? [],
    ))
    const sweep: SecondarySweep = {
      kind: 'motion3d-secondary-sweep',
      version: 2,
      backend: options.backend,
      solver: options.solver,
      gitSha: git.gitSha,
      dirty: git.dirty,
      ...GATE_RUN,
      scenarios: [...GATE_SCENARIOS],
      costRuns: COST_RUNS,
      costLoad: { before, after },
      rigs,
    }
    await writeFile(join(options.out, 'secondary.json'), `${JSON.stringify(sweep, null, 2)}\n`)
    console.info(formatSweep(rigs))
    const failures = sweepFailures(rigs)
    failures.forEach(failure => console.error(`qa:motion3d secondary: ${failure}`))
    console.info(`results: ${join(options.out, 'secondary.json')}`)
    const gate = options.compare ? printGate(sweep, await readSweepFile(options.compare)) : true
    return failures.length || !gate ? 1 : 0
  }
  catch (error) {
    if (context.signal.aborted)
      return 130
    const refused = error instanceof Refusal || (error instanceof TypeError && 'code' in error && String(error.code).startsWith('ERR_PARSE_ARGS'))
    console.error(`qa:motion3d secondary: ${errorMessageFrom(error) ?? 'unknown failure'}`)
    return refused ? 2 : 1
  }
}
