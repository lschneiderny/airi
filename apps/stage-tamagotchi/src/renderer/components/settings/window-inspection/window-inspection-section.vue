<script setup lang="ts">
import { Alert, Badge, Button } from '@proj-airi/ui'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import WindowInspectionCountdown from './window-inspection-countdown.vue'
import WindowInspectionScreenshots from './window-inspection-screenshots.vue'

import { windowInspectionNotice } from './notice'
import { useWindowInspection } from './use-window-inspection'

const { t } = useI18n()
const { state, refusal, unreachable, run, select, clearSelection, showReview } = useWindowInspection()

const expiresAtMs = computed(() => state.value?.expiresAtMs ?? null)
const notice = computed(() => windowInspectionNotice({ state: state.value, refusal: refusal.value, unreachable: unreachable.value }))
const label = computed(() => {
  if (!state.value)
    return { labelKey: 'tamagotchi.settings.devtools.pages.window-inspection.state.unknown' }
  return expiresAtMs.value === null
    ? { labelKey: 'tamagotchi.settings.devtools.pages.window-inspection.state.off' }
    : { labelKey: 'tamagotchi.settings.devtools.pages.window-inspection.state.on' }
})
</script>

<template>
  <section
    :class="['mb-2 p-2', 'rounded-2xl', 'bg-neutral-100/60 dark:bg-neutral-800/40']"
    data-testid="window-inspection-section"
  >
    <div :class="['mb-2 px-2', 'flex items-center justify-between gap-2', 'text-sm text-neutral-600 dark:text-neutral-300']">
      <h2 :class="['font-medium']">
        {{ t('tamagotchi.settings.devtools.pages.window-inspection.title') }}
      </h2>
      <span role="status" :class="['flex items-center gap-1.5']">
        <Badge v-if="expiresAtMs !== null" dot />
        {{ t(label.labelKey) }}
      </span>
    </div>

    <div :class="['flex flex-col gap-2']">
      <!-- A `Bar` is the label of its first button, and a press beside the button must not open the access. -->
      <div :class="['flex flex-col gap-3 px-4 py-3', 'rounded-lg', 'text-sm', 'bg-neutral-50 dark:bg-neutral-800']">
        <div :class="['flex flex-col gap-1', 'text-neutral-500 dark:text-neutral-400']">
          <p>{{ t('tamagotchi.settings.devtools.pages.window-inspection.description') }}</p>
          <p>{{ t('tamagotchi.settings.devtools.pages.window-inspection.trust') }}</p>
        </div>
        <div :class="['flex flex-wrap items-center gap-2']">
          <Button v-if="expiresAtMs === null" :disabled="state === undefined" @click="run('start')">
            {{ t('tamagotchi.settings.devtools.pages.window-inspection.action.start') }}
          </Button>
          <template v-else>
            <WindowInspectionCountdown :expires-at-ms="expiresAtMs" :class="['mr-auto']" />
            <Button @click="run('renew')">
              {{ t('tamagotchi.settings.devtools.pages.window-inspection.action.renew') }}
            </Button>
            <Button @click="run('stop')">
              {{ t('tamagotchi.settings.devtools.pages.window-inspection.action.stop') }}
            </Button>
          </template>
        </div>
      </div>
      <Alert v-if="notice" :tone="notice.tone" :title="t(notice.titleKey)" live="polite">
        {{ t(notice.textKey) }}
        <template v-if="notice.unreachable" #actions>
          <Button v-if="expiresAtMs === null" size="sm" @click="run('stop')">
            {{ t('tamagotchi.settings.devtools.pages.window-inspection.action.stop') }}
          </Button>
          <Button size="sm" @click="run('reload')">
            {{ t('tamagotchi.settings.devtools.pages.window-inspection.action.try-again') }}
          </Button>
        </template>
      </Alert>
      <Alert v-if="state?.lockDetection === 'unavailable'" tone="warning">
        {{ t('tamagotchi.settings.devtools.pages.window-inspection.no-lock-detection') }}
      </Alert>
      <WindowInspectionScreenshots
        v-if="state && expiresAtMs !== null"
        :windows="state.captureWindows"
        :request="state.captureRequest"
        :this-window="state.thisWindow"
        @select="select"
        @clear="clearSelection()"
        @show-review="showReview()"
      />
    </div>
  </section>
</template>
