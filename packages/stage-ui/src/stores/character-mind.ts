import type { MindStage, MindStageHandle, MindStep } from '@proj-airi/character-mind'
import type { ReactionDecision } from '@proj-airi/stage-shared/situation'
import type { EffectScope } from 'vue'

import type { IdleRequest, StagePerformerIdentity } from '../features/performance/idle-requests'

import { CharacterMind, MindHost } from '@proj-airi/character-mind'
import { isBeatSyncSupported, listenBeatSyncBeatSignal } from '@proj-airi/stage-shared/beat-sync'
import { defineStore } from 'pinia'
import { markRaw, onScopeDispose, watch } from 'vue'

import { MindMusic } from '../composables/performance/mind-music'
import { MindVoice } from '../composables/performance/mind-voice'
import { useCharacterBehaviorSettings } from '../features/character-behavior/settings'
import { IdleRequestTracker } from '../features/performance/idle-requests'
import { useCharacterStateStore } from './character-state'
import { useSituationObservabilityStore } from './devtools/situation-observability'
import { useNaturalPerformanceOverride } from './natural-performance-override'
import { useSituationStore } from './situation'

/**
 * The voice decision a step made, or null when none of its stimuli reached the voice policy: only a poke or a
 * finished pet with a voice view does. The state keeps the last decision between steps, so it alone cannot tell.
 */
export function voiceDecisionOf({ stimuli, state }: Pick<MindStep, 'stimuli' | 'state'>): ReactionDecision | null {
  const decided = state.performer.posture && stimuli.some(stimulus => stimulus.kind === 'touch' && stimulus.voice !== null && stimulus.gesture !== 'pet-start')
  return decided ? state.voice.lastDecision : null
}

/** A stage the store lends the mind; `performer` names its Natural performer for the lab's idle requests. */
export interface CharacterMindStage extends MindStage {
  performer: () => StagePerformerIdentity | null
}

/** How often the store checks the owner of an open idle request, in milliseconds. */
const idleRequestCheckMs = 250

/**
 * Hosts the window's one character mind, seeded from the platform's random source. It is not synced: every window
 * that creates it constructs its own mind, but only the leader's connects to the situation store's voice port, so a
 * follower's mind answers touch and desktop steps of its own stage and decides no line.
 *
 * The mind outlives stage remounts. It feeds the devtools reaction inspector of this window from creation until
 * {@link dispose}.
 *
 * Its slow state is her pacing in the active card's character-state record. At each promotion, once the record has
 * loaded, and whenever the leader replaces that record (`leaderEpoch`: a card switch, an import over the active card,
 * a forget, "Delete all data"), the store resets the mind to the record's pacing and connects it again, so a widget
 * request the old state held answers `failed`. An away span open at the reset reopens at it, so the return after it
 * still gets its response. After every step that gives `state.slow.pacing` a new object, the store writes it back with
 * `recordPacing`, named by the card and epoch it loaded, so a write for a replaced record is dropped.
 *
 * Stages: the mind's `MindHost` holds the mounted stages. It routes each stage intent by its kind, seeds a stage, keeps
 * the idle view the mind hears, and arms the idle wake on a browser timer (see `MindHost`). The store watches each
 * attached stage's capabilities, so the mind hears a switch at once.
 *
 * Idle requests: from the first stage that attaches, the window answers the Natural lab's idle requests, also after
 * its last stage detaches, when the mind declines them. Each request steps the mind and is followed through its
 * answer and the newest stage's reports (see `IdleRequestTracker`). A window that never hosts a stage stays silent.
 *
 * Music: while the window leads, `MindMusic` listens to upstream's beat sync beats where beat sync runs, and tells the
 * mind when music starts and stops. A demotion stops it and tells the mind the music stopped; a reset re-sends it.
 * Each beat also goes to every attached stage, for its Natural beat clock; the mind never hears a single beat.
 */
