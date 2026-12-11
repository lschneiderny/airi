<script setup lang="ts">
import type { StoredScene } from '@proj-airi/lab-tools/t2-3d/review/store'

import type { NewReviewEntry } from './api'

import { errorMessageFrom } from '@moeru/std'
import { standingRating } from '@proj-airi/lab-tools/t2-3d/review/store'
import { Alert, Button, Select, Skeleton, useTheme } from '@proj-airi/ui'
import { computed, onMounted, ref, useTemplateRef, watch } from 'vue'

import ReviewPanel from './review-panel.vue'
import SceneView from './scene-view.vue'

import { meanPose } from '../player/mean-pose'
import { appendEntry, fetchRecording, fetchScenes, fetchState } from './api'
import { sceneSides } from './sides'

// The page follows the system's light or dark scheme.
useTheme()

const scenes = ref<StoredScene[]>()
const judge = ref<string>()
const failure = ref<string>()
const loading = ref(false)
/** The scene shown. The address keeps it, so a reload or a bookmark opens the same scene. */
const sceneId = ref(decodeURIComponent(window.location.hash.slice(1)))

const shortCommit = (commit: string | null) => commit?.slice(0, 9) ?? 'no commit'

const options = computed(() => (scenes.value ?? []).toReversed().map(({ scene }) => ({
  value: scene.id,
  label: `${scene.scenario} · seed ${scene.recording.seed ?? 'none'} · ${shortCommit(scene.recording.commit)}`,
  description: scene.reference ? `Beside the reference of ${shortCommit(scene.reference.commit)}` : 'No reference',
})))
const shown = computed(() => scenes.value?.find(({ scene }) => scene.id === sceneId.value))
const view = useTemplateRef('view')

/** What the player view shows of the scene: its sides, and how to read them. */
const sceneSource = computed(() => {
  const scene = shown.value?.scene
  if (!scene)
    return undefined
  const sides = sceneSides(scene)
  return {
    sides,
    /** The scene's recordings, with the pose a hidden part holds: its mean pose in the generated recording. */
    read: async () => {
      const recordings = await Promise.all(sides.map(side => fetchRecording(scene.id, side.key)))
      return { recordings, held: meanPose(recordings[0]) }
    },
  }
})

let lastSave: Promise<unknown> = Promise.resolve()

/**
 * Appends what the owner said about a scene and takes the scene as the store then lists it. Saves run one after the
 * other, and `make` builds its entry from the scene as the list holds it when its turn comes. The queue is here and not
 * in the scene's panel: the panel is gone once the owner opens another scene, and the entries that still wait would be
 * built from what it last saw, so a second mark would take the order of the first. Resolves to false when `make` built
 * no entry.
 */
function save(id: string, make: (stored: StoredScene) => NewReviewEntry | undefined): Promise<boolean> {
  const turn = lastSave.then(async () => {
    const known = scenes.value?.find(({ scene }) => scene.id === id)
    const entry = known && make(known)
    if (!entry)
      return false
    const stored = await appendEntry(id, entry)
    scenes.value = scenes.value?.map(other => other.scene.id === id ? stored : other)
    return true
  })
  // A save that fails does not stop the ones after it.
  lastSave = turn.catch(() => {})
  return turn
}

async function load() {
  loading.value = true
  failure.value = undefined
  try {
    const [state, list] = await Promise.all([fetchState(), fetchScenes()])
    judge.value = state.judge
    scenes.value = list
    // Without a scene named by the address, the newest one opens.
    if (!list.some(({ scene }) => scene.id === sceneId.value))
      sceneId.value = list.at(-1)?.scene.id ?? ''
  }
  catch (error) {
    failure.value = errorMessageFrom(error) ?? 'The scenes could not be read'
  }
  finally {
    loading.value = false
  }
}

watch(sceneId, id => window.history.replaceState(null, '', id ? `#${encodeURIComponent(id)}` : window.location.pathname))
onMounted(load)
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
          v-model="sceneId"
          :options="options"
          placeholder="Choose a scene"
          :content-min-width="320"
        />
      </div>
      <span v-if="judge" :class="['ml-auto text-xs text-neutral-500 dark:text-neutral-400']">
        Judge: {{ judge }}
      </span>
    </header>

    <Alert v-if="failure" tone="danger" title="The scenes could not be read">
      {{ failure }}
      <template #actions>
        <Button size="sm" color="red" variant="primary" :loading="loading" @click="load">
          Try again
        </Button>
      </template>
    </Alert>

    <div
      v-if="shown && scenes && sceneSource"
      :key="shown.scene.id"
      :class="['min-h-0 flex flex-1 flex-col gap-3 overflow-y-auto', 'lg:flex-row lg:overflow-visible']"
    >
      <SceneView
        ref="view"
        :sides="sceneSource.sides"
        :model-hash="shown.scene.rig.assetSha256"
        :read="sceneSource.read"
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

    <!-- The first load keeps the place of a scene: two sides and the transport row. -->
    <div v-else-if="loading" :class="['min-h-0 flex flex-1 flex-col gap-3']" aria-busy="true">
      <div :class="['grid grid-cols-2 min-h-0 flex-1 gap-3']">
        <Skeleton :class="['rounded-xl']" />
        <Skeleton :class="['rounded-xl']" />
      </div>
      <Skeleton :class="['h-10 rounded-lg']" />
    </div>

    <div
      v-else-if="scenes && !scenes.length"
      :class="[
        'rounded-xl p-6',
        'bg-neutral-50 text-sm text-neutral-600 dark:bg-neutral-900 dark:text-neutral-300',
      ]"
    >
      The review store holds no scene yet. Make one from a run with
      <code :class="['font-mono text-xs']">pnpm lab:motion3d review scene &lt;run directory&gt;</code>,
      then reload this page.
    </div>
  </main>
</template>
