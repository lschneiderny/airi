import type { InferOutput } from 'valibot'

import type { PerformanceEmotion } from '../expression-performance/types'
import type { HostCapabilities, HostSignal } from '../host-capabilities'
import type { PerformanceMode } from '../performance-state'
import type { ForegroundWindowSample } from '../stores/foreground-window'

import { defineInvokeEventa } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/event-target'
import { array, boolean, finite, integer, literal, looseObject, maxLength, maxValue, minLength, minValue, nullable, number, optional, picklist, pipe, record, strictObject, string, union, variant } from 'valibot'

import { HOST_IDS, HOST_REASONS, HOST_SIGNALS, LINUX_DESKTOP_BACKENDS } from '../host-capabilities'
import { MotionScenarioSchema } from './schema'

export { isMotionQaBridgeEnabled } from './flag'

/** Dev-only control surface of the rendered app. Dispatch goes through these contracts; handlers live in stage-ui. */

const nonEmpty = pipe(string(), minLength(1))
// NOTICE:
// This picklist duplicates the `PerformanceEmotion` union that expression-performance/types.ts owns, as schema.ts does.
// The `satisfies` clause makes the compiler reject a value the union does not contain.
// Source: expression-performance/types.ts.
// Removal condition: the union becomes an exported value array in its owning module.
const emotion = picklist(['happy', 'sad', 'angry', 'think', 'surprised', 'awkward', 'question', 'curious', 'neutral', 'love', 'flustered', 'sleepy'] as const satisfies readonly PerformanceEmotion[])

// NOTICE:
// This list duplicates the `PerformanceMode` union, which is not exported as a value.
// `SameMembers` checks the list against the union both ways.
// Source: performance-state/index.ts.
// Removal condition: performance-state exports a value array.
type SameMembers<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never
const performanceModes = ['idle', 'watching', 'listening', 'thinking', 'talking'] as const
const _modesMatch: SameMembers<typeof performanceModes[number], PerformanceMode> = true
void _modesMatch
// NOTICE:
// This list duplicates the `ForegroundWindowSample['busy']` union, which is not exported as a value.
// `SameMembers` checks the list against the union both ways.
// Source: stores/foreground-window.ts.
// Removal condition: the foreground window store exports a value array.
const foregroundBusyStates = ['accepts', 'busy', 'fullscreen', 'presentation', 'quiet'] as const
const _busyMatches: SameMembers<typeof foregroundBusyStates[number], NonNullable<ForegroundWindowSample['busy']>> = true
void _busyMatches
const hostId = picklist(HOST_IDS)
const performanceMode = picklist(performanceModes)
const hostReason = picklist(HOST_REASONS)
const signalStatus = variant('kind', [
  strictObject({ kind: literal('live') }),
  strictObject({ kind: literal('degraded'), reason: hostReason }),
  strictObject({ kind: literal('unavailable'), reason: hostReason }),
])
const hostCapabilities = strictObject({
  host: hostId,
  linuxDesktopBackend: nullable(picklist(LINUX_DESKTOP_BACKENDS)),
  signals: strictObject(Object.fromEntries(HOST_SIGNALS.map(signal => [signal, signalStatus])) as Record<HostSignal, typeof signalStatus>),
  resolvedAtMs: pipe(number(), finite()),
})
// Compile-time check that the schema output is the `HostCapabilities` the stores hold.
const _hostCapabilitiesMatches: InferOutput<typeof hostCapabilities> extends HostCapabilities ? (HostCapabilities extends InferOutput<typeof hostCapabilities> ? true : never) : never = true
void _hostCapabilitiesMatches

