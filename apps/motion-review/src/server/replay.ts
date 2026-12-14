import process from 'node:process'

import { join, resolve } from 'node:path'

import { errorMessageFrom } from '@moeru/std'
import { loadQaEnv } from '@proj-airi/qa-tools/env/load'

import { readConfig } from './config'
import { ReplayFolder } from './replays'

/**
 * `pnpm -F @proj-airi/motion-review replay <run A> <run B>`: copies two `qa:motion3d capture` runs into a replay the
 * site lists, run A on the left. `--report-a` and `--report-b` give a side the `qa:motion3d run --secondary-report`
 * report of the same recipe at the same commit, which the rig inspector shows as measured crossings. It refuses runs
 * that cannot be compared, and a report of another run, and writes nothing then.
 */
async function main(): Promise<number> {
  loadQaEnv(join(import.meta.dirname, '../../../..'))
  const cwd = process.env.INIT_CWD ?? process.cwd()
  const runs: string[] = []
  const reports: Partial<Record<'a' | 'b', string>> = {}
  const args = process.argv.slice(2)
  for (let i = 0; i < args.length; i++) {
    const flag = args[i] === '--report-a' ? 'a' : args[i] === '--report-b' ? 'b' : undefined
    if (flag && args[i + 1] !== undefined && reports[flag] === undefined)
      reports[flag] = resolve(cwd, args[++i])
    else if (!args[i].startsWith('--'))
      runs.push(args[i])
    else
      runs.length = 3
  }
  if (runs.length !== 2) {
    console.error('Usage: pnpm -F @proj-airi/motion-review replay <capture run A> <capture run B> [--report-a <secondary-report.json>] [--report-b <secondary-report.json>]')
    return 2
  }
  const { replays } = readConfig(process.env)
  const id = await new ReplayFolder(replays).add(resolve(cwd, runs[0]), resolve(cwd, runs[1]), new Date(), reports)
  console.info(JSON.stringify({ ok: true, id, dir: join(replays, id) }))
  return 0
}

main().then((code) => {
  process.exitCode = code
}, (error: unknown) => {
  console.error(`motion review replay: ${errorMessageFrom(error) ?? 'failed'}`)
  process.exitCode = 1
})
