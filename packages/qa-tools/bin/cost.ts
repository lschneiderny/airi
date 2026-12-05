import type { ChildProcess } from 'node:child_process'

import type { CostRun } from '../src/cost/compare'
import type { CostModel } from '../src/cost/report'

import process from 'node:process'

import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, openSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { cpus, homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'

import { errorMessageFrom } from '@moeru/std'

import { benchHistoryPath } from '../src/bench/history'
import { modelFingerprint } from '../src/bench/summarize'
import { compareScenario, costVerdict, readCostSummary } from '../src/cost/compare'
import { releaseCostLock, tryCostLock } from '../src/cost/lock'
import { machineLabel, renderCostProfile, renderCostReport } from '../src/cost/report'
import { loadQaEnv } from '../src/env/load'

const HELP = `Usage: pnpm perf:cost <command>

  profile              The starting profile of HEAD: one headless MMD run per cost scenario, against the frame budget.
                       Run it at the start of a change, before edits. A profile already measured prints from the cache.
  check [--base <ref>] Compares HEAD with its merge base with <ref> (default origin/main) in alternated runs and prints
                       the report a render-loop pull request carries. Run it after the final rebase.

Both refuse uncommitted changes to tracked files and read the model from AIRI_QA_MMD_MODEL (.env.qa).`

/** The cost scenarios and the recipe every run uses; a change here changes the profile cache key. */
const RECIPE = { scenarios: ['idle-scripted', 'speak', 'walk'], seed: 1, seconds: 15, warmup: 5 } as const
/** Base and tip alternate so a load change during the check falls on both sides. */
const ORDER = ['base', 'tip', 'tip', 'base'] as const
const LOCK_WAIT_MS = 15 * 60_000

class UsageError extends Error {}

const print = (text: string) => process.stdout.write(`${text}\n`)
const note = (text: string) => process.stderr.write(`perf:cost: ${text}\n`)
const git = (cwd: string, args: readonly string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  }
  catch (error) {
    // EPERM: the pid exists under another user.
    return error instanceof Error && 'code' in error && error.code === 'EPERM'
  }
}

const dirty = (checkout: string) => git(checkout, ['status', '--porcelain', '--untracked-files=no']) !== ''

function requireClean(checkout: string): void {
  if (dirty(checkout))
    throw new UsageError('the checkout has uncommitted changes to tracked files; commit or stash them first')
}

/** The model from the checkout's `.env.qa` or the shell, as one absolute path both sides run. */
function costModel(checkout: string): CostModel & { readonly path: string } {
  const env: Record<string, string | undefined> = { AIRI_QA_MMD_MODEL: process.env.AIRI_QA_MMD_MODEL }
  loadQaEnv(checkout, env)
  if (!env.AIRI_QA_MMD_MODEL)
    throw new UsageError('AIRI_QA_MMD_MODEL is not set in .env.qa or the shell')
  const path = resolve(checkout, env.AIRI_QA_MMD_MODEL)
  const stat = statSync(path)
  return { path, name: basename(path), fingerprint: modelFingerprint({ path, size: stat.size, mtimeMs: stat.mtimeMs }).slice(0, 12) }
}

const machine = () => machineLabel({ platform: process.platform, arch: process.arch, cpuModel: cpus()[0]?.model ?? '' })
const stateDir = () => join(dirname(benchHistoryPath({ platform: process.platform, env: process.env, homedir: homedir() })), 'cost')

/** The run in progress and the lock held, both released when the command is interrupted. */
let activeRun: ChildProcess | undefined
let heldLock: string | undefined

/** Stops the active run's process group, then releases the lock once it has exited, so a waiting check starts on a quiet machine. */
function interrupted(): void {
  const finish = () => {
    if (heldLock)
      releaseCostLock(heldLock, process.pid)
    process.exit(130)
  }
  const run = activeRun
  if (run?.pid === undefined)
    return finish()
  run.once('close', finish)
  try {
    process.kill(-run.pid, 'SIGTERM')
  }
  catch {
    // ESRCH: the run's group already exited.
    finish()
  }
}

/**
 * One `qa:motion3d run` in `checkout`, its output in `out`. A run counts when it exits 0, or exits 1 with collisions,
 * the runner's arm-hold outcome, which still writes a complete summary.
 */
