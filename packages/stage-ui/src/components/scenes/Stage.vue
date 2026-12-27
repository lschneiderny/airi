<script setup lang="ts">
import type { MindStageHandle, PerformerReport } from '@proj-airi/character-mind'
import type { ChatStreamEventContext, SpeechClip, SpeechClipEnd, TurnRef } from '@proj-airi/core-agent'
import type { Live2DLipSync, Live2DLipSyncOptions } from '@proj-airi/model-driver-lipsync'
import type { Profile } from '@proj-airi/model-driver-lipsync/shared/wlipsync'
import type { IdleBehaviourReport } from '@proj-airi/motion-driver-natural/idle-activities'
import type { AudioPlayback, ReadyAudio, StreamingControlLook } from '@proj-airi/pipelines-audio'
import type { CaptionChannelEvent, PresenceBubbleState } from '@proj-airi/stage-shared'
import type { Moment } from '@proj-airi/stage-shared/expression-performance'
import type { PerformanceCueAttention, PerformanceInputs, PerformanceState, ResolverMemory } from '@proj-airi/stage-shared/performance-state'
import type { PlacementRect } from '@proj-airi/stage-shared/stage-placement'
import type { StageModelMeasure, StageWorld } from '@proj-airi/stage-shared/stage-world'
import type { SceneFrameMeter } from '@proj-airi/stage-ui-mmd/composables/mmd/scene-frame-meter'
import type { TravelStage, TravelStageMeasured, TravelStageState } from '@proj-airi/stage-ui-mmd/composables/mmd/travel-stage-host'
import type { TachieEmotion } from '@proj-airi/stage-ui-tachie'
import type { VrmInteractionTarget } from '@proj-airi/stage-ui-three'

import type { SpeechActingReport } from '../../composables/performance/speech-acting'
import type { ListedAction } from '../../composables/performance/stage-tools'
import type { StagePerformanceScene } from '../../composables/performance/use-stage-performance-conductor'
import type { EmotionPayload } from '../../constants/emotions'
import type { VrmTouchResponse } from '../../features/performance/vrm-touch'
import type { AvatarTouch } from '../../libs/avatar-touch/notify'
import type { ChatActivity, ChatComposerReport } from './chat-activity'

