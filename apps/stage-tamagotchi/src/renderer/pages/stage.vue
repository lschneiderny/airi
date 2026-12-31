<script setup lang="ts">
import type { PlacementRect } from '@proj-airi/stage-shared/stage-placement'
import type { StageRow, StageRowDisplay, StageRowSlot, StageWorld } from '@proj-airi/stage-shared/stage-world'
import type { ModelSettingsRuntimeSnapshot } from '@proj-airi/stage-ui/components/scenarios/settings/model-settings/runtime'

import type { StageCharacterPlacement, StageDisplayInfo, StageHostState } from '../../shared/eventa'
import type { StageRelease } from '../composables/stage-release-cursor'

import { errorMessageFrom } from '@moeru/std'
import { electron } from '@proj-airi/electron-eventa'
import { followElectronMainState, useElectronEventaContext, useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { defaultHomeDipX, dipToPlane, dragRangeOf, layoutStageRow, placementRectAt, rowKeepsRoot, slotHomeX, worldToHomeDipX } from '@proj-airi/stage-shared/stage-world'
import { useHostCapabilitiesStore } from '@proj-airi/stage-shared/stores/host-capabilities'
import { useExpressionStore } from '@proj-airi/stage-ui-live2d/stores/expression-store'
import { useMMDExpressionStore, useMMDMotionDiagnostics, useMMDPerformanceSettings } from '@proj-airi/stage-ui-mmd/stores'
import { useModelStore } from '@proj-airi/stage-ui-three/stores/model-store'
import { createEmptyModelSettingsRuntimeSnapshot } from '@proj-airi/stage-ui/components/scenarios/settings/model-settings/runtime'
import { WidgetStage } from '@proj-airi/stage-ui/components/scenes'
import { useStageItemPruning } from '@proj-airi/stage-ui/composables/use-stage-item-pruning'
import { useSettings } from '@proj-airi/stage-ui/stores/settings'
import { refDebounced, until, useEventListener, useRafFn } from '@vueuse/core'
import { isEqual } from 'es-toolkit'
import { clamp } from 'es-toolkit/math'
import { storeToRefs } from 'pinia'
import { computed, onMounted, onScopeDispose, onUnmounted, ref, shallowRef, toRef, useTemplateRef, watch } from 'vue'

import ControlsIslandRoot from '../components/stage-islands/controls-island/controls-island-root.vue'
import ControlsIsland from '../components/stage-islands/controls-island/index.vue'

import { defaultFloatingChatWidthDip } from '../../shared/chat-floating'
import {
  electronMainPageMounted,
  electronStageGetState,
  electronStageMoveToDisplay,
  electronStageRehome,
  electronStageSetHome,
  electronStageStateChanged,
} from '../../shared/eventa'
import { isStageClickThroughUsable } from '../../shared/stage-click-through'
import { useInspectedSurface } from '../bridges/window-layout'
import { createMainStageModelSettingsSnapshot } from '../composables/main-stage-model-settings-snapshot'
import { useModelSettingsRuntimeOwner } from '../composables/model-settings-runtime-owner'
import { chatCoversHome } from '../composables/stage-chat-home'
import { contradictStageCursor, createStageClickThroughState, createStageCursorTrust, createStageHitReadState, isInsidePaddedRect, observeStageCursor, planStageHitRead, resolveStageClickThrough, StageCanvasHitReader, stageHitBounds, trustedStageCursor } from '../composables/stage-click-through'
import { controlsApproachDip, createControlsHoldState, offersStopWalking, resolveControlsHold } from '../composables/stage-controls-hold'
import { createFollowMeState, followCursor, isStageHandOffLive } from '../composables/stage-hand-off'
import { cursorAfterRelease } from '../composables/stage-release-cursor'
import { useScreenAmbientLight } from '../composables/use-screen-ambient-light'
import { useStageFramePlacement } from '../composables/use-stage-frame-placement'
import { useStageHandOff } from '../composables/use-stage-hand-off'
import { useStageHostWiring } from '../composables/use-stage-host-wiring'
import { stageOpaqueAttribute } from '../composables/use-stage-painted-mask'
import { useStagePlacementPublisher } from '../composables/use-stage-placement-publisher'
import { useStageWindowLifecycleStore } from '../stores/stage-window-lifecycle'

/** The floor row sits this far above the work-area bottom, so her toes never touch the Dock or taskbar edge. */
const toeMarginDip = 8
/** A press on her becomes a drag once the cursor has moved this far. */
const dragStartDip = 8
/** The calibration stands in this model height until the scene has measured the loaded model; PMX models are ~20 units. */
const provisionalModelHeight = 20
/** Her half width in model heights until the scene has measured the loaded model. */
const provisionalHalfWidthInHeights = 0.3

const settingsStore = useSettings()
const { stageModelRenderer, stageModelSelected, stageModelSelectedUrl } = storeToRefs(settingsStore)
const { stageCharacterHeight } = storeToRefs(useMMDPerformanceSettings())
const motionDiagnostics = useMMDMotionDiagnostics()
const mmdExpressionStore = useMMDExpressionStore()
const live2dExpressionStore = useExpressionStore()
const { sceneMutationLocked, scenePhase } = storeToRefs(useModelStore())
onUnmounted(useStageItemPruning())

// MMD and VRM stand in the stage world and walk; Live2D draws into a frame on the floor. Another renderer chosen while the
// desktop stage runs shows nothing here: main offers the classic window, which the next launch builds.
const standsInWorld = computed(() => stageModelRenderer.value === 'mmd' || stageModelRenderer.value === 'vrm')
const standsInFrame = computed(() => stageModelRenderer.value === 'live2d')
const unsupportedRenderer = computed(() => stageModelRenderer.value !== undefined && !standsInWorld.value && !standsInFrame.value)
const { stagePaused } = storeToRefs(useStageWindowLifecycleStore())

const widgetStageRef = ref<InstanceType<typeof WidgetStage>>()
const stageCanvas = toRef(() => widgetStageRef.value?.canvasElement())
const componentStateStage = ref<'pending' | 'loading' | 'mounted'>('pending')
useScreenAmbientLight({ stageCanvas: () => stageCanvas.value })

// This page is the main window in desktop mode, so it reports to the update launcher as the classic page does. The
// launcher keeps a new bundle only when it reports healthy. A stage that never mounts never reports.
const reportPageMounted = useElectronEventaInvoke(electronMainPageMounted)
// A renderer the desktop stage cannot show never mounts here, so the page reports once it knows that.
until(() => componentStateStage.value === 'mounted' || unsupportedRenderer.value).toBe(true).then(() => reportPageMounted())

// The stage window owns the same app-wide services and Natural inputs as the classic page, because it replaces that
// page in desktop mode.
const { cursorPosition, cursorSampledAt, screenPlacement, chatTarget, chatTargetRead } = useStageHostWiring('stage')
/** The last drag's release, until main sends a cursor reading taken after it; see `cursorAfterRelease`. */
const lastRelease = shallowRef<StageRelease | null>(null)
/** The cursor the scene sees: after a drag, where it let her go until a reading from after the release arrives. */
const stageCursor = computed(() => cursorAfterRelease(lastRelease.value, cursorPosition.value, cursorSampledAt.value))

// This page owns the model-settings runtime for the renderers it shows, as the classic page does for every renderer.
const modelSettingsRuntimeOwnerInstanceId = `tamagotchi-desktop-stage:${Math.random().toString(36).slice(2, 10)}`
const modelSettingsRuntimeSnapshot = computed<ModelSettingsRuntimeSnapshot>(() => {
  if (!standsInWorld.value && !standsInFrame.value)
    return createEmptyModelSettingsRuntimeSnapshot({ ownerInstanceId: modelSettingsRuntimeOwnerInstanceId, updatedAt: Date.now() })
  return createMainStageModelSettingsSnapshot({
    ownerInstanceId: modelSettingsRuntimeOwnerInstanceId,
    renderer: stageModelRenderer.value,
    hasModel: !!stageModelSelectedUrl.value,
    componentState: componentStateStage.value,
    scenePhase: scenePhase.value,
    sceneMutationLocked: sceneMutationLocked.value,
    live2dExpressionStore,
    mmdExpressionStore,
  })
})
useModelSettingsRuntimeOwner({
  ownerInstanceId: modelSettingsRuntimeOwnerInstanceId,
  renderer: () => stageModelRenderer.value,
  runtimeSnapshot: modelSettingsRuntimeSnapshot,
  applyLive2DExpressionCommand: command => live2dExpressionStore.applySettingsCommand(command),
  applyMMDExpressionCommand: command => mmdExpressionStore.applySettingsCommand(command),
})

// Stage state from the main process: the displays, the home display, the display the window covers and the saved homes.
const eventaContext = useElectronEventaContext()
const hostCapabilities = useHostCapabilitiesStore()
const hostState = shallowRef<StageHostState | null>(null)
const homeDisplay = computed(() => hostState.value?.displays.find(display => display.id === hostState.value?.homeDisplayId) ?? null)
// The display the stage window covers. The camera is that display's slot on the stage row.
const stageDisplay = computed(() => hostState.value?.displays.find(display => display.id === hostState.value?.stageDisplayId) ?? null)

// The row lays every display out on one world x axis. It keeps its identity while the geometry is equal, so a home
// change or a state event with equal work areas keeps the row and her place on it.
const rowDisplays = computed<StageRowDisplay[]>((previous) => {
  const next = (hostState.value?.displays ?? [])
    .filter(display => display.workArea.width > 0 && display.workArea.height > 0)
    .map(display => ({ id: display.id, workArea: display.workArea }))
  return previous && isEqual(previous, next) ? previous : next
})
// A measurement still published for the model a switch replaced does not size the new one.
const measuredModel = () => motionDiagnostics.snapshot.loadedModelKey === stageModelSelected.value ? motionDiagnostics.snapshot.stageModel : null
const measuredModelHeight = computed(() => measuredModel()?.height ?? null)
// Her measured half width insets the ground line, so her drawn rectangle stays on the work area at either end of it.
const measuredHalfWidth = computed(() => measuredModel()?.halfWidth ?? null)
// Her soles draw below her foot baseline: on MMD, whose baseline is a joint, always; on VRM, whose baseline is her
// standing mesh, as she walks. The floor row rises by that reserve.
const measuredSoleReserve = computed(() => measuredModel()?.soleReserve ?? 0)
/** Her half width in DIP at the chosen character height, for the default home beside the chat. */
const halfWidthDip = computed(() => stageCharacterHeight.value * (measuredHalfWidth.value !== null && measuredModelHeight.value ? measuredHalfWidth.value / measuredModelHeight.value : provisionalHalfWidthInHeights))
// Only MMD and VRM stand in the world, so without them there is no row, no world and no hand-off.
const row = computed<StageRow | null>(() => {
  if (!standsInWorld.value || rowDisplays.value.length === 0)
    return null
  return layoutStageRow({
    displays: rowDisplays.value,
    modelHeight: measuredModelHeight.value ?? provisionalModelHeight,
    characterHeightDip: stageCharacterHeight.value,
    toeMarginDip,
    halfWidth: measuredHalfWidth.value ?? provisionalHalfWidthInHeights * (measuredModelHeight.value ?? provisionalModelHeight),
    soleReserve: measuredSoleReserve.value,
  })
})
const stageSlot = computed(() => row.value?.slots.find(slot => slot.id === stageDisplay.value?.id) ?? null)
const homeSlot = computed(() => row.value?.slots.find(slot => slot.id === homeDisplay.value?.id) ?? null)
const rootX = shallowRef<number | null>(null)

// Hand-off: she may walk to another display, and the window follows her, only while the host can vouch for where the
// window and the cursor are.
let clickThrough = createStageClickThroughState()
const moveToDisplay = useElectronEventaInvoke(electronStageMoveToDisplay)
const handOff = useStageHandOff({
  row,
  stageSlot,
  rootX,
  live: () => isStageHandOffLive(hostCapabilities.status),
  move: async (displayId) => {
    const state = await moveToDisplay(displayId)
    acceptHostState(state)
    return state.stageDisplayId
  },
  // Main made the window click-through again when it arrived; the hit test starts from that.
  onWalked: () => {
    clickThrough = createStageClickThroughState()
  },
})

/** Takes a state from the main process, from an event or an invoke result. */
function acceptHostState(state: StageHostState) {
  handOff.observe(state.stageDisplayId)
  hostState.value = state
}
const followedHostState = followElectronMainState(eventaContext.value, electronStageStateChanged, acceptHostState)
onScopeDispose(followedHostState.stop)
const setHome = useElectronEventaInvoke(electronStageSetHome)
const rehome = useElectronEventaInvoke(electronStageRehome)
const savedHomeDipX = computed(() => homeDisplay.value ? hostState.value?.homes[homeDisplay.value.id]?.xDip ?? null : null)
const homeDipX = shallowRef<number | null>(null)
watch(savedHomeDipX, (xDip) => {
  if (xDip !== null)
    homeDipX.value = xDip
})

/** The default home of a display: beside the chat on the left. */
function defaultHomeOn(workArea: { width: number, height: number }): number {
  const chatWidthDip = chatTarget.value.bounds?.width ?? defaultFloatingChatWidthDip
  return defaultHomeDipX(workArea, 'left', chatWidthDip, halfWidthDip.value)
}

// A home display without a saved home gets the default once, saved through main so the chat and the next launch agree
// on it.
let defaultHomeSavedFor: string | null = null
async function ensureHome() {
  const display = homeDisplay.value
  if (!display || savedHomeDipX.value !== null || defaultHomeSavedFor === display.id)
    return
  defaultHomeSavedFor = display.id
  const xDip = defaultHomeOn(display.workArea)
  homeDipX.value = xDip
  try {
    acceptHostState(await setHome({ displayId: display.id, xDip }))
  }
  catch (error) {
    console.warn('[Stage] Failed to save the default home:', errorMessageFrom(error))
  }
}
watch([homeDisplay, savedHomeDipX], () => void ensureHome())
onMounted(async () => {
  try {
    // The answer waits for the chat target, and an event that arrives meanwhile still wins over it.
    await followedHostState.read(async () => {
      const state = await useElectronEventaInvoke(electronStageGetState)()
      await chatTargetRead
      return state
    })
  }
  catch (error) {
    console.error('[Stage] Failed to read the stage state; the character stays hidden:', errorMessageFrom(error))
  }
})

/**
 * Her home on `slot` as a reachable world x (`slotHomeX`): the saved home on the home display, a display's own saved or
 * default home elsewhere. Her return, her arrival, the teleport and the chat's clearance all use this point.
 */
function homeXOn(slot: StageRowSlot): number | null {
  const xDip = slot === homeSlot.value ? homeDipX.value : hostState.value?.homes[slot.id]?.xDip ?? defaultHomeOn(slot.workArea)
  return xDip === null ? null : slotHomeX(slot, xDip)
}
// She lives on the home display. While she cannot walk there, she rests on the display the window covers.
const restSlot = computed(() => handOff.on.value && homeSlot.value ? homeSlot.value : stageSlot.value)
/** Where a teleport puts her: always on the display the window covers, so she is seen afterwards. */
const stageHomeX = computed(() => stageSlot.value ? homeXOn(stageSlot.value) : null)
const stageWorld = computed<StageWorld | undefined>(() => {
  const slot = stageSlot.value
  const homeX = restSlot.value ? homeXOn(restSlot.value) : null
  if (!slot || homeX === null || stageHomeX.value === null)
    return undefined
  return {
    workArea: { width: slot.workArea.width, height: slot.workArea.height },
    calibration: slot.calibration,
    ground: slot.ground,
    homeX,
    row: handOff.on.value ? row.value ?? undefined : undefined,
  }
})

/**
 * Saves `xDip` as the home on `display`. A display she was moved to on purpose becomes her home display, and the window
 * stays there.
 */
function saveHome(display: StageDisplayInfo, xDip: number) {
  const onHomeDisplay = display.id === homeDisplay.value?.id
  if (onHomeDisplay)
    homeDipX.value = xDip
  setHome({ displayId: display.id, xDip })
    .then(() => onHomeDisplay ? undefined : rehome(display.id))
    .catch(error => console.warn('[Stage] Failed to save the dragged home:', errorMessageFrom(error)))
}

// Live2D's frame stands at the home of the display the window covers, as MMD does when she cannot walk elsewhere.
const frame = useStageFramePlacement({
  active: standsInFrame,
  display: stageDisplay,
  centerXDip: () => {
    const display = stageDisplay.value
    if (!display)
      return null
    if (display.id === homeDisplay.value?.id)
      return homeDipX.value
    return hostState.value?.homes[display.id]?.xDip ?? defaultHomeOn(display.workArea)
  },
  heightDip: stageCharacterHeight,
  save: saveHome,
})

// Once she is measured, she teleports to her home on the display the window covers, with one physics reset, and again
// when the hand-off asks for it or a new row moves her place (`rowKeepsRoot`). A row that only moves the floor, as a
// Dock or panel height change does, leaves her walk, goal and physics alone; the scene takes the new camera. A
// confirmed walk to another display and a home change alone never move her.
watch([row, () => measuredModelHeight.value !== null, handOff.teleportSeq], ([nextRow, measured, seq], [previousRow, wasMeasured, previousSeq]) => {
  if (measured && wasMeasured && seq === previousSeq && previousRow && nextRow && rootX.value !== null && rowKeepsRoot(previousRow, nextRow, rootX.value))
    return
  const homeX = stageWorld.value ? stageHomeX.value : null
  rootX.value = homeX
  if (measured && homeX !== null)
    widgetStageRef.value?.setStageRootX(homeX, { teleport: true })
}, { flush: 'post' })

// Placement: the scene reports work-area DIP; main and the chat use screen DIP.
const placementRect = shallowRef<PlacementRect | null>(null)
/** The root x the scene drew `placementRect` at: it emits the root right after each new rectangle. */
let placementRootX: number | null = null
function onSceneRoot(x: number) {
  rootX.value = x
  placementRootX = x
}
watch(stageWorld, (world) => {
  if (!world)
    placementRect.value = null
})
watch(() => motionDiagnostics.snapshot.stageModel, (model) => {
  if (!model)
    placementRect.value = null
})
const placement = computed<StageCharacterPlacement | null>(() => {
  const display = stageDisplay.value
  const slot = stageSlot.value
  const rest = restSlot.value
  const world = stageWorld.value
  const rect = placementRect.value
  if (!display || !slot || !rest || !world || !rect)
    return null
  // Her rectangle at home, on the display her home is on: the chat attaches to where she lives.
  const atHome = placementRectAt(rect, { calibration: slot.calibration, rootX: rootX.value ?? world.homeX }, { calibration: rest.calibration, rootX: world.homeX })
  return {
    displayId: display.id,
    bounds: { ...rect, x: rect.x + display.workArea.x, y: rect.y + display.workArea.y },
    homeBounds: { ...atHome, x: atHome.x + rest.workArea.x, y: atHome.y + rest.workArea.y },
  }
})
/** The chat for the scene, with whether a free chat covers her home (`chatCoversHome`), which holds the walk home. */
const stageChatTarget = computed(() => {
  const target = chatTarget.value
  return { ...target, coversHome: chatCoversHome(target, placement.value?.homeBounds) }
})
/** Her rect in work-area DIP, from the MMD scene or from the Live2D frame. */
const characterRect = computed(() => standsInWorld.value ? placementRect.value : frame.rect.value)
/** The rect the hit test reads inside: her standing rect, widened for a 3D body's swinging feet (`stageHitBounds`). */
const hitBounds = computed(() => {
  const rect = characterRect.value
  return rect && standsInWorld.value ? stageHitBounds(rect) : rect
})
useStagePlacementPublisher(() => standsInWorld.value ? placement.value : frame.placement.value)

// Controls Island: anchored to the top of her rect. It and its portaled panels keep the pointer.
const controlsIslandRef = ref<InstanceType<typeof ControlsIsland>>()
const stageBox = useTemplateRef<HTMLElement>('stage-box')
useInspectedSurface('stage', () => ({
  panel: stageBox.value,
  toolbar: controlsIslandRef.value?.element,
  recording: controlsIslandRef.value?.microphoneButton,
}))
const controlsIslandInteractionActive = shallowRef(false)
const isOutsideControls = computed(() => controlsIslandRef.value?.isOutside ?? true)
const isOutsideControlsFor250Ms = refDebounced(isOutsideControls, 250)
const controlsEngaged = computed(() => (controlsIslandRef.value?.overlayActive ?? false) || !isOutsideControls.value)
const controlsHoldPointer = computed(() => controlsEngaged.value || !isOutsideControlsFor250Ms.value)
// While the pointer is on or near the Island, it stays where it is, so a button such as Stop walking can be hit as she
// walks (`resolveControlsHold`). The frame loop decides it from the host cursor; the Island's own hover holds it too.
let controlsHold = createControlsHoldState()
const controlsHeld = shallowRef(false)
let islandExtent = 0
// A new display or work area moves her rect; a hold kept from the old layout could leave the Island off the window.
watch(() => {
  const area = stageDisplay.value?.workArea
  return area ? `${stageDisplay.value?.id}:${area.x},${area.y},${area.width}x${area.height}` : null
}, () => {
  controlsHold = createControlsHoldState()
  controlsHeld.value = false
})
const cursorAwayFromCharacter = computed(() =>
  cursorPosition.value !== undefined && isOutsideControls.value && !controlsHeld.value && !isInsidePaddedRect(cursorPosition.value, characterRect.value),
)
// The anchor is a zero-height strip on her top edge: the Island's fixed position resolves against it (the transform
// makes it the containing block), and her body stays canvas for the hit test's `elementFromPoint`.
let heldAnchorRect: typeof characterRect.value = null
const controlsAnchorStyle = computed(() => {
  if (!controlsHeld.value || !heldAnchorRect || !characterRect.value)
    heldAnchorRect = characterRect.value
  const rect = heldAnchorRect
  return rect ? { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, height: '0px' } : undefined
})

// MMD draws over the whole window and places herself in the world; Live2D fills her frame, as in the classic window.
const stageBoxStyle = computed(() => {
  const rect = standsInFrame.value ? frame.rect.value : null
  return rect
    ? { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, height: `${rect.height}px` }
    : { inset: '0px' }
})

// Drag: a press on her that moves past `dragStartDip` slides her root along the ground line. Moves write the root
// without a physics reset so hair and skirt keep simulating; the release teleports once and saves the home.
interface StagePress {
  pointerId: number
  startX: number
  startY: number
  rootStartX: number
  worldStartX: number
  dragging: boolean
  rootX: number
}
const press = shallowRef<StagePress | null>(null)
/** Counts drag releases; the scene feeds it to the director, whose chase window starts like it does after a poke. */
const interactionSeq = shallowRef(0)

/** Starts a press that drags MMD along the ground once it moves, from her pixels or from the Controls Island grip. */
function beginWorldPress(event: PointerEvent) {
  const world = stageWorld.value
  if (event.button !== 0 || !world || rootX.value === null)
    return
  press.value = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    rootStartX: rootX.value,
    worldStartX: dipToPlane(world.calibration, { x: event.clientX, y: event.clientY }, 0).x,
    dragging: false,
    rootX: rootX.value,
  }
}
// The window only receives a press while it holds the pointer, that is, on her pixels.
useEventListener(window, 'pointerdown', (event: PointerEvent) => {
  if (event.target === stageCanvas.value)
    beginWorldPress(event)
})

