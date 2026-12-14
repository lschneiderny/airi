<script setup lang="ts">
import type { PoseRecording } from '@proj-airi/qa-tools/t2-3d/pose-recording'
import type { SkinnedMesh } from 'three'

import type { BodyPart } from '../body-parts'
import type { OverlayLayer } from '../inspect/overlay'
import type { InspectorSnapshot } from '../inspect/side-inspector'
import type { MeasuredReport } from '../measured-contact'
import type { PhysicsBackend } from '../player/motion-player'
import type { WorstReading } from '../worst-moments'
import type { StartAt } from './address'
import type { FollowedPart, FollowTarget } from './follow'
import type { SideHeading } from './sides'
import type { StageModel } from './stage'

import { errorMessageFrom } from '@moeru/std'
import { HUMANOID_BONE_CANDIDATES } from '@proj-airi/stage-ui-mmd/composables/mmd/rig'
import { Alert, Button, GhostButton, Range, SelectTab, Skeleton } from '@proj-airi/ui'
import { useEventListener } from '@vueuse/core'
import { Vector3 } from 'three'
import { onBeforeUnmount, onMounted, reactive, ref, shallowRef, useTemplateRef, watch } from 'vue'

import RigInspectorPanel from './rig-inspector-panel.vue'
import WorstMomentsPanel from './worst-moments-panel.vue'

import { BODY_PART_NAMES, BODY_PARTS } from '../body-parts'
import { SideInspector } from '../inspect/side-inspector'
import { findPartBones, LONGEST_STEP_SECONDS } from '../player/motion-player'
import { RemoteMotionPlayer } from '../player/remote-motion-player'
import { applySkeletonPose } from '../player/skeleton-pose'
import { sceneTiming, SPEEDS, TransportClock } from '../player/transport'
import { fetchModelUrl } from './api'
import { facingAt, FOLLOWED_PARTS, FollowPoint, recordedFacing } from './follow'
import { formatSeconds as seconds } from './format'
import { shortcutKey } from './shortcut'
import { loadStageModel, ReviewStage } from './stage'

const props = defineProps<{
  /** The sides in the order they are shown. A heading may change while the view plays; what a side plays does not. */
  sides: readonly SideHeading[]
  /** The hash of the model every side poses. */
  modelHash: string
  /**
   * Reads the recording of each side, in the order of `sides`, and the pose a hidden body part holds on every side.
   * It may also give each side's physics, which then takes the place of `backends`: a replay reads its captures here,
   * and asks with `wholeRun` for a clock from the first frame, warm-up included, in place of the scored part.
   * The view calls it when it loads, and again when the owner tries a failed load again.
   */
  read: () => Promise<{ recordings: PoseRecording[], held: Float32Array, backends?: readonly PhysicsBackend[], wholeRun?: boolean, reports?: readonly (MeasuredReport | null)[], worst?: readonly (WorstReading | null)[] }>
  /** Whose average pose a hidden part holds, as the line under the view says it: "the generated side". */
  heldFrom: string
  /** The physics that moves hair and cloth on each side, in the order of `sides`. Bullet where it names none. */
  backends?: readonly PhysicsBackend[]
  /**
   * Offers the rig inspector: overlays of each side's physics rig on its recorded pose. Only a replay sets it, because
   * only a replay's sides show the skeleton the solver wrote; a live scene simulates in the page.
   */
  inspectable?: boolean
  /** The run frame to open paused at, and a loop to set, as the address names them. Only a replay's clock counts run frames. */
  startAt?: StartAt | null
}>()

const root = useTemplateRef('root')
const canvas = useTemplateRef('canvas')
const frames = useTemplateRef('frames')
/** What is being fetched, while the scene loads. */
const loadingStep = ref<string | undefined>('Reading the recordings')
const failure = ref<string>()
const transport = shallowRef<TransportClock>()
/** The body parts whose motion is hidden on every side. A change replaces the list, and the pose loop reads it each turn. */
const hidden = ref<readonly BodyPart[]>([])

/** The body part the camera follows up close on every side, or the body the rig inspector focuses on, if any. */
const followed = ref<FollowTarget>()
/** The parts every side's model has bones for, so the camera can follow them. */
const followable = ref<readonly FollowedPart[]>([])

