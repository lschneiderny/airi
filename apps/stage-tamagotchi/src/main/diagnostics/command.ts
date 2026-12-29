import type { Writable } from 'node:stream'

import type { CommandInvocation, CommandSelection } from '../../shared/diagnostics-command'
import type { DiagnosticsArguments } from './arguments'
import type { CommandError } from './problems'
import type { HistoryNotice } from './reader'
import type { SessionSummary } from './summary'

import { join, resolve } from 'node:path'
import { versions } from 'node:process'

import { wantsJson } from '../../shared/diagnostics-command'
import { WINDOW_HISTORY_DIRECTORY, WINDOW_HISTORY_VERSION, windowHistoryBuildOf } from '../../shared/window-history/recording'
import { COMMANDS, helpText, OPTIONS, parseDiagnosticsArguments } from './arguments'
import { DiagnosticsFailure } from './failure'
import { EntrySelector } from './filter'
import { Output, OutputFailure } from './output'
import { errorText, EXIT_CODES, exitCodeFor, noticeText, ProblemList } from './problems'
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

/** The version of a bundle can hold a branch name, so the command shows its build only as a recording would. */
function withPublicBuild(options: DiagnosticsCommandOptions): DiagnosticsCommandOptions {
  const { selection } = options
  const { version, commit } = windowHistoryBuildOf({ version: selection.version, releaseId: selection.releaseId, commit: options.commit, electron: versions.electron })
  return { ...options, commit: commit === 'unavailable' ? null : commit, selection: { ...selection, version } }
}

const sourceText = (selection: CommandSelection): string => selection.fromInstaller ? 'the installed AIRI' : 'a downloaded update'

/** What limits a result. It is printed after the result, because it is known only then. */
interface Problems {
  notices: ProblemList<HistoryNotice>
  errors: ProblemList<CommandError>
}

const failureOf = (error: unknown): CommandError => ({ code: error instanceof DiagnosticsFailure ? error.code : 'internal-error' })

/** The members that end each JSON document. */
function problemMembers({ notices, errors }: Problems): string {
  const omitted = { notices: Object.fromEntries(notices.omitted), errors: Object.fromEntries(errors.omitted) }
  return `"notices":${JSON.stringify(notices.kept)},"errors":${JSON.stringify(errors.kept)},"omitted":${JSON.stringify(omitted)}`
}

async function writeProblems<Problem extends { code: string }>(stderr: Output, kind: string, problems: ProblemList<Problem>, text: (problem: Problem) => string): Promise<void> {
  for (const problem of problems.kept)
    await stderr.write(`${kind} ${problem.code}: ${text(problem)}\n`)
  for (const [code, count] of problems.omitted)
    await stderr.write(`${kind} ${code}: ${count} more ${count === 1 ? 'is' : 'are'} not listed.\n`)
}

/** Reads the chosen history, prints or counts it, and adds what limits the result to `problems`. */
async function printHistory(command: 'history' | 'summary', parsed: DiagnosticsArguments, options: DiagnosticsCommandOptions, json: boolean, stdout: Output, problems: Problems): Promise<void> {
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
  const printSession = async (session: SessionSummary | undefined): Promise<void> => {
    if (session)
      await print(session, sessionText(session))
  }

  try {
    for await (const event of readWindowHistory(directory, { session: parsed.session, retentionAtMs: parsed.recording === undefined ? options.nowMs : null })) {
      if (event.kind === 'notice') {
        problems.notices.add(event.notice)
        continue
      }
      if (event.kind === 'error') {
        problems.errors.add(event.error)
        continue
      }
      for (const entry of selector.select(event.entry)) {
        if (command === 'history')
          await print(entry, entryText(entry))
        else
          await printSession(summary.add(entry))
      }
    }
  }
  catch (error) {
    // The output that is already printed stays valid, so the failure joins the other errors at the end.
    if (error instanceof OutputFailure)
      throw error
    problems.errors.add(failureOf(error))
  }
  await printSession(summary.finish())
  if (json)
    await stdout.write(`],${problemMembers(problems)}}\n`)
}

async function run(options: DiagnosticsCommandOptions, stdout: Output, stderr: Output): Promise<number> {
  const { selection } = options
  const json = wantsJson(options.args)
  const problems: Problems = { notices: new ProblemList(), errors: new ProblemList() }
  try {
    const parsed = parseDiagnosticsArguments(options.args)
    switch (parsed.command) {
      case 'help':
        await stdout.write(json ? `${JSON.stringify({ command: 'help', selection, commands: COMMANDS, options: OPTIONS })}\n` : helpText())
        break
      case 'version': {
        const { commit } = options
        const { releaseId, version } = selection
        const recordingVersions = [WINDOW_HISTORY_VERSION]
        await stdout.write(json
          ? `${JSON.stringify({ command: 'version', selection, build: { version, releaseId, commit }, recordingVersions })}\n`
          : `airi-diagnostics ${version}, release ${releaseId}, commit ${commit ?? 'unavailable'}\nRuns from ${sourceText(selection)}.\nReads recording format ${recordingVersions.join(', ')}.\n`)
        break
      }
      default:
        if (!json) {
          await stderr.write(`airi-diagnostics: release ${selection.releaseId}, version ${selection.version}, from ${sourceText(selection)}.\n`)
          // It goes out before the records, so it also appears when the reader of the output stops early. Losing it
          // must not cost the user the records.
          await stderr.flush().catch(() => {})
        }
        await printHistory(parsed.command, parsed, options, json, stdout, problems)
    }
  }
  catch (error) {
    if (error instanceof OutputFailure)
      throw error
    problems.errors.add(failureOf(error))
    if (json)
      await stdout.write(`{"command":null,"selection":${JSON.stringify(selection)},${problemMembers(problems)}}\n`)
  }

  if (!json) {
    await writeProblems(stderr, 'notice', problems.notices, noticeText)
    await writeProblems(stderr, 'error', problems.errors, errorText)
  }
  await stdout.flush()
  await stderr.flush()
  return exitCodeFor(problems.errors.kept)
}

/**
 * Runs one command and returns its exit code. It never throws, never prints a path, an argument or file content that
 * the recording format does not allow, and writes to nothing but the two streams.
 */
export async function runDiagnosticsCommand(options: DiagnosticsCommandOptions): Promise<number> {
  try {
    return await run(withPublicBuild(options), new Output(options.stdout), new Output(options.stderr))
  }
  catch (error) {
    // A reader such as `head` that stops early is no fault.
    return error instanceof OutputFailure && error.closed ? EXIT_CODES.success : EXIT_CODES.internal
  }
}
