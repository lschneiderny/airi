// PROTOTYPE, throwaway. Question it answers: does a particle solver on the author's own bone lattice move hair and
// cloth like hair and cloth, without piercing or jitter, at a fraction of Bullet's cost?
//
// This file is the pure part: no three.js, no DOM. An adapter fills the tables from a model and, each frame, the
// arrays under "frame inputs", then calls `step`.

/** One simulated bone: it swings about `from` and points at `to`. Segments are stored parents first. */
export interface SegmentTable {
  count: number
  from: Int32Array
  to: Int32Array
  /** The segment of the parent bone, or -1 when the skeleton places `from`. */
  parent: Int32Array
  restLength: Float64Array
  /** The author's joint limit as one cone, in radians, measured against the parent's swing. */
  limit: Float64Array
  /** The author's joint spring as a compliance toward the parent's swing; Infinity when the joint has no spring. */
  restoreCompliance: Float64Array
}

/** A distance between two particles that are not bone and child: a sideways joint of a lattice, or a fork. */
export interface LinkTable {
  count: number
  a: Int32Array
  b: Int32Array
  rest: Float64Array
  /** The distance may differ from `rest` by this much before the link turns hard. */
  slack: Float64Array
  /** The spring inside the slack; Infinity for none. */
  compliance: Float64Array
}

/** A collision sphere on the line between two particles. */
export interface SampleTable {
  count: number
  a: Int32Array
  b: Int32Array
  t: Float64Array
  radius: Float64Array
  /** The colliders the author's groups and masks let this sample touch: a range of `candidates`. */
  candidateStart: Int32Array
  candidateCount: Int32Array
  candidates: Int32Array
  /**
   * Per candidate, how deep the sample already sits in that collider in the rest pose. The pair collides only past
   * that depth, so the rest pose never fights itself where the author let a body start inside another.
   */
  allowance: Float64Array
}

export const COLLIDER_SPHERE = 0
export const COLLIDER_CAPSULE = 1
export const COLLIDER_BOX = 2

export interface ColliderTable {
  count: number
  kind: Uint8Array
  radius: Float64Array
  /** Box only: three half extents per collider. */
  halfExtents: Float64Array
  /** The radius of a sphere about the collider's centre that holds all of it. */
  boundRadius: Float64Array
}

export interface SecondaryRig {
  particleCount: number
  /** 0 marks a particle the skeleton places. */
  inverseMass: Float64Array
  /** The author's linear damping, read as Bullet reads it: the share of velocity lost in one second. */
  damping: Float64Array
  segments: SegmentTable
  links: LinkTable
  samples: SampleTable
  colliders: ColliderTable
}

export interface SecondarySolverOptions {
  substepSeconds?: number
  maxSubsteps?: number
  gravity?: readonly [number, number, number]
  /**
   * The share of a limit's violation that one substep takes back. Bullet's joint limits are soft, and the rigs are
   * built on that: under Ammo a locked joint still bends by several degrees. 1 would make the limits hard.
   */
  limitRelaxation?: number
}

/** How far a sample may travel in a frame and still find its colliders, in model units. */
const BROADPHASE_MARGIN = 2

export class SecondarySolver {
  // Frame inputs: the adapter writes these before `step`.
  /** Where every particle would be with hair and cloth at rest on the current skeleton. Kinematic particles go there. */
  readonly basePosition: Float64Array
  /** Each segment's direction at rest on the current skeleton. */
  readonly baseDirection: Float64Array
  /** Sphere and box centre, or a capsule's first end. */
  readonly colliderA: Float64Array
  /** A capsule's second end. */
  readonly colliderB: Float64Array
  /** Box only. */
  readonly colliderQuaternion: Float64Array

  // Outputs.
  readonly position: Float64Array
  /** Per segment, the rotation that carries the rest pose onto the simulated one. */
  readonly swing: Float64Array
  /** The deepest a sample was inside a collider before the last substep pushed it out. A measure, not a state. */
  deepestContact = 0

