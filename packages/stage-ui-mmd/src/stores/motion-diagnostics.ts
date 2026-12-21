import type { BroadcastChannelEmitOptions } from '@moeru/eventa/adapters/broadcast-channel'
import type { ClipMaskGroup } from '@proj-airi/motion-driver-humanoid/clip-mask'
import type { ClipKind, ClipLayer, ClipMetaNote } from '@proj-airi/motion-driver-humanoid/clip-meta'
import type { LibraryActReading, TravelStatus } from '@proj-airi/motion-driver-humanoid/library'
import type { GaitBaseline, LocomotionFrame } from '@proj-airi/motion-driver-humanoid/locomotion'
import type { BodyCapabilities } from '@proj-airi/motion-driver-humanoid/performance'
import type { BodyLocomotionReason } from '@proj-airi/motion-driver-humanoid/types'
import type { EmotionHold } from '@proj-airi/stage-shared/expression-performance'
import type { PlacementRect } from '@proj-airi/stage-shared/stage-placement'
import type { StageModelMeasure } from '@proj-airi/stage-shared/stage-world'

import type { MMDPhysicsBackend, MMDPhysicsSnapshot } from '../composables/mmd/animation-manager'
import type { FrameMeasurement, MMDFrameRing, StageTiming } from '../composables/mmd/frame-metrics'
import type { MMDOverlayFlags } from '../composables/mmd/overlay-flags'
import type { MMDRigProfile } from '../composables/mmd/rig'
import type { MMDStanceDiagnostics } from '../composables/mmd/stance'
import type { TravelGoalEnd } from '../composables/mmd/travel-stage-host'
import type { MMDMotionTraceCommand, MMDMotionTraceSnapshot, MMDMotionTraceSource } from './motion-trace'
import type { MMDRoamMode } from './performance-settings'

import { createContext, defineEventa } from '@moeru/eventa'
import { createContext as createBroadcastChannelContext } from '@moeru/eventa/adapters/broadcast-channel'
import { WALK_URGENCY } from '@proj-airi/motion-driver-humanoid/types'
import { GaitBaselineSchema } from '@proj-airi/stage-shared/character-state'
import { defineStore } from 'pinia'
import { onScopeDispose, ref, shallowRef } from 'vue'

import * as v from 'valibot'

import { MMDFrameMetrics, MMDUsageTotals } from '../composables/mmd/frame-metrics'
import { isMMDOverlayFlags, mmdOverlayFlagNames, mmdOverlaysOff } from '../composables/mmd/overlay-flags'
import { MMDMotionTrace } from './motion-trace'

/** The lab turns stage overlays on or off in every window. Not persisted: a reloaded stage starts with them off. */
export const mmdOverlaySetEvent = defineEventa<Partial<MMDOverlayFlags>>('eventa:event:mmd:motion-diagnostics:overlay:set')

