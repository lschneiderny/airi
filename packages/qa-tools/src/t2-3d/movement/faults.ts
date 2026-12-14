import type { MovementSource } from './measure'

import { invertAffine, multiply } from './matrix'
import { chainTips, FROZEN_MIN_FRAMES } from './measure'

/**
 * A fault written into the measure's own copy of a frame's pose, never into the run: it proves the report finds a
 * hair flip or a frozen chain on a real rig while the motion stays unchanged. Frames are scored frames.
 *
 * - `flip`: on one frame the bone and every bone under it turn `FLIP_DEGREES` through the bone's head, about an axis
 *   square to the bone's posed body axis, so the turn is a swing and not a twist; then they return.
 * - `freeze`: from `from` until before `to`, the bone and every bone under it keep the place against the bone's parent
 *   they had on `from`, so the chain follows its parent rigidly and stops responding.
 */
export type MovementFault
  = | { readonly kind: 'flip', readonly bone: string, readonly frame: number }
    | { readonly kind: 'freeze', readonly bone: string, readonly from: number, readonly to: number }

/** How far an injected flip turns the chain. */
export const FLIP_DEGREES = 120

/**
 * Parses `flip:<bone>@<seconds>` or `freeze:<bone>@<from>-<to>`, in scored seconds, into scored frames at `hz`. The bone
 * name may hold any character but `@`.
 */
