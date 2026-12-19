import type { Foot, Track, TravelEntry, TravelFeatures, TravelIndex, Vec3 } from '@proj-airi/motion-library'

import { chains, SMALL_TURN, successorRoles } from '@proj-airi/motion-library'

import { dot3, wrapAngle } from './math'

/** Where a decision stands: the live pose's travel features, the goal seen from the hips, and how she has been moving. */
export interface TravelQuery {
  /** `rest`, or the role of the entry that just ended. */
  from: 'rest' | TravelEntry['role']
  /** The entry that just ended, for continuation and repetition; null at rest. While redirecting, the entry that plays. */
  current: TravelEntry | null
  /** Features of the live pose, measured in her heading frame. */
  pose: TravelFeatures
  /** The hips' sideways offset from the middle of the ankles, toward her left, in leg lengths. */
  lean: number
  /** Distance to the goal along her heading and the turn it needs, or null without a goal. */
  goal: { distance: number, heading: number, urgency: number } | null
  /** How many entries of the current style she has played in a row. */
  repeats: number
  /**
   * The goal changed just after a heel strike, while the entry that plays still matches the stride it began as. Only
   * entries that begin the same way may take over at the same phase; keeping the current entry is a candidate.
   */
  redirect?: boolean
  /**
   * For each step from a stance, by entry id, how far the point its turn pivots on lies from its planted ankle as it
   * begins, in her heading frame: the planted foot's ball or heel. An entry without one pivots on the ankle.
   */
  pivotOffsets?: ReadonlyMap<string, readonly [number, number]>
  /**
   * How far the turn she takes once she has stopped carries her hips along her heading, for an entry that ends at rest
   * and the heading she ends it on, radians from her heading now. Without it she takes no turn after she arrives.
   */
  settle?: (entry: TravelEntry, heading: number) => number
}

/**
 * Why a candidate cannot play. `unreached` refuses keeping still at rest when an entry would bring her within
 * `ARRIVE_TOLERANCE` of a goal she has not reached, so a reachable goal is never left waiting. `imprecise` refuses, from
 * rest, a way that ends further than `PRECISE` from the goal while another way ends within it.
 */
export type CandidateRejection = 'role' | 'pose' | 'support' | 'facing' | 'unreached' | 'imprecise'

export interface TravelCandidate {
  /** An index entry, or `continue` to keep the motion that plays (rest, or the end of a stop). */
  id: string
  cost: number
  terms: Partial<Record<'pose' | 'speed' | 'load' | 'trajectory' | 'time' | 'facing' | 'pivot' | 'approach' | 'style' | 'continuation' | 'repetition' | 'variety' | 'reversal', number>>
  rejected?: CandidateRejection
}

export interface TravelChoice {
  /** The chosen entry; null keeps the current motion (rest, or the entry that plays while redirecting). */
  entry: TravelEntry | null
  candidates: TravelCandidate[]
  /** The stride-length scale that lands the plan on the goal. */
  warp: number
  /** The turn to blend in over the entry's turn window, radians toward her left. */
  steer: number
  /** Why no entry could be chosen although a goal is pending; the performer stays at rest and reports it. */
  fallback: 'needs-turn' | 'too-near' | 'no-compatible-entry' | null
}

/** A goal closer than this along her heading counts as reached. */
export const ARRIVE_TOLERANCE = 0.2

/** How near a planned way must end to the goal, leg lengths, for her to set out on it from rest before a quicker one. */
const PRECISE = 0.02

/** How much longer a way that lands on the goal may take than the quickest way before it counts as a detour. */
const DETOUR_SECONDS = 1.5
/** A start does not set off toward a goal further round than this; she turns on the spot first. */
export const MAX_START_HEADING = (100 * Math.PI) / 180
/** An entry that can turn this far is a pivot, chosen for turning. */
const PIVOT_TURN = Math.PI / 4
/** A goal further round than this from her heading, radians, makes a walking body brake instead of striding on. */
export const BRAKE_HEADING = Math.PI / 2.4
/** A stride's length may stretch or shrink this much to land on the goal. */
export const MAX_WARP = 0.1
/**
 * A single step from rest to rest keeps no stride's rhythm, so its length may stretch this much, and shrink down to the
 * half step within which she stays where she is.
 */
const STEP_WARP = 0.3
const STEP_SHRINK = 0.5

/**
 * How many steps of this length cover what is left with the least miss, and the length each takes, stretched or shrunk
 * within its warp. `carry` is how far each later step's planted foot already stands ahead, where the last step left it.
 */