/** What one side needs to follow a part: the bones of each part, the hips, and her facing on every recorded frame. */
interface SideFollow {
  parts: Record<FollowedPart, readonly number[]>
  hips: number
  facing: Float64Array
  hz: number
  point: FollowPoint
}

/** The rig inspector's state: one inspector per side once it is opened, the layers drawn and the selected body. */
const inspectorOpen = ref(false)
const inspectors = shallowRef<readonly SideInspector[]>([])
const snapshots = shallowRef<readonly InspectorSnapshot[]>([])
const overlayLayers = ref<ReadonlySet<OverlayLayer>>(new Set())
const selectedBody = ref<number | null>(null)
/** Whether the loaded sides can be inspected: a replay that has loaded. */
const canInspect = ref(false)
/** What opening the inspector needs of the loaded sides: their models, reports and warm-ups. */
let inspectable: { models: StageModel[], reports: readonly (MeasuredReport | null)[], warmupFrames: number[], hz: number, frames: number } | undefined
/** Each side's worst moments, from its secondary report; empty until a replay with a report loads. */
const worst = shallowRef<readonly (WorstReading | null)[]>([])
/** The physics each side ran, as its capture names it. */
const sideSolvers = ref<readonly string[]>([])

let stage: ReviewStage | undefined
let players: { player: RemoteMotionPlayer, mesh: SkinnedMesh, offsetSeconds: number, follow: SideFollow }[] = []
let animationFrame = 0
/** How many frames the stage has drawn, so the pose loop knows whether the display has shown its last pose. */
let drawn = 0
/** The display's time at the last drawn frame, and the frame time the clock has not taken yet. */
let lastDrawMs: number | undefined
let unspentSeconds = 0
/** The motion time of the pose the models hold, and of the pose the last drawn frame showed. */
let posedSeconds: number | undefined
let shownSeconds: number | undefined
/** Set when the view is gone or loads again, so a load that is still running drops what it fetched. */
let loadId = 0

const speedOptions = SPEEDS.map((speed, index) => ({ label: `${speed}×`, value: index }))

function toggleHidden(part: BodyPart) {
  hidden.value = hidden.value.includes(part) ? hidden.value.filter(other => other !== part) : [...hidden.value, part]
}

const HIPS_NAMES: ReadonlySet<string> = new Set(HUMANOID_BONE_CANDIDATES.hips.map(name => name.normalize('NFKC')))

/** Reads what a side needs to follow a part from its drawn model and its recording. */
function sideFollow(model: StageModel, recording: PoseRecording): SideFollow {
  const { bones } = model.mesh.skeleton
  const indexOf = new Map(bones.map((bone, index) => [bone as object, index]))
  const owned = findPartBones(model, recording)
  const hips = bones.findIndex(bone => HIPS_NAMES.has(bone.name.normalize('NFKC')))
  const chain: number[] = []
  for (let at = hips; at >= 0; at = (bones[at].parent && indexOf.get(bones[at].parent!)) ?? -1)
    chain.unshift(at)
  return {
    parts: Object.fromEntries(FOLLOWED_PARTS.map(part => [part, owned[part].rotations])) as Record<FollowedPart, readonly number[]>,
    hips,
    facing: recordedFacing(recording, chain),
    hz: recording.header.hz,
    point: new FollowPoint(),
  }
}

const bonePlace = new Vector3()

/**
 * Gives the stage the point each side follows, from the poses the models hold at motion time `seconds`: the middle of
 * the followed part's bones, and her facing there. The pose loop calls it once per pose, so the point moves in motion
 * time and never between two poses.
 */
