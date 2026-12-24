import type { MotionTraceSource, MotionTraceV1 } from '@proj-airi/motion-driver-humanoid/motion-trace'
import type { NaturalChatInput } from '@proj-airi/motion-driver-natural/natural-motion'
import type { MMDBodyPoints } from '@proj-airi/stage-ui-mmd/composables/mmd/body/attention'
import type { LayerFade } from '@proj-airi/stage-ui-mmd/composables/mmd/layer-fade'
import type { MMDStageTraceChannels } from '@proj-airi/stage-ui-mmd/composables/mmd/stage-assembly'
import type { SkinnedMesh } from 'three'

import type { RunGitState } from '../../evidence/run'
import type { HeadlessMMDSolver } from './loader'
import type { Motion3dRunRecipe } from './recipe'

import process from 'node:process'

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { setImmediate } from 'node:timers/promises'

import { PmxObject } from '@moeru/three-mmd'
import { NO_WORLD_BODY_INPUT } from '@proj-airi/motion-driver-humanoid/director'
import { MOTION_TRACE_KIND, MOTION_TRACE_VERSION } from '@proj-airi/motion-driver-humanoid/motion-trace'
import { loadMotionLibrary } from '@proj-airi/motion-library'
import { idleKindsOutOfReach } from '@proj-airi/stage-ui-mmd/composables/mmd/body'
import { resolveBodyTarget } from '@proj-airi/stage-ui-mmd/composables/mmd/body/attention'
import { MMDBodyPose } from '@proj-airi/stage-ui-mmd/composables/mmd/body/pose'
import { MMDFramePipeline } from '@proj-airi/stage-ui-mmd/composables/mmd/frame-pipeline'
import { LAYER_FADE_SECONDS, stepLayerFade } from '@proj-airi/stage-ui-mmd/composables/mmd/layer-fade'
import { MMDNaturalAdapter } from '@proj-airi/stage-ui-mmd/composables/mmd/natural/adapter'
import { readMMDRigProfile } from '@proj-airi/stage-ui-mmd/composables/mmd/rig'
import { MMDStageAssembly } from '@proj-airi/stage-ui-mmd/composables/mmd/stage-assembly'
import { AnimationMixer, LoopOnce, Matrix4, Quaternion } from 'three'

import * as v from 'valibot'

import { GROOVE_LOCK_MARKER, idleDriveDetail, idleMarkerLabel } from '../idle-drive'
import { readMovementSource } from '../movement/mmd'
import { PoseRecorder } from '../pose-recording'
import { scriptBeats } from '../scenarios'
import { CLAIM_CLIP_NAME, CLAIM_TRACE_BONES, Motion3dClaimClip } from './claim-clip'
import { cueDue, Motion3dCueDriver, runFrames } from './cues'
import { Motion3dFaultStage } from './faults'
import { Motion3dHold } from './hold'
import { loadHeadlessMMD } from './loader'
import { Motion3dLookTarget } from './look-target'
import { Motion3dMeasurement } from './measurement'
import { runRecipeDetail } from './recipe'
import { parseSecondaryFaults, SecondaryFaultStage } from './secondary-fault'
import { Motion3dStage } from './stage'

const motion3dStep = 1 / 60
/**
 * Production work this level does not run. The first five are stage ids: their stages keep their slots in the shared
 * composition and do nothing. `classic-gaze` and `classic-face` belong to the Classic driver, and the run drives Natural.
 * `lip-sync` moves the mouth from played speech audio, and the run plays none. `bone-morphs` and `morphs` apply the
 * morph runtime's bone and surface morphs, and the run builds no morph runtime. The other six name app work outside the
 * stage list: `natural-face` is Natural's face on the morph runtime, `touch-colliders` classify the pointer (the run's
 * touches are cues), `overlays` are drawn over the canvas, `clip-layers` are the animation manager's layers and base
 * fades (the claim clip plays on the run's own mixer), `images` are the textures the loader skips, and `render` is the
 * WebGL draw.
 */
export const omitted = ['classic-gaze', 'classic-face', 'lip-sync', 'bone-morphs', 'morphs', 'natural-face', 'touch-colliders', 'overlays', 'clip-layers', 'images', 'render']