export interface MMDMotionSnapshot {
  loadedModelKey: string | null
  driver: 'natural' | 'classic'
  fps: { last: number, mean60s: number }
  timings: Record<string, StageTiming>
  /** The rig profile; `capabilities` is the body performer's load-time gesture, head-clearance, clasp, hair-tuck, hand-inspect and self-touch result, null without a performer. */
  rig: (MMDRigProfile & { capabilities: BodyCapabilities | null }) | null
  /** `held` is the emotion the scene held in the last Natural frame. */
  natural: { events: number, energy: number, headYaw: number, held: EmotionHold | null } | null
  /**
   * Foot contact in model units: each foot's error from where it stood, the share of feet planted, and, appended, the
   * point each planted foot stands on (heel, also while flat, or ball; null in the air) while matched library travel
   * plants them, or null while the generated feet do.
   */
  feet: { maxError: number, errorL: number, errorR: number, contact: number, pivots: Record<'left' | 'right', 'heel' | 'ball' | null> | null } | null
  lookAt: { target: { x: number, y: number, z: number } | null, yaw: number, pitch: number, turning: boolean, turns: number } | null
  /**
   * The body director. `stanceReason` explains the stance; `reason` is the locomotion reason of the goal in progress
   * (`approach-chat`, `approach-cursor`, `return-home`, `wander`, `tool`, `debug`, `enter-stage`, or `stay`).
   */
  /** `centerY` is the センター bone's Y in model units (mesh space), independent of the view scale. */
  director: (MMDStanceDiagnostics & { clockOffsetMs: number, centerY: number | null }) | null
  touch: { lastRegion: string | null, hitBody: boolean, petActive: boolean, headScreenPoint: { x: number, y: number } | null, events: number } | null
  /** `physics` is the service the scene installed, null before it has; QA reads it to prove which backend ran. */
  animation: { idle: string | null, currentAction: string | null, actionsStarted: number, layer: { seq: number, name: string, state: 'playing' | 'finished' } | null, physics: MMDPhysicsSnapshot | null }
  /**
   * The action layer. `performing` is the clip the director accepted (`name` is its clip name), `refusal` and
   * `retryAfterMs` the last refused request, and `drops` count ACT action labels the scene did not play.
   */
  action: {
    performing: { name: string, layer: 'full' | 'upper', phase: 'settling' | 'playing', seq: number } | null
    lastActionSeq: number
    refusal: MMDStanceDiagnostics['actionRefusal']
    retryAfterMs: number | null
    drops: { unknown: number, notExposed: number, notGesture: number, superseded: number }
  }
  /**
   * The imported clips of the loaded model with their effective kind and layer; `downgraded` marks a gesture override
   * that forced a full clip onto the upper layer, and `notes` are the derivation notes (why a clip is `unusable`).
   */
  clips: Array<{ name: string, kind: ClipKind, layer: ClipLayer, loop: boolean, label: string | null, exposed: boolean, downgraded: boolean, notes: ClipMetaNote[] }>
  /** Stage mode only: the character's projected rect in work-area DIP, with the root at its current x. */
  characterPlacement: PlacementRect | null
  /**
   * Stage mode only: the measured model height, foot baseline and half width in model units, which the host calibrates
   * the camera and insets the ground line from, and the sole reserve (appended), which raises the floor row.
   */
  stageModel: StageModelMeasure | null
  measurement: FrameMeasurement | null
  /**
   * The gait, in world units on the ground line. `skate` is the largest per-frame horizontal world movement of a planted
   * ankle (0 when feet stay planted), `leashClamps` counts ticks on which the reach leash shortened root travel,
   * `enabled` is false while a clip owns the body, and `skateContact` is `skate` measured at each planted foot's contact
   * point (heel, ankle when flat, or ball), which equals `skate` while the feet stay flat.
   */
  locomotion: {
    mode: LocomotionFrame['mode']
    position: { x: number, z: number }
    yaw: number
    goalX: number | null
    reason: BodyLocomotionReason | null
    urgency: number | null
    speed: number
    phase: number
    weight: number
    skate: number
    leashClamps: number
    enabled: boolean
    skateContact: number
    /** The largest per-frame `skateContact` since the previous published snapshot, model units per frame. */
    skateContactPeak: number
    /**
     * Who walks her: `generated` is the procedural gait, `library` is matched library travel on the desktop stage, where
     * `phase` and `leashClamps` read 0 and `skate` is measured where each planted foot pivots.
     */
    source: 'generated' | 'library'
    /**
     * Appended. Under `library`, the travel performer's ordinary attention: whether it turns her toward what she attends
     * to rather than along her way, whether its eyes lead toward a new goal far round her (`leading`, issue 465), and the
     * eye and head yaw it shows, degrees toward her left. Null for `generated`.
     */
    attention: { looking: boolean, leading: boolean, eyeYawDeg: number, headYawDeg: number } | null
    /**
     * Appended. Within this distance of a goal the director counts her as there, model units, and how her last goal
     * ended (see `TravelGoalEnd`). The VRM stage host reports both; null where a scene does not.
     */
    arrivalTolerance: number | null
    goalEnd: TravelGoalEnd | null
    /**
     * Appended. Under `library`, the same pivot skate and planted-point error, model units, measured on the pose the pose
     * stages leave, before IK, grants and physics: the largest of each since the previous published snapshot. Beside the
     * final `skateContactPeak` and `feet.maxError` it tells a foot the pose moved from one the solve after it moved. Null
     * for `generated`.
     */
    posed: { skatePeak: number, errorPeak: number } | null
  } | null
  /**
   * The arm rest layer. `weight` is one minus the larger arm ownership, `owned` the clip ownership per group (0-1),
   * `penetration` the deepest arm capsule-radius overlap of a hard volume of the body model in model units
   * (the gate: 0), `clothContact` the deepest centerline overlap of a dynamic cloth body (information only), `hangDeg`
   * the rest upper-arm hang in effect (the body model's rest, or the debug override), and `handBelowHip`
   * whether both hand bones sit below the hips bone. Appended: `bodyModel` summarises the body model the arms clear.
   * The VRM stage measures its final skeleton against the same body model and publishes here too; a reading its model
   * cannot give is null, never 0 (`VRMArms`).
   */
  arms: {
    weight: number
    owned: { leftArm: number, rightArm: number, leftFingers: number, rightFingers: number }
    penetration: { left: number, right: number }
    /** Null when the model has no simulated cloth to measure. */
    clothContact: { left: number, right: number } | null
    hangDeg: number
    handBelowHip: boolean
    /** Deepest arm overlap of a kinematic head or neck body per side, in model units, after physics; null without such bodies. */
    headPenetration: { left: number, right: number } | null
    /** The performer's arm collision correction in effect per side, in degrees; null where no corrector poses the arms. */
    correctionDeg: { left: number, right: number } | null
    /**
     * The body model: counts of its hard volumes, garments and pinched garments, the rest abduction per side in
     * degrees, what limited each side's rest, the volumes the rest solve shrank, and the arm collision setup's status,
     * which is null until the model gets its physics.
     */
    bodyModel: {
      volumes: number
      garments: number
      pinchedGarments: number
      restAbductDeg: { left: number, right: number }
      restLimit: { left: 'volume' | 'garment' | null, right: 'volume' | 'garment' | null }
      shrunkVolumes: number
      armCollisions: 'applied' | 'no-arm-bodies' | 'no-soft-garments' | 'no-free-group' | null
    } | null
  } | null
  /** The overlay flags the stage draws, so a lab opened after a toggle shows the stage's state. */
  overlays: MMDOverlayFlags
  /**
   * Stage mode only: the calibration the stage world was built from. `unitsPerDip` converts work-area DIP to model
   * units on the floor line, `floorRowDip` is the floor line's work-area row, `ground` the reachable x range in model
   * units, `homeX` the resting root x and `characterHeightDip` the configured character height.
   */
  world: { unitsPerDip: number, floorRowDip: number, ground: { minX: number, maxX: number }, homeX: number, characterHeightDip: number, originX: number, reach: { minX: number, maxX: number }[] | null } | null
  /** The body's clip ownership per mask group (0-1) while the Natural driver runs; `arms.owned` repeats the arm groups. */
  ownership: Record<ClipMaskGroup, number> | null
  trace: MMDMotionTraceSnapshot | null
  /** Whether the loaded rig may walk, from the shared calibration when it loaded, or why not; null without a body. */
  travel: TravelStatus | null
  /**
   * The body performer while the Natural driver runs. `tick` counts 120 Hz ticks since its reset; `layers` maps each
   * performance layer to 1 on or 0 off; `support` is the weight support, +1 on the right foot; `shift` the scheduled
   * support target and remaining dwell; `breath` the speech chest lift and phrase inhale count; `gaze` the goal kind,
   * the last planned shift and the eye, head and trunk angles in degrees with the shift and body blink counts;
   * `correctionDeg` the arm collision correction; `collision` the count of ticks on which an arm had no clear pose and
   * kept its previous one, with the latest side, depth and tick. Appended: `corrector` counts the arm ticks on which the
   * 6 degree cap bounded a projection and on which the guard scan began; `writeDeviationRad` the largest angle this
   * frame between a written local rotation and the clean pose per written group; `gestureActivation` the weight gesture
   * layers applied to each arm; `arms` the nine displayed arm angles per side and their rest values, in degrees.
   */
  performance: {
    tick: number
    layers: Record<string, number>
    support: number
    shift: { target: number, dwellS: number }
    breath: { speechLift: number, inhales: number }
    gaze: { kind: 'sustained' | 'free' | 'travel', shiftDeg: number, eyeDeg: number, headDeg: number, trunkDeg: number, shifts: number, blinks: number }
    correctionDeg: { left: number, right: number }
    collision: { count: number, last: { side: 'left' | 'right', depth: number, tick: number } | null }
    corrector: { capHits: number, guardScans: number }
    writeDeviationRad: { hips: number, torso: number, head: number, leftArm: number, rightArm: number, leftFingers: number, rightFingers: number }
    gestureActivation: { left: number, right: number }
    arms: { deg: { left: number[], right: number[] }, restDeg: { left: number[], right: number[] } }
  } | null
  /**
   * Appended: the library performer under Natural. `share` is how much of her standing acting it owns (0-1), `rest` the
   * library rest or travel track it plays, `act` the act that plays, and `looking` whether its attention holds a look;
   * null without a library. Appended: the act's local time in seconds, the share of its groups it owns and those groups
   * (null without an act), and the last act cut short, by which act or by `cancel`, at performer seconds, with the count
   * of such cuts (`LibraryActReading`). MMD reports its standing library here; the VRM stage reports its one performer.
   */
  library: ({ share: number, rest: string, looking: boolean } & LibraryActReading) | null
}

