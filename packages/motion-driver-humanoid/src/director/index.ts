import type { PerformanceState } from '@proj-airi/stage-shared/performance-state'

import type { LocomotionFrame } from '../locomotion'
import type { BodyIntent, BodyLocomotionReason, BodyLookTarget } from '../types'

import { createRandomStream } from '../random'
import { STROLL_URGENCY, WALK_URGENCY } from '../types'

export type { BodyLookTarget } from '../types'

/**
 * Continuous idle time in milliseconds after which she settles in: the character mind's idle policy times it
 * (`SETTLE_SECONDS`), and the director realises the settle it orders (`BodyDirectorInput.idle`). Reports read it as
 * the rest onset.
 */
export const IDLE_TO_SIT_MS = 120_000

/** Minimum time in milliseconds between stance changes. */
export const STANCE_MIN_DWELL_MS = 3_000

/** Distance, in leg lengths, at which a chase stops short of the cursor, and within which a cursor can end a chase. */
export const CHASE_STOP_LEGS = 1.0

/**
 * Minimum rest offset in leg lengths for one corrective step onto the cursor after a chase.
 * Tuning value from the owner's D16 ruling of 2026-11-21: correct the final offset after the chase.
 */
export const STEP_ONTO_CURSOR_MIN_LEGS = 0.15

/** Milliseconds with no goal reason before the character walks home. */
export const RETURN_HOME_DELAY_MS = 20_000

/**
 * How urgently she walks for each reason (plan `walk-style` 2.5), so a chase, a walk to the chat, a wander and the walk
 * home each ask for their own pace. Every reason keeps its former pace (stroll 0.3, walk 0.6) except three: a wander
 * ambles below a stroll, a chat that unfolds draws her a little slower than a walk, and a chase of the cursor hurries.
 * The chase and the corrective step onto the cursor share a reason; the director tells them apart by these values.
 */
export const GOAL_URGENCY = Object.freeze({
  wander: 0.2,
  visit: STROLL_URGENCY,
  returnHome: STROLL_URGENCY,
  cursorStep: STROLL_URGENCY,
  approachChat: 0.5,
  tool: WALK_URGENCY,
  enterStage: WALK_URGENCY,
  chase: 0.75,
})

/** Share of due wanders that walk over to where the user is working, when the cursor shows where that is. */
export const VISIT_SHARE = 0.6

/** Distance, in leg lengths, at which a visit stops short of the cursor: near enough to watch, not on top of it. */
export const VISIT_STOP_LEGS = 1.5

/** Minimum time in milliseconds a goal in progress is kept before something other than the user replaces it. */
export const GOAL_MIN_DWELL_MS = 3_000

/**
 * Goals the user asked for: they replace a goal in progress at once, the cursor chase cannot replace them, and after
 * they arrive the chase waits for the cursor to move ({@link BodyDirectorMemory.arrivalHold}).
 */
const USER_GOAL_REASONS: ReadonlySet<BodyGoalRequest['reason']> = new Set(['tool', 'debug'])

/** Duration in milliseconds a look-at tool overrides the attention target. */
export const LOOK_OVERRIDE_MS = 8_000

/** Time in milliseconds a goal blocked by a gate is held before it is dropped. */
export const PENDING_GOAL_TTL_MS = 30_000

/** Time in milliseconds a character must have stood after standing up before a full-body clip starts. */
export const STAND_SETTLE_MS = 800

/** Longest wait in milliseconds for the body to stand and stop walking before a full-body clip starts anyway. */
export const SETTLE_TIMEOUT_MS = 2_000

/** A one-shot playing longer than its duration plus this many milliseconds without feedback ends. */
export const PERFORM_WATCHDOG_MS = 2_000

/** Distance, in world units, within which the root counts as at a point. */
const ARRIVAL_TOLERANCE = 0.1

/** Preferred minimum wander distance in leg lengths. */
const WANDER_MIN_LEGS = 3

/**
 * Smallest wander distance in leg lengths. When three legs fit on neither side, as for a tall character on a narrow
 * work area, the minimum shrinks to half the longer free side, but never below this.
 */
const WANDER_FLOOR_LEGS = 1

/** A tool request from the model; a new `seq` marks a new request. */
export interface BodyToolRequest {
  seq: number
  kind: 'come-here' | 'go-home' | 'look-at'
  target?: BodyLookTarget
}

/** What a clip is for; it decides the refractory and the refusal rules. */
export type BodyActionKind = 'gesture' | 'action' | 'dance'

/** `full` owns the whole body; `upper` plays over the base and the walk. */
export type BodyActionLayer = 'full' | 'upper'

/** Why an action request was refused. */
export type BodyActionRefusal = 'refractory' | 'busy' | 'asleep' | 'dragging'

/**
 * An action request; a new `seq` marks a new request. An empty `clipId` from the `tool` or `debug` source stops the
 * running performance.
 *
 * The `idle` source is a clip she plays unasked while nothing else claims her. It is the weakest request: it is
 * refused while anything performs, while she walks, and while she talks, listens or thinks; the character mind arms no
 * refractory and no gesture cooldown for it, so it never makes the model's own request wait; a request from any other source replaces it;
 * and it ends when the user touches her, drags her, opens the chat, sends a message, or when she starts to talk.
 */
export interface BodyActionRequest {
  seq: number
  clipId: string
  kind: BodyActionKind
  layer: BodyActionLayer
  loop: boolean
  durationMs: number
  source: 'act' | 'tool' | 'debug' | 'idle'
}

/**
 * The character mind's refractories on the director clock (CM10): the host stamps the durations the mind's `refractory`
 * intent left at its next director frame. A clip or tool request inside one is refused `refractory`; 0 is none.
 */
export interface BodyRefractory {
  /** Until when another action is refused, after an action ended. */
  actionUntilMs: number
  /** Until when another dance is refused, after a dance ended. */
  danceUntilMs: number
  /** The gesture clip that may not repeat yet. */
  gesture: { clipId: string, untilMs: number } | null
  /** Until when the come-here and go-home tools are refused. */
  moveToolUntilMs: number
  /** Until when the look-at tool is refused. */
  lookToolUntilMs: number
}

/** No refractory runs: for a host without a character mind, and before the first `refractory` intent. */
export const NO_BODY_REFRACTORY: BodyRefractory = Object.freeze({ actionUntilMs: 0, danceUntilMs: 0, gesture: null, moveToolUntilMs: 0, lookToolUntilMs: 0 })

/**
 * What one director call stamped, in order, for the character mind, which keeps the refractories once per character.
 * The director reports every counted clip end and every accepted gesture clip, whatever its source; the mind decides
 * which of them arm a refractory.
 */
