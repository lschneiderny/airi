import type { BodyGroup, Foot, LibraryBone, MotionLibrary, Pivot, Quat, Track, TravelEntry, TravelFeatures, Vec3 } from '@proj-airi/motion-library'

import type { TravelCandidate, TravelQuery, WaveCandidate } from './matching'

import { add, BONE_GROUP, footPoint, IDENTITY, LIBRARY_BONES, multiply, rotate, sampleTrack, slerp, solveWorld, sub, trackDuration } from '@proj-airi/motion-library'

import { createRandomStream } from '../random'
import { ARRIVE_TOLERANCE, chooseTravel, chooseWave, styleOf } from './matching'
import { conjugateQ, difference, partial, smoothstep, unit3, yawQuat } from './math'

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
}

export type LibraryEvent
  = | { kind: 'travel-choice', time: number, from: string, chosen: string, warp: number, steer: number, candidates: TravelCandidate[], phase: number, goal: { x: number, z: number } | null }
    | { kind: 'wave-choice', time: number, chosen: string | null, delay: number, candidates: WaveCandidate[] }
    | { kind: 'fallback', time: number, reason: 'needs-turn' | 'too-near' | 'no-compatible-entry' | 'no-wave-for-target' | 'library-missing-track' }
    | { kind: 'arrive', time: number, error: number }

export interface LibraryIntent {
  /** Where to go, in leg lengths on the ground, and how urgently; null to stay. */
  goal: { x: number, z: number, urgency: number } | null
  /** The latest wave request: a new `seq` asks again. `target` is the point to wave at, in leg lengths. */
  wave: { seq: number, target: Vec3, accentIn?: number } | null
}

export interface LibraryPerformerFrame {
  time: number
  pose: LibraryPose
  /** The playing travel or rest track and its local time. */
  travel: { id: string, time: number }
  /** The playing wave, its local time and how much of the arm it owns; null when none. */
  wave: { id: string, time: number, weight: number } | null
  events: LibraryEvent[]
}

export interface LibraryPerformerOptions {
  library: MotionLibrary
  seed: number
  /** Where she stands at first, in leg lengths, her heading in radians from +Z toward +X, and the rest loop's phase. */
  start: { x: number, z: number, yaw: number, restPhase: number }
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
}

/** Seconds over which a switch carries the old pose's offset into the new motion. */
const BLEND_SECONDS = 0.3
/** How far the goal must move before a stride that has just landed is reconsidered, in leg lengths. */
const GOAL_CHANGE = 0.05

