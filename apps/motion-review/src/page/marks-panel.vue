<script setup lang="ts">
import type { Mark, Retraction, Side } from '@proj-airi/lab-tools/t2-3d/review/store'

import type { BodyPart } from '../body-parts'
import type { TransportClock } from '../player/transport'

import { errorMessageFrom } from '@moeru/std'
import { MARK_WORDS } from '@proj-airi/lab-tools/t2-3d/review/store'
import { Alert, Button, GhostButton, Input, ScrollableArea } from '@proj-airi/ui'
import { useEventListener, useSessionStorage } from '@vueuse/core'
import { format } from 'date-fns'
import { computed, ref, useTemplateRef } from 'vue'

import { BODY_PART_NAMES } from '../body-parts'
import { formatSeconds } from './format'
import { allRows, nextOrder, reviewSessions, sameMark } from './marking'
import { WORD_NAMES } from './review-names'
import { shortcutKey } from './shortcut'

const props = defineProps<{
  /** The scene or the fix review the marks belong to. It names the tab's review session. */
  itemId: string
  /** The item's marks as the store lists them, and the ones taken back. */
  marks: readonly PanelMark[]
  takenBack: readonly PanelMark[]
  /** The item's clock, once it plays. */
  clock: TransportClock | undefined
  /** The motion time of the pose on the canvas, which is the time a mark takes. */
  shownSeconds: (() => number | undefined) | undefined
  /**
   * Appends the entry `make` builds to the item, and resolves to false when `make` built none. `make` gets the marks as
   * the store lists them when the entry's turn comes, which may be later than what this panel last saw.
   */
  save: (make: MakeEntry) => Promise<boolean>
  /**
   * Set for a fix review, whose marks each name a side. `names` is what a row calls each side, and `chosen` the side
   * a new mark names; no mark can be made until one is chosen. The marks of every session are then one list.
   */
  sides?: { names: Readonly<Record<Side, string>>, chosen: Side | undefined }
  /** True when the marks can be read and no longer changed. */
  readonly?: boolean
}>()

/** A scene's mark, or a fix review's, which also names a side. */
type PanelMark = Mark & { side?: Side }
type MarkKey = Pick<Mark, 'session' | 'order'>
/** The item's marks as the store lists them. */
interface ListedMarks {
  marks: readonly PanelMark[]
  takenBack: readonly PanelMark[]
}
/** Builds a mark or a retraction from the marks as the store lists them at its turn, or nothing when none is left to append. */
type MakeEntry = (listed: ListedMarks) => Omit<PanelMark, 'at'> | Omit<Retraction, 'at'> | undefined

/**
 * The parts laid out as a body that faces the viewer, on a grid of six columns. The character's right side is on the
 * left, as it is on the stage before the view is turned.
 */
const BODY_LAYOUT: readonly { id: BodyPart, cell: string }[] = [
  { id: 'head', cell: 'col-span-2 col-start-3' },
  { id: 'neck-shoulders', cell: 'col-span-4 col-start-2' },
  { id: 'right-arm', cell: 'col-span-2' },
  { id: 'trunk', cell: 'col-span-2' },
  { id: 'left-arm', cell: 'col-span-2' },
  { id: 'right-hand', cell: 'col-span-2' },
  { id: 'hips', cell: 'col-span-2' },
  { id: 'left-hand', cell: 'col-span-2' },
  { id: 'right-leg', cell: 'col-span-3' },
  { id: 'left-leg', cell: 'col-span-3' },
  { id: 'feet', cell: 'col-span-4 col-start-2' },
]

const dateTime = (at: string) => format(at, 'd MMM yyyy, HH:mm')
/** The parent gives each item a panel of its own, so the item never changes under this one. */
const itemId = props.itemId

/**
 * This tab's review session of the scene, named by the time it started, and empty until a mark is made. A reload keeps
 * it, so one sitting stays one list. Another tab starts another session.
 */
const session = useSessionStorage(`motion-review/session/${itemId}`, '')
/** The moment the owner marked with the key, until a click on a part makes it a mark. */
const pendingTime = ref<number>()
/** The mark whose word and note are shown. */
const open = ref<MarkKey>()
const noteDraft = ref('')
const failure = ref<string>()

