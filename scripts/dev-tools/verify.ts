import type { GatedRun } from './lib/gated-tests'
import type { ChangedFile } from './lib/git'
import type { VerifyRun } from './verify-history'
import type { GateNeed, GateQaOutcome, LastVerifyPass, VerifiedTree, VerifyArgs, VerifyStep } from './verify-plan'

import process from 'node:process'

import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs'
import { delimiter, join, relative } from 'node:path'
import { stripVTControlCharacters } from 'node:util'

import { errorMessageFrom } from '@moeru/std'

import { newestMtime } from '../../packages/lab-tools/src/model/core-agent-dist'
import { loadQaEnv } from '../../packages/qa-tools/src/env/load'
import { compileCacheEnv } from './lib/compile-cache'
import { capture, chunkByLength, nodeCommandChunkLimitsFor, run, shimCommandChunkLimits } from './lib/exec'
import { gatedNotice, listGatedTestFiles, planGatedRun, qaGatedFiles } from './lib/gated-tests'
import { changedFiles, defaultBaseRef, git, gitCommonDir, localMainLag, repoRoot, workingTreeHash } from './lib/git'
import { addedLines } from './private-data-plan'
import { addedSourceProblems, historyProblems, inFork, projectProblems, upstreamPaths } from './project-policy'
import { appendVerifyRun, formatVerifyStats, readVerifyStats, verifyHistoryDir } from './verify-history'
import { readLastPass, writeLastPass } from './verify-last-pass'
import { advanceLastPass, advanceTestLabel, defaultWaitSeconds, fixedWaitProblems, followUpChecks, gateQaCommand, gateQaFor, gateQaOutcome, gateRefusal, isUpstreamSyncBranch, lintAllFixable, modelTestsOutcome, parseVerifyArgs, passedTestLabels, planVerify, protectedFileProblems, relatedTestCommand, selectVerifyScope, staleBuildPackagePaths, staleBuildTurboArgs, testPrerequisiteTurboArgs, toolingFile, typecheckFilters, verifyUsage } from './verify-plan'
import { createRunRecord, latestRunRecord, newRunId, pruneRuns, runLogPath, runsDir, waitForRun, writeRunRecord } from './verify-runs'

interface Command {
  label: string
  /**
   * The arguments, or a function that decides them when the command's turn comes, from what the commands before it left
   * on disk. A function that returns `null` skips the command.
   */
  args: string[] | (() => string[] | null)
  /** The package directory the command runs in, relative to the root. Without it, the command runs in the root. */
  packagePath?: string
  env?: Record<string, string>
  /** Runs related tests, so verify records its label's pass and skips the label while that pass holds. */
  relatedTests?: boolean
}

/** Lines of a failed command's output that verify prints when its output is not a terminal. */
const failureTailLines = 60

/**
 * Verify's own output. Every line and all command output go to the run log. On a terminal, command output also streams
 * to the console; otherwise the console gets only `say` lines, which the run record keeps as the run's report.
 */
class Reporter {
  readonly lines: string[] = []

  constructor(readonly tty: boolean, readonly logPath: string | null) {}

  say(line: string): void {
    console.info(line)
    this.lines.push(line)
    this.log(`${line}\n`)
  }

  /** A line of command output that the log already holds, repeated for a reader without a terminal. */
  quote(line: string): void {
    console.info(line)
    this.lines.push(line)
  }

  /** Progress a terminal reader wants and an agent does not. */
  detail(line: string): void {
    if (this.tty)
      console.info(line)
    this.log(`${line}\n`)
  }

  log(text: string): void {
    if (this.logPath)
      appendFileSync(this.logPath, text)
  }
}

/**
 * Runs one command with its output in the run log. On a terminal the output also streams; otherwise a nonzero exit
 * prints the output's tail under `label`.
 */