export const MotionQaStateSchema = strictObject({
  modelId: nullable(string()),
  modelLoaded: boolean(),
  driver: string(),
  cursorAttention: boolean(),
  chatAttention: boolean(),
  idleActivities: boolean(),
  touchReactions: boolean(),
  expressionEnabled: boolean(),
  heldEmotions: boolean(),
  naturalActive: boolean(),
  hold: nullable(strictObject({ emotion, strength: pipe(number(), finite()) })),
  captureActive: boolean(),
  /** Unscaled face-feature cursor unit in viewport CSS pixels, or null while unavailable. */
  head: nullable(strictObject({ x: pipe(number(), finite()), y: pipe(number(), finite()), width: pipe(number(), finite(), minValue(Number.MIN_VALUE)), height: pipe(number(), finite(), minValue(Number.MIN_VALUE)) })),
  /** DOM window origin in screen CSS pixels; the harness converts to physical pixels. */
  screen: strictObject({ x: pipe(number(), finite()), y: pipe(number(), finite()), devicePixelRatio: pipe(number(), finite(), minValue(Number.MIN_VALUE)) }),
  /** The Live2D realisation setting for the inward screen lean, separate from chat attention. */
  screenLean: boolean(),
  /** Screen inwardness (-1..1, positive toward screen +x) the stage last handed to Natural, or null without a signal. */
  placement: nullable(pipe(number(), finite())),
  /** Normalized head-X placement term the Natural controller last applied. */
  placementYawBias: pipe(number(), finite()),
  /** The chat input the stage last handed to Natural as flags and counters, or null when it had no chat signal. Never text. */
  chat: nullable(strictObject({ hasTarget: boolean(), typing: boolean() })),
  /** The window's host capability snapshot, or null before a host wrote one. */
  host: nullable(hostCapabilities),
  /** The latest foreground window sample without its title, or null while the host has written none. Never the title. */
  foreground: nullable(strictObject({ exeName: nullable(string()), busy: nullable(picklist(foregroundBusyStates)), ownProcess: boolean() })),
  /** Seconds since the last desktop input from the latest desktop activity sample, or null when the host reports none. */
  desktopIdleSeconds: nullable(pipe(number(), finite())),
  /** The performance mode the stage resolved, or null while no stage reports one. */
  performanceMode: nullable(performanceMode),
  /** Inputs of the last stage resolution and the away flag handed to Natural, not a new diagnostic resolution. */
  performance: nullable(strictObject({
    resolvedAtMs: pipe(number(), finite()),
    away: boolean(),
    cursorMovedAtMs: nullable(pipe(number(), finite())),
    desktop: nullable(strictObject({
      idleSeconds: nullable(pipe(number(), finite())),
      locked: boolean(),
      suspendedAtMs: nullable(pipe(number(), finite())),
      resumedAtMs: nullable(pipe(number(), finite())),
      unlockedAtMs: nullable(pipe(number(), finite())),
      screenChange: nullable(pipe(number(), finite())),
      systemAudioLevel: nullable(pipe(number(), finite())),
      sampledAtMs: pipe(number(), finite()),
    })),
  })),
})
export type MotionQaState = InferOutput<typeof MotionQaStateSchema>

export const MotionQaConfigureInputSchema = strictObject({
  /** The loaded renderer must support the requested driver. */
  driver: optional(picklist(['natural', 'universal', 'magic', 'classic'])),
  cursorAttention: optional(boolean()),
  chatAttention: optional(boolean()),
  touchReactions: optional(boolean()),
  expressionEnabled: optional(boolean()),
  heldEmotions: optional(boolean()),
  screenLean: optional(boolean()),
  /** The character behavior switch; a gate that scores the base idle motion pins it off. */
  idleActivities: optional(boolean()),
})

export const MotionQaImportModelInputSchema = strictObject({ inputId: nonEmpty, kind: optional(picklist(['live2d', 'mmd', 'vrm'])) })
export const MotionQaImportModelResultSchema = strictObject({ modelId: nonEmpty })

/**
 * Calls the stage window's useChatStore().send, which routes to the synced leader owning tools and ACT listeners.
 * Ingest and direct tool execution are renderer-local and do not exercise the real user send path.
 */
export const MotionQaChatSendInputSchema = strictObject({ text: pipe(nonEmpty, maxLength(32_000)) })
export const MotionQaChatSendResultSchema = strictObject({ sent: literal(true) })
const sequence = pipe(number(), finite(), integer(), minValue(0))
export const MotionQaEventSchema = strictObject({
  seq: sequence,
  /** Unix epoch milliseconds from the recording renderer. */
  time: pipe(number(), finite()),
  /**
   * `mind` is one step of the character mind: its stimuli, the intents it returned, and its voice decision. A step
   * with a `presence` stimulus also carries `away` and `wake` (`'unlock'`, `'resume'`, or `null`).
   * A step with a `voice-tick` stimulus also carries `gate` (the fire or hold reason, or `null` when the gate
   * skipped for an open line) and `category` (the fired reason category, or `null`). An unforced tick that yields no
   * intent is not recorded.
   * Every `mind` step also carries `lines` (the kinds of its `speak` lines, for example `widget`) and `cues` (its body
   * cues, `about-to-speak` or `let-go`), each comma-separated or `null`, and, last, `music`: the `playing` of its
   * `music` stimulus, or `null` for a step without one.
   * `idle` is one idle report of the Natural scene: `phase` (`'start'` or `'end'`) and `behaviour`.
   * `groove-lock` follows the `idle` start of a sway that bound to Natural's beat clock: `beatSeconds`, the clock's beat
   * length, and `beatsPerCycle`.
   * `speech-act` is one decoded speech buffer read for the body's speech acting: `opening` (the turn's first buffer),
   * `acting` (the scene has a body that can act her speech), `leadMs` (the lead-in asked for, 0 while that body is not
   * acting), `firstStressMs` (the first stress found, from when the buffer could play; null without one) and
   * `stresses` (how many were found); or, with `phase` `'cancel'`, a clip that stopped before it ended, with its
   * `status`.
   */
  kind: picklist(['act', 'expression', 'clip', 'tts', 'turn', 'mind', 'idle', 'groove-lock', 'speech-act']),
  /** Bounded scalar fields only; reply text is truncated to 500 characters by the recorder. A `mind` event carries no text. */
  payload: record(string(), union([pipe(string(), maxLength(500)), number(), boolean(), nullable(string())])),
})
export type MotionQaEvent = InferOutput<typeof MotionQaEventSchema>
export const MotionQaEventsInputSchema = strictObject({ sinceSeq: optional(sequence) })
export const MotionQaEventsResultSchema = strictObject({
  events: pipe(array(MotionQaEventSchema), maxLength(512)),
  /** Last issued sequence, including records evicted from the 512-entry window-local ring. */
  lastSeq: sequence,
  /** Total evictions; clients can detect a gap using the first returned sequence. */
  dropped: sequence,
})
export type MotionQaChatSendInput = InferOutput<typeof MotionQaChatSendInputSchema>
export type MotionQaChatSendResult = InferOutput<typeof MotionQaChatSendResultSchema>
export type MotionQaEventsInput = InferOutput<typeof MotionQaEventsInputSchema>
export type MotionQaEventsResult = InferOutput<typeof MotionQaEventsResultSchema>

