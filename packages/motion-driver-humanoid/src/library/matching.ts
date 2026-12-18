import type { Foot, Track, TravelEntry, TravelFeatures, TravelIndex, Vec3 } from '@proj-airi/motion-library'

import { chains } from '@proj-airi/motion-library'

import { dot3 } from './math'

/** Where a decision stands: the live pose's travel features, the goal seen from the hips, and how she has been moving. */
export interface TravelQuery {
  /** `rest`, or the role of the entry that just ended. */
  from: 'rest' | TravelEntry['role']
  /** The entry that just ended, for continuation and repetition; null at rest. */
  current: TravelEntry | null
  /** Features of the live pose, measured in her heading frame. */
  pose: TravelFeatures
  /** The hips' sideways offset from the middle of the ankles, toward her left, in leg lengths. */
  lean: number
  /** Distance to the goal along her heading and the turn it needs, or null without a goal. */
  goal: { distance: number, heading: number, urgency: number } | null
  /** How many entries of the current style she has played in a row. */
  repeats: number
}

export type CandidateRejection = 'role' | 'pose' | 'support' | 'facing'

export interface TravelCandidate {
  /** An index entry, or `continue` to keep the motion that plays (rest, or the end of a stop). */
  id: string
  cost: number
  terms: Partial<Record<'pose' | 'speed' | 'load' | 'trajectory' | 'facing' | 'style' | 'continuation' | 'repetition' | 'variety', number>>
  rejected?: CandidateRejection
}

export interface TravelChoice {
  /** The chosen entry; null keeps the current motion (rest). */
  entry: TravelEntry | null
  candidates: TravelCandidate[]
  /** The stride-length scale that lands the plan on the goal. */
  warp: number
  /** The turn to blend in over the entry, radians toward her left. */
  steer: number
  /** Why no entry could be chosen although a goal is pending; the performer stays at rest and reports it. */
  fallback: 'needs-turn' | 'too-near' | 'no-compatible-entry' | null
}

/** A goal closer than this along her heading counts as reached. */
export const ARRIVE_TOLERANCE = 0.2
/** The largest turn a start or a stride blends in, radians. */
export const MAX_STEER = (12 * Math.PI) / 180
/** A goal this far round needs a turn the library does not hold yet. */
export const MAX_START_HEADING = (100 * Math.PI) / 180
/** A stride's length may stretch or shrink this much to land on the goal. */
export const MAX_WARP = 0.08

const WEIGHTS = { pose: 4, speed: 0.5, load: 0.6, trajectory: 1.5, facing: 0.3, style: 0.4, continuation: 0.05, repetition: 0.015, variety: 0.03 }

/** The style family of an entry: its id without the stepping foot. */
export function styleOf(id: string): string {
  return id.replace(/-(?:left|right)$/, '')
}

/** How much energy a style carries, against the goal's urgency. */
const STYLE_ENERGY: Record<string, number> = {
  'walk-stride': 0.5,
  'walk-stride-lively': 0.8,
  'walk-stride-short': 0.3,
}

function poseDistance(a: TravelFeatures, b: TravelFeatures): number {
  return Math.hypot(a.left[0] - b.left[0], a.left[1] - b.left[1]) + Math.hypot(a.right[0] - b.right[0], a.right[1] - b.right[1])
}

/** The turn an entry blends in toward a goal: a start or a stride steers up to `MAX_STEER`, a stop keeps its line. */
function steerOf(entry: TravelEntry, heading: number): number {
  return entry.role === 'stop' ? 0 : Math.max(-MAX_STEER, Math.min(MAX_STEER, heading))
}

