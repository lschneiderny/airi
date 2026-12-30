import type { InspectionDiscovery } from '../../../../shared/window-inspection/protocol'

import process from 'node:process'

import { Buffer } from 'node:buffer'
import { randomBytes } from 'node:crypto'
import { chmodSync, lstatSync, mkdtempSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'

import { DISCOVERY_FILE } from '../../../../shared/window-inspection/protocol'
import { isPrivate, isSocketDirectory, lstatOrNull, readDiscoveryFile, SOCKET_DIRECTORY_PREFIX, SOCKET_NAME } from '../../../diagnostics/inspection/discovery'

/**
 * Why a session did not start.
 *
 * - `unsupported-platform`: AIRI has no private socket on this system.
 * - `no-runtime-directory`: `XDG_RUNTIME_DIR`, or the temporary folder of macOS, is missing or takes no new folder.
 * - `runtime-directory-not-private`: other users can use that folder.
 * - `socket-path-too-long`: the system takes no socket at that path.
 * - `listen-failed`: the system refused the socket.
 * - `profile-not-private`: the discovery file could not be written, or not so that only the user can read it.
 */
export type InspectionStartFailureCode
  = | 'unsupported-platform'
    | 'no-runtime-directory'
    | 'runtime-directory-not-private'
    | 'socket-path-too-long'
    | 'listen-failed'
    | 'profile-not-private'

/** It holds no system error, because that names a path with the user's login. */
export class InspectionStartFailure extends Error {
  constructor(readonly code: InspectionStartFailureCode) {
    super(code)
  }
}

/**
 * The folder in which AIRI makes the folder of its socket. `temporaryDir` is `app.getPath('temp')`: macOS has no runtime
 * directory, and its temporary folder is private.
 */
export function inspectionSocketBase({ platform, env, temporaryDir }: { platform: NodeJS.Platform, env: Readonly<Record<string, string | undefined>>, temporaryDir: string }): string {
  if (platform !== 'linux' && platform !== 'darwin')
    throw new InspectionStartFailure('unsupported-platform')
  const base = platform === 'darwin' ? temporaryDir : env.XDG_RUNTIME_DIR
  // The specification of XDG_RUNTIME_DIR says to ignore a relative path.
  if (!base || !isAbsolute(base))
    throw new InspectionStartFailure('no-runtime-directory')
  return base
}

/** The bytes that `sun_path` of the system holds, without the zero at its end. */
const maxSocketPathBytes = (): number => process.platform === 'darwin' ? 103 : 107

/** Makes a private folder with a random name in `base` and returns the path for the socket in it. */
export function createSocketDirectory(base: string): string {
  const found = lstatOrNull(base)
  if (!found)
    throw new InspectionStartFailure('no-runtime-directory')
  if (!found.isDirectory() || !isPrivate(found))
    throw new InspectionStartFailure('runtime-directory-not-private')
  const prefix = join(base, SOCKET_DIRECTORY_PREFIX)
  if (Buffer.byteLength(join(`${prefix}XXXXXX`, SOCKET_NAME)) > maxSocketPathBytes())
    throw new InspectionStartFailure('socket-path-too-long')

  let directory: string
  try {
    directory = mkdtempSync(prefix)
  }
  catch {
    throw new InspectionStartFailure('no-runtime-directory')
  }
  if (!isSocketDirectory(directory)) {
    attempt(() => rmdirSync(directory))
    throw new InspectionStartFailure('runtime-directory-not-private')
  }
  return join(directory, SOCKET_NAME)
}

/** The folder already keeps others out. This also holds for a system that checks only the socket. */
export function protectSocket(path: string): void {
  try {
    chmodSync(path, 0o600)
  }
  catch {
    throw new InspectionStartFailure('listen-failed')
  }
}

/** Removes the socket and its folder, and nothing else that is in there. */
export function removeSocketDirectory(socket: string): void {
  attempt(() => unlinkSync(socket))
  attempt(() => rmdirSync(dirname(socket)))
}

/** Writes the discovery file in one step, so that no client reads half of it. It replaces one that a crash left. */
export function publishDiscovery(profileDir: string, discovery: InspectionDiscovery): void {
  const path = join(profileDir, DISCOVERY_FILE)
  const temporary = `${path}.${randomBytes(6).toString('hex')}.tmp`
  try {
    writeFileSync(temporary, '', { flag: 'wx', mode: 0o600 })
    // Some file systems accept the mode and ignore it. Then the secret must not go there.
    if (!isPrivate(lstatSync(temporary)))
      throw new InspectionStartFailure('profile-not-private')
    writeFileSync(temporary, `${JSON.stringify(discovery)}\n`)
    renameSync(temporary, path)
  }
  catch {
    attempt(() => unlinkSync(temporary))
    throw new InspectionStartFailure('profile-not-private')
  }
}

export function removeDiscovery(profileDir: string): void {
  attempt(() => unlinkSync(join(profileDir, DISCOVERY_FILE)))
}

const TEMPORARY_DISCOVERY = /^window-inspection\.json\.[0-9a-f]{12}\.tmp$/

/**
 * Removes what a crashed AIRI left of its session. Call it once in each start of the app, after this process got the
 * instance lock of the profile and before a session can start. Only then does nothing use these files.
 *
 * It touches only private files of this user with the names that AIRI gives them, and no other profile. The secret in
 * them is worthless, because it ended with the process.
 */
export function removeInspectionLeftovers(profileDir: string): void {
  const socket = leftoverSocket(profileDir)
  if (socket && basename(socket) === SOCKET_NAME && isSocketDirectory(dirname(socket)) && (lstatOrNull(socket)?.isSocket() ?? true))
    removeSocketDirectory(socket)

  let names: string[] = []
  attempt(() => names = readdirSync(profileDir))
  for (const name of names) {
    if (name !== DISCOVERY_FILE && !TEMPORARY_DISCOVERY.test(name))
      continue
    const path = join(profileDir, name)
    const stats = lstatOrNull(path)
    if (stats?.isFile() && isPrivate(stats))
      attempt(() => unlinkSync(path))
  }
}

/** The socket that a leftover discovery file names. The file can be of any protocol, or damaged. */
function leftoverSocket(profileDir: string): string | null {
  try {
    const content = readDiscoveryFile(profileDir)
    return typeof content === 'object' && content !== null && 'socket' in content && typeof content.socket === 'string' && isAbsolute(content.socket) ? content.socket : null
  }
  catch {
    return null
  }
}

/** Each step of a cleanup runs although another one failed. What stays is of no use without the running session. */
function attempt(step: () => void): void {
  try {
    step()
  }
  catch {}
}
