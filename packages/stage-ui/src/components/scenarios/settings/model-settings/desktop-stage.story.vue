<script setup lang="ts">
import type { DesktopStageState } from './desktop-stage'

import { desktopStageNeedsRelaunch } from './desktop-stage'

const examples = [
  { title: 'Ineligible Linux, or a model that is not Live2D or MMD', running: 'window', next: 'window' },
  { title: 'Desktop stage ready after relaunch', running: 'window', next: 'desktop' },
  { title: 'Classic window after the setting is turned off', running: 'desktop', next: 'window' },
] as const satisfies readonly (Pick<DesktopStageState, 'running' | 'next'> & { title: string })[]
</script>

<template>
  <Story title="Desktop stage launch policy" group="settings">
    <Variant v-for="example in examples" :id="example.title" :key="example.title" :title="example.title">
      <dl>
        <dt>Running host</dt><dd>{{ example.running }}</dd>
        <dt>Next host</dt><dd>{{ example.next }}</dd>
        <dt>Relaunch needed</dt><dd>{{ desktopStageNeedsRelaunch(example) }}</dd>
      </dl>
    </Variant>
  </Story>
</template>