  private readonly previous: Float64Array
  private readonly velocity: Float64Array
  private readonly dampingFactor: Float64Array
  private readonly kinematicFrom: Float64Array
  private readonly colliderFromA: Float64Array
  private readonly colliderFromB: Float64Array
  private readonly colliderNowA: Float64Array
  private readonly colliderNowB: Float64Array
  private readonly activeStart: Int32Array
  private readonly activeCount: Int32Array
  private readonly active: Int32Array
  private readonly h: number
  private readonly maxSubsteps: number
  private readonly limitRelaxation: number
  private gravity: readonly [number, number, number]
  private accumulator = 0
  private needsReset = true

  constructor(private readonly rig: SecondaryRig, options: SecondarySolverOptions = {}) {
    const n = rig.particleCount
    this.h = options.substepSeconds ?? 1 / 240
    this.maxSubsteps = options.maxSubsteps ?? 8
    this.limitRelaxation = options.limitRelaxation ?? 0.16
    this.gravity = options.gravity ?? [0, -98, 0]
    this.basePosition = new Float64Array(n * 3)
    this.position = new Float64Array(n * 3)
    this.previous = new Float64Array(n * 3)
    this.velocity = new Float64Array(n * 3)
    this.kinematicFrom = new Float64Array(n * 3)
    this.dampingFactor = new Float64Array(n)
    for (let i = 0; i < n; i++)
      this.dampingFactor[i] = (1 - Math.min(Math.max(rig.damping[i], 0), 1)) ** this.h
    this.baseDirection = new Float64Array(rig.segments.count * 3)
    this.swing = new Float64Array(rig.segments.count * 4)
    const c = rig.colliders.count
    this.colliderA = new Float64Array(c * 3)
    this.colliderB = new Float64Array(c * 3)
    this.colliderQuaternion = new Float64Array(c * 4)
    this.colliderFromA = new Float64Array(c * 3)
    this.colliderFromB = new Float64Array(c * 3)
    this.colliderNowA = new Float64Array(c * 3)
    this.colliderNowB = new Float64Array(c * 3)
    this.activeStart = new Int32Array(rig.samples.count)
    this.activeCount = new Int32Array(rig.samples.count)
    this.active = new Int32Array(rig.samples.candidates.length)
  }

  /** Puts hair and cloth at rest on the skeleton at the next `step`. */
  reset(): void {
    this.needsReset = true
  }

  setGravity(x: number, y: number, z: number): void {
    this.gravity = [x, y, z]
  }

  /** Advances by `seconds` in fixed substeps and answers how many it took. Time past `maxSubsteps` is dropped. */
  step(seconds: number): number {
    const { rig, h } = this
    if (this.needsReset) {
      this.position.set(this.basePosition)
      this.previous.set(this.basePosition)
      this.kinematicFrom.set(this.basePosition)
      this.velocity.fill(0)
      this.colliderFromA.set(this.colliderA)
      this.colliderFromB.set(this.colliderB)
      this.accumulator = 0
      this.needsReset = false
    }
    this.accumulator += seconds
    let substeps = Math.floor(this.accumulator / h + 1e-9)
    this.accumulator -= substeps * h
    if (substeps > this.maxSubsteps) {
      substeps = this.maxSubsteps
      this.accumulator = 0
    }
    if (substeps > 0) {
      this.findActiveColliders()
      this.deepestContact = 0
      for (let s = 1; s <= substeps; s++)
        this.substep(s / substeps)
      for (let i = 0; i < rig.particleCount; i++) {
        if (rig.inverseMass[i] === 0) {
          this.kinematicFrom[i * 3] = this.basePosition[i * 3]
          this.kinematicFrom[i * 3 + 1] = this.basePosition[i * 3 + 1]
          this.kinematicFrom[i * 3 + 2] = this.basePosition[i * 3 + 2]
        }
      }
      this.colliderFromA.set(this.colliderA)
      this.colliderFromB.set(this.colliderB)
    }
    this.solveSegments(false)
    return substeps
  }

