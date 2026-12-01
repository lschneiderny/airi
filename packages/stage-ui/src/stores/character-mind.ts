import type { MindStage, MindStageHandle, MindStep } from '@proj-airi/character-mind'
import type { ReactionDecision } from '@proj-airi/stage-shared/situation'
import type { SyncedPiniaRuntime } from 'pinia-plugin-synced'

import { CharacterMind, MindHost } from '@proj-airi/character-mind'
import { isBeatSyncSupported, listenBeatSyncBeatSignal } from '@proj-airi/stage-shared/beat-sync'
import { defineStore } from 'pinia'
import { markRaw, watch } from 'vue'

import { MindMusic } from '../composables/performance/mind-music'
import { MindVoice } from '../composables/performance/mind-voice'
import { useCharacterBehaviorSettings } from '../features/character-behavior/settings'
import { useCharacterStateStore } from './character-state'
import { useSituationObservabilityStore } from './devtools/situation-observability'
import { useSituationStore } from './situation'

/**
 * The voice decision a step made, or null when none of its stimuli reached the voice policy: only a poke or a
 * finished pet with a voice view does. The state keeps the last decision between steps, so it alone cannot tell.
 */
export function voiceDecisionOf({ stimuli, state }: Pick<MindStep, 'stimuli' | 'state'>): ReactionDecision | null {
  const decided = state.performer.posture && stimuli.some(stimulus => stimulus.kind === 'touch' && stimulus.voice !== null && stimulus.gesture !== 'pet-start')
  return decided ? state.voice.lastDecision : null
}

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

  let stopLeadershipListener: (() => void) | undefined
  let disconnectVoice: (() => void) | undefined
  /** Bumped at every leadership change, so a promotion that a demotion overtook does not connect. */
  let leadership = 0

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

  async function startLeading() {
    const promotion = ++leadership
    await characterState.ready()
    if (promotion !== leadership || disconnectVoice)
      return
    loadAndConnect()
    if (isBeatSyncSupported())
      music.start()
  }

  function stopLeading() {
    leadership += 1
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
  function attachStage(stage: MindStage): MindStageHandle {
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
      },
    }
  }

  /** Binds the mind to leadership: it connects to the gate while the window leads. Repeated calls keep the first. */
  function initialize(syncedPinia: SyncedPiniaRuntime) {
    stopLeadershipListener ??= syncedPinia.onLeadershipChange(isLeader => isLeader ? void startLeading() : stopLeading())
  }

  /** Stops the leadership subscription, disconnects from the gate, and clears the inspector's memory. */
  function dispose() {
    for (const stop of capabilityWatches)
      stop()
    capabilityWatches.clear()
    stopLeadershipListener?.()
    stopLeadershipListener = undefined
    stopLeading()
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

  return { mind, attachStage, initialize, dispose }
})
