import type { MMD, PhysicsService } from '@moeru/three-mmd'
import type { MMDSecondaryPhysics } from '@proj-airi/stage-ui-mmd/composables/mmd/secondary'

import type { PoseRecording } from '../pose-recording'
import type { ReplayEvent, ReplayPlan } from './plan'

import { createHash } from 'node:crypto'

import { MMDFramePipeline } from '@proj-airi/stage-ui-mmd/composables/mmd/frame-pipeline'
import { readMMDSecondaryRig } from '@proj-airi/stage-ui-mmd/composables/mmd/secondary'
import { AnimationClip, AnimationMixer, LoopRepeat, Matrix4, Vector3 } from 'three'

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
  /** Substeps the service took, from its own count. */
  readonly substeps: number[]
  /** The solver's owed time after the update and whether the update hit the substep cap, counted as the solver counts them. */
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
   * Anchor-relative positions of every simulated point, model units, on each update from `LEAD_SECONDS` before the
   * recovery clock starts: update `first + i` holds `points.length * 3` values from `i * points.length * 3`.
   */
  readonly window: { readonly first: number, readonly positions: Float32Array }
  /** The service's inputs on the stall's first endpoint, on the event's update and where the recovery clock starts. */
  readonly inputs: { readonly before: ReplayInputs | null, readonly event: ReplayInputs, readonly zero: ReplayInputs, readonly reset: ReplayInputs | null }
  /** SHA-256 of the update sequence and every simulated bone's local rotation after every update, for determinism. */
  readonly digest: string
  /** Every update's simulated bone rotations, only when asked for. */
  readonly rotations: Float64Array | null
  readonly simulatedBones: readonly number[]
  readonly assetSha256: string
}

/**
 * Stands in the physics slot in front of the secondary service. It forwards every call unchanged and records what the
 * pipeline asked: the delta each update received, each reset, and, on the updates the replay watches, the transforms the
 * service reads. A direct stall replaces the pipeline's delta for one update.
 */
class ServiceProbe implements PhysicsService {
  readonly affectsIK: boolean
  delta: number | null = null
  resetSeen = false
  /** A delta to deliver instead of the pipeline's on the next update. */
  override: number | null = null
  watch = false
  seen: ReplayInputs | null = null
  seenAtReset: ReplayInputs | null = null

