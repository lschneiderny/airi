import type { BodyGroup, Foot, LibraryBone, Track, TravelEntry, TravelFeatures, TravelIndex, TravelTurn } from './format'
import type { Vec3 } from './math'

import { SMALL_TURN } from './format'
import { angleBetween, length3, sub } from './math'
import { sampleTrack, trackDuration, trackFrame } from './sample'
import { footPoint, solveWorld } from './skeleton'

/** The group each bone belongs to. A track writes only the bones of the groups it declares. */
export const BONE_GROUP: Readonly<Record<LibraryBone, BodyGroup>> = {
  hips: 'hips',
  spine: 'torso',
  chest: 'torso',
  upperChest: 'torso',
  neck: 'head',
  head: 'head',
  leftUpperLeg: 'legs',
  leftLowerLeg: 'legs',
  leftFoot: 'legs',
  leftToes: 'legs',
  rightUpperLeg: 'legs',
  rightLowerLeg: 'legs',
  rightFoot: 'legs',
  rightToes: 'legs',
  leftShoulder: 'leftArm',
  leftUpperArm: 'leftArm',
  leftLowerArm: 'leftArm',
  leftHand: 'leftArm',
  rightShoulder: 'rightArm',
  rightUpperArm: 'rightArm',
  rightLowerArm: 'rightArm',
  rightHand: 'rightArm',
}

/** How far a planted pivot may slide over its interval, in leg lengths (about 1 cm on a typical body). */
export const CONTACT_SLIP = 0.012
/** How far a planted pivot may sit above or below the ground. */
export const CONTACT_HEIGHT = 0.012
/** Samples per frame interval at which planted pivots are checked. */
const CONTACT_SAMPLES = 4
/** The fastest a bone may turn, degrees per second, and the largest change of that speed between frames. */
export const MAX_ANGULAR_SPEED = 900
export const MAX_ANGULAR_ACCELERATION = 30000
/** The fastest the hips may travel, leg lengths per second. */
export const MAX_ROOT_SPEED = 3
/** Exit and entry features that chain: ankle placement and forward speed. */
export const CHAIN_FOOT_TOLERANCE = 0.03
export const CHAIN_SPEED_TOLERANCE = 0.15

const DEG = 180 / Math.PI
const EPSILON = 1e-6

function frameTime(track: Track, index: number): number {
  return index / track.fps
}

function within(time: number, start: number, end: number): boolean {
  return time >= start - EPSILON && time <= end + EPSILON
}

/** Which feet are planted at `time`. */
export function supportAt(track: Track, time: number): TravelFeatures['support'] | undefined {
  const feet = new Set(track.contacts.filter(contact => within(time, contact.start, contact.end)).map(contact => contact.foot))
  if (feet.size === 2)
    return 'both'
  return feet.has('left') ? 'left' : feet.has('right') ? 'right' : undefined
}

function checkStructure(track: Track, problems: string[]): void {
  if (track.fps <= 0 || track.frameCount < 2)
    problems.push(`needs a positive rate and at least two frames, has ${track.frameCount} at ${track.fps} fps`)
  if (new Set(track.bones).size !== track.bones.length)
    problems.push('maps a bone twice')
  if (track.rotations.length !== track.bones.length)
    problems.push(`has ${track.rotations.length} rotation tracks for ${track.bones.length} bones`)
  track.rotations.forEach((values, slot) => {
    if (values.length !== track.frameCount * 4) {
      problems.push(`${track.bones[slot]} has ${values.length} values, not ${track.frameCount * 4}`)
      return
    }
    for (let index = 0; index < track.frameCount; index++) {
      const norm = Math.hypot(values[index * 4]!, values[index * 4 + 1]!, values[index * 4 + 2]!, values[index * 4 + 3]!)
      if (Math.abs(norm - 1) > 1e-3) {
        problems.push(`${track.bones[slot]} frame ${index} is not a unit rotation`)
        return
      }
    }
  })
  const writesRoot = track.groups.includes('hips')
  if (track.root.length !== (writesRoot ? track.frameCount * 3 : 0))
    problems.push(writesRoot ? `has ${track.root.length / 3} root frames, not ${track.frameCount}` : 'moves the root without the hips group')
  if (track.kind === 'travel' && (!writesRoot || !track.groups.includes('legs')))
    problems.push('travels without writing the hips and legs')
  for (const bone of track.bones) {
    if (!track.groups.includes(BONE_GROUP[bone]))
      problems.push(`writes ${bone} outside its declared groups`)
  }
  for (const group of track.groups) {
    if (!track.bones.some(bone => BONE_GROUP[bone] === group))
      problems.push(`declares ${group} but writes none of its bones`)
  }
}

