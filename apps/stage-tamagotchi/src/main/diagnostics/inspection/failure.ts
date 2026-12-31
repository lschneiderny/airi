/**
 * Why an inspection could not be read.
 *
 * - `no-session`: the user authorized none in this profile, or what a crashed AIRI left names one that is gone.
 * - `session-expired`: its time is over, also when AIRI ended the connection after that. A lost connection says nothing
 *   more about the cause.
 * - `unsafe-discovery`: the discovery file or the socket is damaged, not private to this user, of another profile, or in
 *   a folder that others can replace.
 * - `unsupported-protocol`: AIRI or its discovery file speaks another protocol.
 * - `unauthorized`: AIRI refused the credential, or another session answered.
 * - `connection-lost`: AIRI ended the connection before the time was over, for example because the user stopped the
 *   session or four clients are connected.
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
  /**
   * @param code What went wrong. Only `unsupported-protocol` has the other two.
   * @param encountered The protocol that was refused: the one of AIRI's discovery file, or the one of this command when
   * AIRI refused it.
   * @param supported What AIRI supports, in no particular order. It is there only when AIRI refused.
   */
  constructor(readonly code: InspectionFailureCode, readonly encountered?: number, readonly supported?: readonly number[]) {
    super(code)
  }
}
