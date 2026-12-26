import type { KillReceipt, LiveProcess, OwnedProcess, ProcessLister, TreeKiller } from '../env/processes'

import { errorMessageFrom } from '@moeru/std'

import { commandLineContainsPath, descendantsOf, isSameProcess, killOwnedTree, normalizePath, splitCommandLine } from '../env/processes'

/** What a run owns: the root it launched, every process seen in its tree, and the paths that mark its processes. */
export interface RunOwnership {
  repoRoot: string
  profileDir: string
  root?: OwnedProcess
  tracked: readonly OwnedProcess[]
  /** This CLI and its parent; never counted or killed. */
  selfPids: readonly number[]
}

const electronVitePattern = /\/electron-vite(?:\.js)?$/
const helperPathPattern = /^--(?:user-data-dir|app-path)=(.+)$/
const nodePattern = /(?:^|\/)node(?:\.exe)?$/
/** Node options that load a module and may take it as a separate argument, which is then not the script. */
const nodeModuleOptions = ['-r', '--require', '--import', '--loader', '--experimental-loader']
const pnpmPattern = /(?:^|\/)pnpm(?:\.[cm]?js|\.exe)?$/

/**
 * Whether a command line runs the desktop app of the worktree: its Electron binary or a helper beside it, a Chromium
 * helper (`--type=<name>`) whose profile or app path lies in the worktree, `electron-vite dev` or `preview`, or the pnpm
 * launcher that `launchStageTamagotchi` starts. `electron-vite` and `pnpm` count only as the program that runs: the
 * executable, or the script that Node runs. The second form finds a Linux helper that outlived its main process,
 * because it runs as `/proc/self/exe`. Only these positions count, because a typecheck, a test run or a log `tail` also names `stage-tamagotchi`, and a worktree's own path can
 * hold the word `electron`. Teardown kills what this matches.
 */
function isWorktreeAppProcess(commandLine: string, repoRoot: string): boolean {
  const root = normalizePath(repoRoot).replace(/\/+$/, '')
  const args = splitCommandLine(commandLine).map(normalizePath)
  const isInside = (arg: string) => arg.startsWith(`${root}/`)

  const executable = args[0] ?? ''
  if (isInside(executable) && executable.includes('/node_modules/electron/dist/'))
    return true

  if (args.some(arg => /^--type=./.test(arg)) && args.some(arg => isInside(helperPathPattern.exec(arg)?.[1] ?? '')))
    return true

  const programIndex = nodePattern.test(executable)
    ? args.findIndex((arg, index) => index > 0 && !arg.startsWith('-') && !nodeModuleOptions.includes(args[index - 1]))
    : 0
  const program = args[programIndex] ?? ''
  const programArgs = args.slice(programIndex + 1)
  if (isInside(program) && electronVitePattern.test(program) && ['dev', 'preview'].includes(programArgs[0]))
    return true

  // `normalizePath` lowercased the arguments, so `-F` reads `-f`.
  const filter = programArgs.findIndex((arg, index) => arg === '-f' && programArgs[index + 1] === '@proj-airi/stage-tamagotchi')
  return filter !== -1
    && (programArgs[filter + 2] ?? '').startsWith('dev')
    && pnpmPattern.test(program)
    && programArgs.some((arg, index) => arg === '--dir' && programArgs[index + 1]?.replace(/\/+$/, '') === root)
}

/**
 * The live processes that belong to the run: anything recorded in its tree (same PID and creation time), anything whose
 * command line contains the run's profile directory, and any app process of this worktree.
 * Processes of other worktrees never match, because the worktree path must match as a whole path.
 */
export function findRunProcesses(listing: readonly LiveProcess[], ownership: RunOwnership): LiveProcess[] {
  const known = ownership.root ? [ownership.root, ...ownership.tracked] : [...ownership.tracked]
  return listing.filter((entry) => {
    if (ownership.selfPids.includes(entry.pid))
      return false
    if (known.some(owned => isSameProcess(entry, owned) && owned.created !== undefined))
      return true
    if (commandLineContainsPath(entry.commandLine, ownership.profileDir))
      return true
    return isWorktreeAppProcess(entry.commandLine, ownership.repoRoot)
  })
}

/** The app processes of this worktree; a rendered run refuses to start while any runs. */
export function findWorktreeAppProcesses(listing: readonly LiveProcess[], repoRoot: string, selfPids: readonly number[]): LiveProcess[] {
  return listing.filter(entry => !selfPids.includes(entry.pid) && isWorktreeAppProcess(entry.commandLine, repoRoot))
}

/** Records the current tree of the root, so processes that lose their parent link later are still known. */
export function trackTree(listing: readonly LiveProcess[], root: OwnedProcess): OwnedProcess[] {
  return descendantsOf(listing, root).map(entry => ({ pid: entry.pid, created: entry.created, commandLine: entry.commandLine }))
}