export type BodyDirectorReport
  /** A performance ended and counts: it finished, the watchdog ended it, or a user intent or a stop ended it. A failed or replaced clip is not reported. */
  = | { kind: 'clip-ended', clip: BodyActionKind, source: BodyActionRequest['source'] }
  /** A gesture clip was accepted. */
    | { kind: 'gesture-clip', clipId: string, source: BodyActionRequest['source'] }
  /** A tool request was accepted. */
    | { kind: 'tool-accepted', tool: BodyToolRequest['kind'] }

/** The adapter's report on the clip the director last accepted. */
export interface BodyActionFeedback {
  seq: number
  state: 'playing' | 'finished' | 'failed'
}

/** A locomotion goal request before the gates are applied. */
export interface BodyGoalRequest {
  x: number
  /** In [0, 1]; see `BodyLocomotionIntent.urgency`. */
  urgency: number
  reason: BodyLocomotionReason
  /** The spot beside the chat (the chat approach or the come-here tool): the goal follows `chat.standX` until she arrives. */
  chat?: boolean
}

/** Inputs required to produce a renderer-neutral body intent for one frame. */
export interface BodyDirectorInput {
  /** Epoch milliseconds supplied by the caller; this module never reads a clock. */
  nowMs: number
  /** The resolved performance mode remains continuous world state. */
  performance: Pick<PerformanceState, 'mode'>
  /** The character mind's presence answer; false under drivers that receive no intents. */
  away: boolean
  /** Imported stance clips available for this model. */
  slots: {
    sit: boolean
    sleep: boolean
  }
  /** Walkable ground line; null means no world (legacy window mode). */
  ground: { minX: number, maxX: number } | null
  /**
   * Every ground line she may walk to, as on a row of displays; `ground` is the one she stands on. Goals with a
   * destination (the chat, the cursor, home, a tool, the debug goal) clamp to the nearest zone, so they can cross from
   * one zone to another. A wander stays on `ground`. The stretch between two zones is a wing: there a clip that
   * stops her is refused as busy, and a root at rest walks to the nearest zone.
   * Omitted: `ground` is the only zone, and no wing rule applies.
   */
  reach?: readonly { minX: number, maxX: number }[]
  rootX: number
  /**
   * The gait's predicted rest point (`LocomotionFrame.restX`): where the root comes to rest if the goal ends now. Null
   * without a gait frame, when she stands at `rootX`.
   */
  restX: number | null
  homeX: number
  locomotionMode: LocomotionFrame['mode']
  /** True while a clip owns the root. */
  clipOwnsRoot: boolean
  speaking: boolean
  roamMode: 'stay' | 'roam'
  /**
   * The open chat on the ground, or null while no chat is open: `x` is the chat itself, which she turns toward on
   * arrival, and `standX` the reachable spot beside it where she stops for the chat and the come-here tool. The host
   * measures `standX` from her body and the chat window (`chatStand` in stage-ui-mmd), so the director, both renderers
   * and the diagnostics share one spot. `coversHome` is true while a free chat overlaps her rectangle at home (the
   * desktop page measures it); the walk home then waits, or ends if it is under way, until the chat closes, folds,
   * attaches, or moves clear. Absent counts as false.
   */
  chat: { readonly x: number, readonly standX: number, readonly coversHome?: boolean } | null
  /** Fed only by the character mind's `attend` intents; counters are monotonic within one scene. */
  attend: {
    /** Director time until which she may walk toward the cursor, or null. */
    untilMs: number | null
    /** Touch and drag attends: a new value ends a broad clip. */
    touchSeq: number
    /** Chat-send and chat-unfold attends: a new value ends a looping or unasked clip. */
    chatSeq: number
    /** Chat-unfold attends: a new value asks for the walk to the chat. */
    chatOpenSeq: number
  }
  actionRequest: BodyActionRequest | null
  actionFeedback: BodyActionFeedback | null
  /** The character mind's refractories; `NO_BODY_REFRACTORY` without a mind. */
  refractory: BodyRefractory
  /**
   * True while the user drags the character. A drag takes over her placement: every frame of it drops the goal in
   * progress, a held goal, the corrective step and a wander she was asked for, and issues none, as Stop walking does.
   */
  dragging: boolean
  /**
   * The user's Stop walking requests; a higher value than the last one read is a new request. It drops the goal in
   * progress, a held goal, the corrective step onto the cursor and a wander she was asked for, at once. She then stays
   * where she stops until something new asks her to walk ({@link BodyDirectorMemory.standstill}). Absent counts as 0.
   */
  stopWalkingSeq?: number
  /**
   * The user's last ended drag: `seq` counts drags, and a higher value than the last one read is a drag that ended since
   * the last frame, so a drag that began and ended between two frames still settles her where she was let go.
   * `cursorX` is where the pointer let her go, the standstill's cursor baseline, since this frame's cursor sample can lag
   * the release. Unlike Stop walking it leaves the attend window open, so a cursor that moves after the drop can still
   * walk her. Absent counts as none.
   */
  dragEnd?: { readonly seq: number, readonly cursorX: number | null }
  cursorX: number | null
  /**
   * Director-clock time at which the source read `cursorX`. A reading can reach the director late, so the arrival hold
   * counts only a reading taken after the arrival as movement. Absent or null counts as read on this frame.
   */
  cursorSampledAtMs?: number | null
  cursorOnStage: boolean
  toolRequest: BodyToolRequest | null
  /** Lab "Walk here" goal; same gates as every other reason, no refractory. */
  debugGoal: { seq: number, x: number, urgency: number } | null
  /** Leg length in model units; every distance rule scales by it. */
  legLength: number
  seed: number
  /**
   * Natural's long idle states, which the one idle scheduler decides (idle agency ADR, amendment of 2026-11-13): she has
   * settled in after a long idle, or she is asleep. The director realises them, as a stance clip when the model has
   * one for it and as a procedural rest or doze (`BodyIntent.rest`) when it has none, or refuses them while she must
   * stand. Both false while no idle drive runs: she then neither settles nor sleeps.
   */
  idle: { settled: boolean, asleep: boolean }
  /**
   * A wander Natural's idle draw started (its errand `seq`; idle agency ADR, amendment of 2026-11-14), or null. A new
   * `seq` is a new request. The mind's `pick` decides the visit share, and `lingerSeconds` is how long she stays where
   * the wander or visit took her, which the mind drew with the errand. The director walks it in roam mode as a wander or a visit, holds it while she cannot walk
   * yet, and refuses it without ground, outside roam mode, on arrival from another goal, without room to wander, or
   * when it could not be walked within `PENDING_GOAL_TTL_MS`. `BodyDirectorMemory.wanderAnswer` carries the answer.
   */
  wander: { seq: number, pick: number, lingerSeconds: number } | null
  /**
   * Distance, in world units, within which the root at rest counts as at a goal or at home. A gait that lands on its
   * goal leaves it out for the default; a host that plays matched travel, which stops within a fraction of a step,
   * passes that fraction, so a stop short of the goal still arrives.
   */
  arrivalTolerance?: number
}

