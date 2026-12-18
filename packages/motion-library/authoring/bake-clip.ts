import type { Contact, Foot, LibraryBone, Pivot, Track } from '../src/format'
import type { Quat, Vec3 } from '../src/math'
import type { WorldPose } from '../src/skeleton'
import type { AuthoredClip } from './clip'

import { LIBRARY_BONES, TRACK_FORMAT } from '../src/format'
import { add, conjugate, fromEulerDegrees, IDENTITY, length3, multiply, normalize, rotate, slerp, sub } from '../src/math'
import { BALL_POINT, footPoint, HEEL_POINT, REFERENCE_BONES, REST_HIPS_HEIGHT, solveWorld } from '../src/skeleton'
import { evaluate } from './curves'

export const FPS = 30

/** How long a planted foot's leg correction fades in before a landing and out after a lift, in seconds. */
const FADE = 0.1

const WORLD_KEYED = /(?:Foot|Toes)$/

type Locals = Partial<Record<LibraryBone, Quat>>

function authoredLocals(clip: AuthoredClip, time: number, legs: Partial<Record<LibraryBone, Quat>> = {}): Locals {
  return posedLocals(clip.bones, bone => evaluate(clip, bone, time), legs)
}

function posedLocals(bones: readonly LibraryBone[], angles: (bone: LibraryBone) => Vec3, legs: Partial<Record<LibraryBone, Quat>> = {}): Locals {
  const locals: Locals = {}
  const world: Partial<Record<LibraryBone, Quat>> = {}
  for (const bone of LIBRARY_BONES) {
    const parent = REFERENCE_BONES[bone].parent
    const parentWorld = parent ? world[parent] ?? IDENTITY : IDENTITY
    let local = IDENTITY
    if (bones.includes(bone)) {
      const keyed = fromEulerDegrees(angles(bone))
      local = legs[bone] ?? (WORLD_KEYED.test(bone) ? multiply(conjugate(parentWorld), keyed) : keyed)
      locals[bone] = local
    }
    world[bone] = multiply(parentWorld, local)
  }
  return locals
}

function activePivot(contact: Contact, time: number): Pivot | undefined {
  if (time < contact.start - 1e-6 || time > contact.end + 1e-6)
    return undefined
  return contact.pivots.find(pivot => time < pivot.end - 1e-6) ?? contact.pivots.at(-1)
}

function pointOf(pivot: Pivot): 'heel' | 'ball' {
  return pivot.kind === 'ball' ? 'ball' : 'heel'
}

function rotationBetween(from: Vec3, to: Vec3): Quat {
  const a = scale(from, 1 / length3(from))
  const b = scale(to, 1 / length3(to))
  const cross: Vec3 = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
  const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  return normalize([cross[0], cross[1], cross[2], 1 + dot])
}

function scale(v: Vec3, s: number): Vec3 {
  return [v[0] * s, v[1] * s, v[2] * s]
}

/**
 * Bends a leg so its ankle reaches `ankle`, the knee toward the front of the keyed thigh. Returns the upper and lower leg locals.
 */
function solveLeg(pose: WorldPose, foot: Foot, ankle: Vec3): Partial<Record<LibraryBone, Quat>> {
  const upper = `${foot}UpperLeg` as const
  const lower = `${foot}LowerLeg` as const
  const hip = pose.position[upper]
  const knee = pose.position[lower]
  const thigh = length3(REFERENCE_BONES[lower].offset)
  const span = sub(ankle, hip)
  const distance = Math.min(length3(span), 2 * thigh * 0.9995)
  const along = scale(span, 1 / length3(span))
  const toKnee = sub(knee, hip)
  // The knee bends toward the thigh's front, which stays defined when the keyed leg is nearly straight.
  const front = rotate(pose.rotation[upper], [0, 0, 1])
  const bend = sub(front, scale(along, front[0] * along[0] + front[1] * along[1] + front[2] * along[2]))
  const out = scale(bend, 1 / Math.max(length3(bend), 1e-9))
  const cos = distance / (2 * thigh)
  const nextKnee = add(hip, add(scale(along, thigh * cos), scale(out, thigh * Math.sqrt(1 - cos * cos))))
  const nextAnkle = add(hip, scale(along, distance))
  const swingUpper = rotationBetween(toKnee, sub(nextKnee, hip))
  const upperWorld = multiply(swingUpper, pose.rotation[upper])
  const lowerCarried = multiply(swingUpper, pose.rotation[lower])
  const swingLower = rotationBetween(rotate(lowerCarried, [0, -1, 0]), sub(nextAnkle, nextKnee))
  const lowerWorld = multiply(swingLower, lowerCarried)
  const parent = pose.rotation.hips
  return { [upper]: multiply(conjugate(parent), upperWorld), [lower]: multiply(conjugate(upperWorld), lowerWorld) }
}

/** Where the ankle must be for the pivot point to sit on `anchor`, given the foot's and toes' keyed rotations. */
function ankleFor(pose: WorldPose, foot: Foot, point: 'heel' | 'ball', anchor: Vec3): Vec3 {
  if (point === 'heel')
    return sub(anchor, rotate(pose.rotation[`${foot}Foot`], HEEL_POINT))
  const toes = sub(anchor, rotate(pose.rotation[`${foot}Toes`], BALL_POINT))
  return sub(toes, rotate(pose.rotation[`${foot}Foot`], REFERENCE_BONES[`${foot}Toes`].offset))
}

function smooth(t: number): number {
  const c = Math.min(Math.max(t, 0), 1)
  return c * c * (3 - 2 * c)
}

