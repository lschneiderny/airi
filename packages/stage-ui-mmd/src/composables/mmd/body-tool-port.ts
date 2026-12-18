import type { BodyToolRequest } from '@proj-airi/motion-driver-humanoid/director'
import type { TravelStatus } from '@proj-airi/motion-driver-humanoid/library'

import type { MMDStanceDiagnostics } from './stance'

/** Distance, in model units, within which the root counts as at a spot; the director's arrival tolerance. */
const AT_SPOT_TOLERANCE = 0.1

/** Time in milliseconds a request waits for the director's answer before it fails. */
const ANSWER_TIMEOUT_MS = 2_000

export interface MMDBodyToolState {
  position: 'home' | 'at-chat' | 'elsewhere'
  moving: boolean
  refractorySeconds: number
}

export interface MMDBodyToolResult {
  success: boolean
  state?: MMDBodyToolState
  error?: string
  retryAfterSeconds?: number
}

/** What the port reads from one frame of the stage. */
export interface MMDBodyToolFrame {
  rootX: number
  homeX: number
  /** Where she stands beside an open chat, or null when no chat is open. */
  standX: number | null
  locomotionMode: string
  /** Director-clock time of the frame, in milliseconds. */
  directorMs: number
  diagnostics: Pick<MMDStanceDiagnostics, 'goalX' | 'lastToolSeq' | 'toolRefused' | 'toolRetryAfterMs' | 'toolRefusalReason' | 'moveRefractoryUntilMs'>
}

interface PendingRequest {
  request: BodyToolRequest
  resolve: (result: MMDBodyToolResult) => void
  timer: ReturnType<typeof setTimeout>
}

/**
 * The body tool port of one MMD scene.
 *
 * A request is handed to the stance director as `toolRequest`; the director accepts or refuses it on
 * its next frame, and `observe` reads that answer back. The port makes no decision of its own.
 */
export class MMDBodyToolPort {
  private seq = 0
  private frame: MMDBodyToolFrame | null = null
  private pending: PendingRequest | null = null
  private latest: BodyToolRequest | null = null
  private travel: TravelStatus = { available: true }

  /** The newest request, which the director input carries until a newer one replaces it. */
  get request(): BodyToolRequest | null {
    return this.latest
  }

  state(): MMDBodyToolState {
    const frame = this.frame
    if (!frame)
      return { position: 'elsewhere', moving: false, refractorySeconds: 0 }
    const near = (x: number | null) => x !== null && Math.abs(frame.rootX - x) <= AT_SPOT_TOLERANCE
    return {
      position: near(frame.homeX) ? 'home' : near(frame.standX) ? 'at-chat' : 'elsewhere',
      moving: frame.locomotionMode !== 'idle' || frame.diagnostics.goalX !== null,
      refractorySeconds: Math.ceil(Math.max(0, frame.diagnostics.moveRefractoryUntilMs - frame.directorMs) / 1000),
    }
  }

  /** The loaded rig's walking calibration. A rig that cannot walk refuses walk requests at once, with the reason. */
  setTravel(travel: TravelStatus): void {
    this.travel = travel
  }

  comeHere(): Promise<MMDBodyToolResult> {
    return this.submit('come-here')
  }

  goHome(): Promise<MMDBodyToolResult> {
    return this.submit('go-home')
  }

  lookAt(target: NonNullable<BodyToolRequest['target']>): Promise<MMDBodyToolResult> {
    return this.submit('look-at', target)
  }

  /** Reads the director's answer to the pending request, if this frame carries one. */
  observe(frame: MMDBodyToolFrame): void {
    this.frame = frame
    const pending = this.pending
    if (!pending || frame.diagnostics.lastToolSeq < pending.request.seq)
      return
    this.settle(pending, frame.diagnostics.toolRefused ? refusal(frame) : { success: true, state: this.state() })
  }

  /** Fails the pending request and withdraws it, for a scene that goes away before the director answers. */
  dispose(): void {
    this.latest = null
    if (this.pending)
      this.settle(this.pending, { success: false, error: 'The stage went away before the request was answered.' })
  }

  /** A request the caller was told failed must never run later: a stalled stage that resumes sees no request. */
  private expire(pending: PendingRequest): void {
    if (this.latest === pending.request)
      this.latest = null
    this.settle(pending, { success: false, error: 'The stage did not answer the request.' })
  }

  private submit(kind: BodyToolRequest['kind'], target?: BodyToolRequest['target']): Promise<MMDBodyToolResult> {
    if (kind !== 'look-at' && !this.travel.available)
      return Promise.resolve({ success: false, error: travelRefusal(this.travel) })
    if (this.pending)
      this.settle(this.pending, { success: false, error: 'A newer body request replaced this one.' })
    const request: BodyToolRequest = { seq: ++this.seq, kind, ...(target ? { target } : {}) }
    this.latest = request
    return new Promise((resolve) => {
      const pending: PendingRequest = {
        request,
        resolve,
        timer: setTimeout(() => this.expire(pending), ANSWER_TIMEOUT_MS),
      }
      this.pending = pending
    })
  }

  private settle(pending: PendingRequest, result: MMDBodyToolResult): void {
    clearTimeout(pending.timer)
    if (this.pending === pending)
      this.pending = null
    pending.resolve(result)
  }
}

function refusal(frame: MMDBodyToolFrame): MMDBodyToolResult {
  switch (frame.diagnostics.toolRefusalReason) {
    case 'refractory':
      return { success: false, error: 'The character is not ready for that yet.', retryAfterSeconds: Math.ceil(Math.max(0, frame.diagnostics.toolRetryAfterMs ?? 0) / 1000) }
    // A voice request can arrive while the chat is folded; naming the chat lets the reply say why she did not come.
    case 'chat-closed':
      return { success: false, error: 'The chat window is closed, so there is no spot beside it to walk to.' }
    case 'no-world':
    case null:
      return { success: false, error: 'The character cannot walk on this stage now.' }
  }
}

/** Why this model cannot walk, in words the chat model can pass on. */
function travelRefusal(travel: Extract<TravelStatus, { available: false }>): string {
  switch (travel.reason) {
    case 'missing-leg-bones':
      return `The character cannot walk with this model: its rig lacks the leg bones ${travel.bones.join(', ')}.`
    case 'collapsed-leg':
      return `The character cannot walk with this model: its ${travel.side} leg is too short or bends the wrong way.`
    case 'uneven-legs':
      return 'The character cannot walk with this model: its legs differ too much in length.'
    case 'feet-off-floor':
      return `The character cannot walk with this model: its ${travel.side} foot does not rest on the model's floor.`
    case 'leg-ik-missing':
      return 'The character cannot walk with this model: its rig has no leg IK to plant the feet with.'
  }
}
