<script setup lang="ts">
import type { StoredScene } from '@proj-airi/lab-tools/t2-3d/review/store'

import { errorMessageFrom } from '@moeru/std'
import { Alert, Button, Select, Skeleton, useTheme } from '@proj-airi/ui'
import { computed, onMounted, ref, watch } from 'vue'

import SceneView from './scene-view.vue'

import { fetchScenes, fetchState } from './api'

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

    <SceneView v-if="shown" :key="shown.scene.id" :stored="shown" :class="['min-h-0 flex-1']" />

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
