<script setup lang="ts">
/*
  * - Core component for loading and displaying VRM model
  * - Load model, get some geometry data for initialisation
  * - Shader injection and rendering setting
  * - Load & initialise animation
*/

import type { VRM } from '@pixiv/three-vrm'
import type { LibraryActLabel, StageTravelRequest, TouchRegion } from '@proj-airi/motion-driver-humanoid/library'
import type { PlacementRect } from '@proj-airi/stage-shared/stage-placement'
import type { StageExtent, StageWorld } from '@proj-airi/stage-shared/stage-world'
import type {
  Group,
  Material,
  Object3D,
  PerspectiveCamera,
  ShaderMaterial,
  SphericalHarmonics3,
  Texture,
  WebGLRenderer,
} from 'three'

import type { VrmFrameMeter } from '../../composables/vrm/frame-meter'
import type {
  VrmDisposeHookContext,
  VrmFrameHookContext,
  VrmHook,
  VrmLoadHookContext,
  VrmMaterialHookContext,
} from '../../composables/vrm/hooks'
import type { VrmInteractionColliderSet } from '../../composables/vrm/interaction'
import type { VRMTravelReport } from '../../composables/vrm/motion'
import type { SceneBootstrap, TrackingMode, Vec3 } from '../../stores/model-store'
import type { VrmLifecycleReason } from '../../trace'
import type { ManagedVrmInstance } from './vrm-instance-cache'

import { VRMUtils } from '@pixiv/three-vrm'
import { applyStageCamera, measureStageExtent, projectCharacterPlacement } from '@proj-airi/stage-shared/stage-world'
import { useLoop, useTresContext } from '@tresjs/core'
import { until } from '@vueuse/core'
import {
  AnimationMixer,
  Box3,
  MathUtils,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Raycaster,

  SRGBColorSpace,
  Vector3,
} from 'three'
import {
  computed,
  onMounted,
  onUnmounted,
  ref,

  shallowRef,

  toRef,
  toRefs,
  watch,

} from 'vue'

import { useVRMEyeFocusFor } from '../../composables/eye-tracking'
import {
  createIblProbeController,
  injectDiffuseIBL,
  normalizeEnvMode,
  updateNprShaderSetting,
} from '../../composables/shader/ibl'
// From stage-ui-three package
import {
  useBlink,
  useIdleEyeSaccades,
} from '../../composables/vrm/animation'
import { loadVrm } from '../../composables/vrm/core'
import { useVRMEmote } from '../../composables/vrm/expression'
import { pointAhead, turnForStage, turnForWindow } from '../../composables/vrm/facing'
import { createVrmInteractionColliders } from '../../composables/vrm/interaction'
import { resolveInternalVrmHooks } from '../../composables/vrm/internal-hooks'
import { useVRMLipSync } from '../../composables/vrm/lip-sync'
import { VRMMotion } from '../../composables/vrm/motion'
import { measureStageBounds } from '../../composables/vrm/stage-bounds'
import { useVRMMotionSettings, useVRMMotionStatus } from '../../stores/vrm-motion'
import {
  createThreeRendererMemorySnapshot,
  createVrmSceneSummarySnapshot,
  getStageThreeRuntimeTraceContext,
  isStageThreeRuntimeTraceEnabled,
  stageThreeTraceVrmDisposeEndEvent,
  stageThreeTraceVrmDisposeStartEvent,
  stageThreeTraceVrmLoadEndEvent,
  stageThreeTraceVrmLoadErrorEvent,
  stageThreeTraceVrmLoadStartEvent,
  stageThreeTraceVrmUpdateFrameEvent,
} from '../../trace'
import {
  clearManagedVrmInstance,
  stashManagedVrmInstance,
  takeManagedVrmInstance,
} from './vrm-instance-cache'

/*
  * Props:
  * - modelId: stable display model identity
  * - modelSrc: model src string to load model asset
  * - loadAnimations: TBC
  * - paused: if the animation is paused
  * - nprIrrSH: Spherical Harmonics computed from the sky box, used for IBL
  *
  * - modelOffset: The placing offset of model (x, y, z)
  * - modelRotationY: The rotation of the model (y-axis)
*/
const props = withDefaults(defineProps<{
  /** The context that creates the lip sync node. It must be the context of the played speech. */
  audioContext?: AudioContext
  /** Connects the lip sync node to the played speech and returns the disconnection. */
  connectSpeech?: (node: AudioNode) => () => void
  /** Whether speech is currently audible. Required when `connectSpeech` is set. */
  speechActive?: boolean
  cursorPosition?: { x: number, y: number }
  /** The stable identity of the last model that completed scene binding. */
  lastCommittedModelId?: string
  /** Stable display model identity. Runtime resource URLs can change across reloads. */
  modelId: string
  modelSrc?: string
  // loadAnimations?: string[]
  paused?: boolean
  /** Whether this renderer publishes its motion status and takes retries. The settings preview does not. */
  reportsMotion?: boolean

  envSelect: string
  skyBoxIntensity: number
  nprIrrSH?: SphericalHarmonics3 | null

  modelOffset: Vec3
  modelRotationY: number
  trackingMode: TrackingMode
  eyeHeight: number
  screenBoundingBox: () => { top: number, left: number, width: number, height: number }
  cameraPosition: Vec3

  camera: PerspectiveCamera
  /**
   * The desktop stage: the camera takes the stage calibration, the group stands at the stage origin with her feet on
   * the floor line, turned to face the camera, and Natural's root carries her along the floor. The saved offset and
   * rotation do not apply.
   */
  stage?: StageWorld
  /**
   * The stage host's goal and facing for the next Natural frame, from her root and gait after the last one. `cursor` is
   * the cursor beside her head in head widths, y up, for Natural's cursor notice; null while tracking owns her gaze.
   */
  travel?: (state: VRMTravelReport & { cursor: { x: number, y: number } | null }) => StageTravelRequest | null
  /**
   * Natural fixates the cursor. With tracking off she looks at it only then, so a notice is a glance that ends; with
   * tracking on, the tracking alone aims her gaze.
   */
  noticeCursor?: boolean
  /** Takes this model's frame cost while a measurement runs; see {@link VrmFrameMeter}. */
  frameMeter?: VrmFrameMeter
}>(), {
  paused: false,
  reportsMotion: true,
})
/*
  * Emits:
  * - model-core-loading-progress
  * - model-core-error
  * - model-core-ready
  *
*/
const emit = defineEmits<{
  (e: 'loadingProgress', value: number): void
  (e: 'loadStart', value: 'initial-load' | 'model-reload' | 'model-switch'): void
  (e: 'sceneBootstrap', value: SceneBootstrap): void

  (e: 'error', value: unknown): void
  (e: 'loaded', value: string): void
  /**
   * Stage mode only: her extent about the root and her foot baseline, measured standing once per model, with the model
   * URL measured; null when it goes.
   */
  (e: 'stageModel', value: { extent: StageExtent, footBaselineY: number, soleReserve: number, src: string } | null): void
  /** Stage mode only: her projected rect in work-area DIP changed. */
  (e: 'placement', value: PlacementRect): void
  /** Stage mode only: her root x in model units changed. */
  (e: 'root', value: number): void
}>()

