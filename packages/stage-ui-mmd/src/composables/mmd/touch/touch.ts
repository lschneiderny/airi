import type { TouchReport } from '@proj-airi/character-mind'
import type { NaturalTouchGesture, NaturalTouchRegion } from '@proj-airi/motion-driver-natural/frame-types'
import type { NaturalTouchSample } from '@proj-airi/motion-driver-natural/touch-gestures'
import type { PlacementRect } from '@proj-airi/stage-shared/stage-placement'
import type { CameraCalibration } from '@proj-airi/stage-shared/stage-world'
import type { Camera, SkinnedMesh } from 'three'

import type { MMDRigProfile } from '../rig'
import type { SoleReservePmxBone } from '../sole-reserve'
import type { MMDTouchCollider, MMDTouchRegionRoots, MMDTouchSource } from './colliders'

import { NaturalTouchGestures } from '@proj-airi/motion-driver-natural/touch-gestures'
import { stageRayAt } from '@proj-airi/stage-shared/stage-world'
import { Raycaster, Vector2, Vector3 } from 'three'

import { projectMMDHead } from '../natural/adapter'
import { buildMMDTouchColliders, mmdTouchColliderCenter, mmdTouchRegionOf, mmdTouchRegionRoots, raycastMMDTouchColliders } from './colliders'
import { MMDShoeSurface } from './shoe-surface'

export interface MMDTouchPointer {
  type: string
  button: number
  clientX: number
  clientY: number
  timeStamp: number
}

export interface MMDTouchDiagnostics {
  lastRegion: string | null
  hitBody: boolean
  petActive: boolean
  headScreenPoint: { x: number, y: number } | null
  events: number
}

interface MMDTouchTarget {
  region: NaturalTouchRegion
  center: Vector3
  boneIndex: number
  fromCollider: boolean
}

const clampUnit = (value: number) => Math.max(-1, Math.min(1, value))

/**
 * Pokes and pets on one loaded MMD model.
 *
 * Pointer rays hit the model's rigid bodies as analytic shapes posed from bone matrices,
 * so touch never reads the physics world. A model without usable rigid bodies falls back
 * to a skinned mesh raycast and the hit face's heaviest bone. On the desktop stage the drawn
 * shoe decides a press at its outline ({@link MMDTouch.pressTarget}). Each call returns the touches it
 * classified as reports for the character mind, a poke with its region-relative point (X right,
 * Y down). The scene hands Natural the mind's reaction and {@link MMDTouch.petHand}, so the
 * response is the pre-physics head and body motion that physics then carries into hair and cloth.
 */
export class MMDTouch {
  readonly gestures: NaturalTouchGestures
  readonly colliders: MMDTouchCollider[]
  private readonly roots: MMDTouchRegionRoots
  private readonly headBoneIndex: number
  private readonly headCollider: MMDTouchCollider | undefined
  /** Built on the first stage press; the classic window never needs it. */
  private shoes: MMDShoeSurface | undefined
  private readonly raycaster = new Raycaster()
  private readonly pointerNdc = new Vector2()
  private readonly scratch = new Vector3()
  private pet: { x: number, y: number } | null = null
  private pressCenter: { x: number, y: number } | null = null
  private lastRegion: NaturalTouchRegion | null = null
  private hitBody = false
  private events = 0
  private headWidth = 1

  constructor(
    private readonly mesh: SkinnedMesh,
    private readonly source: MMDTouchSource & { bones: readonly SoleReservePmxBone[] },
    private readonly rig: Pick<MMDRigProfile, 'bones' | 'legIk' | 'toeIk'>,
    options: { requireHold?: boolean } = {},
  ) {
    this.gestures = new NaturalTouchGestures(options)
    this.roots = mmdTouchRegionRoots(rig)
    this.colliders = buildMMDTouchColliders(source, mesh.skeleton.boneInverses, mesh.bindMatrix, this.roots)
    this.headBoneIndex = rig.bones.head ? mesh.skeleton.bones.findIndex(bone => bone.name === rig.bones.head) : -1
    this.headCollider = this.colliders.find(collider => collider.boneIndex === this.headBoneIndex)
  }

