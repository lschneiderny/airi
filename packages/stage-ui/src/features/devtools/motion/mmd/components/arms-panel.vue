<script setup lang="ts">
import { useMMDMotionDiagnostics } from '@proj-airi/stage-ui-mmd/stores'
import { storeToRefs } from 'pinia'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import ReadoutGrid from './readout-grid.vue'

import { Section } from '../../../../../components/layouts'

const { t } = useI18n()
const { snapshot } = storeToRefs(useMMDMotionDiagnostics())

const rows = computed(() => {
  const arms = snapshot.value.arms
  if (!arms)
    return []
  const unavailable = t('tamagotchi.settings.devtools.pages.mmd-motion.arms.unavailable')
  return [
    { id: 'weight', label: t('tamagotchi.settings.devtools.pages.mmd-motion.arms.rows.weight'), value: arms.weight.toFixed(2) },
    { id: 'owned-left-arm', label: t('tamagotchi.settings.devtools.pages.mmd-motion.arms.rows.owned-left-arm'), value: arms.owned.leftArm.toFixed(2) },
    { id: 'owned-right-arm', label: t('tamagotchi.settings.devtools.pages.mmd-motion.arms.rows.owned-right-arm'), value: arms.owned.rightArm.toFixed(2) },
    { id: 'owned-left-fingers', label: t('tamagotchi.settings.devtools.pages.mmd-motion.arms.rows.owned-left-fingers'), value: arms.owned.leftFingers.toFixed(2) },
    { id: 'owned-right-fingers', label: t('tamagotchi.settings.devtools.pages.mmd-motion.arms.rows.owned-right-fingers'), value: arms.owned.rightFingers.toFixed(2) },
    { id: 'penetration-left', label: t('tamagotchi.settings.devtools.pages.mmd-motion.arms.rows.penetration-left'), value: arms.penetration.left.toFixed(4) },
    { id: 'penetration-right', label: t('tamagotchi.settings.devtools.pages.mmd-motion.arms.rows.penetration-right'), value: arms.penetration.right.toFixed(4) },
    { id: 'cloth-contact-left', label: t('tamagotchi.settings.devtools.pages.mmd-motion.arms.rows.cloth-contact-left'), value: arms.clothContact?.left.toFixed(4) ?? unavailable },
    { id: 'cloth-contact-right', label: t('tamagotchi.settings.devtools.pages.mmd-motion.arms.rows.cloth-contact-right'), value: arms.clothContact?.right.toFixed(4) ?? unavailable },
    { id: 'hang', label: t('tamagotchi.settings.devtools.pages.mmd-motion.arms.rows.hang'), value: `${arms.hangDeg.toFixed(1)} deg` },
    { id: 'hand-below-hip', label: t('tamagotchi.settings.devtools.pages.mmd-motion.arms.rows.hand-below-hip'), value: arms.handBelowHip ? t('tamagotchi.settings.devtools.pages.mmd-motion.arms.yes') : t('tamagotchi.settings.devtools.pages.mmd-motion.arms.no') },
  ]
})
</script>

<template>
  <Section
    :title="t('tamagotchi.settings.devtools.pages.mmd-motion.arms.title')"
    icon="i-solar:hand-shake-bold-duotone"
    inner-class="gap-4"
  >
    <ReadoutGrid data-testid="mmd-arms" :rows="rows" :empty="t('tamagotchi.settings.devtools.pages.mmd-motion.arms.empty')" />
  </Section>
</template>
