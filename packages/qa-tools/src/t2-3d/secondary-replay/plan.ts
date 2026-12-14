import { SECONDARY_MAX_SUBSTEPS, SECONDARY_SUBSTEP } from '@proj-airi/motion-driver-humanoid/secondary-solver'

/** The display rates a recording is replayed at, updates per second. */
export const REPLAY_RATES = [30, 60, 144] as const
export type ReplayRate = typeof REPLAY_RATES[number]
/** The rate every other rate is compared against. */
export const REFERENCE_RATE = 60

/**
 * The #331 walk transition recipes. Each one replays the recording on its own with one event at `TRANSITION_AT` scored
 * seconds, and `none` replays it without one.
 *
 * - `stall-live`: one 100 ms frame interval through the live pipeline, which plays on by its capped delta.
 * - `stall-direct`: one 100 ms frame whose pose advances 100 ms and whose service delta is 100 ms, past the pipeline's caps.
 * - `pause`: playback to the first common sample after the event, no update for one second, then the next update with
 *   an ordinary frame interval, showing that sample's recording time at every rate.
 * - `seek-forward`, `seek-backward`: pose and root jump one second along the recording; the scene asks for a reset.
 * - `cut`: the pose jumps half a second ahead while the root keeps its place; the scene asks for a reset.
 * - `wrap`: a mixer loop wraps, the pose returns to the start of a two-second loop, and the pipeline resets on the loop.
 * - `teleport`: the root moves one bind height along the ground line; the scene asks for a reset, as the app does today.
 * - `carry-teleport`: `teleport` one substep fraction after a frame half a substep late, so the solver carries time into it.
 * - `teleport-no-reset`: `teleport` without the reset: an injected fault in which the solver sweeps across the jump.
 */
export const REPLAY_RECIPES = ['none', 'stall-live', 'stall-direct', 'pause', 'seek-forward', 'seek-backward', 'cut', 'wrap', 'teleport', 'carry-teleport', 'teleport-no-reset'] as const
export type ReplayRecipe = typeof REPLAY_RECIPES[number]

export function isReplayRecipe(value: string): value is ReplayRecipe {
  return (REPLAY_RECIPES as readonly string[]).includes(value)
}

/** Scored seconds at which a recipe's event happens. */
export const TRANSITION_AT = 2
/** Seconds of playback observed after the recovery clock starts. */
export const RECOVERY_SECONDS = 5
/** Seconds observed before the recovery clock starts. */
export const LEAD_SECONDS = 1
/** Common elapsed samples fall on every sixth of a second: a whole number of updates at every replay rate. */
export const SAMPLES_PER_SECOND = 6
export const STALL_SECONDS = 0.1
export const PAUSE_SECONDS = 1
export const SEEK_SECONDS = 1
export const CUT_SECONDS = 0.5
/** The loop `wrap` wraps: it starts at scored second 0, so the pose returns `TRANSITION_AT` seconds. */
export const WRAP_SECONDS = TRANSITION_AT

/** An event the replay applies on one update, before the pipeline steps. */
export type ReplayEvent
  = | { readonly kind: 'stall-live' }
    | { readonly kind: 'stall-direct' }
    | { readonly kind: 'resume' }
    | { readonly kind: 'jump', readonly reason: 'seek' | 'cut' | 'wrap', readonly pose: number, readonly root: number }
    | { readonly kind: 'teleport', readonly reset: boolean }

export interface PlannedUpdate {
  /** Elapsed time of the update since the replay's first update, seconds. */
  readonly wall: number
  /** The frame interval the pipeline gets, seconds. */
  readonly interval: number
  readonly event: ReplayEvent | null
}

/** Where the replay should be when the recovery clock starts: the event's destination. */
export interface PlannedDestination {
  /** Recording time of the pose. */
  readonly pose: number
  /** Recording time of the mesh's own transform. */
  readonly root: number
  /** Whether the root is moved by a teleport from here on. */
  readonly teleported: boolean
}

