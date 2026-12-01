import type { MindStage } from '@proj-airi/character-mind'
import type { GaitStyle } from '@proj-airi/motion-driver-humanoid/locomotion'
import type { MotionTraceSource, MotionTraceV1 } from '@proj-airi/motion-driver-humanoid/motion-trace'
import type { NaturalChatInput } from '@proj-airi/motion-driver-natural/natural-motion'
import type { MMDBodyPoints } from '@proj-airi/stage-ui-mmd/composables/mmd/body/attention'
import type { LayerFade } from '@proj-airi/stage-ui-mmd/composables/mmd/layer-fade'
import type { SkinnedMesh } from 'three'

import type { RunGitState } from '../../evidence/run'
import type { Motion3dScenario } from '../scenarios'

import process from 'node:process'

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { setImmediate } from 'node:timers/promises'

import { CharacterMind, idleOrderOf, MindHost } from '@proj-airi/character-mind'
import { NO_BODY_REFRACTORY, NO_WORLD_BODY_INPUT } from '@proj-airi/motion-driver-humanoid/director'
import { GAIT_STYLE_KEYS, NEUTRAL_GAIT_STYLE } from '@proj-airi/motion-driver-humanoid/locomotion'
import { LOCOMOTION_MODE_CODES, MOTION_TRACE_KIND, MOTION_TRACE_VERSION } from '@proj-airi/motion-driver-humanoid/motion-trace'
import { deriveSeed } from '@proj-airi/motion-driver-natural/random'
import { idleKindsOutOfReach, MMDBody } from '@proj-airi/stage-ui-mmd/composables/mmd/body'
import { resolveBodyTarget } from '@proj-airi/stage-ui-mmd/composables/mmd/body/attention'
import { MMDBodyPose } from '@proj-airi/stage-ui-mmd/composables/mmd/body/pose'
import { MMDFramePipeline } from '@proj-airi/stage-ui-mmd/composables/mmd/frame-pipeline'
import { LAYER_FADE_SECONDS, stepLayerFade } from '@proj-airi/stage-ui-mmd/composables/mmd/layer-fade'
import { createMMDMotionTraceSampler } from '@proj-airi/stage-ui-mmd/composables/mmd/motion-trace'
import { MMD_NATURAL_CAPABILITIES, MMDNaturalAdapter } from '@proj-airi/stage-ui-mmd/composables/mmd/natural/adapter'
import { readMMDRigProfile } from '@proj-airi/stage-ui-mmd/composables/mmd/rig'
import { composeMMDStages } from '@proj-airi/stage-ui-mmd/composables/mmd/stage-composition'
import { directorIdleStates, MMDStanceDirector } from '@proj-airi/stage-ui-mmd/composables/mmd/stance'
import { AnimationMixer, LoopOnce, Matrix4, Quaternion } from 'three'

import * as v from 'valibot'

import { GROOVE_LOCK_MARKER, idleDriveDetail, idleMarkerLabel } from '../idle-drive'
import { scriptBeats } from '../scenarios'
import { CLAIM_CLIP_NAME, CLAIM_TRACE_BONES, Motion3dClaimClip } from './claim-clip'
import { Motion3dCueDriver } from './cues'
import { loadHeadlessMMD } from './loader'
import { Motion3dLookTarget } from './look-target'
import { Motion3dMeasurement } from './measurement'

const motion3dStep = 1 / 60
/** The layer of the run's seed that seeds the mind. */
const mindSeedLayer = 0x6D696E64
/** Production work this level does not run; their stages keep their slots in the shared composition and do nothing. */
const omitted = ['classic-gaze', 'classic-face', 'lip-sync', 'bone-morphs', 'morphs', 'natural-face', 'touch-colliders', 'overlays', 'clip-layers', 'images', 'render']

/**
 * The run's character mind on the motion clock, hosted for the run's one stage as the app hosts it: attaching the
 * stage declares its capabilities to the mind. A scenario with `music` then tells it music plays before the first
 * frame; the stimulus draws nothing, so the idle stream's seed stays the one the first `idle` report draws. The idle
 * wake waits on the motion clock: call `wakeDue` before each frame.
 */
