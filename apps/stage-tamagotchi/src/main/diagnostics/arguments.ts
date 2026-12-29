import type { WindowRole } from '../../shared/window-history/recording'

import { parseArgs } from 'node:util'

import { isValid, parseISO } from 'date-fns'
import { safeParse } from 'valibot'

import { sessionIdSchema, WINDOW_ROLES } from '../../shared/window-history/recording'
import { DiagnosticsFailure } from './failure'

export const COMMANDS = [
  { name: 'history', description: 'Print the recorded events in order.' },
  { name: 'summary', description: 'Print each session with its builds, windows, outcomes, lost records and markers.' },
  { name: 'version', description: 'Print the version of this command and the recording formats it reads.' },
  { name: 'help', description: 'Print this help.' },
] as const
type CommandName = typeof COMMANDS[number]['name']

export const OPTIONS = [
  { name: '--profile', value: '<folder>', description: 'Read the history of this AIRI profile. The default is APP_USER_DATA_PATH, then the profile of the installed app.' },
  { name: '--recording', value: '<folder>', description: 'Read copied segments of any age from this folder.' },
  { name: '--since', value: '<time>', description: 'Leave out events that ended before this time, such as 2026-12-28T09:00:00Z. A time needs Z or an offset.' },
  { name: '--until', value: '<time>', description: 'Leave out events that started at or after this time.' },
  { name: '--role', value: '<role>', description: `Show only windows of this role. Repeat it for several roles. Events that concern no single window stay. Roles: ${WINDOW_ROLES.join(', ')}.` },
  { name: '--session', value: '<id>', description: 'Read one session. The summary lists the IDs.' },
  { name: '--json', value: null, description: 'Print one JSON document, also for errors.' },
  { name: '--help', value: null, description: 'Print this help.' },
] as const

export interface HistoryFilter {
  sinceMs: number | null
  untilMs: number | null
  /** `null` selects every role. */
  roles: ReadonlySet<WindowRole> | null
}

export interface DiagnosticsArguments {
  command: CommandName
  profile: string | undefined
  recording: string | undefined
  session: string | undefined
  filter: HistoryFilter
}

export function helpText(): string {
  const table = (rows: [string, string][]): string => rows.map(([name, description]) => `  ${name.padEnd(22)}${description}\n`).join('')
  return `Usage: airi-diagnostics <command> [options]

Reads the window history that AIRI saved on this machine or in a copied folder. AIRI can be open or closed.

Commands:
${table(COMMANDS.map(({ name, description }) => [name, description]))}
Options:
${table(OPTIONS.map(({ name, value, description }) => [value ? `${name} ${value}` : name, description]))}`
}

/** JSON output also covers refused arguments, so this cannot wait for the parser. */
export function wantsJson(args: readonly string[]): boolean {
  return args.includes('--json')
}

function parseOptions(args: string[]) {
  const text = { type: 'string' } as const
  const flag = { type: 'boolean', default: false } as const
  try {
    return parseArgs({
      args,
      allowPositionals: true,
      options: { profile: text, recording: text, since: text, until: text, session: text, role: { type: 'string', multiple: true }, json: flag, help: { ...flag, short: 'h' } },
    })
  }
  catch (error) {
    const isUnknown = error instanceof Error && 'code' in error && error.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION'
    throw new DiagnosticsFailure(isUnknown ? 'unknown-option' : 'invalid-option-value')
  }
}

function parseTime(value: string | undefined): number | null {
  if (value === undefined)
    return null
  // A time without a zone would mean another moment on the machine that reads a copy.
  const time = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? parseISO(value) : null
  if (!time || !isValid(time))
    throw new DiagnosticsFailure('invalid-time')
  return time.getTime()
}

function parseRoles(values: string[] | undefined): ReadonlySet<WindowRole> | null {
  if (!values)
    return null
  return new Set(values.map((value) => {
    const role = WINDOW_ROLES.find(known => known === value)
    if (!role)
      throw new DiagnosticsFailure('invalid-role')
    return role
  }))
}

export function parseDiagnosticsArguments(args: string[]): DiagnosticsArguments {
  const { values, positionals } = parseOptions(args)
  const command = COMMANDS.find(({ name }) => name === (positionals[0] ?? 'help'))?.name
  if (!command)
    throw new DiagnosticsFailure('unknown-command')
  if (positionals.length > 1)
    throw new DiagnosticsFailure('unexpected-argument')
  if (values.profile === '' || values.recording === '')
    throw new DiagnosticsFailure('invalid-option-value')
  if (values.profile !== undefined && values.recording !== undefined)
    throw new DiagnosticsFailure('conflicting-sources')
  if (values.session !== undefined && !safeParse(sessionIdSchema, values.session).success)
    throw new DiagnosticsFailure('invalid-session')

  const filter = { sinceMs: parseTime(values.since), untilMs: parseTime(values.until), roles: parseRoles(values.role) }
  if (filter.sinceMs !== null && filter.untilMs !== null && filter.sinceMs >= filter.untilMs)
    throw new DiagnosticsFailure('invalid-time-range')
  return { command: values.help ? 'help' : command, profile: values.profile, recording: values.recording, session: values.session, filter }
}
