import type { Matrix4 } from 'three'

import type { InspectedRig, RigInspectionSource } from './rig-inspection'

import { mmdBodyRestMatrix, mmdSampleDepth } from '@proj-airi/stage-ui-mmd/composables/mmd/secondary'
import { Matrix4 as Matrix, Vector3 } from 'three'

/**
 * A sample that sits inside a collider on the recorded pose, deeper than it rests there.
 *
 * - `allowed`: the solver may push the sample out of this collider; the depth is what is left after its step.
 * - `disabled`: the pair is one of the rig's disabled arm pairs (`RigFinding` `disabled-pair`). The solver never tests
 *   it, so nothing pushes the sample out: the overlap is inferred from the rig's shapes, not measured on the mesh. Its
 *   allowance is the sample's depth in the rest pose, as the reader would build it for an allowed pair.
 */
export interface InspectedContact {
  readonly sample: number
  readonly collider: number
  readonly status: 'allowed' | 'disabled'
  /** How deep the sample's sphere sits inside the collider, model units, and how deep the rig let it rest there. */
  readonly depth: number
  readonly allowance: number
  readonly beyondRest: number
}

/** The solver's view of one recorded frame: where its colliders and samples are, and which sample sits too deep. */
export interface InspectedFrame {
  /** Per collider, its world matrix, 16 numbers each. */
  readonly colliders: Float64Array
  /** Per solver particle, where the bone that carries it puts its rest position, 3 numbers each. */
  readonly particles: Float64Array
  /** Per sample, its centre in world space, 3 numbers each. */
  readonly samples: Float64Array
  /** Deepest first. */
  readonly contacts: readonly InspectedContact[]
}

/** A bone's skinning transform: its world matrix times its bind inverse, which carries a rest-pose point to the world. */
export type BoneSkin = (bone: number) => Matrix4

/** A sample deeper than its rest allowance by less than this is not a contact: it is where the solver left it, to rounding. */
const CONTACT_EPSILON = 1e-4

/**
 * Places the rig on a recorded frame and finds its contacts. A recorded frame holds each bone's final rotation, so the
 * solver's particles sit where the bones that carry them put their rest positions, and a sample sits on the line between
 * its particles or rides on the bone that carries it. That is what the solver wrote back, not its internal state: the
 * places are inferred from the skeleton, and the depths are those of the rig's shapes, not of the mesh.
 */
export class FrameInspector {
  private readonly restCollider: Matrix4[]
  /** Per particle, a segment whose bone carries it. */
  private readonly particleSegment: Int32Array
  private readonly disabled: Map<number, number[]>
  /** Per sample, each disabled collider it is tested against, with its depth there in the rest pose, as the reader's allowance. */
  private readonly disabledRest: Map<number, Map<number, number>>
  private readonly matrix = new Matrix()
  private readonly point = new Vector3()
  private readonly other = new Vector3()

  constructor(private readonly inspected: InspectedRig, private readonly source: Pick<RigInspectionSource, 'rigidBodies'>) {
    this.restCollider = inspected.colliderBody.map(body => mmdBodyRestMatrix(source.rigidBodies[body]))
    const { segments, particleCount } = inspected.tables.rig
    this.particleSegment = new Int32Array(particleCount).fill(-1)
    for (let s = 0; s < segments.count; s++) {
      this.particleSegment[segments.to[s]] = s
      if (this.particleSegment[segments.from[s]] < 0)
        this.particleSegment[segments.from[s]] = s
    }
    // The disabled arm pairs, by body: a sample tests the colliders its bodies never meet.
    this.disabled = new Map()
    for (const finding of inspected.findings) {
      if (finding.kind === 'disabled-pair')
        this.disabled.set(finding.body, [...this.disabled.get(finding.body) ?? [], finding.collider])
    }
    const { samples } = inspected.tables.rig
    this.disabledRest = new Map()
    for (let s = 0; s < samples.count; s++) {
      const colliders = new Map<number, number>()
      for (const body of inspected.sampleBodies[s]) {
        for (const collider of this.disabled.get(body) ?? []) {
          if (!colliders.has(collider)) {
            const rest = new Vector3().fromArray(samples.rest, s * 3)
            colliders.set(collider, Math.max(mmdSampleDepth(source.rigidBodies[inspected.colliderBody[collider]], this.restCollider[collider], rest, samples.radius[s]), 0))
          }
        }
      }
      if (colliders.size)
        this.disabledRest.set(s, colliders)
    }
  }

  inspect(skin: BoneSkin): InspectedFrame {
    const { inspected, source } = this
    const { rig, segmentBone, restPosition } = inspected.tables
    const colliders = new Float64Array(rig.colliders.count * 16)
    const inverses: Matrix4[] = []
    for (let c = 0; c < rig.colliders.count; c++) {
      const body = source.rigidBodies[inspected.colliderBody[c]]
      this.matrix.multiplyMatrices(skin(body.boneIndex), this.restCollider[c])
      this.matrix.toArray(colliders, c * 16)
      inverses.push(this.matrix.clone().invert())
    }
    const particles = new Float64Array(rig.particleCount * 3)
    for (let p = 0; p < rig.particleCount; p++) {
      const segment = this.particleSegment[p]
      this.point.fromArray(restPosition, p * 3)
      if (segment >= 0)
        this.point.applyMatrix4(skin(segmentBone[segment]))
      this.point.toArray(particles, p * 3)
    }
    const samples = new Float64Array(rig.samples.count * 3)
    for (let s = 0; s < rig.samples.count; s++) {
      const carrier = rig.samples.carrier[s]
      if (carrier >= 0) {
        this.point.fromArray(rig.samples.rest, s * 3).applyMatrix4(skin(segmentBone[carrier]))
      }
      else {
        this.point.fromArray(particles, rig.samples.a[s] * 3)
        this.other.fromArray(particles, rig.samples.b[s] * 3)
        this.point.lerp(this.other, rig.samples.t[s])
      }
      this.point.toArray(samples, s * 3)
    }

    const contacts: InspectedContact[] = []
    const identity = new Matrix()
    const depthOf = (s: number, c: number) => {
      const radius = rig.samples.radius[s]
      this.point.fromArray(samples, s * 3)
      this.other.fromArray(colliders, c * 16 + 12)
      if (this.point.distanceTo(this.other) > rig.colliders.boundRadius[c] + radius)
        return -Infinity
      // The collider's own frame, so the depth needs no inverse per pair.
      return mmdSampleDepth(source.rigidBodies[inspected.colliderBody[c]], identity, this.point.applyMatrix4(inverses[c]), radius)
    }
    for (let s = 0; s < rig.samples.count; s++) {
      const start = rig.samples.candidateStart[s]
      for (let k = 0; k < rig.samples.candidateCount[s]; k++) {
        const collider = rig.samples.candidates[start + k]
        const depth = depthOf(s, collider)
        const allowance = rig.samples.allowance[start + k]
        if (depth - allowance > CONTACT_EPSILON)
          contacts.push({ sample: s, collider, status: 'allowed', depth, allowance, beyondRest: depth - allowance })
      }
      // A disabled arm pair, with the rest allowance the reader would give it as for any pair.
      for (const [collider, allowance] of this.disabledRest.get(s) ?? []) {
        const depth = depthOf(s, collider)
        if (depth - allowance > CONTACT_EPSILON)
          contacts.push({ sample: s, collider, status: 'disabled', depth, allowance, beyondRest: depth - allowance })
      }
    }
    contacts.sort((a, b) => b.beyondRest - a.beyondRest)
    return { colliders, particles, samples, contacts }
  }
}
