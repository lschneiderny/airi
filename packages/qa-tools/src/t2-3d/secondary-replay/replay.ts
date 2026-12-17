import type { MMD } from '@moeru/three-mmd'
import type { MMDTransitionPhysics } from '@proj-airi/stage-ui-mmd/composables/mmd/frame-pipeline'
import type { MMDSecondaryPhysics } from '@proj-airi/stage-ui-mmd/composables/mmd/secondary'
import type { SkinnedMesh } from 'three'

import type { PoseRecording } from '../pose-recording'
import type { ReplayEvent, ReplayPlan } from './plan'

import { createHash } from 'node:crypto'

import { MMDFramePipeline } from '@proj-airi/stage-ui-mmd/composables/mmd/frame-pipeline'
import { readMMDSecondaryRig } from '@proj-airi/stage-ui-mmd/composables/mmd/secondary'
import { AnimationClip, AnimationMixer, Euler, LoopRepeat, Matrix4, Quaternion, Vector3 } from 'three'

import { loadHeadlessMMD } from '../runner/loader'
import { carryStep, LEAD_SECONDS } from './plan'
import { RecordingSampler } from './sample'

/** What the physics service read on one update: the mesh's own place and every collider and anchor bone's world transform. */
export interface ReplayInputs {
  /** The mesh's world position. */
  readonly root: readonly [number, number, number]
  /** Per collider bone of `ReplayResult.colliderBones`: world position (3) and rotation (4). */
  readonly colliders: number[]
  /** Per anchor bone of `ReplayResult.anchorBones`: world position (3) and rotation (4). */
  readonly anchors: number[]
}

/** The update sequence of one replay, one value per update. */
export interface ReplayUpdates {
  /** Elapsed time since the first update, seconds. */
  readonly wall: number[]
  /** The frame interval handed to the pipeline. */
  readonly interval: number[]
  /** How far the pose's recording clock advanced on this update before any jump: the pipeline's delta, or the direct stall's. */
  readonly advance: number[]
  /** Recording times of the pose and of the mesh's own transform. */
  readonly pose: number[]
  readonly root: number[]
  /** The teleport offset along the ground line, model units. */
  readonly offsetX: number[]
  readonly event: (ReplayEvent['kind'] | null)[]
  /** The delta the physics service received, seconds; null when the pipeline did not call it. */
  readonly delta: (number | null)[]
  /** Whether the service reset on this update, before its step. */
  readonly reset: boolean[]
  /** Whether the service relocated rigidly on this update, before its step. */
  readonly relocated: boolean[]
  /** Substeps the service took, from its own count. */
  readonly substeps: number[]
  /**
   * The solver's owed time after the update and whether the update hit the substep cap, as the solver's carry rule
   * expects them from the deltas received and the resets seen. The solver does not expose its carry: the expectation
   * holds while the observed substeps match it, and `carryBreak` names the first update where they do not.
   */
  readonly carry: number[]
  readonly capped: boolean[]
  /** The largest distance of a simulated point from its drawn place relative to its anchor, in bind heights. */
  readonly deflection: number[]
  /** The largest speed of a simulated point relative to its anchor since the update before, bind heights per second. */
  readonly speed: number[]
}