  /** Per sample, the candidates near enough to touch within this frame. */
  private findActiveColliders(): void {
    const { samples, colliders } = this.rig
    const p = this.position
    let cursor = 0
    for (let s = 0; s < samples.count; s++) {
      const a = samples.a[s] * 3
      const b = samples.b[s] * 3
      const t = samples.t[s]
      const x = p[a] + (p[b] - p[a]) * t
      const y = p[a + 1] + (p[b + 1] - p[a + 1]) * t
      const z = p[a + 2] + (p[b + 2] - p[a + 2]) * t
      this.activeStart[s] = cursor
      const end = samples.candidateStart[s] + samples.candidateCount[s]
      for (let k = samples.candidateStart[s]; k < end; k++) {
        const c = samples.candidates[k]
        const capsule = colliders.kind[c] === COLLIDER_CAPSULE
        const cx = capsule ? (this.colliderA[c * 3] + this.colliderB[c * 3]) / 2 : this.colliderA[c * 3]
        const cy = capsule ? (this.colliderA[c * 3 + 1] + this.colliderB[c * 3 + 1]) / 2 : this.colliderA[c * 3 + 1]
        const cz = capsule ? (this.colliderA[c * 3 + 2] + this.colliderB[c * 3 + 2]) / 2 : this.colliderA[c * 3 + 2]
        const reach = colliders.boundRadius[c] + samples.radius[s] + BROADPHASE_MARGIN
        const dx = x - cx
        const dy = y - cy
        const dz = z - cz
        if (dx * dx + dy * dy + dz * dz < reach * reach)
          this.active[cursor++] = k
      }
      this.activeCount[s] = cursor - this.activeStart[s]
    }
  }

  private substep(alpha: number): void {
    const { rig, h } = this
    const p = this.position
    const q = this.previous
    const v = this.velocity
    const [gx, gy, gz] = this.gravity
    for (let i = 0; i < rig.particleCount; i++) {
      const i3 = i * 3
      q[i3] = p[i3]
      q[i3 + 1] = p[i3 + 1]
      q[i3 + 2] = p[i3 + 2]
      if (rig.inverseMass[i] === 0) {
        p[i3] = this.kinematicFrom[i3] + (this.basePosition[i3] - this.kinematicFrom[i3]) * alpha
        p[i3 + 1] = this.kinematicFrom[i3 + 1] + (this.basePosition[i3 + 1] - this.kinematicFrom[i3 + 1]) * alpha
        p[i3 + 2] = this.kinematicFrom[i3 + 2] + (this.basePosition[i3 + 2] - this.kinematicFrom[i3 + 2]) * alpha
        continue
      }
      const f = this.dampingFactor[i]
      v[i3] = (v[i3] + gx * h) * f
      v[i3 + 1] = (v[i3 + 1] + gy * h) * f
      v[i3 + 2] = (v[i3 + 2] + gz * h) * f
      p[i3] += v[i3] * h
      p[i3 + 1] += v[i3 + 1] * h
      p[i3 + 2] += v[i3 + 2] * h
    }
    for (let i = 0; i < this.colliderA.length; i++) {
      this.colliderNowA[i] = this.colliderFromA[i] + (this.colliderA[i] - this.colliderFromA[i]) * alpha
      this.colliderNowB[i] = this.colliderFromB[i] + (this.colliderB[i] - this.colliderFromB[i]) * alpha
    }

    this.solveSegments(true)
    this.solveLinks()
    this.solveCollisions()
    // The drawn bones cannot stretch, so the particles must not either: lengths get the last word.
    this.solveLengths()

    const inverseH = 1 / h
    for (let i = 0; i < rig.particleCount * 3; i++)
      v[i] = (p[i] - q[i]) * inverseH
  }

