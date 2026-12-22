import { defineInvokeEventa } from '@moeru/eventa'

/** Main owns stored credentials. Renderers receive only their public state. */
export interface GoConfiguration {
  configured: boolean
  revision: number
  keyPreview: string
}

export interface GoProfile {
  providerId: string
}

/** Only these operations can reach the fixed Go endpoint. */
export interface GoRequest extends GoProfile {
  requestId: string
  operation: 'models' | 'chat'
  sessionId?: string
  body?: string
}

export interface GoResponse {
  status: number
  statusText: string
  headers: [string, string][]
}

/** Each pull reads at most one upstream chunk, preserving consumer backpressure. */
export type GoChunk = { done: true } | { done: false, data: Uint8Array }

export const goGetConfiguration = defineInvokeEventa<GoConfiguration, GoProfile>('eventa:invoke:opencode-go:configuration:get')
export const goSetConfiguration = defineInvokeEventa<GoConfiguration, GoProfile & { apiKey: string }>('eventa:invoke:opencode-go:configuration:set')
/**
 * Takes a key that an older release kept in renderer storage. Main stores it only while it never held a key for the
 * provider, in one step with that check, so an old key replaces no newer one and undoes no clear. Revision 0 in the
 * answer means that main took nothing. After a failure, main refuses every transfer until the next start. Every window
 * may call it, so the answer tells nothing else of the key; the other operations serve bound windows only.
 */
export const goTransferKey = defineInvokeEventa<{ revision: number }, GoProfile & { apiKey: string }>('eventa:invoke:opencode-go:configuration:transfer')
/** Removes every stored key and cancels every request, for "Delete all data" and "Reset provider settings". */
export const goClearConfigurations = defineInvokeEventa<void>('eventa:invoke:opencode-go:configuration:clear')
export const goOpenRequest = defineInvokeEventa<GoResponse, GoRequest>('eventa:invoke:opencode-go:request:open')
export const goReadChunk = defineInvokeEventa<GoChunk, { requestId: string }>('eventa:invoke:opencode-go:request:read')
export const goCancelRequest = defineInvokeEventa<void, { requestId: string }>('eventa:invoke:opencode-go:request:cancel')