/**
 * Inert geometry for hosts without a stage world: every goal rule stays inactive.
 * Every host still supplies mode, slots, attend and away, clip requests, dragging, and idle states.
 */
export const NO_WORLD_BODY_INPUT: Omit<BodyDirectorInput, 'nowMs' | 'performance' | 'slots' | 'away' | 'attend' | 'actionRequest' | 'actionFeedback' | 'refractory' | 'dragging' | 'idle'> = Object.freeze({
  ground: null,
  rootX: 0,
  restX: null,
  homeX: 0,
  locomotionMode: 'idle',
  clipOwnsRoot: false,
  speaking: false,
  roamMode: 'stay',
  chat: null,
  cursorX: null,
  cursorOnStage: false,
  toolRequest: null,
  debugGoal: null,
  legLength: 1,
  seed: 0,
  wander: null,
})

/** Hysteresis state supplied to the next director call. */
export interface BodyDirectorMemory {
  /** Latest finite, non-decreasing epoch time in milliseconds. */
  readonly nowMs: number | null
  /** Start of the current uninterrupted idle period, in epoch milliseconds. */
  readonly idleSinceMs: number | null
  /** Last stance returned by the director. */
  readonly stance: BodyIntent['stance']
  /** Time the last stance change was returned, or null before one occurs. */
  readonly stanceSinceMs: number | null
  readonly goalX: number | null
  readonly goalSinceMs: number | null
  readonly goalUrgency: number
  readonly reason: BodyLocomotionReason
  /** A chase ended within reach; once at rest she may take one step onto the cursor. */
  readonly cursorStepPending: boolean
  /** A goal a gate blocked, held until the gate opens or the time to live passes. */
  readonly pendingGoal: (BodyGoalRequest & { requestedAtMs: number }) | null
  readonly lastChatOpenSeq: number
  readonly lastTouchSeq: number
  readonly lastChatSeq: number
  readonly lastToolSeq: number
  readonly lastDebugSeq: number
  readonly toolRefused: boolean
  /** Milliseconds until a refused tool may be retried, or null when none was refused. */
  readonly toolRetryAfterMs: number | null
  /** Why the latest refused tool was refused, or null after an accepted one. */
  readonly toolRefusalReason: 'refractory' | 'no-world' | 'chat-closed' | null
  /** The accepted clip performance; `settling` until the body is clear, then `playing`. */
  readonly performing: { request: BodyActionRequest, phase: 'settling' | 'playing', sinceMs: number } | null
  readonly lastActionSeq: number
  readonly actionRefusal: BodyActionRefusal | null
  /** Milliseconds until a refused action may be retried; null when none applies. */
  readonly actionRetryAfterMs: number | null
  /** Latest time a goal reason held, used for the return-home delay. */
  readonly lastReasonMs: number | null
  /** The latest wander request read; a request with a higher `seq` is new. */
  readonly lastWanderSeq: number
  /** A wander asked for and not walked yet, and since when. */
  readonly pendingWander: { seq: number, pick: number, lingerSeconds: number, sinceMs: number } | null
  /** The answer to the latest wander request: walked (`accepted`) or refused; null before the first. */
  readonly wanderAnswer: { seq: number, accepted: boolean } | null
  /** Until when she stays where a wander or a visit took her before walking home; 0 when no stay applies. */
  readonly lingerUntilMs: number
  /**
   * The accepted wander errand she is on, from its acceptance until she leaves where it took her: at the walk home, at
   * home once its linger passed, or when another goal takes her away. Its realiser ends the errand when it clears.
   */
  readonly wanderStay: { seq: number, lingerSeconds: number } | null
  /** Mulberry32 seed advanced after every wander position draw; null until seeded from the input. */
  readonly rngState: number | null
  readonly lookOverride: { seq: number, target: BodyLookTarget, untilMs: number } | null
  /** The latest Stop walking request read; a request with a higher `seq` is new. */
  readonly lastStopWalkingSeq: number
  /** The last `dragEnd.seq` read. */
  readonly lastDragEndSeq: number
  /**
   * Set when Stop walking or a drag cancelled her travel, until a new goal is issued. While it holds the walk home
   * waits. A fresh request, a new attend, a new wander or the walk back onto a display she left still walk her.
   */
  readonly standstill: boolean
  /**
   * The attend window that Stop walking, a drag or the user's own walk request already answered. The cursor chase
   * answers only a window other than this one, so an attend that asked before cannot pull her off the user's answer.
   * When the user's walk arrives, {@link BodyDirectorMemory.arrivalHold} takes over and this clears.
   */
  readonly answeredAttendUntilMs: number | null
  /**
   * Where the cursor was on the last frame Stop walking or a drag held her, while the standstill holds. The chase
   * waits until the cursor moves a chase stop distance from there, so a cursor left resting cannot walk her.
   */
  readonly standstillCursorX: number | null
  /**
   * A goal the user asked for arrived: the cursor chase waits until a cursor reading taken after `sinceMs` lies more
   * than a chase stop distance from `cursorX`, where the cursor was by the last reading taken before, or null when it
   * was off the stage. A stationary cursor, a move during the walk and a late reading from before the arrival leave it.
   * Stop walking, a drag and the user's next walk request end it; a walk of her own, such as the walk home, does not.
   */
  readonly arrivalHold: { readonly cursorX: number | null, readonly sinceMs: number } | null
  /** How the director gave up its last walk goal, or null before one ended. */
  readonly goalEnd: BodyGoalEnd | null
  /** The goal in progress is the spot beside the chat, which it follows while the chat moves. */
  readonly chatGoal: boolean
}

/**
 * How the director gave up a walk goal, on the frame it did. `arrived`: at rest within the arrival tolerance.
 * `reached-cursor`: a chase or visit came within its stop distance of the cursor. `replaced`: another goal took its
 * place. `held`: a full-body clip holds it as a pending goal. `cancelled`: Stop walking or a drag dropped it, or a free chat
 * moved over her home during the walk home.
 * `no-ground`: the stage world went away. A goal that arrives and a new one issued on the same frame end as `arrived`.
 */
export interface BodyGoalEnd {
  readonly goalX: number
  readonly reason: BodyLocomotionReason
  readonly outcome: 'arrived' | 'reached-cursor' | 'replaced' | 'held' | 'cancelled' | 'no-ground'
  /** Her root x on that frame. */
  readonly rootX: number
  readonly atMs: number
}

