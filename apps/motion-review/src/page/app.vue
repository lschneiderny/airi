<script setup lang="ts">
import type { Example, Mark, StoredScene } from '@proj-airi/lab-tools/t2-3d/review/store'
import type { Ref } from 'vue'

import type { FixReviewView } from '../fix-review-view'
import type { RecordedBackend } from '../player/motion-player'
import type { ReplayView } from '../replay-view'

import { errorMessageFrom } from '@moeru/std'
import { SIDES, standingRating } from '@proj-airi/lab-tools/t2-3d/review/store'
import { Alert, Button, GhostButton, Select, Skeleton, useTheme } from '@proj-airi/ui'
import { compareDesc } from 'date-fns'
import { computed, onMounted, ref, useTemplateRef, watch } from 'vue'

import FixReviewPanel from './fix-review-panel.vue'
import ReviewPanel from './review-panel.vue'
import SceneView from './scene-view.vue'
import WordHelp from './word-help.vue'

import { meanPose } from '../player/mean-pose'
import { BULLET } from '../player/motion-player'
import { parseItemAddress } from './address'
import { appendEntry, appendFixReviewEntry, fetchExamples, fetchFixReviewRecording, fetchFixReviews, fetchHeldPose, fetchRecording, fetchReplay, fetchReplays, fetchScenes, fetchState } from './api'
import { fixReviewSides } from './fix-review'
import { replayOmissions, replaySides, sceneSides, secondaryFromAddress, solverSides } from './sides'

// The page follows the system's light or dark scheme.
useTheme()

const scenes = ref<StoredScene[]>()
const fixReviews = ref<FixReviewView[]>()
const replays = ref<ReplayView[]>()
/** Why the replays could not be listed. The scenes and the fix reviews do not wait on them. */
const replaysFailure = ref<string>()
const judge = ref<string>()
const failure = ref<string>()
const loading = ref(false)
const examples = ref<Example[]>()
const examplesFailure = ref<string>()
/**
 * Whether the word help is shown. It covers the scene or the fix review without closing it, so the item keeps its
 * time, its loop, a marked moment and a note being typed, and the owner comes back to them.
 */
const helpOpen = ref(false)
/** The word the help shows, kept while the help is closed. */
const helpWord = ref<NonNullable<Mark['word']>>('stiff')
/** The scene or the fix review shown. The address keeps it, so a reload or a bookmark opens the same one. */
const address = parseItemAddress(window.location.hash)
const itemId = ref(address.id)
/** The moment the address opens a replay at: it applies to the item the page opened with, once. */
const startAt = address.startAt

const shortCommit = (commit: string | null) => commit?.slice(0, 9) ?? 'no commit'

/**
 * The secondary solver, when the address asks for it with `?secondary`: a scene then plays its generated recording
 * on Bullet and on the solver, and a fix review plays both sides on the solver and names neither backend.
 */
const secondary = secondaryFromAddress(window.location.search)

/** Every scene and fix review, the newest first. A fix review's line names no commit: that would name its sides. */
const options = computed(() => [
  ...(scenes.value ?? []).map(({ scene }) => ({
    createdAt: scene.createdAt,
    value: scene.id,
    label: `${scene.scenario} · seed ${scene.recording.seed ?? 'none'} · ${shortCommit(scene.recording.commit)}`,
    description: secondary ? 'Bullet beside the secondary solver' : scene.reference ? `Beside the reference of ${shortCommit(scene.reference.commit)}` : 'No reference',
  })),
  ...(fixReviews.value ?? []).map(fixReview => ({
    createdAt: fixReview.createdAt,
    value: fixReview.id,
    label: `Fix review · ${fixReview.scenario} · issue ${fixReview.fault.issue.number}`,
    description: `${fixReview.fault.issue.title} · ${fixReview.answer ? 'answered' : 'not answered yet'}`,
  })),
  ...(replays.value ?? []).map(replay => ({
    createdAt: replay.createdAt,
    value: replay.id,
    label: replay.problem === null ? `Replay · ${replay.scenario.id} · seed ${replay.scenario.seed ?? 'none'}` : `Replay · ${replay.id}`,
    description: replay.problem === null ? replaySides(replay.sides).map(side => side.title).join(' beside ') : 'Cannot be played',
  })),
].sort((a, b) => compareDesc(a.createdAt, b.createdAt)))
const shown = computed(() => scenes.value?.find(({ scene }) => scene.id === itemId.value))
const shownFixReview = computed(() => fixReviews.value?.find(fixReview => fixReview.id === itemId.value))
const shownReplay = computed(() => replays.value?.find(replay => replay.id === itemId.value))
const view = useTemplateRef('view')

