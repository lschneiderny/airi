import type { MMD, MMDUpdateOptions, PhysicsService } from '@moeru/three-mmd'
import type { AnimationClip, AnimationMixer, Quaternion, Vector3 } from 'three'

import { Matrix4 } from 'three'

import { MMDFrameMetrics } from './frame-metrics'

// NOTICE:
// Ammo steps Bullet at a fixed 1/65 s with up to five catch-up steps, about 10 ms each, so one late frame made the next frames late.
// Source: `stepSimulation(e, 5, .015384615384615385)` in node_modules/@moeru/three-mmd-physics-ammo/dist/index.js.
// Remove the mirrored step when the physics backend exposes its fixed step or a step limit.
/** Ammo's fixed physics step, mirrored from `@moeru/three-mmd-physics-ammo`. */
export const MMD_PHYSICS_FIXED_STEP = 1 / 65
/**
 * Ammo's catch-up steps allowed per rendered frame. Only frames later than two steps (about 30.8 ms) are capped, and
 * the simulated time beyond the cap is dropped, not carried into later frames. A 60 Hz frame takes one or two steps. A
 * service that bounds its own substeps (`MMDTransitionPhysics`) gets the frame's whole delta instead.
 */
export const MMD_PHYSICS_MAX_STEPS_PER_FRAME = 2

/**
 * A physics service that keeps the #331 transition contract: it bounds its own substeps, so the pipeline hands it the
 * frame's whole delta and not Ammo's two steps, and it carries its state through a rigid relocation instead of a reset.
 */
export interface MMDTransitionPhysics extends PhysicsService {
  readonly boundsOwnSteps: true
  /**
   * Moves the simulation by `transform`, a rigid world transform the mesh moved by since the last update: shape,
   * motion, fractional time and the cached inputs come along, and the next update starts at the destination.
   */
  relocate: (transform: Matrix4) => void
}

function isTransitionPhysics(physics: PhysicsService | undefined): physics is MMDTransitionPhysics {
  return (physics as Partial<MMDTransitionPhysics> | undefined)?.boundsOwnSteps === true
}

/** Reused buffers: only the pipeline writes these, stages read them synchronously. */
export interface MMDCleanPose {
  readonly positions: readonly Vector3[]
  readonly quaternions: readonly Quaternion[]
  readonly morphs: readonly number[]
  readonly clipWeights: ReadonlyMap<string, number>
}

export interface MMDFrameContext {
  readonly dt: number
  readonly mmd: MMD
  readonly mixer: AnimationMixer
  readonly clean: MMDCleanPose
}

export interface MMDFrameStage {
  readonly id: string
  readonly run: (context: MMDFrameContext) => void
}

/**
 * Owns the boundary between mixer output and procedural/solver output.
 * Commands are deferred until the clean pose is restored, including play()'s
 * PropertyMixer original-state capture. No pose stage can contaminate a fade.
 */
export class MMDFramePipeline {
  readonly poseStages: MMDFrameStage[]
  readonly surfaceStages: MMDFrameStage[]
  readonly options: MMDUpdateOptions = { grant: true, ik: true, physics: true }
  /**
   * Weights that replace the mixer's for named clips. The animation manager sets one while it plays a
   * clip through partitions, so ownership keeps reading the clip's nominal weight, not its parts.
   */
  readonly clipWeightOverrides = new Map<string, number>()
  readonly clipFootIK = new Map<string, { left: boolean, right: boolean }>()
  readonly metrics: MMDFrameMetrics
  private readonly mmd: MMD
  private readonly mixer: AnimationMixer
  private readonly commands: Array<() => void> = []
  private readonly clips = new Map<string, AnimationClip>()
  private readonly positions: Vector3[]
  private readonly quaternions: Quaternion[]
  private readonly morphs: number[]
  private readonly clipWeights = new Map<string, number>()
  readonly clean: MMDCleanPose
  private resetPhysics = false
  /** Set by {@link requestPhysicsReset}; kept apart from loop wraps so diagnostics count only requested resets. */
  private resetRequested = false
  /** Rigid relocations asked for since the last physics stage, composed in order; null for none. */
  private relocation: Matrix4 | null = null
  /** Whether physics ran on the last step, so turning it back on resets it at the pose it returns to; null before any step. */
  private physicsWasOn: boolean | null = null
  private readonly onLoop = () => {
    this.resetPhysics = true
  }

  constructor({ mmd, mixer, poseStages = [], surfaceStages = [], metrics = new MMDFrameMetrics() }: {
    mmd: MMD
    mixer: AnimationMixer
    poseStages?: MMDFrameStage[]
    surfaceStages?: MMDFrameStage[]
    metrics?: MMDFrameMetrics
  }) {
    this.mmd = mmd
    this.mixer = mixer
    this.poseStages = poseStages
    this.surfaceStages = surfaceStages
    this.metrics = metrics
    this.positions = mmd.mesh.skeleton.bones.map(bone => bone.position.clone())
    this.quaternions = mmd.mesh.skeleton.bones.map(bone => bone.quaternion.clone())
    this.morphs = [...(mmd.mesh.morphTargetInfluences ?? [])]
    this.clean = { positions: this.positions, quaternions: this.quaternions, morphs: this.morphs, clipWeights: this.clipWeights }
    mixer.addEventListener('loop', this.onLoop)
  }