export const useCharacterMindStore = defineStore('character-mind', () => {
  const situation = useSituationStore()
  const characterState = useCharacterStateStore()
  const observability = useSituationObservabilityStore()
  const behaviorSettings = useCharacterBehaviorSettings()

  // markRaw: the mind's state is replaced on every step and must not become reactive.
  const mind = markRaw(new CharacterMind({ seed: crypto.getRandomValues(new Uint32Array(1))[0] }))
  const host = markRaw(new MindHost(mind, (atMs, wake) => {
    const timer = setTimeout(wake, Math.max(0, atMs - Date.now()))
    return () => clearTimeout(timer)
  }))
  const capabilityWatches = new Set<() => void>()
  const performers = new Map<MindStage, () => StagePerformerIdentity | null>()
  const idleRequests = new IdleRequestTracker(mind, () => {
    const stage = host.newest()
    return stage && { stage, performer: performers.get(stage)?.() ?? null }
  }, () => Date.now())
  let idleRequestTimer: ReturnType<typeof setInterval> | undefined
  /** Names this window's answers, so the lab keeps to the window that answered first. */
  const idleRequestSource = crypto.randomUUID()

  let stopIdleRequests: (() => void) | undefined

  /** Plays a lab request in this window and reports what becomes of it, checking its owner while it is open. */
  function requestIdle(request: IdleRequest) {
    const lab = useNaturalPerformanceOverride()
    idleRequests.request(request, outcome => lab.reportIdleRequest({ requestId: request.requestId, source: idleRequestSource, outcome }))
    if (idleRequests.watching && idleRequestTimer === undefined) {
      idleRequestTimer = setInterval(() => {
        idleRequests.check()
        if (!idleRequests.watching) {
          clearInterval(idleRequestTimer)
          idleRequestTimer = undefined
        }
      }, idleRequestCheckMs)
    }
  }
  /** Publishes the voice state after every step and runs the voice port's lines, whoever stepped the mind. */
  const voice = new MindVoice(mind, () => situation)

  /** Hears music for the mind while the window leads. */
  const music = new MindMusic(mind, {
    // The detector's `interval` is already in seconds of the worklet's audio clock (`currentTime`).
    listen: onBeat => listenBeatSyncBeatSignal(event => onBeat({ intervalSeconds: event.interval })),
    category: () => situation.foregroundCategory,
    // A copy: a stage that detaches while it takes the beat must not skip the next one.
    onBeat: ({ intervalSeconds }) => host.beat(intervalSeconds),
  })
  const stopCategoryWatch = watch(() => situation.foregroundCategory, () => music.observeCategory())

  observability.publishReactionMemory(mind.state.voice.reaction)
  let stopInspector: (() => void) | undefined = mind.onStep((step) => {
    observability.recordMindRefusals(step.refusals, step.atMs)
    const { reaction } = step.state.voice
    const decision = voiceDecisionOf(step)
    if (decision)
      observability.recordReactionDecision(decision, reaction, step.atMs)
    else if (step.stimuli.some(stimulus => stimulus.kind === 'voice-outcome'))
      observability.publishReactionMemory(reaction)
  })

  /** The record the mind's slow state came from; null outside the leader, where nothing is written back. */
  let loaded: { cardId: string, epoch: number } | null = null
  /** The last pacing object the store saw, so a step that kept it writes nothing. */
  let lastPacing = mind.state.slow.pacing
  let stopPacing: (() => void) | undefined = mind.onStep(({ state }) => {
    const { pacing } = state.slow
    if (pacing === lastPacing)
      return
    lastPacing = pacing
    if (loaded)
      void characterState.recordPacing(loaded.cardId, loaded.epoch, pacing)
  })

  function behaviorStimulus() {
    const { idleActivities, touchReactions, chatAttention } = behaviorSettings.document
    return { kind: 'behavior', idleActivities, touchReactions, chatAttention } as const
  }

  function replayBehavior() {
    mind.receive(behaviorStimulus())
  }

  // Primitive sources ignore emotion and speaking updates, and a replicated snapshot never writes back.
  const stopBehaviorWatch = watch([
    () => behaviorSettings.document.idleActivities,
    () => behaviorSettings.document.touchReactions,
    () => behaviorSettings.document.chatAttention,
  ], replayBehavior, { immediate: true, flush: 'sync' })

  let disconnectVoice: (() => void) | undefined

  /** Resets the mind to the pacing of the leader's active record and connects it to the gate, which ticks it at once. */
  function loadAndConnect() {
    disconnectVoice?.()
    const record = characterState.leaderRecord
    loaded = record && { cardId: record.cardId, epoch: characterState.leaderEpoch }
    // The reset state holds this pacing object, so the steps of the reset write nothing back.
    lastPacing = record?.pacing ?? null
    host.reset({ pacing: lastPacing }, [behaviorStimulus()])
    music.replay()
    disconnectVoice = situation.connect(stimulus => voice.answer(stimulus))
  }

  /**
   * Leads for one term of the window's leader tenure: once the character state's queued work (its first load in the
   * term) is done, resets the mind and connects it to the gate, and hears music where beat sync works. The term's end
   * disconnects it, also when the term ends before the load.
   */
  async function lead(term: EffectScope) {
    onScopeDispose(stopLeading)
    await characterState.ready()
    if (!term.active)
      return
    loadAndConnect()
    if (isBeatSyncSupported())
      music.start()
  }

  function stopLeading() {
    disconnectVoice?.()
    disconnectVoice = undefined
    loaded = null
    music.stop()
  }

  // Sync: the record changed inside the character state's leader task, so the reset reads it before any later step.
  // Before the promotion connects, the promotion itself loads the record.
  const stopRecordWatch = watch(() => characterState.leaderEpoch, () => {
    if (disconnectVoice)
      loadAndConnect()
  }, { flush: 'sync' })

  /** Lends the mind a stage through its host, and tells the mind each capability switch of the stage at once. */
  function attachStage(stage: CharacterMindStage): MindStageHandle {
    stopIdleRequests ??= useNaturalPerformanceOverride().onIdleRequest(requestIdle)
    performers.set(stage, stage.performer)
    const handle = host.attach(stage)
    const stopCapabilities = watch(stage.capabilities, () => handle.sync(), { deep: true, flush: 'sync' })
    capabilityWatches.add(stopCapabilities)
    return {
      report: handle.report,
      sync: handle.sync,
      detach() {
        stopCapabilities()
        capabilityWatches.delete(stopCapabilities)
        handle.detach()
        performers.delete(stage)
      },
    }
  }

  /** Stops the capability watches, the mind's host and voice, and clears the inspector's memory. */
  function dispose() {
    for (const stop of capabilityWatches)
      stop()
    capabilityWatches.clear()
    stopIdleRequests?.()
    stopIdleRequests = undefined
    idleRequests.dispose()
    clearInterval(idleRequestTimer)
    idleRequestTimer = undefined
    stopInspector?.()
    stopInspector = undefined
    stopPacing?.()
    stopPacing = undefined
    host.dispose()
    voice.dispose()
    stopRecordWatch()
    stopCategoryWatch()
    stopBehaviorWatch()
    observability.publishReactionMemory(null)
  }

  return { mind, attachStage, lead, dispose }
})