export interface ReplayPlan {
  readonly recipe: ReplayRecipe
  readonly rate: number
  readonly updates: readonly PlannedUpdate[]
  /** The update on which the event happens; for a pause, the last update before it. */
  readonly eventUpdate: number
  /** The update at which the recovery clock starts: the event's own update, the end of a stall, or the resume. */
  readonly zeroUpdate: number
  readonly destination: PlannedDestination
  /**
   * The event's time on the regular grid, the same at every rate. Common samples before the recovery clock starts count
   * back from it, so they fall on regular updates at every rate although a stall, a pause or a late frame shifts the
   * clock after it.
   */
  readonly leadWall: number
  /** For a stall, the update before it and where its pose was: the stall's first endpoint. */
  readonly before: { readonly update: number, readonly pose: number } | null
}

/**
 * Plans the updates of one replay: an update at every `1 / rate` seconds from 0, the recipe's event at the update at
 * `warmup + TRANSITION_AT` seconds, and updates until `RECOVERY_SECONDS` after the recovery clock starts. The first
 * update shows recording time 0. The pose plays on by the pipeline's delta from the second update on, so before any
 * event the update at elapsed time `t` shows recording time `t`, at every rate.
 *
 * `steps` are recording times at which the pose steps. One that falls between this rate's updates before the event
 * gets an update of its own, so every rate shows the step at the same instant and no solver step spans it. A step that
 * any other ordinary update would span, on the recording times the recipe shows, is refused.
 */
export function planReplay(recipe: ReplayRecipe, rate: number, warmup: number, steps: readonly number[] = []): ReplayPlan {
  if (!Number.isInteger(rate / SAMPLES_PER_SECOND) || !Number.isInteger(warmup * SAMPLES_PER_SECOND))
    throw new RangeError(`rate ${rate} or warm-up ${warmup} s does not put an update on every common sample`)
  const at = warmup + TRANSITION_AT
  const eventIndex = Math.round(at * rate)
  const step = 1 / rate
  const updates: PlannedUpdate[] = []
  const push = (wall: number, interval: number, event: ReplayEvent | null = null) => updates.push({ wall, interval, event })
  // Regular updates up to the one before the event's, by index so no time accumulates rounding.
  const lastRegular = recipe === 'carry-teleport' ? eventIndex - 2 : eventIndex - 1
  const onGrid = (time: number) => Math.abs(time * rate - Math.round(time * rate)) < 1e-6
  const offGrid = [...new Set(steps.filter(time => !onGrid(time)))].sort((a, b) => a - b)
  const walls = [...Array.from({ length: lastRegular + 1 }, (_, k) => k * step), ...offGrid.filter(time => time > 0 && time < lastRegular * step)].sort((a, b) => a - b)
  walls.forEach((wall, k) => push(wall, k === 0 ? step : wall - walls[k - 1]))
  let zeroWall: number
  let destination: PlannedDestination = { pose: at, root: at, teleported: false }
  let before: ReplayPlan['before'] = null
  let eventUpdate: number
  let zeroUpdate: number
  switch (recipe) {
    case 'none':
    case 'seek-forward':
    case 'seek-backward':
    case 'cut':
    case 'wrap':
    case 'teleport':
    case 'teleport-no-reset': {
      const event: ReplayEvent | null = recipe === 'none'
        ? null
        : recipe === 'seek-forward'
          ? { kind: 'jump', reason: 'seek', pose: at + SEEK_SECONDS, root: at + SEEK_SECONDS }
          : recipe === 'seek-backward'
            ? { kind: 'jump', reason: 'seek', pose: at - SEEK_SECONDS, root: at - SEEK_SECONDS }
            : recipe === 'cut'
              ? { kind: 'jump', reason: 'cut', pose: at + CUT_SECONDS, root: at }
              : recipe === 'wrap'
                ? { kind: 'jump', reason: 'wrap', pose: at - WRAP_SECONDS, root: at }
                : { kind: 'teleport', reset: recipe === 'teleport' }
      push(at, step, event)
      eventUpdate = zeroUpdate = updates.length - 1
      zeroWall = at
      if (event?.kind === 'jump')
        destination = { pose: event.pose, root: event.root, teleported: false }
      else if (event?.kind === 'teleport')
        destination = { ...destination, teleported: true }
      break
    }
    case 'stall-live':
    case 'stall-direct': {
      push(at, step)
      before = { update: updates.length - 1, pose: at }
      eventUpdate = updates.length
      zeroWall = at + STALL_SECONDS
      push(zeroWall, STALL_SECONDS, { kind: recipe })
      zeroUpdate = updates.length - 1
      // Live playback advances by the pipeline's 50 ms cap; the direct stall supplies the whole 100 ms.
      const advance = recipe === 'stall-live' ? STALL_SECONDS / 2 : STALL_SECONDS
      destination = { pose: at + advance, root: at + advance, teleported: false }
      break
    }
    case 'pause': {
      // Play on to the first common sample after the event, so every rate pauses on its own last update before it and
      // resumes on that sample's recording time: the recovery compares the same poses at every rate.
      const resume = at + 1 / SAMPLES_PER_SECOND
      for (let k = eventIndex; k < eventIndex + rate / SAMPLES_PER_SECOND; k++)
        push(k * step, step)
      eventUpdate = updates.length - 1
      zeroWall = updates[eventUpdate].wall + PAUSE_SECONDS
      // The render loop keeps its frame clock while paused, so the resume gets an ordinary interval.
      push(zeroWall, step, { kind: 'resume' })
      zeroUpdate = updates.length - 1
      destination = { pose: resume, root: resume, teleported: false }
      break
    }
    case 'carry-teleport': {
      // One frame half a substep late leaves the solver carrying time into the teleport.
      const late = SECONDARY_SUBSTEP / 2
      push(at - step + late, step + late)
      zeroWall = at + late
      push(zeroWall, step, { kind: 'teleport', reset: true })
      eventUpdate = zeroUpdate = updates.length - 1
      destination = { pose: zeroWall, root: zeroWall, teleported: true }
      break
    }
  }
  const total = Math.round(RECOVERY_SECONDS * rate)
  for (let j = 1; j <= total; j++)
    push(zeroWall + j * step, step)
  // The recording time each update shows: the elapsed time before the recovery clock, and the destination's time plus
  // the time since the recovery clock from it on. A step inside one ordinary advance after the inserted ones would show
  // at a different instant at each rate.
  const shows = updates.map((update, k) => k < zeroUpdate ? update.wall : destination.pose + update.wall - zeroWall)
  for (let k = 1; k < updates.length; k++) {
    const [from, to] = [shows[k - 1], shows[k]]
    if (to - from > 1e-9 && to - from <= updates[k].interval + 1e-9) {
      const inside = steps.find(time => time > from + 1e-9 && time < to - 1e-9)
      if (inside !== undefined)
        throw new RangeError(`the step at ${inside} s falls inside the ${rate} Hz update ${k}, from ${from} s to ${to} s of the recording`)
    }
  }
  return { recipe, rate, updates, eventUpdate, zeroUpdate, leadWall: at, destination, before }
}

