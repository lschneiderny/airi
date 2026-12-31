import type { FailureCode } from './failure'
import type { LiveError, LiveNotice } from './live'
import type { HistoryError, HistoryNotice } from './reader'

import { WINDOW_ROLES } from '../../shared/window-history/recording'

export type CommandNotice = HistoryNotice | LiveNotice
export type CommandError = HistoryError | LiveError | { code: FailureCode }

/** The exit codes of the command. Scripts depend on them, so a number never changes its meaning. */
export const EXIT_CODES = {
  success: 0,
  internal: 1,
  usage: 2,
  unavailable: 3,
  malformed: 4,
  unsupported: 5,
}

const segments = (first: number, last: number): string => first === last ? `Segment ${first}` : `Segments ${first} to ${last}`

export function noticeText(notice: CommandNotice): string {
  switch (notice.code) {
    case 'missing-segments': {
      return `${segments(notice.first, notice.last)} of session ${notice.session} ${notice.first === notice.last ? 'is' : 'are'} not in this recording.`
    }
    case 'incomplete-tail': return `Segment ${notice.segment} of session ${notice.session} ends in an incomplete line, which is left out.`
    case 'interrupted-segment': return `Segment ${notice.segment} of session ${notice.session} was interrupted, so records after its last one can be missing.`
    case 'incomplete-segment': return `Segment ${notice.segment} of session ${notice.session} has no baseline or marker, so it does not show the windows at its start.`
    case 'expired-segments': return `${notice.count === 1 ? '1 segment' : `${notice.count} segments`} of session ${notice.session} passed the retention limit and ${notice.count === 1 ? 'is' : 'are'} left out.`
    case 'removed-segment': return `Segment ${notice.segment} of session ${notice.session} was removed during the read.`
    case 'hidden-file-left': return `The image was ${notice.saved ? '' : 'not '}saved, but a hidden file could not be removed from the folder of --output. It can hold ${notice.saved ? 'a second copy' : 'a part of the image or all of it'}. Its name starts with .airi-window-report-.`
  }
}

export function errorText(error: CommandError): string {
  switch (error.code) {
    case 'unknown-command': return 'This command does not exist. Run airi-diagnostics help.'
    case 'unexpected-argument': return 'Name one command only. Run airi-diagnostics help.'
    case 'unknown-option': return 'An option does not exist. Run airi-diagnostics help.'
    case 'invalid-option-value': return 'An option has no value, or a value that it does not take. Run airi-diagnostics help.'
    case 'unsupported-option': return 'This command does not take one of the options. Run airi-diagnostics help.'
    case 'conflicting-sources': return 'Use either --profile or --recording.'
    case 'invalid-role': return `Use one of these roles: ${WINDOW_ROLES.join(', ')}.`
    case 'invalid-session': return 'A session ID has 16 characters from 0 to 9 and a to f. The summary lists them.'
    case 'invalid-time': return 'Write a time with its zone, such as 2026-12-28T09:00:00Z.'
    case 'invalid-time-range': return 'The --since time must be before the --until time.'
    case 'invalid-marker': return 'A marker ID is a session ID, a dash and a number. The markers command lists them.'
    case 'invalid-minutes': return 'Use --minutes with --marker, and give it a whole number from 1 to 9999.'
    case 'conflicting-ranges': return 'Use either --marker or --since and --until.'
    case 'invalid-window': return 'Name one window with --window and its ID, a whole number. The windows command lists the IDs.'
    case 'invalid-output': return 'Name a new file for the image with --output.'
    case 'output-exists': return 'The --output file already exists. The command replaces no file, so name a new one.'
    case 'output-not-writable': return 'The image was not saved. Give --output a new file in a folder that exists, that you can write to, and that has enough space.'
    case 'output-not-private': return 'The image was not saved, because the command cannot keep a file in this folder private to you. Give --output a new file in another folder, such as one in your home folder.'
    case 'marker-not-found': return 'The selected window history does not hold this marker.'
    case 'session-not-found': return 'The selected window history does not hold this session.'
    case 'internal-error': return 'The command failed unexpectedly.'
    case 'recording-not-found': return 'There is no window history in the selected location.'
    case 'recording-unreadable': return 'The selected window history cannot be read.'
    case 'segment-unreadable': return `Segment ${error.segment} of session ${error.session} cannot be read.`
    case 'malformed-record': {
      const lines = error.count === 1 ? `a malformed line (${error.reason}) at line ${error.firstLine}` : `${error.count} malformed lines (${error.reason}), the first at line ${error.firstLine}`
      return `Segment ${error.segment} of session ${error.session} has ${lines}.`
    }
    case 'unsupported-recording-version': return `Segment ${error.segment} of session ${error.session} uses recording format ${error.encountered}. This command supports ${error.supported.join(', ')}.`
    case 'no-session': return 'No live inspection runs in this profile. Start one in AIRI, in Settings > System > Developers or from the tray.'
    case 'session-expired': return 'The time of the live inspection in this profile is over. Start a new one in AIRI.'
    case 'unsafe-discovery': return 'What AIRI left in this profile to find the live inspection is damaged, belongs to another profile, or can be changed or read by other users. The command did not connect.'
    case 'unauthorized': return 'AIRI refused the access, or another live inspection answered. Run the command again.'
    case 'unsupported-protocol': {
      return error.refusedBy === 'airi'
        ? `AIRI refused live inspection protocol ${error.encountered}. It supports ${error.supported.join(', ')}.`
        : `AIRI uses live inspection protocol ${error.encountered}. This command supports ${error.supported.join(', ')}.`
    }
    case 'connection-lost': return 'AIRI ended the connection. The live inspection is over, or four other programs use it.'
    case 'timeout': return 'AIRI did not answer in time.'
    case 'invalid-reply': return 'The answer does not follow the live inspection protocol.'
    case 'invalid-request': return 'AIRI refused the request as invalid.'
    case 'busy': return 'AIRI still works on an earlier request of this command.'
    case 'answer-failed': return 'AIRI could not answer.'
    case 'window-not-found': return 'AIRI has no window with this ID. The windows command lists them.'
    case 'window-closed': return 'This window is closed.'
    case 'window-changed': return 'The page of the window changed during the read. Run the command again. For a screenshot, select the window again first.'
    case 'layout-unavailable': return 'AIRI does not measure the page that this window shows, or the page has not loaded.'
    case 'layout-busy': return 'AIRI measures this window for another program. Run the command again.'
    case 'layout-timeout': return 'The page of the window did not answer in time.'
    case 'capture-unsupported': return 'The running AIRI has no screenshots for programs.'
    case 'capture-not-selected': return 'The user did not select this window for screenshots, or removed it. Select it in AIRI, in Settings > System > Developers.'
    case 'capture-unavailable': return 'The window is hidden or minimized, or it is one that AIRI never captures.'
    case 'capture-busy': return 'AIRI still works on another screenshot of this live inspection. Run the command again later.'
    case 'capture-rejected': return 'The user did not approve the screenshot.'
    case 'capture-timeout': return 'The user did not answer the review of the screenshot within a minute.'
    case 'capture-too-large': return 'The screenshot is larger than 16 MiB. Make the window smaller and run the command again.'
    case 'capture-failed': return 'AIRI could not take the screenshot or open its review.'
    case 'capture-ended': return 'The screenshot was approved, but AIRI stopped sending it, for example because the window changed. Nothing was saved.'
    case 'capture-out-of-order': return 'AIRI refused to send the next part of the screenshot. Nothing was saved.'
  }
}

