import { basename, dirname, join } from 'node:path'
import { parseEnv } from 'node:util'

import { isPathInside } from './lib/paths'

export interface WorktreeState {
  name: string
  path: string
  branch: string | null
  main: boolean
  locked: boolean
  /** Git reports the directory as gone. */
  prunable: boolean
  dirtyFiles: number
  /** Main already holds every commit of HEAD, by hash or as a rebased copy (see `cherryMerged`). */
  merged: boolean
  lastCommitAt: number | null
  liveProcesses: number
}

const dayMs = 24 * 60 * 60 * 1000

/**
 * Whether `git cherry <main> HEAD` shows every commit of HEAD in main. The fork lands pull requests with rebase merges,
 * which give each commit a new hash, so a landed branch is usually not an ancestor of main. `git cherry` compares
 * patch ids instead: it prints `-` for a commit with an equivalent in main and `+` for one main lacks. An ancestor of
 * main prints nothing.
 */
export function cherryMerged(cherryOutput: string): boolean {
  return !cherryOutput.split('\n').some(line => line.startsWith('+'))
}

/**
 * Why `gc` may remove this worktree, or why it must not. Removal deletes only the directory:
 * a branch keeps its commits, so an idle clean branch is safe to drop, while a detached HEAD that
 * main does not contain would lose its commits and is never a candidate.
 */
export function gcDecision(state: WorktreeState, idleDays: number, now: number): { remove: true, reason: string } | { remove: false, reason: string } {
  if (state.main)
    return { remove: false, reason: 'main worktree' }
  if (state.locked)
    return { remove: false, reason: 'locked' }
  if (state.prunable)
    return { remove: true, reason: 'directory already gone' }
  if (state.liveProcesses)
    return { remove: false, reason: `${state.liveProcesses} live process(es)` }
  if (state.dirtyFiles)
    return { remove: false, reason: `${state.dirtyFiles} uncommitted file(s)` }
  if (state.merged)
    return { remove: true, reason: state.branch ? 'merged into main' : 'detached with every commit in main' }
  if (!state.branch)
    return { remove: false, reason: 'detached with commits main does not contain' }
  const idle = state.lastCommitAt === null ? Number.POSITIVE_INFINITY : (now - state.lastCommitAt) / dayMs
  if (idle >= idleDays)
    return { remove: true, reason: `no commit for ${Math.floor(idle)} days; branch ${state.branch} keeps its commits` }
  return { remove: false, reason: `active (last commit ${Math.floor(idle)} day(s) ago)` }
}

/** Why `rm` must refuse, or `null`. `--force` overrides only uncommitted files, never processes or unmerged detached commits. */
export function rmBlocker(state: WorktreeState, force: boolean): string | null {
  if (state.main)
    return 'refusing to remove the main worktree'
  if (state.liveProcesses)
    return `${state.liveProcesses} live process(es) still run from it; stop them with \`pnpm dev:top kill ${state.name}\``
  if (state.dirtyFiles && !force)
    return `${state.dirtyFiles} uncommitted file(s); commit them or pass --force`
  if (!state.branch && !state.merged && !state.prunable)
    return 'detached HEAD holds commits main does not contain; create a branch first'
  return null
}

const namePattern = /^[a-z0-9][\w.-]*$/i

export function validName(name: string): boolean {
  return namePattern.test(name)
}

export function defaultBranch(prefix: string, name: string): string {
  return `${prefix}/feat/${name}`
}

/**
 * Where the worktree `name` of `mainCheckout` lives: `<parent>/<main checkout name>-wt/<name>`. `wt new`, the perf:cost
 * base and the perf tracker all use it, so `pnpm wt ls` and `gc` see their worktrees in one directory.
 */
export function worktreePath(mainCheckout: string, name: string): string {
  return join(dirname(mainCheckout), `${basename(mainCheckout)}-wt`, name)
}

/** Why `wt new` must not create `path`, or `null`. A worktree install under the temporary directory fills its inodes. */
export function tempWorktreeRefusal(path: string, tempDir: string): string | null {
  if (!isPathInside(tempDir, path))
    return null
  return `${path} is inside the temporary directory ${tempDir}. One install there takes about 144,000 inodes, and a tmpfs has a fixed inode table that the whole machine shares, so every job then fails with ENOSPC. Keep the main checkout, and so its -wt directory, off ${tempDir}.`
}

const qaModelVariable = 'AIRI_QA_MMD_MODEL'

/**
 * The MMD model path `wt new --qa` writes to the new worktree's `.env.qa`: the environment's value first, then the
 * source checkout's `.env.qa` (`sourceEnvQa` is that file's content, `undefined` when it does not exist).
 */
export function qaModelSource(env: Record<string, string | undefined>, sourceEnvQa: string | undefined, sourceFile: string): { model: string, from: string } | { error: string } {
  const fromEnv = env[qaModelVariable]
  if (fromEnv)
    return { model: fromEnv, from: `the environment's ${qaModelVariable}` }
  const fromFile = sourceEnvQa === undefined ? undefined : parseEnv(sourceEnvQa)[qaModelVariable]
  if (fromFile)
    return { model: fromFile, from: sourceFile }
  return { error: `--qa needs an MMD model path, and neither the environment nor ${sourceFile} sets ${qaModelVariable}. Set it in one of them, for example ${qaModelVariable}=/path/to/model.pmx.` }
}

/**
 * The `.env.qa` line for `model`. Single quotes keep spaces, `#` and Windows backslashes literal; a path with a single
 * quote falls back to backticks, which `parseEnv` also reads without escapes.
 */
export function envQaLine(model: string): string {
  const quote = model.includes('\'') ? '`' : '\''
  return `${qaModelVariable}=${quote}${model}${quote}\n`
}

const qaStoreVariable = 'AIRI_QA_STORE'

/**
 * The QA store `wt new` links the new worktree's `.temp/qa` to: the environment's `AIRI_QA_STORE` first, then the source
 * checkout's `.env.qa` (`sourceEnvQa`, `undefined` when the file does not exist). `undefined` keeps QA output local.
 */
export function qaStoreSource(env: Record<string, string | undefined>, sourceEnvQa: string | undefined): string | undefined {
  return env[qaStoreVariable] || (sourceEnvQa === undefined ? undefined : parseEnv(sourceEnvQa)[qaStoreVariable]) || undefined
}