  /**
   * One sweep from the roots to the tips: keeps each bone's length, pulls it toward the author's spring, holds it
   * inside the author's limit, and records its swing. With `correct` false it only records the swings.
   */
  private solveSegments(correct: boolean): void {
    const { segments, inverseMass } = this.rig
    const p = this.position
    const swing = this.swing
    const compliancePerStep = 1 / (this.h * this.h)
    for (let s = 0; s < segments.count; s++) {
      const s4 = s * 4
      const parent = segments.parent[s]
      // The parent's swing, or none when the skeleton holds the parent.
      let px = 0
      let py = 0
      let pz = 0
      let pw = 1
      if (parent >= 0) {
        px = swing[parent * 4]
        py = swing[parent * 4 + 1]
        pz = swing[parent * 4 + 2]
        pw = swing[parent * 4 + 3]
      }
      const length = segments.restLength[s]
      if (length < 1e-5) {
        swing[s4] = px
        swing[s4 + 1] = py
        swing[s4 + 2] = pz
        swing[s4 + 3] = pw
        continue
      }
      const a = segments.from[s] * 3
      const b = segments.to[s] * 3
      const wa = inverseMass[segments.from[s]]
      const wb = inverseMass[segments.to[s]]
      const w = wa + wb

      // Where the bone would point if it only followed its parent: the rest direction turned by the parent's swing.
      const bx = this.baseDirection[s * 3]
      const by = this.baseDirection[s * 3 + 1]
      const bz = this.baseDirection[s * 3 + 2]
      const tx = 2 * (py * bz - pz * by)
      const ty = 2 * (pz * bx - px * bz)
      const tz = 2 * (px * by - py * bx)
      const ex = bx + pw * tx + (py * tz - pz * ty)
      const ey = by + pw * ty + (pz * tx - px * tz)
      const ez = bz + pw * tz + (px * ty - py * tx)

      let dx = p[b] - p[a]
      let dy = p[b + 1] - p[a + 1]
      let dz = p[b + 2] - p[a + 2]
      let d = Math.hypot(dx, dy, dz)
      if (d < 1e-9) {
        dx = ex
        dy = ey
        dz = ez
        d = 1
      }

      if (correct && w > 0) {
        // Length.
        const stretch = (d - length) / d / w
        p[a] += dx * stretch * wa
        p[a + 1] += dy * stretch * wa
        p[a + 2] += dz * stretch * wa
        p[b] -= dx * stretch * wb
        p[b + 1] -= dy * stretch * wb
        p[b + 2] -= dz * stretch * wb

        // The author's spring toward the parent's swing.
        const compliance = segments.restoreCompliance[s]
        if (Number.isFinite(compliance)) {
          const scale = 1 / (w + compliance * compliancePerStep)
          const cx = p[a] + ex * length - p[b]
          const cy = p[a + 1] + ey * length - p[b + 1]
          const cz = p[a + 2] + ez * length - p[b + 2]
          p[b] += cx * scale * wb
          p[b + 1] += cy * scale * wb
          p[b + 2] += cz * scale * wb
          p[a] -= cx * scale * wa
          p[a + 1] -= cy * scale * wa
          p[a + 2] -= cz * scale * wa
        }
        dx = p[b] - p[a]
        dy = p[b + 1] - p[a + 1]
        dz = p[b + 2] - p[a + 2]
        d = Math.hypot(dx, dy, dz) || 1
      }
      dx /= d
      dy /= d
      dz /= d

      if (correct && w > 0) {
        // The author's limit, as a cone about where the parent's swing points the bone.
        const cos = dx * ex + dy * ey + dz * ez
        const limit = segments.limit[s]
        if (limit < Math.PI && cos < Math.cos(limit) - 1e-12) {
          let nx = dx - ex * cos
          let ny = dy - ey * cos
          let nz = dz - ez * cos
          const n = Math.hypot(nx, ny, nz)
          if (n > 1e-9) {
            nx /= n
            ny /= n
            nz /= n
            const lc = Math.cos(limit)
            const ls = Math.sin(limit)
            dx = ex * lc + nx * ls
            dy = ey * lc + ny * ls
            dz = ez * lc + nz * ls
            const cx = p[a] + dx * length - p[b]
            const cy = p[a + 1] + dy * length - p[b + 1]
            const cz = p[a + 2] + dz * length - p[b + 2]
            const share = this.limitRelaxation / w
            p[b] += cx * wb * share
            p[b + 1] += cy * wb * share
            p[b + 2] += cz * wb * share
            p[a] -= cx * wa * share
            p[a + 1] -= cy * wa * share
            p[a + 2] -= cz * wa * share
            dx = p[b] - p[a]
            dy = p[b + 1] - p[a + 1]
            dz = p[b + 2] - p[a + 2]
            const nd = Math.hypot(dx, dy, dz) || 1
            dx /= nd
            dy /= nd
            dz /= nd
          }
        }
      }

      // swing = (the shortest turn from where the parent points the bone to where it points) * parent's swing
      let rx = ey * dz - ez * dy
      let ry = ez * dx - ex * dz
      let rz = ex * dy - ey * dx
      let rw = 1 + ex * dx + ey * dy + ez * dz
      if (rw < 1e-8) {
        // Opposite directions: any axis across the bone will do.
        rw = 0
        if (Math.abs(ex) > Math.abs(ez)) {
          rx = -ey
          ry = ex
          rz = 0
        }
        else {
          rx = 0
          ry = -ez
          rz = ey
        }
      }
      const rn = 1 / Math.hypot(rx, ry, rz, rw)
      rx *= rn
      ry *= rn
      rz *= rn
      rw *= rn
      swing[s4] = rw * px + rx * pw + ry * pz - rz * py
      swing[s4 + 1] = rw * py - rx * pz + ry * pw + rz * px
      swing[s4 + 2] = rw * pz + rx * py - ry * px + rz * pw
      swing[s4 + 3] = rw * pw - rx * px - ry * py - rz * pz
    }
  }

