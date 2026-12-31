import { mkdtempSync, realpathSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Makes a private folder for a test that opens a real socket, and returns its real path. The test removes it.
 *
 * It is in `/tmp`, because a socket path holds at most 103 bytes on macOS and `tmpdir()` alone takes about half of them
 * there. `/tmp` is a link on macOS.
 */
export function makeSocketTestRoot(): string {
  return mkdtempSync(join(realpathSync('/tmp'), 'airi-'))
}