async function runLogged(out: Reporter, label: string, command: string, args: string[], options: { cwd: string, env: NodeJS.ProcessEnv }): Promise<{ exitCode: number, output: string }> {
  let output = ''
  const exitCode = await run(command, args, {
    ...options,
    echo: out.tty,
    onOutput: (text) => {
      output += text
      out.log(text)
    },
  })
  if (exitCode !== 0 && !out.tty) {
    const lines = stripVTControlCharacters(output).trimEnd().split('\n')
    out.say(`\n${label} exited ${exitCode}${lines.length > failureTailLines ? `; its last ${failureTailLines} lines (all of it is in the full log)` : ''}:`)
    for (const line of lines.slice(-failureTailLines))
      out.quote(line)
  }
  return { exitCode, output }
}

interface StepResult {
  step: VerifyStep
  status: 'passed' | 'failed' | 'skipped'
  detail: string
  durationMs: number
}

function workspacePackages(root: string): { paths: string[], rootDependencyPaths: string[] } {
  const listing = JSON.parse(capture(process.execPath, [join(root, 'node_modules/turbo/bin/turbo'), 'ls', '--output=json'], { cwd: root })) as { packages: { items: { name: string, path: string }[] } }
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { dependencies?: Record<string, string>, devDependencies?: Record<string, string> }
  const rootWorkspaceDeps = new Set(Object.entries({ ...manifest.dependencies, ...manifest.devDependencies }).filter(([, range]) => range.startsWith('workspace:')).map(([name]) => name))
  return {
    paths: listing.packages.items.map(item => item.path.replaceAll('\\', '/')),
    rootDependencyPaths: listing.packages.items.filter(item => rootWorkspaceDeps.has(item.name)).map(item => item.path.replaceAll('\\', '/')),
  }
}

/** The given package directories plus every workspace package that depends on one, through Turbo's package graph. */
function withDependents(root: string, packagePaths: string[]): string[] {
  if (!packagePaths.length)
    return []
  const filters = packagePaths.map(path => `--filter=...{./${path}}`)
  const listing = JSON.parse(capture(process.execPath, [join(root, 'node_modules/turbo/bin/turbo'), 'ls', ...filters, '--output=json'], { cwd: root })) as { packages: { items: { path: string }[] } }
  return listing.packages.items.map(item => item.path.replaceAll('\\', '/'))
}

/** A package's code files on disk, tracked or not, for `fixtureReaders` to search. */
function packageSources(root: string, packagePath: string): { path: string, text: string }[] {
  return git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '--', packagePath])
    .split('\n')
    .filter(path => /\.(?:[cm]?[jt]sx?|vue)$/.test(path) && existsSync(join(root, path)))
    .map(path => ({ path, text: readFileSync(join(root, path), 'utf8') }))
}