const sessions = computed(() => reviewSessions(props.marks, props.takenBack))
const current = computed(() => sessions.value.find(known => known.session === session.value))
/**
 * A scene's marks by review: this review first, with or without marks, then the earlier ones, the latest first. A fix
 * review's marks are one list.
 */
const groups = computed(() => props.sides
  ? [{ key: 'all', title: 'Marked as worse', rows: allRows(sessions.value), continues: undefined }]
  : [
      { key: 'current', title: 'This review', rows: current.value?.rows ?? [], continues: undefined },
      ...sessions.value.filter(known => known !== current.value).map((known, index) => ({
        key: known.session,
        title: `Review of ${dateTime(known.session)}`,
        rows: known.rows,
        // Only the scene's latest review can be taken up again, and only before this one has a mark: the latest
        // session is the scene's worst-first list.
        continues: !current.value && index === 0 ? known.session : undefined,
      })),
    ])
/** False while a new mark would lack what it needs: a clock to take its time from, and in a fix review its side. */
const canMark = computed(() => props.clock !== undefined && (!props.sides || props.sides.chosen !== undefined))

function summary(mark: PanelMark) {
  return [
    ...props.sides && mark.side ? [props.sides.names[mark.side]] : [],
    BODY_PART_NAMES[mark.part],
    ...mark.word ? [WORD_NAMES[mark.word]] : [],
  ].join(' · ')
}
const isOpen = (mark: MarkKey) => open.value !== undefined && sameMark(open.value, mark)
const listed = (key: MarkKey, from: ListedMarks = props) => from.marks.find(mark => sameMark(mark, key))

/**
 * Appends one entry and returns whether the store took it. `make` is called when the entry's turn comes, so an entry
 * built from a mark is built from the mark as the store lists it then: a word chosen while a note is being saved keeps
 * the note.
 */
async function append(make: MakeEntry): Promise<boolean> {
  failure.value = undefined
  try {
    return await props.save(make)
  }
  catch (error) {
    failure.value = errorMessageFrom(error) ?? 'The entry could not be appended'
    return false
  }
}

function openMark(mark: MarkKey) {
  open.value = { session: mark.session, order: mark.order }
  noteDraft.value = listed(mark)?.note ?? ''
}

function toggle(mark: MarkKey) {
  if (isOpen(mark))
    open.value = undefined
  else
    openMark(mark)
}

/**
 * The motion time of what the owner sees. The clock is ahead of the canvas while a pose is worked out, so the clock's
 * time counts only until the first pose is drawn.
 */
const seenSeconds = (clock: TransportClock) => props.shownSeconds?.() ?? clock.timeSeconds

/** Keeps the time on the canvas as the moment of the next mark. Playback goes on. */
function startMark() {
  if (props.clock && canMark.value)
    pendingTime.value = seenSeconds(props.clock)
}

/** Makes a mark on `part` at the moment the key marked, or at the time on the canvas when no key was pressed first. */
async function markPart(part: BodyPart) {
  if (!props.clock || !canMark.value)
    return
  const side = props.sides?.chosen
  const time = pendingTime.value ?? seenSeconds(props.clock)
  // The session is named now and not when the save's turn comes: by then the owner may have opened another scene, and
  // the name would no longer reach the tab's storage.
  session.value ||= new Date().toISOString()
  const name = session.value
  let made: MarkKey | undefined
  const saved = await append((stored) => {
    const marked = reviewSessions(stored.marks, stored.takenBack).find(known => known.session === name)
    made = { session: name, order: nextOrder(marked) }
    return { kind: 'mark', ...made, time, part, word: null, note: null, ...side ? { side } : {} }
  })
  if (!saved || !made)
    return
  // After a failed append the moment stays marked, so a second click on the part tries again.
  if (pendingTime.value === time)
    pendingTime.value = undefined
  openMark(made)
}