export type MMDMotionCommand
  = | { type: 'command', name: 'startMeasurement' | 'stopMeasurement', value?: undefined }
    | { type: 'command', name: 'setDebugFlag', value: { flag: 'disableFootContact' | 'disableLookAt', on: boolean } | { flag: 'armRestHangDeg', value: number | null } | { flag: 'physicsBackend', value: MMDPhysicsBackend } }
    | { type: 'command', name: 'advanceDirectorClock', value: number }
    | { type: 'command', name: 'setOverlay', value: Partial<MMDOverlayFlags> }
    | { type: 'command', name: 'requestGoal', value: { x: number, urgency: number } }
    | { type: 'command', name: 'setHome', value: { x: number } }
    | { type: 'command', name: 'setRoamMode', value: { mode: MMDRoamMode } }
    | { type: 'command', name: 'playClip', value: { name: string, loop?: boolean, timing?: v.InferInput<typeof MMDClipTimingFixtureSchema> } }
    | { type: 'command', name: 'stopClip', value?: undefined }
    | { type: 'command', name: 'setPerformanceLayer', value: { layer: string, enabled: boolean } }
    | { type: 'command', name: 'previewWalk', value: { baseline: GaitBaseline } }
    | MMDMotionTraceCommand

/**
 * A QA timing fixture for one clip play, in seconds from the clip start: protected `points` and closed `intervals` the
 * scene plans its time map around, the playback end of the free tail, and pace spans of source time. Development builds
 * only. It asserts no audio: the scene plans it as motion with no audio dependency.
 */