function checkVelocity(track: Track, problems: string[]): void {
  const frames = track.loop ? track.frameCount : track.frameCount - 1
  track.bones.forEach((bone, slot) => {
    const values = track.rotations[slot]!
    const quat = (index: number) => [values[index * 4]!, values[index * 4 + 1]!, values[index * 4 + 2]!, values[index * 4 + 3]!] as const
    let previous: number | undefined
    for (let index = 0; index < frames; index++) {
      const speed = angleBetween(quat(index), quat((index + 1) % track.frameCount)) * DEG * track.fps
      if (speed > MAX_ANGULAR_SPEED) {
        problems.push(`${bone} turns ${speed.toFixed(0)} deg/s at ${frameTime(track, index).toFixed(3)} s`)
        return
      }
      if (previous !== undefined && Math.abs(speed - previous) * track.fps > MAX_ANGULAR_ACCELERATION) {
        problems.push(`${bone} jumps in speed at ${frameTime(track, index).toFixed(3)} s`)
        return
      }
      previous = speed
    }
  })
  if (track.root.length === 0)
    return
  for (let index = 0; index < frames; index++) {
    const next = (index + 1) % track.frameCount
    const step = Math.hypot(track.root[next * 3]! - track.root[index * 3]!, track.root[next * 3 + 1]! - track.root[index * 3 + 1]!, track.root[next * 3 + 2]! - track.root[index * 3 + 2]!)
    if (step * track.fps > MAX_ROOT_SPEED) {
      problems.push(`the root moves ${(step * track.fps).toFixed(2)} L/s at ${frameTime(track, index).toFixed(3)} s`)
      return
    }
  }
}

/** The pivot's ends and every quarter frame between them, so each stored frame inside the pivot is among the samples. */
function pivotSampleTimes(track: Track, start: number, end: number): number[] {
  const rate = track.fps * CONTACT_SAMPLES
  const times = [start]
  for (let sample = Math.ceil(start * rate - EPSILON); sample <= Math.floor(end * rate + EPSILON); sample++) {
    const time = sample / rate
    if (time > start && time < end)
      times.push(time)
  }
  times.push(end)
  return times
}

function checkContacts(track: Track, duration: number, problems: string[]): void {
  const before = problems.length
  for (const contact of track.contacts) {
    if (contact.start < -EPSILON || contact.end > duration + EPSILON || contact.end <= contact.start) {
      problems.push(`${contact.foot} contact ${contact.start}-${contact.end} s is outside the track`)
      continue
    }
    let cursor = contact.start
    for (const pivot of contact.pivots) {
      if (Math.abs(pivot.start - cursor) > EPSILON || pivot.end <= pivot.start)
        problems.push(`${contact.foot} contact pivots leave a gap or overlap at ${cursor} s`)
      cursor = pivot.end
    }
    if (Math.abs(cursor - contact.end) > EPSILON)
      problems.push(`${contact.foot} contact pivots end at ${cursor} s, not ${contact.end} s`)
  }
  // Sampling assumes every pivot lies inside the track.
  if (problems.length > before || !track.groups.includes('legs') || !track.groups.includes('hips'))
    return
  if (track.kind !== 'gesture') {
    for (let index = 0; index < track.frameCount; index++) {
      if (!supportAt(track, frameTime(track, index))) {
        problems.push(`has no foot planted at ${frameTime(track, index).toFixed(3)} s`)
        break
      }
    }
  }
  // A performer samples between frames, so each pivot is checked at several points of every frame interval, its ends
  // included. A flat foot keeps both its heel and its ball down.
  for (const contact of track.contacts) {
    for (const pivot of contact.pivots) {
      const points = pivot.kind === 'flat' ? (['heel', 'ball'] as const) : ([pivot.kind] as const)
      const times = pivotSampleTimes(track, pivot.start, pivot.end)
      for (const point of points) {
        let anchor: Vec3 | undefined
        for (const time of times) {
          const { root, rotations } = sampleTrack(track, time)
          const position = footPoint(solveWorld(root!, rotations), contact.foot, point)
          anchor ??= position
          const slip = length3(sub([position[0], 0, position[2]], [anchor[0], 0, anchor[2]]))
          if (slip > CONTACT_SLIP || Math.abs(position[1]) > CONTACT_HEIGHT) {
            problems.push(`${contact.foot} ${point} slides ${slip.toFixed(4)} L or sits ${position[1].toFixed(4)} L off the ground at ${time.toFixed(3)} s`)
            break
          }
        }
      }
    }
  }
}