/** The Controls Island grip moves her: MMD slides along the ground, and the Live2D frame moves along the floor. */
function moveCharacter(event: PointerEvent) {
  if (standsInWorld.value)
    beginWorldPress(event)
  else if (standsInFrame.value)
    frame.beginDrag(event)
}
useEventListener(window, 'pointermove', (event: PointerEvent) => {
  const current = press.value
  const world = stageWorld.value
  if (!current || !world || event.pointerId !== current.pointerId)
    return
  if (!current.dragging && Math.hypot(event.clientX - current.startX, event.clientY - current.startY) <= dragStartDip)
    return
  const cursorX = dipToPlane(world.calibration, { x: event.clientX, y: event.clientY }, 0).x
  // The pose she shows can be wider than the half width the ground line assumes, so her drawn rectangle bounds the drag.
  const rect = placementRect.value
  const range = rect && placementRootX !== null ? dragRangeOf(world.calibration, world.ground, world.workArea.width, rect, placementRootX) : world.ground
  const x = clamp(current.rootStartX + cursorX - current.worldStartX, range.minX, range.maxX)
  if (!current.dragging) {
    widgetStageRef.value?.setStageDragging(true)
    // The drag takes her over: the cursor's stay on a display counts from the release, as after Stop walking.
    resetFollowMe()
  }
  press.value = { ...current, dragging: true, rootX: x }
  rootX.value = x
  widgetStageRef.value?.setStageRootX(x, { teleport: false })
})
function endPress(event: PointerEvent) {
  const current = press.value
  if (!current || event.pointerId !== current.pointerId)
    return
  press.value = null
  const world = stageWorld.value
  if (current.dragging) {
    lastRelease.value = { point: { x: event.clientX, y: event.clientY }, at: Date.now() }
    widgetStageRef.value?.setStageDragging(false, world ? dipToPlane(world.calibration, { x: event.clientX, y: event.clientY }, 0).x : null)
  }
  const display = stageDisplay.value
  if (!current.dragging || !world || !display)
    return
  widgetStageRef.value?.setStageRootX(current.rootX, { teleport: true })
  interactionSeq.value += 1
  // Dropped on a display she walked to, she lives there now: it becomes the home display, and the window stays.
  saveHome(display, worldToHomeDipX(world.calibration, current.rootX))
}
useEventListener(window, 'pointerup', endPress)
useEventListener(window, 'pointercancel', endPress)
// A right-click on her opens the app menu, as on the classic page. The Island and its panels keep their own menu.
useEventListener(window, 'contextmenu', (event: MouseEvent) => {
  if (event.target !== stageCanvas.value)
    return
  event.preventDefault()
  controlsIslandRef.value?.openMenu()
})

