import process from 'node:process'

import { resolve } from 'node:path'

import { loadQaEnv } from '@proj-airi/qa-tools/env/load'

import { commandList, findCommand, helpFor, topicList } from '../src/t2-3d/cli/commands'
import { takeJsonOption, VerdictRecorder } from '../src/t2-3d/verdicts'

export interface Motion3dCliContext {
  readonly repoRoot: string
  /** Paths supplied by the user resolve against INIT_CWD. */
  readonly cwd: string
  readonly signal: AbortSignal
  /** Present when `--json <path>` was given; gate and report commands record their lines into it. */
  readonly verdicts?: VerdictRecorder
}

const repoRoot = resolve(import.meta.dirname, '..', '..', '..')
loadQaEnv(repoRoot)
const interrupt = new AbortController()
const stop = () => interrupt.abort(new Error('interrupted'))
process.on('SIGINT', stop)
process.on('SIGTERM', stop)

async function main(): Promise<number> {
  const help = await helpFor(process.argv.slice(2))
  if (help !== undefined) {
    console.info(help)
    return 0
  }
  const [command, ...given] = process.argv.slice(2)
  const json = takeJsonOption(given)
  if ('error' in json) {
    console.error(`lab:motion3d ${command}: ${json.error}`)
    return 2
  }
  // A topic that measures and never judges is refused before a recorder exists, so no verdict file is written.
  if (command === 'report' && json.path !== null && findCommand([command, ...json.args])?.command.noVerdict) {
    const topic = json.args[0]
    console.error(`lab:motion3d report ${topic} measures and records no verdict; read each run's ${topic}.json instead of --json`)
    return 2
  }
  const cwd = process.env.INIT_CWD ?? process.cwd()
  // A report's verdict file names its topic, as before topics moved under `report`, so stored verdicts stay comparable.
  const label = command === 'report' ? json.args[0] : command
  const verdicts = json.path === null ? undefined : new VerdictRecorder(label ?? '', resolve(cwd, json.path))
  const code = await dispatch(command === undefined ? [] : [command, ...json.args], { repoRoot, cwd, signal: interrupt.signal, verdicts })
  return verdicts ? verdicts.finish(interrupt.signal.aborted ? 130 : code) : code
}

async function dispatch(argv: string[], context: Motion3dCliContext): Promise<number> {
  const found = findCommand(argv)
  if (!found) {
    console.error(argv[0] === 'report' ? topicList : commandList)
    return 2
  }
  const { run } = await found.command.load()
  return run(found.args, context)
}

void main().then((code) => {
  process.exitCode = interrupt.signal.aborted ? 130 : code
}).finally(() => {
  process.off('SIGINT', stop)
  process.off('SIGTERM', stop)
})
