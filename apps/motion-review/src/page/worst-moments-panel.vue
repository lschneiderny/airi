<script setup lang="ts">
import type { WorstReading } from '../worst-moments'
import type { SideHeading } from './sides'

import { GhostButton } from '@proj-airi/ui'

import { formatValue, momentWindow, WORST_KIND_NAMES } from '../worst-moments'
import { formatSeconds as seconds } from './format'

defineProps<{
  sides: readonly SideHeading[]
  /** Each side's worst moments, or null for a side without a secondary report. */
  readings: readonly (WorstReading | null)[]
  hz: number
}>()

const emit = defineEmits<{
  /** Pause at run frame `frame` and loop over `loop`, run frames first and last inclusive. */
  go: [frame: number, loop: readonly [number, number]]
}>()

function go(reading: WorstReading, moment: { peak: number, from: number, to: number }) {
  const window = momentWindow(moment, reading)
  emit('go', window.peak, [window.from, window.to])
}
</script>

<template>
  <details :class="['rounded-lg p-3 text-xs', 'bg-neutral-50 dark:bg-neutral-900']" open>
    <summary :class="['cursor-pointer font-medium']">
      Worst moments of each run
    </summary>
    <p :class="['mt-1 text-neutral-500 dark:text-neutral-400']">
      Ranked from each side's secondary report, worst first within a kind. "Go" pauses at the worst frame and loops a
      second either side of it. Times are scored seconds after the warm-up.
    </p>
    <div :class="['mt-2 grid gap-3', 'md:grid-cols-2']">
      <section v-for="(side, index) in sides" :key="side.key" :class="['flex flex-col gap-1']">
        <h4 :class="['font-medium']">
          {{ side.title }}
        </h4>
        <p v-if="!readings[index]" :class="['text-neutral-500 dark:text-neutral-400']">
          No secondary report: this side's moments are not measured.
        </p>
        <template v-else>
          <p v-if="readings[index]!.status === 'incomplete'" :class="['text-amber-700 dark:text-amber-300']">
            Incomplete, passes nothing: {{ readings[index]!.missing.join('; ') }}
          </p>
          <p v-if="readings[index]!.injectedFaults.length" :class="['text-amber-700 dark:text-amber-300']">
            Faults injected into the measure only, not into the footage: {{ readings[index]!.injectedFaults.join(', ') }}. Every hair and cloth movement reading of this report is a detector check.
          </p>
          <ul :class="['flex flex-col gap-1']">
            <li v-for="moment in readings[index]!.moments" :key="moment.id" :class="['flex flex-wrap items-baseline gap-1']">
              <span>{{ WORST_KIND_NAMES[moment.kind] }}{{ moment.injected ? ' (injected)' : '' }}: {{ moment.part }}, {{ formatValue(moment.value, moment.unit) }} at {{ seconds(moment.peak / hz) }}</span>
              <GhostButton size="sm" @click="go(readings[index]!, moment)">
                Go
              </GhostButton>
            </li>
            <li v-if="!readings[index]!.moments.length" :class="['text-neutral-500 dark:text-neutral-400']">
              No ranked moments.
            </li>
            <li v-if="readings[index]!.ordinary" :class="['flex flex-wrap items-baseline gap-1']">
              <span>Ordinary motion for comparison: {{ seconds(readings[index]!.ordinary!.from / hz) }}–{{ seconds(readings[index]!.ordinary!.to / hz) }}{{ readings[index]!.ordinary!.overlaps ? `, overlapping ${readings[index]!.ordinary!.overlaps} ranked interval(s)` : '' }}</span>
              <GhostButton size="sm" @click="emit('go', readings[index]!.warmupFrames + readings[index]!.ordinary!.from, [readings[index]!.warmupFrames + readings[index]!.ordinary!.from, readings[index]!.warmupFrames + readings[index]!.ordinary!.to])">
                Go
              </GhostButton>
            </li>
          </ul>
          <p v-for="entry in readings[index]!.untimed" :key="`${entry.kind}${entry.part}`" :class="['text-neutral-500 dark:text-neutral-400']">
            {{ WORST_KIND_NAMES[entry.kind] }}, {{ entry.part }}: {{ formatValue(entry.value, entry.unit) }}, untimed ({{ entry.reason }}).
          </p>
          <p :class="['text-neutral-500 dark:text-neutral-400']">
            The headless run left out: {{ readings[index]!.omitted.join(', ') || 'nothing' }}.
            <template v-if="readings[index]!.morphs">
              {{ readings[index]!.morphs!.movingTested.length }} of {{ readings[index]!.morphs!.vertexMorphs }} vertex morphs move a tested triangle and were not driven.
            </template>
          </p>
        </template>
      </section>
    </div>
  </details>
</template>