// Click-through: no readback outside her padded hit bounds; inside, one readback per frame (`resolveStageClickThrough`).

// The window starts click-through and stays so until click-through is usable: live forwarding, or Linux emulation.
// Unusable click-through lets everything through, because a captured full-screen stage would trap the desktop.
const clickThroughUsable = computed(() => isStageClickThroughUsable(hostCapabilities.status('clickThroughForward')))
// Emulation decides from the host cursor alone, so the window's own pointer events check that reading.
const clickThroughEmulated = computed(() => clickThroughUsable.value && hostCapabilities.status('clickThroughForward')?.kind === 'degraded')
let cursorTrust = createStageCursorTrust()
useEventListener(window, 'pointermove', (event: PointerEvent) => {
  if (clickThroughEmulated.value)
    cursorTrust = contradictStageCursor(cursorTrust, { x: event.clientX, y: event.clientY }, performance.now())
})

const setIgnoreMouseEvents = useElectronEventaInvoke(electron.window.setIgnoreMouseEvents)

const hitReader = new StageCanvasHitReader(0, motionDiagnostics.reportReadback)
onScopeDispose(() => hitReader.dispose())

/** {@link StageCanvasHitReader.read}, where interface drawn over her counts as no hit. */
function readHit(cursor: { x: number, y: number }, request: boolean): boolean | undefined {
  const canvas = componentStateStage.value === 'mounted' ? stageCanvas.value : undefined
  if (request && canvas && document.elementFromPoint(cursor.x, cursor.y) !== canvas)
    return false
  return hitReader.read(canvas, cursor, request)
}

