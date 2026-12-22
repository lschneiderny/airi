import type { GenerationProvider } from '@proj-airi/provider-inference'

import type { AgentContextPort } from '../contracts/context-port'
import type { AgentLLMPort } from '../contracts/llm-port'
import type { AgentForegroundStreamPort } from '../contracts/stream-port'
import type { AssistantTurn, Conversation, Turn } from '../messages/types'
import type { ChatAssistantMessage, ChatCardSender, ChatCardSnapshot, ChatHistoryItem, ChatInvokedRecipe, ChatSlices, ChatSlicesToolCall, ChatSlicesToolContent, ChatStreamEventContext, ChatToolReference, ChatTurnTrigger, ChatWordlessCue, CommonContentPart, ContextMessage, Message, StreamingAssistantMessage, ToolMessage } from '../types/chat'
import type { LlmUsage, PromptReportEntry, StreamEvent, StreamOptions } from '../types/llm'
import type { RecipeDecision } from './recipe'

import { normalizeActPayload, tokenAct, tokenBreak } from '@proj-airi/pipelines-audio'
import { createQueue } from '@proj-airi/stream-kit'

import { chatMessagesToTurns } from '../messages/chat-completions'
import { formatTimePrefix } from '../messages/datetime-prefix'
import { renderConversationPreview } from '../messages/preview'
import { createChatHooks } from './agent-hooks'
import { canonicalizeTurnCues } from './canonical-cue-text'
import { useLlmmarkerParser } from './llm-marker-parser'
import { invocationsOf } from './recipe'
import { acceptsRecoveredCue, stripsRecoveredCue } from './recovered-cue'
import { categorizeResponse, createStreamingCategorizer } from './response-categoriser'

const REASONING_UI_FLUSH_CHUNK_SIZE = 24

/**
 * Caps repeated reply text in the model prompt. The referenced message remains
 * in history, so the prefix only needs enough text to identify it.
 */
const REPLY_PROMPT_REFERENCE_CHARACTER_LIMIT = 480

/** Accepted breaks per reply. Two breaks split a reply into at most three bubbles. */
const REPLY_BREAK_LIMIT = 2

const actParser = tokenAct()
const breakParser = tokenBreak()

/**
 * Reduces an ACT marker to the cue fields that a wordless reply keeps.
 *
 * @example
 * wordlessCueFrom('<|ACT {"emotion":"happy","gesture":"shrug"}|>')
 * // => { emotion: 'happy', gesture: { kind: 'shrug', count: 1 } }
 */
function wordlessCueFrom(special: string): ChatWordlessCue {
  const token = actParser.parse(special)
  if (!token)
    return {}
  const { emotion, gesture, action } = normalizeActPayload(token.payload)
  return { ...(emotion && { emotion: emotion.name }), ...(gesture && { gesture }), ...(action && { action }) }
}

/**
 * Renders a wordless reply as the model output that produces one, so later requests show how the turn was answered.
 * The decline marker is part of that output: ACT markers alone are not a wordless reply, and a silent reply has no cue.
 *
 * @example
 * renderWordlessCueText({ cues: [{ emotion: 'happy' }, {}] }, '<|SILENT|>')
 * // => '<|ACT {"emotion":"happy"}|><|SILENT|>'
 */
function renderWordlessCueText(wordless: NonNullable<ChatAssistantMessage['wordless']>, declineMarker: string) {
  const cues = wordless.cues
    .filter(cue => cue.emotion || cue.gesture || cue.action)
    .map(cue => `<|ACT ${JSON.stringify(cue)}|>`)
  return `${cues.join('')}${declineMarker}`
}

/**
 * Normalizes a special marker for decline comparison.
 *
 * @example
 * normalizeMarker(' <| Silent |> ') // => '<|silent|>'
 */
function normalizeMarker(marker: string) {
  return marker.trim().replace(/^<\|\s*/, '<|').replace(/\s*\|>$/, '|>').toLowerCase()
}

/** Matches a decline marker in raw model text, including the escaped form that the marker parser accepts. */
function createDeclineMarkerPattern(marker: string) {
  const name = normalizeMarker(marker).replace(/^<\|/, '').replace(/\|>$/, '')
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`<(?:\\||\\{'\\|'\\})\\s*${escapedName}\\s*(?:\\||\\{'\\|'\\})>`, 'gi')
}

function prependTextToContent<T extends { content?: unknown }>(msg: T, text: string): T {
  const content = msg.content
  if (content === undefined)
    return { ...msg, content: text }
  if (typeof content === 'string')
    return { ...msg, content: `${text}${content}` }

  if (Array.isArray(content)) {
    const first = content[0] as { type?: string, text?: string } | undefined
    if (first && first.type === 'text' && typeof first.text === 'string') {
      const next = [{ ...first, text: `${text}${first.text}` }, ...content.slice(1)]
      return { ...msg, content: next }
    }
    return { ...msg, content: [{ type: 'text', text }, ...content] }
  }

  return msg
}

function getMessageText(message: ChatHistoryItem): string {
  if (typeof message.content === 'string')
    return message.content

  if (!Array.isArray(message.content))
    return ''

  return message.content
    .filter(part => part.type === 'text')
    .map(part => part.text)
    .join('\n')
}

/**
 * Formats a model-only reference to the message selected by the user.
 *
 * @example
 * formatReplyPromptPrefix('message-1', new Map([
 *   ['message-1', { id: 'message-1', role: 'user', content: 'Earlier turn' }],
 * ]))
 * // => '[Replying to: Earlier turn]\n'
 */
function formatReplyPromptPrefix(replyToMessageId: string | undefined, messagesById: Map<string, ChatHistoryItem>, exactReplyKeys?: ReadonlyMap<string, string>): string {
  if (!replyToMessageId)
    return ''

  // The exact block already contains this reply. A key links to it without copying its text into a summary.
  const exactKey = exactReplyKeys?.get(replyToMessageId)
  if (exactKey)
    return `[Replying to: exact task reference ${exactKey}]\n`

  const target = messagesById.get(replyToMessageId)
  if (!target)
    return ''

  const targetText = getMessageText(target).replace(/\s+/g, ' ').trim()
  const preview = targetText.length > REPLY_PROMPT_REFERENCE_CHARACTER_LIMIT
    ? `${targetText.slice(0, REPLY_PROMPT_REFERENCE_CHARACTER_LIMIT - 1).trimEnd()}…`
    : targetText
  return preview
    ? `[Replying to: ${preview}]\n`
    : `[Replying to message: ${replyToMessageId}]\n`
}

function resolveReplyTargetId(replyToMessageId: string | undefined, messages: ChatHistoryItem[], exactReplyKeys?: ReadonlyMap<string, string>): string | undefined {
  if (!replyToMessageId)
    return undefined

  return exactReplyKeys?.has(replyToMessageId) || messages.some(message => message.id === replyToMessageId)
    ? replyToMessageId
    : undefined
}

function cloneStreamingMessage(message: StreamingAssistantMessage): StreamingAssistantMessage {
  try {
    return structuredClone(message)
  }
  catch {
    return JSON.parse(JSON.stringify(message)) as StreamingAssistantMessage
  }
}

function hasAssistantOutput(message: StreamingAssistantMessage) {
  return message.slices.length > 0
    || message.tool_results.length > 0
    || (message.citations?.length ?? 0) > 0
    || !!message.categorization?.reasoning.trim()
}

/**
 * Attachments belong to one user message. Media capture and storage stay outside chat orchestration.
 *
 * `data` holds base64 bytes. `url` holds a reference that the application stores in the message as it is,
 * such as an asset URL, and resolves before provider rendering.
 */
export type ChatAttachment
  = ({ type: 'image' } & ({ data: string, mimeType: string, url?: never } | { url: string, mimeType?: string, data?: never }))
    | ({
      type: 'audio'
      mimeType: 'audio/wav' | 'audio/mpeg'
      /** Speech recognized while the recording was captured. Text-only models receive it instead of the audio. */
      transcript?: string
    } & ({ data: string, url?: never } | { url: string, data?: never }))

/** Low-cardinality origin of the user turn for product analytics. */
export type ChatInputMode = 'text_input' | 'voice_call' | 'voice_message' | 'voice_dictation' | 'voice_plugin'

