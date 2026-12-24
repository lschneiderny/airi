import type { GenericSchema } from 'valibot'

import type { MotionQaCommandInput, MotionQaCommandName, MotionQaCommandResult } from './bridge'

import { defineInvokes } from '@moeru/eventa'
import { errorMessageFrom } from '@moeru/std'
import { safeParse } from 'valibot'

import { createMotionQaContext, hasMotionQaHandlers, motionQaCommands, MotionQaCommandSchema } from './bridge'

type MotionQaContracts = { [N in MotionQaCommandName]: (typeof motionQaCommands)[N]['eventa'] }
type MotionQaInvokers = { [N in MotionQaCommandName]: (input: MotionQaCommandInput<N>) => Promise<MotionQaCommandResult<N>> }
/** A parsed command of one name. A union over names, it ties each name to its own input (the correlated-union pattern). */
type MotionQaCommandOf<N extends MotionQaCommandName> = { [K in N]: { name: K, input: MotionQaCommandInput<K> } }[N]

/** One schema problem, with its dotted path from the command root (for example `input.scenario.events.0.kind`). */
export interface MotionQaIssue {
  path: string
  message: string
}

/** What `dispatch` answers, as JSON. Every failure is an `ok: false` reply; dispatch never rejects. */
export type MotionQaResponse
  = | { ok: true, result: unknown }
    | { ok: false, error: string, issues?: MotionQaIssue[] }

function issuesOf(issues: readonly { message: string, path?: readonly { key: unknown }[] }[]): MotionQaIssue[] {
  return issues.map(issue => ({ path: (issue.path ?? []).map(item => String(item.key)).join('.'), message: issue.message }))
}

function invalid(error: string, issues: MotionQaIssue[]): MotionQaResponse {
  return { ok: false, error: `${error}: ${issues.map(issue => `${issue.path || '(root)'}: ${issue.message}`).join('; ')}`, issues }
}

/**
 * Creates the dispatcher behind `globalThis.__airiMotionQa.dispatch`.
 *
 * Use when:
 * - A remote-debug client sends one JSON command string and needs one JSON reply string
 *
 * Expects:
 * - The stage of this window registers the handlers on the same context (see `claimMotionQaHandlers`)
 *
 * Returns:
 * - `{ ok: true, result }`, where `result` passed the contract's result schema
 * - `{ ok: false, error, issues? }` for invalid JSON, a command or result that fails its schema, a missing
 *   stage, or a handler error. The promise never rejects.
 */
export function createMotionQaDispatcher(context = createMotionQaContext()) {
  // `Object.fromEntries` drops the pairing of each key with its value type. The map holds every entry's own contract
  // under its own name, which is the mapped type exactly.
  const contracts = Object.fromEntries(Object.entries(motionQaCommands).map(([name, entry]) => [name, entry.eventa])) as MotionQaContracts
  const invokers: MotionQaInvokers = defineInvokes(context, contracts)

  async function invoke<N extends MotionQaCommandName>(command: MotionQaCommandOf<N>) {
    return { name: command.name, schema: motionQaCommands[command.name].result, result: await invokers[command.name](command.input) }
  }

  async function run(text: string): Promise<{ name: string, schema: GenericSchema, result: unknown } | MotionQaResponse> {
    let json: unknown
    try {
      json = JSON.parse(text)
    }
    catch (error) {
      return { ok: false, error: `The command is not JSON: ${errorMessageFrom(error) ?? 'unknown error'}` }
    }
    const parsed = safeParse(MotionQaCommandSchema, json)
    if (!parsed.success)
      return invalid('The command does not match the motion QA contract', issuesOf(parsed.issues))
    // An invoke without a handler would never settle.
    if (!hasMotionQaHandlers())
      return { ok: false, error: 'No stage in this window has registered the motion QA handlers yet' }

    // A command without input parses without the key; its invoke takes `undefined`, as a call with no argument does.
    return await invoke({ input: undefined, ...parsed.output })
  }

  async function respond(text: string): Promise<MotionQaResponse> {
    try {
      const outcome = await run(text)
      if ('ok' in outcome)
        return outcome
      const checked = safeParse(outcome.schema, outcome.result)
      if (!checked.success)
        return invalid(`The ${outcome.name} handler returned a result outside the contract`, issuesOf(checked.issues))
      return { ok: true, result: checked.output }
    }
    catch (error) {
      return { ok: false, error: errorMessageFrom(error) ?? 'unknown error' }
    }
  }

  return async function dispatch(command: string): Promise<string> {
    return JSON.stringify(await respond(command))
  }
}