export interface ReplayResult {
  readonly plan: ReplayPlan
  readonly updates: ReplayUpdates
  /** The mesh's height in its bind pose, model units: the unit of every distance the replay reports. */
  readonly bindHeight: number
  /** Per simulated point (the end of a simulated bone), that bone's name. */
  readonly points: readonly string[]
  readonly colliderBones: readonly string[]
  readonly anchorBones: readonly string[]
  /**
   * The observed updates, from `LEAD_SECONDS` before the first common sample to the end. `positions`: the
   * anchor-relative position of every simulated point, model units, `points.length * 3` values per update. `rotations`:
   * the local rotation of every bone of `simulatedBones` after the update, 4 values each. With the recording at each
   * update's `pose`, `root` and `offsetX`, they give back the final skeleton of every observed update.
   */
  readonly window: { readonly first: number, readonly positions: Float32Array, readonly rotations: Float32Array }
  /** The service's inputs on the stall's first endpoint, on the event's update and where the recovery clock starts. */
  readonly inputs: { readonly before: ReplayInputs | null, readonly event: ReplayInputs, readonly zero: ReplayInputs, readonly reset: ReplayInputs | null }
  /** SHA-256 of the update sequence and every simulated bone's local rotation after every update, for determinism. */
  readonly digest: string
  /** The first update whose observed substeps differ from the carry rule's expectation, or null. */
  readonly carryBreak: number | null
  /** Every update's simulated bone rotations, only when asked for. */
  readonly rotations: Float64Array | null
  /** Indices into `boneNames` of the bones whose rotations the window and `rotations` hold. */
  readonly simulatedBones: readonly number[]
  readonly boneNames: readonly string[]
  readonly assetSha256: string
}

/**
 * Stands in the physics slot in front of the secondary service. It forwards every call unchanged, including the
 * transition contract the pipeline reads, and records what the pipeline asked: the delta each update received, each
 * reset and relocation, and, on the updates the replay watches, the transforms the service reads. A direct stall
 * replaces the pipeline's delta for one update.
 */
class ServiceProbe implements MMDTransitionPhysics {
  readonly affectsIK: boolean
  readonly boundsOwnSteps: true
  delta: number | null = null
  resetSeen = false
  relocatedSeen = false
  /** A delta to deliver instead of the pipeline's on the next update. */
  override: number | null = null
  watch = false
  seen: ReplayInputs | null = null
  seenAtReset: ReplayInputs | null = null

  constructor(private readonly service: MMDSecondaryPhysics, private readonly read: () => ReplayInputs) {
    this.affectsIK = service.affectsIK ?? false
    this.boundsOwnSteps = service.boundsOwnSteps
  }

  relocate(transform: Matrix4): void {
    this.relocatedSeen = true
    this.service.relocate(transform)
  }

  createHelper<T>(): T {
    return this.service.createHelper<T>()
  }

  setGravity(gravity: Vector3): void {
    this.service.setGravity?.(gravity)
  }

  update(delta: number): void {
    const used = this.override ?? delta
    this.override = null
    this.delta = used
    if (this.watch)
      this.seen = this.read()
    this.service.update(used)
  }

  reset(): void {
    this.resetSeen = true
    if (this.watch)
      this.seenAtReset = this.read()
    this.service.reset()
  }
}

/** The recording holds the solved grants and IK, so a replay runs neither; physics stays on. */
const REPLAY_UPDATE_OPTIONS = { grant: false, ik: false, physics: true } as const

/** The model's height in its bind pose: the extent of its vertices along the up axis. */
function bindHeight(mmd: MMD): number {
  const { geometry } = mmd.mesh
  geometry.computeBoundingBox()
  const box = geometry.boundingBox
  if (!box)
    throw new Error('the mesh has no vertices to measure')
  return box.max.y - box.min.y
}

export interface ReplayOptions {
  readonly model: string
  readonly recording: PoseRecording
  readonly plan: ReplayPlan
  /** Recorded frames that begin with a step. */
  readonly steps?: readonly number[]
  /** Also returns every update's simulated bone rotations. */
  readonly keepRotations?: boolean
  /**
   * Called after every update with the posed mesh, after-physics bones included, and the update's frame interval. It
   * must only read: the replay's digest covers what the solver wrote, so an observer that writes shows as another digest.
   */
  readonly observe?: (update: number, mesh: SkinnedMesh, interval: number) => void
}

