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
 * @throws When the profile does not exist. The system error names its path.
 */
export function socketDirectoryPrefix(profileDir: string): string {
  return `airi-inspect-${createHash('sha256').update(realpathSync.native(profileDir)).digest('hex').slice(0, 16)}-`
}

/** Whether AIRI gives this path to a socket of this profile. It does not look at what is there. */
export function isSocketPathOf(profileDir: string, socket: string): boolean {
  try {
    const prefix = socketDirectoryPrefix(profileDir)
    const directory = basename(dirname(socket))
    return basename(socket) === SOCKET_NAME && directory.startsWith(prefix) && /^[0-9a-f]{8}$/.test(directory.slice(prefix.length))
  }
  catch {
    return false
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
 * Finds the authorized session of one profile. It looks in no other profile and changes nothing.
 *
 * @throws {InspectionFailure} When there is no session that this command can safely ask.
 */
export function findInspection(profileDir: string, nowMs: number): InspectionDiscovery {
  const content = readDiscoveryFile(join(profileDir, DISCOVERY_FILE))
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

  if (!isSocketPathOf(profileDir, discovery.socket))
    throw new InspectionFailure('unsafe-discovery')
  const directory = dirname(discovery.socket)
  if (!lstatOrNull(directory))
    throw new InspectionFailure('no-session')
  const socket = lstatOrNull(discovery.socket)
  if (!isPrivateDirectory(directory) || (socket && (!socket.isSocket() || !isPrivate(socket))))
    throw new InspectionFailure('unsafe-discovery')
  if (!socket)
    throw new InspectionFailure('no-session')
  return discovery
}
