import type { MMD } from '@moeru/three-mmd'
import type { LibraryRig, LibraryStyle } from '@proj-airi/motion-driver-humanoid/library'
import type { LocomotionFrame } from '@proj-airi/motion-driver-humanoid/locomotion'
import type { MotionTraceChannels } from '@proj-airi/motion-driver-humanoid/motion-trace'
import type { NaturalIdleDrive } from '@proj-airi/motion-driver-natural/idle-activities'
import type { MotionLibrary } from '@proj-airi/motion-library'
import type { ExpressionPerformanceSettings } from '@proj-airi/stage-shared/expression-performance'

import type { MMDAnimationManager } from './animation-manager'
import type { MMDBodyInput, MMDBodyRoot } from './body'
import type { MMDFrameContext, MMDFramePipeline, MMDFrameStage } from './frame-pipeline'
import type { MMDLibraryBody } from './library'
import type { MMDNaturalAdapter, MMDNaturalInput } from './natural/adapter'
import type { MMDRigProfile } from './rig'
import type { MMDHostStageId } from './stage-composition'
import type { MMDHostWorld, MMDStageFrame, MMDStagePerformer } from './stage-performer'

import { errorMessageFrom } from '@moeru/std'
import { buildLibraryRig } from '@proj-airi/motion-driver-humanoid/library'
import { LOCOMOTION_MODE_CODES } from '@proj-airi/motion-driver-humanoid/motion-trace'

import { MMDBody } from './body'
import { MMDBodyPose } from './body/pose'
import { createMMDLibraryBody, readMMDLibraryRest } from './library'
import { createMMDMotionTraceSampler } from './motion-trace'
import { composeMMDStages } from './stage-composition'

export { MMD_POSE_STAGE_IDS, MMD_SURFACE_STAGE_IDS } from './stage-composition'
export type { MMDPoseStageId } from './stage-composition'

type OptionalKeys<T> = { [K in keyof T]-?: T extends Record<K, T[K]> ? never : K }[keyof T]
type RequiredKeys<T> = Exclude<keyof T, OptionalKeys<T>>

/** Every key required; a key that is optional in `T` takes `undefined` explicitly. */
export type Explicit<T> = { readonly [K in RequiredKeys<T>]: T[K] } & { readonly [K in OptionalKeys<T>]: T[K] | undefined }

/** The frame slots around the MMD frame pipeline, in the order `MMDStageAssembly.frame` runs them. */
export const MMD_STAGE_FRAME_ORDER = [
  { id: 'direct', owner: 'assembly', needsDirection: true },
  { id: 'directed', owner: 'host', needsDirection: true },
  { id: 'answer-errands', owner: 'assembly', needsDirection: true },
  { id: 'answered', owner: 'host', needsDirection: true },
  { id: 'before-step', owner: 'host', needsDirection: false },
  { id: 'step', owner: 'assembly', needsDirection: false },
] as const

export type MMDStageFrameSlot = typeof MMD_STAGE_FRAME_ORDER[number]

/** `directorMs: null` is a frame without direction: Classic, or no model key yet. */
export interface MMDStageClock {
  readonly delta: number
  /** Natural's hold clock for `advanceNatural`, in seconds. */
  readonly naturalSeconds: number
  readonly directorMs: number | null
}

/** The frame as the host slots after `direct` see it. */
export interface MMDDirectedFrame extends MMDStageClock {
  readonly directorMs: number
  readonly direction: ReturnType<MMDStagePerformer['direct']>
}

/** One closure per host slot of the order list; a new host slot adds a required key. */
export type MMDStageHostSteps = {
  readonly [S in Extract<MMDStageFrameSlot, { owner: 'host' }> as S['id']]:
  (frame: S['needsDirection'] extends true ? MMDDirectedFrame : MMDStageClock) => void
}

/** The host's frame pipeline. Each host builds its pipeline where it builds it today. */
export interface MMDStageAnimator {
  /** Called once, last in the constructor. Adds the host's own stages and returns the pipeline they run in. */
  readonly bind: (stages: { pose: MMDFrameStage[], surface: MMDFrameStage[] }) => MMDFramePipeline
  /** #649-6. The clip on the upper layer this frame, read in the `step` slot before `update`. */
  readonly layerClip: () => string | null
  /** Advances the host's fades and clips and steps the pipeline once. */
  readonly update: (delta: number) => void
}