/** Options accepted by the chat orchestrator runtime for one user send. */
export interface ChatOrchestratorSendOptions {
  /** Identity captured with chatProvider. Omission selects the active provider when the request is enqueued. */
  providerId?: string
  /** Originating user input channel. Defaults to `voice_plugin` for plugin voice events and `text_input` otherwise. */
  inputMode?: ChatInputMode
  /**
   * Reads what the initial model takes, and its context and output limits. The runtime calls it after it stored the
   * user message, because the read can wait for the network. So the chat shows the message, and a stop ends the wait.
   */
  readModelCapabilities?: () => Promise<Pick<StreamOptions, 'supportsAudioInput' | 'supportsVisionInput' | 'contextWindowTokens' | 'modelMaxOutputTokens'>>
  /** Eligible catalog for this request. Omission disables stickers. The queue copies entries before waiting. */
  stickers?: readonly { id: string, description: string }[]
  /** Stable user-message identity. Retries acknowledge the existing message without generating another reply. */
  messageId?: string
  /** Cancellation belongs to this request, including queued work and provider generation. */
  signal?: AbortSignal
  /** Provider model identifier used for the outbound LLM request. */
  model: string
  /** Concrete chat provider implementation selected by the caller. */
  chatProvider: GenerationProvider
  /** Optional host-owned, request-local task binding. Never serialized or inferred from old history. */
  contextScope?: {
    id: string
    routeTag?: string
    assertCurrent: () => void
    /** Only current exact references in the selected task can supply a key for a reply. */
    exactReplyKeys?: ReadonlyMap<string, string>
    onEffectPossible?: NonNullable<StreamOptions['contextDispatch']>['onEffectPossible']
    selectHistory: (messages: ChatHistoryItem[]) => ChatHistoryItem[]
    record: (message: Extract<ChatHistoryItem, { role: 'user' | 'assistant' }> & { id: string }) => Promise<void>
  }
  /** Provider-specific request options, currently used for headers. */
  providerConfig?: Record<string, unknown>
  /** Attachments appended to the user message content parts. */
  attachments?: ChatAttachment[]
  /** Tool definitions passed through to the LLM stream port. */
  tools?: StreamOptions['tools']
  onLocalToolStart?: StreamOptions['onLocalToolStart']
  /**
   * Tools an unprompted turn may call before it is decided. Only tools without effects belong here,
   * for example reading memory. A user turn ignores it.
   */
  unpromptedTools?: StreamOptions['tools']
  /**
   * Maximum model decision steps. Each step can contain any number of tool calls.
   * @default 30
   */
  maxSteps?: StreamOptions['maxSteps']
  /**
   * Reads the current settings of the request owner before each model request.
   * The first result also replaces the system message of the display projection, so hooks and diagnostics see the
   * system prompt that the first request sends. Omission keeps `model`, `chatProvider`, and the stored system message
   * for every step.
   */
  resolveStep?: StreamOptions['resolveStep']
  /** Serializable tool names stored with the user message for later requests. */
  toolReferences?: ChatToolReference[]
  /** Original transport input metadata used by bridge/devtools observers. */
  input?: ChatStreamEventContext['input']
  /** Message that the new user turn replies to in the target session. */
  replyToMessageId?: string
  /** Temperature for the LLM request. */
  temperature?: number
  /** Top_p for the LLM request. */
  topP?: number
  /**
   * Who started the turn. The host starts an `unprompted` turn without user input. Its trigger message reaches the
   * provider but is committed only when the reply is decided as spoken, the model can decline it with
   * `declineMarker`, and it carries only `unpromptedTools`.
   * @default 'user'
   */
  origin?: 'user' | 'unprompted'
  /** Topic stored on the trigger message of an unprompted turn and reported when the turn is declined. */
  trigger?: ChatTurnTrigger
  /**
   * Special marker that declines an unprompted turn when it arrives in visible speech before the first spoken text.
   * Comparison ignores surrounding whitespace and case.
   * @default deps.stage.declineMarker
   */
  declineMarker?: string
  /** Work beside the conversation, for example a task recipe in its own session. It never speaks. */
  background?: boolean
  /** The send answers an external scene, for example a Discord channel. Its reply returns as text and never speaks on the host. */
  scene?: boolean
  /** The recipes that the owner invoked with this message. They are stored with it. */
  invoked?: readonly ChatInvokedRecipe[]
  /** The recipe that the code word of this message named, stored with it (see `commandRecipeId` of a stored message). */
  commandRecipeId?: string
  /**
   * The decisions of recipes whose questions the result of a tool call shows, by the id of the call. The runtime stores
   * them with the result (see `decisions` of a stored tool result), so a later send reads which version the model saw.
   */
  decisionsShownBy?: (toolCallId: string) => Record<string, RecipeDecision> | undefined
  /** Receives the conversation of each model request of this send (see `StreamOptions.readRequest`). */
  readRequest?: StreamOptions['readRequest']
  /**
   * Receives the stored messages that the model requests of this send carry, this message included, after the context
   * window cut them. It runs before the first model request. The host reads from them what the model saw, for example
   * the decisions that a message invoked.
   */
  readHistory?: (history: readonly ChatHistoryItem[]) => void
  /**
   * The text is a notice for the conversation, not owner speech, for example a finished background task.
   * It is stored as a user message marked as a notice, so no request reads it as owner speech.
   * The reply is stored as a proactive message, and the run can stay quiet.
   */
  notice?: {
    /** What sent the notice, for the reply's trace. */
    source: string
  }
  /** A card of a recipe wrote the text. The message keeps it, see `sentByCard` of a stored message. */
  sentByCard?: ChatCardSender
}

/** Identity of an already committed text notice. Execution never appends its trigger again. */
export interface StoredNoticeTarget {
  sessionId: string
  messageId: string
  source: string
  generation: number
}

interface QueuedSend {
  accepted: ReturnType<typeof Promise.withResolvers<{ sessionId: string, messageId: string }>>
  /** Keep provider identity paired with the client captured at enqueue time. */
  providerId: string
  sendingMessage: string
  options: ChatOrchestratorSendOptions
  generation: number
  sessionId: string
  storedNotice?: StoredNoticeTarget
  cancelled?: boolean
  deferred: {
    resolve: () => void
    reject: (error: unknown) => void
  }
}

/**
 * Serializable view of a queued send waiting to be processed.
 */
export interface QueuedSendSnapshot {
  /** Session that owns the queued send. */
  sessionId: string
  /** Session generation captured when the send was enqueued. */
  generation: number
  /** Whether the queued send has been rejected before execution. */
  cancelled: boolean
  /** First 120 characters of the pending user message. */
  messagePreview: string
  /** Whether the queued send carries image attachments. */
  hasAttachments: boolean
  /** Optional input event type for transport-originated sends. */
  inputType?: NonNullable<ChatStreamEventContext['input']>['type']
}

/**
 * Session operations required by the core chat orchestrator runtime.
 *
 * The session owner can run in another context than the runtime. So the runtime writes a session only through the
 * commit operations, and the read operations must not write.
 */
export interface ChatOrchestratorSessionPort {
  /** Resolves after durable storage. A repeated identity does not append or change an existing user message. */
  commitUserMessage: (sessionId: string, message: Extract<ChatHistoryItem, { role: 'user' }> & { id: string }) => Promise<{ status: 'inserted' | 'existing', messageId: string }>
  /**
   * Stores a finalized assistant message. Resolves after the session owner stores it.
   * A repeated identity replaces the stored message, so a retried commit does not append it twice.
   */
  /** Stores the reply of the turn `turnId`, finished or interrupted. */
  commitAssistantMessage: (sessionId: string, message: Extract<ChatHistoryItem, { role: 'assistant' }> & { id: string }, turnId: string) => Promise<void>
  /** Returns chronological chat history for a session. It does not create or change the session. */
  getSessionMessages: (sessionId: string) => ChatHistoryItem[]
  /** Returns a monotonic generation used to reject stale queued sends. It does not change the session. */
  getSessionGeneration: (sessionId: string) => number
}

/**
 * LLM streaming boundary used by the core chat orchestrator runtime.
 */
export type ChatOrchestratorLLMPort = AgentLLMPort

/**
 * Lifecycle record emitted around prompt composition.
 */
export interface ChatOrchestratorLifecycleRecord {
  /** Composition phase being observed. */
  phase: 'before-compose' | 'prompt-context-built' | 'after-compose'
  /** Logical event channel for context observability. */
  channel: 'chat'
  /** Session associated with this send. */
  sessionId: string
  /** Optional compact preview of the user text. */
  textPreview?: string
  /** Phase-specific payload for devtools and diagnostics. */
  details?: unknown
}

/**
 * Prompt projection emitted after the runtime has composed provider messages.
 */
export interface ChatOrchestratorPromptProjection {
  /** Session associated with the projected prompt. */
  sessionId: string
  /** Raw user message text that triggered the prompt. */
  message: string
  /** Active context snapshot read during prompt composition. */
  contexts: Record<string, ContextMessage[]>
  /** Historical standalone context prompt shape, kept for compatibility. */
  promptMessage?: Message | null
  /** Display projection for hooks and diagnostics. This is not an API payload. */
  composedMessage?: Message[]
  /** Segment sizes of the first request's system prompt, when the host's `resolveStep` reports them. */
  promptReport?: readonly PromptReportEntry[]
}

/**
 * Reactive state mirrored by UI facades.
 */
export interface ChatOrchestratorRuntimeState {
  /** Active replies keyed by their owning sessions, including background generation. */
  activeTurns: readonly { sessionId: string, turnId: string, message: StreamingAssistantMessage }[]
  /** Whether the runtime currently owns an active send. */
  sending: boolean
  /** Session that owns the active send; undefined while the queue is idle. */
  activeSendSessionId?: string
  /** Latest assistant stream snapshot owned by the active send session. */
  activeStreamingMessage?: StreamingAssistantMessage
  /** Number of sends waiting behind the active one. */
  pendingQueuedSendCount: number
}

/** Correlation keys shared by every analytics milestone from one user-to-assistant round. */
interface ChatRoundCorrelation {
  /** Application conversation that owns the round. */
  conversationId: string
  /** Stable round key; the runtime reuses the persisted user-message ID. */
  roundId: string
  /** One-based user turn position within the conversation. */
  turnIndex: number
}

/**
 * Stage rules that the host owns. The runtime reads the marker vocabulary from here instead of defining it.
 */
export interface ChatOrchestratorStageConfig {
  /**
   * Special marker that declines an unprompted turn and answers a user turn without words, unless the send passes its
   * own `declineMarker`.
   */
  declineMarker: string
  /** Cue names whose near-miss spellings, such as `[ACT happy]`, are rewritten into real cues instead of spoken. */
  recoverCueNames: readonly string[]
}

/**
 * Dependency surface used by the platform-agnostic chat orchestrator runtime.
 */
/** A tool whose calls add content to the reply in place of the calls. The host owns the tool and its content. */
export interface ToolContent {
  /** The kind of content that a call adds, for example `card` or the kind of a part. While a call is on its way, the reply names this kind. */
  kind: string
  /** The content of a finished call. An empty list adds nothing, for example when the model has to try again. */
  contentOf: (args: string, result: unknown) => ChatSlicesToolContent[]
}

/** Each kind of tool content. The record has a key for every kind, so a new kind fails to compile until it is here. */
const toolContentTypes: Record<ChatSlicesToolContent['type'], true> = { card: true, choices: true, part: true }

/**
 * The parts of the history whose cards changed since the model last read them: each part with a state whose text differs
 * from its latest snapshot in a message of the owner, or that has none yet. A new message of the owner stores them.
 *
 * @example
 * changedCardsOf([reply with a board whose state shows 'Black to move'])
 * // => [{ id: 'board', kind: 'recipe/user:a/board', text: 'Black to move' }]
 */
function changedCardsOf(history: readonly ChatHistoryItem[]): ChatCardSnapshot[] {
  const known = new Map<string, string>()
  for (const message of history) {
    if (message.role === 'user')
      message.cards?.forEach(card => known.set(card.id, card.text))
  }
  return history.flatMap(message => message.role === 'assistant' && message.slices
    ? message.slices.flatMap(slice => slice.type === 'part' && slice.state !== undefined && known.get(slice.id) !== slice.text ? [{ id: slice.id, kind: slice.kind, text: slice.text }] : [])
    : [])
}

/** Whether a slice is content that a tool call added. */
function isToolContentSlice(slice: ChatSlices): slice is ChatSlicesToolContent {
  return Object.hasOwn(toolContentTypes, slice.type)
}

/**
 * Dependency surface used by the platform-agnostic chat orchestrator runtime.
 */