export function createRunnerMind(options: Pick<Motion3dRunOptions, 'seed' | 'scenario'>, clock: () => number, stage: MindStage) {
  const mind = new CharacterMind({ seed: deriveSeed(options.seed, mindSeedLayer), clock })
  let wake: { atMs: number, fire: () => void } | null = null
  const host = new MindHost(mind, (atMs, fire) => {
    const armed = { atMs, fire }
    wake = armed
    return () => {
      if (wake === armed)
        wake = null
    }
  })
  const handle = host.attach(stage)
  if (options.scenario.music)
    mind.receive({ kind: 'music', playing: true })
  return {
    mind,
    handle,
    /** Sends the idle wake when the motion clock reached it. */
    wakeDue(nowMs: number) {
      if (wake === null || wake.atMs > nowMs)
        return
      const due = wake
      wake = null
      due.fire()
    },
  }
}

const recordedMoodSchema = v.strictObject({ valence: v.number(), arousal: v.number(), tension: v.number() })
const recordedWalkStyleSchema = v.record(v.picklist(GAIT_STYLE_KEYS), v.number())

/** The walk style, mood, energy and pep overrides a run recorded in its trace source detail, so a replay can reproduce it. */
export function recordedOverrides(detail: MotionTraceSource['detail']): Pick<Motion3dRunOptions, 'walkStyle' | 'mood' | 'energy' | 'pep'> {
  return {
    walkStyle: typeof detail.walkStyle === 'string' ? { ...NEUTRAL_GAIT_STYLE, ...v.parse(recordedWalkStyleSchema, JSON.parse(detail.walkStyle)) } : null,
    mood: typeof detail.mood === 'string' ? v.parse(recordedMoodSchema, JSON.parse(detail.mood)) : null,
    energy: typeof detail.energy === 'number' ? detail.energy : null,
    pep: typeof detail.pep === 'number' ? detail.pep : 0,
  }
}