  enqueue(command: () => void): void {
    this.commands.push(command)
  }

  registerClip(name: string, clip: AnimationClip): void {
    this.clips.set(name, clip)
    this.clipFootIK.set(name, {
      left: clip.tracks.some(track => track.name === '.bones[左足ＩＫ].position'),
      right: clip.tracks.some(track => track.name === '.bones[右足ＩＫ].position'),
    })
  }

  /** Puts physics at rest on the next step's pose: a seek, a cut or any explicit reset. A reset in the same step wins over a relocation. */
  requestPhysicsReset(): void {
    this.resetRequested = true
  }

  /**
   * Tells physics that the mesh moved rigidly by `transform` (world space) before the next step, as a teleport moves
   * it. A service that keeps the transition contract carries hair and cloth along; any other one (Bullet) resets.
   */
  requestPhysicsRelocation(transform: Matrix4): void {
    this.relocation = (this.relocation ?? new Matrix4()).premultiply(transform)
  }

  step(delta: number): void {
    const dt = Math.min(delta, 1 / 20)
    const { mmd, mixer } = this
    const context: MMDFrameContext = { dt, mmd, mixer, clean: this.clean }
    this.metrics.measure('beforeUpdate', () => mmd.beforeUpdate())
    this.metrics.measure('restore', () => {
      mmd.mesh.skeleton.bones.forEach((bone, i) => {
        bone.position.copy(this.positions[i])
        bone.quaternion.copy(this.quaternions[i])
      })
      mmd.mesh.morphTargetInfluences?.fill(0)
      // NOTICE:
      // Restore clip-only morph values after clearing procedural output.
      // PropertyMixer skips writes when consecutive samples have equal values.
      // Source: three/src/animation/PropertyMixer.js, apply().
      // Remove when the mixer supports forcing unchanged morph bindings to write.
      this.morphs.forEach((value, i) => {
        if (mmd.mesh.morphTargetInfluences)
          mmd.mesh.morphTargetInfluences[i] = value
      })
    })
    this.metrics.measure('commands', () => {
      // Commands enqueued by mixer events belong to the next clean frame.
      const count = this.commands.length
      for (let i = 0; i < count; i++)
        this.commands[i]()
      this.commands.splice(0, count)
    })
    this.metrics.measure('mixer.update', () => mixer.update(dt))
    this.metrics.measure('updateAnimation', () => mmd.updateAnimation(mixer))
    this.metrics.measure('capture', () => {
      mmd.mesh.skeleton.bones.forEach((bone, i) => {
        this.positions[i].copy(bone.position)
        this.quaternions[i].copy(bone.quaternion)
      })
      mmd.mesh.morphTargetInfluences?.forEach((value, i) => {
        this.morphs[i] = value
      })
      for (const [name, clip] of this.clips) {
        const action = mixer.existingAction(clip)
        this.clipWeights.set(name, this.clipWeightOverrides.get(name) ?? (action?.isScheduled() ? action.getEffectiveWeight() : 0))
      }
    })
    for (const stage of this.poseStages)
      this.metrics.measure(stage.id, () => stage.run(context))
    this.metrics.measure('beforePhysics', () => mmd.beforePhysics(this.options))
    this.metrics.measure('physics.reset', () => {
      const physics = mmd.physics
      const on = this.options.physics !== false
      // Turned back on, physics starts again from the pose it returns to: its own state is from before it stopped.
      const reenabled = on && this.physicsWasOn === false
      this.physicsWasOn = on
      const relocation = on ? this.relocation : null
      this.relocation = null
      const carried = relocation !== null && isTransitionPhysics(physics)
      // A reset asked for in the same step wins over a relocation: the pose changed beyond a rigid move. Bullet cannot
      // carry its bodies, so a relocation resets it, as a requested reset.
      const requested = this.resetRequested || (relocation !== null && !carried)
      if (this.resetPhysics || requested || reenabled) {
        physics?.reset?.()
        if (requested)
          this.metrics.recordPhysicsReset()
        this.resetPhysics = false
        this.resetRequested = false
      }
      else if (relocation && isTransitionPhysics(physics)) {
        physics.relocate(relocation)
      }
    })
    this.metrics.measure('physics.update', () => {
      const physics = mmd.physics
      if (this.options.physics !== false)
        physics?.update(isTransitionPhysics(physics) ? dt : Math.min(dt, MMD_PHYSICS_MAX_STEPS_PER_FRAME * MMD_PHYSICS_FIXED_STEP))
    })
    this.metrics.measure('afterPhysics', () => mmd.afterPhysics(this.options))
    for (const stage of this.surfaceStages)
      this.metrics.measure(stage.id, () => stage.run(context))
  }

  timings() {
    return this.metrics.timings()
  }

  dispose(): void {
    this.mixer.removeEventListener('loop', this.onLoop)
    this.commands.length = 0
    this.poseStages.length = 0
    this.surfaceStages.length = 0
    this.clips.clear()
    this.clipFootIK.clear()
    this.clipWeights.clear()
    this.clipWeightOverrides.clear()
  }
}