let hitRead = createStageHitReadState()

// Follow me: the display the cursor stays on becomes the home display, and her return home walks her there.
let followMe = createFollowMeState()
function resetFollowMe() {
  followMe = createFollowMeState()
}

// Stop walking: offered while she walks or a goal waits for her, as when a clip holds one. The director drops both at
// once and she stays where she stops; a stay the cursor began on another display starts over.
const walkingOrHeld = computed(() => {
  const director = motionDiagnostics.snapshot.loadedModelKey === stageModelSelected.value ? motionDiagnostics.snapshot.director : null
  return standsInWorld.value && director !== null && (director.goalX !== null || director.pendingGoal !== null)
})
const stopWalkingOffered = computed<boolean>(offered => standsInWorld.value && offersStopWalking(offered ?? false, walkingOrHeld.value, controlsHeld.value))
function stopWalking() {
  resetFollowMe()
  widgetStageRef.value?.stopStageWalking()
}
function cursorDisplayId(): string | null {
  const cursor = cursorPosition.value
  const origin = screenPlacement.value?.windowBounds
  if (!cursor || !origin)
    return null
  const x = cursor.x + origin.x
  const y = cursor.y + origin.y
  return hostState.value?.displays.find(({ bounds }) => x >= bounds.x && x < bounds.x + bounds.width && y >= bounds.y && y < bounds.y + bounds.height)?.id ?? null
}