/** The arrival error along her heading of starting with `entry` and walking on with whole strides of its style, then stopping. */
function arrivalError(index: TravelIndex, entry: TravelEntry, distance: number): { error: number, planned: number } {
  if (entry.role === 'stop')
    return { error: distance - entry.distance, planned: entry.distance }
  const style = entry.role === 'stride' ? styleOf(entry.id) : 'walk-stride'
  const stride = index.entries.find(other => other.role === 'stride' && styleOf(other.id) === style)?.distance ?? entry.distance
  const stop = index.entries.find(other => other.role === 'stop')?.distance ?? 0
  const rest = distance - entry.distance - stop
  const strides = Math.max(0, Math.round(rest / stride))
  const planned = entry.distance + strides * stride + stop
  return { error: distance - planned, planned }
}

/**
 * Motion matching over the travel index: every entry the current role may lead to is scored on how well it starts
 * from the live pose and speed, which foot carries her, where it leaves her against the goal and how it suits the
 * goal's urgency. Keeping the current motion is a candidate too. `random` breaks near ties, so the same seed replays
 * the same choices and a long walk does not repeat one stride.
 */
export function chooseTravel(index: TravelIndex, query: TravelQuery, random: () => number): TravelChoice {
  const candidates: TravelCandidate[] = []
  const goal = query.goal
  const arrived = goal === null || goal.distance < ARRIVE_TOLERANCE
  const moving = query.from === 'start' || query.from === 'stride'

  // Keeping still is the continuation at rest and after a stop; a moving body cannot keep a stride that has ended.
  if (!moving)
    candidates.push({ id: 'continue', cost: arrived ? 0 : WEIGHTS.trajectory * goal!.distance, terms: { trajectory: arrived ? 0 : goal!.distance } })

  const allowed: readonly TravelEntry['role'][] = moving ? ['stride', 'stop'] : ['start']
  for (const entry of index.entries) {
    if (!allowed.includes(entry.role)) {
      candidates.push({ id: entry.id, cost: Infinity, terms: {}, rejected: 'role' })
      continue
    }
    if (moving && (!query.current || !chains(query.current.exit, entry.entry))) {
      candidates.push({ id: entry.id, cost: Infinity, terms: {}, rejected: 'pose' })
      continue
    }
    if (!moving && goal && Math.abs(goal.heading) > MAX_START_HEADING) {
      candidates.push({ id: entry.id, cost: Infinity, terms: {}, rejected: 'facing' })
      continue
    }
    const terms: TravelCandidate['terms'] = {}
    terms.pose = poseDistance(query.pose, entry.entry)
    terms.speed = Math.abs(query.pose.speed - entry.entry.speed)
    if (!moving) {
      // From a stance, step with the foot that carries less of her weight. `lean` toward her left loads the left foot.
      const load = 0.5 + (entry.foot === 'left' ? 1 : -1) * query.lean / 0.1
      terms.load = Math.max(0, Math.min(1, load))
      if (query.pose.support !== 'both' && query.pose.support === entry.foot) {
        candidates.push({ id: entry.id, cost: Infinity, terms, rejected: 'support' })
        continue
      }
    }
    if (goal) {
      // The predicted path: the planned distance along the turn this entry blends in, against the goal's position.
      const steer = steerOf(entry, goal.heading)
      const { planned } = arrivalError(index, entry, goal.distance)
      terms.trajectory = Math.hypot(goal.distance * Math.sin(goal.heading) - planned * Math.sin(steer), goal.distance * Math.cos(goal.heading) - planned * Math.cos(steer))
      // Facing: a turn opens best with the foot on its side, so turning left favours stepping out with the left foot.
      const side = entry.foot === 'left' ? 1 : -1
      terms.facing = Math.max(0, -side * steer / MAX_STEER)
    }
    else {
      terms.trajectory = entry.distance + 1
    }
    if (entry.role === 'stride') {
      const energy = STYLE_ENERGY[styleOf(entry.id)] ?? 0.5
      terms.style = Math.abs(energy - (goal?.urgency ?? 0.5))
      if (query.current && styleOf(query.current.id) === styleOf(entry.id)) {
        terms.continuation = -1
        terms.repetition = query.repeats
      }
    }
    terms.variety = random()
    const cost = Object.entries(terms).reduce((sum, [term, value]) => sum + WEIGHTS[term as keyof typeof WEIGHTS] * value, 0)
    candidates.push({ id: entry.id, cost, terms })
  }

  const ranked = candidates.filter(candidate => candidate.rejected === undefined).sort((a, b) => a.cost - b.cost)
  const best = ranked[0]
  const entry = best && best.id !== 'continue' ? index.entries.find(candidate => candidate.id === best.id)! : null
  let fallback: TravelChoice['fallback'] = null
  if (!entry && moving && !ranked.length) {
    fallback = 'no-compatible-entry'
  }
  else if (!entry && !arrived && !moving) {
    if (candidates.some(candidate => candidate.rejected === 'facing'))
      fallback = 'needs-turn'
    else if (!candidates.some(candidate => candidate.id !== 'continue' && candidate.rejected === undefined))
      fallback = 'no-compatible-entry'
    else
      // Within the steer range only the distance can make staying still win; past it the goal needs a turn.
      fallback = Math.abs(goal!.heading) > MAX_STEER ? 'needs-turn' : 'too-near'
  }
  let warp = 1
  let steer = 0
  if (entry && goal) {
    const { error, planned } = arrivalError(index, entry, goal.distance)
    warp = 1 + Math.max(-MAX_WARP, Math.min(MAX_WARP, error / Math.max(planned, 1e-6)))
    steer = steerOf(entry, goal.heading)
  }
  return { entry, candidates, warp, steer, fallback }
}

