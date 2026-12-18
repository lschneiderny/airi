import type { Quat, Vec3 } from '@proj-airi/motion-library'

import { IDENTITY, length3, multiply, normalize, slerp } from '@proj-airi/motion-library'

/** A turn about +Y by `radians`. */
export function yawQuat(radians: number): Quat {
  return [0, Math.sin(radians / 2), 0, Math.cos(radians / 2)]
}

/** The yaw of a rotation's forward (+Z) axis on the ground plane, in radians from +Z toward +X. */
export function yawOf(q: Quat): number {
  const [x, y, z, w] = q
  const fx = 2 * (x * z + w * y)
  const fz = 1 - 2 * (x * x + y * y)
  return Math.atan2(fx, fz)
}

export function scale3(v: Vec3, factor: number): Vec3 {
  return [v[0] * factor, v[1] * factor, v[2] * factor]
}

export function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

export function cross3(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

export function unit3(v: Vec3): Vec3 {
  const length = length3(v)
  return length < 1e-12 ? [0, 0, 0] : scale3(v, 1 / length)
}

/** The shortest rotation that turns unit `from` onto unit `to`. */
export function fromTo(from: Vec3, to: Vec3): Quat {
  const cos = dot3(from, to)
  if (cos < -1 + 1e-9) {
    // Opposite: turn half a turn about any axis perpendicular to `from`.
    const axis = unit3(Math.abs(from[0]) < 0.9 ? cross3(from, [1, 0, 0]) : cross3(from, [0, 1, 0]))
    return [axis[0], axis[1], axis[2], 0]
  }
  const axis = cross3(from, to)
  return normalize([axis[0], axis[1], axis[2], 1 + cos])
}

/** Scales a rotation's angle by `weight`, from the identity (0) to `q` (1). */
export function partial(q: Quat, weight: number): Quat {
  return slerp(IDENTITY, q, weight)
}

/** `a * b⁻¹`: the rotation that takes `b` to `a` when applied first. */
export function difference(a: Quat, b: Quat): Quat {
  return multiply(a, [-b[0], -b[1], -b[2], b[3]])
}

export function smoothstep(t: number): number {
  const x = Math.min(Math.max(t, 0), 1)
  return x * x * (3 - 2 * x)
}

/** Wraps an angle into (-π, π]. */
export function wrapAngle(radians: number): number {
  let value = radians % (2 * Math.PI)
  if (value > Math.PI)
    value -= 2 * Math.PI
  if (value <= -Math.PI)
    value += 2 * Math.PI
  return value
}

export function conjugateQ(q: Quat): Quat {
  return [-q[0], -q[1], -q[2], q[3]]
}
