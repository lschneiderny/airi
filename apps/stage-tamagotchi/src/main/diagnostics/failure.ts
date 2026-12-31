/** Why the arguments were refused. */
export type UsageCode
  = | 'unknown-command'
    | 'unexpected-argument'
    | 'unknown-option'
    | 'invalid-option-value'
    | 'unsupported-option'
    | 'conflicting-sources'
    | 'invalid-role'
    | 'invalid-session'
    | 'invalid-time'
    | 'invalid-time-range'
    | 'invalid-marker'
    | 'invalid-minutes'
    | 'conflicting-ranges'
    | 'invalid-window'
    | 'invalid-output'

/** Why a command could not do its work. */
export type FailureCode = UsageCode | 'recording-not-found' | 'recording-unreadable' | 'session-not-found' | 'marker-not-found' | 'internal-error'

/**
 * Ends the command with a code. It takes no other text, because a message of the system or of a parser can hold a path
 * or file content.
 */
export class DiagnosticsFailure extends Error {
  constructor(readonly code: FailureCode) {
    super(code)
  }
}
