import type { RunCommand } from '../shared/diagnostics-command'

import process, { env } from 'node:process'

import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { Refusal } from './refusal'
import { selectCommand } from './selection'
import { importCommand } from './verified-modules'

/**
 * Runs the diagnostic command of the AIRI bundle that this profile uses, without starting AIRI.
 *
 * Only an installer replaces this file, `out/diagnostics/index.mjs`. The command itself comes from the bundle, which an
 * update can replace. Start it as Node.js: `ELECTRON_RUN_AS_NODE=1 <AIRI executable> <this file> [arguments]`.
 */
async function main() {
  // This flag starts the bundled Electron binary as Node. Children of the command must not inherit it.
  delete env.ELECTRON_RUN_AS_NODE

  const args = process.argv.slice(2)
  const profileDir = selectProfile(args)
  const { dir, modules, selection } = await selectCommand(dirname(dirname(fileURLToPath(import.meta.url))), profileDir)
  for (const { reason, releaseId } of selection.rejected)
    process.stderr.write(`airi-diagnostics: update ${releaseId} is not used: ${reason}\n`)
  if (selection.uncertain)
    process.stderr.write('airi-diagnostics: AIRI may still be running that update. Only the running app can tell.\n')

  const { run } = await importCommand(modules, dir) as { run: RunCommand }
  process.exitCode = await run({ args, profileDir, selection })
}

/** Uses `--profile`, then the profile override of the app, then the profile of a packaged app. */
function selectProfile(args: string[]): string {
  const { tokens } = parseArgs({ allowPositionals: true, args, options: { profile: { type: 'string' } }, strict: false, tokens: true })
  let profile: string | undefined
  for (const token of tokens) {
    if (token.kind !== 'option' || token.name !== 'profile')
      continue
    // `--profile --json` lacks its directory. The strict parser of the command refuses it too, but only after selection.
    if (!token.value?.trim() || (!token.inlineValue && /^-./.test(token.value)))
      throw new Refusal('profile-invalid')
    profile = token.value
  }
  if (profile !== undefined)
    return resolve(profile)

  const override = env.APP_USER_DATA_PATH?.trim()
  if (override)
    return resolve(override)

  const configDir = process.platform === 'darwin'
    ? join(homedir(), 'Library/Application Support')
    : env.XDG_CONFIG_HOME || join(homedir(), '.config')
  // Electron names the directory after the app name that `extraMetadata` of `electron-builder.config.ts` sets.
  return join(configDir, 'ai.moeru.airi')
}

main().catch((error: unknown) => {
  // The command reports its own errors. Any other text could hold a path or recorded content.
  const { code, message } = error instanceof Refusal ? error : new Refusal('command-failed')
  process.stderr.write(`airi-diagnostics: ${code}: ${message}\n`)
  process.exitCode = 3
})
