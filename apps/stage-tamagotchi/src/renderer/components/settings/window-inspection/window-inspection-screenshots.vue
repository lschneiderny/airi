<script setup lang="ts">
import type { CaptureRequestState, CaptureSelection, CaptureWindow } from '../../../../shared/eventa'

import { Alert, Button, Checkbox } from '@proj-airi/ui'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import CapturePreviewTimer from '../../capture-preview/capture-preview-timer.vue'

import { captureFailures } from './notice'
import { windowRoles } from './window-roles'

const props = defineProps<{
  windows: CaptureWindow[]
  request: CaptureRequestState | null
  /** The number of the window that shows this. */
  thisWindow: number | null
}>()
const emit = defineEmits<{
  select: [selection: CaptureSelection]
  clear: []
  showReview: []
}>()

const { t } = useI18n()
const selectedCount = computed(() => props.windows.filter(({ selected }) => selected).length)

const status = computed(() => {
  if (props.request?.state === 'review')
    return t('tamagotchi.settings.devtools.pages.window-inspection.capture.state.waiting')
  if (selectedCount.value === 0)
    return t('tamagotchi.settings.devtools.pages.window-inspection.capture.state.none')
  return t('tamagotchi.settings.devtools.pages.window-inspection.capture.state.selected', { count: selectedCount.value }, selectedCount.value)
})
const failure = computed(() => props.request?.state === 'failed' ? captureFailures[props.request.reason] : null)

const visibilities: Record<CaptureWindow['visibility'], { textKey: string, selectedTextKey: string }> = {
  shown: {
    textKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.window',
    selectedTextKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.window-selected',
  },
  hidden: {
    textKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.window-hidden',
    selectedTextKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.window-selected-hidden',
  },
  minimized: {
    textKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.window-minimized',
    selectedTextKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.window-selected-minimized',
  },
}

const rows = computed(() => props.windows.map(({ id, role, page, visibility, selected }) => ({
  id,
  page,
  selected,
  // A window that hid after its selection can still be removed.
  disabled: !selected && visibility !== 'shown',
  role: t(windowRoles[role].labelKey),
  text: t(visibilities[visibility][selected ? 'selectedTextKey' : 'textKey'], { id }),
})))
</script>

<template>
  <div :class="['flex flex-col gap-2']" data-testid="window-inspection-screenshots">
    <div :class="['flex flex-col gap-1 px-2 pt-1', 'text-sm text-neutral-500 dark:text-neutral-400']">
      <div :class="['flex items-center justify-between gap-2', 'text-neutral-600 dark:text-neutral-300']">
        <h3 :class="['font-medium']">
          {{ t('tamagotchi.settings.devtools.pages.window-inspection.capture.title') }}
        </h3>
        <span aria-live="polite">
          {{ status }}
        </span>
      </div>
      <p>{{ t('tamagotchi.settings.devtools.pages.window-inspection.capture.description') }}</p>
    </div>

    <Alert
      v-if="request?.state === 'review'"
      :title="t('tamagotchi.settings.devtools.pages.window-inspection.capture.waiting.title', { role: t(windowRoles[request.role].labelKey), id: request.window })"
      live="polite"
    >
      <div :class="['flex flex-col gap-2']">
        <p>{{ t('tamagotchi.settings.devtools.pages.window-inspection.capture.waiting.text') }}</p>
        <CapturePreviewTimer :key="request.expiresAtMs" :expires-at-ms="request.expiresAtMs" />
      </div>
      <template #actions>
        <Button size="sm" @click="emit('showReview')">
          {{ t('tamagotchi.settings.devtools.pages.window-inspection.capture.waiting.show') }}
        </Button>
      </template>
    </Alert>
    <Alert v-else-if="failure" :tone="failure.tone" :title="t(failure.titleKey)" live="polite">
      {{ t(failure.textKey) }}
    </Alert>

    <ul :class="['max-h-96 flex flex-col gap-2 overflow-y-auto', 'rounded-lg']">
      <li v-for="row in rows" :key="row.id">
        <label
          :class="[
            'flex items-center justify-between gap-4 px-4 py-3',
            'rounded-lg',
            'text-sm',
            'bg-neutral-50 dark:bg-neutral-800',
            row.disabled ? 'cursor-not-allowed' : 'cursor-pointer hover:bg-neutral-100 dark:hover:bg-neutral-700',
          ]"
        >
          <span :class="['min-w-0 flex flex-col']">
            <span :class="['flex flex-wrap items-center gap-x-2']">
              {{ row.role }}
              <span
                v-if="row.id === thisWindow"
                :class="['rounded px-1.5 py-0.5', 'text-xs text-neutral-600 dark:text-neutral-300', 'bg-neutral-200/60 dark:bg-neutral-700/60']"
              >
                {{ t('tamagotchi.settings.devtools.pages.window-inspection.capture.this-window') }}
              </span>
            </span>
            <span :class="['text-neutral-500 dark:text-neutral-400']">{{ row.text }}</span>
          </span>
          <!-- Main decides, so the switch follows its state and not the press. -->
          <Checkbox
            :model-value="row.selected"
            :disabled="row.disabled"
            :aria-label="`${row.role}. ${row.text}`"
            :class="['shrink-0', 'ring-1 ring-inset ring-neutral-400/50 dark:ring-neutral-500/50']"
            @update:model-value="selected => emit('select', { window: row.id, page: row.page, selected })"
          />
        </label>
      </li>
    </ul>

    <div :class="['flex flex-wrap items-center gap-2 px-2', 'text-xs text-neutral-500 dark:text-neutral-400']">
      <p :class="['min-w-45 flex-1']">
        {{ t('tamagotchi.settings.devtools.pages.window-inspection.capture.cleared') }}
      </p>
      <Button v-if="selectedCount > 0" size="sm" @click="emit('clear')">
        {{ t('tamagotchi.settings.devtools.pages.window-inspection.capture.clear') }}
      </Button>
    </div>
  </div>
</template>