export const MMDClipTimingFixtureSchema = v.strictObject({
  points: v.optional(v.array(v.pipe(v.number(), v.finite())), []),
  intervals: v.optional(v.array(v.tuple([v.pipe(v.number(), v.finite()), v.pipe(v.number(), v.finite())])), []),
  endSeconds: v.optional(v.pipe(v.number(), v.finite())),
  pace: v.optional(v.array(v.strictObject({ start: v.pipe(v.number(), v.finite()), end: v.pipe(v.number(), v.finite()), weight: v.pipe(v.number(), v.finite()) })), []),
})
export type MMDClipTimingFixture = v.InferOutput<typeof MMDClipTimingFixtureSchema>

function isRoamMode(value: unknown): value is MMDRoamMode {
  return value === 'stay' || value === 'roam'
}

function isUrgency(value: unknown): value is number {
  return typeof value === 'number' && value >= 0 && value <= 1
}

function finiteX(value: unknown): number | null {
  return typeof value === 'object' && value !== null && 'x' in value && typeof value.x === 'number' && Number.isFinite(value.x) ? value.x : null
}

/** How far a walk preview walks, in leg lengths. */
const WALK_PREVIEW_STEPS = 3

/** The parts of a stage snapshot a walk preview reads. */
export interface WalkPreviewStage {
  readonly driver: MMDMotionSnapshot['driver']
  readonly world: { readonly ground: { readonly minX: number, readonly maxX: number } } | null
  readonly locomotion: { readonly position: { readonly x: number } } | null
  readonly rig: { readonly legLength: number | null } | null
}

