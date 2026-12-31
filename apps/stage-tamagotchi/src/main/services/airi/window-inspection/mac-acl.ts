import process from 'node:process'

import { Buffer } from 'node:buffer'
import { createRequire } from 'node:module'

type Pointer = unknown

interface SystemFunctions {
  acl_get_link_np: (path: string, type: number) => Pointer | null
  acl_get_entry: (acl: Pointer, id: number, entry: [Pointer]) => number
  acl_get_tag_type: (entry: Pointer, tag: [number]) => number
  acl_get_permset_mask_np: (entry: Pointer, mask: [number]) => number
  acl_free: (acl: Pointer) => number
  statfs: (path: string, volume: Buffer) => number
  errno: () => number
}

// `sys/acl.h` and `sys/errno.h` of macOS.
const ACL_TYPE_EXTENDED = 0x100
const ACL_FIRST_ENTRY = 0
const ACL_NEXT_ENTRY = -1
const ACL_EXTENDED_DENY = 2
const ENOENT = 2

// `struct statfs` with 64-bit inodes and `MNT_IGNORE_OWNERSHIP` of `sys/mount.h`.
const STATFS_BYTES = 2168
const STATFS_FLAGS_OFFSET = 64
const MNT_IGNORE_OWNERSHIP = 0x00200000

/** To list and enter a folder, to read its attributes, extended attributes, and ACL, and to synchronize. */
export const MAC_READ_RIGHTS = 1 << 1 | 1 << 3 | 1 << 7 | 1 << 9 | 1 << 11 | 1 << 20

let functions: SystemFunctions | undefined

/** Loads the system library at the first use, so that an app without an inspection never does. */
function loadSystemFunctions(): SystemFunctions {
  if (functions)
    return functions
  // A session starts within one call, so this cannot wait for `import()`.
  const { errno, load } = createRequire(import.meta.url)('koffi') as typeof import('koffi')
  const system = load('/usr/lib/libSystem.B.dylib')
  return functions = {
    acl_get_link_np: system.func('void *acl_get_link_np(const char *path, int type)'),
    acl_get_entry: system.func('int acl_get_entry(void *acl, int entry_id, _Out_ void **entry)'),
    acl_get_tag_type: system.func('int acl_get_tag_type(void *entry, _Out_ int *tag)'),
    acl_get_permset_mask_np: system.func('int acl_get_permset_mask_np(void *entry, _Out_ uint64_t *mask)'),
    acl_free: system.func('int acl_free(void *acl)'),
    // On Intel, the plain name fills an older structure.
    statfs: system.func(process.arch === 'arm64' ? 'statfs' : 'statfs$INODE64', 'int', ['const char *', 'uint8_t *']),
    errno,
  }
}

/**
 * Whether the volume of `path` keeps the owner of each file. macOS can mount a volume without that, such as an external
 * disk. Each user then sees the files on it as their own, so neither an owner nor a mode keeps anyone out.
 *
 * A volume that cannot be looked at counts as one that does not. On other systems, the answer is `true`.
 */
export function macVolumeKeepsOwners(path: string): boolean {
  if (process.platform !== 'darwin')
    return true
  try {
    const volume = Buffer.alloc(STATFS_BYTES)
    return loadSystemFunctions().statfs(path, volume) === 0 && (volume.readUInt32LE(STATFS_FLAGS_OFFSET) & MNT_IGNORE_OWNERSHIP) === 0
  }
  catch {
    return false
  }
}

/**
 * Whether the macOS ACL of `path` gives nobody more than `rights`. The mode does not show what an ACL allows, and a new
 * file can inherit one. An entry that only denies something is fine, such as the one that macOS puts on a home folder.
 *
 * It does not look up whom an entry names, so an entry for the user alone counts too. An ACL that cannot be read counts
 * as one that gives more. On other systems, there is no such ACL and the answer is `true`.
 *
 * @param path An existing file or folder that others cannot replace meanwhile. A link counts itself, not its target.
 */
export function macAclGivesOnly(path: string, rights: number): boolean {
  if (process.platform !== 'darwin')
    return true
  try {
    const native = loadSystemFunctions()
    const acl = native.acl_get_link_np(path, ACL_TYPE_EXTENDED)
    // Libc gives ENOENT for a file without an ACL: `filesec_get_property` in `gen/filesec.c`.
    if (!acl)
      return native.errno() === ENOENT
    try {
      const entry: [Pointer] = [null]
      const tag: [number] = [0]
      const mask: [number] = [0]
      // Unlike in POSIX.1e, 0 means that there is an entry, and -1 that there is none left.
      for (let id = ACL_FIRST_ENTRY; native.acl_get_entry(acl, id, entry) === 0; id = ACL_NEXT_ENTRY) {
        if (native.acl_get_tag_type(entry[0], tag) !== 0 || native.acl_get_permset_mask_np(entry[0], mask) !== 0)
          return false
        if (tag[0] !== ACL_EXTENDED_DENY && (mask[0] & ~rights) !== 0)
          return false
      }
      return true
    }
    finally {
      native.acl_free(acl)
    }
  }
  catch {
    return false
  }
}
