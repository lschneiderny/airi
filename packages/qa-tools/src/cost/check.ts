import { parseArgs } from 'node:util'

import { errorMessageFrom } from '@moeru/std'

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
