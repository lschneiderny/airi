import type { InspectionDiscovery } from '../../../../shared/window-inspection/protocol'

import process from 'node:process'

import { Buffer } from 'node:buffer'
import { randomBytes } from 'node:crypto'
import { chmodSync, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'

import { DISCOVERY_FILE } from '../../../../shared/window-inspection/protocol'
import { isPrivate, isPrivateDirectory, isSocketPathOf, lstatOrNull, readDiscoveryFile, SOCKET_NAME, socketDirectoryPrefix, trustedDirectory as trustedByMode } from '../../../diagnostics/inspection/discovery'
import { MAC_READ_RIGHTS, macAclGivesOnly, macVolumeKeepsOwners } from './mac-acl'

/**
 * Why a session did not start.
 *
 * - `unsupported-platform`: AIRI has no private socket on this system.
 * - `no-runtime-directory`: `XDG_RUNTIME_DIR`, or the temporary folder of macOS, is missing or takes no new folder.
 * - `runtime-directory-not-private`: other users can use that folder, or replace it or one above it.
 * - `socket-path-too-long`: the system takes no socket at that path.
 * - `listen-failed`: the system refused the socket.
 * - `profile-not-private`: others can replace the profile, a folder above it, or files in it, or the discovery file could
 *   not be written so that only the user can read it.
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

/**
 * Like the check of the client, which has Node.js alone. On macOS, it also refuses a volume that ignores owners, and what
 * an ACL lets others replace.
 */
const trustedDirectory = (path: string) => trustedByMode(path, directory => macVolumeKeepsOwners(directory) && macAclGivesOnly(directory, MAC_READ_RIGHTS))

/** The bytes that `sun_path` of the system holds, without the zero at its end. */
const maxSocketPathBytes = (): number => process.platform === 'darwin' ? 103 : 107

/** The real path of the profile. Everything of a session has to use it, because a link in `profileDir` can change. */
export function resolveProfile(profileDir: string): string {
  const profile = trustedDirectory(profileDir)
  if (!profile)
    throw new InspectionStartFailure('profile-not-private')
  return profile
}

/** Picks the real path for a new socket of this profile, in a folder with a random name in `base`. It makes nothing. */
export function chooseSocketPath(base: string, profile: string): string {
  const found = lstatOrNull(base)
  if (!found)
    throw new InspectionStartFailure('no-runtime-directory')
  const directory = trustedDirectory(base)
  if (!found.isDirectory() || !isPrivate(found) || !directory)
    throw new InspectionStartFailure('runtime-directory-not-private')
  const socket = join(directory, `${socketDirectoryPrefix(profile)}${randomBytes(4).toString('hex')}`, SOCKET_NAME)
  if (Buffer.byteLength(socket) > maxSocketPathBytes())
    throw new InspectionStartFailure('socket-path-too-long')
  return socket
}

/**
 * Makes the folder of the socket. Prepare the discovery file first, because it leads a cleanup to the folder. Once this
 * returns, the folder is the session's to remove. Check it with `requirePrivateSocketDirectory` before using it.
 */
export function createSocketDirectory(socket: string): void {
  try {
    mkdirSync(dirname(socket), { mode: 0o700 })
  }
  catch {
    throw new InspectionStartFailure('no-runtime-directory')
  }
}

/** A new folder can inherit an ACL on macOS, and some file systems ignore the mode. */
export function requirePrivateSocketDirectory(socket: string): void {
  if (!isPrivateDirectory(dirname(socket)) || !macAclGivesOnly(dirname(socket), 0))
    throw new InspectionStartFailure('runtime-directory-not-private')
}

/**
 * Runs `listen`, which has to bind the socket before it returns, so that the socket is private from its first moment.
 * A crash before `protectSocket` then leaves one that the cleanup accepts.
 */
export function bindPrivately(listen: () => void): void {
  const previous = process.umask(0o077)
  try {
    listen()
  }
  finally {
    process.umask(previous)
  }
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

/**
 * Removes the socket and its folder, and nothing else that is in there.
 *
 * @returns Whether the folder is gone. If not, keep the discovery file with `retireDiscovery`.
 */
export function removeSocketDirectory(socket: string): boolean {
  attempt(() => unlinkSync(socket))
  attempt(() => rmdirSync(dirname(socket)))
  return isGone(dirname(socket))
}

/** Whether nothing has this path. A path that cannot be looked at counts as one that is still there. */
function isGone(path: string): boolean {
  try {
    return !lstatSync(path, { throwIfNoEntry: false })
  }
  catch {
    return false
  }
}

/** A new name for a discovery file that no client reads and that the cleanup knows. */
const temporaryDiscovery = (profile: string) => join(profile, `${DISCOVERY_FILE}.${randomBytes(6).toString('hex')}.tmp`)

/**
 * Writes the discovery file under a temporary name, which no client reads, and returns its path. A cleanup finds the
 * socket through it from then on.
 *
 * @param profile The path that `resolveProfile` gave. The folder there still has to be safe.
 */
export function prepareDiscovery(profile: string, discovery: InspectionDiscovery): string {
  if (trustedDirectory(profile) !== profile)
    throw new InspectionStartFailure('profile-not-private')
  const temporary = temporaryDiscovery(profile)
  try {
    const file = openSync(temporary, 'wx', 0o600)
    try {
      // Some file systems accept the mode and ignore it, and macOS adds the ACL that a new file inherits from the folder.
      // Then the secret must not go there.
      if (!isPrivate(fstatSync(file)) || !macAclGivesOnly(temporary, 0))
        throw new InspectionStartFailure('profile-not-private')
      writeFileSync(file, `${JSON.stringify(discovery)}\n`)
    }
    catch (error) {
      removeDiscovery(temporary)
      throw error
    }
    finally {
      closeSync(file)
    }
  }
  catch {
    throw new InspectionStartFailure('profile-not-private')
  }
  return temporary
}

/** Gives the prepared file its name in one step, so that no client reads half of it, and returns its new path. */
export function publishDiscovery(temporary: string): string {
  const path = join(dirname(temporary), DISCOVERY_FILE)
  try {
    renameSync(temporary, path)
  }
  catch {
    throw new InspectionStartFailure('profile-not-private')
  }
  return path
}

export function removeDiscovery(path: string): void {
  attempt(() => unlinkSync(path))
}

/**
 * Hides the discovery file of an ended session from clients, and keeps it, because the folder of its socket is still
 * there and only this file names it. Each cleanup tries again. When the file cannot be renamed, it stays as it is.
 */
export function retireDiscovery(path: string): void {
  if (basename(path) === DISCOVERY_FILE)
    attempt(() => renameSync(path, temporaryDiscovery(dirname(path))))
}

/**
 * Makes room for the discovery file of a new session. A file that is there belongs to an ended session, and can be the
 * only one that names the folder of its socket.
 */
export function retireLeftoverDiscovery(profile: string): void {
  const path = join(profile, DISCOVERY_FILE)
  if (!lstatOrNull(path)?.isFile())
    return
  retireDiscovery(path)
  if (!isGone(path))
    throw new InspectionStartFailure('profile-not-private')
}

const TEMPORARY_DISCOVERY = /^window-inspection\.json\.[0-9a-f]{12}\.tmp$/

/**
 * Removes what a crashed AIRI left of its session. Call it once in each start of the app, after this process got the
 * instance lock of the profile and before a session can start. Only then does nothing use these files.
 *
 * It touches only private files of this user with the names that AIRI gives them for this profile. The secret in them is
 * worthless, because it ended with the process. When others could replace the profile or the folder of a socket, what is
 * in there stays, because it can lead to files that are not AIRI's. As long as something has the path of the socket
 * folder, the discovery file stays too, under a name that no client reads, and the next start tries again.
 */
export function removeInspectionLeftovers(profileDir: string): void {
  let names: string[] = []
  attempt(() => names = readdirSync(profileDir).filter(name => name === DISCOVERY_FILE || TEMPORARY_DISCOVERY.test(name)))
  const profile = names.length > 0 && trustedDirectory(profileDir)
  if (!profile)
    return
  for (const name of names) {
    const path = join(profile, name)
    const stats = lstatOrNull(path)
    // Whoever could write the file chose the folder that it names.
    if (!stats?.isFile() || !isPrivate(stats) || !macAclGivesOnly(path, 0))
      continue
    const socket = leftoverSocket(path)
    if (!socket || !isSocketPathOf(profile, socket) || removeLeftoverSocket(socket))
      removeDiscovery(path)
    else
      retireDiscovery(path)
  }
}

/** Removes the socket and its folder when both are private, and says whether the folder is gone. */
function removeLeftoverSocket(socket: string): boolean {
  const directory = dirname(socket)
  const found = lstatOrNull(socket)
  const removable = isPrivateDirectory(directory) && trustedDirectory(directory) === directory && (!found || (found.isSocket() && isPrivate(found)))
  return removable ? removeSocketDirectory(socket) : isGone(directory)
}

/** The socket that a leftover discovery file names. The file can be of any protocol, or damaged. */
function leftoverSocket(path: string): string | null {
  try {
    const content = readDiscoveryFile(path)
    return typeof content === 'object' && content !== null && 'socket' in content && typeof content.socket === 'string' && isAbsolute(content.socket) ? content.socket : null
  }
  catch {
    return null
  }
}

/** Each step of a cleanup runs although another one failed. */
function attempt(step: () => void): void {
  try {
    step()
  }
  catch {}
}