const {
  audioContext,
  connectSpeech,
  lastCommittedModelId,
  modelId,
  modelSrc,
  // loadAnimations, // TBC
  paused,

  envSelect,
  skyBoxIntensity,
  nprIrrSH,

  modelOffset,
  modelRotationY,
  eyeHeight,

  camera,
} = toRefs(props)

// Model and scene ref
const { renderer, scene } = useTresContext()
const vrm = shallowRef<VRM>()
const vrmGroup = shallowRef<Group>()
/** Set each frame from the walk: it has taken her head back to the way, so a noticed cursor leaves her eyes too. */
const gazeReturning = shallowRef(false)
/** Height of the loaded model in world units, measured when the scene is built. */
const modelHeight = shallowRef(0)
/** Scratch for {@link headAnchor}, so a rendered frame allocates nothing. */
const headPosition = new Vector3()
const headUp = new Vector3()
const modelLoaded = ref<boolean>(false)
const interactionColliders = shallowRef<VrmInteractionColliderSet>()

let loadSequence = 0
// for eye tracking modes
const raycaster = new Raycaster()

// Animation related ref
const vrmAnimationMixer = ref<AnimationMixer>()
/** The one writer of the normalized pose: Natural or the animation mode, and the safe pose when neither loads. */
const vrmMotion = shallowRef<VRMMotion>()
/** The id of the committed model; while a replacement loads, `modelId` already names the replacement. */
const shownModelId = ref<string>()
/** The URL of the committed model; `modelSrc` can already name a replacement that is still loading. */
let shownModelSrc: string | undefined
const motionSettings = useVRMMotionSettings()
const motionStatus = useVRMMotionStatus()
const { onBeforeRender, onRender, stop, start } = useLoop()

const vrmHooks: readonly VrmHook[] = resolveInternalVrmHooks()
type VrmFrameRuntimeHook = (vrm: VRM, delta: number) => void
const vrmFrameRuntimeHook = shallowRef<VrmFrameRuntimeHook>()
let disposeBeforeRenderLoop: (() => void | undefined) | undefined

// material type with optional update function for per-frame update, used for three-vrm's MToon material and custom shader materials with IBL injection
type UpdatableMaterial = Material & {
  update?: (delta: number) => void
}

// Expressions
const blink = useBlink()
const idleEyeSaccades = useIdleEyeSaccades()
// shallowRef: the composable object must stay non-reactive, otherwise Vue
// deep-unwraps nested refs/computed (e.g. isEmoteActive) and breaks reads
// like vrmEmote.value.isEmoteActive.value in the render loop.
const vrmEmote = shallowRef<ReturnType<typeof useVRMEmote>>()
const vrmLipSync = useVRMLipSync(audioContext, connectSpeech, toRef(props, 'speechActive'))

// For sky box update
const nprProgramVersion = ref(0)
// For MToon IBL
let airiIblProbe: ReturnType<typeof createIblProbeController> | null = null
const stageThreeRuntimeTraceContext = getStageThreeRuntimeTraceContext()

function measureFrameStep(enabled: boolean, fn: () => void) {
  if (!enabled) {
    fn()
    return 0
  }

  const startedAt = performance.now()
  fn()
  return performance.now() - startedAt
}

function getRendererInstance() {
  return renderer?.instance as WebGLRenderer | undefined
}

function updateIblProbe(mode = normalizeEnvMode(envSelect.value)) {
  if (!airiIblProbe && scene.value)
    airiIblProbe = createIblProbeController(scene.value)

  airiIblProbe?.update(mode, skyBoxIntensity.value, nprIrrSH.value ?? null)
}

function toErrorMessage(error: unknown) {
  if (error instanceof Error)
    return error.message
  if (typeof error === 'string')
    return error

  try {
    return JSON.stringify(error)
  }
  catch {
    return String(error)
  }
}

function emitVrmLoadError(reason: VrmLifecycleReason, startedAt: number, error: unknown) {
  if (!isStageThreeRuntimeTraceEnabled())
    return

  stageThreeRuntimeTraceContext.emit(stageThreeTraceVrmLoadErrorEvent, {
    durationMs: performance.now() - startedAt,
    errorMessage: toErrorMessage(error),
    modelSrc: modelSrc.value,
    reason,
    rendererMemory: createThreeRendererMemorySnapshot(getRendererInstance()),
    sceneSummary: createVrmSceneSummarySnapshot({ mixer: vrmAnimationMixer.value, vrm: vrm.value }),
    ts: performance.now(),
  })
}

function invalidatePendingLoads() {
  loadSequence += 1
  return loadSequence
}

function isLoadRequestCurrent(requestId: number) {
  return loadSequence === requestId
}

function disposeDetachedVrm(detachedVrm?: VRM, detachedGroup?: Group) {
  detachedGroup?.removeFromParent()

  if (detachedVrm)
    VRMUtils.deepDispose(detachedVrm.scene as unknown as Object3D)
}

function detachVrmGroup(detachedGroup?: Group) {
  detachedGroup?.removeFromParent()
}

function createManagedVrmInstance(instance: Omit<ManagedVrmInstance, 'modelSrc' | 'scopeKey'>): ManagedVrmInstance {
  return {
    modelSrc: modelSrc.value!,
    scopeKey: getManagedVrmScopeKey(),
    ...instance,
  }
}

function getManagedVrmScopeKey() {
  return typeof window !== 'undefined' ? window.location.href : 'unknown'
}

function getActiveManagedVrmInstance(): ManagedVrmInstance | undefined {
  if (!shownModelSrc || !vrm.value || !vrmGroup.value || !vrmAnimationMixer.value || !vrmMotion.value || !vrmEmote.value)
    return undefined

  // The shown model keeps the URL it was committed from, though `modelSrc` may already request a replacement, so a
  // cleanup caches it under its own URL and a measurement names it truly.
  return {
    ...createManagedVrmInstance({
      emote: vrmEmote.value,
      group: vrmGroup.value,
      interactionColliders: interactionColliders.value!,
      mixer: vrmAnimationMixer.value,
      motion: vrmMotion.value,
      vrm: vrm.value,
    }),
    modelSrc: shownModelSrc,
  }
}

function clearActiveManagedVrmRefs() {
  vrmAnimationMixer.value = undefined
  vrmMotion.value = undefined
  shownModelId.value = undefined
  shownModelSrc = undefined
  vrmEmote.value = undefined
  vrm.value = undefined
  vrmGroup.value = undefined
  interactionColliders.value = undefined
}

/** Stage mode: how far below the group origin her soles rest, measured once per model. */
let stageFootBaselineY = 0
/** Stage mode: how far below that baseline her drawn soles may reach while she walks, as her motion read it at load. */
let stageSoleReserve = 0
/** Stage mode: the next frame measures her standing pose. */
let stageMeasurePending = false
/** Stage mode: her extent about the root once measured, and the placement last emitted. */
let stageExtent: StageExtent | undefined
let stagePlacement: { rect: PlacementRect, rootX: number } | undefined