async function measure(checkout: string, scenario: string, model: string, out: string): Promise<CostRun> {
  const args = ['-C', checkout, 'qa:motion3d', 'run', '--scenario', scenario, '--seed', `${RECIPE.seed}`, '--seconds', `${RECIPE.seconds}`, '--warmup', `${RECIPE.warmup}`, '--model', model, '--out', out]
  const log = openSync(`${out}.log`, 'w')
  // INIT_CWD would point the child's relative paths at this command's directory; every path passed is absolute.
  const { INIT_CWD: _initCwd, ...env } = process.env
  const code = await new Promise<number>((done, fail) => {
    // Its own process group, so an interrupt stops pnpm and the runner it started together.
    const child = spawn('pnpm', args, { env, stdio: ['ignore', log, log], detached: true })
    activeRun = child
    child.once('error', fail)
    child.once('close', (exit) => {
      activeRun = undefined
      done(exit ?? 1)
    })
  })
  const summaryPath = join(out, 'summary.json')
  if (!existsSync(summaryPath))
    throw new Error(`${scenario} in ${checkout} exited ${code} without a summary; see ${out}.log`)
  const { run, collisions } = readCostSummary(JSON.parse(readFileSync(summaryPath, 'utf8')))
  const armHold = code === 1 && collisions > 0
  if (code !== 0 && !armHold)
    throw new Error(`${scenario} in ${checkout} exited ${code}; see ${out}.log`)
  return run
}

