import type { Stats } from 'node:fs'

import type { InspectionDiscovery } from '../../../shared/window-inspection/protocol'

import process from 'node:process'

import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

import { DISCOVERY_FILE, INSPECTION_PROTOCOL, inspectionProtocolOf, parseInspectionDiscovery } from '../../../shared/window-inspection/protocol'
import { InspectionFailure } from './failure'

/** The names are short because a socket path has a small limit. */
export const SOCKET_NAME = 's'

/** A valid file has about 300 bytes. */
const MAX_DISCOVERY_BYTES = 4096

/** Whether the file belongs to this user and nobody else has any access to it. */
export function isPrivate(stats: Stats): boolean {
  return stats.uid === process.getuid?.() && (stats.mode & 0o077) === 0
}

/** `null` when nothing is there, or when it cannot be looked at. */
export function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path)
  }
  catch {
    return null
  }
}

/**
 * How the names of the socket folders of one profile start. Eight random hexadecimal digits follow. The name holds the
 * profile, so that a copy of its discovery file in another profile leads to nothing.
 *
 * @param profile The real path of the profile.
 */
export function socketDirectoryPrefix(profile: string): string {
  return `airi-inspect-${createHash('sha256').update(profile).digest('hex').slice(0, 16)}-`
}

/** Whether AIRI gives this path to a socket of the profile with this real path. It does not look at what is there. */
export function isSocketPathOf(profile: string, socket: string): boolean {
  const prefix = socketDirectoryPrefix(profile)
  const directory = basename(dirname(socket))
  return basename(socket) === SOCKET_NAME && directory.startsWith(prefix) && /^[0-9a-f]{8}$/.test(directory.slice(prefix.length))
}

/**
 * The real path of a folder of this user, or `null` when another user could put a different folder or file in its place.
 * Use the files in it through the returned path, because a link in `path` can lead elsewhere later.
 *
 * It checks from the root down, so that nobody can replace a folder once the one above it passed. A folder such as
 * `/tmp`, in which only the owner of an entry can replace it, is safe above another one. On Linux, the mode also covers
 * what an ACL allows.
 *
 * @param path The folder. It can be a link.
 * @param isSafe Checks what the mode does not say. When it throws, the folder is not safe.
 */
export function trustedDirectory(path: string, isSafe: (directory: string) => boolean = () => true): string | null {
  try {
    const real = realpathSync.native(path)
    const directories = [real]
    while (directories[0] !== dirname(directories[0]!))
      directories.unshift(dirname(directories[0]!))
    for (const directory of directories) {
      const { mode, uid } = lstatSync(directory)
      const above = directory !== real
      const owned = uid === process.getuid?.() || (above && uid === 0)
      const sticky = above && (mode & 0o1000) !== 0
      const writable = (mode & 0o022) !== 0
      if (!owned || (writable && !sticky) || !isSafe(directory))
        return null
    }
    return real
  }
  catch {
    return null
  }
}

/** Whether `path` is a folder that only this user can enter. A link does not count. */
export function isPrivateDirectory(path: string): boolean {
  const stats = lstatOrNull(path)
  return !!stats?.isDirectory() && isPrivate(stats)
}

/**
 * The content of the discovery file at `path` as JSON, or `null` when there is no file.
 *
 * @throws {InspectionFailure} `unsafe-discovery` for a link, a file that others can use, and anything that is no JSON.
 */
export function readDiscoveryFile(path: string): unknown {
  let file: number
  try {
    file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  }
  catch (error) {
    if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR'))
      return null
    throw new InspectionFailure('unsafe-discovery')
  }
  try {
    const stats = fstatSync(file)
    if (!stats.isFile() || !isPrivate(stats) || stats.size > MAX_DISCOVERY_BYTES)
      throw new InspectionFailure('unsafe-discovery')
    const bytes = Buffer.alloc(MAX_DISCOVERY_BYTES)
    return JSON.parse(bytes.toString('utf8', 0, readSync(file, bytes)))
  }
  catch {
    throw new InspectionFailure('unsafe-discovery')
  }
  finally {
    closeSync(file)
  }
}

/**
 * Whether the time of a session that AIRI confirmed is over. After the confirmed end, a renewal still counts while the
 * profile names it. It is not found once AIRI removed the file, and the file of another session says nothing about it.
 */
export function isInspectionOver(profileDir: string, { session, expiresAt }: Pick<InspectionDiscovery, 'session' | 'expiresAt'>, nowMs: number): boolean {
  if (nowMs < Date.parse(expiresAt))
    return false
  try {
    const profile = trustedDirectory(profileDir)
    const published = profile && parseInspectionDiscovery(readDiscoveryFile(join(profile, DISCOVERY_FILE)))
    return !published || published.session !== session || Date.parse(published.expiresAt) <= nowMs
  }
  catch {
    return true
  }
}

/**
 * Finds the authorized session of one profile. It looks in no other profile and changes nothing.
 *
 * @throws {InspectionFailure} When there is no session that this command can safely ask.
 */
export function findInspection(profileDir: string, nowMs: number): InspectionDiscovery {
  const profile = trustedDirectory(profileDir)
  if (!profile)
    throw new InspectionFailure(lstatOrNull(join(profileDir, DISCOVERY_FILE)) ? 'unsafe-discovery' : 'no-session')
  const content = readDiscoveryFile(join(profile, DISCOVERY_FILE))
  if (content === null)
    throw new InspectionFailure('no-session')
  const protocol = inspectionProtocolOf(content)
  if (protocol !== null && protocol !== INSPECTION_PROTOCOL)
    throw new InspectionFailure('unsupported-protocol', protocol)
  const discovery = parseInspectionDiscovery(content)
  if (!discovery)
    throw new InspectionFailure('unsafe-discovery')
  if (Date.parse(discovery.expiresAt) <= nowMs)
    throw new InspectionFailure('session-expired')

  if (!isSocketPathOf(profile, discovery.socket))
    throw new InspectionFailure('unsafe-discovery')
  const directory = dirname(discovery.socket)
  if (!lstatOrNull(directory))
    throw new InspectionFailure('no-session')
  const socket = lstatOrNull(discovery.socket)
  // AIRI writes the real path, so a link in it is none of its own.
  if (!isPrivateDirectory(directory) || trustedDirectory(directory) !== directory || (socket && (!socket.isSocket() || !isPrivate(socket))))
    throw new InspectionFailure('unsafe-discovery')
  if (!socket)
    throw new InspectionFailure('no-session')
  return discovery
}