/** Initial pure director state for a newly loaded rig. */
export const initialBodyDirectorMemory: BodyDirectorMemory = Object.freeze({
  nowMs: null,
  idleSinceMs: null,
  stance: 'stand',
  stanceSinceMs: null,
  goalX: null,
  goalSinceMs: null,
  goalUrgency: WALK_URGENCY,
  reason: 'stay',
  cursorStepPending: false,
  pendingGoal: null,
  lastChatOpenSeq: 0,
  lastTouchSeq: 0,
  lastChatSeq: 0,
  lastToolSeq: 0,
  lastDebugSeq: 0,
  toolRefused: false,
  toolRetryAfterMs: null,
  toolRefusalReason: null,
  performing: null,
  lastActionSeq: 0,
  actionRefusal: null,
  actionRetryAfterMs: null,
  lastReasonMs: null,
  lastWanderSeq: 0,
  pendingWander: null,
  wanderAnswer: null,
  lingerUntilMs: 0,
  wanderStay: null,
  rngState: null,
  lookOverride: null,
  lastStopWalkingSeq: 0,
  lastDragEndSeq: 0,
  standstill: false,
  answeredAttendUntilMs: null,
  standstillCursorX: null,
  arrivalHold: null,
  goalEnd: null,
  chatGoal: false,
})

function clampToGround(x: number, ground: { minX: number, maxX: number }): number {
  return Math.min(Math.max(x, ground.minX), ground.maxX)
}

/** The point of the zones nearest to `x`: `x` itself inside a zone, otherwise the closest zone edge. */
function clampToZones(x: number, zones: readonly { minX: number, maxX: number }[]): number {
  let nearest = x
  let distance = Infinity
  for (const zone of zones) {
    const clamped = clampToGround(x, zone)
    if (Math.abs(clamped - x) < distance) {
      nearest = clamped
      distance = Math.abs(clamped - x)
    }
  }
  return nearest
}

/** Draws one uniform value and returns the advanced seed; no hidden state. */
/**
 * True once her rest point has reached `x` in the direction she walks: the rest point's side of her root while she
 * moves, the goal's side while she has not set off.
 */
function restReaches(x: number, rootX: number, restX: number, goalX: number): boolean {
  const heading = Math.sign(restX - rootX) || Math.sign(goalX - rootX) || 1
  return (restX - x) * heading >= 0
}

function drawRandom(state: number): { value: number, state: number } {
  const stream = createRandomStream(state)
  const value = stream()
  return { value, state: Math.floor(stream() * 2 ** 32) >>> 0 }
}

/**
 * Produces body directives without side effects.
 *
 * Time is supplied in milliseconds and clamped against the latest finite
 * timestamp in memory. Idle duration and stance dwell are retained only in the
 * returned memory, which callers pass into the next frame.
 */
