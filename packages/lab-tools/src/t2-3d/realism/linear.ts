export type Matrix = number[][]

/** Eigenvalues and column eigenvectors of a symmetric matrix, by cyclic Jacobi rotations. */
export function symmetricEigen(input: Matrix): { values: number[], vectors: Matrix } {
  const n = input.length
  const a = input.map(row => [...row])
  const v: Matrix = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)))
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++)
        off += a[p][q] ** 2
    }
    if (off < 1e-22)
      break
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        if (Math.abs(a[p][q]) < 1e-300)
          continue
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q])
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1))
        const c = 1 / Math.sqrt(t * t + 1)
        const s = t * c
        for (let k = 0; k < n; k++) {
          const akp = a[k][p]
          const akq = a[k][q]
          a[k][p] = c * akp - s * akq
          a[k][q] = s * akp + c * akq
        }
        for (let k = 0; k < n; k++) {
          const apk = a[p][k]
          const aqk = a[q][k]
          a[p][k] = c * apk - s * aqk
          a[q][k] = s * apk + c * aqk
        }
        for (let k = 0; k < n; k++) {
          const vkp = v[k][p]
          const vkq = v[k][q]
          v[k][p] = c * vkp - s * vkq
          v[k][q] = s * vkp + c * vkq
        }
      }
    }
  }
  return { values: a.map((row, i) => row[i]), vectors: v }
}

export function multiply(a: Matrix, b: Matrix): Matrix {
  return a.map(row => b[0].map((_, j) => row.reduce((sum, value, k) => sum + value * b[k][j], 0)))
}

/** The symmetric square root of a positive semidefinite matrix; tiny negative eigenvalues from rounding count as 0. */
export function sqrtm(m: Matrix): Matrix {
  const { values, vectors } = symmetricEigen(m)
  const roots = values.map(value => Math.sqrt(Math.max(0, value)))
  return m.map((_, i) => m.map((__, j) => vectors[i].reduce((sum, value, k) => sum + value * roots[k] * vectors[j][k], 0)))
}

export function inverse(m: Matrix): Matrix {
  const { values, vectors } = symmetricEigen(m)
  return m.map((_, i) => m.map((__, j) => vectors[i].reduce((sum, value, k) => sum + value * vectors[j][k] / values[k], 0)))
}

export function trace(m: Matrix): number {
  return m.reduce((sum, row, i) => sum + row[i], 0)
}

export function meanVector(rows: readonly (readonly number[])[]): number[] {
  return rows[0].map((_, j) => rows.reduce((sum, row) => sum + row[j], 0) / rows.length)
}

/** Sample covariance (n - 1). */
export function covariance(rows: readonly (readonly number[])[]): Matrix {
  const mu = meanVector(rows)
  const n = mu.length
  return Array.from({ length: n }, (_, i) => Array.from({ length: n }, (__, j) =>
    rows.reduce((sum, row) => sum + (row[i] - mu[i]) * (row[j] - mu[j]), 0) / Math.max(1, rows.length - 1)))
}

/** Fréchet distance between two Gaussians: |mu1 - mu2|^2 + tr(S1 + S2 - 2 (S1^1/2 S2 S1^1/2)^1/2). */
export function frechet(mu1: readonly number[], s1: Matrix, mu2: readonly number[], s2: Matrix): number {
  const root = sqrtm(s1)
  const cross = sqrtm(multiply(multiply(root, s2), root))
  const shift = mu1.reduce((sum, value, i) => sum + (value - mu2[i]) ** 2, 0)
  return Math.max(0, shift + trace(s1) + trace(s2) - 2 * trace(cross))
}
