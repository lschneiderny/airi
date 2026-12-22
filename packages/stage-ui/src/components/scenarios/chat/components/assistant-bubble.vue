<script setup lang="ts">
import { toRef, useTemplateRef } from 'vue'

import { useBubbleGrowth } from '../composables/use-bubble-growth'

/**
 * One bubble of a reply. A reply with breaks draws several, and each one grows on its own.
 */
const props = defineProps<{
  /** Its content still arrives. The edges of the bubble then follow the content and reveal it. */
  growing: boolean
  /** Opens from its start corner when it mounts while it grows. Otherwise it shows whole. */
  opensEmpty: boolean
  /** The background of the bubble. */
  surfaceClasses: string
  /** The space around the content. */
  spacingClasses: string
}>()

useBubbleGrowth({
  bubble: useTemplateRef<HTMLElement>('bubble'),
  content: useTemplateRef<HTMLElement>('bubble-content'),
  growing: toRef(() => props.growing),
  opensEmpty: () => props.opensEmpty,
})
</script>

<template>
  <div
    ref="bubble"
    data-chat-bubble
    :class="[
      'chat-message-item-container',
      'rounded-xl <sm:h-fit',
      'shadow-sm shadow-primary-200/50 dark:shadow-none',
      surfaceClasses,
    ]"
  >
    <!-- The content takes the width that the row allows, whatever width the bubble has while its edge moves. -->
    <div ref="bubble-content" :class="['w-max max-w-[100cqw] min-w-20 flex flex-col gap-2', spacingClasses]">
      <slot />
    </div>
  </div>
</template>