function updateFollow(seconds: number) {
  const part = followed.value
  if (!stage || !part)
    return
  stage.setAnchors(players.map(({ mesh, offsetSeconds, follow }, side) => {
    mesh.updateMatrixWorld(true)
    const { bones } = mesh.skeleton
    const indices = part === 'inspected' ? [inspectors.value[side]?.boneOf(selectedBody.value ?? -1) ?? follow.hips] : follow.parts[part]
    const middle: [number, number, number] = [0, 0, 0]
    for (const index of indices) {
      bonePlace.setFromMatrixPosition(bones[index].matrixWorld)
      middle[0] += bonePlace.x / indices.length
      middle[1] += bonePlace.y / indices.length
      middle[2] += bonePlace.z / indices.length
    }
    bonePlace.setFromMatrixPosition(bones[follow.hips].matrixWorld)
    return {
      point: follow.point.step(seconds, middle, [bonePlace.x, 0, bonePlace.z]),
      yaw: facingAt(follow.facing, follow.hz, seconds + offsetSeconds),
    }
  }))
}

/** Follows `part` up close on every side, or goes back to the whole-body view the judge had when `part` is undefined. */
function follow(part: FollowTarget | undefined) {
  followed.value = part
  if (!stage)
    return
  for (const { follow } of players)
    follow.point.reset()
  stage.follow(part)
  if (posedSeconds !== undefined)
    updateFollow(posedSeconds)
}

// A part that holds still is not followed: hiding the followed part goes back to the whole body.
watch(hidden, parts => followed.value && followed.value !== 'inspected' && parts.includes(followed.value) && follow(undefined))

/**
 * Draws the overlays for the poses the models hold now, at motion time `seconds`, while the inspector is open. A pose
 * with a hidden part is not the recording the report measured, so its crossings are left out.
 */
function updateInspector(seconds: number, parts: readonly BodyPart[] = hidden.value) {
  if (!inspectable || !inspectorOpen.value || !inspectors.value.length)
    return
  const { hz, frames } = inspectable
  snapshots.value = inspectors.value.map((inspector, side) => inspector.update(Math.min(Math.max(Math.floor((seconds + (players[side]?.offsetSeconds ?? 0)) * hz + 1e-6), 0), frames - 1), parts.length > 0))
}

/**
 * Opens the rig inspector, reading each side's rig the first time; its overlays stay off until a layer is switched on.
 * Closing it takes its overlays and its camera focus away until it opens again.
 */
function openInspector() {
  inspectorOpen.value = !inspectorOpen.value
  if (!inspectorOpen.value) {
    if (followed.value === 'inspected')
      follow(undefined)
    return
  }
  if (!inspectable)
    return
  const { models, reports, warmupFrames } = inspectable
  if (!inspectors.value.length)
    inspectors.value = models.map((model, side) => new SideInspector(model.mesh, model.pmx, reports[side] ?? null, warmupFrames[side]))
  if (posedSeconds !== undefined)
    updateInspector(posedSeconds)
}

function closeInspectors() {
  for (const inspector of inspectors.value)
    inspector.dispose()
  inspectors.value = []
  snapshots.value = []
  selectedBody.value = null
  inspectorOpen.value = false
  inspectable = undefined
  canInspect.value = false
}

// An overlay joins a side only while the inspector is open and a layer is on, so otherwise the sides draw what they
// drew before.
watch([overlayLayers, inspectors, inspectorOpen], ([layers, list, open]) => {
  list.forEach((inspector, side) => {
    inspector.overlay.setLayers(layers)
    stage?.setOverlay(side, open && layers.size ? inspector.overlay.group : undefined)
  })
})

watch(selectedBody, (body) => {
  for (const inspector of inspectors.value)
    inspector.overlay.select(body)
  // A body without a bone has nothing to follow.
  if (followed.value === 'inspected' && (body === null || !inspectors.value[0]?.inspection.rig.bodies[body]?.boneName))
    follow(undefined)
  else if (followed.value === 'inspected')
    follow('inspected')
  if (posedSeconds !== undefined)
    updateInspector(posedSeconds)
})

function closePlayers() {
  for (const { player } of players)
    player.close()
  players = []
}

