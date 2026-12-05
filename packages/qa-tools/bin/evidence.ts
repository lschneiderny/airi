import type { MotionAffected, VerifyRunLine } from '../src/evidence/pr-evidence'

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { argv, env, exit, stderr, stdout } from 'node:process'
import { parseArgs } from 'node:util'

import { errorMessageFrom } from '@moeru/std'
import { array, number, object, parse, safeParse, string } from 'valibot'

import { changedFiles, git, gitCommonDir, workingTreeHash } from '../../../scripts/dev-tools/lib/git'
import { changeNeeds, changesRenderLoop, evidenceRows, formatStatusRows, readBody, verifyAtHead, VerifyRunSchema } from '../src/evidence/pr-evidence'
import { TRACK_REPO } from '../src/track/pr-comment'

const usage = `Usage: pnpm evidence status [<pr number>] [--base <ref>]

  status   list the evidence this branch's change needs since the merge base with --base (default origin/main),
           and whether the open pull request shows it; exits 1 while anything is missing. A body line
           "Not run (<shots|clip|identity>): <reason>" stands in for missing evidence. Perf needs a
           pnpm perf:cost check report against the same merge base.
`

class UsageError extends Error {}

const repoRoot = resolve(import.meta.dirname, '..', '..', '..')

function readVerifyLines(): VerifyRunLine[] {
  const dir = env.AIRI_VERIFY_HISTORY_DIR ?? join(gitCommonDir(repoRoot), 'airi-verify')
  return ['runs.1.jsonl', 'runs.jsonl'].flatMap((name) => {
    const path = join(dir, name)
    if (!existsSync(path))
      return []
    return readFileSync(path, 'utf8').split('\n').flatMap((line) => {
      if (!line.trim())
        return []
      try {
        const result = safeParse(VerifyRunSchema, JSON.parse(line))
        return result.success ? [result.output] : []
      }
      catch {
        // A torn last line from a run that was killed mid-write; the history keeps going.
        return []
      }
    })
  })
}

/** `qa:motion3d affected <merge base> HEAD`, read from the verdict line `pnpm verify --gate` also reads. */
function motionAffected(mergeBase: string): MotionAffected {
  const result = spawnSync('pnpm', ['--silent', 'qa:motion3d', 'affected', mergeBase, 'HEAD'], { cwd: repoRoot, encoding: 'utf8' })
  const verdict = /^affected \S+: (AFFECTED|NOT AFFECTED|CANNOT TELL)$/m.exec(result.stdout ?? '')?.[1]
  if (verdict === 'NOT AFFECTED')
    return 'not-affected'
  return verdict === 'AFFECTED' ? 'affected' : 'cannot-tell'
}

function gh(args: readonly string[]): string {
  return execFileSync('gh', args, { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

const PrSchema = array(object({ number: number(), body: string() }))

/** The pull request to read: the one named, or the branch's open one. `null` when the branch has none. */
function pullRequest(branch: string, named: number | null): { number: number, body: string } | null {
  if (named !== null)
    return parse(PrSchema, [JSON.parse(gh(['pr', 'view', String(named), '--repo', TRACK_REPO, '--json', 'number,body']))])[0]
  return parse(PrSchema, JSON.parse(gh(['pr', 'list', '--repo', TRACK_REPO, '--head', branch, '--state', 'open', '--json', 'number,body'])))[0] ?? null
}

function status(base: string, named: number | null): number {
  const branch = git(repoRoot, ['branch', '--show-current'])
  if (!branch && named === null)
    throw new UsageError('HEAD is detached; name the pull request.')
  const head = git(repoRoot, ['rev-parse', 'HEAD'])
  const mergeBase = git(repoRoot, ['merge-base', 'HEAD', base])
  const needs = changeNeeds(changedFiles(repoRoot, mergeBase).map(file => file.path), () => motionAffected(mergeBase))
  const verify = verifyAtHead(readVerifyLines(), { worktree: repoRoot, head, tree: workingTreeHash(repoRoot) })
  const pr = needs.length > 1 ? pullRequest(branch, named) : null
  const tipCovers = (tip: string) => tip === head || (
    spawnSync('git', ['merge-base', '--is-ancestor', tip, 'HEAD'], { cwd: repoRoot }).status === 0
    && !changesRenderLoop(git(repoRoot, ['diff', '--name-only', '--no-renames', '-z', tip, 'HEAD']).split('\0').filter(Boolean))
  )
  const rows = evidenceRows({ needs, head, verify, body: pr ? readBody(pr.body) : null, mergeBase, tipCovers })
  stdout.write(`${pr ? `pull request #${pr.number}\n` : ''}${formatStatusRows(rows)}\n`)
  return rows.some(row => row.state === 'missing') ? 1 : 0
}

function main(args: string[]): number {
  const { values, positionals } = parseArgs({
    args,
    options: { base: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
    allowPositionals: true,
    strict: true,
  })
  if (values.help) {
    stdout.write(usage)
    return 0
  }
  const [command, ...rest] = positionals
  if (command !== 'status')
    throw new UsageError(command ? `unknown command ${command}` : 'a command is required')
  if (rest.length > 1)
    throw new UsageError('status takes at most one pull request number')
  const named = rest.length === 1 ? Number(rest[0]) : null
  if (named !== null && (!Number.isSafeInteger(named) || named <= 0))
    throw new UsageError(`${rest[0]} is not a pull request number`)
  return status(values.base ?? 'origin/main', named)
}

try {
  exit(main(argv.slice(2)))
}
catch (error) {
  const usageError = error instanceof UsageError || (error instanceof TypeError && 'code' in error)
  stderr.write(`qa-tools evidence: ${errorMessageFrom(error) ?? 'failed'}\n${usageError ? usage : ''}`)
  exit(usageError ? 2 : 1)
}