  /**
   * `calibration` is the desktop stage camera's: three casts a perspective ray from the camera's type, so the stage, which
   * draws orthographically, casts the ray it draws at the pointer instead.
   */
  pointer(event: MMDTouchPointer, camera: Camera, viewport: PlacementRect, calibration?: CameraCalibration): TouchReport[] {
    if (event.type === 'pointerleave' || event.type === 'pointercancel')
      return this.handle(this.gestures.cancelled(event.timeStamp))
    const sample = this.sample(event, camera, viewport, calibration)
    if (!sample)
      return []
    if (event.type === 'pointerdown')
      return event.button === 0 ? this.handle(this.gestures.pressed(sample)) : []
    if (event.type === 'pointerup')
      return event.button === 0 ? this.handle(this.gestures.released(sample)) : []
    const events = this.handle(this.gestures.moved(sample))
    this.pet = this.gestures.petting && sample.head ? { x: clampUnit(sample.head.x * 2), y: clampUnit(sample.head.y * 2) } : null
    return events
  }

  /** Commits held pokes and ends resting pets; call once per frame while either is pending. */
  update(timeMs: number): TouchReport[] {
    return this.gestures.petting || this.gestures.pressPending ? this.handle(this.gestures.update(timeMs)) : []
  }

  reset(timeMs: number): TouchReport[] {
    const events = this.handle(this.gestures.reset(timeMs))
    this.pet = null
    return events
  }

  get petHand() {
    return this.pet
  }

  /** The head collider centre (or the head bone without one) in canvas client pixels. */
  headScreenPoint(camera: Camera, viewport: PlacementRect): { x: number, y: number } | null {
    const bone = this.mesh.skeleton.bones[this.headBoneIndex]
    if (!bone)
      return null
    const world = this.headCollider
      ? mmdTouchColliderCenter(this.headCollider, bone.matrixWorld, this.scratch)
      : bone.getWorldPosition(this.scratch)
    return this.project(world, camera, viewport)
  }

  diagnostics(camera: Camera | undefined, viewport: PlacementRect | undefined): MMDTouchDiagnostics {
    return {
      lastRegion: this.lastRegion,
      hitBody: this.hitBody,
      petActive: this.gestures.petting,
      headScreenPoint: camera && viewport ? this.headScreenPoint(camera, viewport) : null,
      events: this.events,
    }
  }

  private handle(events: NaturalTouchGesture[]): TouchReport[] {
    return events.map((event) => {
      this.events++
      if (event.kind === 'poke') {
        const center = this.pressCenter ?? { x: event.x, y: event.y }
        const unit = event.region === 'head' ? 0.5 : 1
        const span = this.headWidth * unit
        return { gesture: 'poke', region: event.region, point: { x: clampUnit((event.x - center.x) / span), y: clampUnit((event.y - center.y) / span) } }
      }
      if (event.kind === 'pet-start')
        return { gesture: 'pet-start', region: 'head' }
      this.pet = null
      return event.kind === 'pet-end' ? { gesture: 'pet-end', region: 'head', durationMs: event.durationMs } : { gesture: 'pet-cancel', region: 'head' }
    })
  }

