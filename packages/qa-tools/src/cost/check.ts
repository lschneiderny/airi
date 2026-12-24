import { parseArgs } from 'node:util'

import { errorMessageFrom } from '@moeru/std'
import { millisecondsInMinute } from 'date-fns/constants'

import { tryCostLock } from './lock'

/** A refusal of the command line or the checkout's state; `perf:cost` exits 2 for it, and 1 for any other error. */
export class CostUsageError extends Error {}

export type CostCommand
  = | { readonly kind: 'help' }
    | { readonly kind: 'usage' }
    | { readonly kind: 'profile' }
    | { readonly kind: 'check', readonly base: string }

/** Reads the arguments after `perf:cost`. `help` asks for the usage text and `usage` is a bare call; both print it. */
export function parseCostCommand(argv: readonly string[]): CostCommand {
  let parsed
  try {
    parsed = parseArgs({ args: [...argv], options: { base: { type: 'string' }, help: { type: 'boolean' } }, allowPositionals: true })
  }
  catch (error) {
    throw new CostUsageError(errorMessageFrom(error) ?? 'invalid arguments')
  }
  const { values, positionals: [command, ...rest] } = parsed
  if (values.help)
    return { kind: 'help' }
  if (command === undefined)
    return { kind: 'usage' }
  // Every argument after the first, as typed, so the message shows what the user wrote.
  if (rest.length > 0 || (command !== 'check' && values.base !== undefined))
    throw new CostUsageError(`unexpected arguments: ${argv.slice(1).join(' ')}`)
  if (command === 'profile')
    return { kind: 'profile' }
  if (command === 'check')
    return { kind: 'check', base: values.base ?? 'origin/main' }
  throw new CostUsageError(`unknown command ${command}`)
}

export interface CostLockWait {
  readonly path: string
  readonly pid: number
  readonly pidAlive: (pid: number) => boolean
  readonly now: () => number
  readonly sleep: (ms: number) => Promise<void>
  readonly note: (text: string) => void
  /** How long a live holder may keep the lock before the wait gives up; 15 minutes unless a caller says otherwise. */
  readonly waitMs?: number
}

/** Takes the base checkout lock for `pid`, retrying every 5 s; throws when a dead pid holds it or the wait runs out. */
export async function waitForCostLock({ path, pid, pidAlive, now, sleep, note, waitMs = 15 * millisecondsInMinute }: CostLockWait): Promise<void> {
  const deadline = now() + waitMs
  let told = false
  for (;;) {
    const take = tryCostLock(path, pid, pidAlive)
    if (take.taken)
      return
    if (take.holder === 'dead')
      throw new Error(`the cost check lock is held by pid ${take.pid}, which is no longer running; remove ${path} if no check is running`)
    if (now() > deadline)
      throw new Error(`another cost check held ${path} for ${waitMs / millisecondsInMinute} minutes; try again later`)
    if (!told)
      note(`waiting for another cost check to finish (${path})`)
    told = true
    await sleep(5000)
  }
}
