<script setup lang="ts">
import type { IdleBehaviourKind } from '@proj-airi/motion-driver-natural/idle-activities'

import type { IdleRequestEntry, IdleRequestReason, IdleRequestStatus } from '../../../../performance/idle-requests'

import { useSettingsLive2d } from '@proj-airi/stage-ui-live2d/composables/live2d'
import { Button } from '@proj-airi/ui'
import { storeToRefs } from 'pinia'
import { computed, onScopeDispose, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'

import { Section } from '../../../../../components/layouts'
import { useNaturalPerformanceOverride } from '../../../../../stores/natural-performance-override'
import { useCharacterBehaviorSettings } from '../../../../character-behavior/settings'
import { IdleRequestLedger } from '../../../../performance/idle-requests'

const { t } = useI18n()
const names: Partial<Record<IdleBehaviourKind, () => string>> = {
  'stretch': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.names.stretch'),
  'yawn': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.names.yawn'),
  'look-around': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.names.look-around'),
  'check-in': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.names.check-in'),
  'peer': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.names.peer'),
  'look-up': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.names.look-up'),
  'fly-follow': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.names.fly-follow'),
  'zone-out': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.names.zone-out'),
  'nod-off': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.names.nod-off'),
  'sway': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.names.sway'),
  'sleep': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.names.sleep'),
  'about-to-speak': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.names.about-to-speak'),
  'let-go': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.names.let-go'),
}
const statuses: Record<IdleRequestStatus, () => string> = {
  waiting: () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requests.status.waiting'),
  dispatched: () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requests.status.dispatched'),
  started: () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requests.status.started'),
  finished: () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requests.status.finished'),
  interrupted: () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requests.status.interrupted'),
  declined: () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requests.status.declined'),
  unconfirmed: () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requests.status.unconfirmed'),
}
const reasons: Record<IdleRequestReason, () => string> = {
  'idle-activities-off': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requests.reasons.idle-activities-off'),
  'no-posture': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requests.reasons.no-posture'),
  'off': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requests.reasons.off'),
  'suspended': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requests.reasons.suspended'),
  'mode': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requests.reasons.mode'),
  'blocked': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requests.reasons.blocked'),
  'busy': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requests.reasons.busy'),
  'away': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requests.reasons.away'),
  'unposed': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requests.reasons.unposed'),
  'unavailable': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requests.reasons.unavailable'),
  'no-performer': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requests.reasons.no-performer'),
  'no-answer': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requests.reasons.no-answer'),
  'stage-changed': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requests.reasons.stage-changed'),
  'model-changed': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requests.reasons.model-changed'),
  'released': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requests.reasons.released'),
  'woken-on-request': () => t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requests.reasons.woken-on-request'),
}
const behaviours = Object.keys(names) as IdleBehaviourKind[]

const override = useNaturalPerformanceOverride()
const behaviorSettings = useCharacterBehaviorSettings()
const { live2dMotionDriver } = storeToRefs(useSettingsLive2d())
// Idle behaviours play under Live2D Natural only, and only with the Idle activities setting on.
const unavailable = computed(() => {
  if (live2dMotionDriver.value !== 'natural')
    return t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requires-natural')
  return behaviorSettings.document.idleActivities ? null : t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requires-idle-activities')
})

// The lab's own record of its clicks; it lives with this panel and is never stored.
const requests = shallowRef<readonly IdleRequestEntry[]>([])
const ledger = new IdleRequestLedger({
  now: () => Date.now(),
  after: (ms, fire) => {
    const timer = setTimeout(fire, ms)
    return () => clearTimeout(timer)
  },
  changed: (entries) => {
    requests.value = entries
  },
  prefix: crypto.randomUUID(),
})
const stopReports = override.onIdleRequestReport(report => ledger.report(report))
onScopeDispose(() => {
  stopReports()
  ledger.dispose()
})

function play(kind: IdleBehaviourKind) {
  const request = ledger.click(kind)
  override.requestIdle(request.kind, request.requestId)
}

function nameOf(kind: IdleBehaviourKind) {
  return names[kind]?.() ?? kind
}

function statusText(entry: IdleRequestEntry) {
  const status = statuses[entry.status]()
  const reason = entry.reason === null ? null : reasons[entry.reason]()
  const played = entry.playedSeconds === null ? null : t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requests.played', { seconds: entry.playedSeconds.toFixed(1) })
  return [status, reason, played].filter(part => part !== null).join(' · ')
}
</script>

<template>
  <Section
    :title="t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.title')"
    icon="i-solar:sleeping-bold-duotone"
    inner-class="gap-4"
  >
    <div :class="['text-xs text-neutral-500 dark:text-neutral-400']">
      {{ unavailable ?? t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.description') }}
    </div>
    <div :class="['flex flex-wrap gap-2']">
      <Button
        v-for="kind in behaviours"
        :key="kind"
        :data-idle-behaviour="kind"
        size="sm"
        variant="secondary"
        :disabled="unavailable !== null"
        :label="nameOf(kind)"
        @click="play(kind)"
      />
    </div>
    <div :class="['flex flex-col gap-1 rounded-lg bg-neutral-50 p-3 text-xs dark:bg-neutral-900/60']" data-idle-requests>
      <div :class="['font-medium text-neutral-700 dark:text-neutral-200']">
        {{ t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requests.title') }}
      </div>
      <div v-if="requests.length === 0" :class="['text-neutral-500 dark:text-neutral-400']">
        {{ t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requests.none') }}
      </div>
      <div
        v-for="entry in requests"
        :key="entry.requestId"
        :data-idle-request="entry.act"
        :data-idle-request-status="entry.status"
        :class="['flex flex-wrap gap-x-2 text-neutral-600 dark:text-neutral-300']"
      >
        <span :class="['font-medium']">{{ nameOf(entry.act) }}</span>
        <span>{{ statusText(entry) }}</span>
        <span v-if="entry.model" :class="['text-neutral-400 dark:text-neutral-500']">{{ entry.model }}</span>
        <span v-if="entry.late.length > 0" :class="['text-neutral-400 dark:text-neutral-500']">
          {{ t('tamagotchi.settings.devtools.pages.live2d-natural-motion.idle-behaviours.requests.late', { events: entry.late.map(outcome => statuses[outcome.kind]()).join(', ') }) }}
        </span>
      </div>
    </div>
  </Section>
</template>