function exitCodeOf(error: CommandError): number {
  switch (error.code) {
    case 'internal-error': return EXIT_CODES.internal
    case 'recording-not-found':
    case 'recording-unreadable':
    case 'session-not-found':
    case 'marker-not-found':
    case 'segment-unreadable':
    case 'no-session':
    case 'session-expired':
    case 'unsafe-discovery':
    case 'unauthorized':
    case 'connection-lost':
    case 'timeout':
    case 'invalid-reply':
    case 'invalid-request':
    case 'busy':
    case 'answer-failed':
    case 'window-not-found':
    case 'window-closed':
    case 'window-changed':
    case 'layout-unavailable':
    case 'layout-busy':
    case 'layout-timeout':
    case 'capture-unsupported':
    case 'capture-not-selected':
    case 'capture-unavailable':
    case 'capture-busy':
    case 'capture-rejected':
    case 'capture-timeout':
    case 'capture-too-large':
    case 'capture-failed':
    case 'capture-ended':
    case 'capture-out-of-order':
    case 'output-not-writable':
    case 'output-not-private':
      return EXIT_CODES.unavailable
    case 'malformed-record': return EXIT_CODES.malformed
    case 'unsupported-recording-version':
    case 'unsupported-protocol':
      return EXIT_CODES.unsupported
    default: return EXIT_CODES.usage
  }
}

/** With several errors the highest code wins, so an unsupported version is never hidden behind another fault. */
export function exitCodeFor(errors: readonly CommandError[]): number {
  return errors.reduce((highest, error) => Math.max(highest, exitCodeOf(error)), EXIT_CODES.success)
}

/**
 * How many details of one kind the command holds and lists, so that a damaged or very long recording cannot fill the
 * memory. All windows of one snapshot fit.
 */
export const DETAIL_LIMIT = 1024

/**
 * Keeps the first problems of each code and counts the rest. Every code that occurs is kept, so the exit code stays
 * right, and an unsupported version is still named after any number of other faults.
 */
export class ProblemList<Problem extends { code: string }> {
  readonly kept: Problem[] = []
  readonly #counts = new Map<string, number>()

  add(problem: Problem): void {
    const count = (this.#counts.get(problem.code) ?? 0) + 1
    this.#counts.set(problem.code, count)
    if (count <= DETAIL_LIMIT)
      this.kept.push(problem)
  }

  /** The number of problems that are not kept, by code. */
  get omitted(): [code: string, count: number][] {
    return [...this.#counts].filter(([, count]) => count > DETAIL_LIMIT).map(([code, count]) => [code, count - DETAIL_LIMIT])
  }
}