/**
 * How the player view reads the replay shown: each side's recording with the capture of its own run's physics, which
 * the side plays instead of simulating. A hidden part holds its mean pose in side A's recording, on both sides.
 */
const replayRead = computed(() => {
  const view = shownReplay.value
  if (view?.problem !== null)
    return undefined
  return async () => {
    const sides = await fetchReplay(view)
    const recordings = sides.map(side => side.recording)
    return { recordings, held: meanPose(recordings[0]), backends: sides.map((side): RecordedBackend => ({ solver: 'recorded', capture: side.capture })), wholeRun: true, reports: sides.map(side => side.report), worst: sides.map(side => side.worst) }
  }
})

/** What the player view shows of the scene: its sides, and how to read them. */
const sceneSource = computed(() => {
  const scene = shown.value?.scene
  if (!scene)
    return undefined
  if (secondary) {
    return {
      sides: solverSides(scene, secondary.hangDegrees),
      backends: [BULLET, secondary],
      /** The generated recording on both sides, with its own mean pose for a hidden part. */
      read: async () => {
        const recording = await fetchRecording(scene.id, 'recording')
        return { recordings: [recording, recording], held: meanPose(recording) }
      },
    }
  }
  const sides = sceneSides(scene)
  return {
    sides,
    backends: undefined,
    /** The scene's recordings, with the pose a hidden part holds: its mean pose in the generated recording. */
    read: async () => {
      const recordings = await Promise.all(sides.map(side => fetchRecording(scene.id, side.key)))
      return { recordings, held: meanPose(recordings[0]) }
    },
  }
})

/** The id of the fix review shown. It stays the same value while the fix review's listing changes with each save. */
const shownFixReviewId = computed(() => shownFixReview.value?.id)
/**
 * How the player view reads the fix review shown: the recording of each side, and the pose a hidden part holds, which
 * is its mean pose in the recording before the fix. The server gives both without saying which side is which.
 */
const fixReviewRead = computed(() => {
  const id = shownFixReviewId.value
  if (id === undefined)
    return undefined
  return async () => {
    const [recordings, held] = await Promise.all([Promise.all(SIDES.map(side => fetchFixReviewRecording(id, side))), fetchHeldPose(id)])
    return { recordings, held }
  }
})

let lastSave: Promise<unknown> = Promise.resolve()

/**
 * Makes the save of one kind of item: it appends what the owner said about an item and takes the item as the store
 * then lists it. Saves of every kind run one after the other, and `make` builds its entry from the item as the list
 * holds it when its turn comes. The queue is here and not in the item's panel: the panel is gone once the owner opens
 * another item, and the entries that still wait would be built from what it last saw, so a second mark would take the
 * order of the first. A save resolves to false when `make` built no entry.
 */
function saveTo<Item, Entry>(items: Ref<Item[] | undefined>, idOf: (item: Item) => string, append: (id: string, entry: Entry) => Promise<Item>) {
  return (id: string, make: (item: Item) => Entry | undefined): Promise<boolean> => {
    const turn = lastSave.then(async () => {
      const known = items.value?.find(item => idOf(item) === id)
      const entry = known && make(known)
      if (!entry)
        return false
      const stored = await append(id, entry)
      items.value = items.value?.map(other => idOf(other) === id ? stored : other)
      return true
    })
    // A save that fails does not stop the ones after it.
    lastSave = turn.catch(() => {})
    return turn
  }
}
const save = saveTo(scenes, stored => stored.scene.id, appendEntry)
const saveFixReview = saveTo(fixReviews, fixReview => fixReview.id, appendFixReviewEntry)