useRafFn(({ timestamp }) => {
  cursorTrust = observeStageCursor(cursorTrust, cursorPosition.value ?? null, timestamp)
  const cursor = clickThroughEmulated.value ? trustedStageCursor(cursorTrust) : cursorTrust.reading
  const rect = characterRect.value
  // While no display shows her, nothing of hers can be clicked, and the window may be between two displays.
  const unseen = handOff.frame({ dragging: press.value !== null })
  const forceIgnore = !clickThroughUsable.value || unseen
  // She can only follow to a display she can walk to, so Follow me waits for hand-off.
  if (hostState.value?.followMe && handOff.on.value) {
    const follow = followCursor(followMe, { nowMs: timestamp, cursorDisplayId: cursorDisplayId(), homeDisplayId: hostState.value.homeDisplayId })
    followMe = follow.state
    if (follow.rehomeTo !== null)
      rehome(follow.rehomeTo).catch(error => console.warn('[Stage] Failed to follow the cursor to its display:', errorMessageFrom(error)))
  }
  else {
    followMe = createFollowMeState()
  }
  // The Island docks to a corner of her top edge and can stick out of her rect by up to its own size, so its layout is
  // read until it is first measured, then only when the cursor is within the approach distance of her rect widened by
  // that size.
  const islandNear = cursor !== null && (controlsHold.held || islandExtent === 0 || isInsidePaddedRect(cursor, rect, controlsApproachDip + islandExtent))
  const island = islandNear ? controlsIslandRef.value?.element?.getBoundingClientRect() ?? null : null
  if (island)
    islandExtent = Math.max(island.width, island.height)
  controlsHold = resolveControlsHold(controlsHold, { nowMs: timestamp, cursor, island, engaged: controlsEngaged.value })
  if (controlsHeld.value !== controlsHold.held)
    controlsHeld.value = controlsHold.held
  // The host cursor on the Island keeps the pointer as well. On KDE the window can see the pointer leave while it rests
  // on the Island; the Island's hover then reads outside until the pointer moves, and a press would fall through.
  const cursorOnControls = isInsidePaddedRect(cursor, island, 0)
  const forceCapture = stagePaused.value || press.value !== null || frame.dragging.value || controlsHoldPointer.value || cursorOnControls
  const bounds = hitBounds.value
  const plan = planStageHitRead(hitRead, { nowMs: timestamp, cursor, rect: bounds, forceCapture, forceIgnore })
  hitRead = plan.state
  const standing = bounds === rect ? null : rect
  const answer = cursor ? readHit(cursor, plan.read) : undefined
  // In the widened band only a hit read at this cursor counts: a late answer from her body must not hold the desktop.
  const hit = answer && standing && !isInsidePaddedRect(cursor, standing) && !hitReader.answeredFor(cursor!) ? false : answer
  const result = resolveStageClickThrough(clickThrough, { nowMs: timestamp, cursor, rect: bounds, standing, forceCapture, forceIgnore, hit })
  clickThrough = result.state
  if (result.changed)
    setIgnoreMouseEvents([result.state.ignoring, { forward: true }])
})
</script>

