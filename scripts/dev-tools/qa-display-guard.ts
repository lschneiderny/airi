import type { QaDisplayGuardVerdict, QaSession } from './qa-display-plan'

import process from 'node:process'

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'

import { parseSessionEnv, parseSystemBusPid, qaDisplayGuard, qaDisplayPaths, sessionProcessRunning, takeAllowHostSession } from './qa-display-plan'

// The part of the plan qa-tools uses, so qa-tools imports one qa:display module.
export { isQaDisplayRunScope, isQaDisplaySessionName, qaDisplayPaths, qaDisplayRunScopePattern, takeAllowHostSession } from './qa-display-plan'

/**
 * Exits with code 2 unless this process may open windows or read desktop sensors: on Linux only inside a live
 * `pnpm qa:display` session, or with `--allow-host-session`. Returns the arguments without that flag.
 * The checks read the session's env file and ask the user's systemd for its unit state; they open no display or bus.
 */
export function requireQaDisplaySession(command: string, argv: readonly string[]): string[] {
  const taken = takeAllowHostSession(argv)
  assertQaDisplaySession(command, taken.allowHostSession)
  return taken.argv
}

/** `/proc/<pid>/stat`, or `null` when the process is gone. */
export function procStat(pid: number): string | null {
  try {
    return readFileSync(`/proc/${pid}/stat`, 'utf8')
  }
  catch {
    return null
  }
}

function checkQaDisplaySession(command: string, allowHostSession: boolean): QaDisplayGuardVerdict {
  const env = process.env
  const name = env.AIRI_QA_DISPLAY_SESSION
  const hostRuntimeDir = env.AIRI_QA_HOST_RUNTIME_DIR
  let session: QaSession | null = null
  let unitActive = false
  let systemBusRunning = false
  if (process.platform === 'linux' && !allowHostSession && name && hostRuntimeDir) {
    const paths = qaDisplayPaths(name, hostRuntimeDir)
    session = existsSync(paths.envFile) ? parseSessionEnv(readFileSync(paths.envFile, 'utf8')) : null
    const pid = existsSync(paths.systemBusPid) ? parseSystemBusPid(readFileSync(paths.systemBusPid, 'utf8')) : null
    systemBusRunning = pid !== null && sessionProcessRunning('dbus-daemon', procStat(pid))
    unitActive = spawnSync('systemctl', ['--user', 'is-active', '--quiet', paths.unit], {
      env: { ...env, XDG_RUNTIME_DIR: hostRuntimeDir, DBUS_SESSION_BUS_ADDRESS: `unix:path=${hostRuntimeDir}/bus` },
      stdio: 'ignore',
      timeout: 10_000,
    }).status === 0
  }
  return qaDisplayGuard({ command, platform: process.platform, env, allowHostSession, session, unitActive, systemBusRunning })
}

/** A script must be able to run its cleanup when the display check fails. */
export function assertQaScriptDisplay(): void {
  const verdict = checkQaDisplaySession('exec tsx', false)
  if (!verdict.ok)
    throw new Error(verdict.message)
}

export function assertQaDisplaySession(command: string, allowHostSession: boolean): void {
  const verdict = checkQaDisplaySession(command, allowHostSession)
  if (!verdict.ok) {
    console.error(verdict.message)
    process.exit(2)
  }
}
