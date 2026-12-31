<script setup lang="ts">
import { formatClockDuration } from '@proj-airi/stage-ui/utils'
import { useNow } from '@vueuse/core'
import { millisecondsToSeconds } from 'date-fns'
import { millisecondsInSecond } from 'date-fns/constants'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

const props = defineProps<{ expiresAtMs: number }>()

const { t } = useI18n()
/** Main ends the review by its own clock. */
const now = useNow({ interval: millisecondsInSecond })

const remaining = computed(() => formatClockDuration(Math.max(0, millisecondsToSeconds(props.expiresAtMs - now.value.getTime()))))
/** One pass from now to the end. */
const drain = { animationDuration: `${Math.max(0, props.expiresAtMs - Date.now())}ms` }
</script>

<template>
  <div :class="['flex flex-col gap-1.5']">
    <p role="timer" :class="['text-xs tabular-nums', 'text-neutral-500 dark:text-neutral-400']">
      {{ t('tamagotchi.settings.devtools.pages.window-inspection.capture.review.timer', { remaining }) }}
    </p>
    <div aria-hidden="true" :class="['h-1 overflow-hidden motion-reduce:hidden', 'rounded-full', 'bg-neutral-200 dark:bg-neutral-800']">
      <div :class="['time-left h-full origin-left', 'rounded-full', 'bg-primary-400']" :style="drain" />
    </div>
  </div>
</template>

<style scoped>
.time-left {
  animation: time-left linear forwards;
}

@keyframes time-left {
  to {
    transform: scaleX(0);
  }
}
</style>