import { defineInvokeHandler } from '@moeru/eventa'
import { errorMessageFrom, sleep } from '@moeru/std'
import { BrowserPlayback } from '@proj-airi/audio/browser'
import { NO_CAPABILITIES } from '@proj-airi/character-mind'
import { SPEECH_LEAD_LIMIT_MS, turnKey } from '@proj-airi/core-agent'
import { createLive2DLipSync } from '@proj-airi/model-driver-lipsync'
import { wlipsyncProfile } from '@proj-airi/model-driver-lipsync/shared/wlipsync'
import { isLibraryActLabel, LIBRARY_ACT_LABELS } from '@proj-airi/motion-driver-humanoid/acting'
import { normalizeActPayload, Playback } from '@proj-airi/pipelines-audio'
import { presenceBubbleIdle, presenceBubbleThinking } from '@proj-airi/stage-shared'
import { idleDriveOf, MOOD_CUE_MARKER, pepOf } from '@proj-airi/stage-shared/character-state'
import { initialOccasionMemory, resolveOccasions } from '@proj-airi/stage-shared/expression-performance'
import { isMotionQaBridgeEnabled } from '@proj-airi/stage-shared/motion-scenario/flag'
import { initialResolverMemory, resolvePerformanceState } from '@proj-airi/stage-shared/performance-state'
import { TOUCH_TOPIC_KEY } from '@proj-airi/stage-shared/situation'
import { useDesktopActivityStore } from '@proj-airi/stage-shared/stores/desktop-activity'
import { createLive2D, Live2DScene, useLive2dParams, useSettingsLive2d } from '@proj-airi/stage-ui-live2d'
import { SpineScene } from '@proj-airi/stage-ui-spine'
import { TachieScene } from '@proj-airi/stage-ui-tachie'
import { useVRMMotionStatus } from '@proj-airi/stage-ui-three/stores/vrm-motion'
import { createQueue } from '@proj-airi/stream-kit'
import { Callout } from '@proj-airi/ui'
import { createEventHook, useBroadcastChannel, useDocumentVisibility, useEventListener, useIntervalFn } from '@vueuse/core'
// import { createTransformers } from '@xsai-transformers/embed'
// import embedWorkerURL from '@xsai-transformers/embed/worker?worker&url'
// import { embed } from '@xsai/embed'
import { nanoid } from 'nanoid'
import { storeToRefs } from 'pinia'
import { computed, defineAsyncComponent, getCurrentInstance, getCurrentScope, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'

import NoCharacterState from '../scenarios/characters/no-character-state.vue'
import StageAvatarModelMissing from './stage-avatar-model-missing.vue'
import StageRenderError from './stage-render-error.vue'

import { useHostDataDeletion } from '../../composables/host-data-deletion'
import { SpeechActing } from '../../composables/performance/speech-acting'
import { useIdleProps } from '../../composables/performance/use-idle-props'
import { useStagePerformanceConductor } from '../../composables/performance/use-stage-performance-conductor'
import { useDataMaintenance } from '../../composables/use-data-maintenance'
import { useLive2DStageItems } from '../../composables/use-live2d-stage-items'
// import { useDuckDb } from '../../composables/use-duck-db'
import { Emotion, EMOTION_EmotionMotionName_value, EMOTION_VRMExpressionName_value, EmotionThinkMotionName } from '../../constants/emotions'
import { useCharacterBehaviorSettings } from '../../features/character-behavior/settings'
import { useLive2DStageMotionMagic } from '../../features/motions/live2d/use-live2d-stage-motion-magic'
import { useLive2DExpressionBackend, useMMDExpressionBackend } from '../../features/performance/expression-backend'
import { selectStagePerformanceRenderer, VRM_STAGE_CAPABILITIES } from '../../features/performance/renderer'
import { vrmLocalTouch, vrmTouchAnswer, vrmTouchReport } from '../../features/performance/vrm-touch'
import { createAvatarTouchAggregator } from '../../libs/avatar-touch/notify'
import { syncedRoles, usePiniaSynced } from '../../libs/pinia/synced-context'
import { chatComposerActivityChangedEvent, chatComposerSentEvent, getSpeechBusContext, speechOutputGetPlaybackState, speechOutputPlaybackStateChangedEvent, voiceGenerationEnded } from '../../services/speech/bus'
import { useLlmStreamingControlStore } from '../../stores/ai/chat-llm/streaming-control'
import { useAudioContext, useSpeakingStore } from '../../stores/audio'
import { useBackgroundStore } from '../../stores/background'
import { useCharacterMindStore } from '../../stores/character-mind'
import { characterProfileOf, useCharacterStateStore } from '../../stores/character-state'
import { useAvatarTouchStore } from '../../stores/character/avatar-touch'
import { useChatStore } from '../../stores/chat'
import { useCardRuntimeStore } from '../../stores/chat/card-runtime'
import { useChatSessionStore } from '../../stores/chat/session-store'
import { useActComplianceStore } from '../../stores/devtools/act-compliance'
import { useSituationObservabilityStore } from '../../stores/devtools/situation-observability'
import { useSharedLive2DExpressionPreview } from '../../stores/live2d'
import { useAiriCardStore } from '../../stores/modules/airi-card'
import { useSpeechStore } from '../../stores/modules/speech'
import { useNaturalPerformanceOverride } from '../../stores/natural-performance-override'
import { useSettingsPresenceBubble } from '../../stores/presence-bubble'
import { useStageSelfStore } from '../../stores/self'
import { useSettings } from '../../stores/settings'
import { useSettingsStageModel } from '../../stores/settings/stage-model'
import { useSituationStore } from '../../stores/situation'
import { useSpeechOutputControlStore } from '../../stores/speech-output-control'
import { useVoiceStore } from '../../stores/voice'
import { localDayNumber, localHourOf } from '../../utils/local-calendar'
import { chatActivityFrom } from './chat-activity'

const props = withDefaults(defineProps<{
  /** The cursor in window DIP; `sampledAt` is when its source read it, in epoch milliseconds from `Date.now()`. */
  cursorPosition?: { x: number, y: number, sampledAt?: number }
  /**
   * Displays and this window's content bounds in Electron DIP screen coordinates. Natural scenes read them,
   * for Natural screen placement; hosts without window bounds (web) leave it undefined.
   */
  screenPlacement?: { displays: PlacementRect[], windowBounds: PlacementRect }
  /**
   * The host's chat window: shown or not, and its bounds in the same DIP space as `screenPlacement`. Natural
   * scenes read it for chat attention; hosts without a chat window target (web) leave it undefined,
   * which also keeps the chat activity inert there.
   */
  /** The open chat in screen DIP; `coversHome` marks a free chat over her home (absent: false), which holds the walk home. */
  chatTarget?: { visible: boolean, bounds: PlacementRect | null, coversHome?: boolean }
  /** The desktop stage world for the MMD and VRM scenes: calibrated camera, ground line and home x. Classic hosts leave it undefined. */
  stageWorld?: StageWorld
  /** Counts the host's own interactions with the MMD character (a drag release); a new value tells the mind of the drag, which opens the attend window, and ends the MMD director's clips. */
  interactionSeq?: number
  enableOrbitControls?: boolean
  paused?: boolean
  /**
   * Shows how to create a character when the device has none. A host whose chat panel already shows it passes
   * `false`, so the empty state does not appear twice.
   */
  noCharacterState?: boolean
}>(), {
  enableOrbitControls: true,
  paused: false,
  noCharacterState: true,
})

const emit = defineEmits<{
  error: [error: Error]
  /** The stage dropped a render error and starts a new load. */
  reset: []
  /** The active card has no model. The app opens the model settings. */
  selectAvatarModel: []
  /** The 3D character's projected rect in work-area DIP changed; only emitted while `stageWorld` is set. */
  placement: [rect: PlacementRect]
  /** The 3D character's live root x in model units changed; only emitted while `stageWorld` is set. */
  root: [x: number]
  /** The device has no character. The app opens the character settings, where the user creates or imports one. */
  manageCharacters: []
}>()
const componentState = defineModel<'pending' | 'loading' | 'mounted'>('state', { default: 'pending' })

// The 3D scenes load only when their renderer is selected, so a Live2D stage never downloads or parses
// three-mmd, three-vrm, or the Tres scene graph.
const MMDScene = defineAsyncComponent(() => import('@proj-airi/stage-ui-mmd/components/scenes/MMD.vue'))
const ThreeScene = defineAsyncComponent(() => import('@proj-airi/stage-ui-three/components/ThreeScene.vue'))

// NOTICE: disabled together with the DuckDB start on mount below.
// const { getDb } = useDuckDb()
// const transformersProvider = createTransformers({ embedWorkerURL })

const vrmViewerRef = ref<InstanceType<typeof ThreeScene>>()
const live2dSceneRef = ref<InstanceType<typeof Live2DScene>>()
const spineSceneRef = ref<InstanceType<typeof SpineScene>>()
const tachieSceneRef = ref<InstanceType<typeof TachieScene>>()
const mmdSceneRef = ref<InstanceType<typeof MMDScene>>()

const settingsStore = useSettings()
const {
  stageModelRenderer,
  stageViewControlsEnabled,
  stageModelSelectedUrl,
  stageModelSelected,
  themeColorsHue,
  themeColorsHueDynamic,

} = storeToRefs(settingsStore)
const {
  live2dMotionDriver,
  live2dShadowEnabled,
  live2dMaxFps,
  live2dRenderScale,
} = storeToRefs(useSettingsLive2d())
useLive2DStageMotionMagic({
  active: () => stageModelRenderer.value === 'live2d' && live2dMotionDriver.value === 'magic' && !props.paused,
})
const {
  spinePremultipliedAlpha,
  spineDefaultMixDuration,
  spineIdleAnimationEnabled,
  spineMaxFps,
  spineRenderScale,
} = storeToRefs(settingsStore)
const { mouthOpenSize, nowSpeaking } = storeToRefs(useSpeakingStore())
/** `voicing` of `SpeechOutputPlaybackState` in the speech bus. The voice output below keeps it. */
const speechVoicing = shallowRef(false)
const disposePlaybackStateHandler = defineInvokeHandler(
  getSpeechBusContext(),
  speechOutputGetPlaybackState,
  () => ({ speaking: nowSpeaking.value, voicing: speechVoicing.value }),
)
// Emitted at once too, so a window that kept the state of a reloaded stage
// learns that the new stage voices nothing.
watch([nowSpeaking, speechVoicing], ([speaking, voicing]) => {
  getSpeechBusContext().emit(speechOutputPlaybackStateChangedEvent, { speaking, voicing })
}, { immediate: true })
const { audioContext } = useAudioContext()
const speechOutputControlStore = useSpeechOutputControlStore()
const { speechMuted, speechVolume } = storeToRefs(speechOutputControlStore)
const lastVrmInteractionAt = new Map<VrmInteractionTarget, number>()
const VRM_INTERACTION_COOLDOWN_MS = 450

/** Plays a VRM touch response: the model's own expression, then Natural's body reaction where it has a region. */
function playVrmTouch(response: VrmTouchResponse) {
  vrmViewerRef.value?.setExpression(response.expression, 1)
  if (response.region)
    vrmViewerRef.value?.reactToTouch(response.region)
}

const vrmMotionStatus = useVRMMotionStatus()
/** Whether VRM Natural plays the model on stage now; the animation mode, a load and a failure do not. */
const vrmNaturalReady = computed(() => vrmMotionStatus.status?.mode === 'natural' && vrmMotionStatus.status.state === 'ready')
/** The library acts VRM Natural offers ACT. VRM has no `perform_action` port yet, so the bow is offered as a gesture too. */
const VRM_LIBRARY_ACTIONS: readonly ListedAction[] = LIBRARY_ACT_LABELS.map(label => ({ label, kind: 'gesture', exposed: true }))

const { onBeforeMessageComposed, onBeforeSend, onTokenLiteral, onTokenSpecial, onStreamEnd, onAssistantResponseEnd } = useChatStore()
// This context registers the hooks that speak a reply, so chat actions must run here.
const releaseSpeechPlayerRole = usePiniaSynced().addRole(syncedRoles.speechPlayer)
// The timers of the recipe cards can run in this context, so their store exists from the start.
const cardRuntime = useCardRuntimeStore()
// A proposal of the character lives as long as its card. One that a restart left without its call goes. The chat runs
// the sweep where its turns run, because another context sees none of the calls that hold the cards.
void useChatStore().dropOrphanProposals()
const chatHookCleanups: Array<() => void> = []
// WORKAROUND: clear previous handlers on unmount to avoid duplicate calls when this component remounts.
//             We keep per-hook disposers instead of wiping the global chat hooks to play nicely with
//             cross-window broadcast wiring.

const live2dStore = useLive2dParams()
const showStage = ref(true)
const stageRenderError = shallowRef<Error>()
const viewUpdateCleanups: Array<() => void> = []

function handleStageRenderError(error: Error) {
  stageRenderError.value = error
  emit('error', error)
}

function reportStageRenderError(error: unknown) {
  console.error(error)
  handleStageRenderError(new Error(errorMessageFrom(error) ?? 'Failed to render stage'))
}

// Any reset clears the error the parent mirrors, so the loading surface can return
// while the new load runs. Every path that drops `stageRenderError` reports it here.
function clearStageRenderError() {
  stageRenderError.value = undefined
  emit('reset')
}

async function retryStageRenderer() {
  clearStageRenderError()
  showStage.value = false
  await nextTick()
  showStage.value = true
}

watch([stageModelRenderer, stageModelSelected, stageModelSelectedUrl], () => {
  clearStageRenderError()
})

// Caption + Presentation broadcast channels
const { post: postCaption } = useBroadcastChannel<CaptionChannelEvent, CaptionChannelEvent>({ name: 'airi-caption-overlay' })
const assistantCaption = ref('')

type PresentEvent
  = | { type: 'assistant-reset' }
    | { type: 'assistant-append', text: string }
const { post: postPresent } = useBroadcastChannel<PresentEvent, PresentEvent>({ name: 'airi-chat-present' })

viewUpdateCleanups.push(live2dStore.onShouldUpdateView(async () => {
  showStage.value = false
  await settingsStore.updateStageModel()
  setTimeout(() => {
    showStage.value = true
  }, 100)
}))

const audioAnalyser = ref<AnalyserNode>()
const lipSyncStarted = ref(false)
const lipSyncLoopId = ref<number>()
const live2dLipSync = ref<Live2DLipSync>()
const live2dLipSyncOptions: Live2DLipSyncOptions = { mouthUpdateIntervalMs: 50, mouthLerpWindowMs: 50 }
let playingCount = 0

function resetAssistantSpeechSurface(source: string) {
  if (playingCount === 0)
    nowSpeaking.value = false
  mouthOpenSize.value = 0
  assistantCaption.value = ''

  try {
    postCaption({ type: 'caption-assistant', text: '' })
  }
  catch (error) {
    console.warn(`[Stage] Failed to post caption reset for ${source} (channel may be closed)`, { error })
  }

  try {
    postPresent({ type: 'assistant-reset' })
  }
  catch (error) {
    console.warn(`[Stage] Failed to post present reset for ${source} (channel may be closed)`, { error })
  }
}

const { activeCardId: selectedCharacterId, activeCard, selectedAvatarModel, ready: cardsReady } = storeToRefs(useAiriCardStore())
const activeProfile = computed(() => characterProfileOf(activeCard.value?.extensions.airi.modules.character))
/** The active card's walking baseline, which her MMD walk starts from before her mood moves it. */
const walkBaseline = computed(() => activeProfile.value.gait)
/** The active card's pep, which the Natural driver of both renderers plays; 0 for a calm card. */
const pep = computed(() => pepOf(activeProfile.value))
const { stageModelUnavailable } = storeToRefs(useSettingsStageModel())
// Before the card store is ready, no card owns the Stage yet, so an empty Stage is not a missing model.
// `missing`: the card has no model. `unavailable`: this device cannot load the model of the card.
const avatarModelPrompt = computed<'missing' | 'unavailable' | undefined>(() => {
  if (!cardsReady.value || stageModelRenderer.value !== 'disabled' || stageRenderError.value)
    return undefined
  // A device without characters shows how to create one, not a missing model.
  if (!activeCard.value)
    return undefined
  if (!selectedAvatarModel.value)
    return 'missing'
  return stageModelUnavailable.value ? 'unavailable' : undefined
})
const { stageAnswering } = storeToRefs(useChatStore())
const { presenceOverride } = storeToRefs(useSettingsPresenceBubble())

// `stageAnswering` spans a user's request until it settles, while the character
// has nothing to say yet. Nobody waits on an unprompted turn, so presence
// stays idle for it. Another character answers in a chat that is not a stage
// session, so the one on stage does not think along.
//
// Unread stays at zero: nothing reports whether the chat window is showing, so
// there is no read cursor to count against.
const chatPresence = computed<PresenceBubbleState>(() => stageAnswering.value ? presenceBubbleThinking : presenceBubbleIdle)
const presenceBubble = computed<PresenceBubbleState>(() => presenceOverride.value ?? chatPresence.value)
const speechStore = useSpeechStore()
const chatSession = useChatSessionStore()
const backgroundStore = useBackgroundStore()
const { activeBackgroundUrl } = storeToRefs(backgroundStore)

const { currentMotion } = storeToRefs(useLive2dParams())
const voice = useVoiceStore()
const cards = useAiriCardStore()
const characterState = useCharacterStateStore()
const live2d = createLive2D({
  controlPolicy: () => selectedAvatarModel.value?.type === 'live2d'
    ? selectedAvatarModel.value.config.controls
    : undefined,
})
useSharedLive2DExpressionPreview(live2d, selectedCharacterId, () => selectedAvatarModel.value?.id)

const live2dExpressionBackend = useLive2DExpressionBackend()
// Stage items exist only for Live2D models; another renderer on stage leaves no item file open.
const { items: live2dItems, reportStates: reportLive2DItemStates } = useLive2DStageItems({ active: () => stageModelRenderer.value === 'live2d' })
const mmdExpressionBackend = useMMDExpressionBackend()
// --- A VRM on the desktop stage. Its host loads only then, so a Live2D or windowed stage never loads three-mmd for it.
const vrmOnStage = computed(() => stageModelRenderer.value === 'vrm' && !!props.stageWorld)
const behaviorSettings = useCharacterBehaviorSettings()
const vrmStage = shallowRef<TravelStage>()
/** Her measured height and foot baseline, from the VRM scene; null until measured or off the stage. */
const vrmStageModel = shallowRef<StageModelMeasure | null>(null)
const vrmStagePlacement = shallowRef<PlacementRect | null>(null)
/** The model the host's director belongs to; a new one starts a new director. */
const vrmStageModelKey = shallowRef<string | null>(null)
let vrmDragging = false
/** Natural on the VRM stage fixates the cursor; the model looks at it only then, while its tracking is off. */
const vrmNoticesCursor = shallowRef(false)

/** The conductor's view of the VRM stage: the mind's posture and body intents reach the host's director. */
const vrmPerformanceScene: StagePerformanceScene = {
  setEmotion: episode => vrmStage.value?.host.performer.setEmotion(episode),
  applySlots: () => [],
  applyHolds: (commands, now) => vrmStage.value?.host.performer.applyHolds(commands, now),
  onSpeech: (event, turnId, now) => vrmStage.value?.host.performer.onSpeech(event, turnId, now),
  setMuted: muted => vrmStage.value?.host.performer.setMuted(muted),
  // The user's idle activities setting turns her own errands off, as on the MMD stage.
  setIdleDrive: drive => vrmStage.value?.host.setIdleDrive(behaviorSettings.document.idleActivities ? drive : null),
  attend: intent => vrmStage.value?.host.attend(intent),
  setAway: away => vrmStage.value?.host.setAway(away),
  setSettled: settled => vrmStage.value?.host.setSettled(settled),
  setRefractory: remaining => vrmStage.value?.host.setRefractory(remaining),
  natural: () => vrmStage.value?.host.naturalOrders(),
  // The mind's answer to a poke `onVRMInteract` reported; the VRM's own expression and Natural's reaction show it.
  reactToTouch: (intent) => {
    const response = vrmTouchAnswer(intent)
    if (response)
      playVrmTouch(response)
  },
}

const performanceRenderer = computed(() => selectStagePerformanceRenderer(stageModelRenderer.value, {
  scene: live2dSceneRef.value,
  capabilities: live2dSceneRef.value?.capabilities ?? NO_CAPABILITIES,
  expressionBackend: live2dExpressionBackend,
}, {
  scene: mmdSceneRef.value,
  capabilities: mmdSceneRef.value?.capabilities ?? NO_CAPABILITIES,
  expressionBackend: mmdExpressionBackend,
}, {
  scene: vrmStageModelKey.value ? vrmPerformanceScene : undefined,
  capabilities: vrmStageModelKey.value ? VRM_STAGE_CAPABILITIES : NO_CAPABILITIES,
  expressionBackend: undefined,
}))
/** Whether a VRM poke goes to the mind: VRM Natural plays and the stage declares her posture to the mind. */
const vrmTouchesMind = computed(() => stageModelRenderer.value === 'vrm' && vrmNaturalReady.value && performanceRenderer.value.capabilities.posture)
const situationStore = useSituationStore()
// Read only, never written from the stage. After a card switch the replicated reading still belongs to the previous
// card until the leader publishes the new one, so it counts as no reading.
function characterReading() {
  return characterState.cardId === cards.activeCardId ? characterState.reading : null
}
// The window's one mind lives in its store and outlives this stage; the leader's store connects it to the voice port.
const characterMindStore = useCharacterMindStore()
const characterMind = characterMindStore.mind
// The mind performs the body around its reach-out and widget lines on the newest mounted stage, and its idle acts on
// every mounted stage.
let mindStage: MindStageHandle | undefined
const { conductor: performanceConductor, settings: performanceSettings } = useStagePerformanceConductor({
  renderer: () => stageModelRenderer.value,
  scene: () => performanceRenderer.value.scene,
  capabilities: () => performanceRenderer.value.capabilities,
  expressionBackend: () => performanceRenderer.value.expressionBackend,
  bodyPort: () => stageModelRenderer.value === 'mmd'
    ? mmdSceneRef.value?.bodyPort ?? undefined
    : stageModelRenderer.value === 'vrm' && vrmStageModelKey.value ? vrmStage.value?.host.bodyTools : undefined,
  actionPort: () => stageModelRenderer.value === 'mmd' ? mmdSceneRef.value?.actionPort : undefined,
  listActions: () => stageModelRenderer.value === 'mmd' ? mmdSceneRef.value?.listActions() ?? [] : stageModelRenderer.value === 'vrm' ? VRM_LIBRARY_ACTIONS : [],
  // VRM Natural performs library acts; the animation mode performs none.
  performsActions: () => stageModelRenderer.value === 'vrm'
    ? vrmNaturalReady.value
    : performanceRenderer.value.capabilities.body,
  mood: () => stageModelRenderer.value === 'mmd' ? mmdSceneRef.value?.getMood() ?? null : live2dSceneRef.value?.getMood() ?? null,
  profile: performanceProfileOf,
  characterReading,
  idleHabits: () => activeProfile.value.habits,
  mind: characterMind,
  markMoment,
  // Each scene classifies touches only under its Natural driver and reports them to `performanceConductor.touch`.
  // The leader's situation store records the touch and runs her line; in a follower window it offers no view.
  voice: () => situationStore,
  // The conductor hands the scene's idle reports and its scene changes to the mind's host; only the newest stage's
  // reports reach the mind.
  mindStage: () => mindStage,
})
/**
 * A touched VRM bone. While Natural plays on the desktop stage, where the mind has a VRM performer, a poke goes to the
 * mind as the MMD and Live2D classifiers' pokes do, and the stage performs its answer (`vrmPerformanceScene`). Elsewhere,
 * and for a foot, the model answers locally as before.
 */
function onVRMInteract(target: VrmInteractionTarget) {
  const now = Date.now()
  const lastTriggeredAt = lastVrmInteractionAt.get(target) ?? 0
  if (now - lastTriggeredAt < VRM_INTERACTION_COOLDOWN_MS)
    return
  lastVrmInteractionAt.set(target, now)
  const report = vrmTouchReport(target)
  // VRM pokes never spoke before they reached the mind. They stay out of the situation, so they start no spoken
  // reaction and add to no poke burst a later MMD or Live2D poke could speak for.
  if (report && vrmTouchesMind.value)
    performanceConductor.touch(report, { speaks: false })
  else
    playVrmTouch(vrmLocalTouch(target))
}

const observability = useSituationObservabilityStore()
const stopPerformerRefusals = performanceConductor.onRefusal(refusal => observability.recordPerformerRefusal(refusal))
onUnmounted(stopPerformerRefusals)
onMounted(() => {
  mindStage = characterMindStore.attachStage({
    capabilities: () => performanceRenderer.value.capabilities,
    perform: intent => performanceConductor.perform(intent),
    seed: seed => performanceConductor.applySeed(seed),
    beat: intervalSeconds => performanceConductor.beat(intervalSeconds),
    performer: () => {
      const controller = performanceRenderer.value.scene?.natural?.()
      return controller ? { controller, model: stageModelSelected.value } : null
    },
  })
})
onUnmounted(() => mindStage?.detach())
// The host bumps `interactionSeq` on a drag release; the mind's attend carries it to the director.
watch(() => props.interactionSeq, (next, previous) => {
  if (next !== undefined && next !== previous)
    performanceConductor.interaction('drag')
})

const stageSelf = useStageSelfStore()

/**
 * The card performance profile of a performance signal: the character of the signal's turn
 * session, or the active card for lab pulses, tool calls, and turns that already ended.
 */
function performanceProfileOf(turnId: string | undefined) {
  const sessionId = turnId === undefined ? undefined : voice.activeTurns.find(turn => turn.turnId === turnId)?.sessionId
  const characterId = (sessionId === undefined ? undefined : chatSession.sessionMetas[sessionId]?.characterId) ?? cards.activeCardId
  // The stage mounts before cards initialize. A profile is optional and needs
  // only the card, not the initialized inference module defaults.
  return cards.getCard(characterId)?.extensions.airi.modules.performance
}

/** A performance cue with its origin; the turn id keeps speech-bound expressions inside their turn. */
interface StageCue {
  emotion?: EmotionPayload
  /** An LLM-named expression from an ACT marker for the active renderer. */
  expression?: string
  source: 'act' | 'devtools'
  turnId?: string
  /** Set when the ACT also named a Live2D motion, which the stage already played. */
  motionHandled?: boolean
}

const emotionsQueue = createQueue<StageCue>({
  handlers: [
    async (ctx) => {
      const { emotion, expression } = ctx.data
      if (stageModelRenderer.value === 'live2d' || stageModelRenderer.value === 'mmd') {
        // Declared faces use the mind; upstream drivers keep their own motion and expression paths.
        if (emotion) {
          if (performanceRenderer.value.capabilities.face) {
            performanceConductor.emotion(emotion.name, emotion.intensity, ctx.data.source, ctx.data.turnId)
          }
          else if (stageModelRenderer.value === 'mmd') {
            mmdSceneRef.value?.setClassicEmotion(emotion.name, emotion.intensity)
          }
          else if (!ctx.data.motionHandled) {
            currentMotion.value = { group: EMOTION_EmotionMotionName_value[emotion.name] }
          }
        }
        // After the emotion, so an explicit expression replaces the auto pick for its slot.
        if (expression) {
          if (performanceRenderer.value.capabilities.face)
            performanceConductor.expression(expression, undefined, 'act', ctx.data.turnId)
          else if (stageModelRenderer.value === 'live2d')
            await live2d.expressions.execute({ name: expression })
        }
        return
      }
      if (!emotion)
        return
      if (stageModelRenderer.value === 'vrm') {
        // console.debug('VRM emotion anime: ', ctx.data)
        const value = EMOTION_VRMExpressionName_value[emotion.name]
        if (!value)
          return

        await vrmViewerRef.value!.setExpression(value, emotion.intensity)
      }
      else if (stageModelRenderer.value === 'spine') {
        spineSceneRef.value?.setEmotion(emotion.name, emotion.intensity)
      }
      else if (stageModelRenderer.value === 'tachie') {
        tachieSceneRef.value?.setEmotion(toTachieEmotion(emotion.name), emotion.intensity)
      }
    },
  ],
})

const streamingControl = useLlmStreamingControlStore()

/**
 * Tachie archives only hold the nine original emotion images, so the newer stage emotions
 * show the nearest one: love as happy, flustered as awkward, and sleepy as neutral.
 */
function toTachieEmotion(name: Emotion): TachieEmotion {
  switch (name) {
    case Emotion.Love:
      return 'happy'
    case Emotion.Flustered:
      return 'awkward'
    case Emotion.Sleepy:
      return 'neutral'
    default:
      return name
  }
}

function toStageEmotionPayload(payload: { name: string, intensity: number }): EmotionPayload | undefined {
  switch (payload.name) {
    case 'happy':
      return { name: Emotion.Happy, intensity: payload.intensity }
    case 'sad':
      return { name: Emotion.Sad, intensity: payload.intensity }
    case 'angry':
      return { name: Emotion.Angry, intensity: payload.intensity }
    case 'think':
      return { name: Emotion.Think, intensity: payload.intensity }
    case 'surprised':
      return { name: Emotion.Surprise, intensity: payload.intensity }
    case 'awkward':
      return { name: Emotion.Awkward, intensity: payload.intensity }
    case 'question':
      return { name: Emotion.Question, intensity: payload.intensity }
    case 'curious':
      return { name: Emotion.Curious, intensity: payload.intensity }
    case 'neutral':
      return { name: Emotion.Neutral, intensity: payload.intensity }
    case 'love':
      return { name: Emotion.Love, intensity: payload.intensity }
    case 'flustered':
      return { name: Emotion.Flustered, intensity: payload.intensity }
    case 'sleepy':
      return { name: Emotion.Sleepy, intensity: payload.intensity }
    default:
      return undefined
  }
}

const cueAttentionByLook: Record<StreamingControlLook, PerformanceCueAttention> = {
  you: 'camera',
  screen: 'screen',
  away: 'aside',
}

/**
 * Attention that an ACT cue's `look` asked for, with the turn that asked. A later ACT of the
 * same turn without `look` keeps it; it ends when that turn leaves the active voice turns.
 */
const cueLook = shallowRef<{ turnId: string | undefined, attention: PerformanceCueAttention } | null>(null)

/**
 * Whether a cue of this session may move the character on stage. In a chat with another character the stage gives only
 * the voice and the lip sync. A cue without a session comes from this window's own tools, such as the devtools lab. The
 * answer changes when another character takes the stage, so ask for each cue.
 */
function movesStage(sessionId: string | undefined) {
  return sessionId === undefined || chatSession.isStageSession(sessionId)
}

chatHookCleanups.push(streamingControl.onSignal(async (signal, context) => {
  if (signal.type === 'act') {
    if (!movesStage(context.sessionId))
      return
    const act = normalizeActPayload(signal.payload)
    if (act.look) {
      cueLook.value = { turnId: context.turnId, attention: cueAttentionByLook[act.look] }
    }
    else if (cueLook.value && cueLook.value.turnId !== context.turnId) {
      // A cue from another turn never carries its gaze over.
      cueLook.value = null
    }
    const motion = stageModelRenderer.value === 'live2d' && act.motion ? act.motion : undefined
    if (motion)
      currentMotion.value = { group: motion }
    // The mind hears it under every driver; the conductor plays its answer under the Natural driver of Live2D and MMD only.
    if (act.gesture)
      performanceConductor.gesture(act.gesture.kind, act.gesture.count, 'act', context.turnId)
    // The MMD scene resolves the label against the clips the user exposed; the gesture rides along so it can be superseded.
    if (act.action && stageModelRenderer.value === 'mmd')
      performanceConductor.action(act.action, act.gesture)
    // VRM Natural plays the library acts itself; a cue nod is its library nod.
    if (stageModelRenderer.value === 'vrm') {
      const label = act.action && isLibraryActLabel(act.action) ? act.action : act.gesture?.kind === 'nod' ? 'nod' : null
      if (label)
        vrmViewerRef.value?.performAct(label)
    }
    const emotion = act.emotion ? toStageEmotionPayload(act.emotion) : undefined
    if (emotion || act.expression) {
      // eslint-disable-next-line no-console
      console.debug('performance cue detected', emotion, act.expression)
      emotionsQueue.enqueue({ emotion, expression: act.expression, source: 'act', turnId: context.turnId, motionHandled: motion !== undefined })
    }
    return
  }

  if (signal.type === 'delay') {
    // eslint-disable-next-line no-console
    console.debug('delay detected', signal.seconds)
    // With speech on, the speech track holds the voice and the cues after this DELAY for the same time,
    // so this wait changes nothing there. With speech muted, specials are dispatched from the token hook,
    // and this wait is what paces them.
    await sleep(signal.seconds * 1000)
  }
}))

// Play special token: plugin CALL, delay, or emotion.
async function playSpecialToken(
  special: string,
  options?: {
    turnId?: string
    sessionId?: string
    intentId?: string
    streamId?: string
  },
) {
  await streamingControl.dispatchWith(special, {
    turnId: options?.turnId,
    sessionId: options?.sessionId,
    intentId: options?.intentId,
    streamId: options?.streamId,
  })
}

// --- Performance state for the Natural motion driver
// This stage is the only writer. It resolves every 250 ms, so dwell and release timers advance
// without input changes, and at once when an input changes, so the listening release is anchored
// on the moment user speech ends.

/** User speech from the voice host, which is this stage's own window: the stage connects its output. */
const userSpeaking = computed(() => voice.userSpeaking)
/** Epoch milliseconds of the last pointer move the stage received, or `null` before the first one. */
const cursorMovedAtMs = shallowRef<number | null>(null)
// A later reading at the same place (`sampledAt` alone changed) is no move.
watch(() => props.cursorPosition, (position, previous) => {
  if (position !== undefined && (position.x !== previous?.x || position.y !== previous?.y))
    cursorMovedAtMs.value = Date.now()
})
/** Epoch milliseconds of the user's last own turn, typed or spoken, or `null` before the first one. */
const userTurnAtMs = shallowRef<number | null>(null)
const { snapshot: desktopActivity } = storeToRefs(useDesktopActivityStore())
const visibility = useDocumentVisibility()
const naturalPerformanceOverride = useNaturalPerformanceOverride()
const { performanceOverride } = storeToRefs(naturalPerformanceOverride)
// Only the leader window folds foreground samples; AIRI's own windows never become activity, and followers read null.
const situation = useSituationStore()
const foregroundCategory = computed(() => situation.foregroundCategory)
let performanceMemory: ResolverMemory = initialResolverMemory
let performanceInputs: PerformanceInputs
const performance = shallowRef<PerformanceState>(resolvePerformance())
watch(() => performance.value.mode, mode => stageSelf.setPerformanceMode(mode), { immediate: true })
onUnmounted(() => stageSelf.setPerformanceMode(null))

function resolvePerformance(): PerformanceState {
  performanceInputs = {
    nowMs: Date.now(),
    speaking: nowSpeaking.value,
    userSpeaking: userSpeaking.value,
    generating: stageAnswering.value,
    cursorMovedAtMs: cursorMovedAtMs.value,
    desktop: desktopActivity.value,
    userTurnAtMs: userTurnAtMs.value,
    visible: visibility.value === 'visible',
    override: performanceOverride.value,
    cueAttention: cueLook.value?.attention ?? null,
    foregroundCategory: foregroundCategory.value,
  }
  const resolution = resolvePerformanceState(performanceInputs, performanceMemory)
  performanceMemory = resolution.memory
  // The mind answers the edges of this call, a return or a desktop event, in the same call stack.
  performanceConductor.desktop(resolution.events)
  return resolution.state
}

// What holds now that a tagged pastime can fit: the hour, the foreground app, the music and her mood. The music is
// what the character mind hears.
let occasionMemory = initialOccasionMemory
function activeOccasions() {
  // The lab can name the occasions itself, so a pastime tagged for the morning can be watched at any hour.
  if (naturalPerformanceOverride.occasionOverride !== null)
    return naturalPerformanceOverride.occasionOverride
  const now = new Date()
  const localHour = localHourOf(now.getTime())
  const drive = idleDriveOf(characterReading(), now.getTime(), localHour)
  const resolved = resolveOccasions({
    nowMs: now.getTime(),
    localHour,
    localDay: localDayNumber(now.getTime()),
    present: !performance.value.away,
    sleepiness: drive.sleepiness,
    solitude: drive.solitude,
    valence: drive.valence,
    music: characterMind.state.music.playing,
    category: foregroundCategory.value,
  }, occasionMemory)
  occasionMemory = resolved.memory
  return resolved.occasions
}

// Pastimes and sleep props from the model's own expressions; only the Live2D expression store supports them.
const idleProps = useIdleProps({
  backend: () => stageModelRenderer.value === 'live2d' ? live2dExpressionBackend : undefined,
  enabled: () => performanceRenderer.value.capabilities.posture && behaviorSettings.document.idleActivities && !props.paused,
  report: entry => stageSelf.report(entry),
  answer: (seq, outcome) => live2dSceneRef.value?.answerIdleErrand(seq, outcome),
  occasions: activeOccasions,
  // The moment rest lives in the window's mind, so every stage and a remount share it.
  momentRest: () => characterMind.state.refractory.momentRest,
  momentMarked: entryId => performanceConductor.performerReport({ kind: 'moment-marked', entryId }),
})
const idleReports = createEventHook<IdleBehaviourReport>()
const speechActingReports = createEventHook<SpeechActingReport>()
/**
 * Each idle report of the Live2D or MMD scene. A pastime ends before the sleep that follows it is reported, so the
 * situation closes them in order. The props follow only a Live2D model; for another one they have no backend.
 */
function onIdle(report: IdleBehaviourReport) {
  idleProps.onIdleBehaviour(report)
  stageSelf.idle(report)
  void idleReports.trigger(report)
}

/** What the MMD body director stamped; the mind keeps the refractories and sends them back to every stage. */
function onBodyReports(reports: readonly PerformerReport[]) {
  for (const report of reports)
    performanceConductor.performerReport(report)
}

/** A moment the mind decided, such as a poke or a finished pet; she may mark it with one of her own expressions. */
function markMoment(moment: Moment, intentId: string) {
  idleProps.onMoment(moment, { intentId })
}

// --- The VRM stage host: loaded on demand, then stepped by the VRM model's frames.
watch(vrmOnStage, async (on) => {
  if (!on || vrmStage.value)
    return
  const { createTravelStageHost } = await import('@proj-airi/stage-ui-mmd/composables/mmd/travel-stage-host')
  if (vrmOnStage.value && !vrmStage.value) {
    vrmStage.value = createTravelStageHost({
      reportIdle: reports => performanceConductor.idleReport(reports),
      reportBody: onBodyReports,
      reportCursor: reports => performanceConductor.cursor(reports),
      cursorAttention: () => behaviorSettings.document.cursorAttention,
    })
  }
}, { immediate: true })
// A new model, or the same one loaded again from a new URL, is measured once it stands on the stage; until then the
// director binds to no model, so it neither reads the old load's measurement nor hands the new one a goal issued while
// it loaded, and the page places her again once she is measured.
watch([() => stageModelSelected.value, () => stageModelSelectedUrl.value], () => {
  vrmStageModel.value = null
  vrmStagePlacement.value = null
}, { flush: 'sync' })
watch([vrmStage, vrmOnStage, vrmStageModel, () => stageModelSelected.value], ([stage, on, model, modelId]) => {
  if (!stage)
    return
  const key = on && model ? modelId ?? null : null
  if (key === vrmStageModelKey.value)
    return
  if (key)
    stage.host.load(key)
  else
    stage.host.unload()
  vrmStageModelKey.value = key
  stage.publish(globalThis.performance.now(), { modelKey: key, stageModel: key ? model : null, placement: key ? vrmStagePlacement.value : null, world: props.stageWorld }, true)
})
onUnmounted(() => vrmStage.value?.host.unload())

// --- VRM frame measurement on both hosts: the motion diagnostics meter loads with the VRM scene. The model times its
// frames only while a measurement runs; in a window, where no travel host publishes, the meter publishes her model key.
const vrmFrameMeter = shallowRef<SceneFrameMeter>()
watch(() => stageModelRenderer.value === 'vrm', async (on) => {
  if (!on || vrmFrameMeter.value)
    return
  const [{ createSceneFrameMeter }, { VRM_RENDERER_STAGES }] = await Promise.all([
    import('@proj-airi/stage-ui-mmd/composables/mmd/scene-frame-meter'),
    import('@proj-airi/stage-ui-three/composables/vrm/frame-meter'),
  ])
  vrmFrameMeter.value ??= createSceneFrameMeter({ publishes: () => !vrmOnStage.value, engineStages: VRM_RENDERER_STAGES })
}, { immediate: true })
// A measurement of a model that is no longer shown ends without a result.
watch([() => stageModelRenderer.value === 'vrm' && componentState.value === 'mounted', vrmFrameMeter], ([shown, meter]) => {
  if (!shown)
    meter?.unload()
})

/** The VRM model asks once a frame where she should walk; the host's director answers from the stage. */
function vrmTravel(state: TravelStageState & TravelStageMeasured) {
  const stage = vrmStage.value
  const world = props.stageWorld
  if (!stage || !world || !vrmStageModelKey.value) {
    vrmNoticesCursor.value = false
    return null
  }
  const now = globalThis.performance.now()
  const request = stage.host.frame(state, {
    world,
    performance: performance.value,
    speaking: nowSpeaking.value || performance.value.mode === 'talking',
    cursor: props.cursorPosition ?? null,
    chat: props.chatTarget?.bounds ? { bounds: props.chatTarget.bounds, visible: props.chatTarget.visible, coversHome: props.chatTarget.coversHome ?? false } : null,
    screen: props.screenPlacement ?? null,
    placement: vrmStagePlacement.value,
    dragging: vrmDragging,
    clientWidth: document.documentElement.clientWidth,
  }, now)
  vrmNoticesCursor.value = stage.host.gazeOnCursor
  stage.publish(now, { modelKey: vrmStageModelKey.value, stageModel: vrmStageModel.value, placement: vrmStagePlacement.value, world, measured: state })
  return request
}

function onVRMStageModel(model: StageModelMeasure & { src: string } | null) {
  // A model replaced while it was measured can still report; only the load the stage now shows binds the director.
  if (model && model.src !== stageModelSelectedUrl.value)
    return
  vrmStageModel.value = model && { height: model.height, footBaselineY: model.footBaselineY, halfWidth: model.halfWidth, soleReserve: model.soleReserve }
  if (!model)
    vrmStagePlacement.value = null
}

// The outgoing model keeps rendering while its replacement loads; only the measured model the stage now shows places her.
function onVRMPlacement(rect: PlacementRect) {
  if (!vrmStageModel.value)
    return
  vrmStagePlacement.value = rect
  emit('placement', rect)
}

function onVRMRoot(x: number) {
  if (vrmStageModel.value)
    emit('root', x)
}

function updatePerformance() {
  const next = resolvePerformance()
  const current = performance.value
  // A new object every tick would re-render the scene four times a second for nothing.
  if (next.mode !== current.mode || next.attention !== current.attention || next.away !== current.away)
    performance.value = next
}

// --- Chat activity for the Natural motion driver: typing timing and typed-send counters, never text.

// Same-page composers also reach this listener. A stage that passes no `chatTarget` stays inert,
// so Natural's chat input is null there.

/** Latest report per composer that holds a draft; a composer that reports no draft is dropped. */
const chatComposerReports = new Map<string, ChatComposerReport & { sessionId: string }>()
let chatSentSeq = 0
const chatActivity = shallowRef<ChatActivity>({ typing: false, sentSeq: 0 })

function updateChatActivity() {
  // Typing to another character is not typing to her. The filter runs each time, because the character on stage can change.
  const reports = [...chatComposerReports.values()].filter(report => movesStage(report.sessionId))
  const next = chatActivityFrom(reports, Date.now(), chatSentSeq)
  const current = chatActivity.value
  if (next.typing !== current.typing || next.sentSeq !== current.sentSeq)
    chatActivity.value = next
}

const disposeChatComposerActivityListener = getSpeechBusContext().on(chatComposerActivityChangedEvent, ({ body }) => {
  if (!body)
    return
  if (body.hasDraft)
    chatComposerReports.set(body.sourceId, { sessionId: body.sessionId, hasDraft: true, lastInputAtMs: body.lastInputAtMs })
  else
    chatComposerReports.delete(body.sourceId)
  updateChatActivity()
})
// Voice sends never emit this event, so only typed sends reach the mind as `chat` `sent`. The MMD director still
// counts them through `chatActivity` until it acts on intents.
const disposeChatComposerSentListener = getSpeechBusContext().on(chatComposerSentEvent, ({ body }) => {
  if (!body || !movesStage(body.sessionId))
    return
  chatSentSeq++
  updateChatActivity()
  performanceConductor.chat('sent', body.words)
})
// Each hidden -> visible transition of the host's chat reaches the mind as `chat` `unfold`. The first observation only
// records visibility, so a chat already open when the stage mounts never counts as an unfold.
let chatVisible: boolean | undefined
watch(() => props.chatTarget?.visible, (visible) => {
  if (visible === undefined)
    return
  if (chatVisible === false && visible)
    performanceConductor.chat('unfold')
  chatVisible = visible
}, { immediate: true })

// The typing window closes without a new report, so the same tick re-evaluates it.
useIntervalFn(() => {
  updatePerformance()
  updateChatActivity()
}, 250)
watch([nowSpeaking, userSpeaking, stageAnswering, cursorMovedAtMs, desktopActivity, userTurnAtMs, visibility, performanceOverride, cueLook, foregroundCategory], updatePerformance)

// The devtools Natural lab fires emotions through the same queue the chat uses.
onUnmounted(naturalPerformanceOverride.onEmotionPulse((pulse) => {
  const emotion = toStageEmotionPayload({ name: pulse.name, intensity: pulse.nominal })
  if (emotion)
    emotionsQueue.enqueue({ emotion, source: 'devtools' })
}))

// The lab's gesture buttons go through the conductor and the mind, as ACT gestures do; they play only under Natural.
onUnmounted(naturalPerformanceOverride.onGestureRequest(request => performanceConductor.gesture(request.kind, request.count, 'devtools')))
// The window's mind store answers the lab's idle requests once a stage attaches (see `useCharacterMindStore`).
// The lab's pastime and moment buttons go through the stage's own realiser, which ignores them outside Natural.
onUnmounted(naturalPerformanceOverride.onPastimeRequest(() => idleProps.playPastime()))
onUnmounted(naturalPerformanceOverride.onMomentRequest(moment => idleProps.onMoment(moment, { force: true })))
useIntervalFn(() => naturalPerformanceOverride.publishIdleLife(idleProps.state()), 1000)

// The dev-only motion QA bridge answers remote-debug commands through this stage's real input paths. The
// flag exists only when the Electron main process enabled the bridge and the renderer set it before mounting;
// production builds drop this block, and with it the only import of the handler module.
if (import.meta.env.DEV && isMotionQaBridgeEnabled()) {
  const scope = getCurrentScope()
  // Resolved in setup: the bridge starts after an await, where injection has no component. The maintenance stores are
  // created in the app's context only when QA deletes all data, so a bridge-enabled stage creates the stores that
  // production creates.
  const hostData = useHostDataDeletion()
  const app = getCurrentInstance()?.appContext.app
  void import('../../composables/performance/use-motion-qa-bridge')
    .then((module) => {
      // The stage may unmount before the module arrives; a stopped scope must not gain handlers.
      if (scope?.active) {
        scope.run(() => module.useMotionQaBridge({
          chat: useChatStore(),
          sendChat: async (text) => {
            const sessionId = await useChatSessionStore().ensureCurrentSession()
            await useChatStore().send({ sessionId, text })
          },
          voicing: () => speechVoicing.value,
          mind: characterMind,
          onRefusal: listener => performanceConductor.onRefusal(listener),
          onIdle: idleReports.on,
          onSpeechActing: speechActingReports.on,
          modelLoaded: () => componentState.value === 'mounted',
          prepareModelImport: () => { componentState.value = 'pending' },
          emotionsQueue,
          dispatchAct: marker => streamingControl.dispatchWith(marker),
          renderError: () => stageRenderError.value,
          chatRead: (cue, words) => performanceConductor.chat(cue, words),
          performance: () => ({ inputs: performanceInputs, state: performance.value }),
          evaluateVoice: () => useSituationObservabilityStore().evaluateGateLeader(),
          deleteAllData: async () => {
            if (!app)
              throw new Error('The stage has no app to delete all data in')
            await app.runWithContext(() => useDataMaintenance()).deleteAllDataWithHost(hostData?.all)
          },
        }))
      }
    })
    .catch(error => console.error('[Stage] The motion QA bridge could not start:', errorMessageFrom(error) ?? 'unknown error'))
}

/** Adds text of the reply being spoken to the caption overlay and the presentation channel. */
function showSpeechText(turn: TurnRef, text: string) {
  assistantCaption.value += ` ${text}`
  try {
    postCaption({ type: 'caption-assistant', text, turnKey: turnKey(turn) })
    postPresent({ type: 'assistant-append', text })
  }
  catch (error) {
    console.error('Speech presentation channel failed', error)
  }
}

let disconnectLipSync: (() => void) | undefined
let disconnectAnalyser: (() => void) | undefined

const avatarTouch = useAvatarTouchStore()
// A burst of touches on the avatar becomes one notification for the character.
// The avatar already plays its own reaction, so a skipped notification still shows the touch.
const avatarTouchAggregator = createAvatarTouchAggregator({
  onSummary: (summary) => {
    // A reply in progress keeps the floor. A notification reply would play over it.
    // A burst that ends after a change to Natural is dropped, because Natural has its own touch reaction.
    if (voice.activeTurns.length > 0 || performanceRenderer.value.capabilities.posture)
      return
    void avatarTouch.notifyTouch(summary).catch(error => console.error('Avatar touch notification failed', error))
  },
})
/**
 * A tap or pat that the Live2D scene recognized. Under Natural, the mind's answer to the scene's `naturalTouch` is the
 * only reaction to a touch (`performanceConductor.touch`), so the character is not also notified here.
 */
function onAvatarTouch(touch: AvatarTouch) {
  if (!performanceRenderer.value.capabilities.posture)
    avatarTouchAggregator.record(touch)
}
// Lip sync and the spectrum analyser connect to the playback through voice output plugins.
// The playback connects them before this volume, so a low volume does not change the mouth or the analyser.
const speechDestination = audioContext.createGain()
speechDestination.connect(audioContext.destination)
/** Connects a renderer node, for example the VRM or MMD lip sync worklet, to the played speech. */
const connectSpeech = (node: AudioNode) => voice.connectSpeechNode(node)
// setTargetAtTime smooths slider drags into the gain, so volume changes do not click.
watch(speechVolume, (volume) => {
  speechDestination.gain.setTargetAtTime(volume, audioContext.currentTime, 0.05)
}, { immediate: true })
const browserPlayback = new BrowserPlayback(audioContext, { destination: speechDestination })
const playback = new Playback(browserPlayback)
/**
 * The playback of one response. Its group plays behind a gate of its own, which the voice host's stop worker can
 * withdraw on the audio thread while a render frame holds this page, so a Stop pressed before her first sound keeps
 * the reply silent. Without a loaded gate the group plays as before.
 */
function responsePlayback(turn: TurnRef): AudioPlayback<AudioNode> {
  return {
    nowMs: () => playback.nowMs(),
    output: playback.output,
    connect: playback.connect,
    openGroup: (label) => {
      const gate = browserPlayback.openGate()
      if (!gate)
        return playback.openGroup(label)
      voice.openSpeechGate(turn, gate.remote())
      return playback.openGroup(label, { gate })
    },
  }
}
/**
 * Times Natural's library speech acting on MMD and VRM to the played speech: a turn's first sound may wait up to
 * `SPEECH_LEAD_LIMIT_MS` for an opening beat to prepare, and the body follows the stresses on the playback clock.
 * Every other renderer and mode has no acting body, so its speech plays as before.
 */
const speechActing = new SpeechActing({
  body: () => stageModelRenderer.value === 'mmd'
    ? mmdSceneRef.value?.speechActing() ?? null
    : stageModelRenderer.value === 'vrm' ? vrmViewerRef.value?.speechActing() ?? null : null,
  nowMs: () => playback.nowMs(),
  allowanceMs: SPEECH_LEAD_LIMIT_MS,
  onReport: report => void speechActingReports.trigger(report),
})

function resetSpeakingState() {
  nowSpeaking.value = false
  mouthOpenSize.value = 0
}

/** The playing clips that the body on stage acts to: those of a stage session. */
const actedClips = new Set<string>()

/** Ends the look and the speech leases of each turn that no longer moves the character on stage. */
function syncStageTurns() {
  const turns = voice.activeTurns.filter(turn => movesStage(turn.sessionId))
  const cueTurnId = cueLook.value?.turnId
  if (cueLook.value && !turns.some(turn => turn.turnId === cueTurnId))
    cueLook.value = null
  performanceConductor.syncActiveTurns(turns.map(turn => turn.turnId))
}

// A response leaves the active turns after its playback drains, or at once
// when it is canceled or interrupted. Each turn that leaves ends its own speech leases.
watch(() => voice.activeTurns, (turns) => {
  if (turns.length === 0) {
    speechVoicing.value = false
    speechActing.clear()
  }
  syncStageTurns()
})

// Another character took the stage. The voice of the previous one plays on, with its captions and lip sync, but the
// body stops acting to it, and no clip that still plays reports its end.
watch(() => cards.activeCardId, () => {
  speechActing.clear()
  actedClips.clear()
  syncStageTurns()
})

/** The speech provider and model of the character of the chat that this window shows. */
const shownChatSpeech = computed(() => {
  const [characterId] = chatSession.characterMembersOf(chatSession.activeSessionId)
  if (!cards.ready || !characterId || !cards.getCard(characterId))
    return undefined

  return cards.getModules(characterId).speech
})
// The speech store loads the voice catalog of its own selection only. A reply reads the language of
// its voice from the catalog of the character's provider, so load that catalog when it is another provider.
watch([() => shownChatSpeech.value?.provider, () => shownChatSpeech.value?.model], async ([provider, model]) => {
  if (provider)
    await speechStore.loadVoicesForCharacter(provider, model || undefined)
}, { immediate: true })
const disconnectVoiceOutput = voice.connectOutput((turn, userStop) => {
  // A Stop clears the caption at once. A clip can still report its start while the playback stops, and that start must
  // not bring the text back, but the mouth and the playback state follow it.
  const showText = (text: string) => {
    if (!userStop.aborted)
      showSpeechText(turn, text)
  }
  userStop.addEventListener('abort', () => {
    try {
      postCaption({ type: 'caption-assistant', text: '', turnKey: turnKey(turn) })
    }
    catch (error) {
      console.warn('[Stage] Failed to clear the caption of a stopped turn (channel may be closed)', { error })
    }
  }, { once: true })
  const output = {
    playback: responsePlayback(turn),
    onSpecial: (special: string) => void playSpecialToken(special, turn),
    // An ASCII face alone in a segment is never spoken, so no clip carries it to the caption.
    onDisplayText: showText,
    onPlaybackReady: ({ id }: SpeechClip, audio: ReadyAudio & { readonly opening: boolean }) => movesStage(turn.sessionId) ? speechActing.ready(id, audio) : undefined,
    onPlaybackStart: ({ id, text, sentenceStart }: SpeechClip, startedAtMs: number) => {
      if (movesStage(turn.sessionId)) {
        actedClips.add(id)
        speechActing.started(id, startedAtMs)
        performanceConductor.clipStart(turn.turnId, id, sentenceStart)
      }
      playingCount += 1
      nowSpeaking.value = true
      speechVoicing.value = true
      showText(text)
    },
    onPlaybackEnd: ({ id }: SpeechClip, end: SpeechClipEnd) => {
      speechActing.ended(id, end.status)
      // The end of a clip cues a pause gesture, so only a clip that she acted to reports it.
      if (actedClips.delete(id))
        performanceConductor.clipEnd(turn.turnId, id, end.status)
      playingCount -= 1
      if (playingCount === 0)
        resetSpeakingState()
    },
    // A clip stopped during its lead-in was never heard: nothing was announced, and its prepared beat eases out.
    onPlaybackWithdrawn: ({ id }: SpeechClip) => speechActing.ended(id, 'withdrawn'),
  }
  if (speechMuted.value)
    return { ...output, synthesize: async () => null }
  try {
    const [characterId] = chatSession.characterMembersOf(turn.sessionId)
    if (!characterId)
      throw new Error('The response session has no character')
    return speechStore.createOutput(turn, cards.getModules(characterId).speech, output, audioContext)
  }
  catch (error) {
    // Text replies remain available when optional speech output is not configured.
    console.error('Speech output is unavailable', error)
    return { ...output, synthesize: async () => null }
  }
}, playback)

function startLipSyncLoop() {
  if (lipSyncLoopId.value)
    return

  const tick = () => {
    if (!nowSpeaking.value || !live2dLipSync.value) {
      mouthOpenSize.value = 0
    }
    else {
      mouthOpenSize.value = live2dLipSync.value.getMouthOpen()
    }
    performanceConductor.sampleVoiceLevel(mouthOpenSize.value)
    lipSyncLoopId.value = requestAnimationFrame(tick)
  }

  lipSyncLoopId.value = requestAnimationFrame(tick)
}

function stopLipSyncLoop() {
  if (lipSyncLoopId.value) {
    cancelAnimationFrame(lipSyncLoopId.value)
    lipSyncLoopId.value = undefined
  }

  mouthOpenSize.value = 0
}

function resetLive2dLipSync() {
  stopLipSyncLoop()

  disconnectLipSync?.()
  disconnectLipSync = undefined
  live2dLipSync.value?.dispose()
  live2dLipSync.value = undefined
  lipSyncStarted.value = false
}

const usesSharedSpeechLevel = computed(() => stageModelRenderer.value === 'live2d' || stageModelRenderer.value === 'mmd')

function syncLipSyncLoop() {
  if (usesSharedSpeechLevel.value && !props.paused && lipSyncStarted.value) {
    startLipSyncLoop()
    return
  }

  stopLipSyncLoop()
}

async function setupLipSync() {
  if (!usesSharedSpeechLevel.value) {
    resetLive2dLipSync()
    return
  }

  if (lipSyncStarted.value)
    return

  try {
    const lipSync = await createLive2DLipSync(audioContext, wlipsyncProfile as Profile, live2dLipSyncOptions)
    if (!usesSharedSpeechLevel.value) {
      lipSync.dispose()
      return
    }
    live2dLipSync.value = lipSync
    disconnectLipSync = connectSpeech(lipSync.input)
    await audioContext.resume()
    lipSyncStarted.value = true
    syncLipSyncLoop()
  }
  catch (error) {
    resetLive2dLipSync()
    console.error('Failed to setup Live2D lip sync', error)
  }
}

function setupAnalyser() {
  if (!audioAnalyser.value) {
    audioAnalyser.value = audioContext.createAnalyser()
    disconnectAnalyser = connectSpeech(audioAnalyser.value)
  }
}

watch(speechMuted, muted => performanceConductor.setMuted(muted), { immediate: true })

watch(speechMuted, (muted) => {
  if (muted) {
    for (const turn of voice.activeTurns)
      voice.getSpeech(turn)?.cancel('Speech muted')
  }
})

// Only a reply that speaks drives speech and expression. Background work and scene replies never speak here.
function holdsVoice(context: { speaks?: boolean }) {
  return context.speaks ?? false
}

/**
 * Unprompted turns of the active session whose speech surface is reset at their first literal.
 * A declined turn emits no literal, so the previous caption stays.
 */
const deferredSurfaceResets = new Set<string>()

/** Whether a turn's trigger message is the touch that started a reaction turn. */
function isTouchReaction(message: ChatStreamEventContext['message']) {
  return message.role === 'user' && message.trigger?.topicKey === TOUCH_TOPIC_KEY
}

chatHookCleanups.push(onBeforeMessageComposed(async (_message, context) => {
  if (!holdsVoice(context))
    return
  // A touch reaction turn doses no mood from its own cues: the touch that started it already dosed mood.
  if (isTouchReaction(context.message))
    performanceConductor.markMoodless(context.turnId)
  // A turn that does not answer the owner waits for the reply that the owner hears. An unprompted turn can still be
  // declined, so it must not stop that reply either.
  voice.startResponse(context, { notice: context.origin === 'unprompted' || (context.message.role === 'user' && Boolean(context.message.notice)) })
  if (context.sessionId === chatSession.activeSessionId) {
    if (context.origin === 'unprompted')
      deferredSurfaceResets.add(context.turnId)
    else
      resetAssistantSpeechSurface('new-message')
  }
  setupAnalyser()
  await setupLipSync()
}))

chatHookCleanups.push(onBeforeSend(async (_message, context) => {
  // Background work and scene replies show nothing on the stage.
  if (!holdsVoice(context))
    return
  // The model may still decline an unprompted turn, so the character does not look like she is answering.
  if (context.origin !== 'unprompted') {
    if (movesStage(context.sessionId))
      currentMotion.value = { group: EmotionThinkMotionName }
    // A turn of the user's own proves they are here, in any session: a spoken one moves no pointer.
    // A notice reports finished background work. The owner did not write it, so it proves nothing.
    if (!context.message.notice)
      userTurnAtMs.value = Date.now()
  }
}))

chatHookCleanups.push(onTokenLiteral(async (literal, context) => {
  if (deferredSurfaceResets.delete(context.turnId))
    resetAssistantSpeechSurface('unprompted-speech')
  if (holdsVoice(context) && !speechMuted.value)
    await voice.getSpeech(context)?.write(literal)
}))

chatHookCleanups.push(onTokenSpecial(async (special, context) => {
  if (!holdsVoice(context))
    return
  // MOOD cues belong to the character-state store, which reads them from the chat hooks. They are no stage cue, so
  // they never reach the streaming-control controller, which would reject them.
  if (MOOD_CUE_MARKER.test(special))
    return
  if (speechMuted.value)
    await playSpecialToken(special, { turnId: context.turnId, sessionId: context.sessionId })
  else
    voice.getSpeech(context)?.special(special)
}))

// A held turn that is cancelled or fails before it speaks never reaches its stream end.
chatHookCleanups.push(getSpeechBusContext().on(voiceGenerationEnded, ({ body }) => {
  if (body)
    deferredSurfaceResets.delete(body.turnId)
}))

chatHookCleanups.push(onStreamEnd(async (context) => {
  deferredSurfaceResets.delete(context.turnId)
  void voice.finishResponse(context).catch(error => console.error('Speech response completion failed', error))
}))

// ACT compliance for the devtools Situation inspector. Rejections arrive while the speech of the turn plays.
const actCompliance = useActComplianceStore()
chatHookCleanups.push(onStreamEnd(async (context) => {
  actCompliance.recordStreamEnd(context, Date.now())
}))
chatHookCleanups.push(streamingControl.onRejected(({ turnId, special }) => {
  actCompliance.recordRejected(turnId, special)
}))

chatHookCleanups.push(onAssistantResponseEnd(async (_message, context) => {
  if (!holdsVoice(context))
    return
  void voice.finishResponse(context).catch(error => console.error('Speech response completion failed', error))
}))

// A press on a card plays its emotion and its line on the character as a reply does. What no press led to never comes
// here, because the character mind decides about it. The line plays as a notice: it waits for the reply that she says
// now, and a newer message of the owner stops it. No chat turn holds the line, so that only stops the playback. In a chat
// with a character who is not on stage, the line plays with the voice of that character, and the cue of the emotion moves
// nothing (see `movesStage`).
chatHookCleanups.push(cardRuntime.onAct(({ sessionId, emotion, line }) => {
  const token = emotion ? `<|ACT ${JSON.stringify({ emotion: { name: emotion, intensity: 1 } })}|>` : undefined
  if (!line || speechMuted.value) {
    if (token)
      void playSpecialToken(token, { sessionId })
    return
  }
  void (async () => {
    const turn = { sessionId, turnId: nanoid() }
    voice.startResponse(turn, { notice: true, recorded: false })
    try {
      setupAnalyser()
      await setupLipSync()
      const speech = voice.getSpeech(turn)
      if (token)
        speech?.special(token)
      await speech?.write(line)
    }
    finally {
      await voice.finishResponse(turn)
    }
  })().catch(error => console.error('[Stage] The line of a card did not play:', errorMessageFrom(error) ?? 'unknown error'))
}))

// Resume audio context on first user interaction (browser requirement)
let audioContextResumed = false
function resumeAudioContextOnInteraction() {
  if (audioContextResumed || !audioContext)
    return
  audioContextResumed = true
  audioContext.resume().catch(() => {
    // Ignore errors - audio context will be resumed when needed
  })
}

// The listeners close over this setup scope, so a listener that outlives the
// stage keeps the whole unmounted stage alive, including its WebGL canvas.
// `useEventListener` removes them on unmount if no interaction came first.
useEventListener(['click', 'touchstart', 'keydown'], resumeAudioContextOnInteraction, { once: true, passive: true })

// NOTICE:
// DuckDB stays off until a separate layer owns it. Nothing reads it yet,
// and its WebAssembly worker kept 320-390 MB of memory in iOS Safari.
// Restore when a feature uses DuckDB.
// onMounted(async () => {
//   await getDb()
// })

watch([stageModelRenderer, () => props.paused], ([renderer]) => {
  if (renderer === 'godot') {
    componentState.value = 'mounted'
  }

  if (!usesSharedSpeechLevel.value) {
    resetLive2dLipSync()
    return
  }

  syncLipSyncLoop()
}, { immediate: true })

function canvasElement() {
  if (stageModelRenderer.value === 'live2d')
    return live2dSceneRef.value?.canvasElement()

  else if (stageModelRenderer.value === 'vrm')
    return vrmViewerRef.value?.canvasElement()

  else if (stageModelRenderer.value === 'spine')
    return spineSceneRef.value?.canvasElement()

  else if (stageModelRenderer.value === 'tachie')
    return tachieSceneRef.value?.canvasElement()

  else if (stageModelRenderer.value === 'mmd')
    return mmdSceneRef.value?.canvasElement()
}

function readRenderTargetRegionAtClientPoint(clientX: number, clientY: number, radius: number) {
  if (stageModelRenderer.value !== 'vrm')
    return null

  return vrmViewerRef.value?.readRenderTargetRegionAtClientPoint?.(clientX, clientY, radius) ?? null
}

async function captureCharacterFrame() {
  if (stageModelRenderer.value === 'live2d')
    return live2dSceneRef.value?.captureFrame()
  if (stageModelRenderer.value === 'vrm')
    return vrmViewerRef.value?.captureFrame()
  if (stageModelRenderer.value === 'spine')
    return spineSceneRef.value?.captureFrame()
  if (stageModelRenderer.value === 'tachie')
    return tachieSceneRef.value?.captureFrame()
  if (stageModelRenderer.value === 'mmd')
    return mmdSceneRef.value?.captureFrame()
}

onUnmounted(() => {
  avatarTouchAggregator.dispose()
  live2d.dispose()
  disposePlaybackStateHandler()
  disposeChatComposerActivityListener()
  disposeChatComposerSentListener()
  resetLive2dLipSync()
  disconnectAnalyser?.()
  chatHookCleanups.forEach(dispose => dispose?.())
  viewUpdateCleanups.forEach(dispose => dispose?.())
  disconnectVoiceOutput()
  releaseSpeechPlayerRole()
  speechDestination.disconnect()
})

defineExpose({
  canvasElement,
  /**
   * The frame already carries the scene: every renderer paints it into the canvas it
   * draws to, so what comes back is the whole picture.
   */
  captureFrame: captureCharacterFrame,
  readRenderTargetRegionAtClientPoint,
  /** Moves the 3D root along the stage floor line; see `setRootX` on the MMD scene. A no-op without `stageWorld`. */
  setStageRootX: (x: number, options: { teleport: boolean }) => {
    if (stageModelRenderer.value === 'vrm') {
      vrmDragging = !options.teleport
      vrmStage.value?.host.placed()
      if (vrmViewerRef.value?.setRootX(x, options))
        vrmStage.value?.physicsReset()
      return
    }
    mmdSceneRef.value?.setRootX(x, options)
  },
  /**
   * Reports a drag in progress to the 3D scene's body director, and at its end where the pointer let her go on the ground
   * line. A no-op for other renderers.
   */
  setStageDragging: (on: boolean, releaseCursorX: number | null = null) => {
    if (vrmDragging && !on)
      vrmStage.value?.host.dragEnded(releaseCursorX)
    vrmDragging = on
    mmdSceneRef.value?.setDragging(on, releaseCursorX)
  },
  /** Stop walking: the 3D scene's body director drops her walk and every queued one. A no-op for other renderers. */
  stopStageWalking: () => {
    if (stageModelRenderer.value === 'vrm')
      vrmStage.value?.host.stopWalking()
    else
      mmdSceneRef.value?.stopWalking()
  },
  setExpression: async (expression: string, intensity = 1) => {
    if (stageModelRenderer.value === 'vrm') {
      await vrmViewerRef.value?.setExpression(expression, intensity)
    }
  },
})
</script>

<template>
  <div relative h-full w-full>
    <div relative h-full w-full>
      <Live2DScene
        v-if="stageModelRenderer === 'live2d' && showStage"
        ref="live2dSceneRef"
        v-model:state="componentState"
        :context="live2d"
        :presence="presenceBubble"
        :performance="performance"
        :natural-energy="performanceOverride?.energy ?? undefined"
        :pep="pep"
        :performance-settings="performanceSettings"
        :idle-activities="behaviorSettings.document.idleActivities"
        :touch-reactions="behaviorSettings.document.touchReactions"
        :cursor-attention="behaviorSettings.document.cursorAttention"
        :chat-attention="behaviorSettings.document.chatAttention"
        min-w="50% <lg:full"
        h-full w-full flex-1
        :model-src="stageModelSelectedUrl"
        :model-id="stageModelSelected"
        :background-url="activeBackgroundUrl"
        :cursor-position="cursorPosition"
        :screen-placement="screenPlacement"
        :chat-target="chatTarget"
        :chat-activity="chatActivity"
        :mouth-open-size="mouthOpenSize"
        :now-speaking="nowSpeaking"
        :paused="paused"
        :theme-colors-hue="themeColorsHue"
        :theme-colors-hue-dynamic="themeColorsHueDynamic"
        :live2d-shadow-enabled="live2dShadowEnabled"
        :live2d-max-fps="live2dMaxFps"
        :live2d-render-scale="live2dRenderScale"
        :items="live2dItems"
        @error="handleStageRenderError"
        @touch="onAvatarTouch"
        @natural-touch="performanceConductor.touch($event)"
        @idle="onIdle"
        @errand="idleProps.onErrand"
        @idle-reports="performanceConductor.idleReport($event)"
        @cursor-reports="performanceConductor.cursor($event)"
        @item-states="reportLive2DItemStates"
      />
      <ThreeScene
        v-if="stageModelRenderer === 'vrm' && showStage"
        ref="vrmViewerRef"
        v-model:state="componentState"
        :presence="presenceBubble"
        :background-url="activeBackgroundUrl"
        min-w="50% <lg:full" h-full w-full flex-1
        :model-id="stageModelSelected"
        :model-src="stageModelSelectedUrl"
        :cursor-position="cursorPosition"
        :paused="paused"
        :show-axes="stageViewControlsEnabled"
        :enable-orbit-controls="props.enableOrbitControls"
        :audio-context="audioContext"
        :connect-speech="connectSpeech"
        :speech-active="nowSpeaking"
        :stage-world="stageWorld"
        :travel="vrmOnStage ? vrmTravel : undefined"
        :notice-cursor="vrmOnStage && vrmNoticesCursor"
        :frame-meter="vrmFrameMeter"
        @error="reportStageRenderError"
        @vrm-interact="onVRMInteract"
        @stage-model="onVRMStageModel"
        @placement="onVRMPlacement"
        @root="onVRMRoot"
      />
      <SpineScene
        v-if="stageModelRenderer === 'spine' && showStage"
        ref="spineSceneRef"
        v-model:state="componentState"
        :background-url="activeBackgroundUrl"
        min-w="50% <lg:full"
        h-full w-full flex-1
        :model-src="stageModelSelectedUrl"
        :model-id="stageModelSelected"
        :paused="paused"
        :premultiplied-alpha="spinePremultipliedAlpha"
        :default-mix-duration="spineDefaultMixDuration"
        :idle-animation-enabled="spineIdleAnimationEnabled"
        :max-fps="spineMaxFps"
        :render-scale="spineRenderScale"
        @error="reportStageRenderError"
      />
      <TachieScene
        v-if="stageModelRenderer === 'tachie' && showStage"
        ref="tachieSceneRef"
        v-model:state="componentState"
        :background-url="activeBackgroundUrl"
        min-w="50% <lg:full"
        h-full w-full flex-1
        :model-src="stageModelSelectedUrl"
        :model-id="stageModelSelected"
        :paused="paused"
        :theme-colors-hue="themeColorsHue"
        :theme-colors-hue-dynamic="themeColorsHueDynamic"
        @error="reportStageRenderError"
      />
      <MMDScene
        v-if="stageModelRenderer === 'mmd' && showStage"
        ref="mmdSceneRef"
        v-model:state="componentState"
        :performance="performance"
        :natural-energy="performanceOverride?.energy ?? undefined"
        :pep="pep"
        :performance-settings="performanceSettings"
        :idle-activities="behaviorSettings.document.idleActivities"
        :touch-reactions="behaviorSettings.document.touchReactions"
        :cursor-attention="behaviorSettings.document.cursorAttention"
        :chat-attention="behaviorSettings.document.chatAttention"
        :screen-placement="screenPlacement"
        :chat-target="chatTarget"
        :chat-activity="chatActivity"
        :stage-world="stageWorld"
        :walk-baseline="walkBaseline"
        :mouth-open-size="mouthOpenSize"
        :now-speaking="nowSpeaking"
        :background-url="activeBackgroundUrl"
        min-w="50% <lg:full"
        h-full w-full flex-1
        :model-src="stageModelSelectedUrl"
        :model-id="stageModelSelected"
        :paused="paused"
        :cursor-position="cursorPosition"
        :enable-orbit-controls="props.enableOrbitControls"
        :audio-context="audioContext"
        :connect-speech="connectSpeech"
        @error="reportStageRenderError"
        @touch="performanceConductor.touch($event)"
        @idle="onIdle"
        @idle-reports="performanceConductor.idleReport($event)"
        @cursor-reports="performanceConductor.cursor($event)"
        @body-reports="onBodyReports"
        @self="stageSelf.report"
        @placement="emit('placement', $event)"
        @root="emit('root', $event)"
      />
      <div
        v-if="stageModelRenderer === 'godot'"
        :class="[
          'h-full w-full',
          'flex items-center justify-center',
          'px-4 py-6',
        ]"
      >
        <div
          :class="[
            'w-96 max-w-full',
            'min-h-32',
            'flex items-center justify-center',
          ]"
        >
          <Callout :label="$t('stage.godot.title')">
            <p>{{ $t('stage.godot.running') }}</p>
          </Callout>
        </div>
      </div>

      <div
        v-if="props.noCharacterState && cardsReady && !activeCard && !stageRenderError"
        :class="['absolute inset-0 flex items-center justify-center p-4']"
      >
        <NoCharacterState
          :class="['rounded-2xl', 'bg-white/90 dark:bg-neutral-900/90']"
          @manage="emit('manageCharacters')"
        />
      </div>
      <StageAvatarModelMissing
        v-if="avatarModelPrompt"
        :reason="avatarModelPrompt"
        :name="activeCard?.name ?? ''"
        @select="emit('selectAvatarModel')"
      />
      <StageRenderError
        v-if="stageRenderError"
        :error="stageRenderError"
        :renderer="stageModelRenderer === 'live2d' ? 'Live2D' : stageModelRenderer ?? 'Model'"
        :model-id="stageModelSelected"
        @retry="retryStageRenderer"
      />
    </div>
  </div>
</template>
