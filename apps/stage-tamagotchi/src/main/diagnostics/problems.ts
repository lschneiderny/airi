import type { FailureCode } from './failure'
import type { HistoryError, HistoryNotice } from './reader'

import { WINDOW_ROLES } from '../../shared/window-history/recording'

export type CommandError = HistoryError | { code: FailureCode }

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

export function noticeText(notice: HistoryNotice): string {
  switch (notice.code) {
    case 'missing-segments': {
      return `${segments(notice.first, notice.last)} of session ${notice.session} ${notice.first === notice.last ? 'is' : 'are'} not in this recording.`
    }
    case 'incomplete-tail': return `Segment ${notice.segment} of session ${notice.session} ends in an incomplete line, which is left out.`
    case 'interrupted-segment': return `Segment ${notice.segment} of session ${notice.session} was interrupted, so records after its last one can be missing.`
    case 'incomplete-segment': return `Segment ${notice.segment} of session ${notice.session} has no baseline or marker, so it does not show the windows at its start.`
    case 'expired-segments': return `${notice.count === 1 ? '1 segment' : `${notice.count} segments`} of session ${notice.session} passed the retention limit and ${notice.count === 1 ? 'is' : 'are'} left out.`
    case 'removed-segment': return `Segment ${notice.segment} of session ${notice.session} was removed during the read.`
  }
}

export function errorText(error: CommandError): string {
  switch (error.code) {
    case 'unknown-command': return 'This command does not exist. Run airi-diagnostics help.'
    case 'unexpected-argument': return 'Name one command only. Run airi-diagnostics help.'
    case 'unknown-option': return 'An option does not exist. Run airi-diagnostics help.'
    case 'invalid-option-value': return 'An option has no value, or a value that it does not take. Run airi-diagnostics help.'
    case 'conflicting-sources': return 'Use either --profile or --recording.'
    case 'invalid-role': return `Use one of these roles: ${WINDOW_ROLES.join(', ')}.`
    case 'invalid-session': return 'A session ID has 16 characters from 0 to 9 and a to f. The summary lists them.'
    case 'invalid-time': return 'Write a time with its zone, such as 2026-12-28T09:00:00Z.'
    case 'invalid-time-range': return 'The --since time must be before the --until time.'
    case 'invalid-marker': return 'A marker ID is a session ID, a dash and a number. The markers command lists them.'
    case 'invalid-minutes': return 'Use --minutes with --marker, and give it a whole number from 1 to 9999.'
    case 'conflicting-ranges': return 'Use either --marker or --since and --until.'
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
      return EXIT_CODES.unavailable
    case 'malformed-record': return EXIT_CODES.malformed
    case 'unsupported-recording-version': return EXIT_CODES.unsupported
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
