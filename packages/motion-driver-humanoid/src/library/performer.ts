import type { BodyGroup, Foot, LibraryBone, MotionLibrary, Pivot, Quat, Track, TravelEntry, TravelFeatures, Vec3 } from '@proj-airi/motion-library'

import type { LibraryStyle } from '../acting'
import type { GazeAngles } from './attention'
import type { ActCandidate, ActKind, TouchRegion, TravelCandidate, TravelQuery } from './matching'

import { add, BONE_GROUP, footPoint, IDENTITY, LIBRARY_BONES, multiply, rotate, sampleTrack, slerp, SMALL_TURN, solveWorld, sub, trackDuration } from '@proj-airi/motion-library'

import { clampStyle, DEFAULT_STYLE, SPEECH_SYNC_SECONDS } from '../acting'
import { createRandomStream } from '../random'
import { createAttention, REST_ATTENTION, TRAVEL_ATTENTION } from './attention'
import { actFamily, ARRIVE_TOLERANCE, BRAKE_HEADING, chooseAct, chooseTravel, isWholeBody, stepShift, styleOf, turnsInPlace, turnVector } from './matching'
import { conjugateQ, difference, partial, smoothstep, unit3, wrapAngle, yawQuat } from './math'

const FEET = ['left', 'right'] as const

/** One frame of the library performance on the reference body, in leg lengths. */
export interface LibraryPose {
  /** The hips position in the world. */
  root: Vec3
  /** Her heading, a turn about +Y; the hips' local rotation applies after it. */
  facing: Quat
  /** Local rotations relative to the T-pose, as the tracks store them. */
  rotations: Partial<Record<LibraryBone, Quat>>
  /** Each planted foot, the pivot it stands on, and an id that changes when the foot lands anew. */
  contacts: Record<Foot, { pivot: Pivot['kind'], id: number } | null>
  /**
   * How much of each arm hangs or swings in the rest and travel carriage (1) rather than in an act (0). The rig solver
   * moves that share of the arm to the rig's calibrated hang. Absent means none.
   */
  armRest?: Record<Foot, number>
  /** The style's change to the calibrated arm hang, degrees away from the body. */
  armCarry?: number
}

export type LibraryEvent
  = | { kind: 'travel-choice', time: number, from: string, chosen: string, warp: number, steer: number, candidates: TravelCandidate[], phase: number, goal: { x: number, z: number } | null }
    | { kind: 'act-choice', time: number, request: ActKind, chosen: string | null, delay: number, candidates: ActCandidate[] }
    | { kind: 'act-interrupted', time: number, id: string, by: string }
    | { kind: 'rest-choice', time: number, from: string, chosen: string }
    | { kind: 'fallback', time: number, reason: 'needs-turn' | 'too-near' | 'no-compatible-entry' | 'no-act-for-request' | 'library-missing-track' }
    | { kind: 'arrive', time: number, error: number }
    /** A speech beat starts for the stress at `accent`, performer seconds; `skipped` seconds of its preparation are left out. */
    | { kind: 'beat-choice', time: number, accent: number, strength: number, chosen: string, skipped: number, candidates: ActCandidate[] }
    /** The stress a preparing beat aims at moved; the beat's clock changed so its stroke lands there. */
    | { kind: 'beat-retimed', time: number, id: string, from: number, accent: number, tempo: number }
    /** A stress got no beat: it passed, came with too little warning, another act held the body, or speech changed or stopped. */
    | { kind: 'beat-dropped', time: number, accent: number, reason: 'missed' | 'late' | 'busy' | 'changed' | 'cancelled' }

/** A directed act. A new `seq` asks again; the performer chooses which track plays it. */
export type LibraryActRequest
  = | { seq: number, kind: 'wave', target: Vec3, accentIn?: number }
    | { seq: number, kind: 'nod', accentIn?: number }
    | { seq: number, kind: 'bow' }
    | { seq: number, kind: 'touch', region: TouchRegion }

/** A stress of her speech, on the playback clock as the host knows it. */
export interface LibraryStress {
  /** Names this stress in every delivery that lists it, and no other stress, so its beat follows it when it moves. */
  id: string
  /** Seconds after the frame that first carries the delivery; negative when the stress sounded that long before it. */
  in: number
  /** How strong it is, 0 to 1. */
  strength: number
}

/** Her own speech. */
export interface LibrarySpeech {
  /** A new `seq` replaces the stresses: some may have moved, appeared or gone. */
  seq: number
  /**
   * The stresses still to come, and those that sounded at most `SPEECH_SYNC_SECONDS` ago: a beat a little short of its
   * stroke then plays it. A stress not listed is withdrawn, and a beat still preparing for it is dropped.
   */
  accents: readonly LibraryStress[]
}

/**
 * The stresses of `speech` still to come `elapsed` seconds after they were measured, as delivery `seq`. A host whose
 * performer did not hear them as they were measured, because the library did not act her speech then or the performer
 * is new, hands this over instead, so no stress that already sounded is heard again as a coming one.
 */
export function remainingSpeech(speech: LibrarySpeech, elapsed: number, seq: number): LibrarySpeech {
  return { seq, accents: speech.accents.filter(accent => accent.in >= elapsed).map(accent => ({ ...accent, in: accent.in - elapsed })) }
}

export interface LibraryIntent {
  /**
   * Where to go, in leg lengths on the ground, and how urgently; null to stay. `line` marks a goal that only `x` names,
   * such as a stage's place on its ground line: its `z` follows her own depth, so a change of `z` alone is the same goal.
   */
  goal: { x: number, z: number, urgency: number, line?: boolean } | null
  /** The latest directed act; null when none was asked for. */
  act: LibraryActRequest | null
  /** Ordinary attention: a point she looks at, in leg lengths; null looks along her way. */
  look?: { target: Vec3 } | null
  /**
   * False keeps her eyes and head off every look and lead, as a host's look-at switch does; a lead still picks the side
   * her turn takes. Absent or true attends.
   */
  attend?: boolean
  /**
   * The heading she turns to at rest without a goal, radians from +Z toward +X, such as toward the viewer after she
   * arrives. Null or absent keeps the heading she has.
   */
  facing?: number | null
  /**
   * Her speech, while she speaks. Null or absent once it ends: beats not yet started are dropped and one that plays
   * finishes. A host that stops speech early also calls `cancelSpeech`, which ends a playing beat from where it is.
   */
  speech?: LibrarySpeech | null
}

export interface LibraryPerformerFrame {
  time: number
  pose: LibraryPose
  /** The playing travel or rest track and its local time. */
  travel: { id: string, time: number }
  /** The playing act, its local time, how much of its groups it owns, and those groups; null when none. */
  act: { id: string, time: number, weight: number, groups: readonly BodyGroup[] } | null
  /**
   * Where she looks: the eyes in the head and the head and neck on the trunk, radians in her heading frame, and whether
   * attention was pulled back to her way before a demanding step, or leads toward a goal that lies far round her. A host
   * turns its eyes by `eyes`.
   */
  attention: { eyes: GazeAngles, head: GazeAngles, looking: boolean, returning: boolean, leading: boolean }
  events: LibraryEvent[]
}

export interface LibraryPerformerOptions {
  library: MotionLibrary
  seed: number
  /** Where she stands at first, in leg lengths, her heading in radians from +Z toward +X, and the rest loop's phase. */
  start: { x: number, z: number, yaw: number, restPhase: number }
  style?: LibraryStyle
  /**
   * Whether she may turn on the spot to face someone she waves to from far round her side; true when absent. A host
   * that does not let the library place her feet and facing turns it off.
   */
  turnToWave?: boolean
}

interface Instance {
  track: Track
  entry: TravelEntry | null
  /** Performer time at the track's first frame. */
  start: number
  /** The track-space ground point that maps onto `origin`. */
  pivot: Vec3
  origin: Vec3
  /** The track-space ground point she turns about: the supporting foot's pivot when the turn begins. */
  center: Vec3
  yaw0: number
  yaw1: number
  warp: number
  /** A whole-body act's clock rate; 1 otherwise. */
  tempo?: number
}

