// Runs the full test suite in the perf tracker's runner worktree each night, after the perf job. `node` starts this
// file directly, without tsx, and it imports Node built-ins only, so that it still reports a runner whose install broke.
import process from 'node:process'

import { execFileSync, spawn } from 'node:child_process'
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { stripVTControlCharacters } from 'node:util'

const UNIT = 'airi-nightly-tests.service'
const PERF_UNIT = 'airi-perf-track.service'
const USAGE = `Usage: pnpm test:nightly install | uninstall

install adds ${UNIT}, which starts whenever ${PERF_UNIT} ends.
The unit itself calls the third command, run, in the perf tracker's runner worktree.`

const root = resolve(import.meta.dirname, '../../../..')
const stateDir = process.env.AIRI_NIGHTLY_TESTS_DIR || join(process.env.XDG_STATE_HOME || join(homedir(), '.local/state'), 'airi-nightly-tests')
const recordPath = join(stateDir, 'runs.tsv')
const unitPath = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'systemd/user', UNIT)

/** Each suite with the names of what failed in its output. No names means that the suite never got to its tests. */
const SUITES = [
  {
    script: 'test:run',
    // Turbo's summary: ` Failed:    @proj-airi/a#test:run, @proj-airi/b#build`.
    failures: (output: string) => (/^\s*Failed:\s+(\S.*)$/m.exec(output)?.[1] ?? '').split(', ').filter(Boolean).map(task => task.replace(/#test:run$/, '')),
  },
  {
    script: 'test:root',
    // Vitest's summary counts the test files even when only an unhandled error failed the run.
    failures: (output: string) => /^\s*Test Files\s+\d/m.test(output) ? ['test:root'] : [],
  },
]

function capture(command: string, args: readonly string[]): string {
  return execFileSync(command, [...args], { cwd: root, encoding: 'utf8' }).trim()
}

const systemctl = (...args: string[]) => capture('systemctl', ['--user', ...args])

/** Why the runner is not at a prepared `origin/main`, or `null` when it is. */
function runnerProblem(): string | null {
  const perf = systemctl('show', PERF_UNIT, '--property=Result,ExecMainStartTimestampMonotonic').split('\n')
  // The perf job prepares the runner before its main process starts. A tick that failed later leaves the runner ready.
  if (!perf.includes('Result=success') && perf.includes('ExecMainStartTimestampMonotonic=0'))
    return `${PERF_UNIT} failed before its tick, so the runner is not prepared`
  const changes = capture('git', ['status', '--porcelain'])
  return changes ? `the runner has changes: ${changes.replaceAll('\n', ', ')}` : null
}

function runScript(script: string, log: number): Promise<number | null> {
  return new Promise((resolveCode) => {
    const child = spawn('pnpm', [script], { cwd: root, stdio: ['ignore', log, log] })
    child.once('error', (error) => {
      console.error(error)
      resolveCode(null)
    })
    child.once('close', resolveCode)
  })
}

async function run(): Promise<number> {
  // The run removes what the tests leave behind, so it must not start where someone may be editing.
  if (capture('git', ['branch', '--show-current']))
    throw new Error('run works only in a detached checkout, such as the runner worktree')

  const started = new Date()
  // The sv locale writes a local time as 2026-12-22 01:05:07.
  const startedText = started.toLocaleString('sv')
  const commit = capture('git', ['rev-parse', 'HEAD'])
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  if (!existsSync(recordPath))
    writeFileSync(recordPath, 'started\tcommit\tresult\tminutes\tdetail\n')
  const record = (result: 'passed' | 'failed' | 'skipped' | 'could-not-run', detail: string) => {
    const minutes = ((Date.now() - started.getTime()) / 60_000).toFixed(1)
    appendFileSync(recordPath, `${[startedText, commit, result, minutes, detail].join('\t')}\n`)
    process.stdout.write(`${result}: ${detail}\n`)
  }

  const problem = runnerProblem()
  if (problem) {
    record('could-not-run', problem)
    return 1
  }
  const tested = readFileSync(recordPath, 'utf8').split('\n').some((line) => {
    const [, testedCommit, result] = line.split('\t')
    return testedCommit === commit && (result === 'passed' || result === 'failed')
  })
  if (tested) {
    record('skipped', 'this commit already has a result')
    return 0
  }

  let stopped = false
  // systemd sends SIGTERM twice at a timeout: to the service, and again to what outlives ExecStopPost.
  process.on('SIGTERM', () => {
    stopped = true
  })
  const logPath = join(stateDir, `${startedText.replace(' ', '-').replaceAll(':', '')}.log`)
  const log = openSync(logPath, 'w')
  const failed: string[] = []
  const broken: string[] = []
  for (const suite of SUITES) {
    const start = statSync(logPath).size
    const code = await runScript(suite.script, log)
    if (stopped)
      break
    if (code === 0)
      continue
    const names = suite.failures(stripVTControlCharacters(readFileSync(logPath).subarray(start).toString('utf8')))
    failed.push(...names)
    if (names.length === 0)
      broken.push(`pnpm ${suite.script} exited ${code} without a test result`)
  }
  closeSync(log)

  // The next perf job checks out a new commit here, and a file that a test left behind could block that.
  capture('git', ['reset', '--quiet', '--hard'])
  capture('git', ['clean', '--quiet', '-fd'])

  if (stopped) {
    record('could-not-run', `stopped before the suite finished; log ${logPath}`)
    return 1
  }
  if (failed.length === 0 && broken.length > 0) {
    record('could-not-run', `${broken.join(', ')}; log ${logPath}`)
    return 1
  }
  if (failed.length === 0) {
    record('passed', `log ${logPath}`)
    return 0
  }
  const summary = [...failed, ...broken].join(', ')
  record('failed', `${summary}; log ${logPath}`)
  execFileSync('notify-send', ['--app-name=AIRI', 'Nightly tests failed', `${summary}\nmain ${commit.slice(0, 7)}, log ${logPath}`])
  return 0
}

function install(): void {
  const runner = systemctl('show', PERF_UNIT, '--property=WorkingDirectory', '--value')
  if (!runner)
    throw new Error(`${PERF_UNIT} is not installed; run pnpm perf:track install-timer first`)
  // The PATH that found the perf job's pnpm, so the suite runs on the toolchain that installed the runner.
  const environment = systemctl('show', PERF_UNIT, '--property=Environment', '--value')
  mkdirSync(dirname(unitPath), { recursive: true })
  // Starting the perf job queues this unit, and After= holds it until that job ends, failed or not.
  // `run` exits 0 once it reported failed tests, so ExecStopPost speaks for every other failure.
  // Before the first login XDG_CURRENT_DESKTOP is unset, and stage-ui's visual baselines need KDE.
  writeFileSync(unitPath, `[Unit]
Description=AIRI nightly full test suite (pnpm test:run and pnpm test:root)
After=${PERF_UNIT}

[Service]
Type=oneshot
Environment=${environment}
Environment=XDG_CURRENT_DESKTOP=KDE
TimeoutStartSec=2h
ExecStart=/usr/bin/systemd-inhibit --what=sleep:idle --mode=block --who=airi-nightly-tests "--why=nightly full test suite" node ${join(runner, 'packages/qa-tools/src/nightly-tests/nightly-tests.ts')} run
ExecStopPost=/bin/sh -c 'test "$$SERVICE_RESULT" = success || notify-send --app-name=AIRI "Nightly tests could not run" "See journalctl --user -u ${UNIT}"'

[Install]
WantedBy=${PERF_UNIT}
`)
  systemctl('daemon-reload')
  systemctl('enable', UNIT)
  process.stdout.write(`installed ${unitPath}\nit runs in ${runner} after each ${PERF_UNIT} and records each night in ${recordPath}\n`)
}

function uninstall(): void {
  if (existsSync(unitPath)) {
    systemctl('disable', '--now', UNIT)
    rmSync(unitPath)
    systemctl('daemon-reload')
  }
  process.stdout.write(`${UNIT} is not installed; its record and logs stay in ${stateDir}\n`)
}

async function main(args: readonly string[]): Promise<number> {
  const command = args.length === 1 ? args[0] : undefined
  switch (command) {
    case 'run':
      return await run()
    case 'install':
      install()
      return 0
    case 'uninstall':
      uninstall()
      return 0
    default:
      process.stderr.write(`${USAGE}\n`)
      return 2
  }
}

main(process.argv.slice(2)).then((code) => {
  process.exitCode = code
}, (error) => {
  console.error(error)
  process.exitCode = 1
})
