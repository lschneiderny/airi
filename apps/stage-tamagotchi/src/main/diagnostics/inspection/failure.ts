/**
 * Why an inspection could not be read.
 *
 * - `no-session`: the user authorized none in this profile, or what a crashed AIRI left names one that is gone.
 * - `session-expired`: its time is over.
 * - `unsafe-discovery`: the discovery file or the socket is damaged, not private to this user, or of another profile.
 * - `unsupported-protocol`: AIRI or its discovery file speaks another protocol.
 * - `unauthorized`: AIRI refused the credential, or another session answered.
 * - `connection-lost`: AIRI ended the connection, for example because the session ended or four clients are connected.
 * - `timeout`: AIRI did not answer in time.
 * - `invalid-reply`: the answer is outside the protocol.
 */
export type InspectionFailureCode
  = | 'no-session'
    | 'session-expired'
    | 'unsafe-discovery'
    | 'unsupported-protocol'
    | 'unauthorized'
    | 'connection-lost'
    | 'timeout'
    | 'invalid-reply'

/** It holds no system error and no content, because those can name a path or the credential. */
export class InspectionFailure extends Error {
  /** @param code What went wrong. @param encountered The protocol of AIRI, with `unsupported-protocol` only. */
  constructor(readonly code: InspectionFailureCode, readonly encountered?: number) {
    super(code)
  }
}
