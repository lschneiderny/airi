import { execFileSync } from 'node:child_process'

/** What the harness owns, and files that cannot change the run: everything else is the runtime a baseline claims. */
const HARNESS = [':(exclude)packages/qa-tools', ':(exclude)docs', ':(exclude)*.md']

/**
 * The files outside the harness that differ between `revision` and the working tree, untracked files included: every
 * path but `packages/qa-tools`, documentation and Markdown. Throws when git cannot resolve the revision.
 */
export function baselineRuntimeDiff(repoRoot: string, revision: string): { revision: string, runtimeDiff: string[] } {
  const git = (...args: string[]) => execFileSync('git', ['-C', repoRoot, ...args], { encoding: 'utf8' }).split('\n').filter(Boolean)
  const [resolved] = git('rev-parse', '--verify', `${revision}^{commit}`)
  const changed = git('diff', '--name-only', resolved, '--', '.', ...HARNESS)
  const untracked = git('ls-files', '--others', '--exclude-standard', '--', '.', ...HARNESS)
  return { revision: resolved, runtimeDiff: [...new Set([...changed, ...untracked])].sort() }
}