/** Opens the word help. The item behind it pauses, so nothing plays on unseen. */
function openHelp() {
  const clock = view.value?.transport
  if (clock?.playing)
    clock.toggle()
  helpOpen.value = true
}

/** Reads the word examples. A store without them, or one they cannot be read from, leaves the rest of the page as it is. */
async function loadExamples() {
  examplesFailure.value = undefined
  try {
    examples.value = await fetchExamples()
  }
  catch (error) {
    examplesFailure.value = errorMessageFrom(error) ?? 'The word examples could not be read'
  }
}

async function load() {
  loading.value = true
  failure.value = undefined
  try {
    const [state, list, fixes] = await Promise.all([fetchState(), fetchScenes(), fetchFixReviews()])
    judge.value = state.judge
    scenes.value = list
    fixReviews.value = fixes
    openKnownItem()
  }
  catch (error) {
    failure.value = errorMessageFrom(error) ?? 'The review store could not be read'
  }
  finally {
    loading.value = false
  }
}

/** Reads the replays apart from the scenes and fix reviews, which never wait on them: a replay is checked whole. */
async function loadReplays() {
  replaysFailure.value = undefined
  try {
    replays.value = await fetchReplays()
  }
  catch (error) {
    replaysFailure.value = errorMessageFrom(error) ?? 'The replays could not be read'
    replays.value = []
  }
  if (scenes.value && fixReviews.value)
    openKnownItem()
}

/**
 * Opens the newest scene or fix review when the address names no item the page knows, and keeps one already open. A
 * replay opens when the address names it or when there is nothing else, so which item opens never depends on which
 * list arrived first. An address may name a replay still being listed, so it waits for the replays.
 */
function openKnownItem() {
  if (options.value.some(option => option.value === itemId.value))
    return
  const replayIds = new Set(replays.value?.map(replay => replay.id))
  const review = options.value.find(option => !replayIds.has(option.value))
  if (replays.value === undefined && (itemId.value || !review))
    return
  itemId.value = (review ?? options.value.at(0))?.value ?? ''
}