function stepShare(left: number, distance: number, carry: number): { steps: number, share: number } {
  const share = (steps: number) => Math.min(distance * (1 + STEP_WARP), Math.max(distance * (1 - STEP_SHRINK), (left - (steps - 1) * carry) / steps))
  const miss = (steps: number) => Math.abs(left - steps * share(steps) - (steps - 1) * carry)
  const near = Math.max(1, Math.round(left / (distance + carry)))
  const steps = miss(near + 1) < miss(near) ? near + 1 : near
  return { steps, share: share(steps) }
}

/** How far a step's planted foot stands ahead of where it expects when the same step follows it. */
function stepCarry(entry: TravelEntry): number {
  return stepShift(entry.exit, entry, 0, undefined).z
}

/** How far an entry's length may shrink and stretch. */
function warpRange(entry: TravelEntry): [number, number] {
  return entry.role === 'step' && entry.distance > 0 ? [STEP_SHRINK, STEP_WARP] : [MAX_WARP, MAX_WARP]
}

const WEIGHTS = { pose: 4, speed: 0.5, load: 0.6, trajectory: 3, time: 0.25, facing: 0.3, pivot: 0.15, approach: 0.1, style: 0.4, continuation: 0.05, repetition: 0.03, variety: 0.06, reversal: 10 }

/** Short strides belong to the approach: further from the goal than this, in leg lengths, they cost more. */
const APPROACH = 1.5

/** The style family of an entry: its id without the stepping foot. */
export function styleOf(id: string): string {
  return id.replace(/-(?:left|right)$/, '')
}

/** How much energy a style carries, against the goal's urgency. Styles within the band of the urgency cost nothing. */
const STYLE_ENERGY: Record<string, number> = {
  'walk-stride': 0.5,
  'walk-stride-lively': 0.7,
  'walk-stride-short': 0.3,
  'walk-stride-shorten': 0.4,
  'walk-stride-lengthen': 0.4,
}
const STYLE_BAND = 0.15

function poseDistance(a: TravelFeatures, b: TravelFeatures): number {
  return Math.hypot(a.left[0] - b.left[0], a.left[1] - b.left[1]) + Math.hypot(a.right[0] - b.right[0], a.right[1] - b.right[1])
}

function clampTurn(entry: TravelEntry, heading: number): number {
  return Math.max(-entry.turn.max, Math.min(entry.turn.max, heading))
}

/** An entry that turns her on the spot: it swings her round its planted foot without carrying her anywhere. */
export function turnsInPlace(entry: TravelEntry): boolean {
  return entry.role === 'step' && entry.distance === 0 && entry.turn.max > SMALL_TURN
}

/**
 * Where turning `turn` radians about `pivot` carries her hips: the performer swings a step from a stance round the planted
 * foot's pivot, so the hips orbit it. `pivot` and the result are in her heading frame at the decision, +X her left and +Z
 * ahead, leg lengths from the hips.
 */
export function pivotShift(pivot: readonly [number, number], turn: number): { x: number, z: number } {
  const [px, pz] = pivot
  const turned = turnVector(px, pz, turn)
  return { x: px - turned.x, z: pz - turned.z }
}

/** A vector in a heading frame, seen from a frame turned `turn` radians the other way, as `advance` turns a heading. */
export function turnVector(x: number, z: number, turn: number): { x: number, z: number } {
  const cos = Math.cos(turn)
  const sin = Math.sin(turn)
  return { x: x * cos + z * sin, z: -x * sin + z * cos }
}

/**
 * The point a step from `stance` turns about, relative to her hips in her heading frame: the planted foot's ankle and,
 * from `offsets`, the step's own offset from it to the pivot.
 */
export function stepPivot(stance: Pick<TravelFeatures, 'left' | 'right'>, entry: TravelEntry, offsets: ReadonlyMap<string, readonly [number, number]> | undefined): readonly [number, number] {
  const [x, z] = entry.foot === 'left' ? stance.right : stance.left
  const offset = offsets?.get(entry.id) ?? [0, 0]
  return [x + offset[0], z + offset[1]]
}

/**
 * Where a step from `stance` leaves her hips, beyond its own distance: the performer lays the step down from where her
 * planted foot really stands, which moves it by that foot's difference from the step's own stance, and then swings her
 * round the step's own pivot by `turn`. A turn on the spot keeps that foot down throughout, so the hips end where its
 * exit puts them from it, which may differ from where its entry did. In her heading frame, leg lengths from her hips.
 */
export function stepShift(stance: Pick<TravelFeatures, 'left' | 'right'>, entry: TravelEntry, turn: number, offsets: ReadonlyMap<string, readonly [number, number]> | undefined): { x: number, z: number } {
  const planted = entry.foot === 'left' ? 'right' : 'left'
  const orbit = pivotShift(stepPivot(entry.entry, entry, offsets), turn)
  const settled = entry.distance === 0
    ? turnVector(entry.exit[planted][0] - entry.entry[planted][0], entry.exit[planted][1] - entry.entry[planted][1], turn)
    : { x: 0, z: 0 }
  return {
    x: stance[planted][0] - entry.entry[planted][0] + orbit.x - settled.x,
    z: stance[planted][1] - entry.entry[planted][1] + orbit.z - settled.z,
  }
}

