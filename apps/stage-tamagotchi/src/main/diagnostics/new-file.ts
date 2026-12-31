import type { Buffer } from 'node:buffer'
import type { Stats } from 'node:fs'

import process, { platform } from 'node:process'

import { execFileSync } from 'node:child_process'
import { constants } from 'node:fs'
import { access, link, lstat, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import { publishWhole } from '../services/airi/window-history/report-write'
import { isPrivate } from './inspection/discovery'

/** Why a file could not be saved. */
export type OutputFileCode = 'output-exists' | 'output-not-writable' | 'output-not-private'

/** It holds no error of the system, because that names the path. */
export class OutputFileFailure extends Error {
  constructor(readonly code: OutputFileCode) {
    super(code)
  }
}

const CANCEL_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

/**
 * Finds the real path of a new file, or refuses `path` when it can take none. It creates nothing, so ask this before the
 * user reviews an image. Then save under the returned path, because a link in `path` can lead elsewhere later.
 *
 * @param path An absolute path as the user wrote it. `linked/..` can be a folder that no longer shows once `resolve` or
 *   `join` shortened the path.
 * @throws {OutputFileFailure} `output-exists`, also for a link that leads nowhere, or `output-not-writable`.
 */
export async function requireNewFile(path: string): Promise<string> {
  const refuse = () => {
    throw new OutputFileFailure('output-not-writable')
  }
  const folder = await realpath(dirname(path)).catch(refuse)
  const file = join(folder, basename(path))
  if (await lstat(file).then(() => true, () => false))
    throw new OutputFileFailure('output-exists')
  await access(folder, constants.W_OK | constants.X_OK).catch(refuse)
  return file
}

/** Returns the output of a macOS program. A message about a fault can name the path, so it does not reach the user. */
function askMac(program: string, args: string[], cwd: string): string {
  return execFileSync(program, args, { cwd, encoding: 'utf8', env: {}, stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 })
}

/**
 * Whether `listing`, which `ls -lden` printed for one file, shows mode 0600, no mark after it, and no ACL entries.
 *
 * `+` stands for an ACL. `@` stands for extended attributes and hides the `+`. `ls` can leave out ACL entries, so neither
 * mark shows who can read the file. Both are refused, also when the attributes or the ACL would keep the file private.
 */
function showsPrivateMode(listing: string): boolean {
  return /^-rw-{7} {2}.*\n$/.test(listing)
}

/**
 * Whether `volume`, a line of `mount`, shows a local APFS volume that keeps the owner of each file. The server of a
 * network share decides who can read a file there, and other file systems can make up its owner and mode.
 */
function showsOwnedVolume(volume: string): boolean {
  const [type, ...options] = / \(([^()]+)\)$/.exec(volume)?.[1].split(', ') ?? []
  return type === 'apfs' && options.includes('local') && !options.includes('noowners')
}

/**
 * Whether only this user can open the new file at `path`. A drive can ignore the mode that the file asked for. On macOS,
 * the mode also does not show an ACL that the file inherited, or that the volume ignores owners, as external ones often do.
 *
 * AIRI asks the system library for both in `mac-acl.ts`. This command can load no native module, so it asks the programs
 * of macOS. A file counts as not private when one of them fails or prints something unknown. That includes each volume
 * other than a local APFS one, also when it would keep the file private.
 */
function isPrivateFile(stats: Stats, path: string): boolean {
  if (!isPrivate(stats))
    return false
  if (platform !== 'darwin')
    return true
  const folder = dirname(path)
  const name = basename(path)
  try {
    if (!showsPrivateMode(askMac('/bin/ls', ['-lden', name], folder)))
      return false
    const [, device] = /^.*\n(\S+) /.exec(askMac('/bin/df', ['-P', name], folder)) ?? []
    const volumes = askMac('/sbin/mount', [], folder).split('\n').filter(line => line.startsWith(`${device} on `))
    return volumes.length > 0 && volumes.every(showsOwnedVolume)
  }
  catch {
    return false
  }
}

/**
 * Writes `content` to a new file that only this user can read. The file gets its name only when it is whole. After a
 * failure or a Ctrl+C before that, it removes what it wrote. A link takes a name only when it is free, so this neither replaces nor
 * removes a file of someone else. A drive without hard links, such as one with FAT or exFAT, takes no file.
 *
 * @param onLeftover Runs when the hidden file could not be removed. `saved` says whether the file at `path` is whole.
 * @throws {OutputFileFailure} With any of its codes. `output-not-private` comes before a part of `content` is on the disk.
 */
export async function writeNewFile(path: string, content: Buffer, onLeftover: (saved: boolean) => void): Promise<void> {
  let saved = false
  const cancelled = new AbortController()
  const cancel = (): void => cancelled.abort()
  // Before anything is on the disk, because a signal without a listener ends the command and skips the cleanup.
  for (const signal of CANCEL_SIGNALS)
    process.on(signal, cancel)
  try {
    await publishWhole(dirname(path), content, async (written) => {
      cancelled.signal.throwIfAborted()
      await link(written, path)
      saved = true
    }, {
      beforeWrite: async (handle, written) => {
        if (!isPrivateFile(await handle.stat(), written))
          throw new OutputFileFailure('output-not-private')
      },
      onLeftover: () => onLeftover(saved),
    })
  }
  catch (error) {
    if (error instanceof OutputFileFailure)
      throw error
    throw new OutputFileFailure(error instanceof Error && 'code' in error && error.code === 'EEXIST' ? 'output-exists' : 'output-not-writable')
  }
  finally {
    for (const signal of CANCEL_SIGNALS)
      process.off(signal, cancel)
  }
}