/**
 * The leader's devtools "Evaluate now": one forced gate tick. `evaluated` carries the gate decision and memory as
 * plain JSON (a fire also holds the picked reason and its topic text); `skipped` names why no decision was made.
 */
export const MotionQaVoiceEvaluateResultSchema = variant('status', [
  looseObject({ status: literal('evaluated'), decision: looseObject({ fire: boolean(), reason: nonEmpty }), memory: looseObject({}) }),
  strictObject({ status: literal('skipped'), reason: nonEmpty }),
])
export type MotionQaVoiceEvaluateResult = InferOutput<typeof MotionQaVoiceEvaluateResultSchema>

export const MotionQaStartCaptureInputSchema = strictObject({
  durationSeconds: pipe(number(), finite(), minValue(1), maxValue(600)),
  extraParameterIds: optional(array(nonEmpty)),
  label: nonEmpty,
})
export const MotionQaStartCaptureResultSchema = strictObject({ captureId: nonEmpty })

export const MotionQaRunScenarioInputSchema = strictObject({ scenario: MotionScenarioSchema })
export const MotionQaRunScenarioResultSchema = strictObject({
  dispatched: pipe(number(), finite(), minValue(0)),
  rejected: array(strictObject({ at: pipe(number(), finite(), minValue(0)), kind: nonEmpty, reason: nonEmpty })),
})

export const MotionQaAwaitCaptureInputSchema = strictObject({ captureId: nonEmpty })
/** The trace is the Natural trace v2 JSON; stage-ui-live2d owns its full shape, so only the version is pinned here. */
export const MotionQaAwaitCaptureResultSchema = strictObject({ trace: looseObject({ version: literal(2) }) })

/**
 * Runs "Delete all data" as the Data settings page does: the state registry, then the host step. A failed step does
 * not stop the other; `ok: false` carries the first failure's message.
 */
export const MotionQaDeleteAllDataResultSchema = variant('ok', [
  strictObject({ ok: literal(true) }),
  strictObject({ ok: literal(false), error: nonEmpty }),
])
export type MotionQaDeleteAllDataResult = InferOutput<typeof MotionQaDeleteAllDataResultSchema>

/**
 * Holds the stage's desktop input for a QA take: `idleSeconds` replaces the host's input idle time on every sample, on an
 * unlocked desktop with no screen change and no system audio, so the performance mode follows the take's script and
 * not the machine's real user. `null` releases the hold and the host's samples apply again.
 */
export const MotionQaHoldDesktopInputSchema = strictObject({ idleSeconds: nullable(pipe(number(), finite(), minValue(0))) })
export const MotionQaHoldDesktopInputResultSchema = strictObject({ held: boolean() })
export type MotionQaHoldDesktopInput = InferOutput<typeof MotionQaHoldDesktopInputSchema>
export type MotionQaHoldDesktopInputResult = InferOutput<typeof MotionQaHoldDesktopInputResultSchema>