/** Emits her projected rect and root x when either changed. */
function publishStagePlacement(rootX: number) {
  if (!props.stage || !stageExtent)
    return
  const rect = projectCharacterPlacement(props.stage.calibration, stageExtent, rootX, stageSoleReserve)
  const previous = stagePlacement
  if (previous && previous.rootX === rootX && previous.rect.x === rect.x && previous.rect.y === rect.y && previous.rect.width === rect.width && previous.rect.height === rect.height)
    return
  stagePlacement = { rect, rootX }
  emit('placement', rect)
  emit('root', rootX)
}

function applyModelTransform(group: Group, model: VRM) {
  if (props.stage) {
    group.position.set(0, -stageFootBaselineY, 0)
    turnForStage(group, model)
    return
  }
  group.position.set(
    modelOffset.value.x,
    modelOffset.value.y,
    modelOffset.value.z,
  )
  turnForWindow(group, model, MathUtils.degToRad(modelRotationY.value))
}

function applyManagedVrmInstance(instance: ManagedVrmInstance) {
  // A reload creates a new group while the saved transform can stay unchanged.
  // Apply it during every commit because the value watchers will not run again.
  stageFootBaselineY = 0
  stageExtent = undefined
  stagePlacement = undefined
  stageMeasurePending = !!props.stage
  applyModelTransform(instance.group, instance.vrm)
  vrm.value = instance.vrm
  vrmGroup.value = instance.group
  vrmAnimationMixer.value = instance.mixer
  vrmMotion.value = instance.motion
  vrmEmote.value = instance.emote
  interactionColliders.value = instance.interactionColliders
  // A commit happens only for the current load request, so `modelId` names this instance here. Until the next commit
  // it may name a replacement that is still loading.
  shownModelId.value = modelId.value
  shownModelSrc = instance.modelSrc
  // A cached instance still holds the listener of the component that made it.
  instance.motion.onStatus = () => {
    if (vrmMotion.value === instance.motion)
      publishMotionStatus()
  }
  publishMotionStatus()
  syncMotionMode()
}

function publishMotionStatus() {
  if (props.reportsMotion && vrmMotion.value && shownModelId.value)
    motionStatus.publish({ modelId: shownModelId.value, ...vrmMotion.value.status })
}

/** Plays the saved mode of the shown model; a model without a saved choice plays Natural. */
function syncMotionMode() {
  if (!vrmMotion.value || !shownModelId.value)
    return
  const mode = motionSettings.modeFor(shownModelId.value)
  vrmMotion.value.setStyle(motionSettings.styleFor(shownModelId.value))
  if (vrmMotion.value.status.mode !== mode)
    void vrmMotion.value.setMode(mode)
}

function destroyManagedVrmInstance(instance?: ManagedVrmInstance) {
  if (!instance)
    return

  instance.emote.dispose()
  instance.motion.dispose()
  instance.mixer.stopAllAction()
  instance.interactionColliders.dispose()
  disposeDetachedVrm(instance.vrm, instance.group)
}

function isManagedVrmInstanceReusable(instance: ManagedVrmInstance) {
  try {
    instance.group.updateMatrixWorld(true)
    instance.vrm.scene.updateMatrixWorld(true)
    instance.vrm.humanoid.update()
    return true
  }
  catch {
    return false
  }
}

function shouldDestroyVrmResources(reason: VrmLifecycleReason) {
  return reason === 'model-switch'
}

function shouldStashVrmResources(reason: VrmLifecycleReason) {
  return reason === 'component-unmount'
}

function updateManagedVrmMaterials(activeVrm: VRM | undefined, delta: number) {
  // NOTICE: three-vrm drives MToon per-frame uniforms, including alphaTest used by MASK cutout,
  // through material.update(delta). Our render loop updates VRM subsystems manually instead of
  // calling vrm.update(delta), so material updates must be forwarded here as well.
  activeVrm?.materials?.forEach((material) => {
    (material as UpdatableMaterial).update?.(delta)
  })
}

function runVrmLoadHooks(context: VrmLoadHookContext) {
  for (const hook of vrmHooks) {
    hook.onLoad?.(context)
  }
}

function runVrmMaterialHooks(context: VrmMaterialHookContext) {
  for (const hook of vrmHooks) {
    hook.onMaterial?.(context)
  }
}

function runVrmFrameHooks(context: VrmFrameHookContext) {
  for (const hook of vrmHooks) {
    try {
      hook.onFrame?.(context)
    }
    catch (error) {
      console.error(error)
      emit('error', error)
    }
  }
}

function runVrmFrameRuntimeHook(vrm: VRM, delta: number) {
  try {
    vrmFrameRuntimeHook.value?.(vrm, delta)
  }
  catch (error) {
    console.error(error)
    emit('error', error)
  }
}

function runVrmDisposeHooks(context: VrmDisposeHookContext) {
  for (const hook of vrmHooks) {
    try {
      hook.onDispose?.(context)
    }
    catch (error) {
      console.error(error)
      emit('error', error)
    }
  }
}

function runVrmDisposeHooksForInstance(instance: ManagedVrmInstance | undefined, reason: VrmLifecycleReason) {
  if (!instance)
    return

  runVrmDisposeHooks({
    camera: camera.value,
    reason,
    vrm: instance.vrm,
    vrmGroup: instance.group,
  })
}

function destroyManagedVrmInstanceWithHooks(instance: ManagedVrmInstance | undefined, reason: VrmLifecycleReason) {
  if (!instance)
    return

  runVrmDisposeHooksForInstance(instance, reason)
  destroyManagedVrmInstance(instance)
}