/** Plays a step from a stance in a plan: it turns her `turn` about its pivot, then carries her `distance` on. */
function stepFrom(state: PlanState, stance: Pick<TravelFeatures, 'left' | 'right'>, entry: TravelEntry, turn: number, distance: number, offsets: TravelQuery['pivotOffsets']): void {
  const shift = stepShift(stance, entry, turn, offsets)
  const along = turnVector(shift.x, shift.z, state.heading)
  advance(state, turn, distance)
  state.x += along.x
  state.z += along.z
}

function isMoving(role: TravelQuery['from']): boolean {
  return role === 'start' || role === 'stride'
}

/** What a rollout that reaches an entry with no way on adds to its time. */
const UNPLAYABLE_SECONDS = 30

/** Where a plan leaves her, how long it takes, and how much ground it covers, in her heading frame at the decision. */
interface Plan {
  time: number
  /** Distance from the goal when the plan comes to rest. */
  error: number
  /** The stretch the plan's ending needs from warp, leg lengths: positive lengthens. */
  stretch: number
  walked: number
}

interface PlanState {
  x: number
  z: number
  heading: number
  /** The moving entry she last played, a start or a stride, or null at rest. */
  last: TravelEntry | null
}

/** Rotates `heading` and moves `distance` along the new heading. */
function advance(state: PlanState, turn: number, distance: number): void {
  state.heading += turn
  state.x += distance * Math.sin(state.heading)
  state.z += distance * Math.cos(state.heading)
}

/** The library's entries the rollout plays: by role, the first that chains from `from` and matches `test`. */
function successor(index: TravelIndex, from: TravelEntry | null, roles: readonly TravelEntry['role'][], test: (entry: TravelEntry) => boolean = () => true): TravelEntry | undefined {
  return index.entries.find(entry => roles.includes(entry.role) && (!from || chains(from.exit, entry.entry)) && test(entry))
}

/**
 * The stride style an entry leaves her walking in: a start leads into the everyday stride, and a stride that changes
 * length into the stride of its new length.
 */
function familyOf(entry: TravelEntry): string {
  if (entry.role === 'start')
    return 'walk-stride'
  const style = styleOf(entry.id)
  return style === 'walk-stride-lengthen' ? 'walk-stride' : style === 'walk-stride-shorten' ? 'walk-stride-short' : style
}

/** The stride that carries on the family `entry` leaves her in: the same style when it can, otherwise any that chains. */
function familyStride(index: TravelIndex, entry: TravelEntry): TravelEntry | undefined {
  const target = familyOf(entry)
  return successor(index, entry, ['stride'], next => styleOf(next.id) === target) ?? successor(index, entry, ['stride'])
}

/** How many strides an ending of a rollout may hold before its stop. */
const ENDING_STRIDES = 3

/** An ending of a walk, its distance, and how much of that distance warp can scale (see `stretchable`). */
interface Ending { entries: TravelEntry[], distance: number, stretchable: number }

/**
 * The part of an entry's distance that warp scales. The performer lays an entry down from her planted foot and scales
 * its travel about that foot, so only the ground covered beyond the planted foot stretches: most of a stride, almost
 * none of a stop, whose trailing foot lands beside the planted one.
 */
function stretchable(entry: TravelEntry): number {
  const planted = entry.foot === 'left' ? 'right' : 'left'
  return Math.max(0, entry.distance - entry.entry[planted][1])
}

const endingCache = new WeakMap<TravelIndex, Map<string, Ending[]>>()

/** Every way to finish a walk from `last`: up to `strides` more strides that chain, then a stop without a turn. */
function endingsAfter(index: TravelIndex, last: TravelEntry, strides: number): Ending[] {
  let cache = endingCache.get(index)
  if (!cache) {
    cache = new Map()
    endingCache.set(index, cache)
  }
  const key = `${last.id}:${strides}`
  const cached = cache.get(key)
  if (cached)
    return cached
  const stop = successor(index, last, ['stop'], entry => entry.turn.max <= SMALL_TURN)
  const endings: Ending[] = stop ? [{ entries: [stop], distance: stop.distance, stretchable: 0 }] : []
  if (strides > 0) {
    for (const next of index.entries.filter(entry => entry.role === 'stride' && chains(last.exit, entry.entry))) {
      for (const ending of endingsAfter(index, next, strides - 1))
        endings.push({ entries: [next, ...ending.entries], distance: next.distance + ending.distance, stretchable: next.distance + ending.stretchable })
    }
  }
  cache.set(key, endings)
  return endings
}