/**
 * Replays a pose recording at the plan's rate through the app's frame pipeline and the secondary solver's physics
 * service, on a freshly loaded copy of the model. One pose stage sets the recording's pose at the replay's own clock,
 * which advances by the delta the pipeline hands its stages, as clip playback does; grants and IK stay off, because the
 * recording holds their result. The pipeline then caps and delivers its physics delta and runs any reset or relocation,
 * exactly as in the app. A seek or cut asks the pipeline for a reset; an announced teleport asks it for a rigid
 * relocation by the root's move, through the call the scene's teleport makes; a wrap plays a trackless looping action on
 * the mixer, so the pipeline resets on the mixer's own loop event.
 */
export async function replayRecording(options: ReplayOptions): Promise<ReplayResult> {
  const { recording, plan } = options
  const loaded = await loadHeadlessMMD(options.model, 'secondary')
  const { mmd } = loaded
  const service = loaded.secondary
  if (!service)
    throw new Error('the loader installed no secondary physics service')
  if (loaded.assetSha256 !== recording.header.rig.assetSha256)
    throw new Error(`the model ${loaded.assetSha256} is not the recording's ${recording.header.rig.assetSha256}`)
  const mixer = new AnimationMixer(mmd.mesh)
  let pipeline: MMDFramePipeline | null = null
  try {
    const { mesh } = mmd
    const { bones } = mesh.skeleton
    const tables = readMMDSecondaryRig(mmd.pmx)
    const height = bindHeight(mmd)
    const unique = (list: Iterable<number>) => [...new Set(list)].sort((a, b) => a - b)
    const colliderBones = unique(Array.from(tables.colliderBody, body => mmd.pmx.rigidBodies[body].boneIndex))
    const anchorBones = unique(Array.from(tables.particleAnchor).filter(bone => bone >= 0))
    const simulatedBones = unique([...tables.segmentBone, ...tables.drawnBones])
    const { segments } = tables.rig
    const segmentCount = segments.count
    // Each segment's end, in its bone's frame: where the skeleton shows the simulated particle the segment ends in.
    const tip = Array.from(tables.segmentBone, (bone, s) => new Vector3().fromArray(tables.restPosition, segments.to[s] * 3).applyMatrix4(new Matrix4().copy(mesh.skeleton.boneInverses[bone]).multiply(mesh.bindMatrix)))
    const anchorOf = Array.from(tables.segmentBone, (_bone, s) => tables.particleAnchor[segments.from[s]])

    const point = new Vector3()
    const anchorSlots = [...new Set(anchorOf)]
    const slotOf = Int32Array.from(anchorOf, bone => anchorSlots.indexOf(bone))
    const inverses = anchorSlots.map(() => new Matrix4())
    const relative = new Float64Array(segmentCount * 3)
    const previous = new Float64Array(segmentCount * 3)
    // The pipeline's last stage leaves world matrices current only up to physics; after-physics bones change them again.
    const readRelative = () => {
      mesh.updateMatrixWorld(true)
      anchorSlots.forEach((bone, slot) => inverses[slot].copy(bone >= 0 ? bones[bone].matrixWorld : mesh.matrixWorld).invert())
      for (let s = 0; s < segmentCount; s++)
        point.copy(tip[s]).applyMatrix4(bones[tables.segmentBone[s]].matrixWorld).applyMatrix4(inverses[slotOf[s]]).toArray(relative, s * 3)
    }
    // The drawn shape relative to each anchor, from the bind pose.
    mesh.skeleton.pose()
    readRelative()
    const drawn = relative.slice()

    const position = new Vector3()
    const rotation = mesh.quaternion.clone()
    const scale = new Vector3()
    const transforms = (list: readonly number[]) => list.flatMap((bone) => {
      bones[bone].matrixWorld.decompose(position, rotation, scale)
      return [position.x, position.y, position.z, rotation.x, rotation.y, rotation.z, rotation.w]
    })
    const readInputs = (): ReplayInputs => {
      mesh.updateMatrixWorld(true)
      return { root: [mesh.position.x, mesh.position.y, mesh.position.z], colliders: transforms(colliderBones), anchors: transforms(anchorBones) }
    }
    const probe = new ServiceProbe(service, readInputs)
    // NOTICE:
    // The probe replaces the installed service in the physics slot, because `MMD.setPhysics` refuses a second service.
    // Root cause: `@moeru/three-mmd` 0.2.0-beta.3 throws "Physics has already been installed" in `setPhysics`.
    // Source: node_modules/@moeru/three-mmd/dist/index.js, `setPhysics`.
    // Removal condition: the loader takes a service wrapper, or the service records its own deltas.
    mmd.physics = probe

    const sampler = new RecordingSampler(recording, options.steps ?? [])
    const state = { first: true, pose: 0, root: 0, offsetX: 0, event: null as ReplayEvent | null, interval: 0, advance: 0 }
    pipeline = new MMDFramePipeline({
      mmd,
      mixer,
      poseStages: [{ id: 'replay', run: ({ dt }) => {
        const { event } = state
        // The first update shows recording time 0; the direct stall advances by its whole interval, past the pipeline's cap.
        state.advance = state.first ? 0 : event?.kind === 'stall-direct' ? state.interval : dt
        state.first = false
        state.pose += state.advance
        state.root += state.advance
        if (event?.kind === 'jump') {
          state.pose = event.pose
          state.root = event.root
        }
        if (event?.kind === 'teleport')
          state.offsetX += height
        sampler.apply(mesh, state.pose, state.root, state.offsetX)
      } }],
      surfaceStages: [{ id: 'replay-after-physics', run: () => sampler.applyAfterPhysics(mesh, state.pose) }],
    })
    Object.assign(pipeline.options, REPLAY_UPDATE_OPTIONS)
    const wrapEvent = plan.updates.findIndex(update => update.event?.kind === 'jump' && update.event.reason === 'wrap')
    if (wrapEvent >= 0) {
      // The mixer's time after update k is the sum of the pipeline's deltas to it; the loop ends halfway into the event's update.
      const duration = plan.updates[wrapEvent].wall + plan.updates[wrapEvent].interval / 2
      // Two repetitions: one wrap, then the action finishes.
      mixer.clipAction(new AnimationClip('replay-wrap', duration, [])).setLoop(LoopRepeat, 2).play()
    }

    const count = plan.updates.length
    const updates: ReplayUpdates = { wall: [], interval: [], advance: [], pose: [], root: [], offsetX: [], event: [], delta: [], reset: [], relocated: [], substeps: [], carry: [], capped: [], deflection: [], speed: [] }
    const zeroWall = plan.updates[plan.zeroUpdate].wall
    const first = plan.updates.findIndex(update => update.wall >= Math.min(plan.leadWall, zeroWall) - LEAD_SECONDS - 1e-9)
    const window = new Float32Array((count - first) * segmentCount * 3)
    const hash = createHash('sha256')
    const local = new Float64Array(simulatedBones.length * 4)
    const rotations = options.keepRotations ? new Float64Array(count * local.length) : null
    const windowRotations = new Float32Array((count - first) * local.length)
    const inputs: { before: ReplayInputs | null, event: ReplayInputs | null, zero: ReplayInputs | null, reset: ReplayInputs | null } = { before: null, event: null, zero: null, reset: null }
    let carry = 0
    let carryBreak: number | null = null
    let substepsSoFar = 0
    for (let k = 0; k < count; k++) {
      const planned = plan.updates[k]
      const event = planned.event
      state.event = event
      state.interval = planned.interval
      probe.delta = null
      probe.resetSeen = false
      probe.relocatedSeen = false
      probe.override = event?.kind === 'stall-direct' ? planned.interval : null
      probe.watch = k === plan.eventUpdate || k === plan.zeroUpdate || k === plan.before?.update
      probe.seen = null
      probe.seenAtReset = null
      if (event?.kind === 'jump' && event.reason !== 'wrap')
        pipeline.requestPhysicsReset()
      // The pose stage moves the mesh one bind height along x on this update; the scene's teleport asks the same way.
      if (event?.kind === 'teleport' && event.announced)
        pipeline.requestPhysicsRelocation(new Matrix4().makeTranslation(height, 0, 0))
      pipeline.step(planned.interval)
      const stats = service.stats()
      const substeps = stats.substeps - substepsSoFar
      substepsSoFar = stats.substeps
      // The solver's own first step resets it, as a reset does.
      const counted = probe.delta === null ? { substeps: 0, capped: false, carry } : carryStep(probe.resetSeen || k === 0 ? 0 : carry, probe.delta)
      if (counted.substeps !== substeps)
        carryBreak ??= k
      carry = counted.carry
      if (k === plan.before?.update)
        inputs.before = probe.seen
      if (k === plan.eventUpdate) {
        inputs.event = probe.seen
        inputs.reset = probe.seenAtReset
      }
      if (k === plan.zeroUpdate)
        inputs.zero = probe.seen
      readRelative()
      let deflection = 0
      let speed = 0
      for (let s = 0; s < segmentCount; s++) {
        const i = s * 3
        deflection = Math.max(deflection, Math.hypot(relative[i] - drawn[i], relative[i + 1] - drawn[i + 1], relative[i + 2] - drawn[i + 2]))
        if (k > 0)
          speed = Math.max(speed, Math.hypot(relative[i] - previous[i], relative[i + 1] - previous[i + 1], relative[i + 2] - previous[i + 2]))
      }
      const gap = k > 0 ? planned.wall - plan.updates[k - 1].wall : planned.interval
      previous.set(relative)
      if (k >= first)
        window.set(relative, (k - first) * segmentCount * 3)
      updates.wall.push(planned.wall)
      updates.interval.push(planned.interval)
      updates.advance.push(state.advance)
      updates.pose.push(state.pose)
      updates.root.push(state.root)
      updates.offsetX.push(state.offsetX)
      updates.event.push(event?.kind ?? null)
      updates.delta.push(probe.delta)
      updates.reset.push(probe.resetSeen)
      updates.relocated.push(probe.relocatedSeen)
      updates.substeps.push(substeps)
      updates.carry.push(carry)
      updates.capped.push(counted.capped)
      updates.deflection.push(deflection / height)
      updates.speed.push(speed / height / gap)
      simulatedBones.forEach((bone, i) => bones[bone].quaternion.toArray(local, i * 4))
      rotations?.set(local, k * local.length)
      if (k >= first)
        windowRotations.set(local, (k - first) * local.length)
      hash.update(new Float64Array([planned.wall, planned.interval, state.advance, state.pose, state.root, state.offsetX, probe.delta ?? -1, probe.resetSeen ? 1 : 0, substeps]))
      hash.update(local)
      options.observe?.(k, mesh, planned.interval)
    }
    if (!inputs.event || !inputs.zero)
      throw new Error('the service was not called on the event or the recovery update')
    const names = (list: readonly number[]) => list.map(bone => bones[bone].name)
    return {
      plan,
      updates,
      bindHeight: height,
      points: names(Array.from(tables.segmentBone)),
      colliderBones: names(colliderBones),
      anchorBones: names(anchorBones),
      window: { first, positions: window, rotations: windowRotations },
      inputs: { before: inputs.before, event: inputs.event, zero: inputs.zero, reset: inputs.reset },
      digest: hash.digest('hex'),
      carryBreak,
      rotations,
      simulatedBones,
      boneNames: bones.map(bone => bone.name),
      assetSha256: loaded.assetSha256,
    }
  }
  finally {
    pipeline?.dispose()
    mixer.stopAllAction()
    mixer.uncacheRoot(mmd.mesh)
    loaded.dispose()
  }
}