function bindManagedVrmInstanceRenderLoop() {
  disposeBeforeRenderLoop?.()

  // While a measurement runs, the meter takes each step's time, and the time from the end of this callback to the
  // after-render hook as `render`: the other components' before-render work and the draw.
  let meteredFrame = false
  let updateEndMs = 0
  const offBeforeRender = onBeforeRender(({ delta }) => {
    // Manually update VRM components in the render loop because we manage the render loop on our own.
    // See:
    // 1. https://github.com/pixiv/three-vrm/blob/2c4aac612467216e0c8e7dc4500c2fa309208cc7/packages/three-vrm-core/src/VRMCore.ts#L72-L82
    // 2. https://github.com/pixiv/three-vrm/blob/2c4aac612467216e0c8e7dc4500c2fa309208cc7/packages/three-vrm/src/VRM.ts#L49-L67
    // The meter's own work stays outside the trace's update duration.
    const meter = props.frameMeter
    const shownVrm = vrm.value
    meteredFrame = !!meter && !!shownModelId.value && !!shownVrm && meter.beginFrame(shownModelId.value, shownVrm)
    const traceStart = isStageThreeRuntimeTraceEnabled() ? performance.now() : 0
    const timed = traceStart > 0 || meteredFrame

    // The canvas resize rebuilds a symmetric frustum; the stage's off-axis one is set again before every frame.
    if (props.stage)
      applyStageCamera(camera.value, props.stage.calibration)
    let travelRequest: StageTravelRequest | null = null
    const travelMs = measureFrameStep(timed, () => {
      const motion = vrmMotion.value
      if (motion && props.travel)
        travelRequest = props.travel({ ...motion.travelRoot, walks: motion.walks, travel: motion.travelStatus, takeMeasure: () => motion.takeMeasure(), takeArms: () => motion.takeArms(), library: () => motion.library, cursor: naturalCursor() })
    })
    const motionMs = measureFrameStep(timed, () => {
      const motion = vrmMotion.value
      if (motion && props.travel)
        motion.setTravel(travelRequest)
      motion?.update(delta)
      gazeReturning.value = motion?.gazeReturning ?? false
      followEyeLead(motion)
    })
    const activeVrm = vrm.value
    const activeVrmGroup = vrmGroup.value
    const materialsMs = measureFrameStep(meteredFrame, () => updateManagedVrmMaterials(activeVrm, delta))
    const vrmFrameHookMs = measureFrameStep(timed, () => {
      if (activeVrm && activeVrmGroup) {
        runVrmFrameHooks({
          camera: camera.value,
          delta,
          vrm: activeVrm,
          vrmGroup: activeVrmGroup,
        })
      }
    })
    const vrmRuntimeHookMs = measureFrameStep(timed, () => {
      if (activeVrm)
        runVrmFrameRuntimeHook(activeVrm, delta)
    })
    const humanoidOnlyMs = measureFrameStep(timed, () => {
      activeVrm?.humanoid.update()
    })
    const footMeasureMs = measureFrameStep(timed, () => {
      // The raw bones now stand as drawn: her planted feet are measured on them.
      if (props.travel)
        vrmMotion.value?.measure()
    })
    const placementMs = measureFrameStep(meteredFrame, () => {
      if (stageMeasurePending && activeVrm && activeVrmGroup && vrmMotion.value && vrmMotion.value.status.state !== 'loading')
        measureStage(activeVrm, activeVrmGroup, vrmMotion.value.travelRoot.rootX, vrmMotion.value.soleReserve)
      if (vrmMotion.value)
        publishStagePlacement(vrmMotion.value.travelRoot.rootX)
    })
    const lookAtMs = measureFrameStep(timed, () => {
      activeVrm?.lookAt?.update?.(delta)
    })
    const isEmoteActive = vrmEmote.value?.isEmoteActive?.value ?? false

    const blinkAndSaccadeMs = measureFrameStep(timed, () => {
      // The blink controller always advances so an emote starting mid-blink
      // cannot leave the eyelid stuck; during an emote it only holds the
      // blink morph at 0 instead of driving the sine curve.
      blink.update(activeVrm, delta, { suppress: isEmoteActive })
    })
    const lipSyncMs = measureFrameStep(timed, () => {
      vrmLipSync.update(activeVrm, delta)
    })
    // Read after lipSyncMs, not before: vrmLipSync.update() is what flips
    // this flag for the current frame. Reading it earlier in the frame would
    // hand the emote a stale value from the previous frame, letting it
    // overwrite the mouth morph lip sync just wrote on the first frame of an
    // utterance.
    const isLipSyncActive = vrmLipSync.isLipSyncActive?.value ?? false
    const emoteMs = measureFrameStep(timed, () => {
      // Runs after lip sync: while speech is active the emote yields viseme
      // mouth morphs (skipVisemes), and once lip sync falls silent the emote
      // re-asserts its mouth targets over lip sync's zeroed weights. The
      // state machine keeps advancing either way, so emotion transitions and
      // the reset timeout stay in sync during long utterances.
      vrmEmote.value?.update(delta, { skipVisemes: isLipSyncActive })
    })
    const expressionMs = measureFrameStep(timed, () => {
      activeVrm?.expressionManager?.update()
    })
    const nodeConstraintMs = measureFrameStep(timed, () => {
      activeVrm?.nodeConstraintManager?.update()
    })
    const springBoneMs = measureFrameStep(timed, () => {
      activeVrm?.springBoneManager?.update(delta)
    })
    const updateMs = traceStart > 0 ? performance.now() - traceStart : 0

    if (meteredFrame && meter) {
      meter.recordStage('vrm.travel', travelMs)
      meter.recordStage('vrm.motion', motionMs)
      meter.recordStage('three-vrm.materials', materialsMs)
      meter.recordStage('vrm.frameHooks', vrmFrameHookMs)
      meter.recordStage('vrm.runtimeHook', vrmRuntimeHookMs)
      meter.recordStage('three-vrm.humanoid', humanoidOnlyMs)
      meter.recordStage('vrm.footMeasure', footMeasureMs)
      meter.recordStage('vrm.placement', placementMs)
      meter.recordStage('three-vrm.lookAt', lookAtMs)
      meter.recordStage('vrm.blink', blinkAndSaccadeMs)
      meter.recordStage('vrm.lipSync', lipSyncMs)
      meter.recordStage('vrm.emote', emoteMs)
      meter.recordStage('three-vrm.expression', expressionMs)
      meter.recordStage('three-vrm.nodeConstraint', nodeConstraintMs)
      meter.recordStage('three-vrm.springBone', springBoneMs)
    }

    if (traceStart > 0) {
      stageThreeRuntimeTraceContext.emit(stageThreeTraceVrmUpdateFrameEvent, {
        animationMixerMs: travelMs + motionMs,
        blinkAndSaccadeMs,
        deltaMs: delta * 1000,
        durationMs: updateMs,
        emoteMs,
        expressionMs,
        humanoidMs: humanoidOnlyMs + footMeasureMs,
        lipSyncMs,
        lookAtMs,
        nodeConstraintMs,
        springBoneMs,
        ts: traceStart,
        vrmFrameHookMs,
        vrmRuntimeHookMs,
      })
    }
    if (meteredFrame)
      updateEndMs = performance.now()
  }).off
  const offRender = onRender(({ delta }) => {
    if (!meteredFrame)
      return
    meteredFrame = false
    const meter = props.frameMeter
    meter?.recordStage('render', performance.now() - updateEndMs)
    meter?.recordFrame(delta)
  }).off
  disposeBeforeRenderLoop = () => {
    offBeforeRender()
    offRender()
  }
}

/**
 * Measures her standing pose on the stage, skinned, with the group at the stage origin: her extent about the root and
 * how far below the origin her soles rest. The invisible interaction colliders on her bones are left out. With the reserve her motion read at rest, the group stands her on the floor
 * line.
 */
function measureStage(model: VRM, group: Group, rootX: number, soleReserve: number) {
  stageMeasurePending = false
  stageFootBaselineY = 0
  stageSoleReserve = 0
  applyModelTransform(group, model)
  group.updateMatrixWorld(true)
  const box = measureStageBounds(model.scene, new Set(interactionColliders.value?.colliders))
  if (box.isEmpty())
    return
  const center = box.getCenter(new Vector3())
  const size = box.getSize(new Vector3())
  const measured = measureStageExtent({ center: [center.x - rootX, center.y, center.z], size: size.toArray() })
  stageFootBaselineY = measured.footBaselineY
  stageExtent = measured.extent
  stageSoleReserve = soleReserve
  applyModelTransform(group, model)
  group.updateMatrixWorld(true)
  if (shownModelSrc)
    emit('stageModel', { ...measured, soleReserve: stageSoleReserve, src: shownModelSrc })
}