function checkTiming(track: Track, duration: number, problems: string[]): void {
  for (const exit of track.exits) {
    if (!within(exit, 0, duration))
      problems.push(`exit ${exit} s is outside the track`)
    else if (track.kind === 'travel' && !supportAt(track, exit))
      problems.push(`exit ${exit} s has no foot planted`)
  }
  if (!track.loop && !track.exits.some(exit => Math.abs(exit - duration) < EPSILON))
    problems.push('does not list its end as an exit')
  if (track.kind !== 'gesture') {
    if (track.phases || track.accents || track.handTargets)
      problems.push('carries gesture timing without being a gesture')
    return
  }
  const phases = track.phases
  if (!phases) {
    problems.push('is a gesture without phases')
    return
  }
  const order = [phases.prepare, phases.stroke, phases.hold, phases.recover]
  if (Math.abs(order[0]![0]) > EPSILON || Math.abs(order[3]![1] - duration) > EPSILON)
    problems.push('phases do not span the track')
  for (let index = 0; index < order.length; index++) {
    const [start, end] = order[index]!
    if (end < start || (index > 0 && Math.abs(order[index - 1]![1] - start) > EPSILON))
      problems.push('phases are not back to back')
  }
  if (!track.accents?.length)
    problems.push('is a gesture without accents')
  for (const accent of track.accents ?? []) {
    if (!within(accent, phases.stroke[0], phases.stroke[1]))
      problems.push(`accent ${accent} s is outside the stroke`)
  }
  for (const target of track.handTargets ?? []) {
    if (!within(target.start, 0, duration) || !within(target.end, target.start, duration))
      problems.push(`${target.hand} hand target is outside the track`)
    if (Math.abs(length3(target.direction) - 1) > 1e-3)
      problems.push(`${target.hand} hand target direction is not a unit vector`)
  }
}

/** Every reason the track cannot be used. An empty list means it passed. */
export function validateTrack(track: Track): string[] {
  const problems: string[] = []
  checkStructure(track, problems)
  if (problems.length > 0)
    return problems
  const duration = trackDuration(track)
  checkVelocity(track, problems)
  checkContacts(track, duration, problems)
  checkTiming(track, duration, problems)
  return problems
}

/** Features at frame `index`; speed is measured over the frame pair `[from, to]`. */
function featuresAt(track: Track, index: number, from: number, to: number): TravelFeatures {
  const frame = trackFrame(track, index)
  const world = solveWorld(frame.root!, frame.rotations)
  const speed = (trackFrame(track, to).root![2] - trackFrame(track, from).root![2]) * track.fps / (to - from)
  const relative = (foot: Foot): [number, number] => {
    const ankle = world.position[`${foot}Foot`]
    return [round(ankle[0] - frame.root![0]), round(ankle[2] - frame.root![2])]
  }
  return { support: supportAt(track, frameTime(track, index)) ?? 'both', speed: round(speed), left: relative('left'), right: relative('right') }
}

function round(value: number): number {
  return Math.round(value * 1e4) / 1e4
}

/** The travel index entry a travel track implies. The offline bake writes it, and the loader checks it again. */
export function travelFeatures(track: Track, role: TravelEntry['role'], foot: Foot, turn: TravelTurn): TravelEntry {
  const last = track.frameCount - 1
  return {
    id: track.id,
    role,
    foot,
    distance: round(track.root[last * 3 + 2]! - track.root[2]!),
    duration: round(trackDuration(track)),
    entry: featuresAt(track, 0, 0, 1),
    exit: featuresAt(track, last, last - 1, last),
    turn,
  }
}