export function decideBody(
  input: BodyDirectorInput,
  previous: BodyDirectorMemory,
): { intent: BodyIntent, memory: BodyDirectorMemory, reports: BodyDirectorReport[] } {
  const finiteNowMs = Number.isFinite(input.nowMs) ? input.nowMs : previous.nowMs ?? 0
  const nowMs = previous.nowMs === null ? finiteNowMs : Math.max(previous.nowMs, finiteNowMs)
  const { ground } = input
  // Goals with a destination clamp to these; without `reach` they are the ground line alone.
  const zones = ground === null ? [] : input.reach ?? [ground]
  const inWing = input.reach !== undefined
    && ground !== null
    && Math.abs(clampToZones(input.rootX, input.reach) - input.rootX) > ARRIVAL_TOLERANCE
  const arrivalTolerance = input.arrivalTolerance ?? ARRIVAL_TOLERANCE
  const atHome = Math.abs(input.rootX - input.homeX) <= arrivalTolerance

  const leg = input.legLength
  const { refractory } = input
  const reports: BodyDirectorReport[] = []
  let rngState = previous.rngState ?? input.seed >>> 0
  let goalEnd = previous.goalEnd
  let goalX = previous.goalX
  let chatGoal = previous.chatGoal
  let reason = previous.reason
  const endGoal = (outcome: BodyGoalEnd['outcome']) => {
    if (goalX !== null)
      goalEnd = { goalX, reason, outcome, rootX: input.rootX, atMs: nowMs }
  }
  if (ground === null) {
    endGoal('no-ground')
    goalX = null
    reason = 'stay'
  }
  let goalSinceMs = previous.goalSinceMs
  let goalUrgency = previous.goalUrgency
  let cursorStepPending = previous.cursorStepPending
  let pending = previous.pendingGoal
  let lastReasonMs = previous.lastReasonMs ?? nowMs
  let pendingWander = previous.pendingWander
  let wanderAnswer = previous.wanderAnswer
  let lastWanderSeq = previous.lastWanderSeq
  const refuseWander = () => {
    if (pendingWander !== null)
      wanderAnswer = { seq: pendingWander.seq, accepted: false }
    pendingWander = null
  }
  let lingerUntilMs = previous.lingerUntilMs
  let wanderStay = ground === null ? null : previous.wanderStay
  let toolRefused = previous.toolRefused
  let toolRetryAfterMs = previous.toolRetryAfterMs
  let toolRefusalReason = previous.toolRefusalReason
  let lookOverride = previous.lookOverride !== null && nowMs < previous.lookOverride.untilMs
    ? previous.lookOverride
    : null
  const stopWalkingSeq = input.stopWalkingSeq ?? 0
  // Stop walking and a drag hold her where she is from this frame on, until a new goal is issued.
  const dragEndSeq = input.dragEnd?.seq ?? 0
  const dropped = ground !== null && dragEndSeq > previous.lastDragEndSeq
  const cancelTravel = ground !== null && (input.dragging || stopWalkingSeq > previous.lastStopWalkingSeq)
  let standstill = ground !== null && (cancelTravel || dropped || previous.standstill)
  let answeredAttendUntilMs = cancelTravel ? input.attend.untilMs : previous.answeredAttendUntilMs
  let standstillCursorX = dropped
    ? input.dragEnd?.cursorX ?? input.cursorX
    : cancelTravel ? input.cursorX : standstill ? previous.standstillCursorX : null

  // A walk to the chat follows the chat, which can still move after it opens, so she stops beside where it is now,
  // also on the frame she would arrive.
  if (chatGoal && goalX !== null && input.chat !== null)
    goalX = clampToZones(input.chat.standX, zones)

  // Distance from the root to the cursor while it is on the stage, or null.
  const cursorDistance = input.cursorOnStage && input.cursorX !== null ? Math.abs(input.cursorX - input.rootX) : null
  const stageCursorX = input.cursorOnStage ? input.cursorX : null
  // Within the stop distance a chase waits for its predicted rest point to reach the cursor, so braking carries her
  // onto it; a cursor behind her ends it at once. A visit stops short and lingers as on arrival.
  const reachedCursor = goalX !== null && cursorDistance !== null && input.cursorX !== null && (
    reason === 'approach-cursor'
      ? cursorDistance <= CHASE_STOP_LEGS * leg && restReaches(input.cursorX, input.rootX, input.restX ?? input.rootX, goalX)
      : reason === 'visit' && cursorDistance <= VISIT_STOP_LEGS * leg
  )
  // Stop walking and a drag end the goal as cancelled, even on a frame she would have arrived.
  const arrived = goalX !== null
    && !cancelTravel
    && !dropped
    && (reachedCursor || (input.locomotionMode === 'idle' && Math.abs(input.rootX - goalX) <= arrivalTolerance))

  // After a goal the user asked for arrives, only a cursor that moved since then resumes the chase, in any attend
  // window: the hold takes over from the window the request answered. A reading taken before the arrival, even one
  // that reaches her later, moves the baseline instead.
  let arrivalHold = cancelTravel || dropped ? null : previous.arrivalHold
  if (arrived && USER_GOAL_REASONS.has(reason)) {
    arrivalHold = { cursorX: stageCursorX, sinceMs: nowMs }
    answeredAttendUntilMs = null
  }
  else if (arrivalHold !== null) {
    const sampledAtMs = input.cursorSampledAtMs ?? nowMs
    if (sampledAtMs <= arrivalHold.sinceMs)
      arrivalHold = { ...arrivalHold, cursorX: stageCursorX }
    else if (stageCursorX !== null && (arrivalHold.cursorX === null || Math.abs(stageCursorX - arrivalHold.cursorX) > CHASE_STOP_LEGS * leg))
      arrivalHold = null
  }

  const attendingCursor = ground !== null
    && arrivalHold === null
    && input.attend.untilMs !== null
    && input.attend.untilMs !== answeredAttendUntilMs
    && nowMs <= input.attend.untilMs
    && input.cursorOnStage
    && input.cursorX !== null
    && (!standstill || standstillCursorX === null || Math.abs(input.cursorX - standstillCursorX) > CHASE_STOP_LEGS * leg)
  if (arrived) {
    endGoal(reachedCursor ? 'reached-cursor' : 'arrived')
    // Chases hurry; the corrective approach strolls, so its own arrival never arms a second step.
    if (reachedCursor && reason === 'approach-cursor' && goalUrgency === GOAL_URGENCY.chase)
      cursorStepPending = true
    // A walk of her own choosing has a destination worth staying at: she does not turn around after 20 seconds, but
    // stays as long as the mind drew with the errand.
    if ((reason === 'wander' || reason === 'visit') && wanderStay !== null)
      lingerUntilMs = nowMs + wanderStay.lingerSeconds * 1000
    goalX = null
    reason = 'stay'
  }
  // A free chat that moves over her home while she walks there would take her into it: the walk home ends where she is,
  // a walk home a clip holds goes, and the walk home starts again `RETURN_HOME_DELAY_MS` later once the chat has
  // cleared (issue 431).
  if (input.chat?.coversHome === true) {
    if (reason === 'return-home' && goalX !== null) {
      endGoal('cancelled')
      goalX = null
      reason = 'stay'
    }
    if (pending?.reason === 'return-home')
      pending = null
  }
  if (
    !attendingCursor
    || cursorDistance === null
    || cursorDistance > CHASE_STOP_LEGS * leg
    || (input.locomotionMode === 'idle' && cursorDistance <= STEP_ONTO_CURSOR_MIN_LEGS * leg)
  ) {
    cursorStepPending = false
  }

  // A wander Natural asks for waits until she can walk it; she never sets off again the moment another walk arrives.
  if (input.wander !== null && input.wander.seq > lastWanderSeq) {
    lastWanderSeq = input.wander.seq
    refuseWander()
    pendingWander = { seq: input.wander.seq, pick: input.wander.pick, lingerSeconds: input.wander.lingerSeconds, sinceMs: nowMs }
  }
  if (ground === null || input.roamMode !== 'roam' || arrived)
    refuseWander()

  // Performance bookkeeping. The director never starts or names clips: it accepts a request, echoes its `clipId` and
  // ends the performance on feedback, a watchdog, or a user intent.
  let performing = previous.performing
  let lastActionSeq = previous.lastActionSeq
  let actionRefusal = previous.actionRefusal
  let actionRetryAfterMs = previous.actionRetryAfterMs
  let fullEnded = false
  // A counted end is reported; the mind arms the refractory and leaves an unasked clip's end unarmed. The report
  // reaches the director again from the next frame on, so a request in this very call still passes.
  const endPerformance = (counts: boolean) => {
    if (performing === null)
      return
    const { kind, layer, source } = performing.request
    if (layer === 'full')
      fullEnded = true
    if (counts)
      reports.push({ kind: 'clip-ended', clip: kind, source })
    performing = null
  }
  // A held goal ages out after `PENDING_GOAL_TTL_MS`, but not while a full-body clip runs, and a clip that ends hands it
  // a fresh time to live.
  const pendingExpired = () => pending !== null && !fullEnded && performing?.request.layer !== 'full' && nowMs - pending.requestedAtMs >= PENDING_GOAL_TTL_MS
  const remainingMs = () => {
    if (performing === null || performing.request.loop)
      return 0
    return performing.phase === 'playing'
      ? Math.max(0, performing.request.durationMs - (nowMs - performing.sinceMs))
      : performing.request.durationMs
  }

  const feedback = input.actionFeedback
  if (performing !== null && feedback !== null && feedback.seq === performing.request.seq) {
    if (feedback.state === 'finished')
      endPerformance(true)
    else if (feedback.state === 'failed')
      endPerformance(false)
  }
  if (performing !== null && performing.phase === 'playing' && !performing.request.loop && nowMs - performing.sinceMs >= performing.request.durationMs + PERFORM_WATCHDOG_MS)
    endPerformance(true)
  const claimed = input.speaking || (input.performance.mode !== 'idle' && input.performance.mode !== 'watching')
  if (performing !== null) {
    const unasked = performing.request.source === 'idle'
    const broad = performing.request.layer === 'full' || performing.request.loop || unasked
    if (input.away)
      endPerformance(true)
    else if (broad && (input.dragging || input.attend.touchSeq > previous.lastTouchSeq))
      endPerformance(true)
    else if ((performing.request.loop || unasked) && input.attend.chatSeq > previous.lastChatSeq)
      endPerformance(true)
    else if (unasked && claimed)
      endPerformance(true)
  }

  const requested = input.actionRequest
  if (requested !== null && requested.seq > lastActionSeq) {
    lastActionSeq = requested.seq
    const isGesture = requested.kind === 'gesture'
    const refractoryUntilMs = requested.kind === 'dance' ? refractory.danceUntilMs : refractory.actionUntilMs
    const refuse = (reason: BodyActionRefusal, retryAfterMs: number | null) => {
      actionRefusal = reason
      actionRetryAfterMs = retryAfterMs
    }
    const unasked = requested.source === 'idle'
    // Any other request replaces a clip she plays unasked, before the busy rule can refuse it.
    if (!unasked && requested.clipId !== '' && performing?.request.source === 'idle')
      endPerformance(false)
    if (requested.clipId === '') {
      if (requested.source !== 'act' && !unasked)
        endPerformance(true)
    }
    else if (unasked && (performing !== null || claimed || goalX !== null || pending !== null)) {
      // Unasked clips wait for a quiet body: nothing performing, not walking, not talking, listening or thinking.
      refuse('busy', null)
    }
    else if (input.away || previous.stance === 'sleep') {
      refuse('asleep', null)
    }
    else if (input.dragging) {
      refuse('dragging', null)
    }
    // A looping debug request (the lab, QA gates) repeats a gesture on demand; it still meets the busy rule below.
    else if (isGesture && (requested.source !== 'debug' || !requested.loop) && refractory.gesture !== null && refractory.gesture.clipId === requested.clipId && nowMs < refractory.gesture.untilMs) {
      // ACT has no answer channel: the gesture is dropped without a retry time.
      refuse('refractory', null)
    }
    else if (!isGesture && nowMs < refractoryUntilMs) {
      refuse('refractory', refractoryUntilMs - nowMs)
    }
    else if (performing !== null && (performing.request.layer === 'full' || isGesture)) {
      refuse('busy', remainingMs())
    }
    else if (inWing && !isGesture) {
      // A clip that stops her would play where no display shows her; she is busy until she reaches a zone.
      refuse('busy', null)
    }
    else {
      // An upper performance gives way to an action or a dance.
      performing = null
      actionRefusal = null
      actionRetryAfterMs = null
      if (isGesture) {
        reports.push({ kind: 'gesture-clip', clipId: requested.clipId, source: requested.source })
        performing = { request: requested, phase: 'playing', sinceMs: nowMs }
      }
      else {
        // The walk resumes after the clip: the goal in progress waits as a pending goal (a newer pending goal wins).
        if (goalX !== null) {
          pending ??= { x: goalX, urgency: goalUrgency, reason, chat: chatGoal, requestedAtMs: nowMs }
          endGoal('held')
          goalX = null
          goalSinceMs = null
          reason = 'stay'
        }
        performing = { request: requested, phase: 'settling', sinceMs: nowMs }
      }
    }
  }

  // A full-body clip waits for the body to be clear: standing, not walking, not speaking.
  if (performing !== null && performing.phase === 'settling') {
    if (input.speaking || input.performance.mode === 'talking') {
      // Held without a timeout; the stand and idle timeouts count from the moment she stops.
      performing = { ...performing, sinceMs: nowMs }
    }
    else {
      const standOk = previous.stance === 'stand' && (previous.stanceSinceMs === null || nowMs - previous.stanceSinceMs >= STAND_SETTLE_MS)
      const idleOk = input.locomotionMode === 'idle'
      if ((standOk && idleOk) || nowMs - performing.sinceMs >= SETTLE_TIMEOUT_MS)
        performing = { ...performing, phase: 'playing', sinceMs: nowMs }
    }
  }
  const forceStand = performing !== null && performing.request.kind !== 'gesture'

  // A full-body clip also holds the idle clock, so the idle-to-sit timer cannot run under a dance.
  const idleSinceMs = performing?.request.layer === 'full'
    ? nowMs
    : input.performance.mode === 'idle'
      ? previous.idleSinceMs ?? nowMs
      : null

  const mayRest = ground === null || (input.locomotionMode === 'idle' && atHome)
  // A held goal or an asked wander stands the character up so the goal can be issued.
  const wakeForGoal = ground !== null
    && !input.away
    && (previous.pendingGoal !== null || (pendingWander !== null && input.performance.mode === 'idle'))

  // Natural decides that she settles in or sleeps; the director realises it with the stance clip, or with the
  // procedural rest or doze when the slot is empty, and refuses it while a performance, a goal or a walk needs her up.
  let desiredStance: BodyIntent['stance'] = 'stand'
  let rest: BodyIntent['rest'] = 'none'
  if (forceStand) {
    // A performance stands her up and holds the stand.
  }
  else if (input.idle.asleep) {
    if (mayRest && input.slots.sleep)
      desiredStance = 'sleep'
    else if (mayRest)
      rest = 'doze'
  }
  else if (input.idle.settled && !wakeForGoal && mayRest && input.performance.mode === 'idle') {
    if (input.slots.sit)
      desiredStance = 'sit'
    else
      rest = 'rest'
  }

  let stance = previous.stance
  let stanceSinceMs = previous.stanceSinceMs
  if (desiredStance !== stance) {
    const currentStanceSlotMissing = (stance === 'sit' && !input.slots.sit)
      || (stance === 'sleep' && !input.slots.sleep)
    const dwellElapsed = stanceSinceMs === null || nowMs - stanceSinceMs >= STANCE_MIN_DWELL_MS
    // A performance is not held back by the stance dwell.
    if (currentStanceSlotMissing || dwellElapsed || forceStand) {
      stance = desiredStance
      stanceSinceMs = nowMs
    }
  }

  // Event requests: later sources win (debug over tool over chat).
  let request: BodyGoalRequest | null = null
  if (input.attend.chatOpenSeq > previous.lastChatOpenSeq && ground !== null && input.chat !== null) {
    request = {
      x: clampToZones(input.chat.standX, zones),
      urgency: GOAL_URGENCY.approachChat,
      reason: 'approach-chat',
      chat: true,
    }
  }

  const tool = input.toolRequest
  if (tool !== null && tool.seq > previous.lastToolSeq) {
    const isLook = tool.kind === 'look-at'
    const untilMs = isLook ? refractory.lookToolUntilMs : refractory.moveToolUntilMs
    const unavailable = !isLook && (ground === null || (tool.kind === 'come-here' && input.chat === null))
    // A move tool that names a new destination for the user's latest walk, the one a closed gate holds before the one she
    // walks, replaces it inside the move refractory (issue 465). A repeat of that walk, a request once it has ended, and
    // one on the frame Stop walking or a drag ends it still wait, and so does one on the frame a held walk ages out.
    const held = pendingExpired() ? null : pending
    const journeyX = held?.reason === 'tool'
      ? (held.chat && input.chat !== null ? clampToZones(input.chat.standX, zones) : held.x)
      : goalX !== null && reason === 'tool'
        ? goalX
        : null
    const destinationX = isLook || unavailable
      ? null
      : clampToZones(tool.kind === 'come-here' && input.chat !== null ? input.chat.standX : input.homeX, zones)
    const redirects = !cancelTravel && !dropped && journeyX !== null && destinationX !== null && Math.abs(destinationX - journeyX) > arrivalTolerance
    if (nowMs < untilMs && !redirects) {
      toolRefused = true
      toolRetryAfterMs = untilMs - nowMs
      toolRefusalReason = 'refractory'
    }
    else if (unavailable) {
      toolRefused = true
      toolRetryAfterMs = 0
      toolRefusalReason = ground === null ? 'no-world' : 'chat-closed'
    }
    else {
      toolRefused = false
      toolRetryAfterMs = null
      toolRefusalReason = null
      if (isLook) {
        reports.push({ kind: 'tool-accepted', tool: tool.kind })
        lookOverride = { seq: tool.seq, target: tool.target ?? 'camera', untilMs: nowMs + LOOK_OVERRIDE_MS }
      }
      else if (ground !== null) {
        // A move tool is a user intent: it ends a looping clip. A one-shot plays on with the goal pending.
        if (performing?.request.loop)
          endPerformance(true)
        reports.push({ kind: 'tool-accepted', tool: tool.kind })
        // Come-here stops where an unfolded chat does: the same stand spot.
        request = tool.kind === 'come-here' && input.chat !== null
          ? { x: clampToZones(input.chat.standX, zones), urgency: GOAL_URGENCY.tool, reason: 'tool', chat: true }
          : { x: clampToZones(input.homeX, zones), urgency: GOAL_URGENCY.tool, reason: 'tool' }
      }
    }
  }

  if (input.debugGoal !== null && input.debugGoal.seq > previous.lastDebugSeq && ground !== null) {
    request = { x: clampToZones(input.debugGoal.x, zones), urgency: input.debugGoal.urgency, reason: 'debug' }
  }

  if (request !== null)
    pending = { ...request, requestedAtMs: nowMs }
  if (pendingExpired())
    pending = null
  else if (fullEnded && pending !== null)
    pending = { ...pending, requestedAtMs: nowMs }
  if (cancelTravel || dropped) {
    // The goal she walks and the one a clip holds go together, so a Stop clip later has no walk to release.
    endGoal('cancelled')
    goalX = null
    goalSinceMs = null
    reason = 'stay'
    pending = null
    cursorStepPending = false
    lingerUntilMs = 0
    wanderStay = null
    refuseWander()
  }
  // Her body is free to walk: on the ground, standing, with no drag and no clip holding her root or her whole body.
  const bodyFree = ground !== null
    && !input.dragging
    && stance === 'stand'
    && !input.clipOwnsRoot
    && performing?.request.layer !== 'full'
  const gateOpen = bodyFree && !input.speaking && input.performance.mode !== 'talking'
  let issued = false
  const canIssue = () => gateOpen && !issued && (goalX === null || goalSinceMs === null || nowMs - goalSinceMs >= GOAL_MIN_DWELL_MS)
  // The user's own request answers at once: locomotion redirects her at her first safe support. Speech holds back a walk
  // she has not started, never a change to one under way.
  const canIssueRequest = (goal: BodyGoalRequest) => USER_GOAL_REASONS.has(goal.reason) ? (gateOpen || (bodyFree && goalX !== null)) && !issued : canIssue()
  const issue = (goal: BodyGoalRequest) => {
    endGoal('replaced')
    cursorStepPending = false
    // Any other goal takes her away from where a wander took her, the walk home included.
    if (goal.reason !== 'wander' && goal.reason !== 'visit')
      wanderStay = null
    goalX = goal.x
    goalUrgency = goal.urgency
    reason = goal.reason
    chatGoal = goal.chat === true
    goalSinceMs = nowMs
    lastReasonMs = nowMs
    issued = true
    // Walking back onto a display she was left off is not a new journey, so it does not end the standstill.
    if (goal.reason !== 'enter-stage')
      standstill = false
    if (!standstill)
      standstillCursorX = null
    // The user's own walk answers the attend window open now, so a chase it asked for cannot follow a walk that Stop
    // walking or a drag ends, or one another goal replaces. Its own arrival sets a new hold, so it ends the old one.
    if (USER_GOAL_REASONS.has(goal.reason)) {
      answeredAttendUntilMs = input.attend.untilMs
      arrivalHold = null
    }
  }

  if (pending !== null && canIssueRequest(pending)) {
    // A walk to the chat that waited goes to where the chat is now.
    issue(pending.chat && input.chat !== null ? { ...pending, x: clampToZones(input.chat.standX, zones) } : pending)
    pending = null
  }

  // D16: wait for the braking slide to finish, then spend the chase's one correction before any new idle goal.
  if (cursorStepPending && !arrived && goalX === null && pending === null && input.locomotionMode === 'idle' && input.cursorX !== null && canIssue())
    issue({ x: clampToZones(input.cursorX, zones), urgency: GOAL_URGENCY.cursorStep, reason: 'approach-cursor' })

  const chasing = attendingCursor
    && input.cursorX !== null
    && Math.abs(input.cursorX - input.rootX) > CHASE_STOP_LEGS * leg
  // The chase never replaces a walk the user asked for; it waits for that walk to arrive (`arrivalHold`).
  const userGoal = goalX !== null && USER_GOAL_REASONS.has(reason)
  if (chasing && !userGoal && ground !== null && input.cursorX !== null && pending === null && canIssue()) {
    const chaseX = clampToZones(input.cursorX - Math.sign(input.cursorX - input.rootX) * CHASE_STOP_LEGS * leg, zones)
    const sameGoal = reason === 'approach-cursor' && goalX !== null && Math.abs(chaseX - goalX) <= arrivalTolerance
    if (!sameGoal && Math.abs(chaseX - input.rootX) > arrivalTolerance)
      issue({ x: chaseX, urgency: GOAL_URGENCY.chase, reason: 'approach-cursor' })
  }

  if (
    ground !== null
    && pending === null
    && goalX === null
    && canIssue()
    && !chasing
    && nowMs - lastReasonMs >= RETURN_HOME_DELAY_MS
    && nowMs >= lingerUntilMs
    && !atHome
    && !standstill
    // A free chat over her home would take her into it: she stays where she is until it clears (issue 431).
    && input.chat?.coversHome !== true
  ) {
    issue({ x: clampToZones(input.homeX, zones), urgency: GOAL_URGENCY.returnHome, reason: 'return-home' })
  }
  // A stay that ends at home needs no walk home.
  if (wanderStay !== null && goalX === null && nowMs >= lingerUntilMs && atHome)
    wanderStay = null

  // A root at rest in a wing is unseen, so she walks to the nearest zone. Issuing here also keeps a wander from starting there.
  if (inWing && input.reach !== undefined && pending === null && goalX === null && input.locomotionMode === 'idle' && canIssue())
    issue({ x: clampToZones(input.rootX, input.reach), urgency: GOAL_URGENCY.enterStage, reason: 'enter-stage' })

  const watching = input.performance.mode === 'watching'
  if (
    ground !== null
    && pendingWander !== null
    && (input.performance.mode === 'idle' || watching)
    && goalX === null
    && canIssue()
  ) {
    const asked = pendingWander
    // A cursor already within a visit's stop distance is a visit that has arrived: she stays where she is.
    const visitInPlace = cursorDistance !== null && cursorDistance <= VISIT_STOP_LEGS * leg
    const arriveInPlace = () => {
      lingerUntilMs = nowMs + asked.lingerSeconds * 1000
      lastReasonMs = nowMs
      issued = true
    }
    // Where the user is working, as far as the cursor shows it. A visit stops short of it on her side and stays on
    // the ground she stands on, like a wander.
    const cursorVisitX = input.cursorOnStage && input.cursorX !== null
      ? clampToGround(input.cursorX - Math.sign(input.cursorX - input.rootX) * VISIT_STOP_LEGS * leg, ground)
      : null
    const visitX = cursorVisitX !== null && Math.abs(cursorVisitX - input.rootX) >= WANDER_FLOOR_LEGS * leg ? cursorVisitX : null
    if (watching) {
      // While the user is active she only ever walks over to them; an aimless stroll would ignore them. Without a
      // place to visit the wander waits until they pause.
      if (visitInPlace)
        arriveInPlace()
      else if (visitX !== null)
        issue({ x: visitX, urgency: GOAL_URGENCY.visit, reason: 'visit' })
    }
    else {
      const visiting = (visitInPlace || visitX !== null) && asked.pick < VISIT_SHARE
      if (visiting && visitInPlace) {
        arriveInPlace()
      }
      else if (visiting && visitX !== null) {
        issue({ x: visitX, urgency: GOAL_URGENCY.visit, reason: 'visit' })
      }
      else {
        const longestSide = Math.max(input.rootX - ground.minX, ground.maxX - input.rootX)
        const minDistance = longestSide > WANDER_MIN_LEGS * leg
          ? WANDER_MIN_LEGS * leg
          : Math.max(WANDER_FLOOR_LEGS * leg, longestSide / 2)
        const leftLength = Math.max(0, input.rootX - minDistance - ground.minX)
        const rightLength = Math.max(0, ground.maxX - (input.rootX + minDistance))
        if (leftLength + rightLength > 0) {
          const draw = drawRandom(rngState)
          rngState = draw.state
          const offset = draw.value * (leftLength + rightLength)
          const x = offset < leftLength
            ? ground.minX + offset
            : input.rootX + minDistance + (offset - leftLength)
          issue({ x, urgency: GOAL_URGENCY.wander, reason: 'wander' })
        }
      }
      // Without room to wander, the request is spent like a refused act.
      if (!issued)
        refuseWander()
    }
    if (issued) {
      wanderAnswer = { seq: asked.seq, accepted: true }
      wanderStay = { seq: asked.seq, lingerSeconds: asked.lingerSeconds }
      pendingWander = null
    }
  }
  if (pendingWander !== null && nowMs - pendingWander.sinceMs >= PENDING_GOAL_TTL_MS)
    refuseWander()

  if (goalX !== null || chasing || pending !== null)
    lastReasonMs = nowMs

  const arriveFacing = reason === 'approach-chat' && goalX !== null && input.chat !== null
    ? Math.sign(input.chat.x - goalX) * (Math.PI / 4)
    : 0

  return {
    intent: {
      stance,
      rest,
      look: lookOverride === null ? null : { seq: lookOverride.seq, target: lookOverride.target, holdMs: LOOK_OVERRIDE_MS },
      facingYaw: 0,
      locomotion: ground === null
        ? { homeX: input.homeX, goalX: null, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'stay' }
        : {
            homeX: input.homeX,
            goalX,
            // Standing still keeps no hurry from the goal she reached.
            urgency: goalX === null ? WALK_URGENCY : goalUrgency,
            arriveFacing,
            reason,
            // Only the one corrective approach strolls; every chase hurries.
            ...(goalX !== null && reason === 'approach-cursor' && goalUrgency === GOAL_URGENCY.cursorStep ? { step: 'sidestep' as const } : {}),
          },
      action: performing === null
        ? null
        : { seq: performing.request.seq, clipId: performing.request.clipId, layer: performing.request.layer, loop: performing.request.loop, phase: performing.phase },
    },
    reports,
    memory: {
      nowMs,
      idleSinceMs,
      stance,
      stanceSinceMs,
      goalX,
      goalSinceMs,
      goalUrgency,
      reason,
      cursorStepPending,
      pendingGoal: pending,
      lastChatOpenSeq: Math.max(previous.lastChatOpenSeq, input.attend.chatOpenSeq),
      lastTouchSeq: Math.max(previous.lastTouchSeq, input.attend.touchSeq),
      lastChatSeq: Math.max(previous.lastChatSeq, input.attend.chatSeq),
      lastToolSeq: tool !== null ? Math.max(previous.lastToolSeq, tool.seq) : previous.lastToolSeq,
      lastDebugSeq: input.debugGoal !== null ? Math.max(previous.lastDebugSeq, input.debugGoal.seq) : previous.lastDebugSeq,
      toolRefused,
      toolRetryAfterMs,
      toolRefusalReason,
      performing,
      lastActionSeq,
      actionRefusal,
      actionRetryAfterMs,
      lastReasonMs,
      lastWanderSeq,
      pendingWander,
      wanderAnswer,
      lingerUntilMs,
      wanderStay,
      rngState,
      lookOverride,
      lastStopWalkingSeq: Math.max(previous.lastStopWalkingSeq, stopWalkingSeq),
      lastDragEndSeq: Math.max(previous.lastDragEndSeq, dragEndSeq),
      standstill,
      answeredAttendUntilMs,
      standstillCursorX,
      arrivalHold,
      goalEnd,
      chatGoal: goalX !== null && chatGoal,
    },
  }
}