function commitManagedVrmInstance(
  instance: ManagedVrmInstance,
  reason: 'initial-load' | 'model-reload' | 'model-switch',
) {
  // Keep the active model visible until its replacement is ready. No asynchronous
  // work occurs between this cleanup and the replacement scene commit.
  if (reason !== 'initial-load')
    componentCleanUp(reason, { invalidate: false })

  updateIblProbe()
  scene.value?.add(instance.group)
  applyManagedVrmInstance(instance)
  bindManagedVrmInstanceRenderLoop()
  emit('loaded', modelSrc.value!)
  modelLoaded.value = true
}

// clean the previous vrm model loaded
function componentCleanUp(
  reason: VrmLifecycleReason,
  options: { invalidate?: boolean } = {},
) {
  const { invalidate = true } = options
  if (invalidate)
    invalidatePendingLoads()

  const startedAt = performance.now()
  const activeInstance = getActiveManagedVrmInstance()
  const shouldDestroyResources = shouldDestroyVrmResources(reason)
  const clearedInstance = shouldDestroyResources ? clearManagedVrmInstance(getManagedVrmScopeKey()) : undefined
  const rendererInstance = getRendererInstance()
  const hasCleanupWork = !!disposeBeforeRenderLoop
    || !!activeInstance
    || !!airiIblProbe

  if (hasCleanupWork && isStageThreeRuntimeTraceEnabled()) {
    stageThreeRuntimeTraceContext.emit(stageThreeTraceVrmDisposeStartEvent, {
      modelSrc: modelSrc.value,
      reason,
      rendererMemory: createThreeRendererMemorySnapshot(rendererInstance),
      sceneSummary: createVrmSceneSummarySnapshot({ mixer: activeInstance?.mixer, vrm: activeInstance?.vrm }),
      ts: startedAt,
    })
  }

  disposeBeforeRenderLoop?.()
  disposeBeforeRenderLoop = undefined

  if (activeInstance)
    detachVrmGroup(activeInstance.group)

  if (shouldDestroyResources) {
    destroyManagedVrmInstanceWithHooks(activeInstance, reason)
    destroyManagedVrmInstanceWithHooks(clearedInstance, reason)
  }
  else if (shouldStashVrmResources(reason)) {
    destroyManagedVrmInstanceWithHooks(activeInstance ? stashManagedVrmInstance(activeInstance) : undefined, reason)
  }
  else {
    destroyManagedVrmInstanceWithHooks(activeInstance, reason)
  }

  airiIblProbe?.dispose()
  airiIblProbe = null
  clearActiveManagedVrmRefs()
  modelLoaded.value = false

  if (hasCleanupWork && isStageThreeRuntimeTraceEnabled()) {
    stageThreeRuntimeTraceContext.emit(stageThreeTraceVrmDisposeEndEvent, {
      durationMs: performance.now() - startedAt,
      modelSrc: modelSrc.value,
      reason,
      rendererMemory: createThreeRendererMemorySnapshot(rendererInstance),
      sceneSummary: createVrmSceneSummarySnapshot(),
      ts: performance.now(),
    })
  }
}

const defaultTookAt = computed(() => new Vector3(0, eyeHeight.value, -100))

function computeBoundingBox(vrmScene: Object3D) {
  const box = new Box3()
  const childBox = new Box3()

  vrmScene.updateMatrixWorld(true)

  vrmScene.traverse((obj) => {
    if (!obj.visible)
      return

    const mesh = obj as Mesh
    if (!mesh.isMesh || !mesh.geometry)
      return

    if (mesh.name.startsWith('VRMC_springBone_collider'))
      return

    if (!mesh.geometry.boundingBox)
      mesh.geometry.computeBoundingBox()

    childBox.copy(mesh.geometry.boundingBox!)
    childBox.applyMatrix4(mesh.matrixWorld)
    box.union(childBox)
  })

  return box
}

function getEyePosition(activeVrm: VRM): number | null {
  const eye = activeVrm.humanoid?.getNormalizedBoneNode('head')
  if (!eye)
    return null

  const eyePos = new Vector3()
  eye.getWorldPosition(eyePos)
  return eyePos.y
}

function buildSceneBootstrap(activeVrm: VRM, cacheHit: boolean): SceneBootstrap {
  const bootstrapRoot = activeVrm.scene.parent ?? activeVrm.scene
  const box = computeBoundingBox(bootstrapRoot)
  const modelSize = new Vector3()
  const modelCenter = new Vector3()
  box.getSize(modelSize)
  box.getCenter(modelCenter)
  modelHeight.value = modelSize.y
  modelCenter.y += modelSize.y / 5

  const fov = camera.value?.fov ?? 40
  const radians = (fov / 2 * Math.PI) / 180
  const initialCameraOffset = new Vector3(
    modelSize.x / 16,
    modelSize.y / 8,
    -(modelSize.y / 3) / Math.tan(radians),
  )

  const eyePositionY = getEyePosition(activeVrm) ?? modelCenter.y
  const cameraPosition = modelCenter.clone().add(initialCameraOffset)

  return {
    cacheHit,
    cameraDistance: cameraPosition.distanceTo(modelCenter),
    cameraPosition: { x: cameraPosition.x, y: cameraPosition.y, z: cameraPosition.z },
    eyeHeight: eyePositionY,
    lookAtTarget: defaultTookAt.value,
    modelOffset: {
      x: bootstrapRoot.position.x,
      y: bootstrapRoot.position.y,
      z: bootstrapRoot.position.z,
    },
    modelOrigin: { x: modelCenter.x, y: modelCenter.y, z: modelCenter.z },
    modelSize: { x: modelSize.x, y: modelSize.y, z: modelSize.z },
  }
}

function resolveVrmLoadReason(): 'initial-load' | 'model-reload' | 'model-switch' {
  if (!lastCommittedModelId.value)
    return 'initial-load'

  if (lastCommittedModelId.value !== modelId.value)
    return 'model-switch'

  return 'model-reload'
}