/** What the person asks for: wave at a point, the first beat no earlier than `accentAt` when given. */
export interface WaveQuery {
  /** The target's direction from her chest, in her heading frame (+Z ahead, +X her left), unit length. */
  direction: Vec3
  /** Seconds from now until the wave should land its first beat; 0 means as soon as it can. */
  accentIn: number
  /** Whether each arm is swinging forward now, from the gait. A forward swing carries into the raise. */
  swingingForward: Record<Foot, boolean>
}

export interface WaveCandidate {
  id: string
  cost: number
  terms: Partial<Record<'direction' | 'timing' | 'swing', number>>
  rejected?: 'direction'
}

export interface WaveChoice {
  track: Track | null
  /** Seconds to wait before starting it, so the first beat lands on time. */
  delay: number
  candidates: WaveCandidate[]
}

const WAVE_WEIGHTS = { direction: 2, timing: 1, swing: 0.15 }

/**
 * Directed selection among the waves: the hand whose aim best points at the person, started so its first beat lands
 * when asked, with a light preference for the arm the gait is already swinging forward.
 */
export function chooseWave(waves: readonly Track[], query: WaveQuery): WaveChoice {
  const candidates: WaveCandidate[] = []
  const timings = new Map<string, number>()
  for (const track of waves) {
    const aim = track.handTargets?.[0]
    const firstBeat = track.accents?.[0] ?? 0
    const alignment = aim ? dot3(aim.direction, query.direction) : 0
    if (alignment < 0) {
      candidates.push({ id: track.id, cost: Infinity, terms: { direction: 1 - alignment }, rejected: 'direction' })
      continue
    }
    const delay = Math.max(0, query.accentIn - firstBeat)
    const late = Math.max(0, firstBeat - query.accentIn)
    timings.set(track.id, delay)
    const terms = {
      direction: 1 - alignment,
      timing: query.accentIn > 0 ? late : 0,
      swing: aim && query.swingingForward[aim.hand] ? 0 : 1,
    }
    const cost = WAVE_WEIGHTS.direction * terms.direction + WAVE_WEIGHTS.timing * terms.timing + WAVE_WEIGHTS.swing * terms.swing
    candidates.push({ id: track.id, cost, terms })
  }
  const best = candidates.filter(candidate => candidate.rejected === undefined).sort((a, b) => a.cost - b.cost)[0]
  return { track: best ? waves.find(track => track.id === best.id)! : null, delay: best ? timings.get(best.id)! : 0, candidates }
}