/** Seconds over which a switch carries the old pose's offset into the new motion. */
const BLEND_SECONDS = 0.3
/** A change of rest moves her weight across slowly, so the shift reads as a choice. */
const REST_BLEND_SECONDS = 1.2
/** Entering or leaving a whole-body act from wherever she is. */
const WHOLE_BODY_BLEND_SECONDS = 0.5
/** An act that another replaces eases out over this long from wherever it was. */
const ACT_FADE_SECONDS = 0.3
/** Halves of a rest loop she stays in one rest before she may change it, inclusive. */
const REST_DWELL = [2, 4] as const
/** A walk with less than this far to go, in leg lengths, brings her attention back to her way. */
const RETURN_DISTANCE = 1.8
/** A goal further round than this pulls her attention back to her way as well. */
const RETURN_HEADING = Math.PI / 6
/** A lead toward a goal far round lets go once she faces it within this much, radians. */
const LEAD_RELEASE = Math.PI / 18
/** A goal this far round lies behind her, either way: her turn takes the side her eyes led to. */
const NEAR_BEHIND = Math.PI * 17 / 18
/** How the head's turn is shared along the neck, radians of the whole. */
const HEAD_SHARE = { upperChest: 0.15, neck: 0.35, head: 0.5 } as const
const PITCH_SHARE = { upperChest: 0, neck: 0.4, head: 0.6 } as const
/** The share of the style's amplitude change an act's arms take. */
const ARM_AMPLITUDE_SHARE = 0.25
/**
 * A wave toward someone further round than this from her heading, radians, turns her toward them first: from far round
 * her side, the waving hand would come between their eyes and her face.
 */
const WAVE_FACING = 50 * Math.PI / 180
/** How far round she leaves a wave's target after turning, radians: a turn need not face the person squarely. */
const WAVE_FACING_SLACK = 15 * Math.PI / 180
/** How far the goal must move before a stride that has just landed is reconsidered, in leg lengths. */
const GOAL_CHANGE = 0.05

/** A goal as the performer keeps it; see `LibraryIntent['goal']` for `line`. */
interface Goal { x: number, z: number, line: boolean }

/**
 * How far apart two goals lie, leg lengths. Two goals on a line differ only along it: the depth each carries is hers
 * when it was given, which her steps change without moving the place she was asked to go.
 */
function goalApart(a: Goal, b: Goal): number {
  return a.line && b.line ? Math.abs(a.x - b.x) : Math.hypot(a.x - b.x, a.z - b.z)
}

function placeOf(goal: Goal | null): { x: number, z: number } | null {
  return goal && { x: goal.x, z: goal.z }
}
/** She turns to `facing` when her heading is further off than this. */
export const FACE_TOLERANCE = (20 * Math.PI) / 180
/** She settles into her rest this long before she turns to `facing`, so an arrival and the turn read as two beats. */
export const FACE_SETTLE_SECONDS = 0.5
/** A stress weaker than this gets no beat. */
const BEAT_MIN_STRENGTH = 0.3
/** Seconds between two beats' stresses at least; between closer stresses the stronger one takes the beat. */
const BEAT_GAP = 0.6
/** A stress this many seconds gone is missed; one that comes with less warning than `BEAT_MIN_WARNING` is too late. */
const BEAT_MISSED = 0.03
const BEAT_MIN_WARNING = 0.08
/** How far a preparing beat's clock may change to meet its stress. */
const BEAT_TEMPO = [0.6, 1.8] as const
/** Seconds over which a beat takes the body at its start. */
const BEAT_RAMP = 0.12
/** Seconds after its stress before a beat lets the next one take over its arms. */
const BEAT_SETTLE = 0.12

/** Seconds from a gesture track's start to its first stress. */
function firstAccent(track: Track): number {
  return track.accents?.[0] ?? 0
}

function pivotAt(contacts: Track['contacts'], foot: Foot, time: number): Pivot['kind'] | null {
  for (const contact of contacts) {
    if (contact.foot !== foot || time < contact.start - 1e-6 || time > contact.end + 1e-6)
      continue
    const pivot = contact.pivots.find(candidate => time >= candidate.start - 1e-6 && time <= candidate.end + 1e-6)
    return pivot?.kind ?? null
  }
  return null
}

/** The track-space ground point a travel entry turns about: the planted foot's pivot as the turn window opens. */
function turnCenter(track: Track, entry: TravelEntry, foot: Foot): Vec3 {
  const opening = sampleTrack(track, entry.turn.start)
  const kind = pivotAt(track.contacts, foot, entry.turn.start)
  const point = footPoint(solveWorld(opening.root ?? [0, 0, 0], opening.rotations), foot, kind === 'ball' ? 'ball' : 'heel')
  return [point[0], 0, point[2]]
}

function instanceYaw(instance: Instance, local: number): number {
  const turn = instance.entry?.turn
  if (!turn || turn.end <= turn.start)
    return instance.yaw1
  return instance.yaw0 + (instance.yaw1 - instance.yaw0) * smoothstep((local - turn.start) / (turn.end - turn.start))
}

/**
 * A track-space point in the world at `local` seconds into the instance: aligned so `pivot` lands on `origin` at the
 * starting heading, and turned about `center`, so the supporting foot's pivot stays put through the turn.
 */
function placeAt(instance: Instance, point: Vec3, local: number): Vec3 {
  const scaled = (a: Vec3, b: Vec3): Vec3 => [(a[0] - b[0]) * instance.warp, 0, (a[2] - b[2]) * instance.warp]
  const center = rotate(yawQuat(instance.yaw0), scaled(instance.center, instance.pivot))
  const turned = rotate(yawQuat(instanceYaw(instance, local)), scaled(point, instance.center))
  return [instance.origin[0] + center[0] + turned[0], point[1], instance.origin[2] + center[2] + turned[2]]
}

/**
 * The hips' world point at `local` seconds into the instance. Through a pivot's turn her hips cross along the chord
 * between where the orbit round the planted pivot starts and ends instead of along the orbit itself, so her weight goes
 * straight to where the turn leaves her and never swings out and back.
 */
function placeRootAt(instance: Instance, point: Vec3, local: number): Vec3 {
  const placed = placeAt(instance, point, local)
  const turn = instance.yaw1 - instance.yaw0
  if (!instance.entry || instance.entry.turn.max <= SMALL_TURN || Math.abs(turn) < 1e-9)
    return placed
  const progress = (instanceYaw(instance, local) - instance.yaw0) / turn
  if (progress <= 0 || progress >= 1)
    return placed
  const offset: Vec3 = [(point[0] - instance.center[0]) * instance.warp, 0, (point[2] - instance.center[2]) * instance.warp]
  const arc = rotate(yawQuat(instanceYaw(instance, local)), offset)
  const from = rotate(yawQuat(instance.yaw0), offset)
  const to = rotate(yawQuat(instance.yaw1), offset)
  return [placed[0] - arc[0] + from[0] + (to[0] - from[0]) * progress, placed[1], placed[2] - arc[2] + from[2] + (to[2] - from[2]) * progress]
}

/** The reference-body world pose of a library pose. */
function worldOf(pose: LibraryPose) {
  return solveWorld(pose.root, { ...pose.rotations, hips: multiply(pose.facing, pose.rotations.hips ?? IDENTITY) })
}

function trackLocalTime(instance: Instance, time: number): number {
  const local = (time - instance.start) * (instance.tempo ?? 1)
  return instance.track.loop ? local : Math.min(local, trackDuration(instance.track))
}

/** How far a turn to face may carry her on along the way she came, leg lengths, before a step back is the better one. */
const ONWARD_LIMIT = 0.1

/**
 * Which of the turns to face, by how far each leaves her along the way she came, she takes: the one that carries her
 * on least without drawing her back, within `ONWARD_LIMIT`, so the end of her walk never runs backward; otherwise the
 * one that moves her least.
 */
function onward(along: readonly number[]): number {
  let best = -1
  along.forEach((value, index) => {
    if (value >= -1e-3 && value <= ONWARD_LIMIT && (best < 0 || value < along[best]!))
      best = index
  })
  if (best >= 0)
    return best
  return along.reduce((least, value, index) => Math.abs(value) < Math.abs(along[least]!) ? index : least, 0)
}

/**
 * The library performer: one timeline that plays travel entries chosen by motion matching, varied rests between them,
 * directed acts chosen by intent (layered, or in place of the rest for a whole-body act) and ordinary attention that
 * leads with the eyes. It works on the reference body in leg lengths; a rig solver turns its frames into
 * a rig's pose. Each frame advances by explicit seconds, and every choice draws from the seed, so equal inputs replay
 * equal frames.
 */
