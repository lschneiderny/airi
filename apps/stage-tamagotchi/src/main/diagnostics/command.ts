import type { Writable } from 'node:stream'

import type { CommandInvocation } from '../../shared/diagnostics-command'
import type { DiagnosticsArguments } from './arguments'
import type { CommandError } from './problems'
import type { HistoryNotice } from './reader'

import { join, resolve } from 'node:path'

import { wantsJson } from '../../shared/diagnostics-command'
import { WINDOW_HISTORY_DIRECTORY, WINDOW_HISTORY_VERSION } from '../../shared/window-history/recording'
import { COMMANDS, helpText, OPTIONS, parseDiagnosticsArguments } from './arguments'
import { DiagnosticsFailure } from './failure'
import { EntrySelector } from './filter'
import { Output, OutputFailure } from './output'
import { errorText, EXIT_CODES, exitCodeFor, noticeText } from './problems'
import { readWindowHistory } from './reader'
import { HistorySummary } from './summary'
import { entryText, sessionText } from './text'

export interface DiagnosticsCommandOptions extends CommandInvocation {
  cwd: string
  nowMs: number
  /** The commit that this command was built from, or `null` when the build does not say. */
  commit: string | null
  stdout: Writable
  stderr: Writable
}

/** Reads the chosen history, prints or counts it, and returns what limits the result. */
async function printHistory(command: 'history' | 'summary', parsed: DiagnosticsArguments, options: DiagnosticsCommandOptions, json: boolean, stdout: Output): Promise<{ notices: HistoryNotice[], errors: CommandError[] }> {
  const notices: HistoryNotice[] = []
  const errors: CommandError[] = []
  // The wrapper already resolved `--profile`, and this code comes from the bundle of that profile.
  const directory = parsed.recording === undefined ? join(options.profileDir, WINDOW_HISTORY_DIRECTORY) : resolve(options.cwd, parsed.recording)
  const selector = new EntrySelector(parsed.filter)
  const summary = new HistorySummary()

  if (json) {
    const source = parsed.recording === undefined ? { kind: 'profile', selection: options.profileSource } : { kind: 'recording' }
    await stdout.write(`{"command":"${command}","selection":${JSON.stringify(options.selection)},"source":${JSON.stringify(source)},"${command === 'history' ? 'entries' : 'sessions'}":[`)
  }
  let separator = '\n'
  const print = async (value: unknown, text: string): Promise<void> => {
    await stdout.write(json ? `${separator}${JSON.stringify(value)}` : text)
    separator = ',\n'
  }

  try {
    for await (const event of readWindowHistory(directory, { session: parsed.session, retentionAtMs: parsed.recording === undefined ? options.nowMs : null })) {
      if (event.kind === 'notice') {
        notices.push(event.notice)
        continue
      }
      if (event.kind === 'error') {
        errors.push(event.error)
        continue
      }
      for (const entry of selector.select(event.entry)) {
        if (command === 'history')
          await print(entry, entryText(entry))
        else
          summary.add(entry)
      }
    }
  }
  catch (error) {
    // The output that is already printed stays valid, so the failure joins the other errors at the end.
    if (error instanceof OutputFailure)
      throw error
    errors.push({ code: error instanceof DiagnosticsFailure ? error.code : 'internal-error' })
  }
  for (const session of summary.sessions)
    await print(session, sessionText(session))
  if (json)
    await stdout.write(`],"notices":${JSON.stringify(notices)},"errors":${JSON.stringify(errors)}}\n`)
  return { notices, errors }
}

async function run(options: DiagnosticsCommandOptions, stdout: Output, stderr: Output): Promise<number> {
  const { selection } = options
  const json = wantsJson(options.args)
  let notices: HistoryNotice[] = []
  let errors: CommandError[] = []
  try {
    const parsed = parseDiagnosticsArguments(options.args)
    switch (parsed.command) {
      case 'help':
        await stdout.write(json ? `${JSON.stringify({ command: 'help', selection, commands: COMMANDS, options: OPTIONS })}\n` : helpText())
        break
      case 'version': {
        const { commit } = options
        const { fromInstaller, releaseId, version } = selection
        const recordingVersions = [WINDOW_HISTORY_VERSION]
        await stdout.write(json
          ? `${JSON.stringify({ command: 'version', selection, build: { version, releaseId, commit }, recordingVersions })}\n`
          : `airi-diagnostics ${version}, release ${releaseId}, commit ${commit ?? 'unavailable'}\nRuns from ${fromInstaller ? 'the installed AIRI' : 'a downloaded update'}.\nReads recording format ${recordingVersions.join(', ')}.\n`)
        break
      }
      default:
        ({ notices, errors } = await printHistory(parsed.command, parsed, options, json, stdout))
    }
  }
  catch (error) {
    if (error instanceof OutputFailure)
      throw error
    errors = [{ code: error instanceof DiagnosticsFailure ? error.code : 'internal-error' }]
    if (json)
      await stdout.write(`${JSON.stringify({ command: null, selection, notices, errors })}\n`)
  }

  if (!json) {
    for (const notice of notices)
      await stderr.write(`notice ${notice.code}: ${noticeText(notice)}\n`)
    for (const error of errors)
      await stderr.write(`error ${error.code}: ${errorText(error)}\n`)
  }
  await stdout.flush()
  await stderr.flush()
  return exitCodeFor(errors)
}

/**
 * Runs one command and returns its exit code. It never throws, never prints a path, an argument or file content that
 * the recording format does not allow, and writes to nothing but the two streams.
 */
export async function runDiagnosticsCommand(options: DiagnosticsCommandOptions): Promise<number> {
  try {
    return await run(options, new Output(options.stdout), new Output(options.stderr))
  }
  catch (error) {
    // A reader such as `head` that stops early is no fault.
    return error instanceof OutputFailure && error.closed ? EXIT_CODES.success : EXIT_CODES.internal
  }
}
