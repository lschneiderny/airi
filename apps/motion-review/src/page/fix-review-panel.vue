<script setup lang="ts">
import type { Answer, Mark, Retraction, Side } from '@proj-airi/lab-tools/t2-3d/review/store'

import type { FixReviewView } from '../fix-review-view'
import type { TransportClock } from '../player/transport'
import type { NewFixReviewEntry } from './api'

import { errorMessageFrom } from '@moeru/std'
import { FAULT_GONE, SIDES } from '@proj-airi/lab-tools/t2-3d/review/store'
import { Alert, Button, GhostButton, ScrollableArea, SelectTab } from '@proj-airi/ui'
import { format } from 'date-fns'
import { computed, ref } from 'vue'

import MarksPanel from './marks-panel.vue'

import { answerOf, answerSummary, faultStatements, markSideNames, SIDE_NAMES } from './fix-review'

const props = defineProps<{
  view: FixReviewView
  /** The clock of the two recordings, once they play. */
  clock: TransportClock | undefined
  /** The motion time of the pose on the canvas, which is the time a mark takes. */
  shownSeconds: (() => number | undefined) | undefined
  /**
   * Appends the entry `make` builds to a fix review of the store, and resolves to false when `make` built none. The
   * parent holds the queue and the fix review as the store lists it, as it does for a scene.
   */
  save: (id: string, make: (view: FixReviewView) => NewFixReviewEntry | undefined) => Promise<boolean>
}>()

const GONE_NAMES = { yes: 'Yes', partly: 'Partly', no: 'No' } as const satisfies Record<Answer['gone'], string>
const goneOptions = FAULT_GONE.map(gone => ({ label: GONE_NAMES[gone], value: gone }))
const sideOptions = SIDES.map(side => ({ label: SIDE_NAMES[side], value: side }))
const worseOptions = [{ label: 'No', value: 'no' as const }, { label: 'Yes', value: 'yes' as const }]

/** The parent gives each fix review a panel of its own, so the fix review never changes under this one. */
const id = props.view.id

/** The answers before they are saved. An empty choice is a question not answered yet. */
const gone = ref<Answer['gone'] | ''>('')
const goneSide = ref<Side | ''>('')
// Marks made before a reload say that something got worse.
const worse = ref<'yes' | 'no' | ''>(props.view.marks.length ? 'yes' : '')
/** The side a new mark names. */
const markSide = ref<Side | ''>('')
const saving = ref(false)
const failure = ref<string>()

const statements = computed(() => faultStatements(props.view.fault))
const draft = computed(() => answerOf({
  gone: gone.value || undefined,
  goneSide: goneSide.value || undefined,
  worse: worse.value === '' ? undefined : worse.value === 'yes',
}, props.view.marks.length))
const summary = computed(() => answerSummary(props.view))
/** What the owner should know about the names of the sides, when there is something to know. */
const sidesNote = computed(() => {
  const { view } = props
  if (!view.sides)
    return 'One side plays the recording before the fix and the other the recording after it. The page names them once your answer is saved.'
  if (!view.answer)
    return 'You took your answer back. The sides stay named, and the next answer is saved as given with the names shown.'
  return view.blind ? undefined : 'You gave this answer with the names of the sides shown.'
})

/** Appends one entry, and says so on the page when the store did not take it. */
async function append(make: (view: FixReviewView) => NewFixReviewEntry | undefined): Promise<boolean> {
  failure.value = undefined
  saving.value = true
  try {
    return await props.save(id, make)
  }
  catch (error) {
    failure.value = errorMessageFrom(error) ?? 'The entry could not be appended'
    return false
  }
  finally {
    saving.value = false
  }
}

/** Passes on what the marks panel builds. It gives every new mark the chosen side, and a mark without one is not sent. */
function saveMark(make: (listed: FixReviewView) => Omit<Mark & { side?: Side }, 'at'> | Omit<Retraction, 'at'> | undefined): Promise<boolean> {
  return props.save(id, (view) => {
    const entry = make(view)
    if (!entry || entry.kind === 'retraction')
      return entry
    return entry.side ? { ...entry, side: entry.side } : undefined
  })
}

/** Saves the answer. The server's reply names the sides, so they show only once the store holds the answer. */
function saveAnswer() {
  if ('answer' in draft.value) {
    const { answer } = draft.value
    void append(view => view.answer ? undefined : answer)
  }
}

