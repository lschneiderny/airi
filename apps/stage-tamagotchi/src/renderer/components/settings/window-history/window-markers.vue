<script setup lang="ts">
import type { WindowHistoryState, WindowMarkerList } from '../../../../shared/eventa'

import { Bar } from '@proj-airi/stage-ui/components'
import { Alert, Button, CopyableLabel, GhostButton, Skeleton } from '@proj-airi/ui'
import { intlFormat } from 'date-fns'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import { windowMarkerResult } from './notice'
import { useWindowMarkers } from './use-window-markers'

const props = defineProps<{ state: WindowHistoryState | undefined }>()
const emit = defineEmits<{ mark: [], report: [marker: WindowMarkerList['markers'][number]] }>()

const { t, locale } = useI18n()
const { list, failed, load } = useWindowMarkers(() => props.state)

const result = computed(() => windowMarkerResult(props.state?.marker))
const time = (at: string) => intlFormat(at, { dateStyle: 'short', timeStyle: 'medium' }, { locale: locale.value })

const sources: Record<'tray' | 'developers', { labelKey: string }> = {
  tray: { labelKey: 'tamagotchi.settings.devtools.pages.window-history.marker.source.tray' },
  developers: { labelKey: 'tamagotchi.settings.devtools.pages.window-history.marker.source.developers' },
}
</script>

<template>
  <div :class="['flex flex-col gap-2']" data-testid="window-markers">
    <Bar
      text="tamagotchi.settings.devtools.pages.window-history.marker.title"
      description="tamagotchi.settings.devtools.pages.window-history.marker.description"
    >
      <Button
        color="neutral"
        variant="secondary"
        :class="['ml-4 shrink-0']"
        :disabled="state === undefined"
        @click="emit('mark')"
      >
        {{ t('tamagotchi.settings.devtools.pages.window-history.marker.button') }}
      </Button>
    </Bar>
    <Alert
      v-if="result && state?.marker"
      :tone="state.marker.state === 'failed' ? 'danger' : state.marker.state === 'saved' ? 'success' : 'info'"
      :loading="state.marker.state === 'saving'"
      live="polite"
    >
      {{ t(result.textKey, { time: time(state.marker.at) }) }}
    </Alert>

    <div :class="['px-4', 'text-sm']">
      <h3 :class="['mb-1', 'text-neutral-600 dark:text-neutral-300']">
        {{ t('tamagotchi.settings.devtools.pages.window-history.marker.list.title') }}
      </h3>
      <Alert v-if="failed || list?.incomplete" tone="warning">
        {{ failed
          ? t('tamagotchi.settings.devtools.pages.window-history.marker.list.failed')
          : t('tamagotchi.settings.devtools.pages.window-history.marker.list.incomplete') }}
        <template #actions>
          <Button size="sm" color="neutral" variant="secondary" @click="load()">
            {{ t('tamagotchi.settings.devtools.pages.window-history.action.try-again') }}
          </Button>
        </template>
      </Alert>
      <Skeleton v-else-if="!list" :class="['h-6 w-full', 'rounded-lg']" />
      <p v-else-if="!list.total" :class="['text-xs text-neutral-500 dark:text-neutral-400']">
        {{ t('tamagotchi.settings.devtools.pages.window-history.marker.list.empty') }}
      </p>
      <template v-if="list?.total">
        <ul :class="['max-h-48 overflow-y-auto', 'flex flex-col gap-1']">
          <li
            v-for="marker in list.markers"
            :key="marker.id"
            :class="['flex flex-wrap items-center justify-between gap-x-4', 'min-h-6']"
          >
            <span>
              <time :datetime="marker.at">{{ time(marker.at) }}</time>
              <span :class="['ml-2', 'text-xs text-neutral-500 dark:text-neutral-400']">{{ t(sources[marker.source].labelKey) }}</span>
            </span>
            <span :class="['flex items-center gap-2']">
              <CopyableLabel :value="marker.id" :class="['font-mono text-xs', 'text-neutral-500 dark:text-neutral-400']" />
              <GhostButton
                size="sm"
                :aria-label="t('tamagotchi.settings.devtools.pages.window-history.report.for-marker-label', { time: time(marker.at) })"
                @click="emit('report', marker)"
              >
                {{ t('tamagotchi.settings.devtools.pages.window-history.report.for-marker') }}
              </GhostButton>
            </span>
          </li>
        </ul>
        <p v-if="list.total > list.markers.length" :class="['mt-1', 'text-xs text-neutral-500 dark:text-neutral-400']">
          {{ t('tamagotchi.settings.devtools.pages.window-history.marker.list.more', { shown: list.markers.length, total: list.total }) }}
        </p>
      </template>
    </div>
  </div>
</template>