function pivotAt(contacts: Track['contacts'], foot: Foot, time: number): Pivot['kind'] | null {
  for (const contact of contacts) {
    if (contact.foot !== foot || time < contact.start - 1e-6 || time > contact.end + 1e-6)
      continue
    const pivot = contact.pivots.find(candidate => time >= candidate.start - 1e-6 && time <= candidate.end + 1e-6)
    return pivot?.kind ?? null
  }
  return null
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

/** The reference-body world pose of a library pose. */
function worldOf(pose: LibraryPose) {
  return solveWorld(pose.root, { ...pose.rotations, hips: multiply(pose.facing, pose.rotations.hips ?? IDENTITY) })
}

function trackLocalTime(instance: Instance, time: number): number {
  const local = time - instance.start
  return instance.track.loop ? local : Math.min(local, trackDuration(instance.track))
}

/**
 * The library performer: one timeline that plays travel entries chosen by motion matching, a rest loop between them,
 * and a directed wave layered on top. It works on the reference body in leg lengths; a rig solver turns its frames into
 * a rig's pose. Each frame advances by explicit seconds, and every choice draws from the seed, so equal inputs replay
 * equal frames.
 */
export function createLibraryPerformer(options: LibraryPerformerOptions) {
  const { library } = options
  const random = createRandomStream(options.seed)
  const rest = library.tracks.get('idle-breathe')
  if (!rest)
    throw new Error('the motion library has no idle-breathe rest track')
  const waves = [...library.tracks.values()].filter(track => track.kind === 'gesture' && track.id.startsWith('wave-'))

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
  let blend: { rotations: Partial<Record<LibraryBone, Quat>>, root: Vec3, start: number } | null = null
  let wave: { track: Track, start: number, seq: number } | null = null
  let lastWaveSeq = 0
  let repeats = 0
  let lastFallback: string | null = null
  /** The goal the playing entry was chosen for. */
  let decidedGoal: { x: number, z: number } | null = null
  let previous: LibraryPose | null = null
  let previousArm: Record<Foot, Quat> | null = null
  const contactIds: Record<Foot, number> = { left: 0, right: 0 }
  const planted: Record<Foot, boolean> = { left: false, right: false }

  /** The instance's own pose at performer time `at`, before blending and layers. */
  function sampleInstance(instance: Instance, at: number): { root: Vec3, facing: Quat, rotations: Partial<Record<LibraryBone, Quat>> } {
    const local = trackLocalTime(instance, at)
    const sample = sampleTrack(instance.track, local)
    return { root: placeAt(instance, sample.root ?? [0, 0, 0], local), facing: yawQuat(instanceYaw(instance, local)), rotations: sample.rotations }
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
  function begin(track: Track, entry: TravelEntry | null, at: number, from: LibraryPose, anchorFoot: Foot | 'both', warp: number, steer: number, phase = 0): void {
    const world = worldOf(from)
    const sample = sampleTrack(track, phase)
    const trackWorld = solveWorld(sample.root ?? [0, 0, 0], sample.rotations)
    const pick = (pose: ReturnType<typeof solveWorld>): Vec3 => anchorFoot === 'both'
      ? [(pose.position.leftFoot[0] + pose.position.rightFoot[0]) / 2, 0, (pose.position.leftFoot[2] + pose.position.rightFoot[2]) / 2]
      : [pose.position[`${anchorFoot}Foot`][0], 0, pose.position[`${anchorFoot}Foot`][2]]
    const pivot = pick(trackWorld)
    let center = pivot
    if (entry && entry.turn.max > 0 && anchorFoot !== 'both') {
      const opening = sampleTrack(track, entry.turn.start)
      const kind = pivotAt(track.contacts, anchorFoot, entry.turn.start)
      const point = footPoint(solveWorld(opening.root ?? [0, 0, 0], opening.rotations), anchorFoot, kind === 'ball' ? 'ball' : 'heel')
      center = [point[0], 0, point[2]]
    }
    const yaw = heading()
    current = { track, entry, start: at - phase, pivot, origin: pick(world), center, yaw0: yaw, yaw1: yaw + steer, warp }
    const next = sampleInstance(current, at)
    const rotations: Partial<Record<LibraryBone, Quat>> = {}
    for (const bone of LIBRARY_BONES) {
      const before = bone === 'hips' ? multiply(from.facing, from.rotations.hips ?? IDENTITY) : from.rotations[bone] ?? IDENTITY
      const after = bone === 'hips' ? multiply(next.facing, next.rotations.hips ?? IDENTITY) : next.rotations[bone] ?? IDENTITY
      rotations[bone] = difference(before, after)
    }
    blend = { rotations, root: sub(from.root, next.root), start: at }
  }

  /** The goal from her hips, in her heading frame. */
  function goalQuery(intent: LibraryIntent, pose: LibraryPose): TravelQuery['goal'] {
    if (!intent.goal)
      return null
    const toGoal = sub([intent.goal.x, 0, intent.goal.z], [pose.root[0], 0, pose.root[2]])
    const ahead = rotate(yawQuat(-heading()), toGoal)
    return { distance: Math.hypot(ahead[0], ahead[2]), heading: Math.atan2(ahead[0], ahead[2]), urgency: intent.goal.urgency }
  }

  function decide(events: LibraryEvent[], intent: LibraryIntent, at: number, pose: LibraryPose, dt: number): void {
    const { features: live, lean } = features(pose, dt)
    const goal = goalQuery(intent, pose)
    decidedGoal = goalOf(intent)
    const from = current.entry ? current.entry.role : 'rest'
    const choice = chooseTravel(library.travel, { from, current: current.entry, pose: live, lean, goal, repeats }, random)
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
        if (!goal || goal.distance < ARRIVE_TOLERANCE)
          events.push({ kind: 'arrive', time: at, error: goal ? goal.distance : 0 })
        begin(rest!, null, at, pose, 'both', 1, 0)
      }
      return
    }
    const track = library.tracks.get(choice.entry.id)
    if (!track) {
      events.push({ kind: 'fallback', time: at, reason: 'library-missing-track' })
      return
    }
    events.push({ kind: 'travel-choice', time: at, from: current.entry?.id ?? rest!.id, chosen: choice.entry.id, warp: choice.warp, steer: choice.steer, candidates: choice.candidates, phase: 0, goal: decidedGoal })
    repeats = current.entry && styleOf(current.entry.id) === styleOf(choice.entry.id) ? repeats + 1 : 0
    // The foot that keeps its contact through the switch anchors the new entry.
    const stepping = choice.entry.foot
    const anchor: Foot = stepping === 'left' ? 'right' : 'left'
    begin(track, choice.entry, at, pose, anchor, choice.warp, choice.steer)
  }

  /** How long after a stride begins it still matches the entries that begin like it: while its stepping foot trails. */
  function redirectWindow(instance: Instance): number {
    const entry = instance.entry
    if (!entry || entry.role !== 'stride')
      return -1
    return instance.track.contacts.find(contact => contact.foot === entry.foot && contact.start <= 1e-6)?.end ?? -1
  }

  function goalOf(intent: LibraryIntent): { x: number, z: number } | null {
    return intent.goal && { x: intent.goal.x, z: intent.goal.z }
  }

  function goalChanged(intent: LibraryIntent): boolean {
    const goal = goalOf(intent)
    if (!goal || !decidedGoal)
      return goal !== decidedGoal
    return Math.hypot(goal.x - decidedGoal.x, goal.z - decidedGoal.z) > GOAL_CHANGE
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
    const choice = chooseTravel(library.travel, { from: current.entry!.role, current: current.entry, pose: live, lean, goal: goalQuery(intent, pose), repeats, redirect: true }, random)
    if (!choice.entry)
      return
    const track = library.tracks.get(choice.entry.id)
    if (!track)
      return
    events.push({ kind: 'travel-choice', time: at, from: current.entry!.id, chosen: choice.entry.id, warp: choice.warp, steer: choice.steer, candidates: choice.candidates, phase, goal: decidedGoal })
    if (styleOf(current.entry!.id) !== styleOf(choice.entry.id))
      repeats = 0
    const anchor: Foot = choice.entry.foot === 'left' ? 'right' : 'left'
    begin(track, choice.entry, at, pose, anchor, choice.warp, choice.steer, phase)
  }

  /** The performance's own pose at `at`: the instance, its switch blend and, unless `withWave` is false, the wave layer. */
  function compose(at: number, withWave = true): { pose: Omit<LibraryPose, 'contacts'>, waveWeight: number, waveLocal: number } {
    const base = sampleInstance(current, at)
    let rotations = { ...base.rotations }
    let root = base.root
    let facingHips = multiply(base.facing, rotations.hips ?? IDENTITY)
    if (blend) {
      const weight = 1 - smoothstep((at - blend.start) / BLEND_SECONDS)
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
    let waveWeight = 0
    let waveLocal = 0
    if (withWave && wave && at >= wave.start) {
      waveLocal = at - wave.start
      const duration = trackDuration(wave.track)
      if (waveLocal >= duration) {
        wave = null
      }
      else {
        const phases = wave.track.phases!
        waveWeight = waveLocal < phases.prepare[1]
          ? smoothstep(waveLocal / phases.prepare[1])
          : waveLocal < phases.recover[0] ? 1 : 1 - smoothstep((waveLocal - phases.recover[0]) / (phases.recover[1] - phases.recover[0]))
        const sample = sampleTrack(wave.track, waveLocal)
        const first = sampleTrack(wave.track, 0)
        const owned = new Set<BodyGroup>(wave.track.groups.filter(group => group === 'leftArm' || group === 'rightArm'))
        rotations = { ...rotations }
        for (const bone of wave.track.bones) {
          const value = sample.rotations[bone]!
          if (owned.has(BONE_GROUP[bone])) {
            // The waving arm: crossfade from the gait's swing into the wave and back.
            rotations[bone] = slerp(rotations[bone] ?? IDENTITY, value, waveWeight)
          }
          else {
            // Trunk and head: the wave's turn from its own start, on top of the gait.
            rotations[bone] = multiply(rotations[bone] ?? IDENTITY, multiply(conjugateQ(first.rotations[bone]!), value))
          }
        }
      }
    }
    return { pose: { root, facing: base.facing, rotations }, waveWeight, waveLocal }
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

  function chooseWaveNow(events: LibraryEvent[], request: NonNullable<LibraryIntent['wave']>, pose: LibraryPose): void {
    const world = worldOf(pose)
    const chest = world.position.upperChest
    const direction = unit3(rotate(yawQuat(-heading()), sub(request.target, chest)))
    const swingingForward = { left: false, right: false }
    if (previousArm) {
      for (const foot of FEET) {
        // An arm swings forward while its upper arm's tip moves toward +Z in her heading frame.
        const bone = `${foot}UpperArm` as const
        const tip = (q: Quat) => rotate(q, [foot === 'left' ? 1 : -1, 0, 0])[2]
        swingingForward[foot] = tip(world.rotation[bone]) > tip(previousArm[foot])
      }
    }
    const choice = chooseWave(waves, { direction, accentIn: request.accentIn ?? 0, swingingForward })
    events.push({ kind: 'wave-choice', time, chosen: choice.track?.id ?? null, delay: choice.delay, candidates: choice.candidates })
    if (!choice.track) {
      events.push({ kind: 'fallback', time, reason: 'no-wave-for-target' })
      return
    }
    wave = { track: choice.track, start: time + choice.delay, seq: request.seq }
  }

  function step(dt: number, intent: LibraryIntent): LibraryPerformerFrame {
    const events: LibraryEvent[] = []
    time += dt
    if (previous && goalChanged(intent) && time - current.start <= redirectWindow(current) + 1e-9)
      redirect(events, intent, time, { ...compose(time, false).pose, contacts: previous.contacts }, dt)
    // Hand over at the end of a travel entry; at rest, a new goal may start a walk at once.
    for (let guard = 0; guard < 4; guard++) {
      const end = current.entry ? current.start + trackDuration(current.track) : null
      const due = end !== null ? time >= end - 1e-9 : intent.goal !== null
      if (!due || !previous)
        break
      const at = end ?? time
      // The switch blends travel into travel; the wave is layered once, after the blend.
      const before = { ...compose(at, false).pose, contacts: previous.contacts }
      const was = current
      decide(events, intent, at, before, dt)
      if (current === was)
        break
    }
    const composed = compose(time)
    const pose: LibraryPose = { ...composed.pose, contacts: contactsAt(time) }
    if (intent.wave && intent.wave.seq > lastWaveSeq) {
      lastWaveSeq = intent.wave.seq
      chooseWaveNow(events, intent.wave, pose)
    }
    const world = worldOf(pose)
    previousArm = { left: world.rotation.leftUpperArm, right: world.rotation.rightUpperArm }
    previous = pose
    return {
      time,
      pose,
      travel: { id: current.track.id, time: trackLocalTime(current, time) },
      wave: wave && time >= wave.start ? { id: wave.track.id, time: composed.waveLocal, weight: composed.waveWeight } : null,
      events,
    }
  }

  return { step, heading }
}

export type LibraryPerformer = ReturnType<typeof createLibraryPerformer>
