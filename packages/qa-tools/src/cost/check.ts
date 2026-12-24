import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'

import { errorMessageFrom } from '@moeru/std'
import { millisecondsInMinute } from 'date-fns/constants'

import { worktreePath } from '../../../../scripts/dev-tools/wt-plan'
import { tryCostLock } from './lock'

/** A refusal of the command line or the checkout's state; `perf:cost` exits 2 for it, and 1 for any other error. */
export class CostUsageError extends Error {}

export type CostCommand
  = | { readonly kind: 'help' }
    | { readonly kind: 'usage' }
    | { readonly kind: 'profile' }
    | { readonly kind: 'check', readonly base: string }

/** Reads the arguments after `perf:cost`. `help` asks for the usage text and `usage` is a bare call; both print it. */
export function parseCostCommand(argv: readonly string[]): CostCommand {
  const parsed = (() => {
    try {
      return parseArgs({ args: [...argv], options: { base: { type: 'string' }, help: { type: 'boolean' } }, allowPositionals: true })
    }
    catch (error) {
      throw new CostUsageError(errorMessageFrom(error) ?? 'invalid arguments')
    }
  })()
  const { values, positionals: [command, ...rest] } = parsed
  if (values.help)
    return { kind: 'help' }
  if (command === undefined)
    return { kind: 'usage' }
  // Every argument after the first, as typed, so the message shows what the user wrote.
  if (rest.length > 0 || (command !== 'check' && values.base !== undefined))
    throw new CostUsageError(`unexpected arguments: ${argv.slice(1).join(' ')}`)
  if (command === 'profile')
    return { kind: 'profile' }
  if (command === 'check')
    return { kind: 'check', base: values.base ?? 'origin/main' }
  throw new CostUsageError(`unknown command ${command}`)
}

export interface CostLockWait {
  readonly path: string
  readonly pid: number
  readonly pidAlive: (pid: number) => boolean
  readonly now: () => number
  readonly sleep: (ms: number) => Promise<void>
  readonly note: (text: string) => void
}

/** How long to wait while live holders keep the lock, from the first try. */
const COST_LOCK_WAIT_MINUTES = 15

/** Takes the base checkout lock for `pid`, retrying every 5 s; throws when a dead pid holds it or the wait runs out. */
export async function waitForCostLock({ path, pid, pidAlive, now, sleep, note }: CostLockWait): Promise<void> {
  const deadline = now() + COST_LOCK_WAIT_MINUTES * millisecondsInMinute
  let told = false
  for (;;) {
    const take = tryCostLock(path, pid, pidAlive)
    if (take.taken)
      return
    if (take.holder === 'dead')
      throw new Error(`the cost check lock is held by pid ${take.pid}, which is no longer running; remove ${path} if no check is running`)
    if (now() > deadline)
      throw new Error(`another cost check held ${path} for ${COST_LOCK_WAIT_MINUTES} minutes; try again later`)
    if (!told)
      note(`waiting for another cost check to finish (${path})`)
    told = true
    await sleep(5000)
  }
}

/** The reason on the worktree lock, which marks the base checkout as the one perf:cost created and may force-check-out. */
const BASE_LOCK_REASON = 'perf cost check base'

export interface BaseCheckoutPreparation {
  /** Any worktree of the clone; the base goes beside its main checkout. */
  readonly checkout: string
  readonly sha: string
  /** Runs git in `cwd` and returns its trimmed output; throws when git fails. */
  readonly git: (cwd: string, args: readonly string[]) => string
  /** Runs pnpm in `base`; throws when it fails. */
  readonly pnpm: (base: string, args: readonly string[]) => void
  readonly note: (text: string) => void
}

/**
 * The base checkout, `<main checkout>-wt/perf-cost-base` (the `pnpm wt new` rule), at `sha` and built. The caller holds
 * the cost lock. Its forced checkout discards tracked edits, so it runs only after both guards: the checkout at that
 * path is the one this function created, and it has no uncommitted changes.
 */
export function prepareBaseCheckout({ checkout, sha, git, pnpm, note }: BaseCheckoutPreparation): string {
  const main = dirname(git(checkout, ['rev-parse', '--path-format=absolute', '--git-common-dir']))
  const base = worktreePath(main, 'perf-cost-base')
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
  if (git(base, ['status', '--porcelain', '--untracked-files=no']) !== '')
    throw new Error(`the base checkout ${base} has uncommitted changes to tracked files; it is managed by perf:cost, so remove or clean it`)
  // Emptied before the checkout, so a preparation that stops partway is never taken for a finished one.
  mkdirSync(dirname(marker), { recursive: true })
  writeFileSync(marker, '')
  note(`preparing the base checkout at ${sha.slice(0, 9)}`)
  git(base, ['checkout', '--quiet', '--force', '--detach', sha])
  pnpm(base, ['install', '--frozen-lockfile'])
  // An install that finds node_modules current skips the postinstall build, so build explicitly (Turbo-cached).
  pnpm(base, ['run', 'build:packages'])
  writeFileSync(marker, `${sha}\n`)
  return base
}

export type CostSide = 'base' | 'tip'

/** Base and tip alternate so a load change during the check falls on both sides. */
const COST_RUN_ORDER = ['base', 'tip', 'tip', 'base'] as const satisfies readonly CostSide[]

export interface AlternatedRunsInput<Run> {
  readonly scenario: string
  /** Each side's checkout and the commit it must stay at for the whole check. */
  readonly sides: Readonly<Record<CostSide, { readonly checkout: string, readonly sha: string }>>
  /** The attempt directory; run `n` of the scenario writes to `<dir>/<scenario>-<n>-<side>`. */
  readonly dir: string
  /** Runs git in `cwd` and returns its trimmed output; throws when git fails. */
  readonly git: (cwd: string, args: readonly string[]) => string
  /** Measures `scenario` in `checkout`, its output in `out`. */
  readonly measure: (checkout: string, scenario: string, out: string) => Promise<Run>
  readonly note: (text: string) => void
}

/**
 * Measures one scenario on both sides in the order base, tip, tip, base, and returns the runs of each side. Before each
 * run it refuses a side whose checkout left its commit or changed tracked files.
 */
export async function measureAlternated<Run>({ scenario, sides, dir, git, measure, note }: AlternatedRunsInput<Run>): Promise<Record<CostSide, Run[]>> {
  const runs: Record<CostSide, Run[]> = { base: [], tip: [] }
  for (const [index, side] of COST_RUN_ORDER.entries()) {
    const { checkout, sha } = sides[side]
    if (git(checkout, ['rev-parse', 'HEAD']) !== sha || git(checkout, ['status', '--porcelain', '--untracked-files=no']) !== '')
      throw new Error(`the ${side} checkout ${checkout} left ${sha} or changed tracked files during the check`)
    note(`${scenario}: ${side} run ${index + 1} of ${COST_RUN_ORDER.length}`)
    runs[side].push(await measure(checkout, scenario, join(dir, `${scenario}-${index + 1}-${side}`)))
  }
  return runs
}