async function load() {
  const id = ++loadId
  failure.value = undefined
  transport.value = undefined
  posedSeconds = shownSeconds = undefined
  followed.value = undefined
  closePlayers()
  closeInspectors()
  const models: StageModel[] = []
  const loading: RemoteMotionPlayer[] = []
  try {
    loadingStep.value = 'Reading the recordings'
    // The first side's recording sets the clock, and the others start their scored part with it.
    const { recordings, held, backends = props.backends, wholeRun = false, reports = [], worst: worstRead = [] } = await props.read()
    loadingStep.value = 'Finding the model'
    const modelUrl = await fetchModelUrl(props.modelHash)
    loadingStep.value = 'Loading the model'
    // One after the other: the second side reads the model the browser has just fetched.
    for (let index = 0; index < recordings.length; index++)
      models.push(await loadStageModel(modelUrl))
    loadingStep.value = 'Starting hair and cloth physics'
    // A hidden part holds one pose on every side, so the sides differ only in what moves.
    await Promise.all(recordings.map((recording, index) => {
      loading.push(new RemoteMotionPlayer())
      return loading[index].load(modelUrl, recording, held, backends?.[index])
    }))
    if (id !== loadId || !canvas.value || !frames.value)
      throw new Error('The scene was closed while it loaded')

    const timing = sceneTiming(recordings[0].header, recordings[1]?.header, wholeRun)
    const follows = recordings.map((recording, index) => sideFollow(models[index], recording))
    players = loading.map((player, index) => ({ player, mesh: models[index].mesh, offsetSeconds: index === 0 ? 0 : timing.referenceOffsetSeconds, follow: follows[index] }))
    followable.value = FOLLOWED_PARTS.filter(part => follows.every(side => side.hips >= 0 && side.parts[part].length > 0))
    stage ??= new ReviewStage(canvas.value)
    stage.setSides(models, frames.value)
    if (props.inspectable)
      inspectable = { models, reports, warmupFrames: recordings.map(recording => Math.round(recording.header.scoredFrom * recording.header.hz)), hz: recordings[0].header.hz, frames: recordings[0].header.frames }
    sideSolvers.value = recordings.map((_, side) => {
      const backend = backends?.[side]
      return backend?.solver === 'recorded' ? backend.capture.header.solver.backend : backend?.solver ?? 'bullet'
    })
    canInspect.value = props.inspectable
    transport.value = reactive(new TransportClock(timing.span, timing.hz))
    worst.value = worstRead.some(Boolean) ? worstRead : []
    if (props.startAt && wholeRun)
      goTo(props.startAt.frame, props.startAt.loop)
    loadingStep.value = undefined
    cancelAnimationFrame(animationFrame)
    animationFrame = requestAnimationFrame(draw)
    void play(id, transport.value)
  }
  catch (error) {
    for (const model of models)
      model.dispose()
    for (const player of loading)
      player.close()
    if (id !== loadId)
      return
    loadingStep.value = undefined
    failure.value = errorMessageFrom(error) ?? 'The scene could not be loaded'
  }
}

/** What the pose loop last asked every side for. */
let askedSeconds: number | undefined
let askedParts: readonly BodyPart[] = []
/**
 * True when the page holds an input that the pose last asked for lacks and that the next turn can show at once: a seek
 * or a frame step, or a change of hidden parts on a paused scene. While the scene plays, a change of hidden parts
 * waits for the next drawn frame, because the part eases over the motion time that frame passes.
 */
function inputWaits(clock: TransportClock) {
  return clock.timeSeconds !== askedSeconds || (!clock.playing && hidden.value !== askedParts)
}

/** Ends the pose loop's wait for the display, when one is under way. */
let endWait: (() => void) | undefined
/** Waits for the next drawn frame, or for an input the next turn can show at once, whichever comes first. */
function nextFrameOrInput() {
  return new Promise<void>((resolve) => {
    endWait = resolve
    requestAnimationFrame(() => resolve())
  })
}
watch([() => transport.value?.timeSeconds, hidden], () => transport.value && inputWaits(transport.value) && endWait?.(), { flush: 'sync' })

/**
 * The pose loop of one loaded scene. Each turn gives the clock the frame time drawn since the last turn, asks every
 * side for the clock's time, and puts the poses on the models once all sides have answered, so the sides are never
 * drawn at two times.
 *
 * It does not run once per drawn frame: physics of a heavy model takes about a frame, and a loop tied to the display
 * would then show every second frame only. A turn that ends after the display has drawn starts the next one at once.
 */