export interface Motion3dRunOptions {
  readonly model: string
  readonly scenario: Motion3dScenario
  readonly seed: number
  readonly seconds: number
  readonly warmupSeconds: number
  /**
   * `off` sets no idle drive, so Natural's idle scheduler stays inert (the acts-off pair of `lab:motion3d report idle-acts`), and
   * is recorded in the trace source as `acts: 'off'`; `on` records nothing, so existing traces stay byte-identical. On a
   * scenario without an idle drive the switch changes nothing but that record.
   */
  readonly acts: 'on' | 'off'
  /** A walk style the body walks with instead of its own; recorded in the trace source when set. */
  readonly walkStyle?: GaitStyle | null
  /** A mood the body reads instead of Natural's until a scenario's first `mood` cue; recorded in the trace source when set. */
  readonly mood?: { readonly valence: number, readonly arousal: number, readonly tension: number } | null
  /** The user energy until the scenario's first `energy` cue; recorded in the trace source when set. */
  readonly energy?: number | null
  /** The character's pep for the whole run, 0 by default; recorded in the trace source only above 0. */
  readonly pep?: number
  readonly git: RunGitState
  readonly signal: AbortSignal
  /** Called after each pipeline step with the frame index and the posed mesh; read-only (`lab:motion3d frames` re-runs). */
  readonly onFrame?: (frame: number, mesh: SkinnedMesh) => void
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
  const loaded = await loadHeadlessMMD(options.model)
  const { mmd } = loaded
  let pipeline: MMDFramePipeline | undefined
  let gaitLimited = ''
  const mixer = new AnimationMixer(mmd.mesh)
  try {
    const modelKey = `qa-${options.seed}`
    const rig = readMMDRigProfile(mmd.pmx)
    const pose = new MMDBodyPose(mmd, rig)
    const natural = new MMDNaturalAdapter(modelKey)
    const idleDrive = options.acts === 'on' ? options.scenario.idleDrive ?? null : null
    let naturalSeconds = 0
    // The mind decides idle and cursor notice as in the app: Natural's reports go in, and its idle and cursor episode
    // intents come back as orders at the next frame. Without a drive the idle view stays dormant and the mind decides
    // no idle act.
    let bodyAway = false
    // The mind's last settle intent, which the director realises as she sits or rests.
    let settled = false
    // The host routes idle acts, errands, and settles to the stage; cues and refractories play no part in a run.
    const { mind, handle, wakeDue } = createRunnerMind(options, () => naturalSeconds * 1000, {
      capabilities: () => MMD_NATURAL_CAPABILITIES,
      perform: (intent) => {
        if (intent.kind === 'idle-act' || intent.kind === 'idle-errand')
          natural.idle(idleOrderOf(intent))
        else if (intent.kind === 'settle')
          settled = intent.settled
      },
      seed: (seed) => {
        bodyAway = seed.away ?? bodyAway
        settled = seed.settled ?? settled
      },
    })
    const perform = (intents: ReturnType<CharacterMind['receive']>) => {
      for (const intent of intents) {
        if (intent.kind === 'cursor-episode')
          natural.cursorEpisode({ requestId: intent.requestId, episode: intent.episode })
        else if (intent.kind === 'away')
          bodyAway = intent.away
      }
    }
    natural.onIdleReports(reports => handle.report(reports))
    natural.onCursorReports(reports => reports.forEach(report => perform(mind.receive({ kind: 'cursor', report }))))
    const stance = new MMDStanceDirector()
    const sampler = createMMDMotionTraceSampler(mmd, rig, pose)
    sampler.rig.id = modelKey
    sampler.rig.assetSha256 = loaded.assetSha256
    const timeline = options.scenario.timeline(options.seed, options.seconds)
    const beats = options.scenario.beats ? scriptBeats(options.seed, -options.warmupSeconds, options.seconds, options.scenario.beats).onsets : []
    // A scenario that claims an arm gets one programmatic clip on the runner's mixer, registered like an app clip.
    const claim = timeline.some(cue => cue.kind === 'clip-claim') ? new Motion3dClaimClip(pose, rig, options.seconds) : null
    const claimAction = claim ? mixer.clipAction(claim.clip) : null
    // The claim clip plays as the app's upper layer (animation-manager playLayer, stopLayer): its commands run through
    // the pipeline after the clean pose is restored, so play() captures the clean pose as the mixer's original state,
    // and its weight follows the app's smoothstep layer fade, not three's linear fadeIn.
    let claimFade: LayerFade | null = null
    let claimAmount = 0
    const cues = new Motion3dCueDriver(natural, rig.legLength ?? 0, event => sampler.recorder.event(event), claimAction && {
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
    }, act => perform(mind.receive({ kind: 'idle-play', act })))
    if (options.energy !== undefined && options.energy !== null)
      cues.energy = options.energy
    const look = new Motion3dLookTarget(mmd.mesh, pose)
    const metrics = new Motion3dMeasurement()
    let points: MMDBodyPoints | null = null
    let cursor: { x: number, y: number } | null = null
    const body = new MMDBody(mmd, rig, {
      modelKey,
      input: () => {
        // A scenario's `mood` cue replaces `--mood` from its time on.
        const mood = cues.bodyMood ?? options.mood
        return {
          enabled: true,
          rootMotion: true,
          frame: natural.bodyFrame.frame,
          intent: mood ? { ...natural.bodyFrame.intent, mood } : natural.bodyFrame.intent,
          energy: cues.energy,
          ...options.walkStyle ? { walkStyle: options.walkStyle } : {},
          stance: stance.intent?.stance,
          rest: stance.intent?.rest,
          points,
          disableFootContact: false,
          disableLookAt: false,
          stanceClips: stance.baseClips,
          dragging: false,
        }
      },
      root: { setPose: (x, yaw) => {
        mmd.mesh.position.x = x
        mmd.mesh.rotation.y = yaw
        mmd.mesh.updateMatrixWorld(true)
      } },
    })
    // Set before the first frame, as the app's scene sets it before advancing; the adapter forwards it at that advance.
    // Like the scene, it names the whole-body kinds this rig cannot perform, so both draw the same pool.
    if (idleDrive)
      natural.setIdleDrive({ ...idleDrive.drive, unreachable: idleKindsOutOfReach(body.capabilities) })
    let motionTime = 0
    body.onEvent(event => sampler.bodyEvent(event))
    natural.onEvent((event) => {
      if (event.kind === 'groove-lock')
        sampler.recorder.event({ t: naturalSeconds, kind: 'marker', label: `${GROOVE_LOCK_MARKER}${event.beatsPerCycle}` })
    })
    if (claim)
      body.registerClip(CLAIM_CLIP_NAME, claim.clip)
    let chat: NaturalChatInput | null = null
    const stages = composeMMDStages({
      body,
      host: {
        'natural': ({ dt }) => {
          // Before the advance, so an act the wake decides starts in this frame.
          wakeDue(naturalSeconds * 1000)
          natural.advance(dt, {
            performance: cues.performance,
            energy: cues.energy,
            // Scenarios run the calm default unless the run names a pep.
            pep: options.pep ?? 0,
            voice: cues.voice,
            cursor,
            chat,
            placement: null,
            emotionStrengths: {},
            traveling: body.traveling,
            // The runner applies no hold.
            heldEmotion: null,
          })
          for (const report of natural.idleBehaviours)
            sampler.recorder.event({ t: naturalSeconds, kind: 'marker', label: idleMarkerLabel(report) })
        },
        'motion-trace': (context) => {
          const gait = body.locomotionFrame
          sampler.inputs.channels.locomotionMode = gait ? LOCOMOTION_MODE_CODES[gait.mode] : 0
          sampler.inputs.channels.gaitWeight = gait?.weight ?? 0
          sampler.stage.run(context)
          for (const event of gait?.events ?? [])
            sampler.recorder.event({ t: naturalSeconds, kind: 'gait', gait: event.kind, foot: event.foot })
          // The style values the rig held below the style's ask, recorded when they change: a run on an unlimited rig has none.
          const limited = gait?.limited.join(',') ?? gaitLimited
          if (limited !== gaitLimited) {
            sampler.recorder.event({ t: naturalSeconds, kind: 'marker', label: `gait-limit ${limited || 'none'}` })
            gaitLimited = limited
          }
        },
      },
    })
    pipeline = new MMDFramePipeline({ mmd, mixer, metrics, poseStages: stages.pose, surfaceStages: stages.surface })
    if (claim)
      pipeline.registerClip(CLAIM_CLIP_NAME, claim.clip)
    const traceBasis = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(pose.right, pose.up, pose.forward)).invert()
    const detail = {
      ...dependencyVersions(),
      clock: 'director=n*1000/60 ms; Natural=n/60 s; trace wall=motion dt sum',
      hz: 60,
      grant: true,
      ik: true,
      physics: true,
      physicsAffectsIK: mmd.physics?.affectsIK ?? false,
      scenarioVersion: options.scenario.version,
      textureRequests: loaded.textureRequests,
      images: false,
      bones: mmd.pmx.bones.length,
      vertices: mmd.pmx.vertices.length,
      rigidBodies: mmd.pmx.rigidBodies.length,
      joints: mmd.pmx.joints.length,
      ikChains: mmd.pmx.bones.filter(bone => bone.ik).length,
      ...options.acts === 'off' ? { acts: 'off' } : {},
      ...options.walkStyle ? { walkStyle: JSON.stringify(options.walkStyle) } : {},
      ...options.mood ? { mood: JSON.stringify(options.mood) } : {},
      ...options.energy !== undefined && options.energy !== null ? { energy: options.energy } : {},
      // Pep 0 records nothing, so `--pep 0` and no option give byte-identical traces.
      ...options.pep ? { pep: options.pep } : {},
      ...idleDrive ? idleDriveDetail(idleDrive) : {},
      ...options.scenario.music ? { music: true } : {},
      ...options.scenario.beats ? { beats: JSON.stringify(options.scenario.beats) } : {},
    }
    const source: MotionTraceSource = {
      level: 't2-3d',
      scenario: { id: options.scenario.id, class: options.scenario.class, seed: options.seed },
      gitSha: options.git.gitSha,
      dirty: options.git.dirty,
      stages: { pose: pipeline.poseStages.map(stage => stage.id), surface: pipeline.surfaceStages.map(stage => stage.id) },
      omitted,
      detail,
    }
    const warmupFrames = Math.round(options.warmupSeconds * 60)
    const frames = Math.round((options.warmupSeconds + options.seconds) * 60)
    sampler.recorder.start({
      kind: MOTION_TRACE_KIND,
      version: MOTION_TRACE_VERSION,
      source,
      rig: sampler.rig,
      hz: 60,
      scoredFrom: warmupFrames / 60,
    })
    const initializedMs = performance.now() - initializedAt
    let nextCue = 0
    let nextBeat = 0
    let stanceReason: string | null = null
    const started = performance.now()
    for (let frame = 0; frame < frames; frame++) {
      // Yield for interrupts without advancing pose clocks.
      if (frame % 60 === 0)
        await setImmediate(undefined, { signal: options.signal })
      naturalSeconds = frame / 60
      const scoredTime = naturalSeconds - options.warmupSeconds
      while (nextCue < timeline.length && timeline[nextCue].at <= scoredTime + 1e-9)
        cues.apply(timeline[nextCue++], naturalSeconds)
      // A beat reaches the adapter at the first frame after it arrives, as the stage hands a detected beat on.
      while (nextBeat < beats.length && beats[nextBeat].at <= scoredTime + 1e-9)
        natural.beat(beats[nextBeat++].intervalSeconds)
      cues.step(naturalSeconds)
      // Scripted presence must still reach stance diagnostics, through the same mind answer as the app.
      if (cues.performance.away !== mind.state.presence.away)
        perform(mind.receive({ kind: 'presence', away: cues.performance.away, wake: null }))
      const target = look.resolve(cues.cursor)
      // The camera sits straight ahead of the head at the scenario's look distance, as the app's camera faces her.
      const camera = look.resolve({ x: 0, y: 0 })?.target ?? null
      // The chat panel resolves like a held cursor: Natural takes its head-width point, the body its world point.
      const panel = cues.chat?.target ? look.resolve(cues.chat.target) : null
      chat = cues.chat && panel ? { ...cues.chat, target: panel.cursor } : cues.chat
      points = camera ? { cursor: target?.target ?? null, chat: panel?.target ?? null, camera } : null
      cursor = target?.cursor ?? null
      if (cues.goalCancelled) {
        stance.clearGoal()
        cues.goalCancelled = false
      }
      stance.update({
        nowMs: frame * 1000 / 60,
        performance: cues.performance,
        slots: {},
        idleMotionName: '',
        isRegistered: () => false,
        idle: directorIdleStates(settled, natural.bodyFrame.intent.idle.behaviour),
        // The runner requests no clip and no tool, so no refractory of the mind ever applies.
        interaction: { away: bodyAway, attend: { untilMs: null, touchSeq: 0, chatSeq: 0, chatOpenSeq: 0 }, actionRequest: null, actionFeedback: null, refractory: NO_BODY_REFRACTORY, dragging: false },
        world: {
          ...NO_WORLD_BODY_INPUT,
          ground: rig.legLength ? { minX: -60 * rig.legLength, maxX: 60 * rig.legLength } : null,
          rootX: mmd.mesh.position.x,
          restX: body.locomotionFrame?.restX ?? null,
          locomotionMode: body.diagnostics.locomotion?.mode ?? 'idle',
          speaking: cues.voice.speaking,
          cursorX: points?.cursor?.x ?? null,
          cursorOnStage: points?.cursor != null,
          debugGoal: cues.debugGoal,
          legLength: rig.legLength ?? 0,
          seed: options.seed,
        },
      })
      if (options.scenario.recordStance && stance.diagnostics.stanceReason !== stanceReason) {
        stanceReason = stance.diagnostics.stanceReason
        sampler.recorder.event({ t: naturalSeconds, kind: 'marker', label: `stance:${stanceReason}` })
      }
      body.setLocomotionGoal(stance.intent?.locomotion ?? null)
      motionTime = frame === 0 ? 0 : motionTime + motion3dStep
      sampler.inputs.wall = motionTime
      const targetPoint = resolveBodyTarget(points, natural.bodyFrame, 'mouse', stance.intent, cues.performance.attention)?.applyQuaternion(traceBasis)
      sampler.inputs.channels = {
        voiceLevel: cues.voice.level,
        speaking: cues.voice.speaking ? 1 : 0,
        targetX: targetPoint?.x ?? Number.NaN,
        targetY: targetPoint?.y ?? Number.NaN,
        targetZ: targetPoint?.z ?? Number.NaN,
      }
      metrics.scored = frame >= warmupFrames
      // The animation manager's update: advance the layer fade, set the action and ownership weights, then step.
      if (claimAction && claimFade) {
        const { amount, done } = stepLayerFade(claimFade, Math.min(motion3dStep, 1 / 20))
        claimAmount = amount
        claimAction.weight = amount
        pipeline.clipWeightOverrides.set(CLAIM_CLIP_NAME, amount)
        if (done)
          claimFade = null
        if (done && amount === 0) {
          pipeline.enqueue(() => {
            claimAction.stop()
            pipeline?.clipWeightOverrides.delete(CLAIM_CLIP_NAME)
          })
        }
      }
      pipeline.step(motion3dStep)
      options.onFrame?.(frame, mmd.mesh)
      // Gait is evaluated inside the pose stages; channels must describe this frame.
      if (metrics.scored)
        metrics.sample(body.diagnostics, body.ownership(), claim && claimAction && claimAction.getEffectiveWeight() > 0 ? claim.expected(claimAction.time, traceBasis) : null)
    }
    const wallMs = performance.now() - started
    sampler.recorder.stop()
    const drained = sampler.recorder.drain()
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
    return { trace, summary }
  }
  finally {
    pipeline?.dispose()
    mixer.stopAllAction()
    mixer.uncacheRoot(mmd.mesh)
    loaded.dispose()
  }
}