/** The director frame without what the assembly supplies: the clock, the body, and the world's seed. */
export type MMDStageDirection = Explicit<Omit<MMDStageFrame, 'directorMs' | 'body' | 'world'>>
  & { readonly world: Omit<MMDHostWorld, 'seed'> | undefined }

/** Natural's input without what the assembly supplies (`traveling`, `travelGuarded`) and the performer adds (`heldEmotion`). */
export type MMDStageNaturalInput = Omit<MMDNaturalInput, 'heldEmotion' | 'traveling' | 'travelGuarded'>

export interface MMDStageNatural {
  /** null skips the stage this frame; otherwise the builder of Natural's input, called after the settings and the drive. */
  readonly begin: () => (() => MMDStageNaturalInput) | null
  /** #649-3. Read every frame after `begin`; null never sets them. */
  readonly performanceSettings: (() => ExpressionPerformanceSettings) | null
  /** #649-4. Read every frame after the settings; null never sets the drive. */
  readonly idleDrive: (() => NaturalIdleDrive | null) | null
  /** #649-5. Whether Natural's input carries `body.travelGuarded`. */
  readonly travelGuarded: boolean
  /** Called every frame after the advance. */
  readonly advanced: (natural: MMDNaturalAdapter) => void
}

/** #649-2. The trace channels a host owns; the `motion-trace` stage adds `locomotionMode` and `gaitWeight`. */
export type MMDStageTraceChannels = Omit<MotionTraceChannels, 'locomotionMode' | 'gaitWeight'>

export interface MMDStageTrace {
  /** Called once in the constructor: the pose the sampler takes its trace basis from. */
  readonly pose: () => MMDBodyPose
  /** The time stamp of this frame's events, or null to skip the stage. */
  readonly begin: (context: MMDFrameContext) => number | null
  readonly channels: () => MMDStageTraceChannels
  readonly end: (seconds: number, gait: LocomotionFrame | null) => void
}

export interface MMDStageLibrary {
  /** #649-3. Read once, in `attachLibrary`. */
  readonly style: () => LibraryStyle | undefined
  /** The end of each library act the director asked for. */
  readonly onEnd: (seq: number, state: 'finished' | 'failed') => void
}

export interface MMDStageLibraryTravel {
  readonly load: () => Promise<MotionLibrary>
  /** Called when library travel starts (true) or stops (false) walking her. */
  readonly walks: (attached: boolean) => void
}

export interface MMDStageAssemblyInputs {
  readonly mmd: MMD
  readonly rig: MMDRigProfile
  readonly modelKey: string
  readonly root: MMDBodyRoot
  /** Host-owned, already loaded, and outlives the assembly. */
  readonly performer: MMDStagePerformer
  readonly animator: MMDStageAnimator
  /** #649-7. Replaces the seed of the world the director reads. */
  readonly directorSeed: number
  /** Called first in the `direct` slot. */
  readonly direction: (directorMs: number) => MMDStageDirection
  /** Called from the body's `locomotion` stage. null rests the body this frame. */
  readonly body: (layerClip: string | null) => Explicit<MMDBodyInput> | null
  readonly natural: MMDStageNatural
  readonly trace: MMDStageTrace
  /** The five host stages the assembly does not own. A host that has none writes `undefined`, and the slot does nothing. */
  readonly stages: { readonly [K in Exclude<MMDHostStageId, 'natural' | 'motion-trace'>]: MMDFrameStage['run'] | undefined }
  readonly steps: MMDStageHostSteps
  readonly library: MMDStageLibrary
  /** #649-1. null: library travel never runs. */
  readonly libraryTravel: MMDStageLibraryTravel | null
}

type MMDMotionTraceSampler = ReturnType<typeof createMMDMotionTraceSampler>