async function play(id: number, clock: TransportClock) {
  unspentSeconds = 0
  try {
    while (true) {
      // Another scene, a reload, or the end of the view ends this loop.
      if (id !== loadId)
        return
      // The player's longest step bounds the tick: a pose that comes late, after a hidden tab or a slow physics step,
      // plays on from where it stopped. It neither skips ahead nor counts as a seek.
      clock.tick(Math.min(unspentSeconds, LONGEST_STEP_SECONDS))
      unspentSeconds = 0
      const seconds = askedSeconds = clock.timeSeconds
      const drawnBefore = drawn
      // Every side takes the same hidden parts, read once: a change during this turn waits for the next one.
      const parts = askedParts = hidden.value
      const poses = await Promise.all(players.map(({ player, offsetSeconds }) => player.pose(seconds + offsetSeconds, parts)))
      if (id !== loadId)
        return
      // Every side takes its pose in one go, between two drawn frames.
      poses.forEach((pose, index) => pose && applySkeletonPose(players[index].mesh, pose))
      // A new pose at the time already shown is a jump of hidden parts: the followed point goes onto the part.
      if (seconds === posedSeconds && poses.some(Boolean)) {
        for (const { follow } of players)
          follow.point.reset()
      }
      posedSeconds = seconds
      updateFollow(seconds)
      updateInspector(seconds, parts)
      // A pose nobody has seen yet waits for the display, unless an input came during the turn. A hidden tab draws
      // nothing, so the loop rests there too.
      if (drawn === drawnBefore && !inputWaits(clock))
        await nextFrameOrInput()
    }
  }
  catch (error) {
    if (id !== loadId)
      return
    transport.value = undefined
    failure.value = errorMessageFrom(error) ?? 'The scene stopped playing'
  }
}

/**
 * Pauses at run frame `frame` and loops over `loop`, run frames first and last inclusive, or clears the loop. Only a
 * replay's clock starts at run frame 0.
 */
function goTo(frame: number, loop: readonly [number, number] | null) {
  const clock = transport.value
  if (!clock)
    return
  clock.playing = false
  clock.clearLoop()
  if (loop)
    clock.loop = { from: Math.max(loop[0] / clock.hz, clock.span.from), to: Math.min((loop[1] + 1) / clock.hz, clock.span.to) }
  clock.seek(frame / clock.hz)
}

/** Draws the sides as they are posed now, on every display frame, so the view turns smoothly while a pose is under way. */
function draw(nowMs: number) {
  animationFrame = requestAnimationFrame(draw)
  drawn++
  unspentSeconds += lastDrawMs === undefined ? 0 : (nowMs - lastDrawMs) / 1000
  lastDrawMs = nowMs
  stage?.render()
  shownSeconds = posedSeconds
  // The frame on the canvas, for a tool that exports frames: it waits for this before it takes a picture.
  if (shownSeconds !== undefined && transport.value)
    root.value?.setAttribute('data-shown-frame', String(Math.floor(shownSeconds * transport.value.hz + 1e-6)))
}

defineExpose({
  /** The clock of the loaded scene, for what sits beside the view and moves the time. */
  transport,
  /**
   * The motion time of the pose on the canvas. It is behind the clock while a pose is worked out, by a frame or two.
   */
  shownSeconds: () => shownSeconds,
})

function resetView() {
  stage?.resetView()
}

useEventListener(window, 'keydown', (event: KeyboardEvent) => {
  const clock = transport.value
  const key = shortcutKey(event, root.value)
  if (!clock || key === undefined)
    return
  const actions: Record<string, () => void> = {
    ' ': () => clock.toggle(),
    ',': () => clock.step(-1),
    '.': () => clock.step(1),
    '[': () => clock.shiftSpeed(-1),
    ']': () => clock.shiftSpeed(1),
    'i': () => clock.markLoop('from'),
    'o': () => clock.markLoop('to'),
    'c': () => clock.clearLoop(),
  }
  const action = actions[key]
  if (!action)
    return
  event.preventDefault()
  action()
})

// A focused button also takes Space as a click when the key comes up, which would toggle playback a second time. A
// scene that took no Space, because it is still loading or hidden behind the word help, leaves the key alone.
useEventListener(window, 'keyup', (event: KeyboardEvent) => {
  if (event.key === ' ' && event.target instanceof HTMLButtonElement && transport.value && root.value?.checkVisibility())
    event.preventDefault()
})