  private solveLengths(): void {
    const { segments, inverseMass } = this.rig
    const p = this.position
    for (let s = 0; s < segments.count; s++) {
      const length = segments.restLength[s]
      const a = segments.from[s] * 3
      const b = segments.to[s] * 3
      const wa = inverseMass[segments.from[s]]
      const wb = inverseMass[segments.to[s]]
      const w = wa + wb
      if (length < 1e-5 || w === 0)
        continue
      const dx = p[b] - p[a]
      const dy = p[b + 1] - p[a + 1]
      const dz = p[b + 2] - p[a + 2]
      const d = Math.hypot(dx, dy, dz)
      if (d < 1e-9)
        continue
      const stretch = (d - length) / d / w
      p[a] += dx * stretch * wa
      p[a + 1] += dy * stretch * wa
      p[a + 2] += dz * stretch * wa
      p[b] -= dx * stretch * wb
      p[b + 1] -= dy * stretch * wb
      p[b + 2] -= dz * stretch * wb
    }
  }

  private solveLinks(): void {
    const { links, inverseMass } = this.rig
    const p = this.position
    const compliancePerStep = 1 / (this.h * this.h)
    for (let l = 0; l < links.count; l++) {
      const a = links.a[l] * 3
      const b = links.b[l] * 3
      const wa = inverseMass[links.a[l]]
      const wb = inverseMass[links.b[l]]
      const w = wa + wb
      if (w === 0)
        continue
      const dx = p[b] - p[a]
      const dy = p[b + 1] - p[a + 1]
      const dz = p[b + 2] - p[a + 2]
      const d = Math.hypot(dx, dy, dz)
      if (d < 1e-9)
        continue
      const rest = links.rest[l]
      const slack = links.slack[l]
      let error: number
      let softness = 0
      if (d > rest + slack) {
        error = d - (rest + slack)
      }
      else if (d < rest - slack) {
        error = d - (rest - slack)
      }
      else {
        if (!Number.isFinite(links.compliance[l]))
          continue
        error = d - rest
        softness = links.compliance[l] * compliancePerStep
      }
      const scale = error / d / (w + softness)
      p[a] += dx * scale * wa
      p[a + 1] += dy * scale * wa
      p[a + 2] += dz * scale * wa
      p[b] -= dx * scale * wb
      p[b + 1] -= dy * scale * wb
      p[b + 2] -= dz * scale * wb
    }
  }

