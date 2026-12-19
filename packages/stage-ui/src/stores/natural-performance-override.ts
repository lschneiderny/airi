import type { BroadcastChannelEmitOptions } from '@moeru/eventa/adapters/broadcast-channel'
import type { CueGestureKind } from '@proj-airi/motion-driver-natural/cue-gestures'
import type { IdleBehaviourKind } from '@proj-airi/motion-driver-natural/idle-activities'
import type { Moment, Occasion } from '@proj-airi/stage-shared/expression-performance'
import type { PerformanceMode, PerformanceOverride } from '@proj-airi/stage-shared/performance-state'

import type { IdleRequest, IdleRequestReport } from '../features/performance/idle-requests'

import { createContext, defineEventa } from '@moeru/eventa'
import { createContext as createBroadcastChannelContext } from '@moeru/eventa/adapters/broadcast-channel'
import { defineStore } from 'pinia'
import { computed, onScopeDispose, ref } from 'vue'

/** One emotion fired from the devtools Natural lab. */
export interface EmotionPulse {
  name: string
  nominal: number
}

/** One gesture fired from the devtools Natural lab. */
export interface GestureRequest {
  kind: CueGestureKind
  count: number
}

/** What the character shows on her own right now, published by the stage for the lab's readout. */
export interface NaturalLabIdleLife {
  /** The occasions that hold, after the lab's override. */
  occasions: Occasion[]
  /** Label of the pastime she holds, or `null`. */
  pastime: string | null
  /** The moment she is marking and the label of the entry she marks it with, or `null`. */
  moment: { moment: Moment, label: string } | null
}

/**
 * The lab's one-shot commands travel as events, not as replicated state, so a stage window that opens or
 * reloads after a pulse never replays it. `emit` reaches listeners in this window and in every other one.
 */
export const naturalLabEmotionPulseEvent = defineEventa<EmotionPulse>('eventa:event:natural-motion-lab:emotion-pulse')
export const naturalLabGestureEvent = defineEventa<GestureRequest>('eventa:event:natural-motion-lab:gesture')
export const naturalLabIdleEvent = defineEventa<IdleRequest>('eventa:event:natural-motion-lab:idle')
/** Stage to lab: what became of one idle request. Diagnostics only; the lab keeps them in memory. */
export const naturalLabIdleReportEvent = defineEventa<IdleRequestReport>('eventa:event:natural-motion-lab:idle-report')
export const naturalLabPastimeEvent = defineEventa<Record<string, never>>('eventa:event:natural-motion-lab:pastime')
export const naturalLabMomentEvent = defineEventa<{ moment: Moment }>('eventa:event:natural-motion-lab:moment')
/** Stage to lab, once a second while a stage runs. An event, so no window owns a replicated copy of it. */
export const naturalLabIdleLifeEvent = defineEventa<NaturalLabIdleLife>('eventa:event:natural-motion-lab:idle-life')

/**
 * Developer control over the Natural motion driver's performance state.
 *
 * The override is replicated rather than persisted. The lab lives in the devtools window and the
 * character is drawn in the stage window, so the value has to cross windows; surviving a restart would
 * only leave a test override on by surprise. The stage passes `performanceOverride` to the performance
 * resolver, which lets it replace the resolved mode.
 *
 * Emotion pulses, gesture requests and idle behaviour requests are events. The stage subscribes with
 * `onEmotionPulse`, `onGestureRequest` and `onIdleRequest` and pushes them through the real emotion queue and conductor.
 * Each idle request carries a `requestId`; the stage window answers with `reportIdleRequest` as the mind and the
 * performer decide, and the lab follows them with `onIdleRequestReport`.
 *
 * `occasionOverride` replaces the occasions the stage detects, so a pastime tagged for the morning can be watched in
 * the afternoon. `requestPastime` and `requestMoment` reach the stage's own realiser, and the stage answers with
 * `publishIdleLife` once a second.
 */