async function loadModel() {
  const requestId = invalidatePendingLoads()
  const currentLoadReason = resolveVrmLoadReason()
  const loadStartedAt = performance.now()
  let nextVrm: VRM | undefined
  let nextVrmGroup: Group | undefined
  let nextVrmAnimationMixer: AnimationMixer | undefined
  let nextVrmMotion: VRMMotion | undefined
  let nextVrmEmote: ReturnType<typeof useVRMEmote> | undefined
  let didCommitLoad = false

  try {
    if (!scene.value) {
      await until(() => scene.value).toBeTruthy()
      if (!isLoadRequestCurrent(requestId))
        return
    }
    if (!modelSrc.value) {
      console.warn('NO model src, cannot load VRM model.')
      return
    }

    emit('loadStart', currentLoadReason)

    if (isStageThreeRuntimeTraceEnabled()) {
      stageThreeRuntimeTraceContext.emit(stageThreeTraceVrmLoadStartEvent, {
        modelSrc: modelSrc.value,
        reason: currentLoadReason,
        rendererMemory: createThreeRendererMemorySnapshot(getRendererInstance()),
        sceneSummary: createVrmSceneSummarySnapshot(),
        ts: loadStartedAt,
      })
    }

    modelLoaded.value = false
    const reusableInstance = takeManagedVrmInstance(getManagedVrmScopeKey(), modelSrc.value)
    if (reusableInstance) {
      if (!isManagedVrmInstanceReusable(reusableInstance)) {
        destroyManagedVrmInstanceWithHooks(reusableInstance, currentLoadReason)
      }
      else {
        if (!isLoadRequestCurrent(requestId)) {
          destroyManagedVrmInstanceWithHooks(stashManagedVrmInstance(reusableInstance), currentLoadReason)
          return
        }

        nextVrm = reusableInstance.vrm
        nextVrmGroup = reusableInstance.group
        nextVrmAnimationMixer = reusableInstance.mixer
        nextVrmMotion = reusableInstance.motion
        nextVrmEmote = reusableInstance.emote

        runVrmLoadHooks({
          cacheHit: true,
          camera: camera.value,
          reason: currentLoadReason,
          vrm: reusableInstance.vrm,
          vrmGroup: reusableInstance.group,
        })
        // The bootstrap frames the window's view, so a model that last stood on the stage is turned back before it is read.
        turnForWindow(reusableInstance.group, reusableInstance.vrm, MathUtils.degToRad(modelRotationY.value))
        emit('sceneBootstrap', buildSceneBootstrap(reusableInstance.vrm, true))
        commitManagedVrmInstance(reusableInstance, currentLoadReason)
        didCommitLoad = true

        if (isStageThreeRuntimeTraceEnabled()) {
          stageThreeRuntimeTraceContext.emit(stageThreeTraceVrmLoadEndEvent, {
            durationMs: performance.now() - loadStartedAt,
            modelSrc: modelSrc.value,
            reason: currentLoadReason,
            rendererMemory: createThreeRendererMemorySnapshot(getRendererInstance()),
            sceneSummary: createVrmSceneSummarySnapshot({ mixer: reusableInstance.mixer, vrm: reusableInstance.vrm }),
            ts: performance.now(),
          })
        }
        return
      }
    }

    const _vrmInfo = await loadVrm(modelSrc.value, {
      lookAt: true,
      onProgress: progress => emit(
        'loadingProgress',
        Number((100 * progress.loaded / progress.total).toFixed(2)),
      ),
    })
    if (!_vrmInfo || !_vrmInfo._vrm || !_vrmInfo._vrmGroup) {
      if (isLoadRequestCurrent(requestId)) {
        emitVrmLoadError(currentLoadReason, loadStartedAt, 'VRM model loading failure')
        console.warn('VRM model loading failure!')
        emit('error', new Error('VRM model loading failure'))
      }
      return
    }
    const {
      _vrm,
      _vrmGroup,
    } = _vrmInfo
    nextVrm = _vrm
    nextVrmGroup = _vrmGroup

    if (!isLoadRequestCurrent(requestId)) {
      disposeDetachedVrm(nextVrm, nextVrmGroup)
      return
    }

    runVrmLoadHooks({
      cacheHit: false,
      camera: camera.value,
      reason: currentLoadReason,
      vrm: _vrm,
      vrmGroup: _vrmGroup,
    })

    /*
      * Motion: the saved mode, Natural for a new import. A mode that cannot load leaves the model in a safe
      * standing pose with its reason in the motion status, instead of failing the load.
    */
    nextVrmAnimationMixer = new AnimationMixer(_vrm.scene)
    nextVrmMotion = new VRMMotion(_vrm, nextVrmAnimationMixer, { springs: _vrm.springBoneManager ?? null })
    await nextVrmMotion.setMode(motionSettings.modeFor(modelId.value))
    if (!isLoadRequestCurrent(requestId)) {
      nextVrmMotion.dispose()
      disposeDetachedVrm(nextVrm, nextVrmGroup)
      return
    }
    if (nextVrmMotion.status.state === 'failed')
      console.warn('[vrm] motion did not load; holding a safe pose:', nextVrmMotion.status.failure)

    nextVrmEmote = useVRMEmote(_vrm)

    /*
      * Shader setting
    */
    const isShaderMat = (m: any): m is ShaderMaterial => !!m?.isShaderMaterial

    function configureInjectedShaderMaterial(mat: ShaderMaterial) {
      if ('toneMapped' in mat)
        mat.toneMapped = false
      if ('envMap' in mat && mat.envMap)
        mat.envMap = null

      // NPR materials usually use sRGB textures.
      const tex = (mat as any).map as Texture | undefined
      if (tex && (tex as any).colorSpace !== undefined) {
        try {
          (tex as any).colorSpace = SRGBColorSpace
        }
        catch (e) {
          console.warn('Failed to set colorSpace on texture:', e)
        }
      }

      injectDiffuseIBL(mat)
    }

    // Material traverse setting
    _vrm.scene.traverse((child) => {
      if (child instanceof Mesh && child.material) {
        const material = Array.isArray(child.material) ? child.material : [child.material]
        material.forEach((mat, materialIndex) => {
          if (mat instanceof MeshStandardMaterial || mat instanceof MeshPhysicalMaterial) {
            // Should read envMap intensity from outside props
            mat.envMapIntensity = 1.0
            mat.needsUpdate = true
          }
          else if (mat?.isMToonMaterial) {
            // --- MToon material ---
            // NOTICE: three-vrm MToon already consumes scene LightProbe irradiance.
            // Keep it on a single IBL path to avoid double-applying diffuse IBL.
            if ('toneMapped' in mat)
              mat.toneMapped = false
          }
          else if (isShaderMat(mat)) {
            // --- Shader material, further IBL injection needed ---
            // TODO: stylised shader injection
            // Lilia: I plan to replace all injected shader code to be my own, so that it can always avoid double injection and unknown user upload VRM injected shader behaviour...
            configureInjectedShaderMaterial(mat)
          }

          runVrmMaterialHooks({
            camera: camera.value,
            material: mat,
            materialIndex,
            mesh: child,
            reason: currentLoadReason,
            vrm: _vrm,
            vrmGroup: _vrmGroup,
          })
        })
      }
    })

    emit('sceneBootstrap', buildSceneBootstrap(_vrm, false))

    const nextInteractionColliders = createVrmInteractionColliders(_vrm)

    commitManagedVrmInstance(createManagedVrmInstance({
      emote: nextVrmEmote,
      group: _vrmGroup,
      interactionColliders: nextInteractionColliders,
      mixer: nextVrmAnimationMixer,
      motion: nextVrmMotion,
      vrm: _vrm,
    }), currentLoadReason)
    didCommitLoad = true

    if (isStageThreeRuntimeTraceEnabled()) {
      stageThreeRuntimeTraceContext.emit(stageThreeTraceVrmLoadEndEvent, {
        durationMs: performance.now() - loadStartedAt,
        modelSrc: modelSrc.value,
        reason: currentLoadReason,
        rendererMemory: createThreeRendererMemorySnapshot(getRendererInstance()),
        sceneSummary: createVrmSceneSummarySnapshot({ mixer: vrmAnimationMixer.value, vrm: _vrm }),
        ts: performance.now(),
      })
    }
  }
  catch (err) {
    if (!didCommitLoad) {
      if (nextVrm && nextVrmGroup) {
        runVrmDisposeHooks({
          camera: camera.value,
          reason: currentLoadReason,
          vrm: nextVrm,
          vrmGroup: nextVrmGroup,
        })
      }

      nextVrmEmote?.dispose()
      nextVrmMotion?.dispose()
      nextVrmAnimationMixer?.stopAllAction()
      disposeDetachedVrm(nextVrm, nextVrmGroup)
    }
    if (!isLoadRequestCurrent(requestId))
      return

    emitVrmLoadError(currentLoadReason, loadStartedAt, err)
    console.error(err)
    emit('error', err)
  }
}