function round(values: number[], digits: number): number[] {
  const factor = 10 ** digits
  return values.map(value => Math.round(value * factor) / factor)
}

/**
 * The last frame at or before `time`, in seconds. Contacts change on frames, so a sample between two planted frames
 * stays planted, and a pivot never outlasts the keys that hold its point down.
 */
function onFrame(time: number): number {
  return Math.floor(time * FPS + 1e-6) / FPS
}

function contactsOnFrames(contacts: readonly Contact[]): Contact[] {
  return contacts.map(contact => ({
    ...contact,
    start: onFrame(contact.start),
    end: onFrame(contact.end),
    pivots: contact.pivots.map(pivot => ({ ...pivot, start: onFrame(pivot.start), end: onFrame(pivot.end) })).filter(pivot => pivot.end > pivot.start),
  }))
}

interface Plant {
  pivot: Pivot
  anchor: Vec3
}

/**
 * Bakes an authored clip into a track. The root follows its keys. Each planted pivot stays where it landed, and the
 * planted leg bends by IK to keep it there; a foot about to land or just lifted fades its IK in or out, so the leg
 * reaches the ground without a jump. A pivot the leg cannot reach shows up as slip when the track is validated.
 */
export function bakeClip(clip: AuthoredClip): Track {
  if (Math.abs(clip.duration * FPS - Math.round(clip.duration * FPS)) > 1e-6)
    throw new Error(`${clip.id} lasts ${clip.duration} s, not a whole number of frames at ${FPS} fps`)
  const frameCount = Math.round(clip.duration * FPS) + (clip.loop ? 0 : 1)
  const contacts = contactsOnFrames(clip.contacts)
  const times = Array.from({ length: frameCount }, (_, index) => index / FPS)
  const writesRoot = clip.groups.includes('hips')
  const solvesRoot = writesRoot && contacts.length > 0
  const authored = times.map(time => authoredLocals(clip, time))
  const legs = times.map(() => ({}) as Partial<Record<LibraryBone, Quat>>)
  const roots: Vec3[] = times.map(time => writesRoot && clip.keys.some(key => key.root) ? evaluate(clip, 'root', time) : [0, REST_HIPS_HEIGHT, 0])
  const plants = new Map<Contact, Plant>()
  let previous: WorldPose | undefined
  const planted = clip.plant && solveWorld(clip.plant.root, posedLocals(clip.bones, bone => clip.plant!.pose[bone] ?? [0, 0, 0]))

  times.forEach((time, index) => {
    if (!solvesRoot)
      return
    const pose = solveWorld(roots[index]!, authored[index]!)
    for (const contact of contacts) {
      const pivot = activePivot(contact, time)
      if (!pivot)
        continue
      // A landing foot anchors where it touches down; a foot rolling onto another pivot, where that point stood a frame
      // earlier, so the roll does not drag it.
      if (plants.get(contact)?.pivot !== pivot) {
        const where = footPoint(plants.has(contact) && previous ? previous : planted ?? pose, contact.foot, pointOf(pivot))
        plants.set(contact, { pivot, anchor: [where[0], 0, where[2]] })
      }
      const plant = plants.get(contact)!
      Object.assign(legs[index]!, solveLeg(pose, contact.foot, ankleFor(pose, contact.foot, pointOf(plant.pivot), plant.anchor)))
    }
    previous = solveWorld(roots[index]!, authoredLocals(clip, time, legs[index]))
  })

  if (solvesRoot) {
    // A foot lands from the air and lifts into it. Its leg carries the correction IK made at the first or last planted
    // frame, faded in before the landing and out after the lift, so the swing keeps its keyed path.
    for (const contact of contacts) {
      const first = Math.max(0, Math.round(contact.start * FPS))
      const last = Math.min(frameCount - 1, Math.round(contact.end * FPS))
      times.forEach((time, index) => {
        if (activePivot(contact, time) || contacts.some(other => other.foot === contact.foot && activePivot(other, time)))
          return
        const before = time < contact.start
        const weight = before ? smooth(1 - (contact.start - time) / FADE) : smooth(1 - (time - contact.end) / FADE)
        const source = before ? first : last
        if (weight <= 0 || !legs[source])
          return
        for (const bone of [`${contact.foot}UpperLeg`, `${contact.foot}LowerLeg`] as const) {
          const solved = legs[source]![bone]
          if (!solved)
            continue
          const correction = multiply(solved, conjugate(authored[source]![bone]!))
          legs[index]![bone] = slerp(authored[index]![bone]!, multiply(correction, authored[index]![bone]!), weight)
        }
      })
    }
  }
  const locals = times.map((time, index) => authoredLocals(clip, time, legs[index]))

  const origin = roots[0]!
  const root = writesRoot ? roots.flatMap(position => [position[0] - origin[0], position[1], position[2] - origin[2]]) : []
  const bones = LIBRARY_BONES.filter(bone => clip.bones.includes(bone))
  return {
    format: TRACK_FORMAT,
    id: clip.id,
    kind: clip.kind,
    fps: FPS,
    frameCount,
    loop: clip.loop,
    bones,
    rotations: bones.map(bone => round(locals.flatMap((frame) => {
      const q = frame[bone]!
      return q[3] < 0 ? [-q[0], -q[1], -q[2], -q[3]] : [...q]
    }), 5)),
    root: round(root, 5),
    contacts,
    groups: clip.groups,
    ...(clip.phases ? { phases: clip.phases } : {}),
    ...(clip.accents ? { accents: clip.accents } : {}),
    ...(clip.handTargets ? { handTargets: clip.handTargets } : {}),
    exits: clip.exits,
  }
}
