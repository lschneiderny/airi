/** Column-major 4x4 helpers for the movement measure and its fault injector. */

/** `out = inverse(m)` for an affine column-major 4x4 at offset `o`, written at `p`. */
export function invertAffine(m: ArrayLike<number>, o: number, out: Float64Array, p: number): void {
  const a = m[o]
  const b = m[o + 1]
  const c = m[o + 2]
  const d = m[o + 4]
  const e = m[o + 5]
  const f = m[o + 6]
  const g = m[o + 8]
  const h = m[o + 9]
  const i = m[o + 10]
  const A = e * i - f * h
  const B = c * h - b * i
  const C = b * f - c * e
  const det = a * A + d * B + g * C
  const s = det === 0 ? 0 : 1 / det
  out[p] = A * s
  out[p + 1] = B * s
  out[p + 2] = C * s
  out[p + 3] = 0
  out[p + 4] = (f * g - d * i) * s
  out[p + 5] = (a * i - c * g) * s
  out[p + 6] = (c * d - a * f) * s
  out[p + 7] = 0
  out[p + 8] = (d * h - e * g) * s
  out[p + 9] = (b * g - a * h) * s
  out[p + 10] = (a * e - b * d) * s
  out[p + 11] = 0
  const tx = m[o + 12]
  const ty = m[o + 13]
  const tz = m[o + 14]
  out[p + 12] = -(out[p] * tx + out[p + 4] * ty + out[p + 8] * tz)
  out[p + 13] = -(out[p + 1] * tx + out[p + 5] * ty + out[p + 9] * tz)
  out[p + 14] = -(out[p + 2] * tx + out[p + 6] * ty + out[p + 10] * tz)
  out[p + 15] = 1
}

/** Writes `m[o..] * (x, y, z, 1)` to `out[p..p+3]`. */
export function transform(m: ArrayLike<number>, o: number, x: number, y: number, z: number, out: Float64Array, p: number): void {
  out[p] = m[o] * x + m[o + 4] * y + m[o + 8] * z + m[o + 12]
  out[p + 1] = m[o + 1] * x + m[o + 5] * y + m[o + 9] * z + m[o + 13]
  out[p + 2] = m[o + 2] * x + m[o + 6] * y + m[o + 10] * z + m[o + 14]
}

export const DEG = 180 / Math.PI

/** The rotation angle between the 3x3 parts of two matrices, degrees, each normalized by its column lengths. */
export function turnBetween(a: ArrayLike<number>, ao: number, b: ArrayLike<number>, bo: number): number {
  let trace = 0
  for (let column = 0; column < 3; column++) {
    let la = 0
    let lb = 0
    let dot = 0
    for (let row = 0; row < 3; row++) {
      la += a[ao + column * 4 + row] ** 2
      lb += b[bo + column * 4 + row] ** 2
      dot += a[ao + column * 4 + row] * b[bo + column * 4 + row]
    }
    trace += dot / Math.sqrt(la * lb || 1)
  }
  return Math.acos(Math.max(-1, Math.min(1, (trace - 1) / 2))) * DEG
}

/** `out[p..] = a[ao..] * b[bo..]`, column-major 4x4. */
export function multiply(a: ArrayLike<number>, ao: number, b: ArrayLike<number>, bo: number, out: Float64Array, p: number): void {
  for (let column = 0; column < 4; column++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0
      for (let k = 0; k < 4; k++)
        sum += a[ao + k * 4 + row] * b[bo + column * 4 + k]
      out[p + column * 4 + row] = sum
    }
  }
}