  private sample(event: MMDTouchPointer, camera: Camera, viewport: PlacementRect, calibration: CameraCalibration | undefined): NaturalTouchSample | null {
    if (viewport.width <= 0 || viewport.height <= 0)
      return null
    const head = projectMMDHead(this.mesh, camera, viewport)
    const headPoint = this.headScreenPoint(camera, viewport)
    this.headWidth = head?.width ?? viewport.height / 8
    this.pointerNdc.set(
      (event.clientX - viewport.x) / viewport.width * 2 - 1,
      1 - (event.clientY - viewport.y) / viewport.height * 2,
    )
    if (calibration) {
      const { origin, direction } = stageRayAt(calibration, { x: event.clientX - viewport.x, y: event.clientY - viewport.y })
      this.raycaster.ray.origin.set(origin.x, origin.y, origin.z)
      this.raycaster.ray.direction.set(direction.x, direction.y, direction.z)
    }
    else {
      this.raycaster.setFromCamera(this.pointerNdc, camera)
    }
    // Only a press uses the body region, so moves and releases skip the drawn surface.
    const hit = calibration && event.type === 'pointerdown' && event.button === 0 ? this.pressTarget(calibration) : this.hit()
    this.lastRegion = hit?.region ?? null
    this.hitBody = hit?.fromCollider ?? false
    if (event.type === 'pointerdown') {
      this.pressCenter = hit?.region === 'head'
        ? headPoint
        : hit ? this.project(hit.center, camera, viewport) : null
    }
    return {
      timeMs: event.timeStamp,
      x: event.clientX,
      y: event.clientY,
      region: hit?.region ?? null,
      scale: this.headWidth,
      head: headPoint ? { x: (event.clientX - headPoint.x) / this.headWidth, y: (event.clientY - headPoint.y) / this.headWidth, halfHeight: 0.5 } : undefined,
    }
  }

  /**
   * What a press on the desktop stage lands on. The author's bodies neither cover the drawn shoe nor stop at its outline,
   * so near a posed shoe the drawn surface decides: the shoe is body, and empty space is nothing when the nearest body
   * is a foot's or a lower leg's. Every other press keeps the answer of {@link MMDTouch.hit}.
   */
  private pressTarget(calibration: CameraCalibration): MMDTouchTarget | null {
    const hit = this.hit()
    this.shoes ??= new MMDShoeSurface(this.mesh, this.rig, this.source.bones)
    const onFootCollider = hit?.fromCollider && this.shoes.isFootBone(hit.boneIndex)
    if (!onFootCollider && !this.shoes.passesShoe(this.raycaster, calibration.unitsPerDip))
      return hit
    const drawn = this.shoes.drawnAt(this.raycaster)
    if (!drawn)
      return hit && this.shoes.isLowerLegBone(hit.boneIndex) ? null : hit
    return drawn.shoe && hit?.region !== 'body' ? { region: 'body', center: drawn.point, boneIndex: -1, fromCollider: false } : hit
  }

  private hit(): MMDTouchTarget | null {
    const bones = this.mesh.skeleton.bones
    if (this.colliders.length > 0) {
      const hit = raycastMMDTouchColliders(this.raycaster.ray, this.colliders, index => bones[index]?.matrixWorld)
      if (!hit)
        return null
      return { region: hit.region, center: mmdTouchColliderCenter(hit.collider, bones[hit.collider.boneIndex].matrixWorld, new Vector3()), boneIndex: hit.collider.boneIndex, fromCollider: true }
    }
    const face = this.raycaster.intersectObject(this.mesh, false)[0]
    if (!face?.face)
      return null
    const bone = this.heaviestBone([face.face.a, face.face.b, face.face.c])
    const region = bone < 0 ? null : mmdTouchRegionOf(bone, this.source.bones, this.roots)
    return region ? { region, center: face.point, boneIndex: bone, fromCollider: false } : null
  }

  private heaviestBone(vertices: number[]): number {
    const indices = this.mesh.geometry.getAttribute('skinIndex')
    const weights = this.mesh.geometry.getAttribute('skinWeight')
    if (!indices || !weights)
      return -1
    const totals = new Map<number, number>()
    for (const vertex of vertices) {
      for (let slot = 0; slot < 4; slot++) {
        const bone = indices.getComponent(vertex, slot)
        totals.set(bone, (totals.get(bone) ?? 0) + weights.getComponent(vertex, slot))
      }
    }
    let best = -1
    let bestWeight = 0
    for (const [bone, weight] of totals) {
      if (weight > bestWeight) {
        best = bone
        bestWeight = weight
      }
    }
    return best
  }

  private project(world: Vector3, camera: Camera, viewport: PlacementRect) {
    const ndc = this.scratch.copy(world).project(camera)
    return { x: viewport.x + (ndc.x + 1) * viewport.width / 2, y: viewport.y + (1 - ndc.y) * viewport.height / 2 }
  }
}