onMounted(load)
onBeforeUnmount(() => {
  loadId++
  cancelAnimationFrame(animationFrame)
  closePlayers()
  closeInspectors()
  stage?.dispose()
})
</script>

<template>
  <section ref="root" :class="['min-h-0 flex flex-col gap-3']">
    <Alert v-if="failure" tone="danger" title="This scene cannot be shown">
      {{ failure }}
      <template #actions>
        <Button size="sm" color="red" variant="primary" @click="load">
          Try again
        </Button>
      </template>
    </Alert>

    <div data-stage :class="['relative min-h-0 flex-1']">
      <div
        :class="['grid h-full min-h-60 gap-3']"
        :style="{ gridTemplateColumns: `repeat(${sides.length}, minmax(0, 1fr))` }"
      >
        <div
          v-for="side in sides"
          :key="side.key"
          ref="frames"
          :class="['relative overflow-hidden rounded-xl', 'bg-neutral-100 dark:bg-neutral-900']"
        >
          <Skeleton v-if="loadingStep" :class="['absolute inset-0']" />
          <div :class="['pointer-events-none relative z-2 flex items-baseline gap-2 px-4 py-3']">
            <h2 :class="['text-sm font-medium']">
              {{ side.title }}
            </h2>
            <span :class="['text-xs text-neutral-500 font-mono dark:text-neutral-400']">{{ side.detail }}</span>
          </div>
        </div>
      </div>
      <!-- One canvas over every side: the stage draws each side into the box of its panel. -->
      <canvas ref="canvas" :class="['absolute inset-0 z-1 h-full w-full', 'cursor-grab active:cursor-grabbing']" />
    </div>

    <div data-transport :class="['flex flex-wrap items-center gap-2']">
      <Button
        :class="['min-w-24']"
        color="primary"
        variant="primary"
        :icon="transport?.playing ? 'i-solar:pause-bold' : 'i-solar:play-bold'"
        :disabled="!transport"
        @click="transport?.toggle()"
      >
        {{ transport?.playing ? 'Pause' : 'Play' }}
      </Button>
      <Button icon="i-solar:alt-arrow-left-linear" aria-label="Previous frame" :disabled="!transport" @click="transport?.step(-1)">
        Frame
      </Button>
      <Button icon="i-solar:alt-arrow-right-linear" aria-label="Next frame" :disabled="!transport" @click="transport?.step(1)">
        Frame
      </Button>
      <SelectTab
        :model-value="transport?.speed ?? SPEEDS.length - 1"
        :options="speedOptions"
        :disabled="!transport"
        size="sm"
        tab-space="compact"
        color="neutral"
        aria-label="Speed"
        @update:model-value="(speed: number) => transport && (transport.speed = speed)"
      />
      <Range
        :class="['min-w-40 flex-1']"
        :model-value="transport?.timeSeconds ?? 0"
        :min="transport?.span.from ?? 0"
        :max="transport?.span.to ?? 1"
        :step="transport ? 1 / transport.hz : 1"
        :disabled="!transport"
        aria-label="Position"
        @update:model-value="(time: number) => transport?.seek(time)"
      />
      <span :class="['min-w-44 text-right text-xs text-neutral-500 font-mono tabular-nums dark:text-neutral-400']">
        <template v-if="transport">{{ seconds(transport.timeSeconds) }} · frame {{ transport.frame }}</template>
        <template v-else-if="loadingStep">{{ loadingStep }}…</template>
      </span>
    </div>

    <div :class="['flex flex-wrap items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400']">
      <GhostButton size="sm" :disabled="!transport" @click="transport?.markLoop('from')">
        Loop from here
      </GhostButton>
      <GhostButton size="sm" :disabled="!transport" @click="transport?.markLoop('to')">
        Loop to here
      </GhostButton>
      <GhostButton size="sm" :disabled="!transport?.loop" @click="transport?.clearLoop()">
        Clear the loop
      </GhostButton>
      <span v-if="transport?.loop" :class="['font-mono tabular-nums']">
        Loop {{ seconds(transport.loop.from) }} to {{ seconds(transport.loop.to) }}
      </span>
      <GhostButton size="sm" :class="['ml-auto']" :disabled="!transport" @click="resetView">
        Reset the view
      </GhostButton>
    </div>

    <div :class="['flex flex-wrap items-center gap-1 text-xs text-neutral-500 dark:text-neutral-400']">
      <span :class="['mr-1']">Follow up close</span>
      <GhostButton
        v-for="part in FOLLOWED_PARTS"
        :key="part"
        size="sm"
        icon="i-solar:magnifer-zoom-in-linear"
        :active="followed === part"
        :aria-pressed="followed === part"
        :disabled="!transport || !followable.includes(part) || hidden.includes(part)"
        @click="follow(followed === part ? undefined : part)"
      >
        {{ BODY_PART_NAMES[part] }}
      </GhostButton>
      <GhostButton size="sm" :class="['ml-auto']" icon="i-solar:full-screen-linear" :disabled="!followed" @click="follow(undefined)">
        Whole body
      </GhostButton>
    </div>

    <div :class="['flex flex-wrap items-center gap-1 text-xs text-neutral-500 dark:text-neutral-400']">
      <span :class="['mr-1']">Hide the motion of</span>
      <GhostButton
        v-for="part in BODY_PARTS"
        :key="part"
        size="sm"
        :icon="hidden.includes(part) ? 'i-solar:eye-closed-linear' : 'i-solar:eye-linear'"
        :active="hidden.includes(part)"
        :aria-pressed="hidden.includes(part)"
        :disabled="!transport"
        @click="toggleHidden(part)"
      >
        {{ BODY_PART_NAMES[part] }}
      </GhostButton>
      <GhostButton size="sm" :class="['ml-auto']" :disabled="!hidden.length" @click="hidden = []">
        Show all
      </GhostButton>
    </div>

    <div v-if="canInspect" :class="['flex flex-col gap-2']">
      <div :class="['flex flex-wrap items-center gap-1 text-xs text-neutral-500 dark:text-neutral-400']">
        <GhostButton size="sm" icon="i-solar:layers-minimalistic-linear" :active="inspectorOpen" :aria-pressed="inspectorOpen" :disabled="!transport" @click="openInspector">
          {{ inspectorOpen ? 'Close the rig inspector' : 'Inspect the rig' }}
        </GhostButton>
        <span>Bones, colliders and samples of the physics rig on the recorded pose, and the contacts behind a crossing.</span>
      </div>
      <RigInspectorPanel
        v-if="inspectorOpen && transport"
        v-model:layers="overlayLayers"
        :class="['max-h-72 overflow-y-auto']"
        :sides="sides"
        :solvers="sideSolvers"
        :inspectors="inspectors"
        :snapshots="snapshots"
        :selected="selectedBody"
        :focused="followed === 'inspected'"
        :hz="transport.hz"
        @select="(body: number | null) => selectedBody = body"
        @focus="(on: boolean) => follow(on ? 'inspected' : undefined)"
        @seek="(frame: number) => transport?.seek(frame / transport.hz)"
      />
    </div>

    <WorstMomentsPanel
      v-if="worst.length && transport"
      :class="['max-h-72 overflow-y-auto']"
      :sides="sides"
      :readings="worst"
      :hz="transport.hz"
      @go="(frame: number, loop: readonly [number, number]) => goTo(frame, loop)"
    />

    <p :class="['text-xs text-neutral-500 dark:text-neutral-400']">
      A part with its motion hidden holds its average pose from {{ heldFrom }}, on every side.
      Drag a side to turn the view and scroll to zoom; every side turns together. A followed part stays in the middle of
      each side and the view turns as she turns, so the part is always seen from the same angle to her front; hiding
      the part goes back to the whole body. Keys:
      <kbd :class="['font-mono']">Space</kbd> play,
      <kbd :class="['font-mono']">, .</kbd> step a frame,
      <kbd :class="['font-mono']">[ ]</kbd> speed,
      <kbd :class="['font-mono']">I O</kbd> loop from and to here,
      <kbd :class="['font-mono']">C</kbd> clear the loop.
    </p>
  </section>
</template>
