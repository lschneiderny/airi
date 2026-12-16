/** A position or direction. Library space is Y up, the character faces +Z, and +X is her left. */
export type Vec3 = readonly [number, number, number]

/** A unit quaternion `[x, y, z, w]`. */
export type Quat = readonly [number, number, number, number]

export const IDENTITY: Quat = [0, 0, 0, 1]

const DEG = Math.PI / 180

export function multiply(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a
  const [bx, by, bz, bw] = b
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ]
}

export function conjugate(q: Quat): Quat {
  return [-q[0], -q[1], -q[2], q[3]]
}

export function rotate(q: Quat, v: Vec3): Vec3 {
  const [x, y, z, w] = q
  const tx = 2 * (y * v[2] - z * v[1])
  const ty = 2 * (z * v[0] - x * v[2])
  const tz = 2 * (x * v[1] - y * v[0])
  return [
    v[0] + w * tx + (y * tz - z * ty),
    v[1] + w * ty + (z * tx - x * tz),
    v[2] + w * tz + (x * ty - y * tx),
  ]
}

function axisAngle(axis: 0 | 1 | 2, radians: number): Quat {
  const sin = Math.sin(radians / 2)
  const cos = Math.cos(radians / 2)
  return axis === 0 ? [sin, 0, 0, cos] : axis === 1 ? [0, sin, 0, cos] : [0, 0, sin, cos]
}

/**
 * Degrees in intrinsic YXZ order, `R = Ry(y) * Rx(x) * Rz(z)`, the convention of the humanoid package's
 * rest-relative rotations: `x` pitches (positive swings a hanging limb back and bows the spine forward), `y` yaws, and
 * `z` rolls and is applied first.
 */
export function fromEulerDegrees([x, y, z]: Vec3): Quat {
  return multiply(multiply(axisAngle(1, y * DEG), axisAngle(0, x * DEG)), axisAngle(2, z * DEG))
}

export function normalize(q: Quat): Quat {
  const length = Math.hypot(q[0], q[1], q[2], q[3])
  return [q[0] / length, q[1] / length, q[2] / length, q[3] / length]
}

export function dot(a: Quat, b: Quat): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]
}

export function slerp(a: Quat, b: Quat, t: number): Quat {
  let cos = dot(a, b)
  const sign = cos < 0 ? -1 : 1
  cos *= sign
  if (cos > 0.9995)
    return normalize([a[0] + (sign * b[0] - a[0]) * t, a[1] + (sign * b[1] - a[1]) * t, a[2] + (sign * b[2] - a[2]) * t, a[3] + (sign * b[3] - a[3]) * t])
  const angle = Math.acos(cos)
  const sin = Math.sin(angle)
  const wa = Math.sin((1 - t) * angle) / sin
  const wb = sign * Math.sin(t * angle) / sin
  return [a[0] * wa + b[0] * wb, a[1] * wa + b[1] * wb, a[2] * wa + b[2] * wb, a[3] * wa + b[3] * wb]
}

/** The angle between two rotations, in radians. */
export function angleBetween(a: Quat, b: Quat): number {
  return 2 * Math.acos(Math.min(1, Math.abs(dot(a, b))))
}

/** Mirrors a local rotation across the character's sagittal plane (X flips): pitch stays, yaw and roll negate. */
export function mirrorQuat(q: Quat): Quat {
  return [q[0], -q[1], -q[2], q[3]]
}

export function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

export function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

export function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

export function length3(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2])
}

/** A vector built one axis at a time. */
export function vec3(axis: (index: 0 | 1 | 2) => number): Vec3 {
  return [axis(0), axis(1), axis(2)]
}