watch(itemId, id => window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${id ? `#${encodeURIComponent(id)}` : ''}`))
onMounted(() => {
  void load()
  void loadReplays()
  void loadExamples()
})
</script>

<template>
  <main
    :class="[
      'h-full min-h-0 flex flex-col gap-3 p-4',
      'bg-white text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100',
    ]"
  >
    <header :class="['flex flex-wrap items-center gap-3']">
      <h1 :class="['text-lg font-semibold']">
        Motion review
      </h1>
      <div v-if="options.length" :class="['w-80 max-w-full']">
        <Select
          v-model="itemId"
          :options="options"
          placeholder="Choose a scene or a fix review"
          :disabled="helpOpen"
          :content-min-width="320"
        />
      </div>
      <GhostButton
        size="sm"
        icon="i-solar:question-circle-linear"
        :active="helpOpen"
        :aria-pressed="helpOpen"
        @click="helpOpen ? helpOpen = false : openHelp()"
      >
        What the words mean
      </GhostButton>
      <span v-if="judge" :class="['ml-auto text-xs text-neutral-500 dark:text-neutral-400']">
        Judge: {{ judge }}
      </span>
    </header>

    <Alert v-if="failure" tone="danger" title="The review store could not be read">
      {{ failure }}
      <template #actions>
        <Button size="sm" color="red" variant="primary" :loading="loading" @click="load">
          Try again
        </Button>
      </template>
    </Alert>

    <Alert v-if="replaysFailure" tone="warning" title="The replays could not be read">
      {{ replaysFailure }}
    </Alert>

    <WordHelp
      v-if="helpOpen"
      v-model:word="helpWord"
      :examples="examples"
      :failure="examplesFailure"
      @close="helpOpen = false"
    />

    <div
      v-if="shown && scenes && sceneSource"
      v-show="!helpOpen"
      :key="shown.scene.id"
      :class="['min-h-0 flex flex-1 flex-col gap-3 overflow-y-auto', 'lg:flex-row lg:overflow-visible']"
    >
      <SceneView
        ref="view"
        :sides="sceneSource.sides"
        :model-hash="shown.scene.rig.assetSha256"
        :read="sceneSource.read"
        :backends="sceneSource.backends"
        held-from="the generated side"
        :class="['min-h-120 min-w-0 flex-1', 'lg:min-h-0']"
      />
      <ReviewPanel
        :stored="shown"
        :standing="standingRating(scenes, shown.scene)"
        :clock="view?.transport"
        :shown-seconds="view?.shownSeconds"
        :save="save"
        :class="['shrink-0', 'lg:w-80']"
      />
    </div>

    <div
      v-else-if="shownFixReview && fixReviewRead"
      v-show="!helpOpen"
      :key="shownFixReview.id"
      :class="['min-h-0 flex flex-1 flex-col gap-3 overflow-y-auto', 'lg:flex-row lg:overflow-visible']"
    >
      <SceneView
        ref="view"
        :sides="fixReviewSides(shownFixReview)"
        :model-hash="shownFixReview.rig.assetSha256"
        :read="fixReviewRead"
        :backends="secondary && [secondary, secondary]"
        held-from="the recording before the fix"
        :class="['min-h-120 min-w-0 flex-1', 'lg:min-h-0']"
      />
      <FixReviewPanel
        :view="shownFixReview"
        :clock="view?.transport"
        :shown-seconds="view?.shownSeconds"
        :save="saveFixReview"
        :class="['shrink-0', 'lg:w-80']"
      />
    </div>

    <div
      v-else-if="shownReplay"
      v-show="!helpOpen"
      :key="shownReplay.id"
      :class="['min-h-0 flex flex-1 flex-col gap-3']"
    >
      <Alert v-if="shownReplay.problem !== null" tone="danger" title="This replay cannot be played">
        {{ shownReplay.problem }}
      </Alert>
      <template v-else-if="replayRead">
        <p :class="['text-xs text-neutral-500 dark:text-neutral-400']">
          Each side plays the hair and cloth its own run's physics produced, frame by frame, warm-up included. The page
          simulates nothing, so a seek, a step back or a loop shows what playing through to that frame shows.
          {{ replayOmissions(shownReplay.sides) }}
        </p>
        <SceneView
          ref="view"
          :sides="replaySides(shownReplay.sides)"
          :model-hash="shownReplay.assetSha256"
          :read="replayRead"
          held-from="side A"
          inspectable
          :start-at="shownReplay.id === address.id ? startAt : null"
          :class="['min-h-120 min-w-0 flex-1', 'lg:min-h-0']"
        />
      </template>
    </div>

    <!-- The first load keeps the place of a scene: two sides and the transport row. -->
    <div v-else-if="loading" v-show="!helpOpen" :class="['min-h-0 flex flex-1 flex-col gap-3']" aria-busy="true">
      <div :class="['grid grid-cols-2 min-h-0 flex-1 gap-3']">
        <Skeleton :class="['rounded-xl']" />
        <Skeleton :class="['rounded-xl']" />
      </div>
      <Skeleton :class="['h-10 rounded-lg']" />
    </div>

    <div
      v-else-if="scenes && fixReviews && replays && !options.length"
      v-show="!helpOpen"
      :class="[
        'rounded-xl p-6',
        'bg-neutral-50 text-sm text-neutral-600 dark:bg-neutral-900 dark:text-neutral-300',
      ]"
    >
      The review store holds no scene and no fix review yet. Make a scene from a run with
      <code :class="['font-mono text-xs']">pnpm lab:motion3d review scene &lt;run directory&gt;</code>,
      then reload this page.
    </div>
  </main>
</template>