/** Takes the answer back. The questions return empty, and the sides stay named. */
async function takeBack() {
  if (await append(view => view.answer ? { kind: 'answer-retraction' } : undefined)) {
    gone.value = ''
    goneSide.value = ''
    worse.value = props.view.marks.length ? 'yes' : ''
  }
}
</script>

<template>
  <aside :class="['min-h-0 flex flex-col gap-3']" aria-label="Fix review">
    <ScrollableArea :class="['min-h-0 flex-1']">
      <div :class="['flex flex-col gap-4 pr-2']">
        <section :class="['flex flex-col gap-1.5 rounded-xl p-3', 'bg-neutral-50 dark:bg-neutral-900']">
          <h2 :class="['text-xs text-neutral-500 dark:text-neutral-400']">
            The fault this fix answers
          </h2>
          <p v-for="statement in statements" :key="statement" :class="['text-sm font-medium']">
            {{ statement }}
          </p>
          <p :class="[statements.length ? 'text-xs text-neutral-500 dark:text-neutral-400' : 'text-sm font-medium']">
            Issue {{ view.fault.issue.number }}: {{ view.fault.issue.title }}
          </p>
          <p v-if="sidesNote" :class="['text-xs text-neutral-500 dark:text-neutral-400']">
            {{ sidesNote }}
          </p>
        </section>

        <template v-if="!view.answer">
          <section :class="['flex flex-col gap-2']">
            <h2 :class="['text-sm font-medium']">
              Is the fault gone?
            </h2>
            <SelectTab v-model="gone" :options="goneOptions" size="sm" tab-space="compact" aria-label="Is the fault gone?" />
            <template v-if="gone === 'yes' || gone === 'partly'">
              <p :class="['text-xs text-neutral-500 dark:text-neutral-400']">
                On which side is it {{ gone === 'yes' ? 'gone' : 'partly gone' }}?
              </p>
              <SelectTab v-model="goneSide" :options="sideOptions" size="sm" tab-space="compact" aria-label="The side on which the fault is gone" />
            </template>
          </section>

          <section :class="['flex flex-col gap-2']">
            <h2 :class="['text-sm font-medium']">
              Did anything get worse?
            </h2>
            <SelectTab v-model="worse" :options="worseOptions" size="sm" tab-space="compact" aria-label="Did anything get worse?" />
            <template v-if="worse === 'yes' || view.marks.length">
              <p :class="['text-xs text-neutral-500 dark:text-neutral-400']">
                On which side does it look worse? Choose the side, then mark the part.
              </p>
              <SelectTab v-model="markSide" :options="sideOptions" size="sm" tab-space="compact" aria-label="The side where it looks worse" />
              <MarksPanel
                :item-id="id"
                :marks="view.marks"
                :taken-back="view.takenBack"
                :clock="clock"
                :shown-seconds="shownSeconds"
                :save="saveMark"
                :sides="{ names: markSideNames(view), chosen: markSide || undefined }"
              />
            </template>
          </section>
        </template>

        <template v-else>
          <section :class="['flex flex-col gap-2']">
            <h2 :class="['text-sm font-medium']">
              Your answer
            </h2>
            <p v-for="line in summary" :key="line" :class="['text-sm']">
              {{ line }}
            </p>
            <p :class="['text-xs text-neutral-500 dark:text-neutral-400']">
              Saved {{ format(view.answer.at, 'd MMM yyyy, HH:mm') }}.
            </p>
          </section>

          <MarksPanel
            v-if="view.marks.length"
            :item-id="id"
            :marks="view.marks"
            :taken-back="view.takenBack"
            :clock="clock"
            :shown-seconds="shownSeconds"
            :save="saveMark"
            :sides="{ names: markSideNames(view), chosen: undefined }"
            readonly
          />

          <GhostButton size="sm" icon="i-solar:undo-left-round-linear" :class="['self-start']" :loading="saving" @click="takeBack">
            Take back the answer
          </GhostButton>
        </template>
      </div>
    </ScrollableArea>

    <!-- Below the scrolling part, so a long list of marks never pushes the button off the page. -->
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
    <section v-if="!view.answer" :class="['flex flex-col gap-2']">
      <Button
        color="primary"
        variant="primary"
        icon="i-solar:check-circle-bold"
        :disabled="'missing' in draft"
        :loading="saving"
        @click="saveAnswer"
      >
        Save the answer
      </Button>
      <p :class="['min-h-4 text-xs text-neutral-500 dark:text-neutral-400']" aria-live="polite">
        {{ 'missing' in draft ? draft.missing : '' }}
      </p>
    </section>
  </aside>
</template>
