import process from 'node:process'

import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { capture } from './exec'

export function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): string {
  return capture('git', args, { cwd, env })
}

/** Whether `ref` contains `commit`. Never throws: a missing directory, commit or ref is `false`. */
export function isAncestor(root: string, commit: string, ref = 'HEAD'): boolean {
  return spawnSync('git', ['merge-base', '--is-ancestor', commit, ref], { cwd: root }).status === 0
}

function refExists(root: string, ref: string): boolean {
  return spawnSync('git', ['show-ref', '--verify', '--quiet', ref], { cwd: root }).status === 0
}

/**
 * The ref a branch is compared with when the caller names none: `origin/main` when this clone has it, otherwise local
 * `main`. Local `main` can lag far behind what landed. Nothing is fetched.
 */
export function defaultBaseRef(root: string): 'origin/main' | 'main' {
  return refExists(root, 'refs/remotes/origin/main') ? 'origin/main' : 'main'
}

/** How many commits of `origin/main` local `main` lacks. Zero when either ref does not exist. */
export function localMainLag(root: string): number {
  if (!refExists(root, 'refs/heads/main') || !refExists(root, 'refs/remotes/origin/main'))
    return 0
  return Number(git(root, ['rev-list', '--count', 'refs/heads/main..refs/remotes/origin/main']))
}

export function repoRoot(cwd: string): string {
  return resolve(git(cwd, ['rev-parse', '--show-toplevel']))
}

/** The `.git` directory every worktree of this clone shares, so caches written there serve all of them. */
export function gitCommonDir(root: string): string {
  return resolve(git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']))
}

export interface ChangedFile {
  path: string
  /** A rename is one deleted and one added file. A mode or type change is `modified`. */
  status: 'added' | 'modified' | 'deleted'
}

/** Files that differ between `base` and the working tree: committed, staged, unstaged, and untracked. */
export function changedFiles(root: string, base: string, tree = workingTreeHash(root)): ChangedFile[] {
  const files = new Map<string, ChangedFile>()
  // A recorded tree can already contain untracked files. Comparing snapshots includes them exactly once,
  // and keeps the scope and cache key tied to the same content without changing the user's index.
  const diff = git(root, ['diff', '--name-status', '--no-renames', '-z', base, tree]).split('\0').filter(Boolean)
  for (let index = 0; index + 1 < diff.length; index += 2)
    files.set(diff[index + 1], { path: diff[index + 1], status: diff[index] === 'A' ? 'added' : diff[index] === 'D' ? 'deleted' : 'modified' })
  return [...files.values()].sort((a, b) => a.path.localeCompare(b.path))
}

/**
 * Tree hash of the working tree as `git add -A` would stage it, without touching the real index.
 * A copy of the index keeps stat data, so Git rehashes only files that changed.
 */
export function workingTreeHash(root: string): string {
  const scratch = mkdtempSync(join(tmpdir(), 'airi-tree-'))
  try {
    const index = join(scratch, 'index')
    const realIndex = resolve(root, git(root, ['rev-parse', '--git-path', 'index']))
    if (existsSync(realIndex))
      copyFileSync(realIndex, index)
    const env = { ...process.env, GIT_INDEX_FILE: index }
    git(root, ['add', '-A'], env)
    return git(root, ['write-tree'], env)
  }
  finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

export interface Worktree {
  path: string
  head: string
  branch: string | null
  locked: boolean
  prunable: boolean
}

export function parseWorktreeList(porcelain: string): Worktree[] {
  return porcelain.split(/\r?\n\r?\n/).map(block => block.trim()).filter(Boolean).map((block) => {
    const fields = new Map<string, string>()
    for (const line of block.split(/\r?\n/)) {
      const space = line.indexOf(' ')
      fields.set(space === -1 ? line : line.slice(0, space), space === -1 ? '' : line.slice(space + 1))
    }
    const branch = fields.get('branch')
    return {
      path: resolve(fields.get('worktree') ?? ''),
      head: fields.get('HEAD') ?? '',
      branch: branch ? branch.replace(/^refs\/heads\//, '') : null,
      locked: fields.has('locked'),
      prunable: fields.has('prunable'),
    }
  })
}

export function listWorktrees(root: string): Worktree[] {
  return parseWorktreeList(git(root, ['worktree', 'list', '--porcelain']))
}