/** A run recipe, with the model it loads and the checkout it runs at. */
export interface Motion3dRunOptions extends Motion3dRunRecipe {
  readonly model: string
  readonly git: RunGitState
  readonly signal: AbortSignal
  /** Called after each pipeline step with the frame index and the posed mesh; read-only (`lab:motion3d frames` re-runs). */
  readonly onFrame?: (frame: number, mesh: SkinnedMesh) => void
  /** Also records every frame's pose, warm-up included, and returns it as `pose`. The trace does not change. */
  readonly recordPose?: boolean
  /** The physics service; default Bullet, as the app runs. */
  readonly solver?: HeadlessMMDSolver
  /**
   * The secondary solver's hang setting in degrees, its default when absent. Recorded in the trace source detail only
   * when set, so a run without it stays byte-identical. Bullet refuses it.
   */
  readonly hangDegrees?: number
}

function dependencyVersions() {
  const require = createRequire(import.meta.url)
  const version = (path: string) => v.parse(v.object({ version: v.string() }), JSON.parse(readFileSync(path, 'utf8'))).version
  return {
    three: version(resolve(dirname(require.resolve('three')), '../package.json')),
    threeMmd: version(require.resolve('@moeru/three-mmd/package.json')),
    threeMmdPhysicsAmmo: version(require.resolve('@moeru/three-mmd-physics-ammo/package.json')),
    node: process.version,
    platform: process.platform,
    arch: process.arch,
  }
}

