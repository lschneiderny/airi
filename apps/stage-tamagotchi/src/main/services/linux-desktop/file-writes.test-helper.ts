import fs from 'node:fs'

import { Buffer } from 'node:buffer'
import { syncBuiltinESMExports } from 'node:module'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { vi } from 'vitest'

export interface FileWrite {
  path: string
  /** Undefined when the call names a file without its content, such as an open or a rename. */
  text: string | undefined
}

/**
 * Records this process's writes below `root` when they are called, so a file that is removed again still counts. Every
 * call reaches the disk unchanged. A descriptor or file handle is known by the call that opened it. A native module,
 * another process, and a function that a module took from `fs` before this call are not seen.
 *
 * `restore` puts the functions of `node:fs` back.
 */
export function recordFileWrites(root: string): { writes: () => FileWrite[], restore: () => void } {
  const realRoot = fs.realpathSync(root)
  const contents = [
    vi.spyOn(fs, 'writeFile'),
    vi.spyOn(fs, 'writeFileSync'),
    vi.spyOn(fs, 'appendFile'),
    vi.spyOn(fs, 'appendFileSync'),
    vi.spyOn(fs.promises, 'writeFile'),
    vi.spyOn(fs.promises, 'appendFile'),
  ]
  // Streams open their file through `fs.open`.
  const opens = [vi.spyOn(fs, 'open'), vi.spyOn(fs, 'openSync'), vi.spyOn(fs.promises, 'open')]
  const moves = [
    vi.spyOn(fs, 'rename'),
    vi.spyOn(fs, 'renameSync'),
    vi.spyOn(fs.promises, 'rename'),
    vi.spyOn(fs, 'copyFile'),
    vi.spyOn(fs, 'copyFileSync'),
    vi.spyOn(fs.promises, 'copyFile'),
  ]
  // Named imports of a builtin are copies until this call.
  syncBuiltinESMExports()

  /** The path below `root`, or undefined for any other target. */
  function below(target: unknown): string | undefined {
    if (typeof target !== 'string' && !(target instanceof URL) && !Buffer.isBuffer(target))
      return undefined
    const path = resolve(target instanceof URL ? fileURLToPath(target) : target.toString())
    const name = [root, realRoot].map(folder => relative(folder, path)).find(name => !name.startsWith('..'))
    return name === undefined ? undefined : join(root, name)
  }

  const calls = (spies: { mock: { calls: unknown[][] } }[]) => spies.flatMap(spy => spy.mock.calls)

  return {
    writes: () => [
      ...calls(contents).map(([target, data]) => ({ target, text: textOf(data) })),
      ...calls(opens).filter(([, flags]) => allowsWrite(flags)).map(([target]) => ({ target, text: undefined })),
      ...calls(moves).map(([, target]) => ({ target, text: undefined })),
    ].flatMap(({ target, text }) => {
      const path = below(target)
      return path === undefined ? [] : [{ path, text }]
    }),
    restore() {
      for (const spy of [...contents, ...opens, ...moves])
        spy.mockRestore()
      syncBuiltinESMExports()
    },
  }
}

function textOf(data: unknown): string | undefined {
  if (typeof data === 'string')
    return data
  return ArrayBuffer.isView(data) ? Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString() : undefined
}

/** Whether these `open` flags allow a write. The default is `r`. */
function allowsWrite(flags: unknown): boolean {
  if (typeof flags === 'number')
    return (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR)) !== 0
  return typeof flags === 'string' && /[wa+]/.test(flags)
}
