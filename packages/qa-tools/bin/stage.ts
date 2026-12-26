import process from 'node:process'

import { resolve } from 'node:path'

import { requireQaDisplaySession } from '../../../scripts/dev-tools/qa-display-guard'
import { loadQaEnv } from '../src/env/load'
import { runStageCli } from '../src/stage/cli'

const repoRoot = resolve(import.meta.dirname, '..', '..', '..')
loadQaEnv(repoRoot)

const [command, ...rest] = process.argv.slice(2)
// `handoff` launches the app itself, and `measure` moves the session's pointer through KWin, so on Linux both run only
// inside a QA display session, like `qa:smoke`.
const guarded = command === 'handoff' || command === 'measure'
const argv = guarded ? [command, ...requireQaDisplaySession(`qa:stage ${command}`, rest)] : process.argv.slice(2)
const interrupt = new AbortController()
const stop = () => interrupt.abort(new Error('interrupted'))
const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
// The handlers stay until the command ends, so a second signal does not break the orderly exit.
signals.forEach(name => process.on(name, stop))

void runStageCli(argv, {
  repoRoot,
  // pnpm runs package scripts in the package directory; INIT_CWD is where the user typed the command.
  cwd: process.env.INIT_CWD ?? process.cwd(),
  selfPids: [process.pid, process.ppid],
  signal: interrupt.signal,
}).then((code) => {
  // An interrupted command abandons its connects, evaluations and a teardown past its deadline; they must not hold the exit.
  if (interrupt.signal.aborted)
    process.exit(code)
  signals.forEach(name => process.off(name, stop))
  process.exitCode = code
})