/** Each call owns a fresh model, Ammo world, clocks, controllers and recorder. */
export async function runMotion3dScenario(options: Motion3dRunOptions) {
  options.signal.throwIfAborted()
  const initializedAt = performance.now()
  const solver = options.solver ?? 'bullet'
  if (options.hangDegrees !== undefined && solver !== 'secondary')
    throw new TypeError('a hang setting needs the secondary solver')
  const loaded = await loadHeadlessMMD(options.model, solver, options.hangDegrees === undefined ? {} : { hangDegrees: options.hangDegrees })
  const { mmd } = loaded
  /** The largest bone stretch inside the secondary solver after any scored frame. */
  let boneStretch = 0
  let pipeline: MMDFramePipeline | undefined
  let assembly: MMDStageAssembly | undefined
  let gaitLimited = ''
  const mixer = new AnimationMixer(mmd.mesh)
  try {
    const modelKey = `qa-${options.seed}`
    const rig = readMMDRigProfile(mmd.pmx)
    const pose = new MMDBodyPose(mmd, rig)
    const natural = new MMDNaturalAdapter(modelKey)
    const idleDrive = options.acts === 'on' ? options.scenario.idleDrive ?? null : null
    let naturalSeconds = 0
    // The mind decides as in the app: Natural's reports and the scenario's cues go in as stimuli, and the app's
    // conductor performs every intent on the run's scene. Without a drive the idle view stays dormant and the mind
    // decides no idle act.
    const stage = new Motion3dStage({ seed: options.seed, music: options.scenario.music ?? false, natural, clock: () => naturalSeconds })
    const { performer } = stage
    const stance = performer.load()
    const timeline = options.scenario.timeline(options.seed, options.seconds)
    const beats = options.scenario.beats ? scriptBeats(options.seed, -options.warmupSeconds, options.seconds, options.scenario.beats).onsets : []
    // A scenario that claims an arm gets one programmatic clip on the runner's mixer. Issue 649, difference 6: the body
    // registers it without `forceGroups` and it plays whole, where the app plays a clip's upper partition and splits the base.
    const claim = timeline.some(cue => cue.kind === 'clip-claim') ? new Motion3dClaimClip(pose, rig, options.seconds) : null
    const claimAction = claim ? mixer.clipAction(claim.clip) : null
    // The claim clip fades like the app's upper layer (animation-manager playLayer, stopLayer): its commands run after
    // the clean pose is restored, so play() captures that pose, and its weight follows the app's smoothstep layer fade.
    // The body reads it through its weight, not as `layerClip`.
    let claimFade: LayerFade | null = null
    let claimAmount = 0
    const cues = new Motion3dCueDriver(stage, rig.legLength ?? 0, event => assembly?.trace.recorder.event(event), claimAction && {
      claim: () => pipeline?.enqueue(() => {
        claimAction.reset().setLoop(LoopOnce, 1)
        claimAction.clampWhenFinished = true
        claimAction.weight = 0
        claimAction.play()
        claimFade = { from: 0, to: 1, elapsed: 0, duration: LAYER_FADE_SECONDS.upperIn }
      }),
      release: () => pipeline?.enqueue(() => {
        claimFade = { from: claimAmount, to: 0, elapsed: 0, duration: LAYER_FADE_SECONDS.upperOut }
      }),
    })
    if (options.energy !== undefined && options.energy !== null)
      cues.energy = options.energy
    const look = new Motion3dLookTarget(mmd.mesh, pose)
    const metrics = new Motion3dMeasurement()
    // A PMX bone and its skeleton bone share one index, as the model's own solvers assume.
    const owned = new Set(rig.physicsOwned)
    const physicsOwned = mmd.pmx.bones.flatMap((bone, index) => owned.has(bone.name) ? [index] : [])
    const recorder = options.recordPose
      ? new PoseRecorder(mmd.mesh, {
          physicsOwned,
          afterPhysics: mmd.pmx.bones.flatMap((bone, index) => (bone.flag & PmxObject.Bone.Flag.TransformAfterPhysics) !== 0 && !owned.has(bone.name) ? [index] : []),
        })
      : null
    metrics.onPosed = recorder && (() => recorder.posed())
    let points: MMDBodyPoints | null = null
    let cursor: { x: number, y: number } | null = null
    let chat: NaturalChatInput | null = null
    /** The frame the loop runs, read by the host steps of the frame. */
    let frame = 0
    let motionTime = 0
    let stanceReason: string | null = null
    let hostChannels: MMDStageTraceChannels = {}
    // The pose's trace basis, which the host steps read; it is set from the pose once the pipeline exists.
    const traceBasis = new Quaternion()
    let warmupFrames = 0
    let secondaryFault: SecondaryFaultStage | null = null
    let faultWarmup = 0
    const active: MMDStageAssembly = new MMDStageAssembly({
      mmd,
      rig,
      modelKey,
      root: { setPose: (x, yaw, z) => {
        mmd.mesh.position.x = x
        mmd.mesh.position.z = z
        mmd.mesh.rotation.y = yaw
        mmd.mesh.updateMatrixWorld(true)
      } },
      performer,
      animator: {
        bind: (stages) => {
          // A scenario with a `hold` cue gets the hold stage after every pose stage; the stage lists of other scenarios stay as they were.
          if (timeline.some(cue => cue.kind === 'hold')) {
            const hold = new Motion3dHold(mmd.mesh, new Set(physicsOwned))
            stages.pose.push({ id: 'hold', run: () => hold.run(cues.holding, cues.holdTurnDegrees) })
          }
          // A fault breaks one stage's output on purpose; without one the stage list is the one the app runs.
          if (options.fault) {
            const index = stages.pose.findIndex(stage => stage.id === options.fault?.stage)
            if (index < 0)
              throw new TypeError(`the fault ${options.fault.name} names the stage ${options.fault.stage}, which this run does not compose`)
            stages.pose[index] = new Motion3dFaultStage(options.fault, mmd.mesh.skeleton.bones).wrap(stages.pose[index])
          }
          // A secondary fault writes hair or cloth faults into the run after physics; without one the surface stages are the app's.
          const { warmupFrames: secondaryWarmup, frames: faultFrames } = runFrames(options.warmupSeconds, options.seconds)
          faultWarmup = secondaryWarmup
          secondaryFault = options.secondaryFault ? new SecondaryFaultStage(mmd.mesh, readMovementSource(mmd), parseSecondaryFaults(options.secondaryFault), faultFrames - faultWarmup) : null
          if (secondaryFault)
            stages.surface.push({ id: secondaryFault.id, run: secondaryFault.run })
          pipeline = new MMDFramePipeline({ mmd, mixer, metrics, poseStages: stages.pose, surfaceStages: stages.surface })
          if (claim)
            pipeline.registerClip(CLAIM_CLIP_NAME, claim.clip)
          return pipeline
        },
        // Issue 649, difference 6: the claim clip is not the body's layer clip.
        layerClip: () => null,
        update: delta => active.pipeline.step(delta),
      },
      // Issue 649, difference 7: the run's seed, where the app hashes the model key.
      directorSeed: options.seed,
      // The runner requests no clip and no tool, reports nothing of its own, and nobody drags her.
      direction: () => ({
        performance: cues.performance,
        slots: {},
        idleMotionName: '',
        isRegistered: () => false,
        baseEligible: undefined,
        actionRequest: null,
        actionFeedback: null,
        dragging: false,
        world: {
          ...NO_WORLD_BODY_INPUT,
          ground: rig.legLength ? { minX: -60 * rig.legLength, maxX: 60 * rig.legLength } : null,
          rootX: mmd.mesh.position.x,
          speaking: cues.voice.speaking,
          cursorX: points?.cursor?.x ?? null,
          cursorOnStage: points?.cursor != null,
          debugGoal: cues.debugGoal,
          legLength: rig.legLength ?? 0,
        },
      }),
      body: (layerClip) => {
        // A scenario's `mood` cue replaces `--mood` from its time on.
        const mood = cues.bodyMood ?? options.mood
        const intent = natural.bodyFrame.intent
        const gaze = cues.directedLook ? { ...intent.gaze, on: 'cursor' as const, held: true } : intent.gaze
        return {
          enabled: true,
          rootMotion: true,
          frame: natural.bodyFrame.frame,
          intent: mood || cues.directedLook ? { ...intent, mood: mood ?? intent.mood, gaze } : intent,
          energy: cues.energy,
          walkStyle: options.walkStyle ?? undefined,
          stance: stance.intent?.stance,
          rest: stance.intent?.rest,
          points,
          disableFootContact: false,
          disableLookAt: false,
          stanceClips: stance.baseClips,
          dragging: false,
          armRestHangDeg: undefined,
          layerClip,
          fullLayerPlaying: undefined,
          libraryActPlaying: undefined,
          walkBaseline: undefined,
        }
      },
      natural: {
        begin: () => {
          // Before the advance, so an act the wake decides starts in this frame.
          stage.wakeDue(naturalSeconds * 1000)
          return () => ({
            performance: cues.performance,
            energy: cues.energy,
            // Scenarios run the calm default unless the run names a pep.
            pep: options.pep ?? 0,
            voice: cues.voice,
            cursor,
            chat,
            placement: null,
            emotionStrengths: {},
          })
        },
        // Issue 649, difference 3: Natural keeps its default performance settings.
        performanceSettings: null,
        // Issue 649, difference 4: the drive is set once before the first frame, below.
        idleDrive: null,
        // Issue 649, difference 5: Natural's input carries no `travelGuarded`.
        travelGuarded: false,
        advanced: (adapter) => {
          for (const report of adapter.idleBehaviours)
            active.trace.recorder.event({ t: naturalSeconds, kind: 'marker', label: idleMarkerLabel(report) })
        },
      },
      trace: {
        pose: () => pose,
        begin: () => naturalSeconds,
        // Issue 649, difference 2: the channels the before-step computes, where the app reads the look-at target after physics.
        channels: () => hostChannels,
        end: (seconds, gait) => {
          // The style values the rig held below the style's ask, recorded when they change: a run on an unlimited rig has none.
          const limited = gait?.limited.join(',') ?? gaitLimited
          if (limited !== gaitLimited) {
            active.trace.recorder.event({ t: seconds, kind: 'marker', label: `gait-limit ${limited || 'none'}` })
            gaitLimited = limited
          }
        },
      },
      stages: { 'classic-gaze': undefined, 'classic-face': undefined, 'lip-sync': undefined, 'bone-morphs': undefined, 'morphs': undefined },
      steps: {
        'directed': () => {},
        'answered': () => {
          if (options.scenario.recordStance && stance.diagnostics.stanceReason !== stanceReason) {
            stanceReason = stance.diagnostics.stanceReason
            active.trace.recorder.event({ t: naturalSeconds, kind: 'marker', label: `stance:${stanceReason}` })
          }
        },
        'before-step': () => {
          motionTime = frame === 0 ? 0 : motionTime + motion3dStep
          active.trace.inputs.wall = motionTime
          const targetPoint = resolveBodyTarget(points, natural.bodyFrame, 'mouse', stance.intent, cues.performance.attention)?.applyQuaternion(traceBasis)
          hostChannels = {
            voiceLevel: cues.voice.level,
            speaking: cues.voice.speaking ? 1 : 0,
            targetX: targetPoint?.x ?? Number.NaN,
            targetY: targetPoint?.y ?? Number.NaN,
            targetZ: targetPoint?.z ?? Number.NaN,
          }
          metrics.scored = frame >= warmupFrames
          // The claim clip's fade, as the animation manager's update advances a layer fade and sets the action and ownership weights before it steps.
          if (claimAction && claimFade) {
            const { amount, done } = stepLayerFade(claimFade, Math.min(motion3dStep, 1 / 20))
            claimAmount = amount
            claimAction.weight = amount
            active.pipeline.clipWeightOverrides.set(CLAIM_CLIP_NAME, amount)
            if (done)
              claimFade = null
            if (done && amount === 0) {
              active.pipeline.enqueue(() => {
                claimAction.stop()
                active.pipeline.clipWeightOverrides.delete(CLAIM_CLIP_NAME)
              })
            }
          }
          if (secondaryFault)
            secondaryFault.frame = frame - faultWarmup
        },
      },
      library: { style: () => undefined, onEnd: () => {} },
      // Issue 649, difference 1: every scenario walks with the generated gait.
      libraryTravel: null,
    })
    assembly = active
    const { body } = active
    active.trace.rig.id = modelKey
    active.trace.rig.assetSha256 = loaded.assetSha256
    // Natural's standing acting from the motion library, before the first frame. Issue 649, difference 3: the acts take
    // no library style, where the app's scene hands them the card's style once the library loads.
    if (active.carriesLibrary)
      active.attachLibrary(await loadMotionLibrary())
    // Issue 649, difference 4: set once before the first frame with a fixed rate and no errands; the app's scene sets it
    // every frame, with a rate of 0 while an action plays. Like the scene, it names the whole-body kinds this rig cannot
    // perform.
    if (idleDrive)
      natural.setIdleDrive({ ...idleDrive.drive, unreachable: idleKindsOutOfReach(body.capabilities) })
    let spoken: typeof cues.speaking = null
    natural.onEvent((event) => {
      if (event.kind === 'groove-lock')
        active.trace.recorder.event({ t: naturalSeconds, kind: 'marker', label: `${GROOVE_LOCK_MARKER}${event.beatsPerCycle}` })
    })
    if (claim)
      body.registerClip(CLAIM_CLIP_NAME, claim.clip)
    traceBasis.setFromRotationMatrix(new Matrix4().makeBasis(pose.right, pose.up, pose.forward)).invert()
    const detail = {
      ...dependencyVersions(),
      clock: 'director=n*1000/60 ms; Natural=n/60 s; trace wall=motion dt sum',
      hz: 60,
      grant: true,
      ik: true,
      physics: true,
      // Only named off the default, so a Bullet run's trace stays what it was.
      ...solver === 'secondary' ? { solver } : {},
      ...options.hangDegrees !== undefined ? { hangDegrees: options.hangDegrees } : {},
      physicsAffectsIK: mmd.physics?.affectsIK ?? false,
      scenarioVersion: options.scenario.version,
      textureRequests: loaded.textureRequests,
      images: false,
      bones: mmd.pmx.bones.length,
      vertices: mmd.pmx.vertices.length,
      rigidBodies: mmd.pmx.rigidBodies.length,
      joints: mmd.pmx.joints.length,
      ikChains: mmd.pmx.bones.filter(bone => bone.ik).length,
      ...runRecipeDetail(options),
      ...idleDrive ? idleDriveDetail(idleDrive) : {},
      ...options.scenario.music ? { music: true } : {},
      ...options.scenario.beats ? { beats: JSON.stringify(options.scenario.beats) } : {},
    }
    const source: MotionTraceSource = {
      level: 't2-3d',
      scenario: { id: options.scenario.id, class: options.scenario.class, seed: options.seed },
      gitSha: options.git.gitSha,
      dirty: options.git.dirty,
      stages: { pose: active.pipeline.poseStages.map(stage => stage.id), surface: active.pipeline.surfaceStages.map(stage => stage.id) },
      omitted,
      detail,
    }
    const runLength = runFrames(options.warmupSeconds, options.seconds)
    warmupFrames = runLength.warmupFrames
    const { frames } = runLength
    active.trace.recorder.start({
      kind: MOTION_TRACE_KIND,
      version: MOTION_TRACE_VERSION,
      source,
      rig: active.trace.rig,
      hz: 60,
      scoredFrom: warmupFrames / 60,
    })
    const initializedMs = performance.now() - initializedAt
    let nextCue = 0
    let nextBeat = 0
    const started = performance.now()
    for (frame = 0; frame < frames; frame++) {
      // Yield for interrupts without advancing pose clocks.
      if (frame % 60 === 0)
        await setImmediate(undefined, { signal: options.signal })
      naturalSeconds = frame / 60
      const scoredTime = naturalSeconds - options.warmupSeconds
      while (nextCue < timeline.length && cueDue(timeline[nextCue].at, frame, options.warmupSeconds))
        cues.apply(timeline[nextCue++], naturalSeconds)
      // A beat reaches the conductor at the first frame after it arrives, as the stage hands a detected beat on.
      while (nextBeat < beats.length && beats[nextBeat].at <= scoredTime + 1e-9)
        stage.conductor.beat(beats[nextBeat++].intervalSeconds)
      cues.step(naturalSeconds)
      // The library acts her speech with beats on its stresses, which the app reads from the audio before it plays.
      if (cues.speaking !== spoken) {
        spoken = cues.speaking
        const elapsed = spoken ? naturalSeconds - spoken.start : 0
        body.speechActing?.speak(spoken ? spoken.cue.emphasis.flatMap(peak => peak.at >= elapsed ? [{ in: peak.at - elapsed, strength: peak.strength }] : []) : null)
      }
      // Scripted presence must still reach stance diagnostics, through the same mind answer as the app.
      if (cues.performance.away !== stage.mind.state.presence.away)
        stage.conductor.desktop([{ kind: 'presence', away: cues.performance.away, wake: null }])
      const target = look.resolve(cues.cursor)
      // The camera sits straight ahead of the head at the scenario's look distance, as the app's camera faces her.
      const camera = look.resolve({ x: 0, y: 0 })?.target ?? null
      // The chat panel resolves like a held cursor: Natural takes its head-width point, the body its world point.
      const panel = cues.chat?.target ? look.resolve(cues.chat.target) : null
      chat = cues.chat && panel ? { ...cues.chat, target: panel.cursor } : cues.chat
      points = camera ? { cursor: target?.target ?? null, chat: panel?.target ?? null, camera } : null
      cursor = target?.cursor ?? null
      // Before the frame: inside it the director would decide once more with the cancelled goal.
      if (cues.goalCancelled) {
        stance.clearGoal()
        cues.goalCancelled = false
      }
      // The stage assembly's frame: the director and the body's goal, Natural's errands, the stance marker, then this
      // run's trace wall, channels, score flag, claim fade and fault frame, and the pipeline step.
      active.frame({ delta: motion3dStep, naturalSeconds, directorMs: frame * 1000 / 60 })
      recorder?.stepped()
      options.onFrame?.(frame, mmd.mesh)
      // Gait is evaluated inside the pose stages; channels must describe this frame.
      if (metrics.scored && loaded.secondary)
        boneStretch = Math.max(boneStretch, loaded.secondary.stats().boneStretch)
      if (metrics.scored)
        metrics.sample(body.diagnostics, body.ownership(), claim && claimAction && claimAction.getEffectiveWeight() > 0 ? claim.expected(claimAction.time, traceBasis) : null)
    }
    const wallMs = performance.now() - started
    active.trace.recorder.stop()
    const drained = active.trace.recorder.drain()
    if (!drained.header || !drained.events)
      throw new TypeError('Full motion trace drain must include its header and events')
    const trace: MotionTraceV1 = { ...drained.header, rot: drained.rot, root: drained.root, channels: drained.channels, events: drained.events }
    const summary = metrics.finish({
      model: modelKey,
      scenario: { ...source.scenario, seed: options.seed, seconds: options.seconds, warmupSeconds: options.warmupSeconds },
      provenance: { ...detail, assetSha256: loaded.assetSha256, gitSha: options.git.gitSha, dirty: options.git.dirty, initializedMs, omitted: omitted.join(',') },
      poseStages: source.stages.pose,
      wallMs,
      simulatedSeconds: frames / 60,
      collisions: body.diagnostics.performance?.collision ?? { count: 0, last: null },
      corrector: { ...body.diagnostics.performance?.corrector ?? { capHits: 0, guardScans: 0 }, holds: body.diagnostics.performance?.collision.count ?? 0 },
      clipBones: claim ? CLAIM_TRACE_BONES.map(([, child]) => child) : null,
    })
    if (loaded.secondary) {
      const { updates, substeps } = loaded.secondary.stats()
      summary.solver = { report: loaded.secondary.report, updates, substeps }
    }
    // The body model the run's body built, read once the run is over; the secondary report names garments by it.
    const bodyModel = body.bodyModel && { garments: body.bodyModel.model.garments, simulated: body.bodyModel.source.simulated }
    return { trace, summary, boneStretch: loaded.secondary ? boneStretch : null, pose: recorder?.finish({ source, assetSha256: loaded.assetSha256, hz: trace.hz, scoredFrom: trace.scoredFrom }) ?? null, bodyModel, pmx: mmd.pmx, geometry: mmd.mesh.geometry }
  }
  finally {
    assembly?.dispose()
    pipeline?.dispose()
    mixer.stopAllAction()
    mixer.uncacheRoot(mmd.mesh)
    loaded.dispose()
  }
}
