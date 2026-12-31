<script setup lang="ts">
import { settingsLayoutElementsKey } from '@proj-airi/stage-layouts/composables/settings-layout-elements'
import { computed, provide } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'

import WindowTitleBar from './TitleBar.vue'

import { useInspectedSurface } from '../../bridges/window-layout'

const props = defineProps<{
  /** False in a window that hosts the fullscreen mode, because the mode frames settings pages itself. */
  enabled: boolean
}>()

const { t } = useI18n()
const route = useRoute()

// NOTICE:
// The settings pages render in the shared `settings` layout of `packages/stage-layouts`, not in `layouts/settings.vue`
// of this app. `vite-plugin-vue-layouts` lets the last directory in `layoutsDirs` win, and `layouts.config.ts` lists
// the shared directory last. The shared layout also serves stage-web, so the desktop title bar and the parts that a
// live inspection measures stay here.
// Removal condition: this app owns its settings layout.
// Some settings pages draw their whole page in the `plain` layout, for example the character card detail and editor.
// They still open in the settings window, so every route under `/settings` gets the title bar too.
const framed = computed(() => props.enabled && (route.meta.layout === 'settings' || route.path.startsWith('/settings/')))

provide(settingsLayoutElementsKey, (elements) => {
  // The fullscreen mode gives its settings pages a route of their own, so this reads the one of the layout.
  const shown = useRoute()
  // The other settings pages and the devtools pages share the layout, and a live inspection measures only Developers.
  useInspectedSurface('developers', () => {
    if (shown.path !== '/settings/system/developer')
      return null
    const { scrollArea, header } = elements()
    return { panel: scrollArea, toolbar: header }
  })
})
</script>

<template>
  <WindowTitleBar v-if="framed" :title="t('settings.title')" icon="i-solar:settings-bold" />
  <div :class="framed ? 'h-full pt-11' : 'contents'">
    <slot />
  </div>
</template>
