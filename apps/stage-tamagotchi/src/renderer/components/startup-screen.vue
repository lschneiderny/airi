<script setup lang="ts">
import { Alert, Button } from '@proj-airi/ui'

import { i18n } from '../modules/i18n'

/** The first content of every window. It shows before the app mounts, so it can use no store, router, or plugin. */
defineProps<{ failed: boolean }>()

const emit = defineEmits<{
  retry: []
  /** The pointer entered or left the failure message. */
  hover: [over: boolean]
}>()

// The app installs this i18n instance later. An unmounted app disposes an installed instance, so this only reads it.
const { t } = i18n.global
</script>

<template>
  <div :class="['h-full flex items-center justify-center p-4']">
    <!-- Most starts take less than the delay and show no message. -->
    <Alert
      v-if="!failed"
      key="preparing"
      loading
      live="polite"
      :title="t('tamagotchi.stage.startup-screen.preparing.title')"
      :class="['max-w-sm animate-fade-in animate-duration-200 animate-delay-400 animate-fill-both']"
    >
      {{ t('tamagotchi.stage.startup-screen.preparing.description') }}
    </Alert>
    <Alert
      v-else
      key="failed"
      tone="danger"
      live="assertive"
      :title="t('tamagotchi.stage.startup-screen.failed.title')"
      :class="['max-w-sm']"
      @pointerenter="emit('hover', true)"
      @pointerleave="emit('hover', false)"
    >
      {{ t('tamagotchi.stage.startup-screen.failed.description') }}
      <template #actions>
        <Button size="sm" @click="emit('retry')">
          {{ t('tamagotchi.stage.startup-screen.failed.retry') }}
        </Button>
      </template>
    </Alert>
  </div>
</template>