/**
 * A greedy rollout of the rest of the journey after an entry: at rest she turns on the spot until the goal is within a
 * start's reach, steps when it is too near for a walk, and otherwise starts; walking, she strides on with the same
 * family, steering toward the goal, until stopping lands her nearest it, and brakes into a turn when the goal has
 * swung too far round. It estimates how long the journey takes and how close it ends, so candidates compare on both.
 */
function rollout(index: TravelIndex, goal: { x: number, z: number }, state: PlanState, time: number, walked: number, offsets: TravelQuery['pivotOffsets'], settle: TravelQuery['settle'], afterStep: boolean): Plan {
  let stretch = 0
  const startEntry = successor(index, null, ['start'])
  const widest = Math.max(0, ...index.entries.filter(entry => entry.role === 'step').map(entry => entry.turn.max))
  const turnSteps = index.entries.filter(entry => entry.role === 'step' && entry.turn.max === widest)
  const shortStep = index.entries.filter(entry => entry.role === 'step').sort((a, b) => b.distance - a.distance)[0]
  let stepped = afterStep
  for (let guard = 0; guard < 40 && time < 60; guard++) {
    const dx = goal.x - state.x
    const dz = goal.z - state.z
    const distance = Math.hypot(dx, dz)
    const off = wrapAngle(Math.atan2(dx, dz) - state.heading)
    const ahead = distance * Math.cos(off)
    if (!state.last) {
      if (distance < ARRIVE_TOLERANCE)
        break
      if (turnSteps.length > 0 && Math.abs(off) > (startEntry?.turn.max ?? 0) + SMALL_TURN) {
        // She turns on whichever foot leaves her nearest the goal, as a turn on the spot is chosen.
        let best: PlanState | null = null
        for (const step of turnSteps) {
          const next = { ...state }
          stepFrom(next, step.entry, step, clampTurn(step, off), step.distance, offsets)
          if (!best || Math.hypot(goal.x - next.x, goal.z - next.z) < Math.hypot(goal.x - best.x, goal.z - best.z))
            best = next
        }
        Object.assign(state, best)
        time += turnSteps[0]!.duration
        continue
      }
      // The shortest walk: a start, one stride and a stop.
      const first = startEntry && familyStride(index, startEntry)
      const stop = first && successor(index, first, ['stop'], entry => entry.turn.max <= SMALL_TURN)
      if (!startEntry || (shortStep && stop && ahead < startEntry.distance + first!.distance + stop.distance - shortStep.distance / 2)) {
        // Too near to walk: steps close it, unless half a step is more than is left. They share what is left evenly, and
        // the last is followed by the turn she takes once she stops.
        if (!shortStep || distance < shortStep.distance / 2)
          break
        const drift = settle?.(shortStep, state.heading) ?? 0
        // A step that follows a step starts from where that one left her feet.
        const stance = stepped ? shortStep.exit : shortStep.entry
        const own = stepShift(stance, shortStep, 0, offsets).z
        const { steps, share } = stepShare(ahead - drift - own, shortStep.distance, stepCarry(shortStep))
        stepFrom(state, stance, shortStep, clampTurn(shortStep, off), share, offsets)
        stepped = true
        if (steps === 1)
          advance(state, 0, drift)
        walked += stretchable(shortStep)
        time += shortStep.duration
        continue
      }
      advance(state, clampTurn(startEntry, off), startEntry.distance)
      walked += stretchable(startEntry)
      time += startEntry.duration
      state.last = startEntry
      continue
    }
    const last = state.last
    const stride = familyStride(index, last)
    const stop = successor(index, last, ['stop'], entry => entry.turn.max <= SMALL_TURN)
    const pivot = index.entries.filter(entry => entry.role === 'stop' && chains(last.exit, entry.entry) && entry.turn.max > SMALL_TURN)[0]
    const brake = pivot ?? stop
    if (Math.abs(off) > BRAKE_HEADING && brake) {
      // The goal has swung well off her line: brake into a turn, or stop and turn on the spot.
      advance(state, clampTurn(brake, off), brake.distance)
      walked += stretchable(brake)
      time += brake.duration
      state.last = null
      continue
    }
    if (!stride) {
      // Nothing carries this walk on: the plan cannot be played.
      time += UNPLAYABLE_SECONDS
      break
    }
    // Near the goal, finish with whichever ending lands nearest: stop now, or up to two more strides of any length and stop.
    const endings = endingsAfter(index, last, ENDING_STRIDES)
    // Warp stretches or shrinks every entry a little, so an ending within its reach lands; among those, the nearest.
    // The turn she takes once she stops moves her along her way, so an ending lands that much short of the goal or past it.
    const drift = (ending: Ending) => settle?.(ending.entries.at(-1)!, state.heading) ?? 0
    const miss = (ending: Ending) => Math.abs(ahead - ending.distance - drift(ending))
    const short = (ending: Ending) => Math.max(0, miss(ending) - MAX_WARP * (walked + ending.stretchable))
    // Decide once the goal is within the longest ending, so a nearer-landing ending a stride later is not passed over.
    if (endings.length > 0 && ahead <= Math.max(...endings.map(ending => ending.distance))) {
      const score = (ending: Ending) => 10 * short(ending) + miss(ending)
      const ending = endings.reduce((best, candidate) => score(candidate) < score(best) ? candidate : best)
      for (const entry of ending.entries) {
        advance(state, clampTurn(entry, wrapAngle(Math.atan2(goal.x - state.x, goal.z - state.z) - state.heading)), entry.distance)
        walked += stretchable(entry)
        time += entry.duration
      }
      // The warp the performer applies along the way.
      const allowance = MAX_WARP * walked
      stretch = Math.max(-allowance, Math.min(allowance, ahead - ending.distance - drift(ending)))
      advance(state, 0, stretch + drift(ending))
      state.last = null
      continue
    }
    advance(state, clampTurn(stride, off), stride.distance)
    walked += stretchable(stride)
    time += stride.duration
    state.last = stride
  }
  const dx = goal.x - state.x
  const dz = goal.z - state.z
  return { time, error: Math.hypot(dx, dz), stretch, walked }
}