const focusPos = useVRMEyeFocusFor({
  cameraPosition: () => props.cameraPosition,
  context: () => ({
    camera: camera.value,
    raycaster,
    defaultLookAt: defaultTookAt.value,
    calibration: props.stage?.calibration,
  }),
  screenBoundingBox: props.screenBoundingBox,
  source: () => props.cursorPosition,
  trackingMode: () => props.trackingMode,
})
// The cursor as a notice sees it. Evaluated only while Natural fixates it, so the tracking choice is never changed.
const cursorFocusPos = useVRMEyeFocusFor({
  cameraPosition: () => props.cameraPosition,
  context: () => ({
    camera: camera.value,
    raycaster,
    defaultLookAt: defaultTookAt.value,
    calibration: props.stage?.calibration,
  }),
  screenBoundingBox: props.screenBoundingBox,
  source: () => props.cursorPosition,
  trackingMode: () => 'mouse',
})
/**
 * Where her eyes and head go under Natural: the tracking point while tracking is on; with tracking off, the cursor while
 * Natural notices it, otherwise null, ahead. One writer either way.
 */
const lookPos = computed<Vector3 | null>(() => props.trackingMode !== 'none'
  ? focusPos.value
  : props.noticeCursor ? cursorFocusPos.value : null)
/**
 * Where the look-at aims her eyes: a notice while the walk lets her look, otherwise the tracking point or ahead. Null is
 * ahead of her body, which only the desktop stage asks for.
 */
const eyePos = computed(() => props.trackingMode === 'none' && lookPos.value && !gazeReturning.value ? lookPos.value : focusPos.value)

const aheadPoint = new Vector3()
/** The last aim was ahead of her body, so the look-at's target follows her each frame until another aim or an explicit look. */
let aimsAhead = false
function aimEyes() {
  const target = eyePos.value
  aimsAhead = target === null
  if (target)
    idleEyeSaccades.instantUpdate(vrm.value, target)
  else if (vrm.value)
    idleEyeSaccades.instantUpdate(vrm.value, pointAhead(vrm.value, eyeHeight.value, aheadPoint))
}

const eyeLeadPoint = new Vector3()
let eyeLeading = false
/**
 * While the walk leads her eyes toward a new goal (issue 465), the look-at aims along that lead from the same frame; when
 * it ends, back at `eyePos`. Tracking `mouse` and `camera` keep their own target as the only writer. A neutral aim moves
 * with her body here, and the frame's own look-at update then turns the eyes.
 */
function followEyeLead(motion: VRMMotion | undefined) {
  const lead = props.trackingMode === 'none' ? motion?.eyeLead(eyeLeadPoint) ?? null : null
  if (lead)
    idleEyeSaccades.instantUpdate(vrm.value, lead)
  else if (eyeLeading)
    aimEyes()
  else if (aimsAhead && vrm.value?.lookAt?.target)
    pointAhead(vrm.value, eyeHeight.value, vrm.value.lookAt.target.position)
  eyeLeading = lead !== null
}

const headPoint = new Vector3()
const headTopPoint = new Vector3()
/**
 * The cursor beside her head in head widths, y up, as Natural's cursor notice reads it, as `projectMMDHead` measures
 * it for MMD; null while tracking owns her gaze, or without a cursor or a head.
 */
function naturalCursor(): { x: number, y: number } | null {
  const cursor = props.cursorPosition
  const head = vrm.value?.humanoid?.getNormalizedBoneNode('head')
  const neck = vrm.value?.humanoid?.getNormalizedBoneNode('neck')
  if (props.trackingMode !== 'none' || !cursor || !head)
    return null
  head.getWorldPosition(headPoint)
  // VRM 1.0 makes the neck optional; without it a head radius of about a sixth of her leg stands in.
  const legLength = vrmMotion.value?.travelRoot.legLength
  const radius = neck ? 1.5 * headPoint.distanceTo(neck.getWorldPosition(headTopPoint)) : legLength ? legLength / 6 : 0
  if (radius <= 0)
    return null
  const screen = props.screenBoundingBox()
  headTopPoint.copy(headPoint).setY(headPoint.y + radius).project(camera.value)
  headPoint.project(camera.value)
  const x = screen.left + (headPoint.x + 1) * screen.width / 2
  const y = screen.top + (1 - headPoint.y) * screen.height / 2
  const width = Math.max(1, Math.abs((headPoint.y - headTopPoint.y) * screen.height / 2) * 2)
  return { x: (cursor.x - x) / width, y: (y - cursor.y) / width }
}

onMounted(async () => {
  // watch if the model needs to be reloaded
  // Registered BEFORE the initial load to avoid missing src changes
  // that arrive while the first loadModel() is still in-flight.
  watch(modelSrc, (newSrc, oldSrc) => {
    if (newSrc !== oldSrc) {
      loadModel()
    }
  })

  // wait until scene is not undefined
  await until(() => scene.value).toBeTruthy()
  await loadModel()

  /*
    * Downward info flow
    * - Pinia store value updated => command take effect
  */
  // watch if the animation should be paused
  watch(paused, (isPaused) => {
    if (isPaused) {
      stop()
    }
    else {
      start()
    }
  }, { immediate: true })
  // update model position
  watch(modelOffset, () => {
    if (vrmGroup.value && vrm.value)
      applyModelTransform(vrmGroup.value, vrm.value)
  }, { immediate: true, deep: true })
  // update model rotation
  watch(modelRotationY, () => {
    if (vrmGroup.value && vrm.value)
      applyModelTransform(vrmGroup.value, vrm.value)
  }, { immediate: true })
  // Entering or leaving the stage moves the group; on the stage she is measured standing on the next frame.
  watch(() => !!props.stage, (stage) => {
    stageFootBaselineY = 0
    stageExtent = undefined
    stagePlacement = undefined
    stageMeasurePending = stage
    if (vrmGroup.value && vrm.value)
      applyModelTransform(vrmGroup.value, vrm.value)
    if (!stage)
      emit('stageModel', null)
  })
  // update NPR sky box
  watch([envSelect, skyBoxIntensity, nprIrrSH], async () => {
    if (!vrm.value)
      return
    // force the program to flush
    nprProgramVersion.value += 1
    const mode = normalizeEnvMode(envSelect.value)

    // TODO: after bumping up to three 0.180.0 with @types/three 0.180.0,
    //   Argument of type 'Group<Object3DEventMap>' is not assignable to parameter of type 'Object3D<Object3DEventMap>'.
    //     Type 'Group<Object3DEventMap>' is missing the following properties from type 'Object3D<Object3DEventMap>': setPointerCapture, releasePointerCapture, hasPointerCapture
    //
    // Currently, AFAIK, https://github.com/pmndrs/xr/blob/456aa380206e93888cd3a5741a1534e672ae3106/packages/pointer-events/src/pointer.ts#L69-L100 declares
    // declare module 'three' {
    //   interface Object3D {
    //     setPointerCapture(pointerId: number): void
    //     releasePointerCapture(pointerId: number): void
    //     hasPointerCapture(pointerId: number): boolean

    //     intersectChildren?: boolean
    //     interactableDescendants?: Array<Object3D>
    //     /**
    //      * @deprecated
    //      */
    //     ancestorsHaveListeners?: boolean
    //     ancestorsHavePointerListeners?: boolean
    //     ancestorsHaveWheelListeners?: boolean
    //   }
    // }
    //
    // And in @tresjs/core v5, it uses the @pmndrs/pointer-events internally.
    // Somehow the Object3D from @types/three and the one augmented by @pmndrs/pointer-events are not compatible.
    // This needs to be fixed later.
    updateNprShaderSetting(vrm.value?.scene as unknown as Object3D, {
      mode,
      intensity: skyBoxIntensity.value,
      sh: nprIrrSH.value ?? null,
    })
    updateIblProbe(mode)
  }, { immediate: true })
  // A model committed on the stage starts without a look-at target, and a neutral `eyePos` stays null across the commit.
  watch([eyePos, () => props.stage && vrm.value], aimEyes, { immediate: true })
  // Under Natural the head follows the eyes to the look point, on a new model too; with tracking off she looks ahead
  // unless Natural notices the cursor.
  watch([lookPos, vrmMotion], ([newPos, motion]) => {
    motion?.look(newPos)
  }, { immediate: true })
})

