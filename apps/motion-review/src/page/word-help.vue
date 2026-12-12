<script setup lang="ts">
import type { Example, Mark } from '@proj-airi/lab-tools/t2-3d/review/store'

import { MARK_WORDS } from '@proj-airi/lab-tools/t2-3d/review/store'
import { Alert, Button, GhostButton, Skeleton } from '@proj-airi/ui'
import { useEventListener } from '@vueuse/core'
import { computed, useTemplateRef } from 'vue'

import SceneView from './scene-view.vue'

import { meanPose } from '../player/mean-pose'
import { fetchExampleRecording } from './api'
import { WORD_NAMES } from './review-names'
import { shortcutKey } from './shortcut'
import { BUILD_COMMAND, examplesByWord, exampleSides, SCENARIO_NAMES, WORD_SENTENCES } from './word-examples'

const props = defineProps<{
  /** The store's word examples, or undefined while they load or when they could not be read. */
  examples: readonly Example[] | undefined
  /** Why the examples could not be read. */
  failure: string | undefined
}>()

const emit = defineEmits<{
  /** The owner goes back to the scene or the fix review behind the help. */
  close: []
}>()

/** The word shown. The parent keeps it, so the help opens on the word it was left on. */
const word = defineModel<NonNullable<Mark['word']>>('word', { required: true })

const root = useTemplateRef('root')
const byWord = computed(() => examplesByWord(props.examples ?? []))
const example = computed(() => byWord.value[word.value])
const anyExample = computed(() => Object.keys(byWord.value).length > 0)

/** The example's two runs, and the pose a hidden part holds: its mean pose in the unbroken run. */
const read = computed(() => {
  const shown = example.value
  if (!shown)
    return undefined
  return async () => {
    const recordings = await Promise.all(exampleSides(shown).map(side => fetchExampleRecording(shown.id, side.key)))
    return { recordings, held: meanPose(recordings[1]) }
  }
})

useEventListener(window, 'keydown', (event: KeyboardEvent) => {
  if (shortcutKey(event, root.value) === 'Escape')
    emit('close')
})
</script>

<template>
  <section
    ref="root"
    :class="['min-h-0 flex flex-1 flex-col gap-3 overflow-y-auto', 'lg:flex-row lg:overflow-visible']"
    aria-label="What the words mean"
  >
    <nav :class="['flex shrink-0 flex-col gap-2', 'lg:w-80']" aria-label="Words">
      <div :class="['flex items-center gap-2']">
        <h2 :class="['flex-1 text-sm font-medium']">
          What the words mean
        </h2>
        <Button size="sm" icon="i-solar:arrow-left-linear" @click="emit('close')">
          Back to the review
        </Button>
      </div>
      <p :class="['text-xs text-neutral-500 dark:text-neutral-400']">
        Each example breaks one thing on purpose, so the fault is easy to see, and plays it beside the same motion unbroken.
        The review behind this page waits, paused, where you left it. <kbd :class="['font-mono']">Esc</kbd> goes back.
      </p>
      <div :class="['flex flex-col gap-1']">
        <GhostButton
          v-for="known in MARK_WORDS"
          :key="known"
          block
          :class="['justify-start! whitespace-normal! text-left']"
          :active="known === word"
          :aria-current="known === word ? 'true' : undefined"
          @click="word = known"
        >
          <span :class="['w-full flex flex-col items-start gap-0.5 text-left']">
            <span :class="['font-medium']">{{ WORD_NAMES[known] }}</span>
            <span :class="['text-xs text-neutral-500 font-normal dark:text-neutral-400']">{{ WORD_SENTENCES[known] }}</span>
          </span>
        </GhostButton>
      </div>
    </nav>

    <div :class="['min-h-0 min-w-0 flex flex-1 flex-col gap-3']">
      <div :class="['flex flex-col gap-1']">
        <h2 :class="['text-sm font-medium']">
          {{ WORD_NAMES[word] }}
        </h2>
        <p :class="['text-sm']">
          {{ WORD_SENTENCES[word] }}
        </p>
        <p v-if="example" :class="['text-xs text-neutral-500 dark:text-neutral-400']">
          Shown while {{ SCENARIO_NAMES[example.scenario] ?? example.scenario }}. What was broken: {{ example.recipe.broken }}
        </p>
      </div>

      <Alert v-if="failure" tone="danger" title="The examples could not be read">
        {{ failure }}
      </Alert>

      <SceneView
        v-if="example && read"
        :key="example.id"
        :sides="exampleSides(example)"
        :model-hash="example.rig.assetSha256"
        :read="read"
        held-from="the unbroken side"
        :class="['min-h-120 min-w-0 flex-1', 'lg:min-h-0']"
      />

      <!-- While the examples load, keep the place of the two sides. -->
      <div v-else-if="!examples && !failure" :class="['grid grid-cols-2 min-h-60 flex-1 gap-3']" aria-busy="true">
        <Skeleton :class="['rounded-xl']" />
        <Skeleton :class="['rounded-xl']" />
      </div>

      <div
        v-else-if="examples"
        :class="['rounded-xl p-6', 'bg-neutral-50 text-sm text-neutral-600 dark:bg-neutral-900 dark:text-neutral-300']"
      >
        {{ anyExample ? 'The review store holds no example of this word yet.' : 'The review store holds no word examples yet.' }}
        Build them with
        <code :class="['font-mono text-xs']">{{ BUILD_COMMAND }}</code>
        on the store this site reads, then reload this page.
      </div>
    </div>
  </section>
</template>