/**
 * Where a walk preview walks her: up to three leg lengths from where she stands, toward the side of the ground with
 * more room. `null` when the snapshot's stage cannot walk her: no desktop stage world, no Natural body, or no rig.
 */
export function walkPreviewGoalX(snapshot: WalkPreviewStage): number | null {
  const legLength = snapshot.rig?.legLength
  if (snapshot.driver !== 'natural' || !snapshot.world || !snapshot.locomotion || !legLength)
    return null
  const x = snapshot.locomotion.position.x
  const { minX, maxX } = snapshot.world.ground
  const room = Math.max(maxX - x, x - minX)
  const direction = maxX - x >= x - minX ? 1 : -1
  return x + direction * Math.min(room, WALK_PREVIEW_STEPS * legLength)
}

function isSnapshotMessage(data: unknown): data is { type: 'snapshot', snapshot: MMDMotionSnapshot } {
  return typeof data === 'object' && data !== null && 'type' in data && data.type === 'snapshot'
    && 'snapshot' in data && typeof data.snapshot === 'object' && data.snapshot !== null && 'loadedModelKey' in data.snapshot
}

function isRawMessage(data: unknown): boolean {
  return typeof data === 'object' && data !== null && 'type' in data && (data.type === 'command' || data.type === 'snapshot' || data.type === 'trace')
}