  private solveCollisions(): void {
    const { samples, colliders, inverseMass } = this.rig
    const p = this.position
    const A = this.colliderNowA
    const B = this.colliderNowB
    for (let s = 0; s < samples.count; s++) {
      const count = this.activeCount[s]
      if (count === 0)
        continue
      const ia = samples.a[s]
      const ib = samples.b[s]
      const a = ia * 3
      const b = ib * 3
      const t = samples.t[s]
      const wa = inverseMass[ia] * (1 - t)
      const wb = inverseMass[ib] * t
      const share = wa * (1 - t) + wb * t
      if (share === 0)
        continue
      const radius = samples.radius[s]
      const start = this.activeStart[s]
      for (let k = start; k < start + count; k++) {
        const candidate = this.active[k]
        const c = samples.candidates[candidate]
        const allowance = samples.allowance[candidate]
        const c3 = c * 3
        const x = p[a] + (p[b] - p[a]) * t
        const y = p[a + 1] + (p[b + 1] - p[a + 1]) * t
        const z = p[a + 2] + (p[b + 2] - p[a + 2]) * t
        let nx: number
        let ny: number
        let nz: number
        let depth: number
        if (colliders.kind[c] === COLLIDER_BOX) {
          // Box: into its frame, out through the nearest face.
          const qx = this.colliderQuaternion[c * 4]
          const qy = this.colliderQuaternion[c * 4 + 1]
          const qz = this.colliderQuaternion[c * 4 + 2]
          const qw = this.colliderQuaternion[c * 4 + 3]
          const rx = x - A[c3]
          const ry = y - A[c3 + 1]
          const rz = z - A[c3 + 2]
          // The box's three axes in the simulation's frame.
          const ax = [1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy + qz * qw), 2 * (qx * qz - qy * qw)]
          const ay = [2 * (qx * qy - qz * qw), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz + qx * qw)]
          const az = [2 * (qx * qz + qy * qw), 2 * (qy * qz - qx * qw), 1 - 2 * (qx * qx + qy * qy)]
          const axes = [ax, ay, az]
          let best = Infinity
          let bestAxis = 0
          let bestSign = 1
          let inside = true
          for (let axis = 0; axis < 3; axis++) {
            const local = rx * axes[axis][0] + ry * axes[axis][1] + rz * axes[axis][2]
            const room = colliders.halfExtents[c3 + axis] + radius - allowance - Math.abs(local)
            if (room <= 0) {
              inside = false
              break
            }
            if (room < best) {
              best = room
              bestAxis = axis
              bestSign = local < 0 ? -1 : 1
            }
          }
          if (!inside)
            continue
          depth = best
          nx = axes[bestAxis][0] * bestSign
          ny = axes[bestAxis][1] * bestSign
          nz = axes[bestAxis][2] * bestSign
        }
        else {
          let cx = A[c3]
          let cy = A[c3 + 1]
          let cz = A[c3 + 2]
          if (colliders.kind[c] === COLLIDER_CAPSULE) {
            const sx = B[c3] - cx
            const sy = B[c3 + 1] - cy
            const sz = B[c3 + 2] - cz
            const ss = sx * sx + sy * sy + sz * sz
            let u = ss > 0 ? ((x - cx) * sx + (y - cy) * sy + (z - cz) * sz) / ss : 0
            u = u < 0 ? 0 : u > 1 ? 1 : u
            cx += sx * u
            cy += sy * u
            cz += sz * u
          }
          nx = x - cx
          ny = y - cy
          nz = z - cz
          const d = Math.hypot(nx, ny, nz)
          depth = colliders.radius[c] + radius - allowance - d
          if (depth <= 0 || d < 1e-9)
            continue
          nx /= d
          ny /= d
          nz /= d
        }
        if (depth > this.deepestContact)
          this.deepestContact = depth
        const push = depth / share
        p[a] += nx * push * wa
        p[a + 1] += ny * push * wa
        p[a + 2] += nz * push * wa
        p[b] += nx * push * wb
        p[b + 1] += ny * push * wb
        p[b + 2] += nz * push * wb
      }
    }
  }
}