export const useNaturalPerformanceOverride = defineStore('natural-performance-override', () => {
  const overrideEnabled = ref(false)
  const overrideMode = ref<PerformanceMode | null>('idle')
  /** Energy forced on the Natural driver, 0..1, or `null` to keep the user's Energy setting. */
  const overrideEnergy = ref<number | null>(null)
  /** The occasions the stage should take as holding, or `null` to detect them from the real signals. */
  const occasionOverride = ref<Occasion[] | null>(null)

  const channel = typeof BroadcastChannel === 'undefined'
    ? undefined
    : new BroadcastChannel('airi-stores-stage-ui-natural-motion-lab')
  const { context, dispose } = channel
    ? createBroadcastChannelContext(channel)
    : { context: createContext<undefined, BroadcastChannelEmitOptions>(), dispose: () => {} }
  onScopeDispose(() => {
    dispose()
    channel?.close()
  })

  /**
   * What the lab is forcing, or `null` when it is off and the stage should
   * resolve the mode from the real signals.
   */
  const performanceOverride = computed<PerformanceOverride | null>(() => {
    if (!overrideEnabled.value || overrideMode.value === null)
      return null

    return {
      mode: overrideMode.value,
      energy: overrideEnergy.value,
    }
  })

  function pulseEmotion(name: string, nominal: number) {
    void context.emit(naturalLabEmotionPulseEvent, { name, nominal })
  }

  function requestGesture(kind: CueGestureKind, count: number) {
    void context.emit(naturalLabGestureEvent, { kind, count })
  }

  /** Sends one idle request; a caller that follows its outcome passes the `requestId` it made. */
  function requestIdle(kind: IdleBehaviourKind, requestId: string = crypto.randomUUID()) {
    void context.emit(naturalLabIdleEvent, { kind, requestId })
  }

  function reportIdleRequest(report: IdleRequestReport) {
    void context.emit(naturalLabIdleReportEvent, report)
  }

  /** Calls `handler` for each idle request report from any window after this call; returns the unsubscribe. */
  function onIdleRequestReport(handler: (report: IdleRequestReport) => void): () => void {
    return context.on(naturalLabIdleReportEvent, ({ body }) => {
      if (body)
        handler(body)
    })
  }

  function requestPastime() {
    void context.emit(naturalLabPastimeEvent, {})
  }

  /** Calls `handler` for each pastime request from any window after this call; returns the unsubscribe. */
  function onPastimeRequest(handler: () => void): () => void {
    return context.on(naturalLabPastimeEvent, () => handler())
  }

  function requestMoment(moment: Moment) {
    void context.emit(naturalLabMomentEvent, { moment })
  }

  /** Calls `handler` for each moment request from any window after this call; returns the unsubscribe. */
  function onMomentRequest(handler: (moment: Moment) => void): () => void {
    return context.on(naturalLabMomentEvent, ({ body }) => {
      if (body)
        handler(body.moment)
    })
  }

  function publishIdleLife(state: NaturalLabIdleLife) {
    void context.emit(naturalLabIdleLifeEvent, state)
  }

  /** Calls `handler` for each readout a stage publishes after this call; returns the unsubscribe. */
  function onIdleLife(handler: (state: NaturalLabIdleLife) => void): () => void {
    return context.on(naturalLabIdleLifeEvent, ({ body }) => {
      if (body)
        handler(body)
    })
  }

  /** Calls `handler` for each idle behaviour request from any window after this call; returns the unsubscribe. */
  function onIdleRequest(handler: (request: IdleRequest) => void): () => void {
    return context.on(naturalLabIdleEvent, ({ body }) => {
      if (body)
        handler(body)
    })
  }

  /** Calls `handler` for each pulse from any window after this call; returns the unsubscribe. */
  function onEmotionPulse(handler: (pulse: EmotionPulse) => void): () => void {
    return context.on(naturalLabEmotionPulseEvent, ({ body }) => {
      if (body)
        handler(body)
    })
  }

  /** Calls `handler` for each gesture request from any window after this call; returns the unsubscribe. */
  function onGestureRequest(handler: (request: GestureRequest) => void): () => void {
    return context.on(naturalLabGestureEvent, ({ body }) => {
      if (body)
        handler(body)
    })
  }

  function resetState() {
    overrideEnabled.value = false
    overrideMode.value = 'idle'
    overrideEnergy.value = null
    occasionOverride.value = null
  }

  return {
    overrideEnabled,
    overrideMode,
    overrideEnergy,
    performanceOverride,
    pulseEmotion,
    requestGesture,
    onEmotionPulse,
    onGestureRequest,
    requestIdle,
    onIdleRequest,
    reportIdleRequest,
    onIdleRequestReport,
    occasionOverride,
    requestPastime,
    onPastimeRequest,
    requestMoment,
    onMomentRequest,
    publishIdleLife,
    onIdleLife,
    resetState,
  }
}, {
  synced: {
    state: true,
  },
})