export type MotionQaConfigureInput = InferOutput<typeof MotionQaConfigureInputSchema>
export type MotionQaImportModelInput = InferOutput<typeof MotionQaImportModelInputSchema>
export type MotionQaImportModelResult = InferOutput<typeof MotionQaImportModelResultSchema>
export type MotionQaStartCaptureInput = InferOutput<typeof MotionQaStartCaptureInputSchema>
export type MotionQaStartCaptureResult = InferOutput<typeof MotionQaStartCaptureResultSchema>
export type MotionQaRunScenarioInput = InferOutput<typeof MotionQaRunScenarioInputSchema>
export type MotionQaRunScenarioResult = InferOutput<typeof MotionQaRunScenarioResultSchema>
export type MotionQaAwaitCaptureInput = InferOutput<typeof MotionQaAwaitCaptureInputSchema>
export type MotionQaAwaitCaptureResult = InferOutput<typeof MotionQaAwaitCaptureResultSchema>

export const motionQaStateInvokeEventa = defineInvokeEventa<MotionQaState>('eventa:invoke:motion-qa:state')
export const motionQaChatSendInvokeEventa = defineInvokeEventa<MotionQaChatSendResult, MotionQaChatSendInput>('eventa:invoke:motion-qa:chat-send')
export const motionQaEventsInvokeEventa = defineInvokeEventa<MotionQaEventsResult, MotionQaEventsInput>('eventa:invoke:motion-qa:events')
export const motionQaConfigureInvokeEventa = defineInvokeEventa<MotionQaState, MotionQaConfigureInput>('eventa:invoke:motion-qa:configure')
export const motionQaImportModelFromInputInvokeEventa = defineInvokeEventa<MotionQaImportModelResult, MotionQaImportModelInput>('eventa:invoke:motion-qa:import-model-from-input')
export const motionQaStartCaptureInvokeEventa = defineInvokeEventa<MotionQaStartCaptureResult, MotionQaStartCaptureInput>('eventa:invoke:motion-qa:start-capture')
export const motionQaRunScenarioInvokeEventa = defineInvokeEventa<MotionQaRunScenarioResult, MotionQaRunScenarioInput>('eventa:invoke:motion-qa:run-scenario')
export const motionQaAwaitCaptureInvokeEventa = defineInvokeEventa<MotionQaAwaitCaptureResult, MotionQaAwaitCaptureInput>('eventa:invoke:motion-qa:await-capture')
export const motionQaVoiceEvaluateInvokeEventa = defineInvokeEventa<MotionQaVoiceEvaluateResult>('eventa:invoke:motion-qa:voice-evaluate')
export const motionQaDeleteAllDataInvokeEventa = defineInvokeEventa<MotionQaDeleteAllDataResult>('eventa:invoke:motion-qa:delete-all-data')
export const motionQaHoldDesktopInputInvokeEventa = defineInvokeEventa<MotionQaHoldDesktopInputResult, MotionQaHoldDesktopInput>('eventa:invoke:motion-qa:hold-desktop-input')

/** One JSON command as the renderer dispatcher receives it: `{ "name": "state" }` or `{ "name": "configure", "input": {...} }`. */
export const MotionQaCommandSchema = variant('name', [
  strictObject({ name: literal('state') }),
  strictObject({ name: literal('chatSend'), input: MotionQaChatSendInputSchema }),
  strictObject({ name: literal('events'), input: MotionQaEventsInputSchema }),
  strictObject({ name: literal('configure'), input: MotionQaConfigureInputSchema }),
  strictObject({ name: literal('importModelFromInput'), input: MotionQaImportModelInputSchema }),
  strictObject({ name: literal('startCapture'), input: MotionQaStartCaptureInputSchema }),
  strictObject({ name: literal('runScenario'), input: MotionQaRunScenarioInputSchema }),
  strictObject({ name: literal('awaitCapture'), input: MotionQaAwaitCaptureInputSchema }),
  strictObject({ name: literal('voiceEvaluate') }),
  strictObject({ name: literal('deleteAllData') }),
  strictObject({ name: literal('holdDesktopInput'), input: MotionQaHoldDesktopInputSchema }),
])

let motionQaContext: ReturnType<typeof createContext> | undefined
let motionQaTarget: EventTarget | undefined

/** The window-local context that carries the bridge contracts. It never leaves the window: a dedicated EventTarget, no channel. */
export function createMotionQaContext() {
  motionQaTarget ??= new EventTarget()
  motionQaContext ??= createContext(motionQaTarget)
  return motionQaContext.context
}

let motionQaHandlersClaimed = false

/**
 * Claims the one handler set of the window's bridge context. Returns the release, or `null` when another
 * owner already holds the claim; an invoke contract must have exactly one handler per context.
 */
export function claimMotionQaHandlers(): (() => void) | null {
  if (motionQaHandlersClaimed)
    return null
  motionQaHandlersClaimed = true
  let released = false
  return () => {
    if (released)
      return
    released = true
    motionQaHandlersClaimed = false
  }
}

/** Whether a stage in this window holds the handler claim, so an invoke has someone to answer it. */
export function hasMotionQaHandlers(): boolean {
  return motionQaHandlersClaimed
}