export interface TeardownDeps {
  list: ProcessLister
  kill: TreeKiller
  /** `Browser.close` over CDP; undefined when no CDP connection was made. */
  closeBrowser?: () => Promise<void>
  /** Resolves `true` when the root exits within the time. */
  waitRootExit?: (timeoutMs: number) => Promise<boolean>
  removeDir: (path: string) => void | Promise<void>
  /** Bounded wait for observable state between process-table reads. */
  sleep: (ms: number) => Promise<void>
  /** Clock of those waits; defaults to `Date.now`. */
  now?: () => number
}

export interface TeardownReport {
  browserClose: { attempted: boolean, ok: boolean, detail: string }
  rootExitedAfterBrowserClose: boolean | null
  kills: KillReceipt[]
  refused: string[]
  leftovers: { pid: number, commandLine: string }[]
  profileRemoved: boolean
  removed: string[]
  ok: boolean
}

export interface RunGroupExit {
  waitedMs: number
  /** Members still present when the wait gave up; empty when the group exited. */
  remaining: { pid: number, state: string }[]
}

/**
 * Waits up to `timeoutMs` until no process of the launch's group is left, zombies included, and returns `null` when
 * none was left to wait for. Teardown on Linux cannot see a dying process (its command line is empty), so a command
 * that launches again calls it after the teardown, and the next launch does not start beside the last one's exit.
 */
export async function waitForRunGroupExit(rootPid: number, deps: { members: (rootPid: number) => { pid: number, state: string }[], sleep: (ms: number) => Promise<void>, now?: () => number }, timeoutMs = 30_000): Promise<RunGroupExit | null> {
  const now = deps.now ?? Date.now
  const started = now()
  let members = deps.members(rootPid)
  if (members.length === 0)
    return null
  while (members.length > 0 && now() - started < timeoutMs) {
    await deps.sleep(250)
    members = deps.members(rootPid)
  }
  return { waitedMs: now() - started, remaining: members }
}

async function waitUntilGone(ownership: RunOwnership, deps: TeardownDeps, timeoutMs: number): Promise<LiveProcess[]> {
  const now = deps.now ?? Date.now
  const deadline = now() + timeoutMs
  let delay = 250
  for (;;) {
    const remaining = findRunProcesses(await deps.list(), ownership)
    if (remaining.length === 0 || now() >= deadline)
      return remaining
    await deps.sleep(Math.min(delay, Math.max(0, deadline - now())))
    delay = Math.min(2_000, delay * 2)
  }
}

/**
 * Tears a run down: `Browser.close` over CDP, then (only after a live ownership check) `taskkill /PID <root> /T /F`,
 * then every remaining run process individually, then a final listing. The profile and `extraPaths` are removed only
 * when no run process remains; otherwise the report lists the leftovers and `ok` is false.
 */
export async function teardownRun(ownership: RunOwnership, deps: TeardownDeps, options: { extraPaths?: readonly string[] } = {}): Promise<TeardownReport> {
  const { extraPaths = [] } = options
  const report: TeardownReport = {
    browserClose: { attempted: false, ok: false, detail: 'no CDP connection' },
    rootExitedAfterBrowserClose: null,
    kills: [],
    refused: [],
    leftovers: [],
    profileRemoved: false,
    removed: [],
    ok: false,
  }
  const ownedPaths = [ownership.repoRoot, ownership.profileDir]

  if (deps.closeBrowser) {
    report.browserClose.attempted = true
    try {
      await deps.closeBrowser()
      report.browserClose = { attempted: true, ok: true, detail: 'Browser.close sent' }
    }
    catch (error) {
      report.browserClose = { attempted: true, ok: false, detail: errorMessageFrom(error) ?? 'Browser.close failed' }
    }
  }
  if (deps.waitRootExit)
    report.rootExitedAfterBrowserClose = await deps.waitRootExit(10_000)

  // Re-read the table: the tree may have changed since the run last looked.
  const before = await deps.list()
  const extended: RunOwnership = ownership.root
    ? { ...ownership, tracked: [...ownership.tracked, ...trackTree(before, ownership.root)] }
    : ownership

  const killOne = async (target: OwnedProcess) => {
    try {
      const receipt = await killOwnedTree(target, { ownedPaths }, deps)
      if (receipt)
        report.kills.push(receipt)
    }
    catch (error) {
      report.refused.push(errorMessageFrom(error) ?? `refused PID ${target.pid}`)
    }
  }

  if (extended.root)
    await killOne(extended.root)
  let remaining = await waitUntilGone(extended, deps, 15_000)
  for (const entry of remaining)
    await killOne(entry)
  if (remaining.length > 0)
    remaining = await waitUntilGone(extended, deps, 15_000)

  report.leftovers = remaining.map(entry => ({ pid: entry.pid, commandLine: entry.commandLine }))
  if (report.leftovers.length === 0) {
    for (const path of [ownership.profileDir, ...extraPaths]) {
      try {
        await deps.removeDir(path)
        report.removed.push(path)
      }
      catch (error) {
        report.refused.push(`could not remove ${path}: ${errorMessageFrom(error) ?? 'unknown error'}`)
      }
    }
    report.profileRemoved = report.removed.includes(ownership.profileDir)
  }
  report.ok = report.leftovers.length === 0 && report.profileRemoved && report.refused.length === 0
  return report
}