// A changed saved mode, from this window or a settings window, switches the shown model's motion at once.
watch(() => shownModelId.value && motionSettings.modeFor(shownModelId.value), syncMotionMode)
// A changed saved style reaches the shown model at once, from this window or a settings window.
watch(() => shownModelId.value && motionSettings.styleFor(shownModelId.value), (style) => {
  if (style)
    vrmMotion.value?.setStyle(style)
})
const stopMotionRetry = motionStatus.onRetry((id) => {
  if (!props.reportsMotion || id !== shownModelId.value)
    return
  // NOTICE:
  // A retry of a library file that did not arrive must reload the stage.
  // Browsers keep a failed dynamic import in the module map for the page's life, so importing it again fails at once
  // even after the file is back. Seen in Chromium 150: the URL fetches with 200 while `import()` still rejects.
  // https://github.com/whatwg/html/issues/6768
  // Remove when the shipped Chromium fetches a failed module again on the next import.
  if (vrmMotion.value?.status.failure?.reason === 'unreachable')
    window.location.reload()
  else
    void vrmMotion.value?.retry()
})

onUnmounted(() => {
  stopMotionRetry()
  if (props.reportsMotion && shownModelId.value)
    motionStatus.clear(shownModelId.value)
  componentCleanUp('component-unmount')
})

if (import.meta.hot) {
  // Ensure cleanup on HMR
  import.meta.hot.dispose(() => {
    componentCleanUp('manual-reload')
  })
}

/**
 * The head's reach as a share of the model's height.
 *
 * A VRM describes a humanoid, and a humanoid's head is a stable fraction of its
 * height, so this holds across models without measuring any of them. It only has
 * to be close: a caller uses it to stand clear of the head, not to trace it.
 */
const headReachPerModelHeight = 1 / 14

/**
 * Where the head is in world space, and how far it reaches.
 *
 * The position comes from the rig, so it turns and nods with the head and needs
 * no measuring. The reach is a share of the model's height, because nothing in
 * the format states the head's size, and the alternatives all assume something
 * about how the model was built.
 *
 * A radius rather than a box: the head turns, and a caller placing something
 * beside it needs a clearance that does not change as it does.
 *
 * The returned position is scratch, rewritten by the next call. This runs on
 * every rendered frame the bubble is visible, and a caller reads it before
 * asking again; one that keeps it must copy it.
 */
function headAnchor() {
  const activeVrm = vrm.value
  const head = activeVrm?.humanoid?.getNormalizedBoneNode('head')
  if (!head || modelHeight.value <= 0)
    return undefined

  const radius = modelHeight.value * headReachPerModelHeight

  head.getWorldPosition(headPosition)

  // The bone sits at the base of the skull, so the drawn head is above it. The
  // offset follows the bone's own up axis rather than the world's, which keeps
  // it correct while the head is tilted.
  headUp.setFromMatrixColumn(head.matrixWorld, 1).normalize()
  headPosition.addScaledVector(headUp, radius)

  return { position: headPosition, radius }
}

defineExpose({
  headAnchor,
  getInteractionColliders: () => interactionColliders.value?.colliders ?? [],
  setExpression(expression: string, intensity = 1) {
    vrmEmote.value?.setEmotionWithResetAfter(expression, 3000, intensity)
  },
  /** Asks Natural for a directed act: a wave aims at the camera. False when Natural is not playing. */
  performAct(label: LibraryActLabel): boolean {
    const motion = vrmMotion.value
    if (!motion)
      return false
    if (label !== 'wave')
      return motion.perform({ kind: label })
    const target = motion.toLibrary(camera.value.getWorldPosition(new Vector3()))
    return target !== null && motion.perform({ kind: 'wave', target })
  },
  /** Natural's speech acting, which times beats to the played speech; null before the model loads. */
  speechActing() {
    const motion = vrmMotion.value
    if (!motion)
      return null
    return {
      speechLead: (stresses: readonly { in: number, strength: number }[], allowance: number) => motion.speechLead(stresses, allowance),
      speak: (stresses: readonly { in: number, strength: number }[] | null) => motion.speak(stresses),
      cancelSpeech: () => motion.cancelSpeech(),
    }
  },
  /** Asks Natural for a touch reaction to the touched region. False when Natural is not playing. */
  reactToTouch(region: TouchRegion): boolean {
    return vrmMotion.value?.perform({ kind: 'touch', region }) ?? false
  },
  // NOTICE: This runtime frame hook is intentionally separate from internal VRM model hooks.
  // External callers use it for live pose/tracking input; internal hooks remain reserved for
  // stage-ui-three's own model/material lifecycle extensions.
  setVrmFrameHook(hook?: VrmFrameRuntimeHook) {
    vrmFrameRuntimeHook.value = hook
  },
  scene: computed(() => vrm.value?.scene),
  /** Her root and gait as of the last frame, or null without a model. */
  travelRoot: () => vrmMotion.value?.travelRoot ?? null,
  /**
   * Puts her root at `x` on the stage, as after a drag or a teleport. `teleport: true` resets the spring bones once, so
   * hair and clothes start at rest where she now stands; a drag leaves them simulating. Returns whether springs reset.
   */
  place: (x: number, options: { teleport: boolean }): boolean => {
    vrmMotion.value?.place(x, { eased: !options.teleport })
    const activeVrm = vrm.value
    const springs = activeVrm?.springBoneManager
    if (!options.teleport || !activeVrm || !springs)
      return false
    activeVrm.scene.updateMatrixWorld(true)
    springs.reset()
    return true
  },
  lookAtUpdate(target: Vec3) {
    aimsAhead = false
    idleEyeSaccades.instantUpdate(vrm.value, target)
  },
})
</script>

<template>
  <slot v-if="modelLoaded" />
</template>