function testRunScript(root: string, packagePath: string): string | undefined {
  return (JSON.parse(readFileSync(join(root, packagePath, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }).scripts?.['test:run']
}

/** The diff the lint step scans for private data: `base` to `tree`, identity only on an upstream sync. */
interface AddedLinesScope {
  base: string
  tree: string
  identityOnly: boolean
}

function commandsFor(step: VerifyStep, root: string, plan: ReturnType<typeof planVerify>, testedPackagePaths: string[], packagePaths: string[], added: AddedLinesScope): Command[] | string {
  const node = (entry: string, args: string[]) => [join(root, entry), ...args]
  if (step === 'typecheck') {
    if (plan.typecheck.kind === 'none')
      return 'no workspace package changed'
    const filters = typecheckFilters(plan.typecheck, plan.typecheckPackagePaths)
    const label = plan.typecheck.kind === 'all' ? `every package (${plan.typecheck.reason})` : 'changed packages and their dependents'
    return [{ label, args: node('node_modules/turbo/bin/turbo', ['run', 'typecheck', ...filters, '--output-logs=errors-only']) }]
  }
  if (step === 'lint') {
    if (!plan.lintFiles.length)
      return 'no lintable file changed'
    // A tracked link such as .claude/skills would make ESLint walk a directory outside the changed files.
    const lintFiles = plan.lintFiles.filter(path => lstatSync(join(root, path)).isFile())
    const eslint: Command[] = chunkByLength(lintFiles, shimCommandChunkLimits).map((files, index, all) => ({
      label: `${files.length} changed file(s)${all.length > 1 ? ` [batch ${index + 1}/${all.length}]` : ''}`,
      args: node('node_modules/@moeru/eslint-config/src/moeru-lint.js', files),
    }))
    const privateData: Command = {
      label: 'private data in added lines',
      args: ['--import', 'tsx', join(root, 'scripts/dev-tools/private-data.ts'), '--diff', added.base, added.tree, ...(added.identityOnly ? ['--identity-only'] : [])],
    }
    const i18n: Command[] = plan.i18nCheck ? [{ label: 'translation keys missing from en (x18n)', args: node('node_modules/@x18n/cli/bin.mjs', ['check']) }] : []
    return [...eslint, privateData, ...i18n]
  }
  if (!plan.testFiles.length)
    return 'no code or test data file changed'
  // `vitest related` resolves relative paths against the directory it starts in, so the files are absolute.
  const chunks = chunkByLength(plan.testFiles.map(file => join(root, file)), nodeCommandChunkLimitsFor(process.platform))
  const rebuild: Command = {
    label: 'rebuild stale workspace packages',
    args: node('node_modules/turbo/bin/turbo', testPrerequisiteTurboArgs),
  }
  // Decided after the rebuild, so a package Turbo just rebuilt is not built twice.
  const forceStale: Command = {
    label: 'force-rebuild packages whose dist is older than src',
    args: () => {
      const stale = staleBuildPackagePaths(packagePaths, path => newestMtime(join(root, path)))
      return stale.length ? node('node_modules/turbo/bin/turbo', staleBuildTurboArgs(stale)) : null
    },
  }
  const rootRelated: Command[] = chunks.map(files => ({
    label: 'tests related to changes (root projects)',
    args: node('node_modules/vitest/vitest.mjs', ['related', '--run', '--passWithNoTests', '--config', 'vitest.config.ts', ...files]),
    relatedTests: true,
  }))
  // One Vitest process per package, in the package's own directory and config, one after the other.
  const packageRelated: Command[] = testedPackagePaths.flatMap((packagePath) => {
    const script = testRunScript(root, packagePath)
    const command = script === undefined ? null : relatedTestCommand(script)
    if (!command)
      return []
    return chunks.map(files => ({
      label: `tests related to changes (${packagePath})`,
      args: node('node_modules/vitest/vitest.mjs', [...command.args, ...files]),
      packagePath,
      env: command.env,
      relatedTests: true,
    }))
  })
  return [rebuild, forceStale, ...rootRelated, ...packageRelated]
}

/** The plan `pnpm qa:test:model` makes in this environment: the same files, with `.env.qa` loaded without overriding. */
function modelTestsPlan(root: string, env: NodeJS.ProcessEnv): GatedRun {
  const qaEnv = { ...env }
  const { file } = loadQaEnv(root, qaEnv)
  return planGatedRun(qaGatedFiles(listGatedTestFiles(root)), qaEnv, file, existsSync)
}

async function waitCommand(cacheDir: string, root: string, wait: { id: string | null, timeoutMs: number }): Promise<number> {
  const id = wait.id ?? latestRunRecord(cacheDir, root)?.id
  if (!id) {
    console.error('No verify run has started in this worktree.')
    return 2
  }
  const outcome = await waitForRun(cacheDir, id, { timeoutMs: wait.timeoutMs })
  if (outcome.kind === 'missing') {
    console.error(`No verify run ${id} in ${runsDir(cacheDir)}.`)
    return 2
  }
  const { record } = outcome
  if (outcome.kind === 'running') {
    console.info(`verify run ${id} is still running after ${Math.round(wait.timeoutMs / 1000)}s. Wait again with pnpm verify --wait ${id}\nlog: ${record.log}`)
    return 3
  }
  if (outcome.kind === 'lost') {
    console.info(`verify run ${id} (pid ${record.pid}) ended without recording a result. Its log: ${record.log}`)
    return 1
  }
  console.info(`verify run ${id}, started ${Math.round((Date.now() - record.startedAt) / 1000)}s ago:`)
  for (const line of record.report)
    console.info(line)
  // Any run that did not pass is 1 here; 2 stays a usage error of this --wait.
  return record.exitCode === 0 ? 0 : 1
}

/** Starts this command again as a detached process with the same arguments, minus `--detach`. */
function detach(cacheDir: string, root: string): number {
  const id = newRunId(Date.now(), process.pid)
  const argv = process.argv.slice(2).filter(arg => arg !== '--detach')
  const child = spawn(process.execPath, [...process.execArgv, process.argv[1], ...argv], {
    cwd: process.cwd(),
    env: { ...process.env, AIRI_VERIFY_RUN_ID: id },
    detached: true,
    stdio: 'ignore',
  })
  child.unref()
  if (child.pid === undefined) {
    console.error('verify could not start a background run.')
    return 1
  }
  // Written here as well as by the run, so a --wait that follows at once finds the record. Only when the run has not
  // written its own yet: a fast run can already have recorded its end.
  createRunRecord(cacheDir, { id, pid: child.pid, worktree: root, status: 'running', startedAt: Date.now(), finishedAt: null, exitCode: null, log: runLogPath(cacheDir, id), report: [] })
  console.info(`verify run ${id} started in the background.\n  wait: pnpm verify --wait ${id}   (blocks up to ${defaultWaitSeconds}s; allow the call 10 minutes)\n  log:  ${runLogPath(cacheDir, id)}`)
  return 0
}

async function main(): Promise<number> {
  const parsed = parseVerifyArgs(process.argv.slice(2))
  if (!parsed.ok) {
    console.error(`${parsed.message}\n${verifyUsage}`)
    return 2
  }
  const { args } = parsed
  const root = repoRoot(process.cwd())
  const cacheDir = join(gitCommonDir(root), 'airi-verify')
  const historyDir = verifyHistoryDir(root, process.env)
  if (args.stats) {
    const stats = readVerifyStats(historyDir, args.stats.sinceMs ? Date.now() - args.stats.sinceMs : 0)
    console.info(args.stats.json ? JSON.stringify(stats, null, 2) : formatVerifyStats(stats))
    return 0
  }
  if (args.wait)
    return waitCommand(cacheDir, root, args.wait)
  if (args.gate) {
    const refusal = gateRefusal(git(root, ['branch', '--show-current']) || null)
    if (refusal) {
      console.error(refusal)
      return 2
    }
  }
  if (args.detach)
    return detach(cacheDir, root)
  if (args.dryRun)
    return verifyRun(args, root, cacheDir, historyDir, new Reporter(Boolean(process.stdout.isTTY), null))

  const id = process.env.AIRI_VERIFY_RUN_ID ?? newRunId(Date.now(), process.pid)
  const log = runLogPath(cacheDir, id)
  pruneRuns(cacheDir)
  mkdirSync(runsDir(cacheDir), { recursive: true })
  const startedAt = Date.now()
  const record = { id, pid: process.pid, worktree: root, startedAt, log }
  writeRunRecord(cacheDir, { ...record, status: 'running', finishedAt: null, exitCode: null, report: [] })
  const reporter = new Reporter(Boolean(process.stdout.isTTY), log)
  let code = 1
  try {
    code = await verifyRun(args, root, cacheDir, historyDir, reporter)
  }
  catch (error) {
    reporter.say(`verify broke: ${errorMessageFrom(error) ?? 'unknown error'}`)
  }
  finally {
    reporter.say(`full log: ${log}`)
    writeRunRecord(cacheDir, { ...record, status: code === 0 ? 'passed' : 'failed', finishedAt: Date.now(), exitCode: code, report: reporter.lines })
  }
  return code
}

/** The files that `addedSourceProblems` and `fixedWaitProblems` read. */
const policySources = ['AGENTS.md', '*/AGENTS.md', 'package.json', '*/package.json', '*.ts', '*.tsx', '*.mts', '*.cts', '*.js', '*.jsx', '*.mjs', '*.cjs', '*.vue', '*.css', '*.scss']

/**
 * Project policy over the whole branch, `base` to `tree`, whatever the lint step's own scope is: an incremental run must
 * still see a companion file that an earlier commit deleted.
 */
async function policyProblems(root: string, { base, tree, head, branch, changes }: { base: string, tree: string, head: string, branch: string | null, changes: readonly ChangedFile[] }): Promise<string[]> {
  if (isUpstreamSyncBranch(branch))
    return []
  const tracked = new Set(git(root, ['ls-tree', '-r', '-z', '--name-only', tree]).split('\0'))
  const read = (path: string) => {
    if (!tracked.has(path))
      return undefined
    const file = join(root, path)
    return lstatSync(file, { throwIfNoEntry: false })?.isFile() ? readFileSync(file, 'utf8') : undefined
  }
  const kept = upstreamPaths(read('README.md') ?? '')
  const subjects = git(root, ['log', '--first-parent', '--no-merges', '--format=%s', `${base}..${head}`]).split('\n').filter(Boolean)
  // Renames are found, so moving a file does not count its old lines as additions.
  const diff = git(root, ['-c', 'core.quotePath=false', 'diff', '--unified=0', '--no-color', '--no-ext-diff', '--find-renames', '--src-prefix=a/', '--dst-prefix=b/', base, tree, '--', ...policySources])
  const additions = addedLines(diff).filter(line => inFork(line.path, kept))
  const components = changes.filter(file => file.path.endsWith('.vue')).map(({ path, status }) => ({
    path,
    before: status === 'added' ? undefined : git(root, ['show', `${base}:${path}`]),
    after: status === 'deleted' ? undefined : read(path),
    inFork: inFork(path, kept),
  }))
  // Loaded on demand: the UnoCSS config and TypeScript are slow to start, and most changes touch no component.
  const groupProblems = components.length ? await (await import('./utility-groups')).utilityGroupProblems(root, components) : []
  return [
    ...protectedFileProblems(changes, branch),
    ...projectProblems(changes.filter(file => inFork(file.path, kept)), path => tracked.has(path), read, path => git(root, ['show', `${base}:${path}`])),
    ...historyProblems(branch, subjects),
    ...addedSourceProblems(additions, read),
    ...fixedWaitProblems(additions),
    ...groupProblems,
  ]
}

async function verifyRun(args: VerifyArgs, root: string, cacheDir: string, historyDir: string, out: Reporter): Promise<number> {
  const baseRef = args.base ?? defaultBaseRef(root)
  let base: string
  try {
    base = git(root, ['merge-base', 'HEAD', baseRef])
  }
  catch (error) {
    out.say(`Cannot find the merge base with ${baseRef}: ${errorMessageFrom(error) ?? 'unknown error'}`)
    return 2
  }
  const workspaces = workspacePackages(root)
  const tree = workingTreeHash(root)
  const branch = git(root, ['branch', '--show-current']) || null
  const head = git(root, ['rev-parse', 'HEAD'])
  const context = { branch, mergeBase: base, gate: args.gate }
  const record = branch && !args.gate ? readLastPass(cacheDir, branch) : null
  const recordPass = (advance: (record: LastVerifyPass | null, entry: VerifiedTree) => LastVerifyPass | null) => {
    if (!branch)
      return
    // Reread so a completed step never replaces another step's newer record with the startup copy.
    const next = advance(readLastPass(cacheDir, branch), { tree, head, recordedAt: new Date().toISOString() })
    if (next)
      writeLastPass(cacheDir, branch, next)
  }
  const treeExists = (candidate: string) => {
    try {
      git(root, ['cat-file', '-e', `${candidate}^{tree}`])
      return true
    }
    catch {
      return false
    }
  }
  const planStep = (step: VerifyStep, scopeBase: string) => {
    const changed = changedFiles(root, scopeBase, tree)
    const plan = planVerify(changed, workspaces.paths, workspaces.rootDependencyPaths, packagePath => packageSources(root, packagePath))
    const affected = step === 'test' ? withDependents(root, plan.testPackagePaths) : []
    const commands = commandsFor(step, root, plan, affected, workspaces.paths, { base: scopeBase, tree, identityOnly: isUpstreamSyncBranch(branch) })
    return { changed, affected, commands }
  }
  /**
   * The labels the test step would run for the changes since `since`, or `null` when Git pruned that tree or a manifest,
   * lockfile or other tooling file changed: the plan selects no tests for those, yet they can break any label.
   */
  const testLabelsSince = (since: string) => {
    if (!treeExists(since))
      return null
    const { changed, commands } = planStep('test', since)
    if (changed.some(file => toolingFile.test(file.path)))
      return null
    return new Set(typeof commands === 'string' ? [] : commands.map(item => item.label))
  }
  // Windows spells the variable `Path`; a second `PATH` key would hide the system directories.
  const pathKey = Object.keys(process.env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH'
  // Checks never inherit this run's id; a verify they start is a run of its own.
  const { AIRI_VERIFY_RUN_ID: _runId, ...inherited } = process.env
  // Output is piped so the run log keeps it, which turns colors off in the tools; on a terminal they get them back.
  const color = out.tty && process.env.FORCE_COLOR === undefined && process.env.NO_COLOR === undefined ? { FORCE_COLOR: '1' } : {}
  const env = { ...inherited, ...color, ...compileCacheEnv(process.env, root), [pathKey]: `${join(root, 'node_modules/.bin')}${delimiter}${process.env[pathKey] ?? ''}` }

  out.say(`verify: merge base with ${baseRef} ${base.slice(0, 9)}, tree ${tree.slice(0, 9)}`)
  const lag = localMainLag(root)
  if (lag > 0)
    out.say(`local main is ${lag} commit(s) behind origin/main; this run compares with ${baseRef}`)
  const branchChanges = changedFiles(root, base, tree)
  const results: StepResult[] = []
  const finish = (result: StepResult, history: Pick<VerifyRun, 'scopeBase' | 'mode' | 'commands' | 'files'>) => {
    results.push(result)
    if (!args.dryRun) {
      const status = { passed: 'pass', failed: 'fail', skipped: 'skipped' } as const
      appendVerifyRun(historyDir, {
        ts: Date.now(),
        worktree: root,
        branch,
        head,
        tree,
        ...history,
        step: result.step,
        status: status[result.status],
        durationMs: result.durationMs,
      })
    }
  }
  let gatedTestNotice: string | null = null
  let lintFailed = false
  for (const step of args.steps) {
    if (lintFailed) {
      finish({ step, status: 'skipped', detail: 'not run: lint failed', durationMs: 0 }, { scopeBase: base, mode: 'branch', commands: [], files: [] })
      continue
    }
    const entry = record?.steps[step]
    const scope = selectVerifyScope(context, { record, step, treeExists: entry !== undefined && treeExists(entry.tree) })
    out.say(`[${step}] scope: ${scope.mode === 'incremental' ? `incremental from ${scope.base} (${scope.reason})` : `branch (${scope.reason})`}`)
    const { changed, affected, commands } = planStep(step, scope.base)
    const history: Pick<VerifyRun, 'scopeBase' | 'mode' | 'commands' | 'files'> = {
      scopeBase: scope.base,
      mode: scope.mode,
      commands: [],
      files: changed.map(file => file.path),
    }
    out.say(`[${step}] ${changed.length} changed file(s)`)
    if (args.dryRun) {
      for (const file of changed)
        out.say(`  ${file.status === 'deleted' ? 'D' : 'M'} ${file.path}`)
    }
    if (step === 'lint' && !args.dryRun) {
      const started = Date.now()
      let problems: string[]
      try {
        problems = await policyProblems(root, { base, tree, head, branch, changes: branchChanges })
      }
      catch (error) {
        finish({ step, status: 'failed', detail: 'project policy could not run', durationMs: Date.now() - started }, history)
        throw error
      }
      if (problems.length) {
        out.say(`\n[lint] project policy, over the whole branch:`)
        for (const problem of problems)
          out.say(`  ${problem}`)
        finish({ step, status: 'failed', detail: `project policy: ${problems.length} problem${problems.length === 1 ? '' : 's'}`, durationMs: Date.now() - started }, history)
        lintFailed = true
        continue
      }
    }
    if (typeof commands === 'string') {
      finish({ step, status: 'skipped', detail: commands, durationMs: 0 }, history)
      continue
    }
    if (step === 'test')
      gatedTestNotice = gatedNotice(listGatedTestFiles(root), affected, changed.map(file => file.path), process.env)
    const passedLabels = passedTestLabels(commands.filter(item => item.relatedTests).map(item => item.label), context, record, testLabelsSince)
    const pending = commands.filter(item => !passedLabels.has(item.label))
    const skippedNote = passedLabels.size ? `; already passed, not run again: ${[...passedLabels].join('; ')}` : ''
    if (args.dryRun) {
      for (const item of pending) {
        const line = typeof item.args === 'function' ? '(decided after the commands before it)' : `node ${[relative(root, item.args[0]), ...item.args.slice(1)].join(' ')}`
        out.say(`[${step}] ${item.label}\n  ${item.packagePath ? `(in ${item.packagePath}) ` : ''}${line}`)
      }
      finish({ step, status: 'skipped', detail: `dry run${skippedNote}`, durationMs: 0 }, history)
      continue
    }
    const started = Date.now()
    const failures: string[] = []
    const executed: string[][] = []
    const execution = { ...history, commands: executed }
    let stepOutput = ''
    // Labels with a command that failed or ran while the tree differed from the one this run checks.
    const unprovenLabels = new Set<string>()
    let rebuildFailed = false
    let treeBefore = tree
    try {
      for (const [index, item] of pending.entries()) {
        const args = typeof item.args === 'function' ? item.args() : item.args
        if (!args) {
          out.detail(`\n[${step}] ${item.label}: none`)
          continue
        }
        out.detail(`\n[${step}] ${item.label}`)
        executed.push([process.execPath, ...args])
        const { exitCode, output } = await runLogged(out, `[${step}] ${item.label}`, process.execPath, args, { cwd: item.packagePath ? join(root, item.packagePath) : root, env: { ...env, ...item.env } })
        stepOutput += output
        if (exitCode !== 0) {
          failures.push(`${item.label} exited ${exitCode}`)
          // One failing package says nothing about the others, so the test step reports every failure in one run.
          if (step !== 'test')
            break
        }
        if (step !== 'test')
          continue
        const treeAfter = workingTreeHash(root)
        if (exitCode !== 0 || treeBefore !== tree || treeAfter !== tree)
          unprovenLabels.add(item.label)
        treeBefore = treeAfter
        if (!item.relatedTests) {
          // Tests that follow a failed rebuild may import stale output, so their pass proves nothing.
          rebuildFailed ||= exitCode !== 0
          continue
        }
        // Recorded at once, so a run that is stopped later keeps the pass.
        const labelDone = pending.slice(index + 1).every(later => later.label !== item.label)
        if (labelDone && !rebuildFailed && !unprovenLabels.has(item.label))
          recordPass((last, entry) => advanceTestLabel(last, context, item.label, entry))
      }
    }
    catch (error) {
      finish({ step, status: 'failed', detail: 'command execution failed', durationMs: Date.now() - started }, execution)
      throw error
    }
    const durationMs = Date.now() - started
    if (failures.length) {
      finish({ step, status: 'failed', detail: `${failures.join('; ')}${skippedNote}`, durationMs }, execution)
      if (step === 'lint') {
        lintFailed = true
        if (lintAllFixable(stepOutput))
          out.say('\nhint: every lint problem above is auto-fixable: run pnpm lint:fix, then verify again')
      }
      continue
    }
    const labels = `${pending.length > 3 ? `${pending.length} commands` : pending.map(item => item.label).join('; ')}${skippedNote}`
    // No command failed here, so an unproven label is one whose command ran on another tree, even if it is restored now.
    if (unprovenLabels.size || workingTreeHash(root) !== tree) {
      finish({ step, status: 'passed', detail: `${labels} (not recorded: files changed during the step)`, durationMs }, execution)
      continue
    }
    recordPass((last, entry) => advanceLastPass(last, context, { step, status: 'passed', entry }))
    finish({ step, status: 'passed', detail: labels, durationMs }, execution)
  }

  const qaResults: (GateQaOutcome & { durationMs: number })[] = []
  const met = new Set<GateNeed>()
  if (args.gate && !results.some(result => result.status === 'failed')) {
    for (const qa of gateQaFor(branchChanges)) {
      const command = gateQaCommand(qa, process.platform, base, `verify-${process.pid}`)
      if (typeof command === 'string') {
        qaResults.push({ status: 'skipped', met: [], detail: command, durationMs: 0 })
        continue
      }
      if (args.dryRun) {
        out.say(`[qa] ${command.argv.join(' ')}`)
        continue
      }
      if (qa === 'motion-affected' && git(root, ['rev-parse', 'HEAD^{tree}']) !== tree) {
        qaResults.push({ status: 'skipped', met: [], detail: 'qa:motion3d affected: not run, it reads commits and the working tree has uncommitted changes', durationMs: 0 })
        continue
      }
      const plan = qa === 'model-tests' ? modelTestsPlan(root, env) : null
      if (plan && !plan.ok) {
        qaResults.push({ ...modelTestsOutcome(plan), durationMs: 0 })
        continue
      }
      out.detail(`\n[qa] ${command.argv.join(' ')}`)
      const started = Date.now()
      try {
        const { exitCode, output } = await runLogged(out, `[qa] ${command.argv.join(' ')}`, command.argv[0], command.argv.slice(1), { cwd: root, env })
        const outcome = qa === 'model-tests' ? modelTestsOutcome(plan!, exitCode) : gateQaOutcome(qa, exitCode, output)
        for (const need of outcome.met)
          met.add(need)
        qaResults.push({ ...outcome, durationMs: Date.now() - started })
      }
      finally {
        if (command.after)
          await runLogged(out, `[qa] ${command.after.join(' ')}`, command.after[0], command.after.slice(1), { cwd: root, env })
      }
    }
  }
  const followUps = followUpChecks(branchChanges, met)

  out.say('\nverify summary')
  for (const result of results)
    out.say(`  ${result.step.padEnd(9)} ${result.status.padEnd(7)} ${result.durationMs ? `${(result.durationMs / 1000).toFixed(1)}s ` : ''}${result.detail}`)
  for (const result of qaResults)
    out.say(`  ${'qa'.padEnd(9)} ${result.status.padEnd(7)} ${result.durationMs ? `${(result.durationMs / 1000).toFixed(1)}s ` : ''}${result.detail}`)
  if (gatedTestNotice)
    out.say(gatedTestNotice)
  if (followUps.length > 0) {
    out.say('\nalso needed, not run by verify (docs/ai/context/testing.md):')
    for (const line of followUps)
      out.say(`  ${line}`)
  }
  return [...results, ...qaResults].some(result => result.status === 'failed') ? 1 : 0
}

main().then(code => process.exit(code), (error) => {
  console.error(`verify broke: ${errorMessageFrom(error) ?? 'unknown error'}`)
  process.exit(1)
})