/** What the solver owes and carries after one update, as `SecondarySolver.step` counts it. */
export interface CarryStep {
  readonly substeps: number
  readonly capped: boolean
  readonly carry: number
}

/**
 * The solver's substep count and carry after an update of `delta` seconds that starts with `carry` owed: whole substeps
 * of the owed time, at most `SECONDARY_MAX_SUBSTEPS`, the rest carried. A capped update drops the rest. It mirrors
 * `SecondarySolver.step` so a replay can show the carry the solver keeps private, and checks itself against the
 * substeps the service reports.
 */
export function carryStep(carry: number, delta: number): CarryStep {
  const owed = carry + (Number.isFinite(delta) && delta > 0 ? delta : 0)
  const substeps = Math.floor(owed / SECONDARY_SUBSTEP + 1e-9)
  if (substeps > SECONDARY_MAX_SUBSTEPS)
    return { substeps: SECONDARY_MAX_SUBSTEPS, capped: true, carry: 0 }
  return { substeps, capped: false, carry: Math.max(owed - substeps * SECONDARY_SUBSTEP, 0) }
}

/** The same plan with its teleport left out: the control a teleport's replay is compared with. */
export function withoutTeleport(plan: ReplayPlan): ReplayPlan {
  return {
    ...plan,
    updates: plan.updates.map(update => update.event?.kind === 'teleport' ? { ...update, event: null } : update),
    destination: { ...plan.destination, teleported: false },
  }
}
