import type { WindowRole } from '../../shared/window-history/recording'

import { parseArgs } from 'node:util'

import { isValid, parseISO } from 'date-fns'
import { safeParse } from 'valibot'

import { sessionIdSchema, WINDOW_ROLES } from '../../shared/window-history/recording'
import { DiagnosticsFailure } from './failure'

export const COMMANDS = [
  { name: 'history', description: 'Print the recorded events in order.' },
  { name: 'summary', description: 'Print each session with its builds, windows, outcomes, lost records and markers.' },
  { name: 'markers', description: 'Print the window problems that the user marked, each with its ID.' },
  { name: 'status', description: 'Ask the running AIRI which build it is and when the live inspection ends.' },
  { name: 'windows', description: 'List the windows that the running AIRI has now, each with its ID, and the displays.' },
  { name: 'layout', description: 'Measure the main parts of one window of the running AIRI. It needs --window.' },
  { name: 'capture', description: 'Ask for a screenshot of one selected window and save it. The user reviews it in AIRI first. It needs --window and --output.' },
  { name: 'version', description: 'Print the version of this command, the recording formats it reads and the live inspection protocol it speaks.' },
  { name: 'help', description: 'Print this help.' },
] as const
type CommandName = typeof COMMANDS[number]['name']

/** What to ask the running app. `window` is an ID that the windows command lists. */
export type LiveQuery = { command: 'status' } | { command: 'windows' } | { command: 'layout', window: number } | CaptureQuery
/** `output` is the path of the new file for the image. */
export interface CaptureQuery { command: 'capture', window: number, output: string }

/** They choose what to read of a recording, so they mean nothing for the state of now. */
const HISTORY_OPTIONS = ['recording', 'since', 'until', 'session', 'role', 'marker', 'minutes'] as const

/** How much history a marker selects on each side without `--minutes`. */
const DEFAULT_MARKER_MINUTES = 5

export const OPTIONS = [
  { name: '--profile', value: '<folder>', description: 'Use this AIRI profile. The default is APP_USER_DATA_PATH, then the profile of the installed app.' },
  { name: '--recording', value: '<folder>', description: 'Read copied segments of any age from this folder.' },
  { name: '--since', value: '<time>', description: 'Leave out events that ended before this time, such as 2026-12-28T09:00:00Z. A time needs Z or an offset.' },
  { name: '--until', value: '<time>', description: 'Leave out events that started at or after this time.' },
  { name: '--role', value: '<role>', description: `Show only windows of this role. Repeat it for several roles. Events that concern no single window stay. Roles: ${WINDOW_ROLES.join(', ')}.` },
  { name: '--session', value: '<id>', description: 'Read one session. The summary lists the IDs.' },
  { name: '--marker', value: '<id>', description: 'Read only what happened around this marker, in every session. The markers command lists the IDs.' },
  { name: '--minutes', value: '<count>', description: `How far to read before and after the marker. The default is ${DEFAULT_MARKER_MINUTES}.` },
  { name: '--window', value: '<id>', description: 'Measure or capture this window. The windows command lists the IDs, which last until AIRI closes.' },
  { name: '--output', value: '<file>', description: 'Save the approved screenshot as this new PNG file. The command replaces no file.' },
  { name: '--json', value: null, description: 'Print one JSON document, also for errors.' },
  { name: '--help', value: null, description: 'Print this help.' },
] as const

export interface HistoryFilter {
  sinceMs: number | null
  untilMs: number | null
  /** `null` selects every role. */
  roles: ReadonlySet<WindowRole> | null
}

/** The history on both sides of one marker. */
export interface MarkerRange {
  session: string
  seq: number
  minutes: number
}

interface HistoryArguments {
  command: Exclude<CommandName, LiveQuery['command']>
  profile: string | undefined
  recording: string | undefined
  session: string | undefined
  filter: HistoryFilter
  /** Gives the filter its time range once the marker is found. */
  around: MarkerRange | null
}

export type DiagnosticsArguments = HistoryArguments | LiveQuery

