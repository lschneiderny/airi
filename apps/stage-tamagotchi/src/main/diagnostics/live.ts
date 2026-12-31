import type { InspectionReply } from '../../shared/window-inspection/protocol'
import type { InspectionFailureCode } from './inspection/failure'

import { INSPECTION_PROTOCOL } from '../../shared/window-inspection/protocol'
import { connectInspection } from './inspection/client'
import { InspectionFailure } from './inspection/failure'

type RefusalCode = Extract<InspectionReply<'status'>, { ok: false }>['code']

/** Why a live command has no answer. */
export type LiveError
  = | { code: Exclude<InspectionFailureCode, 'unsupported-protocol'> }
  /** What AIRI refused. `answer-failed` is its `internal-error`, which here would mean a fault of this command. */
    | { code: Exclude<RefusalCode, 'internal-error'> | 'answer-failed' }
  /** `supported` is what the side that refused supports, and `encountered` what the other one speaks. */
    | { code: 'unsupported-protocol', refusedBy: 'command' | 'airi', encountered: number, supported: readonly number[] }

/** The app that answered. The release of this command can be another one. */
export type RunningApp = { protocol: number } & Omit<Extract<InspectionReply<'status'>, { ok: true }>, 'ok'>

export interface LiveAnswer {
  running: RunningApp | null
  error: LiveError | null
}

function errorOf({ code, encountered = INSPECTION_PROTOCOL, supported }: InspectionFailure): LiveError {
  if (code !== 'unsupported-protocol')
    return { code }
  // Only AIRI says what it supports. Without that, this command refused the discovery file.
  return supported
    ? { code, refusedBy: 'airi', encountered, supported }
    : { code, refusedBy: 'command', encountered, supported: [INSPECTION_PROTOCOL] }
}

const refusalOf = (code: RefusalCode): LiveError => ({ code: code === 'internal-error' ? 'answer-failed' : code })

/**
 * Asks the AIRI that runs in this profile, over one connection, during a session that the user authorized there. It can
 * neither start nor extend a session, and changes nothing in AIRI or in the profile.
 */
export async function readLive(profileDir: string): Promise<LiveAnswer> {
  const answer: LiveAnswer = { running: null, error: null }
  try {
    const client = await connectInspection(profileDir)
    try {
      const status = await client.call('status', {})
      if (!status.ok)
        return { ...answer, error: refusalOf(status.code) }
      const { ok: _, ...running } = status
      answer.running = { protocol: INSPECTION_PROTOCOL, ...running }
    }
    finally {
      client.close()
    }
  }
  catch (error) {
    if (!(error instanceof InspectionFailure))
      throw error
    answer.error = errorOf(error)
  }
  return answer
}