export function parseMovementFault(text: string, hz: number): MovementFault {
  const flip = /^flip:([^@]+)@(\d+(?:\.\d+)?)$/.exec(text)
  if (flip)
    return { kind: 'flip', bone: flip[1], frame: Math.round(Number(flip[2]) * hz) }
  const freeze = /^freeze:([^@]+)@(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/.exec(text)
  if (freeze) {
    const from = Math.round(Number(freeze[2]) * hz)
    const to = Math.round(Number(freeze[3]) * hz)
    if (to > from)
      return { kind: 'freeze', bone: freeze[1], from, to }
  }
  throw new RangeError(`--inject-fault takes flip:<bone>@<seconds> or freeze:<bone>@<from>-<to>, not ${text}`)
}

/** Writes faults into a copy of each frame's skinning matrices; a frame without one gets the run's own array back. */
export class MovementFaultInjector {
  private readonly targets: { fault: MovementFault, bone: number, subtree: readonly number[] }[]
  private readonly copy: Float64Array
  /** Per freeze: the bones' matrices against the parent's on its first frame. */
  private readonly held = new Map<MovementFault, Float64Array>()
  private readonly a = new Float64Array(16)
  private readonly b = new Float64Array(16)

  private readonly bones: MovementSource['bones']

  /**
   * Refuses a fault the measure could not see: a bone the model lacks or the rig reader does not swing, a flip without
   * a scored frame on each side, a freeze outside the scored frames or shorter than a frozen episode, and a freeze of a
   * bone with no chain tip the measure reads at or under it.
   */
  constructor(private readonly source: Pick<MovementSource, 'bones' | 'bodyRest' | 'chains' | 'vertices'>, faults: readonly MovementFault[], scoredFrames: number) {
    const { bones } = source
    const tips = chainTips(source)
    this.bones = bones
    this.copy = new Float64Array(bones.length * 16)
    this.targets = faults.map((fault) => {
      const bone = bones.findIndex(entry => entry.name === fault.bone)
      if (bone < 0)
        throw new RangeError(`--inject-fault names ${fault.bone}, which the model does not have`)
      if (!source.chains.swung[bone] || !source.bodyRest.has(bone))
        throw new RangeError(`--inject-fault names ${fault.bone}, which the rig reader does not swing`)
      if (fault.kind === 'flip' && (fault.frame < 1 || fault.frame + 1 >= scoredFrames))
        throw new RangeError(`--inject-fault flips ${fault.bone} at scored frame ${fault.frame}, which needs a scored frame on each side in a run of ${scoredFrames}`)
      if (fault.kind === 'freeze' && (fault.from < 0 || fault.to > scoredFrames || fault.to - fault.from <= FROZEN_MIN_FRAMES))
        throw new RangeError(`--inject-fault freezes ${fault.bone} over scored frames ${fault.from} to ${fault.to}, which must lie in the run of ${scoredFrames} and last more than ${FROZEN_MIN_FRAMES}`)
      if (fault.kind === 'freeze' && !tips.some((tip) => {
        for (let at = tip; at >= 0; at = bones[at].parent) {
          if (at === bone)
            return true
        }
        return false
      })) {
        throw new RangeError(`--inject-fault freezes ${fault.bone}, under which the measure reads no chain tip`)
      }
      const subtree = bones.flatMap((_, i) => {
        for (let at = i; at >= 0; at = bones[at].parent) {
          if (at === bone)
            return [i]
        }
        return []
      })
      return { fault, bone, subtree }
    })
  }

  apply(frame: number, skin: Float64Array): Float64Array {
    const active = this.targets.filter(({ fault }) => fault.kind === 'flip' ? fault.frame === frame : frame >= fault.from && frame < fault.to)
    if (!active.length)
      return skin
    const out = this.copy
    out.set(skin)
    for (const { fault, bone, subtree } of active) {
      if (fault.kind === 'flip')
        this.flip(out, bone, subtree)
      else
        this.freeze(out, fault, frame, bone, subtree)
    }
    return out
  }

  private flip(out: Float64Array, bone: number, subtree: readonly number[]): void {
    const [x, y, z] = this.bones[bone].position
    const o = bone * 16
    const hx = out[o] * x + out[o + 4] * y + out[o + 8] * z + out[o + 12]
    const hy = out[o + 1] * x + out[o + 5] * y + out[o + 9] * z + out[o + 13]
    const hz = out[o + 2] * x + out[o + 6] * y + out[o + 10] * z + out[o + 14]
    // The bone's posed body axis, and a unit axis square to it: across world X, or world Z when it lies near X.
    const rest = this.source.bodyRest.get(bone)!
    const ax = out[o] * rest[4] + out[o + 4] * rest[5] + out[o + 8] * rest[6]
    const ay = out[o + 1] * rest[4] + out[o + 5] * rest[5] + out[o + 9] * rest[6]
    const az = out[o + 2] * rest[4] + out[o + 6] * rest[5] + out[o + 10] * rest[6]
    let [kx, ky, kz] = [0, az, -ay]
    if (Math.hypot(kx, ky, kz) < 0.1 * Math.hypot(ax, ay, az))
      [kx, ky, kz] = [ay, -ax, 0]
    const length = Math.hypot(kx, ky, kz)
    kx /= length
    ky /= length
    kz /= length
    const angle = FLIP_DEGREES * Math.PI / 180
    const c = Math.cos(angle)
    const s = Math.sin(angle)
    const t = 1 - c
    // T(h) R T(-h), column-major, with R the turn about k (Rodrigues).
    const r = [
      c + t * kx * kx,
      t * kx * ky + s * kz,
      t * kx * kz - s * ky,
      t * kx * ky - s * kz,
      c + t * ky * ky,
      t * ky * kz + s * kx,
      t * kx * kz + s * ky,
      t * ky * kz - s * kx,
      c + t * kz * kz,
    ]
    const turn = this.a
    turn.set([
      r[0],
      r[1],
      r[2],
      0,
      r[3],
      r[4],
      r[5],
      0,
      r[6],
      r[7],
      r[8],
      0,
      hx - (r[0] * hx + r[3] * hy + r[6] * hz),
      hy - (r[1] * hx + r[4] * hy + r[7] * hz),
      hz - (r[2] * hx + r[5] * hy + r[8] * hz),
      1,
    ])
    for (const i of subtree) {
      multiply(turn, 0, out, i * 16, this.b, 0)
      out.set(this.b, i * 16)
    }
  }

  private freeze(out: Float64Array, fault: MovementFault, frame: number, bone: number, subtree: readonly number[]): void {
    const parent = this.bones[bone].parent
    let held = this.held.get(fault)
    if (!held || (fault.kind === 'freeze' && frame === fault.from)) {
      held = new Float64Array(subtree.length * 16)
      if (parent >= 0)
        invertAffine(out, parent * 16, this.a, 0)
      subtree.forEach((i, k) => {
        if (parent >= 0)
          multiply(this.a, 0, out, i * 16, held!, k * 16)
        else
          held!.set(out.subarray(i * 16, i * 16 + 16), k * 16)
      })
      this.held.set(fault, held)
      return
    }
    subtree.forEach((i, k) => {
      if (parent >= 0)
        multiply(out, parent * 16, held, k * 16, out, i * 16)
      else
        out.set(held.subarray(k * 16, k * 16 + 16), i * 16)
    })
  }
}