export const useMMDMotionDiagnostics = defineStore('mmd-motion-diagnostics', () => {
  const channel = typeof BroadcastChannel === 'undefined'
    ? undefined
    : new BroadcastChannel('airi-stores-stage-ui-mmd-motion-diagnostics')
  let metrics = new MMDFrameMetrics()
  /** Usage a replaced metrics instance recorded since the last drain; the next `drainUsage` carries it. */
  const pendingUsage = new MMDUsageTotals()
  const trace = new MMDMotionTrace(message => channel?.postMessage(message))
  let warned = false
  /**
   * `armRestHangDeg` is the rest upper-arm angle below horizontal for QA, 0-90; null keeps the default.
   * `physicsBackend` is the physics service of the next model load; development builds only (see `MMDAnimationManagerOptions`).
   */
  const debugFlags = ref<{ disableFootContact: boolean, disableLookAt: boolean, armRestHangDeg: number | null, physicsBackend: MMDPhysicsBackend }>({ disableFootContact: false, disableLookAt: false, armRestHangDeg: null, physicsBackend: 'bullet' })
  const directorClockOffsetMs = ref(0)
  const overlays = shallowRef<MMDOverlayFlags>({ ...mmdOverlaysOff })
  /** The latest walk goal from the lab; a new `seq` marks a new request, even to the same x. */
  const goalRequest = shallowRef<{ seq: number, x: number, urgency: number } | null>(null)
  /** Home x set from the lab; todo 12's director reads it as its home spot. */
  const homeX = ref<number | null>(null)
  /** The roam mode the lab asked for; the stage writes it to the `mmd` store's `roamMode` setting. */
  const roamModeRequest = shallowRef<{ seq: number, mode: MMDRoamMode } | null>(null)
  /**
   * The latest lab clip request; a new `seq` marks a new request, and `name: null` is a stop. The stage queues it on the
   * director as a `debug` request; `loop` unset keeps the clip's own loop setting.
   */
  const clipRequest = shallowRef<{ seq: number, name: string | null, loop: boolean | undefined, timing?: MMDClipTimingFixture } | null>(null)
  /** The latest lab request to turn one performance layer on or off; a new `seq` marks a new request. */
  const performanceLayerRequest = shallowRef<{ seq: number, layer: string, enabled: boolean } | null>(null)
  /** The card editor's latest walk preview; a new `seq` marks a new preview, which the stage walks with `baseline`. */
  const walkPreview = shallowRef<{ seq: number, baseline: GaitBaseline } | null>(null)
  /** Set once this window's stage publishes; a stage window never mirrors another window's snapshots. */
  let publisher = false
  const snapshot = shallowRef<MMDMotionSnapshot>({
    loadedModelKey: null,
    driver: 'classic',
    fps: { last: 0, mean60s: 0 },
    timings: {},
    rig: null,
    natural: null,
    feet: null,
    lookAt: null,
    director: null,
    touch: null,
    animation: { idle: null, currentAction: null, actionsStarted: 0, layer: null, physics: null },
    action: { performing: null, lastActionSeq: 0, refusal: null, retryAfterMs: null, drops: { unknown: 0, notExposed: 0, notGesture: 0, superseded: 0 } },
    clips: [],
    characterPlacement: null,
    stageModel: null,
    measurement: null,
    locomotion: null,
    arms: null,
    overlays: { ...mmdOverlaysOff },
    world: null,
    ownership: null,
    trace: null,
    travel: null,
    performance: null,
    library: null,
  })

  function warn() {
    if (warned)
      return
    warned = true
    console.warn('[mmd] ignored unknown or malformed diagnostics command')
  }

  /** Boundary parser for the plan's raw BroadcastChannel command protocol. */
  function receive(data: unknown, remote = false): void {
    if (typeof data !== 'object' || data === null || !('type' in data) || data.type !== 'command')
      return
    if (!('name' in data)) {
      warn()
      return
    }
    const value = 'value' in data ? data.value : undefined
    switch (data.name) {
      case 'startMeasurement':
        if (trace.snapshot()?.state === 'recording')
          break
        metrics.startMeasurement()
        break
      case 'stopMeasurement':
        metrics.stopMeasurement()
        break
      case 'setDebugFlag':
        if (typeof value === 'object' && value !== null && 'flag' in value && value.flag === 'armRestHangDeg' && 'value' in value) {
          const degrees = value.value
          if (degrees !== null && (typeof degrees !== 'number' || !(degrees >= 0) || !(degrees <= 90))) {
            warn()
            return
          }
          debugFlags.value.armRestHangDeg = degrees
          break
        }
        if (typeof value === 'object' && value !== null && 'flag' in value && value.flag === 'physicsBackend' && 'value' in value) {
          if (value.value !== 'bullet' && value.value !== 'secondary') {
            warn()
            return
          }
          debugFlags.value.physicsBackend = value.value
          break
        }
        if (typeof value !== 'object' || value === null || !('flag' in value) || !('on' in value)
          || (value.flag !== 'disableFootContact' && value.flag !== 'disableLookAt') || typeof value.on !== 'boolean') {
          warn()
          return
        }
        debugFlags.value[value.flag] = value.on
        break
      case 'advanceDirectorClock':
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          warn()
          return
        }
        directorClockOffsetMs.value += value
        break
      case 'setOverlay':
        if (!isMMDOverlayFlags(value)) {
          warn()
          return
        }
        overlays.value = { ...overlays.value, ...value }
        break
      case 'requestGoal': {
        const x = finiteX(value)
        if (x === null || typeof value !== 'object' || value === null || !('urgency' in value) || !isUrgency(value.urgency)) {
          warn()
          return
        }
        goalRequest.value = { seq: (goalRequest.value?.seq ?? 0) + 1, x, urgency: value.urgency }
        break
      }
      case 'setHome': {
        const x = finiteX(value)
        if (x === null) {
          warn()
          return
        }
        homeX.value = x
        break
      }
      case 'setRoamMode': {
        if (typeof value !== 'object' || value === null || !('mode' in value) || !isRoamMode(value.mode)) {
          warn()
          return
        }
        roamModeRequest.value = { seq: (roamModeRequest.value?.seq ?? 0) + 1, mode: value.mode }
        break
      }
      case 'playClip': {
        if (typeof value !== 'object' || value === null || !('name' in value) || typeof value.name !== 'string' || value.name === '') {
          warn()
          return
        }
        const loop = 'loop' in value ? value.loop : undefined
        if (loop !== undefined && typeof loop !== 'boolean') {
          warn()
          return
        }
        const timing = 'timing' in value && value.timing !== undefined ? v.safeParse(MMDClipTimingFixtureSchema, value.timing) : null
        if (timing && !timing.success) {
          warn()
          return
        }
        clipRequest.value = timing
          ? { seq: (clipRequest.value?.seq ?? 0) + 1, name: value.name, loop, timing: timing.output }
          : { seq: (clipRequest.value?.seq ?? 0) + 1, name: value.name, loop }
        break
      }
      case 'stopClip':
        clipRequest.value = { seq: (clipRequest.value?.seq ?? 0) + 1, name: null, loop: undefined }
        break
      case 'setPerformanceLayer':
        if (typeof value !== 'object' || value === null || !('layer' in value) || typeof value.layer !== 'string' || value.layer === ''
          || !('enabled' in value) || typeof value.enabled !== 'boolean') {
          warn()
          return
        }
        performanceLayerRequest.value = { seq: (performanceLayerRequest.value?.seq ?? 0) + 1, layer: value.layer, enabled: value.enabled }
        break
      case 'previewWalk': {
        const baseline = typeof value === 'object' && value !== null && 'baseline' in value ? v.safeParse(GaitBaselineSchema, value.baseline) : null
        if (!baseline?.success) {
          warn()
          return
        }
        walkPreview.value = { seq: (walkPreview.value?.seq ?? 0) + 1, baseline: baseline.output }
        break
      }
      case 'startTrace':
      case 'markTrace':
      case 'stopTrace':
      case 'drainTrace':
        if (remote && !publisher)
          return
        trace.receive(data.name, value, metrics.measurement()?.state === 'running')
        break
      default:
        warn()
    }
  }

  // NOTICE:
  // Raw command and snapshot messages share this channel, so this earlier listener stops them before Eventa.
  // The Eventa adapter logs a parse error for every non-Eventa message.
  // Source: `restoreInner` in node_modules/@moeru/eventa/dist/internal-*.mjs; the Live2D store does the same.
  // Remove when the raw BroadcastChannel command protocol moves to Eventa contracts.
  function onMessage(event: MessageEvent<unknown>) {
    if (!isRawMessage(event.data))
      return
    event.stopImmediatePropagation()
    if (isSnapshotMessage(event.data)) {
      if (!publisher) {
        snapshot.value = event.data.snapshot
        mirrorOverlays(event.data.snapshot.overlays)
      }
      return
    }
    receive(event.data, true)
  }
  channel?.addEventListener('message', onMessage)
  const { context, dispose } = channel
    ? createBroadcastChannelContext(channel)
    : { context: createContext<undefined, BroadcastChannelEmitOptions>(), dispose: () => {} }
  context.on(mmdOverlaySetEvent, ({ body }) => {
    if (body)
      overlays.value = { ...overlays.value, ...body }
  })
  onScopeDispose(() => {
    trace.setSource(null)
    dispose()
    channel?.removeEventListener('message', onMessage)
    channel?.close()
  })

  /** A mirroring window adopts the stage's flags; an equal set is left alone so the toggles do not re-render at 10 Hz. */
  function mirrorOverlays(flags: MMDOverlayFlags): void {
    if (mmdOverlayFlagNames.some(flag => overlays.value[flag] !== flags[flag]))
      overlays.value = { ...flags }
  }

  /** Turns stage overlays on or off in every window over the Eventa contract. */
  function setOverlays(patch: Partial<MMDOverlayFlags>): void {
    void context.emit(mmdOverlaySetEvent, patch)
  }

  function publish(state: Partial<MMDMotionSnapshot> = {}): void {
    publisher = true
    snapshot.value = {
      ...snapshot.value,
      ...state,
      fps: metrics.fps(),
      timings: metrics.timings(),
      measurement: metrics.measurement(),
      trace: trace.snapshot(),
      overlays: overlays.value,
    }
    channel?.postMessage({ type: 'snapshot', snapshot: snapshot.value })
  }

  /** Local callers and remote windows use the same command parser. */
  function command(message: MMDMotionCommand): void {
    receive(message)
    channel?.postMessage(message)
  }

  /**
   * Walks the stage character a few steps with `baseline` in place of her card's, for a card editor's preview. Returns
   * false, and sends nothing, when the last snapshot shows no stage that can walk her (see {@link walkPreviewGoalX}).
   */
  function previewWalk(baseline: GaitBaseline): boolean {
    const x = walkPreviewGoalX(snapshot.value)
    if (x === null)
      return false
    command({ type: 'command', name: 'previewWalk', value: { baseline } })
    command({ type: 'command', name: 'requestGoal', value: { x, urgency: WALK_URGENCY } })
    return true
  }

  return {
    snapshot,
    debugFlags,
    directorClockOffsetMs,
    overlays,
    goalRequest,
    homeX,
    roamModeRequest,
    clipRequest,
    performanceLayerRequest,
    walkPreview,
    publish,
    command,
    previewWalk,
    setOverlays,
    setMetrics: (next: MMDFrameMetrics) => {
      metrics.drainUsage(pendingUsage)
      metrics = next
    },
    /**
     * Replaces `target`'s totals with the frame and stage usage since the previous drain, including frames recorded
     * before a metrics swap, and resets them. Returns whether the window held a frame, that is, whether an MMD scene ran.
     */
    drainUsage: (target: MMDUsageTotals): boolean => {
      target.reset()
      target.addFrom(pendingUsage)
      pendingUsage.reset()
      metrics.drainUsage(target)
      return target.frames > 0
    },
    /** Copies the current metrics' per-frame ring; frames from before a metrics swap are not kept. */
    copyFrameRing: (target: MMDFrameRing): boolean => metrics.copyFrameRing(target),
    setTraceSource: (source: MMDMotionTraceSource | null) => trace.setSource(source),
    recordFrame: (delta: number) => metrics.recordFrame(delta),
    measure: (id: string, run: () => void) => metrics.measure(id, run),
    /** The host page times its alpha readback; the next published `measurement` carries the last second of samples. */
    reportReadback: (ms: number) => metrics.recordReadback(ms, performance.now()),
    /** A scene that resets its physics outside the MMD frame pipeline, as the VRM stage does on a teleport, counts it here. */
    recordPhysicsReset: () => metrics.recordPhysicsReset(),
  }
})
