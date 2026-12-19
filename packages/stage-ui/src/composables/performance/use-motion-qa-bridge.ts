import type { CharacterMind } from '@proj-airi/character-mind'
import type { MotionQaRunScenarioResult, MotionQaState, MotionQaVoiceEvaluateResult, MotionScenario, ScenarioEvent } from '@proj-airi/stage-shared/motion-scenario'
import type { PerformanceInputs, PerformanceState } from '@proj-airi/stage-shared/performance-state'

import type { EmotionPayload } from '../../constants/emotions'
import type { SituationGateEvaluation } from '../../stores/devtools/situation-observability'
import type { MotionQaChatHooks, MotionQaIdleHook, MotionQaSpeechActingHook } from './use-motion-qa-events'

import { defineInvokeHandler } from '@moeru/eventa'
import { errorMessageFrom } from '@moeru/std'
import {
  claimMotionQaHandlers,
  createMotionQaContext,
  createScenarioPlayer,
  hostProfileViolations,
  motionQaAwaitCaptureInvokeEventa,
  motionQaChatSendInvokeEventa,
  motionQaConfigureInvokeEventa,
  motionQaDeleteAllDataInvokeEventa,
  motionQaEventsInvokeEventa,
  motionQaHoldDesktopInputInvokeEventa,
  motionQaImportModelFromInputInvokeEventa,
  motionQaRunScenarioInvokeEventa,
  motionQaStartCaptureInvokeEventa,
  motionQaStateInvokeEventa,
  motionQaVoiceEvaluateInvokeEventa,
  nextScenarioChatInput,
} from '@proj-airi/stage-shared/motion-scenario'
import { useDesktopActivityStore } from '@proj-airi/stage-shared/stores/desktop-activity'
import { useForegroundWindowStore } from '@proj-airi/stage-shared/stores/foreground-window'
import { useHostCapabilitiesStore } from '@proj-airi/stage-shared/stores/host-capabilities'
import { useLive2DNaturalSettings, useSettingsLive2d } from '@proj-airi/stage-ui-live2d/composables/live2d'
import { useExpressionStore, useNaturalMotionDiagnostics } from '@proj-airi/stage-ui-live2d/stores'
import { useMMDPerformanceSettings } from '@proj-airi/stage-ui-mmd/stores'
import { nextTick, onScopeDispose, toRaw, watch } from 'vue'

import { EMOTION_VALUES } from '../../constants/emotions'
import { useCharacterBehaviorSettings } from '../../features/character-behavior/settings'
import { DisplayModelFormat, useDisplayModelsStore } from '../../stores/display-models'
import { useAiriCardStore } from '../../stores/modules/airi-card'
import { useNaturalPerformanceOverride } from '../../stores/natural-performance-override'
import { useSettingsStageModel } from '../../stores/settings/stage-model'
import { useMotionQaEvents } from './use-motion-qa-events'

/** The frame source that paces a scenario. */
export interface MotionQaFrames {
  /** Monotonic milliseconds, like `performance.now()`. */
  now: () => number
  request: (callback: () => void) => number
  cancel: (handle: number) => void
}

export interface MotionQaBridgeOptions {
  onRefusal?: Parameters<typeof useMotionQaEvents>[0]['onRefusal']
  chat: MotionQaChatHooks
  /** Must call useChatStore().send, preserving the elected leader's ownership of the turn. */
  sendChat: (text: string) => Promise<void>
  /** True from a reply's first speech clip until its playback drains; unlike playback, it stays on between sentences. */
  voicing: () => boolean
  /** The stage's character mind; the event log records each of its steps. */
  mind: Pick<CharacterMind, 'onStep'>
  /** The stage's idle reports from either scene; the event log records each one. */
  onIdle: MotionQaIdleHook
  /** The stage's speech acting reports; the event log records each one. */
  onSpeechActing?: MotionQaSpeechActingHook
  /** Shared scene lifecycle: true after the selected renderer reports mounted. */
  modelLoaded?: () => boolean
  prepareModelImport?: () => void
  /** The stage's emotion queue. Bridge emotions enter it exactly like devtools lab pulses. */
  emotionsQueue: { enqueue: (cue: { emotion: EmotionPayload, source: 'act' | 'devtools' }) => void }
  /** Dispatches a raw special token through the streaming-control parser, as speech output does; resolves whether it parsed. */
  dispatchAct: (marker: string) => Promise<boolean>
  /** The stage's render error for the selected model, if it reported one. */
  renderError: () => Error | undefined
  /** A scripted chat send or unfold, through the stage's conductor and the mind, as the real chat sends them. */
  chatRead: (cue: 'sent' | 'unfold', words: number) => void
  /** The last resolver inputs and the state the stage hands to Natural; read without resolving again. */
  performance: () => { inputs: PerformanceInputs, state: PerformanceState }
  /** Devtools "Evaluate now" in the leader window: one forced gate tick and its decision. */
  evaluateVoice: () => Promise<SituationGateEvaluation>
  /** "Delete all data" as the Data settings page runs it, host step included; rejects with the first failure. */
  deleteAllData: () => Promise<void>
  /** Defaults to `performance.now()` and `requestAnimationFrame`. */
  frames?: MotionQaFrames
}