export interface ChatOrchestratorRuntimeDeps {
  /** Host-owned stage rules: the decline marker and the recoverable cue names. */
  stage: ChatOrchestratorStageConfig
  /** Session persistence and generation guard port. */
  session: ChatOrchestratorSessionPort
  /** Context registry facade used for runtime context ingest and prompt snapshots. */
  context: Pick<AgentContextPort, 'ingest'> & {
    /** Returns the contexts that a request of this session may carry. */
    snapshot: (sessionId: string) => ReturnType<AgentContextPort['snapshot']>
  }
  /** Foreground assistant stream port controlled by the UI facade. */
  foregroundStream: AgentForegroundStreamPort
  /** Provider-agnostic LLM streaming port. */
  llm: ChatOrchestratorLLMPort
  /** Returns the currently visible session ID. */
  getActiveSessionId: () => string
  /** Returns the currently active provider ID for categorization policy. */
  getActiveProvider: () => string | undefined
  /**
   * Returns the conversation turn limit, including the current input's turn. A turn contains a user group and its assistant/tool group.
   * `-1` keeps all history. `0` sends only current input. System messages are exempt.
   */
  getContextWindow?: (sessionId: string) => number | undefined
  /**
   * Returns the identity and format rules for the session's persona, read when the send starts.
   * With it, history carries no identity. Stored system messages are skipped, so a persona edit or switch reaches the next send of its own sessions only.
   */
  getSystemPrompt?: (sessionId: string, scoped?: boolean) => string | undefined
  /** Runtime context providers ingested immediately before prompt composition, called with the session of the send. */
  runtimeContextProviders?: Array<(sessionId: string) => ContextMessage | null | undefined>
  /**
   * Tools whose calls show as content of the reply, by tool name. A reply keeps no slice for their calls, and the model
   * still sees the calls in the provider transcript.
   */
  toolContents?: Readonly<Record<string, ToolContent>>
  /** Clock used for persisted message timestamps. @default Date.now */
  now?: () => number
  /** Monotonic clock used for elapsed telemetry in milliseconds. @default performance.now */
  monotonicNow?: () => number
  /** ID factory used for persisted chat messages. @default crypto.randomUUID fallback */
  createId?: () => string
  /** Optional adapter for removing framework proxies before provider composition. */
  unwrapMessage?: <T>(message: T) => T
  /** Called whenever writable runtime state changes. */
  onStateChange?: (state: ChatOrchestratorRuntimeState) => void
  /**
   * Called after a runtime-owned send completes or fails and `sending` has been cleared.
   * `declined` means that an unprompted turn ended without speech and committed nothing.
   */
  onSendSettled?: (event: { sessionId: string, turnId: string, status: 'finished' | 'cancelled' | 'failed' | 'declined' }) => void
  /** Called once when an unprompted turn is declined, after the stream-end hooks. Nothing of the turn was committed. */
  onTurnDeclined?: (event: { sessionId: string, turnId: string, trigger?: ChatTurnTrigger }) => void
  /** Called when a send starts and the first assistant placeholder is created. */
  onTrackFirstMessage?: () => void
  /** Called for attempts made before the conversation has its first assistant response. */
  onChatActivationStarted?: (event: ChatRoundCorrelation & {
    source: 'text' | 'voice'
    model: string
    provider: string
  }) => void
  /** Called when the conversation reaches its first successful assistant response. */
  onChatActivationSucceeded?: (event: ChatRoundCorrelation & {
    source: 'text' | 'voice'
    model: string
    provider: string
    durationMs: number
  }) => void
  /** Called when a pre-activation attempt fails before assistant completion. */
  onChatActivationFailed?: (event: ChatRoundCorrelation & {
    source: 'text' | 'voice'
    model: string
    provider: string
    failureStage: 'llm_response'
    errorCode: 'llm_response_failed'
  }) => void
  /** Called when a user message send begins. */
  onMessageSendStarted?: (event: ChatRoundCorrelation & {
    source: 'text' | 'voice'
    model: string
  }) => void
  /** Called immediately before the provider LLM request starts. */
  onLlmRequestStarted?: (event: ChatRoundCorrelation & {
    model: string
    provider: string
    hasVoice: boolean
  }) => void
  /** Called when the first text token arrives from the provider stream. */
  onLlmFirstToken?: (event: ChatRoundCorrelation & {
    model: string
    ttfbMs: number
  }) => void
  /** Called after the assistant stream is parsed and rendered into runtime state. */
  onAssistantResponseRendered?: (event: ChatRoundCorrelation & {
    model: string
    latencyMs: number
  }) => void
  /** Called once per completed provider generation with content-free usage metadata. */
  onLlmGeneration?: (event: ChatRoundCorrelation & {
    model: string
    provider: string
    inputTokens?: number
    outputTokens?: number
    totalTokens?: number
    usageSource: LlmUsage['source']
  }) => void
  /** Called after one user-to-assistant message round completes successfully. */
  onMessageRound?: (event: ChatRoundCorrelation & {
    durationMs: number
    hasVoice: boolean
    inputMode: ChatInputMode
    model: string
    provider: string
    inputTokens?: number
    outputTokens?: number
    totalTokens?: number
    usageSource: LlmUsage['source']
  }) => void
  /** Called whenever a user-to-assistant round fails before completion. */
  onMessageRoundFailed?: (event: ChatRoundCorrelation & {
    source: 'text' | 'voice'
    inputMode: ChatInputMode
    model: string
    provider: string
    failureStage: 'llm_response'
    errorCode: 'llm_response_failed'
  }) => void
  /** Called for context/prompt lifecycle observability. */
  onLifecycle?: (record: ChatOrchestratorLifecycleRecord) => void
  /** Called with the final provider prompt projection. */
  onPromptProjection?: (payload: ChatOrchestratorPromptProjection) => void
  /** Called after the user message has been appended to session history. */
  onUserMessageAppended?: (event: {
    sessionId: string
    message: Extract<ChatHistoryItem, { role: 'user' }> & { id: string }
    messageText: string
    source: 'text' | 'voice'
    model: string
    provider: string
    roundId: string
    turnIndex: number
  }) => void
  /** Called after the assistant message has been finalized into session history. */
  onAssistantMessageAppended?: (event: {
    sessionId: string
    roundId: string
    message: StreamingAssistantMessage
    messageText: string
  }) => void
  /** Called after user turn persistence, before provider prompt composition. */
  onUserTurnReady?: (event: {
    sessionId: string
    messageText: string
    sessionMessages: ChatHistoryItem[]
  }) => void
  /** Called after assistant streaming and hook finalization. */
  onAssistantTurnReady?: (event: {
    sessionId: string
    messageText: string
    sessionMessages: ChatHistoryItem[]
  }) => void
}

/**
 * Platform-agnostic chat orchestrator runtime API.
 */
export interface ChatOrchestratorRuntime {
  /** Cancels only the named turn. A different active turn in the same session remains open. */
  cancelTurn: (turn: { sessionId: string, turnId: string }) => void
  /** Exposes persistence acknowledgment separately from assistant generation completion. */
  submit: (sendingMessage: string, options: ChatOrchestratorSendOptions, targetSessionId?: string) => {
    accepted: Promise<{ sessionId: string, messageId: string }>
    done: Promise<void>
  }
  /** Executes an exact precommitted text notice. It never inserts another user message or grants new tool authority. */
  submitNotice: (target: StoredNoticeTarget, options: Omit<ChatOrchestratorSendOptions, 'notice' | 'messageId' | 'origin' | 'sentByCard'>) => ReturnType<ChatOrchestratorRuntime['submit']>
  /** Enqueues a user send for the target session, preserving FIFO order. */
  ingest: (sendingMessage: string, options: ChatOrchestratorSendOptions, targetSessionId?: string) => Promise<void>
  /** Rejects queued sends that have not started yet. */
  cancelPendingSends: (sessionId?: string) => void
  /** Returns serializable snapshots of currently queued sends. */
  getPendingQueuedSendSnapshot: () => QueuedSendSnapshot[]
  /** Returns the current queued send count. */
  getPendingQueuedSendCount: () => number
  /** Reads the writable sending flag. */
  getSending: () => boolean
  /** Updates the writable sending flag and notifies facade mirrors. */
  setSending: (next: boolean) => void
  /** Hook registry preserved from the previous stage-ui store API. */
  hooks: ReturnType<typeof createChatHooks>
}

function defaultCreateId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

/** Releases the request owner on abort even when an external provider does not settle. Late provider output remains signal-guarded. */
async function waitForProvider<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  const cancelled = Promise.withResolvers<never>()
  const abort = () => cancelled.reject(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  if (signal.aborted)
    abort()
  try {
    return await Promise.race([work, cancelled.promise])
  }
  finally {
    signal.removeEventListener('abort', abort)
  }
}

/**
 * Creates the core chat orchestrator runtime used behind UI facades.
 *
 * Use when:
 * - A platform wants AIRI chat send orchestration without Vue/Pinia coupling.
 * - Session, context, foreground stream, and LLM integrations are provided as adapters.
 *
 * Expects:
 * - Session messages are returned in chronological order.
 * - `foregroundStream.patch` replaces the visible streaming assistant message.
 *
 * Returns:
 * - A runtime with send queue APIs, hook registry, writable sending state, and queue snapshots.
 */
