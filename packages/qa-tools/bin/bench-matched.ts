import type { MatchedCheckout, MatchedReport } from '../src/bench/matched-report'
import type { BenchScenario } from '../src/bench/matrix'
import type { BenchModel } from '../src/bench/run'

import process from 'node:process'

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { errorMessageFrom } from '@moeru/std'

import { assertQaDisplaySession } from '../../../scripts/dev-tools/qa-display-guard'
import { takeAllowHostSession } from '../../../scripts/dev-tools/qa-display-plan'
import { benchHistoryPath } from '../src/bench/history'
import { MATCHED_MATRIX, MATCHED_SCENARIOS, MatchedStop, runMatchedCase } from '../src/bench/matched'
import { formatMatchedReport } from '../src/bench/matched-report'
import { runBench } from '../src/bench/run'
import { modelFingerprint } from '../src/bench/summarize'
import { loadQaEnv } from '../src/env/load'
import { formatRunTimestamp } from '../src/evidence/run'
import { assertQaStoreReachable } from '../src/evidence/store'
import { refuseIfWorktreeBusy } from '../src/session/app-session'
import { modelsFromList } from '../src/t2-3d/clearance/results'

const USAGE = `Usage: pnpm qa:display run --name <name> -- pnpm qa:bench-matched --reference <checkout> --candidate <checkout>
  --list <rigs.tsv> [--rig <label>]... [--scenario <mmd-idle|mmd-talk|mmd-walk>]... [--require <commit>]... [--out <dir>]

Benches the reference and candidate apps on the secondary solver (the QA backend flag, development builds only),
per rig and scenario, alternating the sides until each has 3 valid runs, and judges fps and p95 frame time with the
bench rules. A regression runs a fresh group, and a third when the first two disagree. Both checkouts must be clean
and contain every --require commit. Runs, a private bench.jsonl, matched.json and matched.md go to --out (default
.temp/qa/<timestamp>-bench-matched). Exit codes: 0 every case passed, 1 a confirmed regression or an incomparable,
undecided or missing case, 2 invalid arguments or refused setup, 130 interrupted.`

class UsageError extends Error {}

const ownRepoRoot = resolve(import.meta.dirname, '../../..')

function git(repoRoot: string, ...args: string[]): string {
  return execFileSync('git', ['-C', repoRoot, ...args], { encoding: 'utf8' }).trim()
}

function checkout(path: string, require: readonly string[]): MatchedCheckout {
  if (!existsSync(join(path, 'apps/stage-tamagotchi/package.json')))
    throw new UsageError(`${path} is not an AIRI checkout`)
  if (git(path, 'status', '--porcelain', '--untracked-files=normal') !== '')
    throw new UsageError(`${path} has uncommitted changes or untracked files. Bench a clean commit.`)
  const contains = Object.fromEntries(require.map(commit => [commit, spawnSync('git', ['-C', path, 'merge-base', '--is-ancestor', commit, 'HEAD']).status === 0]))
  const missing = Object.entries(contains).filter(([, has]) => !has).map(([commit]) => commit)
  if (missing.length > 0)
    throw new UsageError(`${path} does not contain ${missing.join(', ')}`)
  return { sha: git(path, 'rev-parse', 'HEAD'), tree: git(path, 'rev-parse', 'HEAD^{tree}'), contains }
}