/** Appends the mark again with `change`. The store lists the mark as last appended, and the server dates it anew. */
function revise(key: MarkKey, change: Partial<Pick<Mark, 'word' | 'note'>>) {
  return append((stored) => {
    const mark = listed(key, stored)
    return mark && { ...mark, ...change }
  })
}

function saveNote(key: MarkKey) {
  const note = noteDraft.value.trim() || null
  if (note !== (listed(key)?.note ?? null))
    void revise(key, { note })
}

/** Leaves the note field. Enter keeps what was typed, and leaving the field saves it; Escape puts the saved note back. */
function leaveNote(event: KeyboardEvent, key: MarkKey, keep: boolean) {
  if (!keep)
    noteDraft.value = listed(key)?.note ?? ''
  if (event.target instanceof HTMLElement)
    event.target.blur()
}

/** Appends a retraction. The store keeps the mark as taken back, so the row stays, struck through. */
function takeBack(key: MarkKey) {
  return append(stored => listed(key, stored) && { kind: 'retraction', session: key.session, order: key.order })
}

/** Appends the mark again as it was when it was taken back, unless another page has put it back since. */
function putBack(key: MarkKey) {
  return append(stored => stored.takenBack.find(mark => sameMark(mark, key)))
}

/** Moves the clock to a mark's time. A loop that does not hold the time is cleared, or the clock would stay inside it. */
function goTo(clock: TransportClock, time: number) {
  if (clock.loop && (time < clock.loop.from || time >= clock.loop.to))
    clock.clearLoop()
  clock.seek(time)
}

const root = useTemplateRef('root')

useEventListener(window, 'keydown', (event: KeyboardEvent) => {
  const key = shortcutKey(event, root.value)
  if (props.readonly)
    return
  if (key === 'm' && canMark.value && !event.repeat) {
    event.preventDefault()
    startMark()
  }
  else if (key === 'Escape' && pendingTime.value !== undefined) {
    pendingTime.value = undefined
  }
})
</script>

