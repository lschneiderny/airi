import type { SkinnedMesh } from 'three'

import type { MeasuredCrossing } from '../measured-contact'
import type { InspectedFrame } from './frame-inspection'
import type { ModelInspection } from './model-inspection'

import { COLLIDER_BOX, COLLIDER_SPHERE } from '@proj-airi/motion-driver-humanoid/secondary-solver'
import { BoxGeometry, BufferAttribute, BufferGeometry, CapsuleGeometry, Color, DoubleSide, Group, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, Points, PointsMaterial, SphereGeometry, Vector3 } from 'three'

/** What the overlay can draw, each switched on and off on its own. */
export const OVERLAY_LAYERS = ['bones', 'constraints', 'colliders', 'samples', 'contacts', 'measured'] as const
export type OverlayLayer = typeof OVERLAY_LAYERS[number]

/**
 * The overlay's colours. Measured mesh evidence is magenta and inferred solver contacts are red (a disabled pair) or
 * amber (an allowed pair), so the two never share a colour.
 */
export const OVERLAY_COLORS = {
  bone: 0x38BDF8,
  constraint: 0x34D399,
  collider: 0x22D3EE,
  armCollider: 0xFB923C,
  selected: 0xFACC15,
  sample: 0x94A3B8,
  disabled: 0xEF4444,
  allowed: 0xF59E0B,
  measured: 0xD946EF,
} as const

/**
 * Draws a side's rig over its model on the recorded pose: the skeleton, the solver's sideways links, its colliders and samples, the
 * contacts the rig's shapes infer and the triangles a report measured crossed. It is a group the stage adds to the
 * side's scene only while a layer is on, so with every layer off the side draws exactly what it drew before.
 *
 * Every place comes from the posed skeleton's world matrices, so the overlay moves with root motion, a seek or a step
 * as the model does, and the shared camera draws it from the side's own view.
 */
export class RigOverlay {
  readonly group = new Group()
  private readonly layers = new Map<OverlayLayer, Group>()
  private readonly bones: LineSegments
  private readonly constraints: LineSegments
  private readonly colliders: Mesh[]
  private readonly samples: Points
  private readonly contacts: Points
  private readonly measured: Mesh
  /** A marker on each crossed triangle, since a triangle can be a few pixels wide. */
  private readonly measuredMarks: Points
  private selected: number | null = null
  private readonly place = new Vector3()
  private readonly boneSet: ReadonlySet<object>

  constructor(private readonly mesh: SkinnedMesh, private readonly inspection: ModelInspection) {
    this.group.name = 'rig-inspector'
    for (const layer of OVERLAY_LAYERS) {
      const group = new Group()
      group.name = layer
      this.layers.set(layer, group)
    }
    const onTop = { depthTest: false, transparent: true }
    const { bones } = mesh.skeleton
    this.boneSet = new Set(bones)
    this.bones = new LineSegments(new BufferGeometry(), new LineBasicMaterial({ color: OVERLAY_COLORS.bone, ...onTop, opacity: 0.8 }))
    this.bones.geometry.setAttribute('position', new BufferAttribute(new Float32Array(bones.length * 6), 3))
    const { rig } = inspection.rig.tables
    // The solver's links: the sideways joints and quad diagonals that hold neighbouring chains together. A chain's own
    // bone-to-bone distance is the bone line itself.
    this.constraints = new LineSegments(new BufferGeometry(), new LineBasicMaterial({ color: OVERLAY_COLORS.constraint, ...onTop, opacity: 0.8 }))
    this.constraints.geometry.setAttribute('position', new BufferAttribute(new Float32Array(rig.links.count * 6), 3))
    this.colliders = inspection.rig.colliderBody.map((body, c) => {
      const kind = rig.colliders.kind[c]
      const [x, y, z] = inspection.source.rigidBodies[body].shapeSize
      const geometry = kind === COLLIDER_SPHERE ? new SphereGeometry(x, 12, 8) : kind === COLLIDER_BOX ? new BoxGeometry(2 * x, 2 * y, 2 * z) : new CapsuleGeometry(x, y, 4, 12)
      const isArm = inspection.rig.bodies[body].arm !== null
      const collider = new Mesh(geometry, new MeshBasicMaterial({ color: isArm ? OVERLAY_COLORS.armCollider : OVERLAY_COLORS.collider, wireframe: true, transparent: true, opacity: isArm ? 0.9 : 0.35 }))
      collider.matrixAutoUpdate = false
      return collider
    })
    const points = (size: number) => {
      const geometry = new BufferGeometry()
      geometry.setAttribute('position', new BufferAttribute(new Float32Array(rig.samples.count * 3), 3))
      geometry.setAttribute('color', new BufferAttribute(new Float32Array(rig.samples.count * 3), 3))
      return new Points(geometry, new PointsMaterial({ size, sizeAttenuation: false, vertexColors: true, ...onTop }))
    }
    this.samples = points(3)
    this.contacts = points(9)
    this.measured = new Mesh(new BufferGeometry(), new MeshBasicMaterial({ color: OVERLAY_COLORS.measured, side: DoubleSide, ...onTop, opacity: 0.75 }))
    this.measuredMarks = new Points(new BufferGeometry(), new PointsMaterial({ color: OVERLAY_COLORS.measured, size: 14, sizeAttenuation: false, ...onTop }))
    // Measured evidence draws over the inferred samples.
    this.measured.renderOrder = 1
    this.measuredMarks.renderOrder = 1
    this.layers.get('bones')!.add(this.bones)
    this.layers.get('constraints')!.add(this.constraints)
    this.layers.get('colliders')!.add(...this.colliders)
    this.layers.get('samples')!.add(this.samples)
    this.layers.get('contacts')!.add(this.contacts)
    this.layers.get('measured')!.add(this.measured, this.measuredMarks)
    for (const object of [this.bones, this.constraints, this.samples, this.contacts, this.measured, this.measuredMarks])
      object.frustumCulled = false
  }

