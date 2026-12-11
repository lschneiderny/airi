<script setup lang="ts">
import type { Rating, Scene, StoredScene } from '@proj-airi/lab-tools/t2-3d/review/store'

import type { TransportClock } from '../player/transport'
import type { NewReviewEntry } from './api'

import { errorMessageFrom } from '@moeru/std'
import { RATINGS } from '@proj-airi/lab-tools/t2-3d/review/store'
import { Alert, SelectTab } from '@proj-airi/ui'
import { format } from 'date-fns'
import { computed, ref } from 'vue'

import MarksPanel from './marks-panel.vue'

import { RATING_NAMES } from './review-names'

const props = defineProps<{
  stored: StoredScene
  /** The rating that stands for the scene's scenario and rig. It may have been given on another recording. */
  standing: { rating: Rating, given: Scene } | undefined
  /** The scene's clock, once the scene plays. */
  clock: TransportClock | undefined
  /** The motion time of the pose on the canvas, which is the time a mark takes. */
  shownSeconds: (() => number | undefined) | undefined
  /**
   * Appends the entry `make` builds to a scene of the store, and resolves to false when `make` built none. The parent
   * holds the queue and the scene as the store lists it, so entries that wait when the owner opens another scene are
   * still built from the scene as it is at their turn, and not from what this panel last saw.
   */
  save: (sceneId: string, make: (stored: StoredScene) => NewReviewEntry | undefined) => Promise<boolean>
}>()

const ratingOptions = RATINGS.map(rating => ({ label: RATING_NAMES[rating], value: rating }))
const dateTime = (at: string) => format(at, 'd MMM yyyy, HH:mm')
/** The parent gives each scene a panel of its own, so the scene never changes under this one. */
const sceneId = props.stored.scene.id
const failure = ref<string>()

/**
 * The standing rating when it was given on this recording. A rating that stands from another recording is named in
 * the line under the control and leaves the control empty, so any choice, the same one too, rates this recording.
 */
const givenHere = computed(() => props.standing?.given.id === sceneId ? props.standing.rating : undefined)
const ratingNote = computed(() => {
  const { standing } = props
  if (!standing)
    return 'Not rated yet.'
  if (givenHere.value)
    return `Rated ${dateTime(standing.rating.at)}.`
  return `"${RATING_NAMES[standing.rating.rating]}" stands, given on the recording of ${standing.given.recording.commit?.slice(0, 9) ?? 'no commit'} on ${dateTime(standing.rating.at)}.`
})

async function rate(rating: Rating['rating'] | '') {
  if (!rating)
    return
  failure.value = undefined
  try {
    await props.save(sceneId, () => ({ kind: 'rating', rating, commit: props.stored.scene.recording.commit }))
  }
  catch (error) {
    failure.value = errorMessageFrom(error) ?? 'The rating could not be appended'
  }
}
</script>

<template>
  <aside :class="['min-h-0 flex flex-col gap-3']" aria-label="Marks and rating">
    <MarksPanel
      :item-id="sceneId"
      :marks="stored.marks"
      :taken-back="stored.takenBack"
      :clock="clock"
      :shown-seconds="shownSeconds"
      :save="make => save(sceneId, make)"
      :class="['flex-1']"
    />

    <section :class="['flex flex-col gap-2']">
      <h2 :class="['text-sm font-medium']">
        Rating
      </h2>
      <SelectTab
        :model-value="givenHere?.rating ?? ''"
        :options="ratingOptions"
        size="sm"
        tab-space="compact"
        aria-label="Rating"
        @update:model-value="rate"
      />
      <p :class="['min-h-8 text-xs text-neutral-500 dark:text-neutral-400']">
        {{ ratingNote }}
      </p>
      <Alert
        v-if="failure"
        tone="danger"
        title="Not saved"
        live="assertive"
        dismissible
        @dismiss="failure = undefined"
      >
        {{ failure }}
      </Alert>
    </section>
  </aside>
</template>