/**
 * Motion matching over the travel index: every entry the current role may lead to is scored on how well it starts
 * from the live pose and speed, which foot carries her, how soon and how near a rollout of the rest of the journey
 * after it reaches the goal, whether its turn is needed, and how it suits the goal's urgency. Keeping the current
 * motion is a candidate too. `random` breaks near ties, so the same seed replays the same choices and a long walk does
 * not repeat one stride.
 */
export function chooseTravel(index: TravelIndex, query: TravelQuery, random: () => number): TravelChoice {
  const candidates: TravelCandidate[] = []
  const goal = query.goal
  const arrived = goal === null || goal.distance < ARRIVE_TOLERANCE
  const moving = isMoving(query.from)
  const target = goal && { x: goal.distance * Math.sin(goal.heading), z: goal.distance * Math.cos(goal.heading) }
  const plans = new Map<string, Plan>()
  /** For each turn on the spot, how far its orbit carries her hips toward the goal. */
  const orbits = new Map<string, number>()

  // Keeping still is the continuation at rest and after a stop or a step; a moving body cannot keep a stride that has
  // ended. While redirecting, the entry that plays is the continuation, scored as a candidate below.
  if (!moving && !query.redirect) {
    const terms: TravelCandidate['terms'] = { trajectory: arrived ? 0 : goal!.distance }
    candidates.push({ id: 'continue', cost: WEIGHTS.trajectory * terms.trajectory!, terms })
  }

  // A goal behind a walking body is answered by a brake or a pivot over the loaded foot, never by a stride carrying her
  // on toward the goal she left, unless no brake chains.
  const reversing = moving && goal !== null && Math.abs(goal.heading) > BRAKE_HEADING
  const allowed: readonly TravelEntry['role'][] = query.redirect ? ['stride', 'stop'] : moving ? successorRoles(query.from as TravelEntry['role']) : ['start', 'step']
  for (const entry of index.entries) {
    if (!allowed.includes(entry.role)) {
      candidates.push({ id: entry.id, cost: Infinity, terms: {}, rejected: 'role' })
      continue
    }
    const compatible = query.redirect
      ? query.current !== null && (entry.id === query.current.id || chains(query.current.entry, entry.entry))
      : !moving || (query.current !== null && chains(query.current.exit, entry.entry))
    if (!compatible) {
      candidates.push({ id: entry.id, cost: Infinity, terms: {}, rejected: 'pose' })
      continue
    }
    // A step forward is no way to a goal further round than it turns: she would cut across toward a depth no one asked
    // for. She turns on the spot first, as for a start.
    if (entry.role === 'step' && entry.distance > 0 && goal && Math.abs(goal.heading) > entry.turn.max + SMALL_TURN) {
      candidates.push({ id: entry.id, cost: Infinity, terms: {}, rejected: 'facing' })
      continue
    }
    if (entry.role === 'start' && goal && Math.abs(goal.heading) > MAX_START_HEADING) {
      candidates.push({ id: entry.id, cost: Infinity, terms: {}, rejected: 'facing' })
      continue
    }
    const terms: TravelCandidate['terms'] = {}
    terms.pose = poseDistance(query.pose, entry.entry)
    terms.speed = Math.abs(query.pose.speed - entry.entry.speed)
    if (!moving) {
      // From a stance, step with the foot that carries less of her weight. `lean` toward her left loads the left foot.
      terms.load = Math.max(0, Math.min(1, (entry.foot === 'left' ? 1 : -1) * query.lean / 0.1))
      if (query.pose.support !== 'both' && query.pose.support === entry.foot) {
        candidates.push({ id: entry.id, cost: Infinity, terms, rejected: 'support' })
        continue
      }
    }
    const steer = goal ? clampTurn(entry, goal.heading) : 0
    if (goal && target) {
      const state: PlanState = { x: 0, z: 0, heading: 0, last: entry.role === 'start' || entry.role === 'stride' ? entry : null }
      // The performer lays the entry down from where her planted foot really stands, and a step from a stance turns
      // round its planted foot, so her hips end where that orbit leaves them.
      const shift = stepShift(query.pose, entry, entry.role === 'step' ? steer : 0, query.pivotOffsets)
      advance(state, steer, entry.distance)
      state.x += shift.x
      state.z += shift.z
      if (turnsInPlace(entry))
        orbits.set(entry.id, (shift.x * target.x + shift.z * target.z) / goal.distance)
      // A step that ends at rest is the last of this walk: it stretches toward the goal itself. A stop cannot. Either is
      // followed by the turn she takes once she stops, which moves her along her way.
      let landing = 0
      if (entry.role === 'stop' || (entry.role === 'step' && entry.distance > 0)) {
        const drift = query.settle?.(entry, state.heading) ?? 0
        let last = true
        if (entry.role === 'step') {
          // Steps share what is left of the way evenly, so this one stretches by its share.
          const left = (target.x - state.x) * Math.sin(state.heading) + (target.z - state.z) * Math.cos(state.heading) + entry.distance - drift
          const { steps, share } = stepShare(left, entry.distance, stepCarry(entry))
          last = steps === 1
          landing = share - entry.distance
        }
        advance(state, 0, landing + (last ? drift : 0))
      }
      const after = rollout(index, target, state, entry.duration, stretchable(entry), query.pivotOffsets, query.settle, entry.role === 'step' && entry.distance > 0)
      // The landing is this entry's own stretch: steps after it take their own shares.
      if (landing !== 0) {
        after.stretch = landing
        after.walked = stretchable(entry)
      }
      plans.set(entry.id, after)
      terms.trajectory = after.error
      terms.time = after.time
      // Facing: a step that travels opens a turn best with the foot on its side. A turn on the spot pivots on the foot
      // nearer the goal instead, so her hips orbit toward the goal and never back from it.
      const side = entry.foot === 'left' ? 1 : -1
      if (turnsInPlace(entry)) {
        const length = Math.hypot(shift.x, shift.z)
        terms.facing = length > 1e-9 ? Math.max(0, -(shift.x * target.x + shift.z * target.z) / (length * goal.distance)) : 0
      }
      else {
        terms.facing = entry.turn.max > 0 ? Math.max(0, -side * steer / entry.turn.max) : 0
      }
    }
    else {
      terms.trajectory = entry.distance + 1
    }
    // A pivot is for turning: an entry built to turn that would barely turn is the wrong tool.
    if (entry.turn.max >= PIVOT_TURN)
      terms.pivot = Math.max(0, 1 - Math.abs(steer) / SMALL_TURN)
    if (reversing && entry.role === 'stride')
      terms.reversal = 1
    if (entry.role === 'stride') {
      if (goal && familyOf(entry) === 'walk-stride-short')
        terms.approach = Math.max(0, goal.distance - APPROACH)
      const energy = STYLE_ENERGY[styleOf(entry.id)] ?? 0.5
      terms.style = Math.max(0, Math.abs(energy - (goal?.urgency ?? 0.5)) - STYLE_BAND)
      // Only a style that suits the urgency carries on; an off-band stride is a single accent.
      if (terms.style === 0 && query.current && familyOf(query.current) === styleOf(entry.id)) {
        terms.continuation = -1
        terms.repetition = query.repeats
      }
    }
    terms.variety = random()
    const cost = Object.entries(terms).reduce((sum, [term, value]) => sum + WEIGHTS[term as keyof typeof WEIGHTS] * value, 0)
    candidates.push({ id: query.redirect && entry.id === query.current?.id ? 'continue' : entry.id, cost, terms })
  }

  // A turn on the spot that swings her hips away from the goal is the wrong foot while the other foot's turn does not.
  const toward = candidates.filter(candidate => candidate.rejected === undefined && (orbits.get(candidate.id) ?? -1) >= 0)
  if (toward.length > 0) {
    for (const candidate of candidates) {
      if (candidate.rejected === undefined && (orbits.get(candidate.id) ?? 0) < 0)
        candidate.rejected = 'facing'
    }
  }
  // From rest, toward a goal ahead, she sets out on a way that ends where she was asked to be, even when a walk would be
  // quicker, as long as it is not a detour. A goal further round is the turn's to choose: a walk that curves to it
  // lands but swings wide.
  if (!moving && goal && !arrived && Math.abs(goal.heading) <= SMALL_TURN) {
    const open = candidates.filter(candidate => candidate.rejected === undefined && plans.has(candidate.id))
    const quickest = Math.min(...open.map(candidate => plans.get(candidate.id)!.time))
    const error = (candidate: TravelCandidate) => plans.get(candidate.id)?.error ?? Infinity
    const landing = open.filter(candidate => error(candidate) <= PRECISE && plans.get(candidate.id)!.time <= quickest + DETOUR_SECONDS)
    if (landing.length > 0) {
      // Ways that land about as near as the best of them all stay open to the usual costs.
      const near = Math.max(PRECISE, Math.min(...landing.map(error)) + PRECISE / 2)
      for (const candidate of candidates) {
        if (candidate.rejected === undefined && candidate.id !== 'continue' && error(candidate) > near)
          candidate.rejected = 'imprecise'
      }
    }
  }
  // Keeping still is no answer to a goal she has not reached while an entry would bring her within reach of it.
  // She then takes one of those entries.
  const stay = candidates.find(candidate => candidate.id === 'continue')
  const reaches = candidates.filter(candidate => candidate.rejected === undefined && (plans.get(candidate.id)?.error ?? Infinity) < Math.min(ARRIVE_TOLERANCE, goal?.distance ?? 0))
  if (stay && !arrived && reaches.length > 0)
    stay.rejected = 'unreached'
  const ranked = (stay?.rejected === 'unreached' ? reaches : candidates.filter(candidate => candidate.rejected === undefined)).sort((a, b) => a.cost - b.cost)
  const best = ranked[0]
  const entry = best && best.id !== 'continue' ? index.entries.find(candidate => candidate.id === best.id)! : null
  let fallback: TravelChoice['fallback'] = null
  if (!entry && moving && !ranked.length) {
    fallback = 'no-compatible-entry'
  }
  else if (!entry && !arrived && !moving && !query.redirect) {
    if (!candidates.some(candidate => candidate.id !== 'continue' && candidate.rejected === undefined))
      fallback = candidates.some(candidate => candidate.rejected === 'facing') ? 'needs-turn' : 'no-compatible-entry'
    else
      fallback = 'too-near'
  }
  let warp = 1
  let steer = 0
  if (entry && goal) {
    const plan = plans.get(entry.id)!
    const [shrink, stretch] = warpRange(entry)
    warp = 1 + Math.max(-shrink, Math.min(stretch, plan.stretch / Math.max(plan.walked, 1e-6)))
    steer = clampTurn(entry, goal.heading)
  }
  return { entry, candidates, warp, steer, fallback }
}

