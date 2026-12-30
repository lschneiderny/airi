import type { Stats } from 'node:fs'

import type { InspectionDiscovery } from '../../../shared/window-inspection/protocol'

import process from 'node:process'

import { Buffer } from 'node:buffer'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

import { DISCOVERY_FILE, INSPECTION_PROTOCOL, inspectionProtocolOf, parseInspectionDiscovery } from '../../../shared/window-inspection/protocol'
import { InspectionFailure } from './failure'

/** `mkdtemp` adds six characters. The names are short because a socket path has a small limit. */
export const SOCKET_DIRECTORY_PREFIX = 'airi-inspect-'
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

/** Whether `path` has the name and the protection of a folder that AIRI makes for its socket. A link does not count. */
export function isSocketDirectory(path: string): boolean {
  const stats = lstatOrNull(path)
  return !!stats?.isDirectory() && isPrivate(stats) && /^airi-inspect-[A-Z0-9]{6}$/i.test(basename(path))
}

/**
 * The content of the discovery file as JSON, or `null` when there is no file.
 *
 * @throws {InspectionFailure} `unsafe-discovery` for a link, a file that others can use, and anything that is no JSON.
 */
export function readDiscoveryFile(profileDir: string): unknown {
  let file: number
  try {
    file = openSync(join(profileDir, DISCOVERY_FILE), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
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
  const content = readDiscoveryFile(profileDir)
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

  const directory = dirname(discovery.socket)
  if (!lstatOrNull(directory))
    throw new InspectionFailure('no-session')
  const socket = lstatOrNull(discovery.socket)
  if (!isSocketDirectory(directory) || basename(discovery.socket) !== SOCKET_NAME || (socket && (!socket.isSocket() || !isPrivate(socket))))
    throw new InspectionFailure('unsafe-discovery')
  if (!socket)
    throw new InspectionFailure('no-session')
  return discovery
}
