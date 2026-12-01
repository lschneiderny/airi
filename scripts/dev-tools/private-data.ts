import type { LocalIdentity, ScannedLine } from './private-data-plan'

import process from 'node:process'

import { readFileSync } from 'node:fs'
import { hostname, userInfo } from 'node:os'

import { git, repoRoot } from './lib/git'
import { addedLines, findPrivateData, formatFinding, messageLines } from './private-data-plan'

const usage = `Usage:
  pnpm private-data --staged                          lines the index adds (the pre-commit hook)
  pnpm private-data --message <file>                  a commit message (the commit-msg hook)
  pnpm private-data --diff <from> <to> [--identity-only]
                                                      lines added between two commits or trees (pnpm verify)

Fails when a line names this machine's user, host, or Git email, a home folder other than /home/user, or a mounted
volume. A reviewed exception goes on the offending line:
  private-data-ok(<expiry YYYY-MM-DD>, <approving human>): <reason>`

function tryGit(root: string, args: string[]): string | undefined {
  try {
    return git(root, args) || undefined
  }
  catch {
    return undefined
  }
}

function localIdentity(root: string): LocalIdentity {
  return {
    username: userInfo().username,
    hostname: hostname().split('.')[0],
    email: tryGit(root, ['config', 'user.email']),
  }
}

function diffLines(root: string, range: string[]): ScannedLine[] {
  return addedLines(git(root, ['diff', '--unified=0', '--no-color', '--no-ext-diff', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/', ...range]))
}

function main(argv: string[]): number {
  const root = repoRoot(process.cwd())
  let lines: ScannedLine[]
  let identityOnly = argv.includes('--identity-only')
  if (argv[0] === '--staged' && argv.length === 1) {
    lines = diffLines(root, ['--cached'])
    // A merge stages the other side's additions; upstream's content names upstream contributors' own, public paths.
    identityOnly = tryGit(root, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']) !== undefined
  }
  else if (argv[0] === '--message' && argv.length === 2) {
    lines = messageLines(readFileSync(argv[1], 'utf8'))
  }
  else if (argv[0] === '--diff' && argv.length >= 3 && argv.slice(3).every(arg => arg === '--identity-only')) {
    lines = diffLines(root, [argv[1], argv[2]])
  }
  else {
    console.error(usage)
    return 2
  }
  const findings = findPrivateData(lines, localIdentity(root), { now: new Date(), identityOnly })
  if (!findings.length)
    return 0
  console.error('private-data: these lines would publish private data (AGENTS.md, PRIVATE DATA):')
  for (const finding of findings)
    console.error(`  ${formatFinding(finding)}`)
  console.error('Replace each value with a reserved one: example.com, user@example.com, 192.0.2.0/24, /home/user.')
  return 1
}

process.exitCode = main(process.argv.slice(2))