/**
 * Works out the service's inputs at any recording time on its own copy of the model, by the same sampler and
 * independently of a replay's clock: the destination a replay should have read, and the input path between updates.
 */
export class ReplayInputReference {
  /** Points the solver interpolates linearly between updates, each fixed in a bone's frame (-1: the mesh's): every particle's base, carried by its anchor, and each sphere's centre and capsule's ends. */
  private readonly solverPoints: { readonly bone: number, readonly local: Vector3 }[]
  /** Box colliders, whose centre the solver interpolates linearly and whose orientation along the shortest arc: each box's frame in its bone's and its half axes. */
  private readonly solverBoxes: { readonly bone: number, readonly offset: Matrix4, readonly axes: readonly Vector3[] }[] = []

  private constructor(private readonly loaded: Awaited<ReturnType<typeof loadHeadlessMMD>>, private readonly sampler: RecordingSampler, private readonly colliders: number[], private readonly anchors: number[]) {
    const { mmd } = loaded
    const { mesh, pmx } = mmd
    const tables = readMMDSecondaryRig(pmx)
    // Bone space of a model-space point, as the service computes it.
    const inBone = (bone: number) => bone < 0 ? new Matrix4() : new Matrix4().copy(mesh.skeleton.boneInverses[bone]).multiply(mesh.bindMatrix)
    this.solverPoints = Array.from(tables.particleAnchor, (bone, i) => ({ bone, local: new Vector3().fromArray(tables.restPosition, i * 3).applyMatrix4(inBone(bone)) }))
    for (const index of tables.colliderBody) {
      const body = pmx.rigidBodies[index]
      const [x, y, z] = body.shapeRotation
      const offset = inBone(body.boneIndex).multiply(new Matrix4().compose(new Vector3(...body.shapePosition), new Quaternion().setFromEuler(new Euler(x, y, z, 'YXZ')), new Vector3(1, 1, 1)))
      const [sx, sy, sz] = body.shapeSize
      // PMX shapes: 0 sphere, 1 box, 2 capsule. A capsule's axis is its local y; its ends are what the solver reads.
      if (body.shapeType === 1) {
        this.solverBoxes.push({ bone: body.boneIndex, offset, axes: [new Vector3(sx, 0, 0), new Vector3(0, sy, 0), new Vector3(0, 0, sz)] })
      }
      else {
        for (const end of body.shapeType === 2 ? [new Vector3(0, sy / 2, 0), new Vector3(0, -sy / 2, 0)] : [new Vector3()])
          this.solverPoints.push({ bone: body.boneIndex, local: end.applyMatrix4(offset) })
      }
    }
  }