<template>
  <div ref="root" :class="['min-h-0 flex flex-col gap-3']">
    <section v-if="!readonly" :class="['flex flex-col gap-2']">
      <div :class="['min-h-9 flex items-center gap-2']">
        <Button
          size="sm"
          color="primary"
          variant="primary"
          icon="i-solar:flag-bold"
          :disabled="!canMark"
          @click="startMark"
        >
          Mark
        </Button>
        <p :class="['min-w-0 flex-1 text-xs text-neutral-500 dark:text-neutral-400']" aria-live="polite">
          <template v-if="sides && sides.chosen === undefined">
            Choose the side first.
          </template>
          <template v-else-if="pendingTime === undefined">
            Press <kbd :class="['font-mono']">M</kbd> when something looks wrong, then click the part.
          </template>
          <template v-else>
            Marked {{ formatSeconds(pendingTime) }}. Click the part.
          </template>
        </p>
        <GhostButton v-if="pendingTime !== undefined" size="sm" @click="pendingTime = undefined">
          Cancel
        </GhostButton>
      </div>
      <div :class="['grid grid-cols-6 gap-1.5']" role="group" aria-label="Body part">
        <Button
          v-for="cell in BODY_LAYOUT"
          :key="cell.id"
          size="sm"
          :color="pendingTime === undefined ? 'neutral' : 'primary'"
          :class="[cell.cell, 'px-1!']"
          :disabled="!canMark"
          @click="markPart(cell.id)"
        >
          {{ BODY_PART_NAMES[cell.id] }}
        </Button>
      </div>
      <p :class="['text-xs text-neutral-500 dark:text-neutral-400']">
        Left and right are the character's own.
      </p>
    </section>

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

    <ScrollableArea :class="['min-h-40 flex-1']">
      <div :class="['flex flex-col gap-2 pr-2']">
        <template v-for="group in groups" :key="group.key">
          <div :class="['min-h-7 flex items-center gap-2']">
            <h2 :class="['min-w-0 flex-1 truncate text-sm font-medium']">
              {{ group.title }}
            </h2>
            <GhostButton v-if="group.key === 'current' && group.rows.length" size="sm" @click="session = ''">
              Start a new review
            </GhostButton>
            <GhostButton v-if="group.continues" size="sm" @click="session = group.continues">
              Continue
            </GhostButton>
          </div>
          <p
            v-if="!group.rows.length"
            :class="[
              'rounded-xl p-3',
              'bg-neutral-50 text-xs text-neutral-600 dark:bg-neutral-900 dark:text-neutral-300',
            ]"
          >
            {{ sides ? 'No marks yet.' : 'No marks yet. Mark the worst thing first.' }}
          </p>
          <ol v-else :class="['flex flex-col gap-1.5']">
            <li
              v-for="row in readonly ? group.rows.filter(row => row.place !== undefined) : group.rows"
              :key="`${row.mark.session}/${row.mark.order}`"
              :class="['rounded-xl p-1.5', 'bg-neutral-50 dark:bg-neutral-900']"
            >
              <div :class="['flex items-center gap-1']">
                <span :class="['w-5 shrink-0 text-center text-xs text-neutral-500 font-mono tabular-nums dark:text-neutral-400']">
                  {{ row.place }}
                </span>
                <GhostButton
                  size="sm"
                  :class="['shrink-0 font-mono tabular-nums']"
                  :disabled="!clock"
                  :aria-label="`Go to ${formatSeconds(row.mark.time)}`"
                  @click="clock && goTo(clock, row.mark.time)"
                >
                  {{ formatSeconds(row.mark.time) }}
                </GhostButton>
                <span v-if="readonly" :class="['min-w-0 flex-1 truncate px-2 text-xs']">
                  {{ summary(row.mark) }}
                </span>
                <template v-else-if="row.place === undefined">
                  <span :class="['min-w-0 flex-1 truncate px-2 text-xs text-neutral-500 line-through dark:text-neutral-400']">
                    {{ summary(row.mark) }}
                  </span>
                  <GhostButton size="sm" icon="i-solar:undo-left-round-linear" @click="putBack(row.mark)">
                    Put back
                  </GhostButton>
                </template>
                <GhostButton
                  v-else
                  size="sm"
                  :class="['min-w-0 flex-1 justify-start!']"
                  :aria-expanded="isOpen(row.mark)"
                  :aria-label="`Mark ${row.place}: ${summary(row.mark)}`"
                  @click="toggle(row.mark)"
                >
                  <span :class="['truncate']">{{ summary(row.mark) }}</span>
                </GhostButton>
              </div>
              <div v-if="!readonly && row.place !== undefined && isOpen(row.mark)" :class="['flex flex-col gap-2 pb-1 pl-6 pr-1 pt-1.5']">
                <div :class="['flex flex-wrap gap-1']" role="group" aria-label="How it looks wrong">
                  <Button
                    v-for="word in MARK_WORDS"
                    :key="word"
                    size="sm"
                    shape="rounded"
                    :color="row.mark.word === word ? 'primary' : 'neutral'"
                    :variant="row.mark.word === word ? 'primary' : 'secondary'"
                    :class="['px-2.5! py-1!']"
                    :aria-pressed="row.mark.word === word"
                    @click="revise(row.mark, { word: row.mark.word === word ? null : word })"
                  >
                    {{ WORD_NAMES[word] }}
                  </Button>
                </div>
                <Input
                  v-model="noteDraft"
                  variant="primary-dimmed"
                  placeholder="Add a note"
                  aria-label="Note"
                  @change="saveNote(row.mark)"
                  @keydown.enter="leaveNote($event, row.mark, true)"
                  @keydown.escape="leaveNote($event, row.mark, false)"
                />
                <GhostButton
                  size="sm"
                  icon="i-solar:trash-bin-minimalistic-linear"
                  :class="['self-end']"
                  @click="takeBack(row.mark)"
                >
                  Take back
                </GhostButton>
              </div>
              <p
                v-else-if="row.place !== undefined && row.mark.note"
                :class="['truncate pb-1 pl-8 pr-2 text-xs text-neutral-500 dark:text-neutral-400']"
              >
                {{ row.mark.note }}
              </p>
            </li>
          </ol>
        </template>
      </div>
    </ScrollableArea>
  </div>
</template>