export function helpText(): string {
  const table = (rows: [string, string][]): string => rows.map(([name, description]) => `  ${name.padEnd(22)}${description}\n`).join('')
  return `Usage: airi-diagnostics <command> [options]

Reads the window history that AIRI saved on this machine or in a copied folder. AIRI can be open or closed.
The commands status, windows, layout and capture ask the running AIRI instead. They work only during a live inspection,
which the user starts in AIRI, in Settings > System > Developers or from the tray. For capture, the user also selects the
window in Developers and approves each image, so the command can take over a minute.

Commands:
${table(COMMANDS.map(({ name, description }) => [name, description]))}
Options:
${table(OPTIONS.map(({ name, value, description }) => [value ? `${name} ${value}` : name, description]))}`
}

function parseOptions(args: string[]) {
  const text = { type: 'string' } as const
  const flag = { type: 'boolean', default: false } as const
  try {
    return parseArgs({
      args,
      allowPositionals: true,
      options: { profile: text, recording: text, since: text, until: text, session: text, role: { type: 'string', multiple: true }, marker: text, minutes: text, window: text, output: text, json: flag, help: { ...flag, short: 'h' } },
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

function parseMarkerRange(marker: string | undefined, minutes: string | undefined): MarkerRange | null {
  if (minutes !== undefined && (marker === undefined || !/^[1-9]\d{0,3}$/.test(minutes)))
    throw new DiagnosticsFailure('invalid-minutes')
  if (marker === undefined)
    return null
  const [, session, seq] = /^([0-9a-f]{16})-([1-9]\d{0,15})$/.exec(marker) ?? []
  if (!session || !seq)
    throw new DiagnosticsFailure('invalid-marker')
  return { session, seq: Number(seq), minutes: minutes === undefined ? DEFAULT_MARKER_MINUTES : Number(minutes) }
}

function parseWindow(value: string | undefined): number {
  if (value === undefined || !/^[1-9]\d{0,14}$/.test(value))
    throw new DiagnosticsFailure('invalid-window')
  return Number(value)
}

function parseOutput(value: string | undefined): string {
  // A path that ends in `/`, `.` or `..` names a folder.
  if (value === undefined || /(?:^|\/)\.{0,2}$/.test(value))
    throw new DiagnosticsFailure('invalid-output')
  return value
}

export function parseDiagnosticsArguments(args: string[]): DiagnosticsArguments {
  const { values, positionals } = parseOptions(args)
  const named = COMMANDS.find(({ name }) => name === (positionals[0] ?? 'help'))?.name
  if (!named)
    throw new DiagnosticsFailure('unknown-command')
  if (positionals.length > 1)
    throw new DiagnosticsFailure('unexpected-argument')
  const command = values.help ? 'help' : named
  if (values.window !== undefined && command !== 'layout' && command !== 'capture' && command !== 'help')
    throw new DiagnosticsFailure('unsupported-option')
  if (values.output !== undefined && command !== 'capture' && command !== 'help')
    throw new DiagnosticsFailure('unsupported-option')
  if (values.profile === '' || values.recording === '')
    throw new DiagnosticsFailure('invalid-option-value')
  if (command === 'status' || command === 'windows' || command === 'layout' || command === 'capture') {
    if (HISTORY_OPTIONS.some(option => values[option] !== undefined))
      throw new DiagnosticsFailure('unsupported-option')
    if (command === 'capture')
      return { command, window: parseWindow(values.window), output: parseOutput(values.output) }
    return command === 'layout' ? { command, window: parseWindow(values.window) } : { command }
  }
  if (values.profile !== undefined && values.recording !== undefined)
    throw new DiagnosticsFailure('conflicting-sources')
  if (values.session !== undefined && !safeParse(sessionIdSchema, values.session).success)
    throw new DiagnosticsFailure('invalid-session')

  const filter = { sinceMs: parseTime(values.since), untilMs: parseTime(values.until), roles: parseRoles(values.role) }
  if (filter.sinceMs !== null && filter.untilMs !== null && filter.sinceMs >= filter.untilMs)
    throw new DiagnosticsFailure('invalid-time-range')
  const around = parseMarkerRange(values.marker, values.minutes)
  if (around && (filter.sinceMs !== null || filter.untilMs !== null))
    throw new DiagnosticsFailure('conflicting-ranges')
  return { command, profile: values.profile, recording: values.recording, session: values.session, filter, around }
}
