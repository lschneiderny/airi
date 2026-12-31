import type { InspectionCall, InspectionReply } from '../../shared/window-inspection/protocol'
import type { LiveQuery } from './arguments'
import type { InspectionClient } from './inspection/client'
import type { InspectionFailureCode } from './inspection/failure'
import type { OutputFileCode } from './new-file'

import { INSPECTION_PROTOCOL } from '../../shared/window-inspection/protocol'
import { connectInspection } from './inspection/client'
import { InspectionFailure } from './inspection/failure'
import { OutputFileFailure, requireNewFile, writeNewFile } from './new-file'

type Answer<Call extends 'status' | 'windows' | 'layout' | 'requestCapture'> = Omit<Extract<InspectionReply<Call>, { ok: true }>, 'ok' | 'next'>
type RefusalCode = Extract<InspectionReply<InspectionCall>, { ok: false }>['code']

/** Why a live command has no answer. */
export type LiveError
  = | { code: Exclude<InspectionFailureCode, 'unsupported-protocol'> }
  /** What AIRI refused. `answer-failed` is its `internal-error`, which here would mean a fault of this command. */
    | { code: Exclude<RefusalCode, 'internal-error'> | 'answer-failed' }
    | { code: OutputFileCode }
  /** `supported` is what the side that refused supports, and `encountered` what the other one speaks. */
    | { code: 'unsupported-protocol', refusedBy: 'command' | 'airi', encountered: number, supported: readonly number[] }

/** The app that answered. The release of this command can be another one. */
export type RunningApp = { protocol: number } & Answer<'status'>
export type LiveWindows = Answer<'windows'>
export type LiveLayout = Answer<'layout'>
/** A saved image. The file has the content, and no output has its path. */
export type LiveCapture = Omit<Answer<'requestCapture'>, 'capture'>

/** The hidden file of a screenshot could not be removed. `saved` says whether the image also has its own file. */
export interface LiveNotice { code: 'hidden-file-left', saved: boolean }

/** Each part is `null` when the query did not ask for it, or when `error` says why it is missing. */
export interface LiveAnswer {
  running: RunningApp | null
  windows: LiveWindows | null
  layout: LiveLayout | null
  capture: LiveCapture | null
  notice: LiveNotice | null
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
 * neither start nor extend a session, and changes nothing in AIRI or in the profile. The one thing that it writes is the
 * new file of an approved screenshot. `output` of that query is an absolute path that nothing shortened.
 */
export async function readLive(profileDir: string, query: LiveQuery): Promise<LiveAnswer> {
  const answer: LiveAnswer = { running: null, windows: null, layout: null, capture: null, notice: null, error: null }
  let client: InspectionClient | undefined
  try {
    client = await connectInspection(profileDir)
    const status = await client.call('status', {})
    if (!status.ok)
      return { ...answer, error: refusalOf(status.code) }
    const { ok: _, ...running } = status
    answer.running = { protocol: INSPECTION_PROTOCOL, ...running }

    if (query.command === 'windows') {
      const reply = await client.windows()
      if (!reply.ok)
        return { ...answer, error: refusalOf(reply.code) }
      const { windows, displays, externalStage } = reply
      answer.windows = { windows, displays, externalStage }
    }
    if (query.command === 'layout') {
      const reply = await client.call('layout', { window: query.window })
      if (!reply.ok)
        return { ...answer, error: refusalOf(reply.code) }
      const { window, viewport, regions } = reply
      answer.layout = { window, viewport, regions }
    }
    if (query.command === 'capture') {
      // An AIRI without screenshots gets no request for one.
      if (!running.capture)
        return { ...answer, error: { code: 'capture-unsupported' } }
      const output = await requireNewFile(query.output)
      const reply = await client.capture(query.window)
      if (!reply.ok)
        return { ...answer, error: refusalOf(reply.code) }
      const { window, width, height, image } = reply
      await writeNewFile(output, image, (saved) => {
        answer.notice = { code: 'hidden-file-left', saved }
      })
      answer.capture = { window, width, height, bytes: image.length }
    }
    return answer
  }
  catch (error) {
    if (error instanceof OutputFileFailure)
      return { ...answer, error: { code: error.code } }
    if (!(error instanceof InspectionFailure))
      throw error
    return { ...answer, error: errorOf(error) }
  }
  finally {
    client?.close()
  }
}