export function createLibraryPerformer(options: LibraryPerformerOptions) {
  const { library } = options
  const random = createRandomStream(options.seed)
  const rest = library.tracks.get('idle-breathe')
  if (!rest)
    throw new Error('the motion library has no idle-breathe rest track')
  /** The rest on both feet evenly that travel settles into. */
  const even: Track = rest
  const acts = [...library.tracks.values()].filter(track => track.kind === 'gesture')

  let time = 0
  let current: Instance = {
    track: rest,
    entry: null,
    start: -options.start.restPhase,
    pivot: [0, 0, 0],
    origin: [options.start.x, 0, options.start.z],
    center: [0, 0, 0],
    yaw0: options.start.yaw,
    yaw1: options.start.yaw,
    warp: 1,
  }
  let blend: { rotations: Partial<Record<LibraryBone, Quat>>, root: Vec3, start: number, seconds: number } | null = null
  /** What names the stress a speech beat strokes on. */
  type Beat = Required<Pick<Act, 'accentAt' | 'stressId'>>
  /** A stress of her speech, performer seconds. */
  interface Stress { id: string, at: number, strength: number }
  /** The playing layered act and one that eases out under it. `tempo` scales its clock, `amplitude` its shape. */
  /**
   * `accentAt` is a speech beat's stress, performer seconds, and `stressId` names it. `ease` eases in an act that starts
   * partway into its preparation, because its stress came with less warning than its preparation takes.
   */
  interface Act { track: Track, start: number, tempo: number, amplitude: number, fade: { start: number, from: number } | null, takesOver: boolean, accentAt?: number, stressId?: string, ease?: { start: number, seconds: number }, heldAt?: number }
  let act: Act | null = null
  /** Acts easing out, oldest first: each fades on its own, so a newer one never cuts an older one short. */
  let fading: Act[] = []
  /** The whole-body act that plays in place of her rest, with its tempo and amplitude. */
  let wholeBody: { tempo: number } | null = null
  let lastActSeq = 0
  const lastActOf: Partial<Record<ActKind, string>> = {}
  const rests = [...library.tracks.values()].filter(track => track.kind === 'rest')
  let restDwell = REST_DWELL[0]
  /** The rest she returns to after an act: the one she rested in last, so an act ends where she was. */
  let lastRest: Track = even
  let restHalf: number | null = null
  let style: LibraryStyle = clampStyle(options.style ?? DEFAULT_STYLE)
  const attention = createAttention()
  let gaze = { eyes: { yaw: 0, pitch: 0 }, head: { yaw: 0, pitch: 0 }, looking: false, returning: false, leading: false }
  /**
   * The goal her eyes last answered: `active` while they lead toward it, from the update a new goal first lies far round
   * her until she faces it, and `side` the way they turned (1 her left, -1 her right). An unchanged goal never starts one.
   */
  let lead: { goal: Goal, side: number, active: boolean } | null = null
  let repeats = 0
  let lastFallback: string | null = null
  /** The playing travel entry turns her to face a wave's target or the facing asked for at rest, not toward a goal, so its end is no arrival. */
  let facingTurn = false
  /** A wave waiting for the turn toward its target to end. */
  let deferredWave: LibraryActRequest | null = null
  /** The goal the playing entry was chosen for. */
  let decidedGoal: Goal | null = null
  /** The stop that last decided at its early exit, so it decides again there only for a newer goal. */
  let braked: Instance | null = null
  /** The last goal she was given. */
  let lastGoal: Goal | null = null
  /** The goal she last arrived at, which a turn to `facing` keeps her at until she is given another. */
  let arrivedGoal: Goal | null = null
  /** Her heading as she arrived: the way she came, which the turns to face keep her on. */
  let arrivedHeading = 0
  /** Where her hips stood as she arrived. */
  let arrivedRoot: readonly [number, number] = [0, 0]
  let previous: LibraryPose | null = null
  /**
   * For each step from a stance, how far its turn's pivot lies from the planted ankle at its start, in the track's frame,
   * which is her heading frame when the step begins.
   */
  const pivotOffsets = new Map(library.travel.entries.filter(entry => entry.role === 'step').flatMap((entry) => {
    const track = library.tracks.get(entry.id)
    if (!track)
      return []
    const foot: Foot = entry.foot === 'left' ? 'right' : 'left'
    const opening = sampleTrack(track, 0)
    const ankle = solveWorld(opening.root ?? [0, 0, 0], opening.rotations).position[`${foot}Foot`]
    const center = turnCenter(track, entry, foot)
    return [[entry.id, [center[0] - ankle[0], center[2] - ankle[2]] as const]]
  }))
  /** The entry that plays turns her to `facing`; it ends in a stance, not an arrival. */
  const turnSteps = library.travel.entries.filter(entry => entry.role === 'step' && entry.turn.max > SMALL_TURN)
  let previousArm: Record<Foot, Quat> | null = null
  const contactIds: Record<Foot, number> = { left: 0, right: 0 }
  const planted: Record<Foot, boolean> = { left: false, right: false }
  /** The speech seq read last, the stresses still to get a beat, and the next one's chosen track while it waits to start. */
  let speechSeq: number | null = null
  let planned: Stress[] = []
  let pendingBeat: Stress & { track: Track, candidates: ActCandidate[] } | null = null
  /**
   * The stresses that got a beat: none gets another, unless its beat is dropped before the stroke. No id is reused, so
   * the set only grows, by one short string a beat.
   */
  const beaten = new Set<string>()
  let cancellingSpeech = false
  const beats = acts.filter(track => actFamily('beat', track.id))
  /** The longest preparation of a beat: a stress further off than this needs no decision yet. */
  const beatPrepare = Math.max(0, ...beats.map(firstAccent))

  /** The instance's own pose at performer time `at`, before blending and layers. */
  function sampleInstance(instance: Instance, at: number): { root: Vec3, facing: Quat, rotations: Partial<Record<LibraryBone, Quat>> } {
    const local = trackLocalTime(instance, at)
    const sample = sampleTrack(instance.track, local)
    return { root: placeRootAt(instance, sample.root ?? [0, 0, 0], local), facing: yawQuat(instanceYaw(instance, local)), rotations: sample.rotations }
  }

  function heading(): number {
    return instanceYaw(current, trackLocalTime(current, time))
  }

  /** The live pose's travel features in her heading frame. */
  function features(pose: LibraryPose, dt: number): { features: TravelFeatures, lean: number } {
    const world = worldOf(pose)
    const unturn = yawQuat(-heading())
    const relative = (foot: Foot): [number, number] => {
      const offset = rotate(unturn, sub(world.position[`${foot}Foot`], pose.root))
      return [offset[0], offset[2]]
    }
    const left = relative('left')
    const right = relative('right')
    const speed = previous && dt > 0 ? rotate(unturn, sub(pose.root, previous.root))[2] / dt : 0
    const support = pose.contacts.left && pose.contacts.right ? 'both' : pose.contacts.left ? 'left' : 'right'
    return { features: { support, speed, left, right }, lean: -(left[0] + right[0]) / 2 }
  }

  /**
   * Starts `track` at `at`, `phase` seconds in, aligned so `anchorFoot` (or both feet) stays where the current pose has
   * it. A turn swings her about the anchor's pivot as the turn window opens.
   */
  function begin(track: Track, entry: TravelEntry | null, at: number, from: LibraryPose, anchorFoot: Foot | 'both', warp: number, steer: number, phase = 0, seconds = BLEND_SECONDS, tempo = 1): void {
    const world = worldOf(from)
    const sample = sampleTrack(track, phase)
    const trackWorld = solveWorld(sample.root ?? [0, 0, 0], sample.rotations)
    const pick = (pose: ReturnType<typeof solveWorld>): Vec3 => anchorFoot === 'both'
      ? [(pose.position.leftFoot[0] + pose.position.rightFoot[0]) / 2, 0, (pose.position.leftFoot[2] + pose.position.rightFoot[2]) / 2]
      : [pose.position[`${anchorFoot}Foot`][0], 0, pose.position[`${anchorFoot}Foot`][2]]
    const pivot = pick(trackWorld)
    const center = entry && entry.turn.max > 0 && anchorFoot !== 'both' ? turnCenter(track, entry, anchorFoot) : pivot
    const yaw = heading()
    facingTurn = false
    current = { track, entry, start: at - phase / tempo, pivot, origin: pick(world), center, yaw0: yaw, yaw1: yaw + steer, warp, tempo }
    const next = sampleInstance(current, at)
    const rotations: Partial<Record<LibraryBone, Quat>> = {}
    for (const bone of LIBRARY_BONES) {
      const before = bone === 'hips' ? multiply(from.facing, from.rotations.hips ?? IDENTITY) : from.rotations[bone] ?? IDENTITY
      const after = bone === 'hips' ? multiply(next.facing, next.rotations.hips ?? IDENTITY) : next.rotations[bone] ?? IDENTITY
      rotations[bone] = difference(before, after)
    }
    blend = { rotations, root: sub(from.root, next.root), start: at, seconds }
  }

  /** Where a rest track stands her feet, from her hips in her heading frame. */
  const restStances = new Map<string, Pick<TravelFeatures, 'left' | 'right'>>()
  function restStance(track: Track): Pick<TravelFeatures, 'left' | 'right'> {
    let stance = restStances.get(track.id)
    if (!stance) {
      const sample = sampleTrack(track, 0)
      const root = sample.root ?? [0, 0, 0]
      const position = solveWorld(root, sample.rotations).position
      stance = { left: [position.leftFoot[0] - root[0], position.leftFoot[2] - root[2]], right: [position.rightFoot[0] - root[0], position.rightFoot[2] - root[2]] }
      restStances.set(track.id, stance)
    }
    return stance
  }

  /**
   * How far the turn to `facing` she takes once `entry` leaves her at rest carries her hips along her way, from where
   * `entry` ends. The rest she settles into stands on the middle of the feet `entry` leaves, the turn is laid from that
   * rest's planted foot and swings her round its pivot. A facing further round than one step turns takes another from
   * where the first leaves her feet. Each time `face` takes the step that moves her least along the way she came, as
   * it takes the one that leaves her nearest her goal along it. `arriving` is her heading as she stops.
   */
  function facingDrift(facing: number, entry: TravelEntry, arriving: number): number {
    const off = wrapAngle(facing - arriving)
    if (Math.abs(off) <= FACE_TOLERANCE)
      return 0
    const settled = restStance(even)
    const middle = (stance: Pick<TravelFeatures, 'left' | 'right'>, axis: 0 | 1) => (stance.left[axis] + stance.right[axis]) / 2
    const place = (foot: readonly [number, number]): [number, number] => [middle(entry.exit, 0) + foot[0] - middle(settled, 0), middle(entry.exit, 1) + foot[1] - middle(settled, 1)]
    let stance: Pick<TravelFeatures, 'left' | 'right'> = { left: place(settled.left), right: place(settled.right) }
    const inPlace = turnSteps.filter(step => step.distance === 0)
    let left = off
    let turned = 0
    let z = 0
    for (let turn = 0; turn < 3 && Math.abs(left) > FACE_TOLERANCE && inPlace.length > 0; turn++) {
      const from = stance
      const moves = inPlace.map((step) => {
        const steer = Math.max(-step.turn.max, Math.min(step.turn.max, left))
        const shift = stepShift(from, step, steer, pivotOffsets)
        return { step, steer, z: z + turnVector(shift.x, shift.z, turned).z }
      })
      const move = moves[onward(moves.map(candidate => candidate.z))]!
      z = move.z
      turned += move.steer
      left -= move.steer
      stance = move.step.exit
    }
    return z
  }

  /** The matcher's view of `facingDrift` for a decision now: headings come relative to hers. */
  function settleFor(intent: LibraryIntent): TravelQuery['settle'] {
    const facing = intent.facing
    if (facing == null)
      return undefined
    const now = heading()
    return (entry, relative) => facingDrift(facing, entry, now + relative)
  }

  /** The goal from her hips, in her heading frame. */
  function wayTo(intent: LibraryIntent, pose: LibraryPose): TravelQuery['goal'] {
    if (!intent.goal)
      return null
    const toGoal = sub([intent.goal.x, 0, intent.goal.z], [pose.root[0], 0, pose.root[2]])
    const ahead = rotate(yawQuat(-heading()), toGoal)
    return { distance: Math.hypot(ahead[0], ahead[2]), heading: Math.atan2(ahead[0], ahead[2]), urgency: intent.goal.urgency }
  }

  /**
   * The lead for her goal, started on the update a goal first differs from the one she answered (issue 465): active when
   * it lies beyond `ARRIVE_TOLERANCE`, so she must still travel to it, and more than `RETURN_HEADING` round her. A goal
   * that moves less than `ARRIVE_TOLERANCE` is the same destination, so a running lead keeps its `LEAD_RELEASE` hold; one
   * that moves further is a new destination and must lie `RETURN_HEADING` round her to lead afresh.
   */
  function leadFor(intent: LibraryIntent, pose: LibraryPose): typeof lead {
    const goal = goalOf(intent)
    const way = wayTo(intent, pose)
    if (!goal || !way) {
      lead = null
      return lead
    }
    if (lead === null || goalApart(goal, lead.goal) > GOAL_CHANGE) {
      // A lead that runs keeps its side for a goal behind her, so a new goal there never swaps the eyes across.
      const running = lead?.active === true
      const moved = running && goalApart(goal, lead!.goal) <= ARRIVE_TOLERANCE
      lead = {
        goal,
        side: running && Math.abs(way.heading) > NEAR_BEHIND ? lead!.side : Math.sign(way.heading) || 1,
        active: way.distance > ARRIVE_TOLERANCE && Math.abs(way.heading) > (moved ? LEAD_RELEASE : RETURN_HEADING),
      }
    }
    return lead
  }

  /** Her way to the goal; a goal straight behind her counts on the side her eyes led to, so the turn goes where they look. */
  function goalQuery(intent: LibraryIntent, pose: LibraryPose): TravelQuery['goal'] {
    const way = wayTo(intent, pose)
    const led = leadFor(intent, pose)
    if (!way || !led?.active || Math.abs(way.heading) <= NEAR_BEHIND || Math.sign(way.heading) === led.side)
      return way
    return { ...way, heading: -way.heading }
  }

  /**
   * `landed`, at a stop's early exit: the foot that landed, the only one that may anchor what comes next. Only a turn on
   * the spot takes over there; without one the stop plays on to its end.
   */
  function decide(events: LibraryEvent[], intent: LibraryIntent, at: number, pose: LibraryPose, dt: number, landed: Foot | null = null): void {
    const measured = features(pose, dt)
    const live = landed ? { ...measured.features, support: landed } : measured.features
    const lean = measured.lean
    const goal = goalQuery(intent, pose)
    decidedGoal = goalOf(intent)
    const from = current.entry ? current.entry.role : 'rest'
    const choice = chooseTravel(library.travel, { from, current: current.entry, pose: live, lean, goal, repeats, pivotOffsets, settle: settleFor(intent) }, random)
    if (landed && (!choice.entry || !turnsInPlace(choice.entry)))
      return
    if (choice.fallback) {
      if (lastFallback !== choice.fallback)
        events.push({ kind: 'fallback', time: at, reason: choice.fallback })
      lastFallback = choice.fallback
      if (!current.entry)
        return
    }
    else {
      lastFallback = null
    }
    const ended = current.entry !== null && at - current.start >= trackDuration(current.track) - 1e-9
    if (!choice.entry) {
      if (ended) {
        // A stop ends in a stance: hand over to the rest loop on both feet. A goal still out of reach was reported as a fallback.
        if (!facingTurn && (!goal || goal.distance < ARRIVE_TOLERANCE)) {
          events.push({ kind: 'arrive', time: at, error: goal ? goal.distance : 0 })
          // A walk whose goal was withdrawn far from it arrived nowhere.
          arrivedGoal = lastGoal && goalApart(lastGoal, { x: pose.root[0], z: pose.root[2], line: lastGoal.line }) < ARRIVE_TOLERANCE ? lastGoal : null
          arrivedHeading = heading()
          arrivedRoot = [pose.root[0], pose.root[2]]
        }
        // Travel ends on both feet evenly: she settles into the even rest and moves her weight onto one leg only after a
        // few breaths, so her hips do not slide toward a foot as she comes to rest or as a host takes her legs back.
        lastRest = even
        restHalf = null
        restDwell = REST_DWELL[0]
        // After a turn to face, her hips settle over the feet the pivot left them beside as slowly as a change of rest,
        // so what is left of the pivot does not slide her along the way she came.
        begin(even, null, at, pose, 'both', 1, 0, 0, facingTurn ? REST_BLEND_SECONDS : BLEND_SECONDS)
      }
      return
    }
    const track = library.tracks.get(choice.entry.id)
    if (!track) {
      events.push({ kind: 'fallback', time: at, reason: 'library-missing-track' })
      return
    }
    events.push({ kind: 'travel-choice', time: at, from: current.entry?.id ?? rest!.id, chosen: choice.entry.id, warp: choice.warp, steer: choice.steer, candidates: choice.candidates, phase: 0, goal: placeOf(decidedGoal) })
    repeats = current.entry && styleOf(current.entry.id) === styleOf(choice.entry.id) ? repeats + 1 : 0
    // The foot that keeps its contact through the switch anchors the new entry.
    const stepping = choice.entry.foot
    const anchor: Foot = stepping === 'left' ? 'right' : 'left'
    begin(track, choice.entry, at, pose, anchor, choice.warp, choice.steer)
  }

  /**
   * When a stop that leaves her goal behind her hands over before its end: at the first exit its track lists, once her
   * free foot has landed and her weight goes onto it, or as soon as a newer goal comes after that exit. A stop that
   * brings her to her goal or leaves it ahead of her, or one asked to stop walking, plays its whole settle. Null while
   * the stop plays on.
   */
  function brakeExit(intent: LibraryIntent, dt: number): number | null {
    if (current.entry?.role !== 'stop' || !intent.goal || (current === braked && !goalChanged(intent)))
      return null
    const duration = trackDuration(current.track)
    const exit = current.track.exits.find(at => at < duration - 1e-9)
    const at = exit === undefined ? null : current.start + exit
    if (at === null || time < at - 1e-9)
      return null
    const end = sampleInstance(current, current.start + duration).root
    const ahead = rotate(yawQuat(-heading()), sub([intent.goal.x, 0, intent.goal.z], [end[0], 0, end[2]]))
    if (Math.hypot(ahead[0], ahead[2]) < ARRIVE_TOLERANCE || Math.abs(Math.atan2(ahead[0], ahead[2])) <= BRAKE_HEADING)
      return null
    // Reached this update, it hands over on the exit itself; a goal that comes later, when it comes.
    return at > time - dt ? at : time
  }

  /** How long after a stride begins it still matches the entries that begin like it: while its stepping foot trails. */
  function redirectWindow(instance: Instance): number {
    const entry = instance.entry
    if (!entry || entry.role !== 'stride')
      return -1
    return instance.track.contacts.find(contact => contact.foot === entry.foot && contact.start <= 1e-6)?.end ?? -1
  }

  function goalOf(intent: LibraryIntent): Goal | null {
    return intent.goal && { x: intent.goal.x, z: intent.goal.z, line: intent.goal.line === true }
  }

  function goalChanged(intent: LibraryIntent): boolean {
    const goal = goalOf(intent)
    if (!goal || !decidedGoal)
      return goal !== decidedGoal
    return goalApart(goal, decidedGoal) > GOAL_CHANGE
  }

  /**
   * A goal that changes just after a heel strike: the newly loaded foot already carries her, so the stride that plays
   * may hand over at once, at the same phase, to an entry that begins the same way, such as a stop or a turn over that
   * foot. Its free foot then brakes or redirects instead of carrying her a stride further toward the old goal.
   */
  function redirect(events: LibraryEvent[], intent: LibraryIntent, at: number, pose: LibraryPose, dt: number): void {
    decidedGoal = goalOf(intent)
    const phase = at - current.start
    const { features: live, lean } = features(pose, dt)
    const choice = chooseTravel(library.travel, { from: current.entry!.role, current: current.entry, pose: live, lean, goal: goalQuery(intent, pose), repeats, redirect: true, settle: settleFor(intent) }, random)
    if (!choice.entry)
      return
    const track = library.tracks.get(choice.entry.id)
    if (!track)
      return
    events.push({ kind: 'travel-choice', time: at, from: current.entry!.id, chosen: choice.entry.id, warp: choice.warp, steer: choice.steer, candidates: choice.candidates, phase, goal: placeOf(decidedGoal) })
    if (styleOf(current.entry!.id) !== styleOf(choice.entry.id))
      repeats = 0
    const anchor: Foot = choice.entry.foot === 'left' ? 'right' : 'left'
    begin(track, choice.entry, at, pose, anchor, choice.warp, choice.steer, phase)
  }

  /**
   * At rest without a goal, she turns on the spot toward `facing` once she has settled, stepping with a foot that does
   * not carry her. A turn step swings her round its planted foot, so a turn after a walk pivots on the foot that keeps her
   * where she arrived along the way she came: neither past her last goal nor back from it. Otherwise she steps with the
   * foot on the side she turns to. A wider turn than one step takes the next step after it.
   */
  function face(events: LibraryEvent[], facing: number, dt: number): void {
    if (wholeBody || time - current.start < FACE_SETTLE_SECONDS)
      return
    const off = wrapAngle(facing - heading())
    if (Math.abs(off) <= FACE_TOLERANCE)
      return
    const pose: LibraryPose = { ...compose(time, false).pose, contacts: previous!.contacts }
    const live = features(pose, dt).features
    const free = turnSteps.filter(entry => live.support === 'both' || live.support !== entry.foot)
    const sided = free.find(candidate => candidate.foot === (off > 0 ? 'left' : 'right')) ?? free[0]
    const inPlace = free.filter(entry => entry.distance === 0)
    let entry = sided
    if (arrivedGoal && inPlace.length > 0) {
      // By the rule her settle was planned with: along the way she came, which after a first turn lies across her
      // heading, from where she arrived.
      const moved = rotate(yawQuat(-arrivedHeading), [pose.root[0] - arrivedRoot[0], 0, pose.root[2] - arrivedRoot[1]])[2]
      const along = inPlace.map((candidate) => {
        const shift = stepShift(live, candidate, Math.max(-candidate.turn.max, Math.min(candidate.turn.max, off)), pivotOffsets)
        return moved + turnVector(shift.x, shift.z, wrapAngle(heading() - arrivedHeading)).z
      })
      entry = inPlace[onward(along)]!
    }
    const track = entry && library.tracks.get(entry.id)
    if (!entry || !track)
      return
    const steer = Math.max(-entry.turn.max, Math.min(entry.turn.max, off))
    events.push({ kind: 'travel-choice', time, from: current.track.id, chosen: entry.id, warp: 1, steer, candidates: [], phase: 0, goal: null })
    decidedGoal = null
    begin(track, entry, time, pose, entry.foot === 'left' ? 'right' : 'left', 1, steer)
    facingTurn = true
  }

  /**
   * The weight an act owns its groups with at `at`: eased in over its preparation, out over its recovery or a fade. A
   * fade starts from the weight the act had, ease included, and that ease stops where the fade begins, so the weight
   * of a fading act only falls.
   */
  function actWeightAt(layer: Act, at: number): number {
    const easeAt = layer.fade ? Math.min(at, layer.fade.start) : at
    const eased = layer.ease ? smoothstep((easeAt - layer.ease.start) / layer.ease.seconds) : 1
    const weight = eased * phaseWeightAt(layer, at)
    return layer.fade ? Math.min(weight, layer.fade.from * (1 - smoothstep((at - layer.fade.start) / ACT_FADE_SECONDS))) : weight
  }

  /** The act's own time at `at`; a beat dropped before its stroke holds where it was, so it eases out short of it. */
  function actLocalAt(layer: Act, at: number): number {
    return layer.heldAt ?? (at - layer.start) * layer.tempo
  }

  function phaseWeightAt(layer: Act, at: number): number {
    const local = actLocalAt(layer, at)
    const phases = layer.track.phases!
    // A beat's track keys its own anticipation from rest, so it takes the body quickly and lets its keys lead the
    // pelvis before the ribs and the hand; a slow ramp over the whole preparation would bunch them up at its end.
    const ramp = isBeat(layer) ? Math.min(phases.prepare[1], BEAT_RAMP) : phases.prepare[1]
    return local < ramp
      ? smoothstep(local / Math.max(ramp, 1e-6))
      : local < phases.recover[0] ? 1 : 1 - smoothstep((local - phases.recover[0]) / (phases.recover[1] - phases.recover[0]))
  }

  /**
   * One act over the pose. The arms it owns cross-fade from the pose into the act's, its shape scaled about its first
   * frame by the style's amplitude; the trunk and head take the act's turn from its own start on top of the pose, so a
   * nod or a wave's look carries over a breath or a walk.
   */
  function layerAct(rotations: Partial<Record<LibraryBone, Quat>>, layer: Act, local: number, weight: number, armWeight: number): Partial<Record<LibraryBone, Quat>> {
    const sample = sampleTrack(layer.track, local)
    const first = sampleTrack(layer.track, 0)
    const out = { ...rotations }
    for (const bone of layer.track.bones) {
      const value = sample.rotations[bone]!
      const origin = first.rotations[bone]!
      const group = BONE_GROUP[bone]
      const arm = group === 'leftArm' || group === 'rightArm'
      // An arm grows less than the trunk, so a larger wave still clears the head.
      const shaped = partial(multiply(conjugateQ(origin), value), arm ? 1 + (layer.amplitude - 1) * ARM_AMPLITUDE_SHARE : layer.amplitude)
      if (arm)
        out[bone] = slerp(out[bone] ?? IDENTITY, multiply(origin, shaped), armWeight)
      else
        out[bone] = multiply(out[bone] ?? IDENTITY, partial(shaped, weight))
    }
    return out
  }

  /** The performance's own pose at `at`: the instance, its switch blend and, unless `withActs` is false, the act layers. */
  function compose(at: number, withActs = true): { pose: Omit<LibraryPose, 'contacts'>, actWeight: number, actLocal: number } {
    const base = sampleInstance(current, at)
    let rotations = { ...base.rotations }
    let root = base.root
    let facingHips = multiply(base.facing, rotations.hips ?? IDENTITY)
    if (blend) {
      const weight = 1 - smoothstep((at - blend.start) / blend.seconds)
      if (weight <= 0) {
        blend = null
      }
      else {
        for (const bone of LIBRARY_BONES) {
          const offset = partial(blend.rotations[bone] ?? IDENTITY, weight)
          if (bone === 'hips')
            facingHips = multiply(offset, facingHips)
          else
            rotations[bone] = multiply(offset, rotations[bone] ?? IDENTITY)
        }
        root = add(root, [blend.root[0] * weight, blend.root[1] * weight, blend.root[2] * weight])
      }
    }
    rotations.hips = multiply(conjugateQ(base.facing), facingHips)
    let actWeight = 0
    let actLocal = 0
    if (withActs) {
      for (const layer of [...fading, act]) {
        if (!layer || at < layer.start)
          continue
        const local = actLocalAt(layer, at)
        const weight = actWeightAt(layer, at)
        if (local >= trackDuration(layer.track) || (layer.fade && at - layer.fade.start >= ACT_FADE_SECONDS)) {
          if (layer === act)
            act = null
          else
            fading = fading.filter(other => other !== layer)
          continue
        }
        // An act that takes the arms from another eases them over, however fast its own preparation is; once it fades,
        // that ease stops where it was, so the arms only leave it.
        const takeover = smoothstep(((layer.fade ? Math.min(at, layer.fade.start) : at) - layer.start) / ACT_FADE_SECONDS)
        const armWeight = layer.takesOver ? Math.min(weight, takeover) : weight
        rotations = layerAct(rotations, layer, local, weight, armWeight)
        if (layer === act) {
          actWeight = weight
          actLocal = local
        }
      }
    }
    return { pose: { root, facing: base.facing, rotations }, actWeight, actLocal }
  }

  function contactsAt(at: number): LibraryPose['contacts'] {
    const local = trackLocalTime(current, at)
    const contacts = {} as LibraryPose['contacts']
    for (const foot of FEET) {
      const pivot = pivotAt(current.track.contacts, foot, current.track.loop ? local % trackDuration(current.track) : local)
      if (pivot && !planted[foot])
        contactIds[foot] += 1
      planted[foot] = pivot !== null
      contacts[foot] = pivot ? { pivot, id: contactIds[foot] } : null
    }
    return contacts
  }

  function swingingForwardNow(world: ReturnType<typeof worldOf>): Record<Foot, boolean> {
    const swinging = { left: false, right: false }
    if (previousArm) {
      for (const foot of FEET) {
        // An arm swings forward while its upper arm's tip moves toward +Z in her heading frame.
        const bone = `${foot}UpperArm` as const
        const unturn = yawQuat(-heading())
        const tip = (q: Quat) => rotate(unturn, rotate(q, [foot === 'left' ? 1 : -1, 0, 0]))[2]
        swinging[foot] = tip(world.rotation[bone]) > tip(previousArm[foot])
      }
    }
    return swinging
  }

  function travelling(): boolean {
    return current.entry !== null
  }

  /**
   * The turn on the spot toward a wave's target far round her side, at rest, and when the wave may begin, as the turn's
   * window closes. Null when she need not or cannot turn.
   */
  function faceWave(target: Vec3, pose: LibraryPose): { entry: TravelEntry, track: Track, steer: number, delay: number, left: number } | null {
    if (options.turnToWave === false || travelling() || wholeBody)
      return null
    const world = worldOf(pose)
    const toward = rotate(yawQuat(-heading()), sub(target, world.position.upperChest))
    const off = Math.atan2(toward[0], toward[2])
    if (Math.abs(off) <= WAVE_FACING)
      return null
    // A turn opens best with the foot on its side: turning left, she steps out with the left foot.
    const foot: Foot = off > 0 ? 'left' : 'right'
    const entry = library.travel.entries.find(candidate => candidate.role === 'step' && candidate.distance === 0 && candidate.foot === foot && candidate.turn.max > 0)
    const track = entry && library.tracks.get(entry.id)
    if (!entry || !track || (pose.contacts.left === null) !== (pose.contacts.right === null))
      return null
    const steer = Math.sign(off) * Math.min(entry.turn.max, Math.abs(off) - WAVE_FACING_SLACK)
    return { entry, track, steer, delay: entry.turn.end, left: Math.abs(off) - Math.abs(steer) }
  }

  function chooseActNow(events: LibraryEvent[], request: LibraryActRequest, pose: LibraryPose): void {
    deferredWave = null
    const world = worldOf(pose)
    const facing = request.kind === 'wave' ? faceWave(request.target, pose) : null
    if (facing && facing.left > WAVE_FACING) {
      // Someone behind her is out of one turn's reach: turn as far as it goes and choose the wave when it ends.
      turnToFace(events, facing, pose)
      deferredWave = request
      return
    }
    const direction = request.kind === 'wave' ? unit3(rotate(yawQuat(-(heading() + (facing?.steer ?? 0))), sub(request.target, world.position.upperChest))) : undefined
    const choice = chooseAct(acts, {
      kind: request.kind,
      direction,
      region: request.kind === 'touch' ? request.region : undefined,
      accentIn: 'accentIn' in request ? request.accentIn ?? 0 : 0,
      swingingForward: swingingForwardNow(world),
      travelling: travelling(),
      last: lastActOf[request.kind] ?? null,
    }, random)
    events.push({ kind: 'act-choice', time, request: request.kind, chosen: choice.track?.id ?? null, delay: choice.delay, candidates: choice.candidates })
    if (!choice.track) {
      events.push({ kind: 'fallback', time, reason: 'no-act-for-request' })
      return
    }
    lastActOf[request.kind] = choice.track.id
    if (facing)
      turnToFace(events, facing, pose)
    const tempo = 1 + 0.12 * style.energy
    const amplitude = 1 + 0.3 * style.energy
    // Whatever plays now eases out from where it is, so nothing snaps back to rest.
    if (wholeBody) {
      events.push({ kind: 'act-interrupted', time, id: current.track.id, by: choice.track.id })
      wholeBody = null
      begin(restTrack(), null, time, pose, 'both', 1, 0, 0, WHOLE_BODY_BLEND_SECONDS)
    }
    const takesOver = act !== null
    if (act) {
      events.push({ kind: 'act-interrupted', time, id: act.track.id, by: choice.track.id })
      fading.push({ ...act, fade: { start: time, from: actWeightAt(act, time) } })
      act = null
    }
    if (isWholeBody(choice.track)) {
      wholeBody = { tempo }
      begin(choice.track, null, time, pose, 'both', 1, 0, 0, WHOLE_BODY_BLEND_SECONDS, tempo)
      return
    }
    act = { track: choice.track, start: time + choice.delay + (facing?.delay ?? 0), tempo, amplitude, fade: null, takesOver }
  }

  function turnToFace(events: LibraryEvent[], facing: NonNullable<ReturnType<typeof faceWave>>, pose: LibraryPose): void {
    events.push({ kind: 'travel-choice', time, from: current.track.id, chosen: facing.entry.id, warp: 1, steer: facing.steer, candidates: [], phase: 0, goal: null })
    begin(facing.track, facing.entry, time, pose, facing.entry.foot === 'left' ? 'right' : 'left', 1, facing.steer)
    facingTurn = true
  }

  function restTrack(): Track {
    return lastRest
  }

  /**
   * At rest she changes how she stands now and then: after a few breaths, at one of the loop's exits, she moves her
   * weight into another rest, chosen from the seed and never the one she is in.
   */
  function varyRest(events: LibraryEvent[], pose: LibraryPose): void {
    if (current.entry || wholeBody || current.track.kind !== 'rest' || rests.length < 2)
      return
    const half = Math.floor(trackLocalTime(current, time) / (trackDuration(current.track) / 2))
    if (restHalf === null || half === restHalf) {
      restHalf = half
      return
    }
    restHalf = half
    if (--restDwell > 0)
      return
    const others = rests.filter(track => track !== current.track)
    const next = others[Math.min(others.length - 1, Math.floor(random() * others.length))]!
    restDwell = REST_DWELL[0] + Math.floor(random() * (REST_DWELL[1] - REST_DWELL[0] + 1))
    events.push({ kind: 'rest-choice', time, from: current.track.id, chosen: next.id })
    lastRest = next
    restHalf = null
    begin(next, null, time, pose, 'both', 1, 0, 0, REST_BLEND_SECONDS)
  }

  /**
   * Whether a walk is about to ask for her attention: a start, stop, short step or turn plays, or the goal is near or
   * far round, so the next step brakes or turns. From rest, a new goal far round her asks for it on the update it
   * arrives, before the step that answers it starts (issue 465).
   */
  function demanding(intent: LibraryIntent, pose: LibraryPose): boolean {
    const entry = current.entry
    if (!entry)
      return leadFor(intent, pose)?.active === true
    if (entry.role !== 'stride' || entry.turn.max > SMALL_TURN)
      return true
    const goal = goalQuery(intent, pose)
    return goal !== null && (goal.distance < RETURN_DISTANCE || Math.abs(goal.heading) > RETURN_HEADING)
  }

  /** Turns the trunk's top, neck and head by the head's share of attention, on top of the composed pose. */
  function lookWith(rotations: Partial<Record<LibraryBone, Quat>>, head: GazeAngles, weight: number): Partial<Record<LibraryBone, Quat>> {
    const out = { ...rotations }
    for (const bone of ['upperChest', 'neck', 'head'] as const) {
      const yaw = head.yaw * HEAD_SHARE[bone] * weight
      const pitch = head.pitch * PITCH_SHARE[bone] * weight
      const turn = multiply(yawQuat(yaw), [Math.sin(pitch / 2), 0, 0, Math.cos(pitch / 2)])
      out[bone] = multiply(turn, out[bone] ?? IDENTITY)
    }
    return out
  }

  function attend(intent: LibraryIntent, pose: LibraryPose, dt: number): void {
    // A goal far round her is where her way now lies: the eyes go there on the update it arrives and the head follows,
    // before any step turns her, and they come back as she faces it (issue 465).
    const way = goalQuery(intent, pose)
    const led = leadFor(intent, pose)
    let leadYaw: number | null = null
    if (way && led?.active) {
      // The way unwound to the lead's side, so a goal behind her never swaps the eyes across.
      const yaw = Math.sign(way.heading) !== led.side && Math.abs(way.heading) > Math.PI / 2 ? way.heading + led.side * 2 * Math.PI : way.heading
      if (Math.abs(yaw) < LEAD_RELEASE || way.distance <= ARRIVE_TOLERANCE)
        led.active = false
      else
        leadYaw = yaw
    }
    const attends = intent.attend !== false
    const look = attends ? intent.look : null
    const returning = Boolean(look) && demanding(intent, pose)
    let goal: GazeAngles | null = null
    if (look && !returning) {
      const world = worldOf(pose)
      const toward = rotate(yawQuat(-heading()), sub(look.target, world.position.head))
      goal = { yaw: Math.atan2(toward[0], toward[2]), pitch: -Math.atan2(toward[1], Math.hypot(toward[0], toward[2])) }
    }
    const looking = goal !== null
    const leading = attends && !looking && leadYaw !== null
    if (leading)
      goal = { yaw: leadYaw!, pitch: 0 }
    const limits = travelling() ? TRAVEL_ATTENTION : REST_ATTENTION
    const angles = attention.step(dt, goal, limits)
    // Switched off, her attention eases to her way unseen, so switching it back on starts from there.
    gaze = attends ? { ...angles, looking, returning, leading } : { eyes: { yaw: 0, pitch: 0 }, head: { yaw: 0, pitch: 0 }, looking: false, returning: false, leading: false }
  }

  function setStyle(next: LibraryStyle): void {
    style = clampStyle(next)
  }

  let cancelling = false
  /** Ends the act that plays, from where it is: a layered act eases out, a whole-body act blends back into her rest. */
  function cancel(): void {
    cancelling = true
  }

  function endActNow(events: LibraryEvent[]): void {
    cancelling = false
    deferredWave = null
    if (act) {
      events.push({ kind: 'act-interrupted', time, id: act.track.id, by: 'cancel' })
      fading.push({ ...act, fade: { start: time, from: actWeightAt(act, time) } })
      act = null
    }
    if (wholeBody && previous) {
      events.push({ kind: 'act-interrupted', time, id: current.track.id, by: 'cancel' })
      wholeBody = null
      begin(restTrack(), null, time, { ...compose(time, false).pose, contacts: previous.contacts }, 'both', 1, 0, 0, WHOLE_BODY_BLEND_SECONDS)
    }
  }

  function isBeat(layer: Act | null): layer is Act & Beat {
    return layer !== null && layer.stressId !== undefined
  }

  /** Whether another act holds the body so a beat cannot start: a whole-body act, a turn to wave, or a directed act. */
  function busyForBeats(): boolean {
    if (wholeBody || deferredWave || facingTurn)
      return true
    return act !== null && !isBeat(act) && (time - act.start) * act.tempo < act.track.phases!.recover[0]
  }

  /** The stresses that get a beat: strong enough, and at least `BEAT_GAP` apart, the stronger winning a clash. */
  function pickStresses<T extends { at: number, strength: number }>(accents: readonly T[]): T[] {
    const kept: T[] = []
    for (const accent of [...accents].sort((a, b) => a.at - b.at)) {
      if (!Number.isFinite(accent.at) || !(accent.strength >= BEAT_MIN_STRENGTH))
        continue
      const last = kept.at(-1)
      if (!last || accent.at - last.at >= BEAT_GAP)
        kept.push(accent)
      else if (accent.strength > last.strength)
        kept[kept.length - 1] = accent
    }
    return kept
  }

  function fadeBeat(events: LibraryEvent[], reason: 'changed' | 'cancelled'): void {
    if (!isBeat(act))
      return
    events.push({ kind: 'beat-dropped', time, accent: act.accentAt, reason })
    if ((time - act.start) * act.tempo < firstAccent(act.track))
      beaten.delete(act.stressId)
    fading.push({ ...act, fade: { start: time, from: actWeightAt(act, time) }, heldAt: actLocalAt(act, time) })
    act = null
  }

  /**
   * Turns the clock of a beat that has not struck toward its own stress, still to come or just sounded, and keeps the
   * beat when its stroke then lands within `SPEECH_SYNC_SECONDS` of it. Otherwise, and when the host no longer lists the
   * stress, the beat eases out.
   */
  function follow(events: LibraryEvent[], beat: Act & Beat, stress: Stress | undefined): void {
    const played = (time - beat.start) * beat.tempo
    const preparation = firstAccent(beat.track) - played
    if (preparation <= 0)
      return
    if (stress) {
      const untilStress = stress.at - time
      const tempo = untilStress > 0 ? Math.min(BEAT_TEMPO[1], Math.max(BEAT_TEMPO[0], preparation / untilStress)) : BEAT_TEMPO[1]
      const strokeError = time + preparation / tempo - stress.at
      if (Math.abs(strokeError) <= SPEECH_SYNC_SECONDS) {
        if (Math.abs(stress.at - beat.accentAt) > 1e-3) {
          events.push({ kind: 'beat-retimed', time, id: beat.track.id, from: beat.accentAt, accent: stress.at, tempo })
          beat.start = time - played / tempo
          beat.tempo = tempo
          beat.accentAt = stress.at
        }
        return
      }
    }
    fadeBeat(events, 'changed')
  }

  /**
   * Reads her speech. A new delivery replaces the stresses: the beat that prepares follows its own, and the next beats
   * are chosen among the stresses still to come that have none, those at least `BEAT_GAP` past the beat that plays.
   * Without speech, stresses not yet begun are dropped, and the beat that plays finishes.
   */
  function hear(events: LibraryEvent[], speech: LibrarySpeech | null | undefined): void {
    if (cancellingSpeech) {
      cancellingSpeech = false
      for (const accent of [...planned, ...pendingBeat ? [pendingBeat] : []])
        events.push({ kind: 'beat-dropped', time, accent: accent.at, reason: 'cancelled' })
      planned = []
      pendingBeat = null
      fadeBeat(events, 'cancelled')
    }
    if (!speech) {
      speechSeq = null
      planned = []
      pendingBeat = null
      return
    }
    if (speech.seq === speechSeq)
      return
    speechSeq = speech.seq
    pendingBeat = null
    const listed: Stress[] = speech.accents.map(accent => ({ id: accent.id, at: time + accent.in, strength: accent.strength }))
    const preparing = act
    if (isBeat(preparing))
      follow(events, preparing, listed.find(stress => stress.id === preparing.stressId))
    const playingAt = isBeat(act) ? act.accentAt : Number.NEGATIVE_INFINITY
    planned = pickStresses(listed.filter(stress => stress.at >= time && !beaten.has(stress.id) && stress.at - playingAt >= BEAT_GAP))
  }

  /**
   * Starts the next stress's beat so its stroke lands on the stress. The track is chosen once the stress is within the
   * longest preparation, and starts when the rest of its preparation fits. A stress that comes with less warning than
   * the beat prepares for starts it partway and eases it in; one with too little warning, or that passed while another
   * act held the body, gets none.
   */
  function placeBeats(events: LibraryEvent[], pose: LibraryPose, dt: number): void {
    while (planned.length > 0 || pendingBeat) {
      const next = pendingBeat ?? planned[0]!
      const due = next.at - time
      if (due < -BEAT_MISSED || (due < BEAT_MIN_WARNING && !pendingBeat)) {
        events.push({ kind: 'beat-dropped', time, accent: next.at, reason: due < -BEAT_MISSED ? 'missed' : 'late' })
        if (pendingBeat)
          pendingBeat = null
        else
          planned.shift()
        continue
      }
      if (busyForBeats()) {
        if (due < BEAT_MIN_WARNING) {
          events.push({ kind: 'beat-dropped', time, accent: next.at, reason: 'busy' })
          if (pendingBeat)
            pendingBeat = null
          else
            planned.shift()
          continue
        }
        return
      }
      // The beat that plays keeps its arms until just after its own stress.
      if (isBeat(act) && time < act.accentAt + BEAT_SETTLE)
        return
      if (!pendingBeat) {
        if (due > beatPrepare + dt)
          return
        const choice = chooseAct(beats, {
          kind: 'beat',
          accentIn: due,
          strength: next.strength,
          swingingForward: swingingForwardNow(worldOf(pose)),
          travelling: travelling(),
          last: lastActOf.beat ?? null,
        }, random)
        planned.shift()
        if (!choice.track) {
          events.push({ kind: 'beat-dropped', time, accent: next.at, reason: 'busy' })
          continue
        }
        pendingBeat = { ...next, track: choice.track, candidates: choice.candidates }
      }
      const beat = pendingBeat!
      const stroke = firstAccent(beat.track)
      if (due > stroke + dt / 2)
        return
      pendingBeat = null
      beaten.add(beat.id)
      // Within a frame of its stroke is on time; more than that leaves out part of the preparation.
      const skipped = stroke - due > dt ? stroke - due : 0
      lastActOf.beat = beat.track.id
      events.push({ kind: 'beat-choice', time, accent: beat.at, strength: beat.strength, chosen: beat.track.id, skipped, candidates: beat.candidates })
      const takesOver = act !== null
      if (act)
        fading.push({ ...act, fade: { start: time, from: actWeightAt(act, time) } })
      const amplitude = (0.75 + 0.4 * beat.strength) * (1 + 0.3 * style.energy)
      act = {
        track: beat.track,
        start: time + due - stroke,
        tempo: 1,
        amplitude,
        fade: null,
        takesOver,
        accentAt: beat.at,
        stressId: beat.id,
        ease: skipped > 0 ? { start: time, seconds: Math.max(due, BEAT_MIN_WARNING) } : undefined,
      }
      return
    }
  }

  /**
   * How long the first sound of her speech should wait, seconds, for a beat to prepare its stroke on the first stress of
   * `stresses` that would get one, each `in` seconds after that sound could otherwise play, given up to `allowance`
   * seconds. Preparation already under way counts. Zero when no stress is strong enough for a beat, another act holds
   * the body, or the beat fits without waiting.
   * The host caps what it grants; the beat then starts partway if it must.
   */
  function speechLead(stresses: readonly { in: number, strength: number }[], allowance: number): number {
    // The same stresses `hear` keeps: a weak or clashing opening stress gets no beat and so no lead-in.
    const picked = pickStresses(stresses.map(stress => ({ at: stress.in, strength: stress.strength })))[0]
    const accent = picked && { in: picked.at, strength: picked.strength }
    if (!accent || !(accent.in >= 0) || busyForBeats() || isBeat(act) || beats.length === 0)
      return 0
    const choice = chooseAct(beats, {
      kind: 'beat',
      accentIn: accent.in + allowance,
      strength: accent.strength,
      swingingForward: { left: false, right: false },
      travelling: travelling(),
      last: lastActOf.beat ?? null,
    }, () => 0.5)
    return choice.track ? Math.max(0, firstAccent(choice.track) - accent.in) : 0
  }

  /** Ends her speech now: no further beats, and a beat that plays eases out from where it is. */
  function cancelSpeech(): void {
    cancellingSpeech = true
  }

  function step(dt: number, intent: LibraryIntent): LibraryPerformerFrame {
    const events: LibraryEvent[] = []
    time += dt
    if (intent.goal) {
      lastGoal = goalOf(intent)
      if (arrivedGoal && goalApart(lastGoal!, arrivedGoal) > GOAL_CHANGE)
        arrivedGoal = null
    }
    if (cancelling)
      endActNow(events)
    if (previous && goalChanged(intent) && time - current.start <= redirectWindow(current) + 1e-9)
      redirect(events, intent, time, { ...compose(time, false).pose, contacts: previous.contacts }, dt)
    // A whole-body act holds a goal until it ends, then she returns to her rest from where it left her.
    if (wholeBody && previous && trackLocalTime(current, time) >= trackDuration(current.track) - 1e-9) {
      wholeBody = null
      begin(restTrack(), null, time, { ...compose(time, false).pose, contacts: previous.contacts }, 'both', 1, 0, 0, BLEND_SECONDS)
    }
    // Hand over at the end of a travel entry, or a stop at its early exit; at rest, a new goal may start a walk at once.
    // A whole-body act holds her where she is: no travel decision while it plays.
    for (let guard = wholeBody === null ? 0 : 4; guard < 4; guard++) {
      const end = current.entry ? current.start + trackDuration(current.track) : null
      const early = previous && end !== null && time < end - 1e-9 ? brakeExit(intent, dt) : null
      const due = early !== null || (end !== null ? time >= end - 1e-9 : intent.goal !== null)
      if (!due || !previous)
        break
      if (early !== null)
        braked = current
      const at = early ?? end ?? time
      // The switch blends travel into travel; acts are layered once, after the blend.
      const before = { ...compose(at, false).pose, contacts: previous.contacts }
      const was = current
      decide(events, intent, at, before, dt, early !== null ? was.entry!.foot : null)
      if (current === was)
        break
    }
    if (previous && current.entry === null && intent.goal === null && intent.facing != null)
      face(events, intent.facing, dt)
    if (previous && !intent.goal)
      varyRest(events, { ...compose(time, false).pose, contacts: previous.contacts })
    const composed = compose(time)
    let pose: LibraryPose = { ...composed.pose, contacts: contactsAt(time) }
    attend(intent, pose, dt)
    const headFree = act && act.track.groups.includes('head') && !act.track.id.startsWith('nod') ? 1 - composed.actWeight : 1
    pose = { ...pose, rotations: lookWith(pose.rotations, gaze.head, wholeBody ? 0.3 : headFree) }
    const armActs = [act, ...fading].filter((layer): layer is Act => layer !== null && time >= layer.start)
    const armRest = Object.fromEntries(FEET.map((foot) => {
      let owned = wholeBody ? actWeightAt({ track: current.track, start: current.start, tempo: wholeBody.tempo, amplitude: 1, fade: null, takesOver: false }, time) : 0
      for (const layer of armActs) {
        if (layer.track.groups.includes(`${foot}Arm`))
          owned = Math.max(owned, actWeightAt(layer, time))
      }
      return [foot, 1 - owned]
    })) as Record<Foot, number>
    pose = { ...pose, armRest, armCarry: style.armCarry }
    if (intent.act && intent.act.seq > lastActSeq) {
      lastActSeq = intent.act.seq
      chooseActNow(events, intent.act, pose)
    }
    else if (deferredWave && !travelling()) {
      chooseActNow(events, deferredWave, pose)
    }
    hear(events, intent.speech)
    placeBeats(events, pose, dt)
    const world = worldOf(pose)
    previousArm = { left: world.rotation.leftUpperArm, right: world.rotation.rightUpperArm }
    previous = pose
    return {
      time,
      pose,
      travel: { id: current.track.id, time: trackLocalTime(current, time) },
      act: wholeBody
        ? { id: current.track.id, time: trackLocalTime(current, time), weight: 1 - armRest.left, groups: current.track.groups }
        : act && time >= act.start ? { id: act.track.id, time: (time - act.start) * act.tempo, weight: actWeightAt(act, time), groups: act.track.groups } : null,
      attention: gaze,
      events,
    }
  }

  return { step, heading, setStyle, cancel, speechLead, cancelSpeech }
}

export type LibraryPerformer = ReturnType<typeof createLibraryPerformer>