function parse(argv: readonly string[], cwd: string) {
  let values
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: {
        reference: { type: 'string' },
        candidate: { type: 'string' },
        list: { type: 'string' },
        rig: { type: 'string', multiple: true },
        scenario: { type: 'string', multiple: true },
        require: { type: 'string', multiple: true },
        out: { type: 'string' },
        help: { type: 'boolean', default: false },
      },
    }))
  }
  catch (error) {
    throw new UsageError(errorMessageFrom(error) ?? 'invalid arguments')
  }
  if (values.help)
    return null
  if (!values.reference || !values.candidate || !values.list)
    throw new UsageError('--reference, --candidate and --list are required')
  const reference = resolve(cwd, values.reference)
  const candidate = resolve(cwd, values.candidate)
  if (reference === candidate)
    throw new UsageError('--reference and --candidate must be different checkouts')
  const listPath = resolve(cwd, values.list)
  let rigs: ReturnType<typeof modelsFromList>
  try {
    rigs = modelsFromList(readFileSync(listPath, 'utf8'), dirname(listPath))
  }
  catch (error) {
    throw new UsageError(`--list ${values.list}: ${errorMessageFrom(error) ?? 'unreadable'}`)
  }
  if (rigs.length === 0)
    throw new UsageError(`--list ${values.list} names no rig`)
  if (values.rig) {
    const unknown = values.rig.filter(label => !rigs.some(rig => rig.label === label))
    if (unknown.length > 0)
      throw new UsageError(`--rig ${unknown.join(', ')} is not in the list`)
    rigs = rigs.filter(rig => values.rig!.includes(rig.label))
  }
  const scenarios: BenchScenario[] = values.scenario
    ? values.scenario.map((id) => {
        const scenario = MATCHED_SCENARIOS.find(candidate => candidate.id === id)
        if (!scenario)
          throw new UsageError(`--scenario must be one of ${MATCHED_SCENARIOS.map(entry => entry.id).join(', ')}, received "${id}"`)
        return scenario
      })
    : [...MATCHED_SCENARIOS]
  return { reference, candidate, rigs, scenarios, require: values.require ?? [], out: values.out ? resolve(cwd, values.out) : null }
}

/** The bench zips the model's folder, so a second PMX in it (a weapon, a prop) could be the one the app mounts. */
function benchModel(path: string): BenchModel {
  if (!existsSync(path) || !statSync(path).isFile())
    throw new UsageError(`${path} is not a model file`)
  const folder = dirname(path)
  const pmx = readdirSync(folder).filter(name => name.toLowerCase().endsWith('.pmx'))
  if (pmx.length !== 1)
    throw new UsageError(`the folder of ${path} holds ${pmx.length} PMX files; list a copy of the folder with only the main model`)
  const { size, mtimeMs } = statSync(path)
  return { kind: 'mmd', zipFrom: folder, fingerprint: modelFingerprint({ path, size, mtimeMs }) }
}

