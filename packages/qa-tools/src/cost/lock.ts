import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export type CostLockTake
  = | { readonly taken: true }
    | { readonly taken: false, readonly holder: 'alive' }
    | { readonly taken: false, readonly holder: 'dead', readonly pid: number }

/**
 * Tries to take the cost check lock for `pid` (O_EXCL). It fails closed: a lock held by a live pid, or one whose file
 * is empty or unreadable (a holder may be mid-write), counts as held, and a dead holder's lock is reported, never
 * removed, because the caller cannot tell a crashed check from a pid that was reused.
 */
export function tryCostLock(path: string, pid: number, pidAlive: (pid: number) => boolean): CostLockTake {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  try {
    writeFileSync(path, `${pid}\n`, { flag: 'wx', mode: 0o600 })
    return { taken: true }
  }
  catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST')
      throw error
  }
  let holder: number
  try {
    holder = Number.parseInt(readFileSync(path, 'utf8'), 10)
  }
  catch {
    return { taken: false, holder: 'alive' }
  }
  if (!Number.isSafeInteger(holder) || pidAlive(holder))
    return { taken: false, holder: 'alive' }
  return { taken: false, holder: 'dead', pid: holder }
}

/** Removes the lock only when this pid holds it. */
export function releaseCostLock(path: string, pid: number): void {
  try {
    if (Number.parseInt(readFileSync(path, 'utf8'), 10) === pid)
      rmSync(path, { force: true })
  }
  catch {}
}