/** The library rig of the model, or null when it lacks a bone the library needs; the generated body then keeps standing acting. */
function libraryRigOf(pose: MMDBodyPose): LibraryRig | null {
  try {
    return buildLibraryRig(readMMDLibraryRest(pose))
  }
  catch {
    return null
  }
}

/**
 * The motion parts of an MMD stage for one loaded model: the body, the library pose and rig, the trace sampler and the
 * composed pipeline stages, with the `natural` and `motion-trace` stages. `frame` runs the slots of
 * `MMD_STAGE_FRAME_ORDER`: the director section and the pipeline step. The MMD scene and the headless runner each
 * construct one per model and hand it their inputs.
 */
export class MMDStageAssembly {
  readonly body: MMDBody
  readonly pipeline: MMDFramePipeline
  /** The sampler's recorder, header rig and per-frame inputs. */
  readonly trace: Pick<MMDMotionTraceSampler, 'recorder' | 'rig' | 'inputs'>
  /** Whether the rig calibrates for the motion library; `attachLibrary` throws without it. */
  readonly carriesLibrary: boolean
  private readonly inputs: MMDStageAssemblyInputs
  private readonly libraryPose: MMDBodyPose
  private readonly libraryRig: LibraryRig | null
  private readonly sampler: MMDMotionTraceSampler
  private readonly stopBodyEvents: () => void
  /** The upper-layer clip read in this frame's `step` slot, for the body's input. */
  private layerClip: string | null = null
  private naturalSeconds = 0
  /** Library travel is wanted and a load was started for it; it stays set after a failed load. */
  private travelClaimed = false
  private travelAttached = false
  private disposed = false

  constructor(inputs: MMDStageAssemblyInputs) {
    const { mmd, rig } = inputs
    this.inputs = inputs
    this.body = new MMDBody(mmd, rig, { modelKey: inputs.modelKey, input: () => inputs.body(this.layerClip), root: inputs.root })
    this.libraryPose = new MMDBodyPose(mmd, rig)
    this.libraryRig = libraryRigOf(this.libraryPose)
    this.carriesLibrary = this.libraryRig !== null
    this.sampler = createMMDMotionTraceSampler(mmd, rig, inputs.trace.pose())
    this.trace = this.sampler
    this.stopBodyEvents = this.body.onEvent(this.sampler.bodyEvent)
    try {
      const stages = composeMMDStages({
        body: this.body,
        host: { ...inputs.stages, 'natural': context => this.runNatural(context), 'motion-trace': context => this.runTrace(context) },
      })
      this.pipeline = inputs.animator.bind(stages)
    }
    catch (error) {
      this.stopBodyEvents()
      throw error
    }
  }

  /** One display frame: the slots of `MMD_STAGE_FRAME_ORDER` in order, those that need direction only with `directorMs`. */
  frame(clock: MMDStageClock): void {
    this.naturalSeconds = clock.naturalSeconds
    const { directorMs } = clock
    let directed: MMDDirectedFrame | null = null
    for (const slot of MMD_STAGE_FRAME_ORDER) {
      if (slot.needsDirection && directorMs === null)
        continue
      switch (slot.id) {
        case 'direct':
          if (directorMs !== null)
            directed = { ...clock, directorMs, direction: this.direct(directorMs) }
          break
        case 'directed':
          if (directed)
            this.inputs.steps.directed(directed)
          break
        case 'answer-errands':
          if (directorMs !== null)
            this.inputs.performer.answerErrands(directorMs)
          break
        case 'answered':
          if (directed)
            this.inputs.steps.answered(directed)
          break
        case 'before-step':
          this.inputs.steps['before-step'](clock)
          break
        case 'step':
          this.layerClip = this.inputs.animator.layerClip()
          this.inputs.animator.update(clock.delta)
          break
        default: {
          const unplaced: never = slot
          throw new TypeError(`MMD_STAGE_FRAME_ORDER has a slot frame() does not run: ${JSON.stringify(unplaced)}`)
        }
      }
    }
  }

  /** Hands Natural's standing acting to the motion library and returns the acts. */
  attachLibrary(library: MotionLibrary): MMDLibraryBody {
    if (!this.libraryRig)
      throw new TypeError('This rig does not calibrate for the motion library')
    const acts = createMMDLibraryBody(this.libraryPose, this.libraryRig, library, { style: this.inputs.library.style(), onEnd: this.inputs.library.onEnd })
    this.body.attachLibrary(acts)
    return acts
  }