const browserFrames: MotionQaFrames = {
  now: () => performance.now(),
  request: callback => requestAnimationFrame(callback),
  cancel: handle => cancelAnimationFrame(handle),
}

/**
 * Answers the dev-only motion QA bridge contracts for the stage of this window.
 *
 * Use when:
 * - `Stage.vue` runs with the bridge flag set; it imports this module lazily so production bundles never contain it
 *
 * Expects:
 * - An active effect scope; the handlers and any running scenario end when it is disposed
 *
 * Every input goes through the stage's real paths: settings stores, the emotion queue, the streaming-control
 * parser, the performance override and expression stores, and the Natural capture of the diagnostics store.
 */
export function useMotionQaBridge(options: MotionQaBridgeOptions) {
  const release = claimMotionQaHandlers()
  if (!release) {
    console.warn('[motion-qa] Another stage in this window already answers the bridge; this one does not.')
    return
  }

  const frames = options.frames ?? browserFrames
  const live2d = useSettingsLive2d()
  const live2dNatural = useLive2DNaturalSettings()
  const behaviorSettings = useCharacterBehaviorSettings()
  const stageModel = useSettingsStageModel()
  const mmd = useMMDPerformanceSettings()
  const displayModels = useDisplayModelsStore()
  const diagnostics = useNaturalMotionDiagnostics()
  const override = useNaturalPerformanceOverride()
  const hostCapabilities = useHostCapabilitiesStore()
  const desktopActivity = useDesktopActivityStore()
  const foregroundWindow = useForegroundWindowStore()
  const expressions = useExpressionStore()
  const context = createMotionQaContext()
  const eventLog = useMotionQaEvents(options)
  /** Captures this bridge started, so `awaitCapture` can tell an unknown id from a failed capture. */
  const startedCaptures = new Set<string>()
  /** Rejects whatever still waits when the stage goes away. */
  const abandon = new Set<(error: Error) => void>()

  /** Read through a call: TypeScript would keep a checked `pendingRequest` narrowed across an `await`. */
  function pendingCaptureId() {
    return diagnostics.pendingRequest?.id
  }

  function readState(): MotionQaState {
    const snapshot = diagnostics.stageSnapshot()
    const modelId = stageModel.stageModelSelected || null
    const { inputs, state } = options.performance()
    return {
      modelId,
      modelLoaded: modelId !== null && (options.modelLoaded?.() ?? diagnostics.loadedModelId === modelId),
      driver: stageModel.stageModelRenderer === 'mmd' ? mmd.motionDriver : live2d.live2dMotionDriver,
      cursorAttention: behaviorSettings.document.cursorAttention,
      chatAttention: behaviorSettings.document.chatAttention,
      idleActivities: behaviorSettings.document.idleActivities,
      touchReactions: behaviorSettings.document.touchReactions,
      expressionEnabled: live2d.live2dExpressionActive,
      heldEmotions: behaviorSettings.document.emotion.heldEmotions,
      naturalActive: snapshot?.naturalActive ?? false,
      hold: snapshot?.hold ? { emotion: snapshot.hold.emotion, strength: snapshot.hold.strength } : null,
      captureActive: diagnostics.pendingRequest !== null,
      head: snapshot?.head ?? null,
      screen: { x: window.screenX, y: window.screenY, devicePixelRatio: window.devicePixelRatio },
      screenLean: live2dNatural.document.screenLean,
      placement: diagnostics.lastPlacement,
      placementYawBias: diagnostics.lastPlacementYawBias,
      chat: diagnostics.lastChat && { ...diagnostics.lastChat },
      host: hostCapabilities.snapshot && structuredClone(toRaw(hostCapabilities.snapshot)),
      // Only these three fields leave the window; the title stays in the store.
      foreground: foregroundWindow.sample && { exeName: foregroundWindow.sample.exeName, busy: foregroundWindow.sample.busy, ownProcess: foregroundWindow.sample.ownProcess },
      desktopIdleSeconds: desktopActivity.snapshot?.idleSeconds ?? null,
      performanceMode: state.mode,
      performance: {
        resolvedAtMs: inputs.nowMs,
        away: state.away,
        cursorMovedAtMs: inputs.cursorMovedAtMs,
        desktop: inputs.desktop && { ...inputs.desktop },
      },
    }
  }

  /** Resolves once `settled` returns a value; rejects when the stage goes away first. */
  function waitFor<T>(settled: () => T | undefined): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let stop: (() => void) | undefined
      function finish(callback: () => void) {
        stop?.()
        abandon.delete(onAbandon)
        callback()
      }
      function onAbandon(error: Error) {
        finish(() => reject(error))
      }
      abandon.add(onAbandon)
      stop = watch(() => {
        try {
          return { value: settled() }
        }
        catch (error) {
          return { error }
        }
      }, (outcome) => {
        if ('error' in outcome)
          finish(() => reject(outcome.error))
        else if (outcome.value !== undefined)
          finish(() => resolve(outcome.value as T))
      }, { immediate: true })
      // `immediate` runs the callback before `watch` returns `stop`, so settle a first-run result here.
      if (!abandon.has(onAbandon))
        stop()
    })
  }

  async function dispatchEvent(event: ScenarioEvent, settings: MotionScenario['settings']): Promise<string | null> {
    // Direct Eventa callers bypass the JSON dispatcher; never let them inject a missing host signal.
    const violations = hostProfileViolations({ settings, events: [event] })
    if (violations.length)
      return violations.join('; ')
    switch (event.kind) {
      case 'emotion': {
        const name = EMOTION_VALUES.find(value => value === event.emotion)
        if (!name)
          return `The stage has no emotion "${event.emotion}"`
        // Same nominal intensity the devtools lab pulse buttons send for a band.
        options.emotionsQueue.enqueue({ emotion: { name, intensity: behaviorSettings.document.emotion.intensity[event.band] }, source: event.source })
        return null
      }
      case 'act':
        return await options.dispatchAct(event.marker) ? null : 'The streaming-control parser did not accept the marker'
      case 'mode':
        override.overrideEnabled = true
        override.overrideMode = event.mode
        override.overrideEnergy = event.energy ?? null
        return null
      case 'expression': {
        if (!expressions.definitions.some(definition => definition.id === event.expressionId))
          return `The loaded model has no expression "${event.expressionId}"`
        // The expression settings toggle, so the event goes through the same command the UI sends.
        if (expressions.manualActive.includes(event.expressionId) !== event.on)
          expressions.applySettingsCommand({ type: 'toggle', id: event.expressionId })
        return null
      }
      case 'placement':
        diagnostics.placementOverride = event.inward
        return null
      case 'chat-target':
      case 'chat-typing':
        diagnostics.chatOverride = nextScenarioChatInput(diagnostics.chatOverride ?? null, event)
        return null
      case 'chat-sent':
        options.chatRead('sent', event.words)
        return null
      case 'chat-unfold':
        options.chatRead('unfold', 0)
        return null
      case 'placebo':
      case 'noop':
      case 'marker':
        return null
      case 'pointer':
        // The harness performs OS input; still stamp and count each pointer event.
        return null
      // The rendered app has no QA input that produces these; T1 and T2 simulate them.
      case 'speech':
      case 'cursor':
      case 'gesture':
        return `The rendered app has no QA input for "${event.kind}" events`
    }
  }

  let scenarioRunning = false

  function runScenario(scenario: MotionScenario): Promise<MotionQaRunScenarioResult> {
    if (!scenario.levels.includes('t3'))
      throw new Error('The scenario does not list level "t3", so it cannot run in the rendered app')
    if (scenarioRunning)
      throw new Error('A scenario is already running')
    const host = scenario.settings?.host
    if (host !== undefined && hostCapabilities.snapshot?.host !== host)
      throw new Error(`host-mismatch: scenario declares ${host}, live host is ${hostCapabilities.snapshot?.host ?? 'unknown'}`)
    scenarioRunning = true
    // Keep the home through capture completion, which can follow the last scenario event.
    // The next scenario replaces it; disposing this bridge restores the product home.
    diagnostics.setPostureHome(scenario.home ?? 'desk')
    // Profiled scenarios observe the real stage; clear controls a prior scripted run may have left behind.
    if (host !== undefined) {
      override.overrideEnabled = false
      override.overrideMode = null
      override.overrideEnergy = null
    }
    // Unprofiled scenarios retain their deterministic scripted placement and chat inputs.
    diagnostics.placementOverride = host === undefined ? null : undefined
    diagnostics.chatOverride = host === undefined ? null : undefined

    const player = createScenarioPlayer(scenario)
    const lastAt = scenario.events.at(-1)?.at ?? 0
    const result: MotionQaRunScenarioResult = { dispatched: 0, rejected: [] }
    const startSeconds = frames.now() / 1000
    let previous = Number.NEGATIVE_INFINITY
    let handle: number | undefined

    return new Promise<MotionQaRunScenarioResult>((resolve, reject) => {
      function finish(callback: () => void) {
        scenarioRunning = false
        abandon.delete(onAbandon)
        callback()
      }
      function onAbandon(error: Error) {
        if (handle !== undefined)
          frames.cancel(handle)
        finish(() => reject(error))
      }
      abandon.add(onAbandon)

      async function tick() {
        handle = undefined
        const elapsed = frames.now() / 1000 - startSeconds
        for (const event of player.eventsBetween(previous, elapsed)) {
          const reason = await dispatchEvent(event, scenario.settings)
          if (reason) {
            result.rejected.push({ at: event.at, kind: event.kind, reason })
            continue
          }
          diagnostics.markCaptureEvent(event)
          result.dispatched += 1
        }
        previous = elapsed
        if (!abandon.has(onAbandon))
          return
        if (elapsed >= lastAt)
          finish(() => resolve(result))
        else
          schedule()
      }

      // One frame callback at a time: the next frame is requested only after this frame's events are dispatched.
      function schedule() {
        handle = frames.request(() => void tick().catch(error => onAbandon(error instanceof Error ? error : new Error(errorMessageFrom(error) ?? 'unknown error'))))
      }

      schedule()
    })
  }

  const disposers = [
    defineInvokeHandler(context, motionQaChatSendInvokeEventa, async ({ text }) => {
      await options.sendChat(text)
      return { sent: true as const }
    }),
    defineInvokeHandler(context, motionQaEventsInvokeEventa, ({ sinceSeq }) => eventLog.read(sinceSeq)),
    defineInvokeHandler(context, motionQaStateInvokeEventa, () => readState()),
    defineInvokeHandler(context, motionQaConfigureInvokeEventa, async (input) => {
      if (input.driver) {
        const renderer = stageModel.stageModelRenderer
        if (renderer === 'live2d' && (input.driver === 'natural' || input.driver === 'universal' || input.driver === 'magic')) {
          live2d.live2dMotionDriver = input.driver
        }
        else if (renderer === 'mmd' && (input.driver === 'natural' || input.driver === 'classic')) {
          if (!await mmd.setMotionDriver(stageModel.stageModelSelected, input.driver))
            throw new Error(`The MMD realisation settings rejected driver "${input.driver}"`)
        }
        else {
          throw new Error(`The renderer "${renderer ?? 'unavailable'}" does not support driver "${input.driver}"`)
        }
      }
      await behaviorSettings.initialize()
      if (input.expressionEnabled !== undefined)
        live2d.live2dExpressionEnabled = input.expressionEnabled
      if (input.screenLean !== undefined) {
        const updated = await live2dNatural.update({
          screenLean: input.screenLean,
        })
        if (!updated.success)
          throw new Error('The Live2D Natural settings rejected "screenLean"')
      }
      if (input.cursorAttention !== undefined || input.chatAttention !== undefined || input.idleActivities !== undefined || input.touchReactions !== undefined || input.heldEmotions !== undefined) {
        const updated = await behaviorSettings.update({
          ...(input.cursorAttention !== undefined && { cursorAttention: input.cursorAttention }),
          ...(input.chatAttention !== undefined && { chatAttention: input.chatAttention }),
          ...(input.idleActivities !== undefined && { idleActivities: input.idleActivities }),
          ...(input.touchReactions !== undefined && { touchReactions: input.touchReactions }),
          ...(input.heldEmotions !== undefined && { emotion: { heldEmotions: input.heldEmotions } }),
        })
        if (!updated.success)
          throw new Error('The character behavior settings rejected the configuration')
      }
      return readState()
    }),
    defineInvokeHandler(context, motionQaImportModelFromInputInvokeEventa, async ({ inputId, kind }) => {
      const input = document.getElementById(inputId)
      const file = input instanceof HTMLInputElement ? input.files?.[0] : undefined
      if (!file)
        throw new Error(`#${inputId} is not a file input with a selected file`)
      // The settings model picker's import: add the display model, select it for the active card, and publish it to
      // the stage. Binding it to the card keeps a later card save from restoring the card's previous model.
      const format = kind === 'vrm' ? DisplayModelFormat.VRM : kind === 'mmd' ? DisplayModelFormat.PMXZip : DisplayModelFormat.Live2dZip
      const model = await displayModels.addDisplayModel(format, file)
      // Clear the previous renderer's mounted state before selecting the new model.
      // nextTick lets the shared scene lifecycle publish loading for this selection.
      options.prepareModelImport?.()
      stageModel.stageModelSelected = model.id
      if (!await useAiriCardStore().setActiveCardDefaultAvatarModel(model.id))
        throw new Error(`The active card could not take the imported model ${model.id}`)
      await stageModel.updateStageModel()
      await nextTick()
      return waitFor(() => {
        if (stageModel.stageModelSelected === model.id && readState().modelLoaded)
          return { modelId: model.id }
        const error = options.renderError()
        if (error)
          throw new Error(`The stage could not load the imported model: ${error.message}`)
        return undefined
      })
    }),
    defineInvokeHandler(context, motionQaStartCaptureInvokeEventa, async ({ durationSeconds, extraParameterIds, label }) => {
      if (diagnostics.pendingRequest)
        throw new Error('A capture is already running')
      const captureId = diagnostics.requestCapture(durationSeconds, { extraParameterIds })
      // The stage's model starts the capture from a watcher, which runs before the next tick resolves.
      await nextTick()
      if (pendingCaptureId() !== captureId || !diagnostics.markCaptureEvent({ kind: 'marker', at: 0, label: `capture:${label}` })) {
        const reason = diagnostics.failure ?? 'No Live2D model in this window started the capture'
        if (pendingCaptureId() === captureId)
          diagnostics.cancelCapture()
        throw new Error(reason)
      }
      startedCaptures.add(captureId)
      return { captureId }
    }),
    // A JSON copy: the decision is frozen store data whose trace the contract leaves loose.
    defineInvokeHandler(context, motionQaVoiceEvaluateInvokeEventa, async () => JSON.parse(JSON.stringify(await options.evaluateVoice())) as MotionQaVoiceEvaluateResult),
    defineInvokeHandler(context, motionQaDeleteAllDataInvokeEventa, async () => {
      try {
        await options.deleteAllData()
        return { ok: true as const }
      }
      catch (error) {
        // `||`: an Error with an empty message gives '', which the result contract rejects.
        return { ok: false as const, error: errorMessageFrom(error) || 'unknown error' }
      }
    }),
    defineInvokeHandler(context, motionQaHoldDesktopInputInvokeEventa, ({ idleSeconds }) => {
      desktopActivity.holdInput(idleSeconds === null ? null : { idleSeconds })
      return { held: idleSeconds !== null }
    }),
    defineInvokeHandler(context, motionQaRunScenarioInvokeEventa, ({ scenario }) => runScenario(scenario)),
    defineInvokeHandler(context, motionQaAwaitCaptureInvokeEventa, async ({ captureId }) => {
      if (!startedCaptures.has(captureId))
        throw new Error(`No capture "${captureId}" was started through the bridge`)
      const trace = await waitFor(() => {
        if (diagnostics.pendingRequest?.id === captureId)
          return undefined
        if (diagnostics.result?.id === captureId && diagnostics.trace)
          return diagnostics.trace
        throw new Error(diagnostics.failure ?? `Capture "${captureId}" ended without a trace`)
      })
      startedCaptures.delete(captureId)
      // A spread is an object literal type, which the contract's loose trace object accepts; the interface is not.
      return { trace: { ...trace } }
    }),
  ]

  onScopeDispose(() => {
    for (const dispose of disposers)
      dispose()
    for (const reject of abandon)
      reject(new Error('The stage that answered the motion QA bridge was disposed'))
    diagnostics.setPostureHome('product')
    // `undefined` hands placement and chat back to the host signals.
    diagnostics.placementOverride = undefined
    diagnostics.chatOverride = undefined
    // A take's held desktop input never outlives the stage that answered it.
    desktopActivity.holdInput(null)
    release()
  })
}