<template>
  <div relative h-full w-full overflow-hidden>
    <div
      v-if="stageWorld || frame.rect.value"
      ref="stage-box"
      :class="['absolute']"
      :style="stageBoxStyle"
    >
      <WidgetStage
        ref="widgetStageRef"
        v-model:state="componentStateStage"
        h-full w-full
        :style="{ visibility: handOff.moving.value ? 'hidden' : undefined }"
        :cursor-position="stageCursor"
        :screen-placement="screenPlacement"
        :chat-target="stageChatTarget"
        :stage-world="stageWorld"
        :interaction-seq="interactionSeq"
        :paused="stagePaused"
        @placement="placementRect = $event"
        @root="onSceneRoot"
      />
    </div>
    <div
      v-if="controlsAnchorStyle"
      :class="['absolute', '[transform:translateZ(0)]']"
      :style="controlsAnchorStyle"
    >
      <ControlsIslandRoot :frozen="controlsIslandInteractionActive">
        <ControlsIsland
          ref="controlsIslandRef"
          :cursor-away="cursorAwayFromCharacter"
          :move-character="moveCharacter"
          :stop-walking="stopWalkingOffered ? stopWalking : undefined"
          :[stageOpaqueAttribute]="true"
          @interaction-change="controlsIslandInteractionActive = $event"
        />
      </ControlsIslandRoot>
    </div>
  </div>
</template>

<route lang="yaml">
meta:
  layout: stage
</route>