  constructor(private readonly service: MMDSecondaryPhysics, private readonly read: () => ReplayInputs) {
    this.affectsIK = service.affectsIK ?? false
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
}

/**
 * Replays a pose recording at the plan's rate through the app's frame pipeline and the secondary solver's physics
 * service, on a freshly loaded copy of the model. One pose stage sets the recording's pose at the replay's own clock,
 * which advances by the delta the pipeline hands its stages, as clip playback does; grants and IK stay off, because the
 * recording holds their result. The pipeline then caps and delivers its physics delta and runs any reset, exactly as in
 * the app. A seek, cut or teleport asks the pipeline for a reset as the scene does; a wrap plays a trackless looping
 * action on the mixer, so the pipeline resets on the mixer's own loop event.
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
    const updates: ReplayUpdates = { wall: [], interval: [], advance: [], pose: [], root: [], offsetX: [], event: [], delta: [], reset: [], substeps: [], carry: [], capped: [], deflection: [], speed: [] }
    const zeroWall = plan.updates[plan.zeroUpdate].wall
    const first = plan.updates.findIndex(update => update.wall >= zeroWall - LEAD_SECONDS - 1e-9)
    const window = new Float32Array((count - first) * segmentCount * 3)
    const hash = createHash('sha256')
    const local = new Float64Array(simulatedBones.length * 4)
    const rotations = options.keepRotations ? new Float64Array(count * local.length) : null
    const inputs: { before: ReplayInputs | null, event: ReplayInputs | null, zero: ReplayInputs | null, reset: ReplayInputs | null } = { before: null, event: null, zero: null, reset: null }
    let carry = 0
    let substepsSoFar = 0
    for (let k = 0; k < count; k++) {
      const planned = plan.updates[k]
      const event = planned.event
      state.event = event
      state.interval = planned.interval
      probe.delta = null
      probe.resetSeen = false
      probe.override = event?.kind === 'stall-direct' ? planned.interval : null
      probe.watch = k === plan.eventUpdate || k === plan.zeroUpdate || k === plan.before?.update
      probe.seen = null
      probe.seenAtReset = null
      if ((event?.kind === 'jump' && event.reason !== 'wrap') || (event?.kind === 'teleport' && event.reset))
        pipeline.requestPhysicsReset()
      pipeline.step(planned.interval)
      const stats = service.stats()
      const substeps = stats.substeps - substepsSoFar
      substepsSoFar = stats.substeps
      // The solver's own first step resets it, as a reset does.
      const counted = probe.delta === null ? { substeps: 0, capped: false, carry } : carryStep(probe.resetSeen || k === 0 ? 0 : carry, probe.delta)
      if (counted.substeps !== substeps)
        throw new Error(`update ${k}: the service took ${substeps} substeps, the carry count expects ${counted.substeps}`)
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
      updates.substeps.push(substeps)
      updates.carry.push(carry)
      updates.capped.push(counted.capped)
      updates.deflection.push(deflection / height)
      updates.speed.push(speed / height / gap)
      simulatedBones.forEach((bone, i) => bones[bone].quaternion.toArray(local, i * 4))
      rotations?.set(local, k * local.length)
      hash.update(new Float64Array([planned.wall, planned.interval, state.advance, state.pose, state.root, state.offsetX, probe.delta ?? -1, probe.resetSeen ? 1 : 0, substeps]))
      hash.update(local)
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
      window: { first, positions: window },
      inputs: { before: inputs.before, event: inputs.event, zero: inputs.zero, reset: inputs.reset },
      digest: hash.digest('hex'),
      rotations,
      simulatedBones,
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
  private constructor(private readonly loaded: Awaited<ReturnType<typeof loadHeadlessMMD>>, private readonly sampler: RecordingSampler, private readonly colliders: number[], private readonly anchors: number[]) {}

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

  /**
   * How far the input path a `fine` replay sees between updates lies from the straight chords between the updates of a
   * `coarse` replay, which its solver interpolates along, from recording time `from` to `to` without events: the largest
   * and the mean distance of an anchor or collider bone, model units. It measures what sampling alone changes between
   * rates; equal inputs at the common samples do not make the paths between them equal.
   */
  pathGap(from: number, to: number, coarse: number, fine: number): { largest: number, mean: number } {
    let largest = 0
    let sum = 0
    let count = 0
    const at = new Map<number, number[]>()
    const points = (k: number) => {
      let value = at.get(k)
      if (!value) {
        const inputs = this.inputsAt(k / coarse, k / coarse)
        value = [...inputs.colliders, ...inputs.anchors]
        at.set(k, value)
      }
      return value
    }
    for (let j = Math.ceil(from * fine - 1e-9); j <= Math.floor(to * fine + 1e-9); j++) {
      const t = j / fine
      const k = Math.floor(t * coarse + 1e-9)
      const share = t * coarse - k
      if (share < 1e-9)
        continue
      const a = points(k)
      const b = points(k + 1)
      const inputs = this.inputsAt(t, t)
      const actual = [...inputs.colliders, ...inputs.anchors]
      for (let i = 0; i < actual.length; i += 7) {
        const d = Math.hypot(...[0, 1, 2].map(n => actual[i + n] - (a[i + n] + (b[i + n] - a[i + n]) * share)))
        largest = Math.max(largest, d)
        sum += d
        count++
      }
    }
    return { largest, mean: count ? sum / count : 0 }
  }

  dispose(): void {
    this.loaded.dispose()
  }
}