  static async load(model: string, recording: PoseRecording, steps: readonly number[], bones: { colliders: readonly string[], anchors: readonly string[] }): Promise<ReplayInputReference> {
    const loaded = await loadHeadlessMMD(model, 'secondary')
    const index = new Map(loaded.mmd.mesh.skeleton.bones.map((bone, i) => [bone.name, i]))
    const find = (name: string) => {
      const bone = index.get(name)
      if (bone === undefined) {
        loaded.dispose()
        throw new Error(`the model has no bone ${name}`)
      }
      return bone
    }
    return new ReplayInputReference(loaded, new RecordingSampler(recording, steps), bones.colliders.map(find), bones.anchors.map(find))
  }

  inputsAt(pose: number, root: number, offsetX = 0): ReplayInputs {
    const { mesh } = this.loaded.mmd
    const position = new Vector3()
    const rotation = mesh.quaternion.clone()
    const scale = new Vector3()
    const transforms = (list: readonly number[]) => list.flatMap((bone) => {
      mesh.skeleton.bones[bone].matrixWorld.decompose(position, rotation, scale)
      return [position.x, position.y, position.z, rotation.x, rotation.y, rotation.z, rotation.w]
    })
    const { mmd } = this.loaded
    mmd.beforeUpdate()
    mesh.skeleton.pose()
    this.sampler.apply(mesh, pose, root, offsetX)
    // The pipeline's own pre-physics pass, as a replay runs it: grants and IK off, axis limits applied.
    mmd.beforePhysics(REPLAY_UPDATE_OPTIONS)
    return { root: [mesh.position.x, mesh.position.y, mesh.position.z], colliders: transforms(this.colliders), anchors: transforms(this.anchors) }
  }