/** The roles that may follow an entry of `role`: a moving walk strides on or stops, a stance starts or steps. */
export function successorRoles(role: TravelEntry['role']): readonly TravelEntry['role'][] {
  return role === 'stop' || role === 'step' ? ['start', 'step'] : ['stride', 'stop']
}

/**
 * Every reason an entry's turn window cannot carry her: it must lie inside the track, the foot that does not step must
 * be planted throughout, and a turn wider than {@link SMALL_TURN} must pivot on that foot's ball.
 */
function checkTurn(entry: TravelEntry, track: Track): string[] {
  const { max, start, end } = entry.turn
  if (max < 0 || (max > 0 && end <= start))
    return [`turn window ${start}-${end} s for ${max} rad is empty`]
  if (max === 0)
    return []
  if (start < -EPSILON || end > trackDuration(track) + EPSILON)
    return [`turn window ${start}-${end} s is outside the track`]
  const support: Foot = entry.foot === 'left' ? 'right' : 'left'
  const holding = track.contacts.find(contact => contact.foot === support && within(start, contact.start, contact.end) && within(end, contact.start, contact.end))
  if (!holding)
    return [`turns while the ${support} foot is not planted`]
  if (max > SMALL_TURN + EPSILON && holding.pivots.some(pivot => pivot.end > start + EPSILON && pivot.start < end - EPSILON && pivot.kind !== 'ball'))
    return [`turns ${(max * DEG).toFixed(0)} deg without pivoting on the ${support} ball`]
  return []
}

/**
 * Whether a track that ends with `exit` can hand over to one that starts with `entry`: the feet stand where the next
 * track expects them and the root keeps its speed. Support is not compared, because a stride ends the frame before its
 * swinging foot lands and the next starts with it down.
 */
export function chains(exit: TravelFeatures, entry: TravelFeatures): boolean {
  return Math.abs(exit.speed - entry.speed) <= CHAIN_SPEED_TOLERANCE
    && Math.hypot(exit.left[0] - entry.left[0], exit.left[1] - entry.left[1]) <= CHAIN_FOOT_TOLERANCE
    && Math.hypot(exit.right[0] - entry.right[0], exit.right[1] - entry.right[1]) <= CHAIN_FOOT_TOLERANCE
}

/**
 * Every reason the travel index disagrees with its tracks or leaves a travel entry without a way on. A successor counts
 * only while it is itself accepted, so removing one entry can leave another without a way on.
 */
export function validateTravelIndex(index: TravelIndex, tracks: ReadonlyMap<string, Track>): Map<string, string[]> {
  const problems = new Map<string, string[]>()
  const note = (id: string, problem: string) => problems.set(id, [...(problems.get(id) ?? []), problem])
  for (const entry of index.entries) {
    const track = tracks.get(entry.id)
    if (!track) {
      note(entry.id, 'is indexed but has no track')
      continue
    }
    if (track.kind !== 'travel') {
      note(entry.id, `is indexed for travel but is a ${track.kind} track`)
      continue
    }
    const expected = travelFeatures(track, entry.role, entry.foot, entry.turn)
    if (JSON.stringify(expected) !== JSON.stringify(entry))
      note(entry.id, 'index features disagree with the track')
    if ((entry.role === 'start' || entry.role === 'step') && Math.abs(entry.entry.speed) > CHAIN_SPEED_TOLERANCE)
      note(entry.id, 'starts while already moving')
    if ((entry.role === 'stop' || entry.role === 'step') && Math.abs(entry.exit.speed) > CHAIN_SPEED_TOLERANCE)
      note(entry.id, 'stops while still moving')
    for (const problem of checkTurn(entry, track))
      note(entry.id, problem)
  }
  for (const track of tracks.values()) {
    if (track.kind === 'travel' && !index.entries.some(entry => entry.id === track.id))
      note(track.id, 'is a travel track missing from the travel index')
  }
  for (let changed = true; changed;) {
    changed = false
    for (const entry of index.entries) {
      if (problems.has(entry.id))
        continue
      const roles = successorRoles(entry.role)
      if (!index.entries.some(next => !problems.has(next.id) && roles.includes(next.role) && chains(entry.exit, next.entry))) {
        note(entry.id, 'ends in a pose no accepted entry starts from')
        changed = true
      }
    }
  }
  return problems
}
