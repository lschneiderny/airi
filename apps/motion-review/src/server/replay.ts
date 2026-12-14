import process from 'node:process'

import { join, resolve } from 'node:path'

import { errorMessageFrom } from '@moeru/std'
import { loadQaEnv } from '@proj-airi/qa-tools/env/load'

import { readConfig } from './config'
import { ReplayFolder } from './replays'

/**
 * `pnpm -F @proj-airi/motion-review replay <run A> <run B>`: copies two `qa:motion3d capture` runs into a replay the
 * site lists, run A on the left. It refuses runs that cannot be compared and writes nothing then.
 */
async function main(): Promise<number> {
  loadQaEnv(join(import.meta.dirname, '../../../..'))
  const cwd = process.env.INIT_CWD ?? process.cwd()
  const runs = process.argv.slice(2)
  if (runs.length !== 2) {
    console.error('Usage: pnpm -F @proj-airi/motion-review replay <capture run A> <capture run B>')
    return 2
  }
  const { replays } = readConfig(process.env)
  const id = await new ReplayFolder(replays).add(resolve(cwd, runs[0]), resolve(cwd, runs[1]))
  console.info(JSON.stringify({ ok: true, id, dir: join(replays, id) }))
  return 0
}

main().then((code) => {
  process.exitCode = code
}, (error: unknown) => {
  console.error(`motion review replay: ${errorMessageFrom(error) ?? 'failed'}`)
  process.exitCode = 1
})