/**
 * The acts a person or the mind can ask for, and `beat`, the speech beat the performer places on a stress of her own
 * speech. Each is a family of library tracks; the performer picks one.
 */
export type ActKind = 'wave' | 'nod' | 'bow' | 'touch' | 'beat'

/** Where a touch landed, seen from her: on the head, or on her left or right side. */
export type TouchRegion = 'head' | 'left' | 'right'

/** What is asked for, and what the performer knows when it chooses. */
export interface ActQuery {
  kind: ActKind
  /** Waves: the target's direction from her chest, in her heading frame (+Z ahead, +X her left), unit length. */
  direction?: Vec3
  /** Touches: where she was touched. */
  region?: TouchRegion
  /** Seconds from now until the first beat should land; 0 means as soon as it can. */
  accentIn: number
  /** Speech beats: how strong the stress is, 0 to 1. A strong one takes both hands, a weak one the small beat. */
  strength?: number
  /** Whether each arm is swinging forward now, from the gait. A forward swing carries into a raise. */
  swingingForward: Record<Foot, boolean>
  /** She is walking: a whole-body act cannot start, and a small wave suits better than a big one. */
  travelling: boolean
  /** The act chosen last for this kind, which costs a little more so a repeated request varies. */
  last: string | null
}

export type ActRejection = 'direction' | 'region' | 'travelling'