async function main(): Promise<number> {
  const { argv, allowHostSession } = takeAllowHostSession(process.argv.slice(2))
  const options = parse(argv, process.env.INIT_CWD ?? process.cwd())
  if (options === null) {
    process.stdout.write(`${USAGE}\n`)
    return 0
  }
  loadQaEnv(ownRepoRoot)
  assertQaDisplaySession('qa:bench-matched', allowHostSession)
  if (process.platform !== 'linux' && process.platform !== 'darwin')
    throw new UsageError(`qa:bench-matched runs on Linux and macOS only, not on ${process.platform}`)
  const sides = { reference: checkout(options.reference, options.require), candidate: checkout(options.candidate, options.require) }
  const roots = { reference: options.reference, candidate: options.candidate }
  const models = new Map(options.rigs.map(rig => [rig.label, benchModel(rig.path)]))
  await refuseIfWorktreeBusy(options.reference)
  await refuseIfWorktreeBusy(options.candidate)
  const out = options.out ?? resolve(ownRepoRoot, '.temp/qa', `${formatRunTimestamp(new Date())}-bench-matched`)
  if (existsSync(out))
    throw new UsageError(`${out} already exists; pass a new --out`)
  assertQaStoreReachable(ownRepoRoot, out)
  mkdirSync(out, { recursive: true })
  // Matched runs use the QA backend and other rigs: they stay out of the machine's bench history and its tracker.
  const historyPath = join(out, 'bench.jsonl')
  if (historyPath === benchHistoryPath({ platform: process.platform, env: process.env, homedir: homedir() }))
    throw new UsageError('--out must not be the bench history directory')

  const startedAt = new Date().toISOString()
  const controller = new AbortController()
  const stop = () => controller.abort(new Error('interrupted'))
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  const cases: MatchedReport['cases'][number][] = []
  const report = (): MatchedReport => {
    const records = cases.flatMap(entry => entry.result.groups.flatMap(group => group.launches.flatMap(launch => launch.outcome.record ? [launch.outcome.record] : [])))
    const windows = cases.flatMap(entry => entry.result.groups.flatMap(group => group.launches.flatMap(launch => launch.outcome.probe?.windows?.displays ?? [])))
    return {
      kind: 'qa-bench-matched',
      version: 1,
      matrix: MATCHED_MATRIX,
      physicsBackend: 'secondary',
      startedAt,
      finishedAt: null,
      sides,
      host: records[0]?.host ?? null,
      displays: [...new Map(windows.map(display => [JSON.stringify(display), display])).values()],
      cases,
      stopped: null,
    }
  }
  const write = (value: MatchedReport) => {
    writeFileSync(join(out, 'matched.json'), `${JSON.stringify(value, null, 2)}\n`)
    writeFileSync(join(out, 'matched.md'), formatMatchedReport(value))
  }
  const scrub = (text: string) => [[out, '<out>'], [options.reference, '<reference>'], [options.candidate, '<candidate>'], [homedir(), '~']]
    .reduce((result, [path, name]) => result.replaceAll(path, name), text)
  const log = (line: string) => process.stderr.write(`${line}\n`)
  log(`qa:bench-matched: ${options.rigs.length} rigs x ${options.scenarios.length} scenarios; out ${out}`)
  let stopped: string | null = null
  try {
    for (const rig of options.rigs) {
      const model = models.get(rig.label)!
      for (const scenario of options.scenarios) {
        const index = cases.push({ rig: rig.label, modelFingerprint: model.fingerprint, scenario: scenario.id, result: { groups: [], verdict: 'incomparable', metrics: { fps: 'incomparable', p95IntervalMs: 'incomparable' } } }) - 1
        const result = await runMatchedCase({
          builds: sides,
          launch: async (side, group, run) => {
            log(`qa:bench-matched: ${rig.label} ${scenario.id} group ${group} ${side} run ${run}`)
            const bench = await runBench({
              repoRoot: roots[side],
              notAfter: null,
              out: join(out, rig.label, scenario.id, `group-${group}`, side),
              launches: [{ scenario, run }],
              models: new Map([[scenario.model.env, model]]),
              historyPath,
              selfPids: [process.pid, process.ppid],
              signal: controller.signal,
              log,
              matrix: MATCHED_MATRIX,
              physicsBackend: 'secondary',
              frameIntervals: true,
            })
            const runDir = join(out, rig.label, scenario.id, `group-${group}`, side, `${scenario.id}-${run}`)
            // A hung mount or a session that could not open broke this launch only: it is excluded and replaced.
            const [outcome] = bench.outcomes.length > 0 || !bench.stop?.launchBroke || controller.signal.aborted
              ? bench.outcomes
              : [{ scenario: scenario.id, run, runDir, record: null, error: bench.stop.message, teardownOk: true }]
            // A busy worktree, a host that stays busy, a deadline, an interrupt or processes left behind stop the bench.
            if (controller.signal.aborted || !outcome || !outcome.teardownOk)
              throw new MatchedStop(`${side} run ${run} of ${rig.label} ${scenario.id} stopped the bench (exit ${bench.exitCode}${bench.stop ? `: ${scrub(bench.stop.message)}` : ''}${outcome && !outcome.teardownOk ? ', processes left behind' : ''})`)
            // The reports name run folders relative to --out and no local path.
            return { ...outcome, runDir: relative(out, outcome.runDir), ...(outcome.error === undefined ? {} : { error: scrub(outcome.error) }) }
          },
          onProgress: (current) => {
            cases[index] = { ...cases[index], result: current }
            write(report())
          },
        })
        cases[index] = { ...cases[index], result }
        write(report())
      }
    }
  }
  catch (error) {
    if (!(error instanceof MatchedStop))
      throw error
    stopped = error.message
    log(`qa:bench-matched: ${stopped}`)
  }
  finally {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
  }
  const final: MatchedReport = { ...report(), finishedAt: new Date().toISOString(), stopped }
  write(final)
  process.stdout.write(formatMatchedReport(final))
  if (controller.signal.aborted)
    return 130
  return stopped === null && cases.every(entry => entry.result.verdict === 'pass') ? 0 : 1
}

main().then((code) => {
  process.exitCode = code
}, (error) => {
  const usage = error instanceof UsageError
  process.stderr.write(`qa:bench-matched: ${errorMessageFrom(error) ?? 'failed'}${usage ? `\n${USAGE}` : ''}\n`)
  process.exitCode = usage ? 2 : 1
})
