import process, { argv, env, platform, stderr, stdout } from 'node:process'

import { homedir } from 'node:os'

import { sha } from '~build/git'

import { runDiagnosticsCommand } from './diagnostics/command'

/**
 * The entry of the `airi-diagnostics` command. It runs in the Node mode of Electron, beside an open AIRI or without one,
 * so nothing it imports may load `electron` or a package that the bundle leaves out.
 */
void runDiagnosticsCommand({
  args: argv.slice(2),
  env,
  platform,
  homedir: homedir(),
  cwd: process.cwd(),
  nowMs: Date.now(),
  // The bundle carries its version and release ID in a file that only the packaged command can find.
  build: { version: null, releaseId: null, commit: sha || null },
  stdout,
  stderr,
}).then((code) => {
  process.exitCode = code
})