export interface ActCandidate {
  id: string
  cost: number
  terms: Partial<Record<'direction' | 'timing' | 'swing' | 'size' | 'repetition' | 'variety', number>>
  rejected?: ActRejection
}

export interface ActChoice {
  track: Track | null
  /** Seconds to wait before starting it, so the first beat lands on time. */
  delay: number
  candidates: ActCandidate[]
}

const ACT_WEIGHTS = { direction: 2, timing: 1, swing: 0.15, size: 0.25, repetition: 0.2, variety: 0.12 }
/** A speech stress at least this strong takes both hands; one weaker than `BEAT_SMALL` the small beat. */
const BEAT_BOTH_HANDS = 0.9
const BEAT_SMALL = 0.5

/** The library tracks of an act kind, by id prefix. */
export function actFamily(kind: ActKind, id: string): boolean {
  switch (kind) {
    case 'wave': return id.startsWith('wave-')
    case 'nod': return id === 'nod' || id.startsWith('nod-')
    case 'bow': return id === 'bow' || id.startsWith('bow-')
    case 'touch': return id.startsWith('react-')
    case 'beat': return id.startsWith('beat-')
  }
}

/**
 * How long the longest track of an act kind plays, in milliseconds, or null when the library has none. A host tells the
 * director this so the act's slot frees when the act ends at neutral tempo; a later act may interrupt a slower one.
 */
