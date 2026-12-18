<script setup lang="ts">
import type { TravelStatus } from '@proj-airi/motion-driver-humanoid/library'

import { Alert } from '@proj-airi/ui'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

/** Explains why the loaded model cannot walk, from the rig calibration both 3D renderers report. */
const props = defineProps<{
  travel: Extract<TravelStatus, { available: false }>
}>()

const { t } = useI18n()

const side = computed(() => 'side' in props.travel && props.travel.side === 'left'
  ? t('settings.natural.travel.sides.left')
  : t('settings.natural.travel.sides.right'))

const message = computed(() => {
  switch (props.travel.reason) {
    case 'missing-leg-bones':
      return t('settings.natural.travel.unavailable.missing-leg-bones', { bones: props.travel.bones.join(', ') })
    case 'collapsed-leg':
      return t('settings.natural.travel.unavailable.collapsed-leg', { side: side.value })
    case 'uneven-legs':
      return t('settings.natural.travel.unavailable.uneven-legs')
    case 'feet-off-floor':
      return t('settings.natural.travel.unavailable.feet-off-floor', { side: side.value })
    case 'leg-ik-missing':
      return t('settings.natural.travel.unavailable.leg-ik-missing')
  }
  return ''
})
</script>

<template>
  <Alert tone="warning" data-testid="travel-unavailable">
    {{ message }}
  </Alert>
</template>
