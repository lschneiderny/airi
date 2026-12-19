export type PriorityLevel = 'critical' | 'high' | 'normal' | 'low'

export interface PriorityResolver {
  resolve: (priority?: PriorityLevel | number) => number
}

export interface TextToken {
  type: 'literal' | 'special' | 'flush'
  value?: string
  turnId?: string
  streamId: string
  intentId: string
  sequence: number
  createdAt: number
}

export interface TextSegment {
  /** Zero-based sentence within this input stream; markers do not advance it. */
  sentenceIndex: number
  /** Only the first nonempty chunk of a sentence starts its playback timing slot. */
  sentenceStart: boolean
  turnId?: string
  streamId: string
  intentId: string
  segmentId: string
  /** Text to synthesize. Empty for a special without text and for a segment whose only text is display text. */
  text: string
  /** Text to display when it differs from `text`, for example with the ASCII faces that synthesis skips. */
  displayText?: string
  special: string | null
  reason: 'boost' | 'limit' | 'hard' | 'flush' | 'special'
  createdAt: number
}

export interface TtsRequest {
  sentenceIndex: number
  sentenceStart: boolean
  turnId?: string
  streamId: string
  intentId: string
  segmentId: string
  sequence: number
  text: string
  special: string | null
  /** Chunker boundary that produced this text. Tracing uses it to explain synthesis latency. */
  reason: TextSegment['reason']
  priority: number
  createdAt: number
}

export interface TtsResult<TAudio> {
  sentenceIndex: number
  sentenceStart: boolean
  turnId?: string
  streamId: string
  intentId: string
  segmentId: string
  sequence: number
  text: string
  special: string | null
  audio: TAudio
  createdAt: number
}

export interface PlaybackItem<TAudio> {
  sentenceIndex: number
  sentenceStart: boolean
  id: string
  turnId?: string
  streamId: string
  intentId: string
  segmentId: string
  sequence: number
  ownerId?: string
  priority: number
  /**
   * Display text of the clip: the segment's `displayText` when it has one, so it can keep faces the clip does not speak.
   * The first clip of an intent also carries the display text of face-only segments before it.
   */
  text: string
  special: string | null
  audio: TAudio
  /**
   * Silence, milliseconds, between the end of the clip before it and this clip's first sample: the BREAK and DELAY
   * pauses written between them. Absent means none.
   */
  pauseBeforeMs?: number
  createdAt: number
}

export interface PlaybackStartEvent<TAudio> {
  item: PlaybackItem<TAudio>
  startedAt: number
}

export interface PlaybackEndEvent<TAudio> {
  item: PlaybackItem<TAudio>
  endedAt: number
}

export interface PlaybackInterruptEvent<TAudio> {
  item: PlaybackItem<TAudio>
  reason: string
  interruptedAt: number
}

export interface PlaybackRejectEvent<TAudio> {
  item: PlaybackItem<TAudio>
  reason: string
  rejectedAt?: number
}

export type IntentBehavior = 'queue' | 'interrupt' | 'replace'

export interface IntentOptions {
  turnId?: string
  intentId?: string
  streamId?: string
  priority?: PriorityLevel | number
  ownerId?: string
  behavior?: IntentBehavior
}

export interface IntentHandle {
  turnId?: string
  intentId: string
  streamId: string
  priority: number
  ownerId?: string
  writeLiteral: (text: string) => void
  writeSpecial: (special: string) => void
  writeFlush: () => void
  end: () => void
  cancel: (reason?: string) => void
  stream: ReadableStream<TextToken>
}

export interface SpeechPipelineEvents<TAudio> {
  onSegment: (segment: TextSegment) => void
  onSpecial: (segment: TextSegment) => void
  /**
   * A segment with `displayText` and nothing to speak, such as an ASCII face alone, reached its place after a clip.
   * Such a segment before the first clip joins that clip's `text` instead, and an intent without audio emits none.
   */
  onDisplayText: (segment: TextSegment) => void
  onTtsRequest: (request: TtsRequest) => void
  onTtsResult: (result: TtsResult<TAudio>) => void
  onPlaybackStart: (event: PlaybackStartEvent<TAudio>) => void
  onPlaybackEnd: (event: PlaybackEndEvent<TAudio>) => void
  onPlaybackInterrupt: (event: PlaybackInterruptEvent<TAudio>) => void
  onPlaybackReject: (event: PlaybackRejectEvent<TAudio>) => void
  onIntentStart: (intentId: string) => void
  onIntentEnd: (intentId: string) => void
  onIntentCancel: (event: { intentId: string, reason?: string }) => void
  onTurnStart: (turnId: string) => void
  onTurnEnd: (turnId: string) => void
  onTurnCancel: (event: { turnId: string, reason?: string }) => void
}

export interface LoggerLike {
  debug: (message: string, ...args: unknown[]) => void
  info: (message: string, ...args: unknown[]) => void
  warn: (message: string, ...args: unknown[]) => void
  error: (message: string, ...args: unknown[]) => void
}