export function actDurationMs(tracks: Iterable<Track>, kind: ActKind): number | null {
  let longest: number | null = null
  for (const track of tracks) {
    if (actFamily(kind, track.id))
      longest = Math.max(longest ?? 0, track.frameCount / track.fps * 1000)
  }
  return longest === null ? null : Math.ceil(longest)
}

/** A whole-body act writes the legs; she plays it in place of her rest, never over a walk. */
export function isWholeBody(track: Track): boolean {
  return track.groups.includes('legs')
}

/**
 * Directed selection among the tracks of an act kind. A wave takes the hand whose aim best points at the person, starts
 * so its first beat lands when asked, prefers the arm the gait already swings forward, and the small wave while she
 * walks. A touch reaction answers the region touched. A whole-body act is refused while she walks. Between equally
 * fitting tracks a small seeded variety term and a cost on the last choice keep repeated requests from looking alike.
 */
export function chooseAct(tracks: readonly Track[], query: ActQuery, random: () => number): ActChoice {
  const candidates: ActCandidate[] = []
  const timings = new Map<string, number>()
  for (const track of tracks) {
    if (!actFamily(query.kind, track.id))
      continue
    const terms: ActCandidate['terms'] = {}
    if (query.travelling && isWholeBody(track)) {
      candidates.push({ id: track.id, cost: Infinity, terms, rejected: 'travelling' })
      continue
    }
    if (query.kind === 'touch') {
      const answers = track.id === 'react-head-pat' ? 'head' : track.id.endsWith('-left') ? 'left' : 'right'
      if (answers !== (query.region ?? 'right')) {
        candidates.push({ id: track.id, cost: Infinity, terms, rejected: 'region' })
        continue
      }
    }
    const aim = track.handTargets?.[0]
    if (query.kind === 'wave') {
      const alignment = aim && query.direction ? dot3(aim.direction, query.direction) : 0
      terms.direction = 1 - alignment
      if (alignment < 0) {
        candidates.push({ id: track.id, cost: Infinity, terms, rejected: 'direction' })
        continue
      }
      terms.swing = aim && query.swingingForward[aim.hand] ? 0 : 1
      const small = track.id.includes('small')
      terms.size = query.travelling === small ? 0 : 1
    }
    if (query.kind === 'beat') {
      const strength = query.strength ?? 0.6
      const wanted = strength >= BEAT_BOTH_HANDS ? 'beat-offer' : strength < BEAT_SMALL ? 'beat-small' : 'beat-'
      const form = track.id === 'beat-offer' ? 'beat-offer' : track.id.startsWith('beat-small') ? 'beat-small' : 'beat-'
      terms.size = form === wanted ? 0 : 1
    }
    const firstBeat = track.accents?.[0] ?? 0
    timings.set(track.id, Math.max(0, query.accentIn - firstBeat))
    terms.timing = query.accentIn > 0 ? Math.max(0, firstBeat - query.accentIn) : 0
    terms.repetition = track.id === query.last ? 1 : 0
    terms.variety = random()
    let cost = 0
    for (const [term, value] of Object.entries(terms) as [keyof typeof ACT_WEIGHTS, number][])
      cost += ACT_WEIGHTS[term] * value
    candidates.push({ id: track.id, cost, terms })
  }
  const best = candidates.filter(candidate => candidate.rejected === undefined).sort((a, b) => a.cost - b.cost)[0]
  return { track: best ? tracks.find(track => track.id === best.id)! : null, delay: best ? timings.get(best.id)! : 0, candidates }
}
