import type { RunCommand } from '../shared/diagnostics-command'

import process, { env } from 'node:process'

import { homedir } from 'node:os'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { wantsJson } from '../shared/diagnostics-command'
import { selectProfile } from '../shared/diagnostics-profile'
import { Refusal } from './refusal'
import { selectCommand } from './selection'
import { importCommand } from './verified-modules'

const args = process.argv.slice(2)
const json = wantsJson(args)
let started = false

/**
 * Runs the diagnostic command of the AIRI bundle that this profile uses, without starting AIRI.
 *
 * Only an installer replaces this file, `out/diagnostics/index.mjs`. The command itself comes from the bundle, which an
 * update can replace. Start it as Node.js: `ELECTRON_RUN_AS_NODE=1 <AIRI executable> <this file> [arguments]`.
 */
async function main() {
  // This flag starts the bundled Electron binary as Node. Children of the command must not inherit it.
  delete env.ELECTRON_RUN_AS_NODE

  const profile = selectProfile(args, { cwd: process.cwd(), env, homedir: homedir(), platform: process.platform })
  if (!profile)
    throw new Refusal('profile-invalid')
  const { dir, modules, selection } = await selectCommand(dirname(dirname(fileURLToPath(import.meta.url))), profile.path)
  // The command puts the whole selection in its JSON document.
  if (!json) {
    for (const { reason, releaseId } of selection.rejected)
      process.stderr.write(`airi-diagnostics: update ${releaseId} is not used: ${reason}\n`)
    if (selection.uncertain)
      process.stderr.write('airi-diagnostics: AIRI may still be running that update. Only the running app can tell.\n')
  }

  const { run } = await importCommand(modules, dir) as { run?: RunCommand }
  if (typeof run !== 'function')
    throw new Refusal('command-missing')
  started = true
  process.exitCode = await run({ args, profileDir: profile.path, profileSource: profile.source, selection })
}

main().catch((error: unknown) => {
  // The command reports its own errors. Any other text could hold a path or recorded content.
  const { code, message } = error instanceof Refusal ? error : new Refusal('command-failed')
  // A command that started may have printed a part of its own document.
  if (json && !started)
    process.stdout.write(`${JSON.stringify({ command: null, selection: null, notices: [], errors: [{ code }], omitted: { notices: {}, errors: {} } })}\n`)
  else
    process.stderr.write(`airi-diagnostics: ${code}: ${message}\n`)
  process.exitCode = 3
})