  /**
   * Hands her travel to the library performer when wanted, or back to the generated gait. The library loads once per
   * claim; a load or an attach that fails leaves the generated gait and keeps the claim, so a later wanted call starts
   * no new load. Throws a `TypeError` when the inputs run no library travel.
   */
  async syncLibraryTravel(wanted: boolean): Promise<void> {
    const travel = this.inputs.libraryTravel
    if (!travel)
      throw new TypeError('This stage assembly runs no library travel')
    if (!wanted) {
      // The hand-back also places her root, so it runs even when no load finished.
      if (this.travelClaimed)
        this.handTravel(travel, null)
      this.travelClaimed = false
      return
    }
    if (this.travelClaimed || this.disposed)
      return
    this.travelClaimed = true
    try {
      const library = await travel.load()
      if (this.travelClaimed && !this.disposed)
        this.handTravel(travel, library)
    }
    catch (error) {
      // The generated gait keeps walking her.
      console.warn('[mmd] library travel could not load; the generated gait walks her', errorMessageFrom(error))
    }
  }

  /** Leaves the body to the host, stops the body events and reports travel letting go; a pending travel load does nothing. */
  dispose(): void {
    if (this.disposed)
      return
    this.disposed = true
    this.travelClaimed = false
    this.stopBodyEvents()
    if (this.travelAttached) {
      this.travelAttached = false
      this.inputs.libraryTravel?.walks(false)
    }
  }

  private direct(directorMs: number): MMDDirectedFrame['direction'] {
    const direction = this.inputs.direction(directorMs)
    return this.inputs.performer.direct({
      directorMs,
      body: this.body,
      ...direction,
      world: direction.world && { ...direction.world, seed: this.inputs.directorSeed },
    })
  }

  private handTravel(travel: MMDStageLibraryTravel, library: MotionLibrary | null): void {
    const attached = this.body.setLibraryTravel(library)
    if (attached !== this.travelAttached) {
      this.travelAttached = attached
      travel.walks(attached)
    }
  }

  private runNatural({ dt }: MMDFrameContext): void {
    const { performer, natural: host } = this.inputs
    const natural = performer.natural
    if (!natural)
      return
    const build = host.begin()
    if (!build)
      return
    if (host.performanceSettings)
      natural.setPerformanceSettings(host.performanceSettings())
    if (host.idleDrive)
      natural.setIdleDrive(host.idleDrive())
    const input = host.travelGuarded
      ? { ...build(), traveling: this.body.traveling, travelGuarded: this.body.travelGuarded }
      : { ...build(), traveling: this.body.traveling }
    performer.advanceNatural(dt, input, this.naturalSeconds)
    host.advanced(natural)
  }

  private runTrace(context: MMDFrameContext): void {
    const { trace } = this.inputs
    const seconds = trace.begin(context)
    if (seconds === null)
      return
    const gait = this.body.locomotionFrame
    this.sampler.inputs.channels = {
      ...trace.channels(),
      locomotionMode: gait ? LOCOMOTION_MODE_CODES[gait.mode] : 0,
      gaitWeight: gait?.weight ?? 0,
    }
    this.sampler.stage.run(context)
    for (const event of gait?.events ?? [])
      this.sampler.recorder.event({ t: seconds, kind: 'gait', gait: event.kind, foot: event.foot })
    trace.end(seconds, gait)
  }
}

/** The scene's animator: the animation manager's pipeline takes the stages, and its update steps them. */
export function managedAnimator(manager: Pick<MMDAnimationManager, 'pipeline' | 'snapshot' | 'update'>): MMDStageAnimator {
  return {
    bind: (stages) => {
      manager.pipeline.poseStages.push(...stages.pose)
      manager.pipeline.surfaceStages.push(...stages.surface)
      return manager.pipeline
    },
    layerClip: () => manager.snapshot().layer?.name ?? null,
    update: delta => manager.update(delta),
  }
}