function attemptDir(checkout: string): string {
  const dir = join(checkout, '.temp', 'cost-check', `${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

async function profile(checkout: string): Promise<void> {
  requireClean(checkout)
  const sha = git(checkout, ['rev-parse', 'HEAD'])
  const model = costModel(checkout)
  const key = JSON.stringify({ sha, model: model.fingerprint, machine: machine(), recipe: RECIPE })
  const cached = join(stateDir(), 'profiles', `${createHash('sha256').update(key).digest('hex').slice(0, 32)}.json`)
  let runs: CostRun[]
  if (existsSync(cached)) {
    note(`from the cache: ${cached}`)
    runs = JSON.parse(readFileSync(cached, 'utf8')).runs
  }
  else {
    const dir = attemptDir(checkout)
    runs = []
    for (const scenario of RECIPE.scenarios) {
      note(`measuring ${scenario}`)
      runs.push(await measure(checkout, scenario, model.path, join(dir, scenario)))
    }
    mkdirSync(dirname(cached), { recursive: true, mode: 0o700 })
    writeFileSync(cached, `${JSON.stringify({ key, runs })}\n`, { mode: 0o600 })
  }
  print(renderCostProfile({ sha, machine: machine(), model, runs }))
}

/** Waits for the base checkout lock; throws when a dead pid holds it or the wait runs out. */
async function takeLock(path: string): Promise<void> {
  const deadline = Date.now() + LOCK_WAIT_MS
  let told = false
  for (;;) {
    const take = tryCostLock(path, process.pid, pidAlive)
    if (take.taken)
      return
    if (take.holder === 'dead')
      throw new Error(`the cost check lock is held by pid ${take.pid}, which is no longer running; remove ${path} if no check is running`)
    if (Date.now() > deadline)
      throw new Error(`another cost check held ${path} for 15 minutes; try again later`)
    if (!told)
      note(`waiting for another cost check to finish (${path})`)
    told = true
    await sleep(5000)
  }
}

const BASE_LOCK_REASON = 'perf cost check base'

/** The base checkout, `<main checkout>-wt/perf-cost-base` (the `pnpm wt new` rule), at `sha` and built. */
function prepareBase(checkout: string, sha: string): string {
  const main = dirname(git(checkout, ['rev-parse', '--path-format=absolute', '--git-common-dir']))
  const base = join(dirname(main), `${basename(main)}-wt`, 'perf-cost-base')
  if (!existsSync(join(base, '.git'))) {
    git(main, ['worktree', 'add', '--detach', base, sha])
    // Locked, so `pnpm wt gc` leaves the persistent base checkout alone.
    git(main, ['worktree', 'lock', '--reason', BASE_LOCK_REASON, base])
  }
  else {
    // The forced checkout below overwrites files, so only the checkout this command created is reused.
    const entry = git(main, ['worktree', 'list', '--porcelain']).split('\n\n').find(block => block.startsWith(`worktree ${base}\n`))
    if (!entry?.split('\n').includes(`locked ${BASE_LOCK_REASON}`))
      throw new Error(`${base} is not the locked base checkout perf:cost creates; move it away so perf:cost can create its own`)
  }
  // Inside the checkout's ignored .temp, so a recreated checkout is prepared again.
  const marker = join(base, '.temp', 'perf-cost-prepared')
  if (git(base, ['rev-parse', 'HEAD']) === sha && existsSync(marker) && readFileSync(marker, 'utf8').trim() === sha)
    return base
  // The forced checkout below would discard tracked edits, so a base checkout someone edited is never reused.
  if (dirty(base))
    throw new Error(`the base checkout ${base} has uncommitted changes to tracked files; it is managed by perf:cost, so remove or clean it`)
  mkdirSync(dirname(marker), { recursive: true })
  writeFileSync(marker, '')
  note(`preparing the base checkout at ${sha.slice(0, 9)}`)
  git(base, ['checkout', '--quiet', '--force', '--detach', sha])
  const pnpm = (args: readonly string[]) => execFileSync('pnpm', ['-C', base, ...args], { stdio: ['ignore', process.stderr, process.stderr] })
  pnpm(['install', '--frozen-lockfile'])
  // An install that finds node_modules current skips the postinstall build, so build explicitly (Turbo-cached).
  pnpm(['run', 'build:packages'])
  writeFileSync(marker, `${sha}\n`)
  return base
}

async function check(checkout: string, baseRef: string): Promise<void> {
  requireClean(checkout)
  const model = costModel(checkout)
  git(checkout, ['fetch', '--quiet', 'origin'])
  const tipSha = git(checkout, ['rev-parse', 'HEAD'])
  const baseSha = git(checkout, ['merge-base', 'HEAD', baseRef])
  const lock = join(stateDir(), 'base.lock')
  await takeLock(lock)
  // An interrupted check releases its lock; a lock left behind would stop the next check.
  heldLock = lock
  try {
    const base = prepareBase(checkout, baseSha)
    const dir = attemptDir(checkout)
    const sides = { base: { checkout: base, sha: baseSha }, tip: { checkout, sha: tipSha } }
    const comparisons = []
    for (const scenario of RECIPE.scenarios) {
      const runs: Record<'base' | 'tip', CostRun[]> = { base: [], tip: [] }
      for (const [index, side] of ORDER.entries()) {
        const { checkout: cwd, sha } = sides[side]
        if (git(cwd, ['rev-parse', 'HEAD']) !== sha || dirty(cwd))
          throw new Error(`the ${side} checkout ${cwd} left ${sha} or changed tracked files during the check`)
        note(`${scenario}: ${side} run ${index + 1} of ${ORDER.length}`)
        runs[side].push(await measure(cwd, scenario, model.path, join(dir, `${scenario}-${index + 1}-${side}`)))
      }
      comparisons.push(compareScenario(runs.base, runs.tip))
    }
    if (!comparisons.some(comparison => comparison.status === 'compared'))
      throw new Error(`no scenario could be compared: ${comparisons.map(comparison => comparison.status === 'not-compared' ? `${comparison.scenario}, ${comparison.reason}` : '').join('; ')}`)
    const report = renderCostReport({ verdict: costVerdict(comparisons), tip: tipSha, base: baseSha, machine: machine(), model, comparisons })
    writeFileSync(join(dir, 'report.md'), `${report}\n`)
    note(`report written to ${join(dir, 'report.md')}`)
    print(report)
  }
  finally {
    heldLock = undefined
    releaseCostLock(lock, process.pid)
  }
}

function parseCostArgs(args: readonly string[]) {
  try {
    return parseArgs({ args: [...args], options: { base: { type: 'string' }, help: { type: 'boolean' } }, allowPositionals: true })
  }
  catch (error) {
    throw new UsageError(errorMessageFrom(error) ?? 'invalid arguments')
  }
}

async function main(): Promise<number> {
  process.once('SIGINT', interrupted)
  process.once('SIGTERM', interrupted)
  const checkout = git(process.env.INIT_CWD ?? process.cwd(), ['rev-parse', '--show-toplevel'])
  try {
    const { values, positionals } = parseCostArgs(process.argv.slice(2))
    const [command, ...rest] = positionals
    if (values.help || command === undefined) {
      print(HELP)
      return values.help ? 0 : 2
    }
    if (rest.length > 0 || (command !== 'check' && values.base !== undefined))
      throw new UsageError(`unexpected arguments: ${process.argv.slice(3).join(' ')}`)
    if (command === 'profile')
      await profile(checkout)
    else if (command === 'check')
      await check(checkout, values.base ?? 'origin/main')
    else
      throw new UsageError(`unknown command ${command}`)
    return 0
  }
  catch (error) {
    note(errorMessageFrom(error) ?? 'unknown failure')
    return error instanceof UsageError ? 2 : 1
  }
}

main().then((code) => {
  process.exitCode = code
}, (error) => {
  note(errorMessageFrom(error) ?? 'failed')
  process.exitCode = 1
})