  /** The solver's inputs at recording time `t`, in world space: its linear points, and each box's centre, rotation and scale. */
  private solverInputsAt(t: number): { points: number[], boxes: { centre: Vector3, rotation: Quaternion, scale: Vector3 }[] } {
    this.inputsAt(t, t)
    const { mesh } = this.loaded.mmd
    const world = (bone: number) => bone < 0 ? mesh.matrixWorld : mesh.skeleton.bones[bone].matrixWorld
    const point = new Vector3()
    const points = this.solverPoints.flatMap(({ bone, local }) => point.copy(local).applyMatrix4(world(bone)).toArray())
    const boxes = this.solverBoxes.map(({ bone, offset }) => {
      const frame = { centre: new Vector3(), rotation: new Quaternion(), scale: new Vector3() }
      new Matrix4().multiplyMatrices(world(bone), offset).decompose(frame.centre, frame.rotation, frame.scale)
      return frame
    })
    return { points, boxes }
  }

  /**
   * How far the input path a `fine` replay sees between updates lies from the path a `coarse` replay's solver
   * interpolates between its updates, from recording time `from` to `to` without events: the largest and the mean
   * distance, model units, over every particle base, sphere centre and capsule end (interpolated linearly), and each
   * box's centre and axis ends (its centre linearly, its orientation along the shortest arc). It is an input
   * diagnostic: it shows how much sampling alone changes what the solver reads between rates, and gives no bound on how
   * the solver responds.
   */
  pathGap(from: number, to: number, coarse: number, fine: number): { largest: number, mean: number } {
    let largest = 0
    let sum = 0
    let count = 0
    const add = (d: number) => {
      largest = Math.max(largest, d)
      sum += d
      count++
    }
    const at = new Map<number, ReturnType<ReplayInputReference['solverInputsAt']>>()
    const chordEnd = (k: number) => {
      let value = at.get(k)
      if (!value) {
        value = this.solverInputsAt(k / coarse)
        at.set(k, value)
      }
      return value
    }
    const centre = new Vector3()
    const rotation = new Quaternion()
    const expected = new Vector3()
    const actualEnd = new Vector3()
    for (let j = Math.ceil(from * fine - 1e-9); j <= Math.floor(to * fine + 1e-9); j++) {
      const t = j / fine
      const k = Math.floor(t * coarse + 1e-9)
      const share = t * coarse - k
      if (share < 1e-9)
        continue
      const a = chordEnd(k)
      const b = chordEnd(k + 1)
      const actual = this.solverInputsAt(t)
      for (let i = 0; i < actual.points.length; i += 3)
        add(Math.hypot(...[0, 1, 2].map(n => actual.points[i + n] - (a.points[i + n] + (b.points[i + n] - a.points[i + n]) * share))))
      this.solverBoxes.forEach(({ axes }, n) => {
        const box = actual.boxes[n]
        centre.lerpVectors(a.boxes[n].centre, b.boxes[n].centre, share)
        rotation.slerpQuaternions(a.boxes[n].rotation, b.boxes[n].rotation, share)
        add(box.centre.distanceTo(centre))
        for (const axis of axes) {
          expected.copy(axis).multiply(box.scale).applyQuaternion(rotation).add(centre)
          actualEnd.copy(axis).multiply(box.scale).applyQuaternion(box.rotation).add(box.centre)
          add(actualEnd.distanceTo(expected))
        }
      })
    }
    return { largest, mean: count ? sum / count : 0 }
  }

  dispose(): void {
    this.loaded.dispose()
  }
}