export function createChatOrchestratorRuntime(deps: ChatOrchestratorRuntimeDeps): ChatOrchestratorRuntime {
  // A queued send owns one controller until performSend settles. Session reset
  // aborts that transport as well as rejecting queued work for the same session.
  const activeSends = new Map<string, {
    controller: AbortController
    turnId?: string
    message?: StreamingAssistantMessage
  }>()
  const sendQueues = new Map<string, ReturnType<typeof createQueue<QueuedSend>>>()
  // Runtime-only cuts belong to sessions. A stable start permits prefix cache reuse between trims.
  // Changed limits, session generations, or removed anchors invalidate the cut. Session cancellation releases it.
  const historyCuts = new Map<string, { limit: number, generation: number, start: ChatHistoryItem }>()
  const hooks = createChatHooks()
  const now = deps.now ?? (() => Date.now())
  const monotonicNow = deps.monotonicNow ?? (() => globalThis.performance?.now?.() ?? Date.now())
  const createId = deps.createId ?? defaultCreateId
  const unwrapMessage = deps.unwrapMessage ?? (<T>(message: T) => message)

  let sending = false
  let activeSendSessionId: string | undefined
  let activeStreamingMessage: StreamingAssistantMessage | undefined
  let pendingQueuedSends: QueuedSend[] = []

  function emitStateChange() {
    deps.onStateChange?.({
      activeTurns: [...activeSends].flatMap(([sessionId, active]) => active.turnId && active.message
        ? [{ sessionId, turnId: active.turnId, message: active.message }]
        : []),
      sending,
      activeSendSessionId,
      activeStreamingMessage,
      pendingQueuedSendCount: pendingQueuedSends.length,
    })
  }

  function setSending(next: boolean) {
    const nextActiveSendSessionId = next
      ? activeSendSessionId ?? deps.getActiveSessionId()
      : undefined
    if (sending === next && activeSendSessionId === nextActiveSendSessionId)
      return
    sending = next
    activeSendSessionId = nextActiveSendSessionId
    if (!next)
      activeStreamingMessage = undefined
    emitStateChange()
  }

  function isForegroundSession(sessionId: string) {
    return sessionId === deps.getActiveSessionId()
  }

  function beginStream(sessionId: string, message: StreamingAssistantMessage) {
    const active = activeSends.get(sessionId)
    if (!active)
      return
    active.message = cloneStreamingMessage(message)
    sending = true
    activeSendSessionId = sessionId
    activeStreamingMessage = cloneStreamingMessage(message)
    emitStateChange()

    if (isForegroundSession(sessionId))
      deps.foregroundStream.patch(cloneStreamingMessage(message))
  }

  /** Marks a send active without publishing its assistant message, while an unprompted turn is undecided. */
  function holdStream(sessionId: string) {
    sending = true
    activeSendSessionId = sessionId
    activeStreamingMessage = undefined
    emitStateChange()
  }

  function updateStream(sessionId: string, message: StreamingAssistantMessage) {
    const active = activeSends.get(sessionId)
    if (!active)
      return
    active.message = cloneStreamingMessage(message)
    if (sessionId === activeSendSessionId) {
      activeStreamingMessage = active.message
    }
    emitStateChange()

    if (isForegroundSession(sessionId))
      deps.foregroundStream.patch(cloneStreamingMessage(message))
  }

  function resetForegroundStream(sessionId: string) {
    if (isForegroundSession(sessionId))
      deps.foregroundStream.reset()
  }

  function ingestRuntimeContexts(sessionId: string) {
    for (const provider of deps.runtimeContextProviders ?? []) {
      const contextMessage = provider(sessionId)
      if (contextMessage)
        deps.context.ingest(contextMessage)
    }
  }

  function getStablePromptTimestamp(message: ChatHistoryItem, fallbackCreatedAt: number) {
    if (typeof message.createdAt === 'number')
      return message.createdAt

    message.createdAt = fallbackCreatedAt
    return fallbackCreatedAt
  }

  async function buildContext(history: ChatHistoryItem[], declineMarker: string, background: boolean | undefined, scope?: ChatOrchestratorSendOptions['contextScope']): Promise<Conversation> {
    const nowTs = now()
    const messagesById = new Map(history.flatMap(message => message.id ? [[message.id, message] as const] : []))
    // A reply joins the context as the turn that the model generated, so it holds nothing that happened on its cards
    // later. Each message of the owner carries what the changed cards showed when it was stored.
    const turns = await Promise.all(history.map(async (message, historyIndex): Promise<Turn[]> => {
      if (message.role === 'assistant' && message.wordless)
        return chatMessagesToTurns([{ ...unwrapMessage(message), content: renderWordlessCueText(message.wordless, declineMarker) }], message.id ?? `history-${historyIndex}`)
      if (message.role === 'assistant' && message.generationTranscript) {
        // The model receives its earlier replies with the cues the runtime accepted, in canonical form, so it does
        // not copy its own malformed markers. Only this copy changes. The stored transcript stays what the model
        // wrote, and the chat bubble and exports read the stored message.
        const turn = structuredClone(unwrapMessage(message.generationTranscript))
        await canonicalizeTurnCues(turn, deps.stage.recoverCueNames)
        return [turn]
      }
      const noticePrefix = message.role === 'user' && message.notice ? `[Notice from ${message.notice.source}, not a message from the owner.]\n` : ''
      // Only a message that a card sent for the owner's press gets this line. A report already says that it is a notice,
      // and nobody pressed the message that starts a background task.
      const cardPrefix = message.role === 'user' && message.sentByCard && !message.notice && !background ? `[The owner pressed a button of ${message.sentByCard.source}, and the card sent this text. The card wrote it, not the owner.]\n` : ''
      // A conversation can show more than one card of a kind, so each line names its part, as the card event tool takes it.
      const partsPrefix = !scope && message.role === 'user' && message.cards?.length ? `[Cards of your replies changed since the last message. Each card shows now:\n${message.cards.map(card => `- ${card.kind} (part ${card.id}): ${card.text}`).join('\n')}]\n` : ''
      const source = message.role === 'user'
        ? prependTextToContent(unwrapMessage(message), `${formatTimePrefix(getStablePromptTimestamp(message, nowTs))}${noticePrefix}${cardPrefix}${partsPrefix}${formatReplyPromptPrefix(message.replyToMessageId, messagesById, scope?.exactReplyKeys)}`)
        : unwrapMessage(message)
      const messageTurns = chatMessagesToTurns(source.role === 'assistant' && source.providerTranscript?.length ? source.providerTranscript : [source], message.id ?? `history-${historyIndex}`)
      const notice = message.role === 'user' ? message.notice : undefined
      const noticeTurn = notice ? messageTurns.find(turn => turn.type === 'user') : undefined
      if (notice && noticeTurn?.type === 'user')
        noticeTurn.notice = { ...notice }
      // An invocation joins its message as the owner's own instruction. A decision that a message of an earlier version
      // stored has no recipe id: its text names the judgment tool in the form of that version, and an answer to it cannot
      // be checked, so the request leaves it out, and the model reads the words of the owner alone.
      const invoked = message.role === 'user' ? invocationsOf(message).filter(entry => entry.kind !== 'decision' || entry.recipeId) : []
      if (invoked.length) {
        const userTurn = messageTurns.find(turn => turn.type === 'user')
        if (userTurn?.type === 'user')
          userTurn.content.push(...invoked.map(entry => ({ type: 'text' as const, text: `\n\n[The owner used the recipe "${entry.name}". Follow its steps in this reply and in later replies while they fit.]\n${[entry.instructions, 'reference' in entry ? entry.reference : undefined].filter(Boolean).join('\n\n')}` })))
      }
      return messageTurns
    }))
    return { turns: turns.flat() }
  }

  function trimConversationHistory(sessionId: string, generation: number, history: ChatHistoryItem[], contextWindow: number | undefined) {
    if (contextWindow === undefined || !Number.isInteger(contextWindow) || contextWindow < 0) {
      historyCuts.delete(sessionId)
      return history
    }

    const systemMessages = history.filter(message => message.role === 'system')
    if (contextWindow === 0) {
      historyCuts.delete(sessionId)
      const currentInput = history.findLast(message => message.role === 'user')
      return currentInput ? [...systemMessages, currentInput] : systemMessages
    }

    const previous = historyCuts.get(sessionId)
    const anchor = previous?.limit === contextWindow && previous.generation === generation ? previous.start : undefined
    const turnStarts: number[] = []
    let userStart: number | undefined
    let reachedAnchor = false

    // Scan newest turns only, up to the cached boundary or one turn beyond the limit.
    // Deletions can join role groups across that boundary, so finish the whole user group before stopping.
    for (let index = history.length - 1; index >= 0; index--) {
      const message = history[index]!
      if (message.role === 'user') {
        userStart = index
        if (anchor && (anchor.id ? message.id === anchor.id : message === anchor))
          reachedAnchor = true
      }
      else if ((message.role === 'assistant' || message.role === 'tool') && userStart !== undefined) {
        turnStarts.push(userStart)
        userStart = undefined
        if (reachedAnchor || turnStarts.length > contextWindow)
          break
      }
    }
    if (userStart !== undefined)
      turnStarts.push(userStart)

    // Round up to keep small windows full. Only complete turns leave the retained prefix.
    const retainedTurns = Math.ceil(contextWindow * 0.9)
    const start = turnStarts.length > contextWindow
      ? turnStarts[retainedTurns - 1]!
      : turnStarts.at(-1) ?? history.length
    const nextAnchor = history[start]
    if (nextAnchor)
      historyCuts.set(sessionId, { limit: contextWindow, generation, start: nextAnchor })
    else
      historyCuts.delete(sessionId)
    return [...systemMessages, ...history.slice(start).filter(message => message.role !== 'system')]
  }

  async function performSend(
    sendingMessage: string,
    options: ChatOrchestratorSendOptions,
    generation: number,
    sessionId: string,
    abortSignal: AbortSignal,
    activeProvider: string,
    accepted: QueuedSend['accepted'],
    storedNotice?: StoredNoticeTarget,
  ) {
    if (!sendingMessage && !options.attachments?.length)
      return

    // An unprompted turn is undecided ('holding') until its first visible speech. Until then it commits nothing,
    // publishes no assistant message, and buffers special hooks. It then becomes 'spoken' or 'declined'.
    const unprompted = options.origin === 'unprompted'
    // The decline marker is control data on every origin. It declines an unprompted turn and answers a user turn
    // without words, and it is never forwarded to hooks or stored.
    const declineMarkerText = (options.declineMarker ?? deps.stage.declineMarker).trim()
    const declineMarker = normalizeMarker(declineMarkerText)
    const declineMarkerPattern = createDeclineMarkerPattern(declineMarker)
    const withoutDeclineMarkers = (text: string) => text.replace(declineMarkerPattern, '')

    const scope = options.contextScope
    scope?.assertCurrent()
    const selectHistory = () => {
      const messages = deps.session.getSessionMessages(sessionId)
      return scope ? scope.selectHistory(messages) : messages
    }
    const existingSessionMessages = selectHistory()
    const committedNotice = storedNotice ? readStoredNotice(storedNotice) : undefined
    let replyToMessageId = resolveReplyTargetId(options.replyToMessageId, existingSessionMessages, scope?.exactReplyKeys)
    // An unprompted turn recounts both values from committed history when it is decided as spoken.
    const historyThroughTrigger = committedNotice
      ? existingSessionMessages.slice(0, existingSessionMessages.findIndex(message => message.id === committedNotice.id) + 1)
      : existingSessionMessages
    let turnIndex = historyThroughTrigger.filter(message => message.role === 'user').length + (committedNotice ? 0 : 1)

    // Activation measures whether a conversation reaches its first assistant
    // response. Later turns still emit message and latency telemetry, but they
    // must not inflate the one-time activation milestones.
    let isActivationAttempt = !unprompted && !existingSessionMessages.some(message => message.role === 'assistant' && !message.interrupted)

    // Datetime is no longer injected through the side-channel context store.
    // Message assembly prefixes each message with `[YYYY-MM-DD HH:MM]`
    // (`messages/datetime-prefix.ts`); the system prompt carries no date, so
    // its prefix stays cacheable.
    if (!scope)
      ingestRuntimeContexts(sessionId)

    const sendingCreatedAt = committedNotice?.createdAt ?? now()

    // TODO: Expire or prune stale runtime contexts from disconnected services before composing.
    // Allocate the three per-round ids in their historical order so callers
    // with deterministic id factories keep the same durable message ids.
    const streamContextMessageId = createId()
    const assistantMessageId = createId()
    const roundId = options.messageId ?? createId()
    const streamingMessageContext: ChatStreamEventContext = {
      sessionId,
      turnId: roundId,
      assistantMessageId,
      message: {
        role: 'user',
        content: sendingMessage,
        createdAt: sendingCreatedAt,
        id: streamContextMessageId,
        ...(replyToMessageId ? { replyToMessageId } : {}),
        ...(unprompted ? { origin: 'unprompted' as const, ...(options.trigger ? { trigger: options.trigger } : {}) } : {}),
        // The hooks learn who wrote the text, as the stored message says it. The desktop Host asks for each action of a
        // turn that a card started. A notice reply waits for the reply that the owner hears.
        ...(options.notice ? { notice: { source: options.notice.source } } : {}),
        ...(options.sentByCard ? { sentByCard: { ...options.sentByCard } } : {}),
      },
      contexts: scope ? {} : deps.context.snapshot(sessionId),
      composedMessage: [],
      input: options.input,
      ...(unprompted ? { origin: 'unprompted' as const } : {}),
      // The owner hears the reply unless it answers a scene or runs in the background.
      speaks: !options.background && !options.scene,
    }
    deps.onLifecycle?.({
      phase: 'before-compose',
      channel: 'chat',
      sessionId,
      textPreview: sendingMessage,
      details: {
        contexts: streamingMessageContext.contexts,
      },
    })

    const isStaleGeneration = () => deps.session.getSessionGeneration(sessionId) !== generation
    const shouldAbort = () => isStaleGeneration() || abortSignal.aborted
    if (shouldAbort())
      return

    const buildingMessage: StreamingAssistantMessage = {
      role: 'assistant',
      content: '',
      slices: [],
      tool_results: [],
      createdAt: now(),
      id: assistantMessageId,
      ...(options.notice ? { proactive: { turnId: roundId, source: options.notice.source } } : {}),
      ...(options.sentByCard ? { sentByCard: { ...options.sentByCard } } : {}),
    }
    // A failed store must not replace the error or the abort that interrupted the turn.
    const storeInterruptedAssistant = async () => {
      const message = { ...cloneStreamingMessage(buildingMessage), id: assistantMessageId, interrupted: true as const, completedAt: now() }
      try {
        await deps.session.commitAssistantMessage(sessionId, message, roundId)
        if (scope)
          await scope.record(message)
      }
      catch (error) {
        console.error('Failed to store an interrupted assistant message:', error)
      }
    }
    // Received calls and the content of finished content calls stay here until their slices join the reply. Interrupted
    // turns preserve them without waiting for token hooks.
    const pendingSlices = new Set<ChatSlicesToolCall | ChatSlicesToolContent>()
    // Calls of content tools wait here for their results, which become content of the reply.
    const contentCalls = new Map<string, { content: ToolContent, args: string, flushed: Promise<unknown> }>()
    // Content calls from their start until their result or error. Text in this time was written before the call.
    const openContentCalls = new Set<string>()
    // The calls of other tools that the model started, by id, until their slices join the reply.
    const startedCalls = new Map<string, string>()

    function markStartedCalls() {
      if (startedCalls.size)
        buildingMessage.pendingCalls = [...startedCalls.values()]
      else
        delete buildingMessage.pendingCalls
    }

    function preservePendingSlices() {
      buildingMessage.slices.push(...pendingSlices)
      pendingSlices.clear()
    }

    activeSends.get(sessionId)!.turnId = roundId
    // An undecided unprompted turn still owns `sending`, so hosts do not start another turn while the model decides.
    if (unprompted)
      holdStream(sessionId)
    else
      beginStream(sessionId, buildingMessage)
    const inputMode: ChatInputMode = options.inputMode
      ?? ((options.input?.type === 'input:voice' || options.input?.type === 'input:text:voice') ? 'voice_plugin' : 'text_input')
    const hasVoice = inputMode !== 'text_input'
    const sendSource = hasVoice ? 'voice' : 'text'
    // The user message is the durable start of a round, so its ID also serves
    // as the correlation key for every telemetry milestone emitted by it.
    const correlation: ChatRoundCorrelation = {
      conversationId: sessionId,
      roundId,
      turnIndex,
    }
    // Round start telemetry belongs to a turn that will be answered. An unprompted turn reports it when spoken.
    let roundStarted = false
    const startRound = () => {
      roundStarted = true
      deps.onTrackFirstMessage?.()
      if (isActivationAttempt) {
        deps.onChatActivationStarted?.({
          ...correlation,
          source: sendSource,
          model: options.model,
          provider: activeProvider,
        })
      }
      deps.onMessageSendStarted?.({
        ...correlation,
        source: sendSource,
        model: options.model,
      })
    }
    if (!unprompted)
      startRound()
    const roundStartedAt = monotonicNow()
    let assistantStored = false
    let generationCompleted = false
    let failed = false
    // Callbacks change the state between awaits, so the declared union must not narrow to the initial value.
    let turnState = (unprompted ? 'holding' : 'spoken') as 'holding' | 'spoken' | 'declined'
    // An unprompted turn keeps partial output only after its trigger is committed. User turns keep it as before.
    let userTurnCommitted = !unprompted
    // Set when the trigger of an unprompted turn already exists in history. The turn then produces no reply.
    let abandoned = false
    // Persistence failure during the stream. It ends the provider stream as a stream error.
    let streamFailure: { error: unknown } | undefined
    const outputClosed = () => abandoned || !!streamFailure || turnState === 'declined'
    const heldSpecials: string[] = []
    // A decided unprompted turn needs no more provider output, so the runtime stops its request. The stop is the
    // decided outcome. It is kept apart from `abortSignal`, which means cancellation.
    const providerStop = new AbortController()
    const providerSignal = unprompted ? AbortSignal.any([abortSignal, providerStop.signal]) : abortSignal
    const stopProvider = () => providerStop.abort(new Error('Unprompted turn was decided without speech'))
    const publishStream = () => {
      if (turnState === 'spoken')
        updateStream(sessionId, buildingMessage)
    }
    const declineTurn = () => {
      turnState = 'declined'
      heldSpecials.length = 0
      accepted.resolve({ sessionId, messageId: roundId })
    }

    try {
      await hooks.emitBeforeMessageComposedHooks(sendingMessage, streamingMessageContext)

      const contentParts: CommonContentPart[] = [{ type: 'text', text: sendingMessage }]

      if (options.attachments) {
        for (const attachment of options.attachments) {
          if (attachment.type === 'audio') {
            contentParts.push({ type: 'input_audio', input_audio: { data: attachment.url ?? attachment.data, format: attachment.mimeType === 'audio/wav' ? 'wav' : 'mp3' } })
          }
          if (attachment.type === 'image') {
            contentParts.push({
              type: 'image_url',
              image_url: {
                url: attachment.url ?? `data:${attachment.mimeType};base64,${attachment.data}`,
              },
            })
          }
        }
      }

      const finalContent = contentParts.length > 1 ? contentParts : sendingMessage
      // Transcripts follow audio part order, which is the cache key that text-only projection reads.
      const audioTranscripts = options.attachments?.filter(attachment => attachment.type === 'audio').map(attachment => attachment.transcript ?? '')
      if (!streamingMessageContext.input) {
        streamingMessageContext.input = {
          type: 'input:text',
          data: {
            text: sendingMessage,
          },
        }
      }

      if (shouldAbort())
        return

      replyToMessageId = resolveReplyTargetId(
        options.replyToMessageId,
        selectHistory(),
        scope?.exactReplyKeys,
      )
      scope?.assertCurrent()
      if (replyToMessageId)
        streamingMessageContext.message.replyToMessageId = replyToMessageId
      else
        delete streamingMessageContext.message.replyToMessageId

      // Card state belongs to the whole session. Do not copy it into a task's owner turn.
      const cards = scope ? undefined : changedCardsOf(deps.session.getSessionMessages(sessionId))
      // A notice is stored with its source, so later requests still know it, and none read it as owner speech.
      const userMessage = {
        role: 'user' as const,
        content: finalContent,
        createdAt: sendingCreatedAt,
        id: roundId,
        ...(replyToMessageId ? { replyToMessageId } : {}),
        ...(options.toolReferences?.length && !unprompted ? { tools: options.toolReferences } : {}),
        ...(options.invoked?.length ? { invoked: options.invoked.map(entry => ({ ...entry })) } : {}),
        ...(options.commandRecipeId ? { commandRecipeId: options.commandRecipeId } : {}),
        ...(audioTranscripts?.some(Boolean) ? { audioTranscripts } : {}),
        ...(unprompted ? { origin: 'unprompted' as const, ...(options.trigger ? { trigger: options.trigger } : {}) } : {}),
        ...(options.notice ? { notice: { source: options.notice.source } } : {}),
        ...(options.sentByCard ? { sentByCard: { ...options.sentByCard } } : {}),
        ...(cards?.length ? { cards } : {}),
      }

      const announceUserTurn = () => {
        // Cloud sync v1: only the raw text part round-trips; image attachments
        // and other non-text parts stay local. A notice is not owner text, so it stays local too.
        if (!options.notice) {
          deps.onUserMessageAppended?.({
            sessionId,
            message: userMessage,
            messageText: sendingMessage,
            source: sendSource,
            model: options.model,
            provider: activeProvider,
            roundId,
            turnIndex,
          })
        }

        const sessionMessages = selectHistory()
        deps.onUserTurnReady?.({
          sessionId,
          messageText: sendingMessage,
          sessionMessages,
        })
        return sessionMessages
      }

      let sessionMessagesForSend: ChatHistoryItem[]
      if (unprompted) {
        // The provider receives the uncommitted trigger as the trailing user turn, so runtime contexts attach to it.
        sessionMessagesForSend = [...deps.session.getSessionMessages(sessionId), userMessage]
      }
      else if (storedNotice) {
        // Recheck after asynchronous preparation. Later history is not the trigger of this execution.
        readStoredNotice(storedNotice)
        accepted.resolve({ sessionId, messageId: storedNotice.messageId })
        const messages = deps.session.getSessionMessages(sessionId)
        sessionMessagesForSend = messages.slice(0, messages.findIndex(message => message.id === storedNotice.messageId) + 1)
      }
      else {
        const receipt = await deps.session.commitUserMessage(sessionId, userMessage)
        if (scope && receipt.status === 'inserted')
          await scope.record(userMessage)
        accepted.resolve({ sessionId, messageId: receipt.messageId })
        if (receipt.status === 'existing' || shouldAbort()) {
          resetForegroundStream(sessionId)
          return
        }

        sessionMessagesForSend = announceUserTurn()
      }

      /**
       * Decides an unprompted turn as spoken at its first visible speech. Commits the trigger, then runs the round
       * start that a user turn runs before generation. Returns false when the turn output must be dropped.
       */
      const commitUnpromptedTurn = async () => {
        // Count from history committed before the trigger, as a user turn counts before its own commit.
        const committedMessages = deps.session.getSessionMessages(sessionId)
        const decidedTurnIndex = committedMessages.filter(message => message.role === 'user').length + 1
        const decidedActivationAttempt = !committedMessages.some(message => message.role === 'assistant' && !message.interrupted)

        let receipt: Awaited<ReturnType<ChatOrchestratorSessionPort['commitUserMessage']>>
        try {
          receipt = await deps.session.commitUserMessage(sessionId, userMessage)
        }
        catch (error) {
          streamFailure = { error }
          return false
        }
        accepted.resolve({ sessionId, messageId: receipt.messageId })
        if (receipt.status === 'existing') {
          abandoned = true
          stopProvider()
          return false
        }
        userTurnCommitted = true
        if (shouldAbort())
          return false

        turnIndex = decidedTurnIndex
        correlation.turnIndex = decidedTurnIndex
        isActivationAttempt = decidedActivationAttempt
        turnState = 'spoken'
        beginStream(sessionId, buildingMessage)
        startRound()
        sessionMessagesForSend = announceUserTurn()
        return true
      }

      const categorizer = createStreamingCategorizer(activeProvider)
      let streamPosition = 0
      // ACT markers accepted for this turn, recovered ones included. The parser counts recoveries itself.
      let actCount = 0
      // Near-miss cues stripped from speech without being performed. The parser counts them as recovered.
      let strippedCueCount = 0
      let pendingSpeechWhitespace = ''
      let speechStarted = false
      // Set when the decline marker of a user turn arrives in visible speech before any spoken text.
      let silentSeen = false
      // One entry per ACT, in order. A wordless reply stores them.
      const wordlessCues: ChatWordlessCue[] = []
      // An accepted break waits for the next visible text. A break before it merges into it, and a trailing one is dropped.
      let pendingBreak: { special: string, seconds: number } | undefined
      let breaks = 0
      let breaksIgnored = 0
      // A break over the limit splits nothing, but the texts on both sides of it must stay apart.
      let separateAfterIgnoredBreak = false
      const stickers = options.stickers
      let stickerEmitted = false

      // Visible speech, in stream order: it decides a held unprompted turn, then is stored, published, and spoken.
      const appendSpeech = async (speech: string) => {
        let speechOnly = speech
        if (speechOnly) {
          if (!speechStarted) {
            // Leading whitespace belongs to speech only after visible text arrives.
            pendingSpeechWhitespace += speechOnly
            if (!pendingSpeechWhitespace.trim())
              return
            speechOnly = pendingSpeechWhitespace
            pendingSpeechWhitespace = ''
            speechStarted = true
          }

          // Visible speech decides an unprompted turn. Held specials are emitted in order before this literal.
          if (turnState === 'holding') {
            if (!await commitUnpromptedTurn())
              return
            for (const special of heldSpecials.splice(0)) {
              await hooks.emitTokenSpecialHooks(special, streamingMessageContext)
              if (shouldAbort())
                return
            }
          }

          if (pendingBreak) {
            // Whitespace between a break and the next text belongs to neither bubble.
            if (!speechOnly.trim())
              return
            speechOnly = speechOnly.trimStart()
            const accepted = pendingBreak
            pendingBreak = undefined
            breaks++
            await hooks.emitTokenSpecialHooks(accepted.special, streamingMessageContext)
            if (shouldAbort())
              return
            buildingMessage.slices.push({ type: 'break', seconds: accepted.seconds })
            buildingMessage.content += '\n\n'
          }
          else if (separateAfterIgnoredBreak) {
            separateAfterIgnoredBreak = false
            const previous = buildingMessage.slices.at(-1)
            if (previous?.type === 'text' && !/\s$/.test(previous.text) && !/^\s/.test(speechOnly))
              speechOnly = ` ${speechOnly}`
          }

          buildingMessage.content += speechOnly

          await hooks.emitTokenLiteralHooks(speechOnly, streamingMessageContext)
          if (shouldAbort())
            return

          // Text after every content call has its result means that the model writes on instead of trying again. Text
          // before a call can arrive late, when the call flushes it, so it does not count.
          if (openContentCalls.size === 0 && speechOnly.trim())
            delete buildingMessage.pendingContent
          const lastSlice = buildingMessage.slices.at(-1)
          if (lastSlice?.type === 'text') {
            lastSlice.text += speechOnly
          }
          else {
            buildingMessage.slices.push({
              type: 'text',
              text: speechOnly,
            })
          }
          publishStream()
        }
      }

      const parser = useLlmmarkerParser({
        onLiteral: async (literal) => {
          if (shouldAbort() || outputClosed())
            return

          categorizer.consume(literal)

          const speechOnly = categorizer.filterToSpeech(literal, streamPosition)
          streamPosition += literal.length
          await appendSpeech(speechOnly)
        },
        onSpecial: async (special, recovery) => {
          if (shouldAbort() || outputClosed())
            return

          // A recovered near-miss cue inside reasoning stays reasoning text. Rejecting it makes the parser pass
          // the original text to onLiteral. Native markers in reasoning keep their existing handling below.
          if (recovery && !categorizer.filterToSpeech(recovery.raw, streamPosition))
            return false
          // A bracketed near-miss whose body is no valid ACT or DELAY payload is prose, such as "[Act 2]". It stays spoken.
          // A marker-shaped one, such as `[ACT {"emotion":"happy",}]`, is never prose. Accepting it unperformed strips it.
          if (recovery && !acceptsRecoveredCue(special, recovery.raw)) {
            if (!stripsRecoveredCue(special, recovery.raw))
              return false
            strippedCueCount++
            return
          }

          // A `<` held before a visible marker opens no tag, so it is text that belongs before the marker.
          if (categorizer.filterToSpeech(special, streamPosition)) {
            await appendSpeech(categorizer.flush())
            if (shouldAbort() || outputClosed())
              return
          }

          if (normalizeMarker(special) === declineMarker) {
            // Only a marker in visible speech before the first spoken text counts. Reasoning can mention it.
            // The marker is control data: it is never forwarded to hooks or stored.
            if (unprompted) {
              if (turnState === 'holding' && categorizer.filterToSpeech(special, streamPosition)) {
                declineTurn()
                stopProvider()
              }
            }
            else if (!speechStarted && categorizer.filterToSpeech(special, streamPosition)) {
              silentSeen = true
            }
            return
          }

          if (/^<\|STICKER\b/.test(special)) {
            // Text-based reasoning can contain markers too. Only visible speech can select an image.
            if (!categorizer.filterToSpeech(special, streamPosition))
              return
            const id = /^<\|STICKER ([a-z0-9-]+)\|>$/.exec(special)?.[1]
            if (!stickerEmitted && id && stickers?.some(sticker => sticker.id === id)) {
              buildingMessage.slices.push({ type: 'sticker', stickerId: id })
              stickerEmitted = true
              publishStream()
            }
            // Sticker markers are UI data, including invalid IDs. Speech and plugins must not execute them.
            return
          }

          // A malformed BREAK is no break. It stays an ordinary special, which the stage rejects.
          const breakToken = breakParser.match(special) && categorizer.filterToSpeech(special, streamPosition)
            ? breakParser.parse(special)
            : undefined
          if (breakToken) {
            // Adjacent breaks are one pause, as long as the longer one.
            if (pendingBreak) {
              if (breakToken.seconds > pendingBreak.seconds)
                pendingBreak = { special, seconds: breakToken.seconds }
              return
            }
            if (!buildingMessage.slices.some(slice => slice.type === 'text') || breaks >= REPLY_BREAK_LIMIT) {
              breaksIgnored++
              separateAfterIgnoredBreak = true
              return
            }
            pendingBreak = { special, seconds: breakToken.seconds }
            return
          }

          if (/^<\|ACT\b/.test(special)) {
            actCount++
            wordlessCues.push(wordlessCueFrom(special))
          }

          if (turnState === 'holding') {
            heldSpecials.push(special)
            return
          }

          await hooks.emitTokenSpecialHooks(special, streamingMessageContext)
        },
        onEnd: async (fullText) => {
          if (shouldAbort() || outputClosed())
            return

          // A `<` that ended the reply was held in case the next chunk made it a tag. No chunk did, so it is text.
          await appendSpeech(categorizer.flush())
          if (shouldAbort() || outputClosed())
            return

          // Strip only sticker markers and the decline marker, including the escaped form accepted by the parser.
          const speechText = withoutDeclineMarkers(fullText.replace(/<(?:\||\{'\|'\})STICKER\b[\s\S]*?(?:(?:\||\{'\|'\})>|$)/g, ''))
          const finalCategorization = categorizeResponse(speechText, activeProvider)

          const reasoningContentField = buildingMessage.categorization?.reasoning?.trim()
          buildingMessage.categorization = {
            speech: finalCategorization.speech,
            reasoning: reasoningContentField || finalCategorization.reasoning,
          }
          publishStream()
        },
        // The parser keeps its own marker-safety tail. Emit each safe literal
        // chunk so slow providers update the chat before they reach 24 characters.
        minLiteralEmitLength: 1,
        // Models sometimes write [ACT ...] or <ACT ...>. Rewrite those into real cues instead of speaking them.
        recoverCueNames: deps.stage.recoverCueNames,
      })

      const setCueStats = () => {
        streamingMessageContext.cueStats = {
          act: actCount,
          recovered: parser.stats.recovered - strippedCueCount,
          rejected: strippedCueCount,
          origin: unprompted ? 'unprompted' : 'user',
          declined: turnState === 'declined',
          silent: !!buildingMessage.wordless && actCount === 0,
          wordless: !!buildingMessage.wordless && actCount > 0,
          breaks,
          breaksIgnored,
        }
      }

      const toolCallQueue = createQueue<ChatSlices>({
        handlers: [
          async (ctx) => {
            if (shouldAbort())
              return
            if (ctx.data.type === 'tool-call') {
              if (!pendingSlices.delete(ctx.data))
                return
              buildingMessage.slices.push(ctx.data)
              if (startedCalls.delete(ctx.data.toolCall.toolCallId))
                markStartedCalls()
              publishStream()
              return
            }

            if (ctx.data.type === 'tool-call-result') {
              const decisions = options.decisionsShownBy?.(ctx.data.id)
              buildingMessage.tool_results.push(decisions ? { ...ctx.data, decisions } : ctx.data)
              publishStream()
              return
            }

            if (isToolContentSlice(ctx.data)) {
              if (!pendingSlices.delete(ctx.data))
                return
              buildingMessage.slices.push(ctx.data)
              delete buildingMessage.pendingContent
              publishStream()
            }
          },
        ],
      })

      // Identity comes from the session's persona at request time. Without a host identity, the stored history keeps its own system message.
      const systemPrompt = deps.getSystemPrompt?.(sessionId, Boolean(scope))
      const identityless = deps.getSystemPrompt ? sessionMessagesForSend.filter(message => message.role !== 'system') : sessionMessagesForSend
      const history = scope ? identityless : trimConversationHistory(sessionId, generation, identityless, deps.getContextWindow?.(sessionId))
      options.readHistory?.(history)
      const context = await buildContext(
        history,
        declineMarkerText,
        options.background,
        scope,
      )
      if (shouldAbort())
        return
      // The stored notice ends the history. Only this request tells the model that it can stay quiet about it.
      if (options.notice) {
        const lastTurn = context.turns.at(-1)
        if (lastTurn?.type === 'user')
          lastTurn.content.push({ type: 'text', text: '\n[Speak about this notice only if it fits now, or stay quiet.]' })
      }
      if (systemPrompt?.trim())
        context.turns.unshift({ id: 'system-identity', type: 'system', authority: 'system', content: [{ type: 'text', text: systemPrompt }] })
      // The first request uses the step resolved here, so the display projection below carries the system prompt that
      // the provider receives. Each adapter puts a resolved prompt in place of the system message the same way.
      const resolveOwnerStep = options.resolveStep
      let firstStep = resolveOwnerStep ? await waitForProvider(resolveOwnerStep(), providerSignal) : undefined
      if (shouldAbort())
        return
      const promptReport = firstStep?.promptReport
      if (firstStep) {
        const systemTurn = context.turns.find(turn => turn.type === 'system' && turn.authority === 'system')
        if (systemTurn?.type === 'system')
          systemTurn.content = [{ type: 'text', text: firstStep.systemPrompt }]
        else if (firstStep.systemPrompt)
          context.turns.unshift({ id: 'system-resolved', type: 'system', authority: 'system', content: [{ type: 'text', text: firstStep.systemPrompt }] })
      }

      const contextsSnapshot = scope ? {} : deps.context.snapshot(sessionId)
      const entries = Object.entries(contextsSnapshot).flatMap(([source, messages]) => messages.map(message => ({ source, text: message.text })))
      if (entries.length) {
        const lastMessage = context.turns.at(-1)
        if (lastMessage?.type === 'user')
          lastMessage.content.push({ type: 'runtime-context', entries })
        deps.onLifecycle?.({ phase: 'prompt-context-built', channel: 'chat', sessionId, details: { contexts: contextsSnapshot } })
      }

      // Hooks, diagnostics, and the plugin bridge consume a display projection. It contains
      // no native continuation state and never becomes a provider request.
      streamingMessageContext.composedMessage = renderConversationPreview(context)
      deps.onPromptProjection?.({
        sessionId,
        message: sendingMessage,
        contexts: contextsSnapshot,
        composedMessage: streamingMessageContext.composedMessage,
        promptReport,
      })
      deps.onLifecycle?.({
        phase: 'after-compose',
        channel: 'chat',
        sessionId,
        textPreview: sendingMessage,
        details: { composedMessage: streamingMessageContext.composedMessage },
      })

      await hooks.emitAfterMessageComposedHooks(sendingMessage, streamingMessageContext)
      await hooks.emitBeforeSendHooks(sendingMessage, streamingMessageContext)

      let fullText = ''
      const headers = (options.providerConfig?.headers || {}) as Record<string, string>

      if (shouldAbort())
        return

      const modelCapabilities = options.readModelCapabilities && await waitForProvider(options.readModelCapabilities(), providerSignal)
      const llmRequestStartedAt = monotonicNow()
      let llmFirstTokenEmitted = false
      let generationUsage: LlmUsage = { source: 'unavailable' }
      let generatedTurn: AssistantTurn | undefined
      deps.onLlmRequestStarted?.({
        ...correlation,
        model: options.model,
        provider: activeProvider || 'unknown',
        hasVoice,
      })

      await waitForProvider(deps.llm.stream(options.model, options.chatProvider, context, {
        headers,
        ...(scope ? { contextDispatch: { scope: scope.id, routeTag: scope.routeTag, assertCurrent: scope.assertCurrent, onEffectPossible: scope.onEffectPossible } } : {}),
        providerId: activeProvider,
        onLocalToolStart: options.onLocalToolStart,
        readRequest: options.readRequest,
        // The first request reuses the step that the projection shows. Later requests read the owner's settings again.
        resolveStep: resolveOwnerStep
          ? async () => {
            const step = firstStep ?? await resolveOwnerStep()
            firstStep = undefined
            return step
          }
          : undefined,
        ...modelCapabilities,
        abortSignal: providerSignal,
        onGeneratedTurn: (turn) => { generatedTurn = structuredClone(turn) },
        requestCorrelation: {
          conversationId: correlation.conversationId,
          turnId: correlation.roundId,
          ...(options.sentByCard ? { sentByCard: { ...options.sentByCard } } : {}),
        },
        // An unprompted turn may only speak or decline, so it carries only the read-only `unpromptedTools`.
        // Tool effects would run before the turn is decided.
        tools: unprompted ? options.unpromptedTools : options.tools,
        origin: unprompted ? 'unprompted' : 'user',
        maxSteps: options.maxSteps,
        temperature: options.temperature,
        topP: options.topP,
        waitForTools: true,
        onUsage: (usage) => {
          if (shouldAbort() || providerSignal.aborted)
            return

          generationUsage = usage
          deps.onLlmGeneration?.({
            ...correlation,
            model: options.model,
            provider: activeProvider,
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            totalTokens: usage.totalTokens,
            usageSource: usage.source,
          })
        },
        onStreamEvent: async (event: StreamEvent) => {
          if (streamFailure)
            throw streamFailure.error
          if (shouldAbort() || providerSignal.aborted)
            return
          switch (event.type) {
            case 'search':
              buildingMessage.search = { id: event.id, status: event.status }
              publishStream()
              break
            case 'citations':
              buildingMessage.citations = [...(buildingMessage.citations ?? []), ...event.citations]
              publishStream()
              break
            case 'tool-call-start': {
              const content = deps.toolContents?.[event.toolName]
              if (content) {
                openContentCalls.add(event.toolCallId)
                buildingMessage.pendingContent = content.kind
              }
              else {
                startedCalls.set(event.toolCallId, event.toolName)
                markStartedCalls()
              }
              publishStream()
              break
            }
            case 'tool-call': {
              const content = deps.toolContents?.[event.toolName]
              if (content) {
                // The content joins when the result arrives, after the flush, so the text before the call stays in front of it.
                const flushed = parser.flush().catch(() => undefined)
                contentCalls.set(event.toolCallId, { content, args: event.args, flushed })
                openContentCalls.add(event.toolCallId)
                buildingMessage.pendingContent = content.kind
                publishStream()
                break
              }
              // The flush covers only preceding text. A call stays pending until its slice joins, including during interruption.
              const call: ChatSlicesToolCall = { type: 'tool-call', toolCall: event }
              pendingSlices.add(call)
              const enqueue = () => {
                if (pendingSlices.has(call))
                  toolCallQueue.enqueue(call)
              }
              void parser.flush().then(enqueue, enqueue)
              break
            }
            case 'tool-result': {
              const contentCall = contentCalls.get(event.toolCallId)
              if (contentCall) {
                contentCalls.delete(event.toolCallId)
                openContentCalls.delete(event.toolCallId)
                // The content joins after the flush, so the text before the call stays in front of it. Until then it is
                // pending, so an interrupted turn keeps it.
                const slices = contentCall.content.contentOf(contentCall.args, event.result)
                slices.forEach(slice => pendingSlices.add(slice))
                void contentCall.flushed.then(() => slices.forEach((slice) => {
                  if (pendingSlices.has(slice))
                    toolCallQueue.enqueue(slice)
                }))
                break
              }
              toolCallQueue.enqueue({
                type: 'tool-call-result',
                id: event.toolCallId,
                result: event.result,
              })

              break
            }
            case 'tool-error':
              // A failed content call adds nothing. The model reads the error and tries again or writes on.
              openContentCalls.delete(event.toolCallId)
              if (contentCalls.delete(event.toolCallId))
                break
              toolCallQueue.enqueue({
                type: 'tool-call-result',
                id: event.toolCallId,
                isError: true,
                result: event.result,
              })

              break
            case 'text-delta':
              if (!llmFirstTokenEmitted) {
                llmFirstTokenEmitted = true
                deps.onLlmFirstToken?.({
                  ...correlation,
                  model: options.model,
                  ttfbMs: Math.round(monotonicNow() - llmRequestStartedAt),
                })
              }
              fullText += event.text
              await parser.consume(event.text)
              break
            case 'reasoning-delta': {
              if (shouldAbort())
                return

              const { reasoning = '' } = buildingMessage.categorization ?? {}
              const nextReasoning = reasoning + event.text
              buildingMessage.categorization = {
                speech: typeof buildingMessage.content === 'string' ? buildingMessage.content : '',
                reasoning: nextReasoning,
              }
              const crossesBoundary
                = Math.floor(nextReasoning.length / REASONING_UI_FLUSH_CHUNK_SIZE)
                  > Math.floor(reasoning.length / REASONING_UI_FLUSH_CHUNK_SIZE)
              if (!reasoning || crossesBoundary)
                publishStream()
              break
            }
            case 'finish':
              break
            case 'step-limit':
              break
            case 'error':
              throw event.error ?? new Error('Stream error')
          }
        },
      }), providerSignal).catch((error: unknown) => {
        // The runtime stopped this request because the turn was decided. Only a cancellation or a failure is an error.
        if (!providerStop.signal.aborted || abortSignal.aborted)
          throw error
      })

      // Session generation is the lifecycle correlation key. Re-check it
      // after every awaited completion boundary so deleting a session while a
      // plugin hook runs cannot leak later hooks or success analytics.
      if (shouldAbort())
        return

      await parser.end()
      if (shouldAbort())
        return
      if (streamFailure)
        throw streamFailure.error
      if (abandoned) {
        // An earlier delivery committed this trigger. Like a retried user turn, it produces no reply.
        resetForegroundStream(sessionId)
        return
      }
      fullText = withoutDeclineMarkers(fullText)
      // A break that no text follows splits nothing.
      if (pendingBreak) {
        pendingBreak = undefined
        breaksIgnored++
      }

      // A reply that ends without visible speech declines an unprompted turn.
      if (turnState === 'holding')
        declineTurn()
      if (turnState === 'declined') {
        generationCompleted = true
        // Hosts close the empty speech response that they opened before composition.
        setCueStats()
        await hooks.emitStreamEndHooks(streamingMessageContext)
        if (shouldAbort())
          return
        deps.onTurnDeclined?.({ sessionId, turnId: roundId, trigger: options.trigger })
        resetForegroundStream(sessionId)
        return
      }

      generationCompleted = true
      // A user turn answered by the decline marker before any text is wordless with an ACT, and silent without one.
      // One assistant message keeps the user's message from looking ignored. Its transcript would carry the marker,
      // so providers receive its cue text instead. A task working set reads the transcript as its receipt, so it keeps it.
      if (!scope && !unprompted && silentSeen && !buildingMessage.slices.some(slice => slice.type === 'text'))
        buildingMessage.wordless = { cues: wordlessCues }
      else
        buildingMessage.generationTranscript = generatedTurn
      try {
        deps.onAssistantResponseRendered?.({
          ...correlation,
          model: options.model,
          latencyMs: Math.round(monotonicNow() - llmRequestStartedAt),
        })
      }
      catch (error) {
        console.error('Assistant response observer failed:', error)
      }

      // A notice lets the conversation stay quiet. Only rendered text, stickers, cards, choices, and tool calls count as a reply.
      const hasVisibleReply = buildingMessage.slices.some(slice => slice.type === 'sticker'
        || isToolContentSlice(slice)
        || slice.type === 'tool-call'
        || (slice.type === 'text' && Boolean(slice.text.trim())))
      const silent = Boolean(options.notice) && !hasVisibleReply
      if (!silent && !shouldAbort() && (buildingMessage.slices.length > 0 || generatedTurn?.rounds.length || buildingMessage.wordless)) {
        const finalAssistant = buildingMessage
        finalAssistant.completedAt = now()
        const stored = { ...finalAssistant, id: assistantMessageId }
        await deps.session.commitAssistantMessage(sessionId, stored, roundId)
        assistantStored = true
        if (scope)
          await scope.record(stored)
        deps.onAssistantMessageAppended?.({
          sessionId,
          roundId,
          message: finalAssistant,
          messageText: fullText,
        })
      }

      if (shouldAbort())
        return
      setCueStats()
      await hooks.emitStreamEndHooks(streamingMessageContext)
      if (shouldAbort())
        return
      await hooks.emitAssistantResponseEndHooks(fullText, streamingMessageContext)

      if (shouldAbort())
        return
      await hooks.emitAfterSendHooks(sendingMessage, streamingMessageContext)
      if (shouldAbort())
        return
      if (!silent)
        await hooks.emitAssistantMessageHooks({ ...buildingMessage }, fullText, streamingMessageContext)
      if (shouldAbort())
        return
      await hooks.emitChatTurnCompleteHooks({
        output: { ...buildingMessage },
        outputText: fullText,
        toolCalls: sessionMessagesForSend.filter(msg => msg.role === 'tool') as ToolMessage[],
      }, streamingMessageContext)

      if (shouldAbort())
        return
      deps.onAssistantTurnReady?.({
        sessionId,
        messageText: fullText,
        sessionMessages: sessionMessagesForSend,
      })

      resetForegroundStream(sessionId)
      const durationMs = Math.round(monotonicNow() - roundStartedAt)
      deps.onMessageRound?.({
        ...correlation,
        durationMs,
        hasVoice,
        inputMode,
        model: options.model,
        provider: activeProvider,
        inputTokens: generationUsage.inputTokens,
        outputTokens: generationUsage.outputTokens,
        totalTokens: generationUsage.totalTokens,
        usageSource: generationUsage.source,
      })
      if (isActivationAttempt) {
        deps.onChatActivationSucceeded?.({
          ...correlation,
          durationMs,
          source: sendSource,
          model: options.model,
          provider: activeProvider,
        })
      }
    }
    catch (error) {
      if (shouldAbort())
        return
      failed = true
      preservePendingSlices()

      if (!assistantStored && !generationCompleted && userTurnCommitted && hasAssistantOutput(buildingMessage)) {
        // Keep received output local, but do not run completion hooks or cloud
        // sync for an assistant turn that never reached a terminal event.
        await storeInterruptedAssistant()
      }
      resetForegroundStream(sessionId)

      console.error('Error sending message:', error)
      if (roundStarted) {
        deps.onMessageRoundFailed?.({
          ...correlation,
          source: sendSource,
          inputMode,
          model: options.model,
          provider: activeProvider,
          failureStage: 'llm_response',
          errorCode: 'llm_response_failed',
        })
      }
      if (isActivationAttempt) {
        deps.onChatActivationFailed?.({
          ...correlation,
          source: sendSource,
          model: options.model,
          provider: activeProvider,
          failureStage: 'llm_response',
          errorCode: 'llm_response_failed',
        })
      }
      throw error
    }
    finally {
      if (abortSignal.aborted && !isStaleGeneration())
        preservePendingSlices()
      // A late flush cannot enqueue calls or content after this turn ends, including when its session no longer exists.
      pendingSlices.clear()
      if (!assistantStored
        && !generationCompleted
        && userTurnCommitted
        && abortSignal.aborted
        && !isStaleGeneration()
        && hasAssistantOutput(buildingMessage)) {
        await storeInterruptedAssistant()
        resetForegroundStream(sessionId)
      }
      activeSends.delete(sessionId)
      sending = activeSends.size > 0
      if (activeSendSessionId === sessionId) {
        activeSendSessionId = activeSends.keys().next().value
        activeStreamingMessage = activeSendSessionId ? activeSends.get(activeSendSessionId)?.message : undefined
      }
      emitStateChange()
      deps.onSendSettled?.({ sessionId, turnId: roundId, status: shouldAbort() ? 'cancelled' : failed ? 'failed' : turnState === 'declined' ? 'declined' : 'finished' })
    }
  }

  /** Each session owns its FIFO. A blocked provider cannot prevent another session from starting. */
  function queueFor(sessionId: string) {
    const existing = sendQueues.get(sessionId)
    if (existing)
      return existing
    const sendQueue = createQueue<QueuedSend>({
      handlers: [
        async ({ data }) => {
          const { sendingMessage, options, generation, deferred, sessionId, cancelled, providerId, storedNotice } = data

          if (cancelled)
            return

          if (deps.session.getSessionGeneration(sessionId) !== generation) {
            const error = new Error('Chat session was reset before send could start')
            data.accepted.reject(error)
            deferred.reject(error)
            return
          }

          const controller = new AbortController()
          activeSends.set(sessionId, { controller })
          try {
            await performSend(sendingMessage, options, generation, sessionId, options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal, providerId, data.accepted, storedNotice)
            deferred.resolve()
          }
          catch (error) {
            data.accepted.reject(error)
            deferred.reject(error)
          }
          finally {
            data.accepted.reject(new Error('Chat request ended before persistence'))
            activeSends.delete(sessionId)
          }
        },
      ],
    })

    sendQueue.on('enqueue', (queuedSend) => {
      pendingQueuedSends.push(queuedSend)
      emitStateChange()
    })

    sendQueue.on('dequeue', (queuedSend) => {
      pendingQueuedSends = pendingQueuedSends.filter(item => item !== queuedSend)
      emitStateChange()
    })

    sendQueue.on('drain', () => {
      if (sendQueues.get(sessionId) === sendQueue)
        sendQueues.delete(sessionId)
    })
    sendQueues.set(sessionId, sendQueue)
    return sendQueue
  }

  function enqueueSend(
    sendingMessage: string,
    options: ChatOrchestratorSendOptions,
    targetSessionId?: string,
    storedNotice?: StoredNoticeTarget,
  ) {
    const sessionId = targetSessionId ?? deps.getActiveSessionId()
    const generation = storedNotice?.generation ?? deps.session.getSessionGeneration(sessionId)
    const accepted = Promise.withResolvers<{ sessionId: string, messageId: string }>()
    const deferred = Promise.withResolvers<void>()
    // Callers can await either boundary first. Failures remain visible on both original promises.
    void accepted.promise.catch(() => {})
    void deferred.promise.catch(() => {})
    queueFor(sessionId).enqueue({
      providerId: options.providerId ?? deps.getActiveProvider?.() ?? '',
      sendingMessage,
      options: {
        ...options,
        stickers: options.stickers?.map(({ id, description }) => ({ id, description })),
      },
      generation,
      sessionId,
      storedNotice,
      accepted,
      deferred,
    })
    return { accepted: accepted.promise, done: deferred.promise }
  }

  function submit(sendingMessage: string, options: ChatOrchestratorSendOptions, targetSessionId?: string) {
    return enqueueSend(sendingMessage, options, targetSessionId)
  }

  function readStoredNotice(target: StoredNoticeTarget) {
    const message = deps.session.getSessionMessages(target.sessionId).find(item => item.id === target.messageId)
    if (deps.session.getSessionGeneration(target.sessionId) !== target.generation
      || message?.role !== 'user' || message.notice?.source !== target.source || typeof message.content !== 'string') {
      throw new Error('Stored notice identity no longer matches its conversation')
    }
    return { ...message, content: message.content }
  }

  /** Answers an exact stored notice through the ordinary FIFO. The host owns announcement admission and deduplication. */
  function submitNotice(target: StoredNoticeTarget, options: Omit<ChatOrchestratorSendOptions, 'notice' | 'messageId' | 'origin' | 'sentByCard'>) {
    const message = readStoredNotice(target)
    return enqueueSend(message.content, {
      ...options,
      origin: 'user',
      messageId: target.messageId,
      notice: { source: target.source },
      // Only the stored notice knows whether a card wrote it, so no caller can drop that mark.
      sentByCard: message.sentByCard,
    }, target.sessionId, target)
  }

  function ingest(sendingMessage: string, options: ChatOrchestratorSendOptions, targetSessionId?: string) {
    return submit(sendingMessage, options, targetSessionId).done
  }

  function cancelPendingSends(sessionId?: string) {
    if (sessionId)
      historyCuts.delete(sessionId)
    else
      historyCuts.clear()

    for (const [activeSessionId, active] of activeSends) {
      if (!sessionId || sessionId === activeSessionId)
        active.controller.abort(new Error('Chat session send was cancelled'))
    }

    for (const queued of pendingQueuedSends) {
      if (sessionId && queued.sessionId !== sessionId)
        continue

      queued.cancelled = true
      const error = new Error('Chat session was reset before send could start')
      queued.accepted.reject(error)
      queued.deferred.reject(error)
    }

    pendingQueuedSends = sessionId
      ? pendingQueuedSends.filter(item => item.sessionId !== sessionId)
      : []
    emitStateChange()
  }

  function cancelTurn(turn: { sessionId: string, turnId: string }) {
    if (activeSends.get(turn.sessionId)?.turnId === turn.turnId)
      activeSends.get(turn.sessionId)?.controller.abort(new Error('Chat turn was cancelled'))
    for (const queued of pendingQueuedSends) {
      if (queued.sessionId !== turn.sessionId || queued.options.messageId !== turn.turnId)
        continue
      queued.cancelled = true
      const error = new Error('Chat turn was cancelled before it started')
      queued.accepted.reject(error)
      queued.deferred.reject(error)
    }
    pendingQueuedSends = pendingQueuedSends.filter(queued => !queued.cancelled)
    emitStateChange()
  }

  function getPendingQueuedSendSnapshot() {
    return pendingQueuedSends.map(queued => ({
      sessionId: queued.sessionId,
      generation: queued.generation,
      cancelled: !!queued.cancelled,
      messagePreview: queued.sendingMessage.slice(0, 120),
      hasAttachments: !!queued.options.attachments?.length,
      inputType: queued.options.input?.type,
    } satisfies QueuedSendSnapshot))
  }

  return {
    cancelTurn,
    submit,
    submitNotice,
    ingest,
    cancelPendingSends,
    getPendingQueuedSendSnapshot,
    getPendingQueuedSendCount: () => pendingQueuedSends.length,
    getSending: () => sending,
    setSending,
    hooks,
  }
}