  /** Shows exactly the given layers. */
  setLayers(on: ReadonlySet<OverlayLayer>): void {
    for (const [layer, group] of this.layers) {
      if (on.has(layer))
        this.group.add(group)
      else
        this.group.remove(group)
    }
  }

  /** Highlights one rigid body: its samples, its collider, and the colliders it may touch; null for none. */
  select(body: number | null): void {
    this.selected = body
  }

  /** Draws the frame the model holds now. The caller has updated the model's world matrices. */
  update(frame: InspectedFrame, crossings: readonly MeasuredCrossing[]): void {
    const { inspection, mesh, place } = this
    const { bones } = mesh.skeleton
    // The bone matrices the CPU skinning below reads are otherwise those of the last drawn frame.
    mesh.skeleton.update()
    const lines = this.bones.geometry.getAttribute('position') as BufferAttribute
    bones.forEach((bone, index) => {
      place.setFromMatrixPosition(bone.matrixWorld).toArray(lines.array, index * 6)
      place.setFromMatrixPosition((bone.parent && this.boneSet.has(bone.parent) ? bone.parent : bone).matrixWorld).toArray(lines.array, index * 6 + 3)
    })
    lines.needsUpdate = true
    this.bones.geometry.computeBoundingSphere()
    const { links } = inspection.rig.tables.rig
    const ends = this.constraints.geometry.getAttribute('position') as BufferAttribute
    for (let l = 0; l < links.count; l++) {
      for (const [end, particle] of [[0, links.a[l]], [1, links.b[l]]] as const)
        ends.setXYZ(l * 2 + end, frame.particles[particle * 3], frame.particles[particle * 3 + 1], frame.particles[particle * 3 + 2])
    }
    ends.needsUpdate = true

    const selected = this.selected === null ? null : inspection.rig.bodies[this.selected]
    const touched = new Set(selected?.allowed.map(entry => entry.collider) ?? [])
    this.colliders.forEach((collider, c) => {
      collider.matrix.fromArray(frame.colliders, c * 16)
      collider.matrixWorldNeedsUpdate = true
      const material = collider.material as MeshBasicMaterial
      const isArm = inspection.rig.bodies[inspection.rig.colliderBody[c]].arm !== null
      material.color.setHex(selected?.collider === c || touched.has(c) ? OVERLAY_COLORS.selected : isArm ? OVERLAY_COLORS.armCollider : OVERLAY_COLORS.collider)
    })

    const own = new Set(selected?.samples ?? [])
    const status = new Map<number, 'allowed' | 'disabled'>()
    for (const contact of frame.contacts) {
      if (status.get(contact.sample) !== 'disabled')
        status.set(contact.sample, contact.status)
    }
    const color = new Color()
    const paint = (points: Points, only: boolean) => {
      const positions = points.geometry.getAttribute('position') as BufferAttribute
      const colors = points.geometry.getAttribute('color') as BufferAttribute
      let count = 0
      for (let s = 0; s < frame.samples.length / 3; s++) {
        const contact = status.get(s)
        if (only && !contact)
          continue
        positions.setXYZ(count, frame.samples[s * 3], frame.samples[s * 3 + 1], frame.samples[s * 3 + 2])
        color.setHex(own.has(s) ? OVERLAY_COLORS.selected : contact ? OVERLAY_COLORS[contact] : OVERLAY_COLORS.sample)
        colors.setXYZ(count, color.r, color.g, color.b)
        count++
      }
      points.geometry.setDrawRange(0, count)
      positions.needsUpdate = true
      colors.needsUpdate = true
    }
    paint(this.samples, false)
    paint(this.contacts, true)

    // The crossed triangles on the posed mesh, skinned on the CPU with the same weights the measure used.
    const { geometry } = mesh
    const triangles = [...new Set(crossings.map(crossing => crossing.triangle))]
    const positions = new Float32Array(triangles.length * 9)
    const marks = new Float32Array(triangles.length * 3)
    triangles.forEach((triangle, t) => {
      for (let corner = 0; corner < 3; corner++) {
        const vertex = geometry.index ? geometry.index.getX(triangle * 3 + corner) : triangle * 3 + corner
        mesh.getVertexPosition(vertex, place)
        place.applyMatrix4(mesh.matrixWorld).toArray(positions, t * 9 + corner * 3)
        for (let axis = 0; axis < 3; axis++)
          marks[t * 3 + axis] += positions[t * 9 + corner * 3 + axis] / 3
      }
    })
    this.measured.geometry.setAttribute('position', new BufferAttribute(positions, 3))
    this.measuredMarks.geometry.setAttribute('position', new BufferAttribute(marks, 3))
    this.measured.geometry.computeBoundingSphere()
    this.group.updateMatrixWorld(true)
  }

  dispose(): void {
    for (const object of [this.bones, this.constraints, this.samples, this.contacts, this.measured, this.measuredMarks, ...this.colliders]) {
      object.geometry.dispose()
      const material = object.material
      for (const each of Array.isArray(material) ? material : [material])
        each.dispose()
    }
    this.group.clear()
  }
}
