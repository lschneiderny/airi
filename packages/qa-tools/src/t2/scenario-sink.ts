import type { MindStageHandle, MindStep } from '@proj-airi/character-mind'
import type { naturalEmotions } from '@proj-airi/motion-driver-natural/emotions'
import type { NaturalTouchGesture } from '@proj-airi/motion-driver-natural/frame-types'
import type { IdleBehaviourKind, NaturalIdleDrive } from '@proj-airi/motion-driver-natural/idle-activities'
import type { IdleReport } from '@proj-airi/motion-driver-natural/idle-schedule'
import type { PostureHome } from '@proj-airi/motion-driver-natural/posture'
import type { NaturalTouchSample } from '@proj-airi/motion-driver-natural/touch-gestures'
import type { CatalogEntry, ExpressionPerformanceSettings, SlotCommand, SpeechEvent } from '@proj-airi/stage-shared/expression-performance'
import type { MotionScenario, MotionScenarioLevel } from '@proj-airi/stage-shared/motion-scenario'
import type { PerformanceMode, PerformanceState } from '@proj-airi/stage-shared/performance-state'
import type { Live2DNaturalMotionAttention } from '@proj-airi/stage-ui-live2d/composables/live2d/natural-motion-adapter'
import type { readLive2DRigProfile } from '@proj-airi/stage-ui-live2d/composables/live2d/natural-motion/rig-profile'
import type { NaturalTrace, NaturalTraceRecorder } from '@proj-airi/stage-ui-live2d/composables/live2d/natural-motion/trace'
import type { StagePerformanceScene } from '@proj-airi/stage-ui/composables/performance/use-stage-performance-conductor'

import { CharacterMind, MindHost } from '@proj-airi/character-mind'
import { NaturalTouchGestures } from '@proj-airi/motion-driver-natural/touch-gestures'
import { normalizeActPayload, tokenAct } from '@proj-airi/pipelines-audio'
import { EmotionHoldPerformer, parseExpressionPerformanceSettings } from '@proj-airi/stage-shared/expression-performance'
import { capabilitiesForHost } from '@proj-airi/stage-shared/host-capabilities'
import { createScenarioPlayer, hostProfileViolations, MotionScenarioSchema, nextScenarioChatInput } from '@proj-airi/stage-shared/motion-scenario'
import { initialResolverMemory, resolvePerformanceState } from '@proj-airi/stage-shared/performance-state'
import { lipSyncHandoffHoldMs, lipSyncReleaseMs } from '@proj-airi/stage-ui-live2d/composables/live2d/lipsync-handoff'
import { LIVE2D_NATURAL_CAPABILITIES, Live2DNaturalMotionAdapter } from '@proj-airi/stage-ui-live2d/composables/live2d/natural-motion-adapter'
import { syllableFixture } from '@proj-airi/stage-ui-live2d/composables/live2d/natural-motion/speech-fixture'
import { eyeAnchorShare } from '@proj-airi/stage-ui-live2d/composables/live2d/touch-regions'
import { StagePerformanceConductor } from '@proj-airi/stage-ui/composables/performance/use-stage-performance-conductor'
import { createPinia, setActivePinia } from 'pinia'
import { parse } from 'valibot'

/** A scenario longer than this many steps is rejected, so one run stays bounded. */
const maxSteps = 120 * 3600
/** Timers one step may fire; the conductor never chains more than a handful. */
const maxTimersPerStep = 1_000
/** The ACT parser the stage's streaming control runs; its `parse` is synchronous and has no side effects. */
const actParser = tokenAct()
/** Half height of the replayed head box, in head widths; pointer events are measured from its center. */
const t1HeadHalfHeight = 0.6
/** Body box around the head box: this many head widths to each side, down to this depth (y down). */
const t1Body = { halfWidth: 1.5, bottom: 4 }

const clampUnit = (value: number) => Math.max(-1, Math.min(1, value))

/** A head-relative hand: x from -1 left to 1 right, y from -1 top to 1 bottom of the head box. */
const headHand = (point: { x: number, y: number }) => ({ x: clampUnit(point.x / 0.5), y: clampUnit(point.y / t1HeadHalfHeight) })

/** A pointer event as the touch classifier sees it: head-width space, so the classifier scale is 1. */
function touchSample(event: { at: number, x: number, y: number }): NaturalTouchSample {
  const { x, y } = event
  const inHead = Math.abs(x) <= 0.5 && Math.abs(y) <= t1HeadHalfHeight
  const region = inHead ? 'head' : Math.abs(x) <= t1Body.halfWidth && y <= t1Body.bottom ? 'body' : null
  return { timeMs: event.at * 1000, x, y, region, scale: 1, head: { x, y, halfHeight: t1HeadHalfHeight } }
}

type TimerHandle = ReturnType<typeof setTimeout>

/** What a QA level supplies to the shared scenario sink: the model, its recorder, and one frame of its pipeline. */
export interface ScenarioHost {
  /** The model the Natural adapter wraps; the adapter replaces its `updateFocus`. */
  model: ConstructorParameters<typeof Live2DNaturalMotionAdapter>[0]
  rigProfile: ReturnType<typeof readLive2DRigProfile>
  recorder: NaturalTraceRecorder
  /** Model id written into the trace meta, or `null` when the level has none. */
  modelId: string | null
  /** Executes the conductor's slot commands (expression files); a level without a rig leaves them undone. */
  applySlots: (commands: SlotCommand[], now: number) => void
  onSpeech: (event: SpeechEvent, turnId: string, now: number) => void
  setMuted: (muted: boolean) => void
  /** Runs one frame at `simTime` and samples the recorder: the part of the pipeline that differs per level. */
  frame: (adapter: Live2DNaturalMotionAdapter, simTime: number) => void
  dispose: () => void
}

export interface ScenarioHostContext {
  scenario: MotionScenario
  settings: ExpressionPerformanceSettings
  catalog: CatalogEntry[]
  home: PostureHome
}

/** What a mind run does besides the scenario, at a sim time: a manual request, as the lab sends it, or the idle activities setting. */
export type ScenarioMindScriptEvent
  = | { at: number, kind: 'play', act: IdleBehaviourKind }
    | { at: number, kind: 'idle-activities', enabled: boolean }

/**
 * Hosts the character mind as the Live2D stage does: `MindHost` lends it the stage, the conductor performs its idle
 * orders, Natural's idle reports reach it, and its idle wake fires on the sim clock.
 */
export interface ScenarioSinkMind {
  /** The idle drive the stage's conductor sends; Natural narrows nothing on Live2D, so it is performed as given. */
  drive: NaturalIdleDrive
  /** Requests and setting changes, in time order. */
  script?: readonly ScenarioMindScriptEvent[]
  /** Sees every manual request as it is sent, before the mind answers it. */
  onRequest?: (act: IdleBehaviourKind, simTime: number) => void
  /** Sees every mind step, at the sim time it was taken. */
  onStep?: (step: MindStep, simTime: number) => void
  /** Sees every batch of Natural's idle reports, at the sim time it was sent. */
  onIdleReports?: (reports: readonly IdleReport[], simTime: number) => void
}

export interface ScenarioSinkOptions {
  level: MotionScenarioLevel
  /** Simulation steps per second. */
  simHz: number
  catalog: CatalogEntry[]
  createHost: (context: ScenarioHostContext) => ScenarioHost
  /** Emotion table seam of the Natural controller, for scorer mutation runs. @default naturalEmotions */
  emotionTable?: typeof naturalEmotions
  /** Receives every touch the stage's classifier reports from `pointer` events, at the sim time it fired. */
  onTouch?: (touch: NaturalTouchGesture, simTime: number) => void
  /** Liveliness gates only: refuse any non-idle frame from this scored-window start. */
  idleAfterSeconds?: number
  /** The character's pep, 0 to 1. @default 0, the calm default every scenario gate runs */
  pep?: number
  /** Runs the mind's idle decisions as the stage does. Absent, the mind decides no idle act: the base-idle run. */
  mind?: ScenarioSinkMind
}

/** Simulated timers fire in due order, ties in arming order; canceled native handles only identify them. */
function createSimTimers(levelName: string) {
  let pending: { id: TimerHandle, due: number, callback: () => void }[] = []
  return {
    setTimeout(callback: () => void, ms: number, now: number) {
      const id = setTimeout(() => {}, 0)
      clearTimeout(id)
      const due = now + ms / 1000
      const at = pending.findIndex(timer => timer.due > due)
      pending.splice(at < 0 ? pending.length : at, 0, { id, due, callback })
      return id
    },
    clearTimeout(handle: TimerHandle) {
      pending = pending.filter(timer => timer.id !== handle)
    },
    /** Runs every timer due at or before `now`, including timers they arm. */
    fireDue(now: number) {
      for (let fired = 0; pending.length > 0 && pending[0].due <= now; fired++) {
        if (fired >= maxTimersPerStep)
          throw new Error(`[qa-tools] ${levelName} timers did not settle within one step`)
        pending.shift()!.callback()
      }
    },
  }
}

/**
 * Runs one motion scenario through the stage pipeline shared by T1 and T2: the performance conductor
 * (decider, hold lease), the hold performer, and the Natural controller behind its adapter, each fresh per call.
 * The level only supplies the model and one frame (`ScenarioHost`). Equal scenarios give byte-identical traces.
 *
 * The scenario is validated with the shared schema, so an unknown emotion or band, an unsorted timeline, or a
 * scenario without the level throws. A run that records no frame throws too, so an empty trace is never a pass.
 */
export function runScenarioSink(input: MotionScenario, options: ScenarioSinkOptions): NaturalTrace {
  const { level, simHz, catalog } = options
  const levelName = level.toUpperCase()
  const scenario = parse(MotionScenarioSchema, input)
  if (!scenario.levels.includes(level))
    throw new Error(`[qa-tools] Scenario ${scenario.id} does not include level ${level}`)
  const steps = Math.round(scenario.durationSeconds * simHz)
  if (steps > maxSteps)
    throw new Error(`[qa-tools] Scenario ${scenario.id} needs ${steps} steps, above the limit ${maxSteps}`)

  const heldEmotions = scenario.settings?.heldEmotions ?? true
  const parsedSettings = parseExpressionPerformanceSettings({ ...(scenario.settings?.performance as object | undefined), heldEmotions })
  if (!parsedSettings.success)
    throw new Error(`[qa-tools] Scenario ${scenario.id} has invalid performance settings: ${parsedSettings.issues.map(issue => issue.message).join('; ')}`)
  const settings = parsedSettings.value
  const home = scenario.home ?? 'desk'

  let simTime = 0
  const timers = createSimTimers(levelName)
  const holdPerformer = new EmotionHoldPerformer()
  holdPerformer.setSlotSettings(settings.slots)
  const host = options.createHost({ scenario, settings, catalog, home })

  try {
    /** Whether the mind's pet runs; the pet hand reaches Natural only meanwhile, as in the stage's Model.vue. */
    let petGranted = false
    /** The Natural adapter once it exists, as the stage's Model.vue holds it while a model is loaded. */
    let performer: Live2DNaturalMotionAdapter | undefined
    // The scene the stage's Model.vue exposes to the conductor. A run starts at rest, so it needs no mood seed.
    const scene: StagePerformanceScene = {
      setEmotion: episode => performer?.impulse(episode),
      applySlots: (commands, now) => host.applySlots(commands, now),
      applyHolds: (commands, now) => holdPerformer.applyHolds(commands, now),
      onSpeech: (event, turnId, now) => {
        holdPerformer.onSpeech(event, turnId, now)
        host.onSpeech(event, turnId, now)
      },
      setMuted: (muted) => {
        holdPerformer.setMuted(muted)
        host.setMuted(muted)
      },
      reactToTouch: (intent) => {
        if (intent.gesture === 'poke')
          performer?.poke(intent.region, intent.point, intent.surprise)
        else
          petGranted = intent.phase === 'start'
      },
      // The mind's orders, such as a touch's or an emotion's mood dose, reach Natural on the frame that starts the
      // episode, as on the stage.
      natural: () => performer?.orders(),
    }
    const mindRun = options.mind
    /** The idle activities setting; the stage's Model.vue withholds the drive while it is off. */
    let idleActivities = true
    if (mindRun) {
      // As the Live2D scene seeds every Natural controller from the mind's mood and sets the drive its model narrows.
      scene.seedMood = level => performer?.setMood(level())
      scene.setIdleDrive = drive => performer?.setIdleDrive(idleActivities ? drive : null)
    }
    setActivePinia(createPinia())
    const mind = new CharacterMind({ seed: scenario.seed, clock: () => simTime * 1000 })
    /** The idle wake `MindHost` armed, which the stage's timer fires; the run fires it on the sim clock. */
    let wake = null as { atMs: number, fire: () => void } | null
    let mindStage: MindStageHandle | undefined
    const mindHost = mindRun
      ? new MindHost(mind, (atMs, fire) => {
          const armed = { atMs, fire }
          wake = armed
          return () => {
            if (wake === armed)
              wake = null
          }
        })
      : undefined
    if (mindRun?.onStep) {
      const onStep = mindRun.onStep
      mind.onStep(step => onStep(step, simTime))
    }
    // The base run declares the performer itself; a mind run declares it through the host when the stage attaches.
    if (!mindHost)
      mind.receive({ kind: 'performer', capabilities: LIVE2D_NATURAL_CAPABILITIES })
    const conductor = new StagePerformanceConductor({
      scene: () => scene,
      capabilities: () => LIVE2D_NATURAL_CAPABILITIES,
      settings: () => settings,
      catalog: () => catalog,
      // The mind answers on the sim clock too, so a run decides the same episodes every time.
      mind,
      mindStage: () => mindStage,
      seed: scenario.seed,
      clock: () => simTime,
      timers: {
        setTimeout: (callback, ms) => timers.setTimeout(callback, ms, simTime),
        clearTimeout: handle => timers.clearTimeout(handle),
      },
    })

    let performance: PerformanceState = { mode: 'idle', attention: 'camera', away: false }
    const capabilities = scenario.settings?.host === undefined ? null : capabilitiesForHost(scenario.settings.host)
    let resolverMemory = initialResolverMemory
    let cursorMovedAtMs: number | null = null
    let energy = 0.5
    let cursor: { x: number, y: number } | null = null
    const cursorAttention = scenario.settings?.cursorAttention ?? true
    // No placement or chat signal until the scenario's own events supply one, as the T3 bridge pins them.
    let placement: Live2DNaturalMotionAttention['placement'] = null
    let chat: Live2DNaturalMotionAttention['chat'] = null
    const speeches = new Map<string, { start: number, end: number, level: Float64Array }>()
    let speechEndedAt: number | null = null
    const emotionStrengths = {}
    const clipOwnedIds = new Set<string>()
    // The stage classifies hover pets; held-only pets are a user setting the scenarios do not exercise.
    const gestures = new NaturalTouchGestures({ requireHold: false })
    let pointer: { x: number, y: number } | null = null
    let pet: Live2DNaturalMotionAttention['pet'] = null
    // Like the stage, the sink reports each touch to the conductor, and the scene performs the mind's reaction.
    const applyTouch = (events: NaturalTouchGesture[]) => {
      for (const touch of events) {
        options.onTouch?.(touch, simTime)
        if (touch.kind === 'poke')
          conductor.touch({ gesture: 'poke', region: touch.region, point: headHand(touch) })
        else if (touch.kind === 'pet-start')
          conductor.touch({ gesture: 'pet-start', region: 'head' })
        else if (touch.kind === 'pet-end')
          conductor.touch({ gesture: 'pet-end', region: 'head', durationMs: touch.durationMs })
        else
          conductor.touch({ gesture: 'pet-cancel', region: 'head' })
      }
    }

    const adapter = new Live2DNaturalMotionAdapter(host.model, host.rigProfile, () => ({
      driver: 'natural',
      manualActive: false,
      springActive: false,
      exclusive: false,
      performance,
      energy,
      pep: options.pep ?? 0,
      // The sim has no lipsync plugin, so it replays that plugin's release and hold on the sim clock.
      voice: { speaking: speeches.size > 0, level: speechLevel(), lipSyncOwnsMouth: speeches.size > 0 || (speechEndedAt !== null && simTime - speechEndedAt <= (lipSyncReleaseMs + lipSyncHandoffHoldMs) / 1000) },
      autoBlink: true,
      manualBreathActive: false,
      clipOwnedIds,
      heldEmotion: holdPerformer.current(simTime),
      emotionStrengths,
      cursor: cursorAttention ? cursor : null,
      cursorDismissed: !cursorAttention,
      placement,
      chat,
      pet,
    }), undefined, undefined, { seed: scenario.seed, home, emotionTable: options.emotionTable })
    adapter.setPerformanceSettings(settings)
    performer = adapter
    if (mindHost && mindRun) {
      // As Stage.vue attaches its stage and Model.vue forwards the adapter's reports through the conductor.
      adapter.onIdleReports = (reports) => {
        mindRun.onIdleReports?.(reports, simTime)
        conductor.idleReport(reports)
      }
      adapter.onCursorReports = reports => conductor.cursor(reports)
      mindStage = mindHost.attach({
        capabilities: () => LIVE2D_NATURAL_CAPABILITIES,
        perform: intent => conductor.perform(intent),
        seed: seed => conductor.applySeed(seed),
      })
      conductor.idleDrive(mindRun.drive)
    }
    const script = [...mindRun?.script ?? []]

    const recorder = host.recorder
    adapter.natural.setObserver(event => recorder.mark(event.at, 'natural', event))

    function speechLevel() {
      let level = 0
      for (const speech of speeches.values())
        level = Math.max(level, speech.level[Math.min(speech.level.length - 1, Math.round((simTime - speech.start) * simHz))] ?? 0)
      return level
    }

    const slotOf = (id: string) => {
      const kind = catalog.find(entry => entry.id === id)?.kind
      return kind === 'face' || kind === 'effect' || kind === 'prop' ? kind : undefined
    }

    const player = createScenarioPlayer(scenario)
    try {
      for (let step = 0; step <= steps; step++) {
        const previous = simTime
        simTime = step / simHz
        timers.fireDue(simTime)
        if (wake !== null && wake.atMs <= simTime * 1000) {
          const due = wake
          wake = null
          due.fire()
        }
        while (script.length > 0 && script[0].at <= simTime) {
          const event = script.shift()!
          if (event.kind === 'play') {
            mindRun!.onRequest?.(event.act, simTime)
            conductor.idlePlay(event.act)
          }
          else {
            // As the mind store and Model.vue answer the setting: the mind stops deciding, and the drive is withheld.
            idleActivities = event.enabled
            mind.receive({ kind: 'behavior', idleActivities: event.enabled, touchReactions: true, chatAttention: true })
            conductor.idleDrive(mindRun!.drive)
          }
        }
        for (const [turnId, speech] of speeches) {
          if (simTime < speech.end)
            continue
          speeches.delete(turnId)
          speechEndedAt = simTime
          conductor.clipEnd(turnId, `${turnId}-clip`, 'ended')
          conductor.turnEnd(turnId)
        }
        for (const event of player.eventsBetween(step === 0 ? Number.NEGATIVE_INFINITY : previous, simTime)) {
          const violations = hostProfileViolations({ settings: scenario.settings, events: [event] })
          if (violations.length)
            throw new Error(`[qa-tools] ${violations.join('; ')}`)
          recorder.mark(simTime, 'scenario', event)
          switch (event.kind) {
            case 'emotion':
              conductor.emotion(event.emotion, settings.intensity[event.band], event.source)
              break
            case 'act': {
              // The stage's emotions queue (`useEmotionsMessageQueue`) runs this parser and normalizer inside
              // `dispatchWith` and delivers the emotion after an await. The sim step is synchronous, so it calls them directly.
              const token = actParser.match(event.marker) ? actParser.parse(event.marker) : undefined
              const emotion = token ? normalizeActPayload(token.payload).emotion : undefined
              if (!emotion)
                throw new Error(`[qa-tools] ACT marker has no recognized emotion: ${event.marker}`)
              conductor.emotion(emotion.name, emotion.intensity, 'act')
              break
            }
            case 'mode':
              performance = { ...performance, mode: event.mode satisfies PerformanceMode }
              energy = event.energy ?? energy
              break
            case 'speech': {
              speeches.set(event.turnId, { start: simTime, end: simTime + event.seconds, level: syllableFixture(event.seconds, event.envelopeSeed, simHz).level })
              conductor.clipStart(event.turnId, `${event.turnId}-clip`, true)
              break
            }
            case 'cursor':
              cursorMovedAtMs = event.at * 1000
              cursor = event.clear ? null : { x: event.x!, y: event.y! }
              break
            case 'pointer': {
              cursorMovedAtMs = event.at * 1000
              const sample = touchSample(event)
              pointer = { x: event.x, y: event.y }
              if (event.phase === 'move') {
                applyTouch(gestures.moved(sample))
                // The eye anchor sits below the head-box center (y down); the cursor offset is y up.
                cursor = { x: event.x, y: -(event.y - (eyeAnchorShare - 0.5) * 2 * t1HeadHalfHeight) }
              }
              else if (event.phase === 'down') {
                applyTouch(gestures.pressed(sample))
              }
              else if (event.phase === 'up') {
                applyTouch(gestures.released(sample))
              }
              else {
                applyTouch(gestures.cancelled(sample.timeMs))
              }
              break
            }
            case 'expression':
              if (event.on) {
                if (!conductor.expression(event.expressionId, undefined, 'act'))
                  throw new Error(`[qa-tools] Expression ${event.expressionId} is not an exposed catalog entry`)
              }
              else if (catalog.some(entry => entry.id === event.expressionId)) {
                conductor.clearExpression(slotOf(event.expressionId), 'act')
              }
              else {
                throw new Error(`[qa-tools] Expression ${event.expressionId} is not in the catalog`)
              }
              break
            case 'placement':
              placement = event.inward
              break
            case 'gesture':
              // The stage's ACT handler calls the scene API; the adapter drops it unless Natural owns the model.
              adapter.gesture(event.gesture, event.count ?? (event.gesture === 'nod' || event.gesture === 'shake' ? 2 : 1))
              break
            case 'chat-target':
            case 'chat-typing':
              chat = nextScenarioChatInput(chat, event)
              break
            // The app's mind answers a send or an unfold with a read; the sink has no mind, so it asks the adapter.
            case 'chat-sent':
              adapter.chatRead({ cue: 'sent', words: event.words })
              break
            case 'chat-unfold':
              adapter.chatRead({ cue: 'unfold', words: 0 })
              break
            case 'placebo':
            case 'noop':
            case 'marker':
              break
          }
        }
        if (capabilities) {
          const nowMs = simTime * 1000
          const resolution = resolvePerformanceState({
            nowMs,
            cursorMovedAtMs,
            desktop: capabilities.signals.systemIdleTime.kind === 'live'
              ? {
                  idleSeconds: (nowMs - (cursorMovedAtMs ?? 0)) / 1000,
                  locked: false,
                  suspendedAtMs: null,
                  resumedAtMs: null,
                  unlockedAtMs: null,
                  systemAudioLevel: null,
                  screenChange: null,
                  sampledAtMs: nowMs,
                }
              : null,
            userTurnAtMs: null,
            speaking: false,
            userSpeaking: false,
            generating: false,
            visible: true,
            override: null,
            cueAttention: null,
            foregroundCategory: null,
          }, resolverMemory)
          performance = resolution.state
          resolverMemory = resolution.memory
        }
        if (options.idleAfterSeconds !== undefined && simTime >= options.idleAfterSeconds && performance.mode !== 'idle')
          throw new Error(`[qa-tools] mode-left-idle at ${simTime} s: ${performance.mode}`)
        applyTouch(gestures.update(simTime * 1000))
        pet = petGranted && gestures.petting && pointer ? headHand(pointer) : null
        conductor.sampleVoiceLevel(speechLevel())
        host.frame(adapter, simTime)
      }
    }
    finally {
      conductor.dispose()
      adapter.dispose()
      mindStage?.detach()
    }

    if (recorder.frames === 0)
      throw new Error(`[qa-tools] Scenario ${scenario.id} recorded no frames`)
    const diagnostics = adapter.diagnostics
    return recorder.build({
      model: host.modelId,
      driver: 'natural',
      energy,
      home,
      adapter: { weightMean: diagnostics.weightMean, bodyWrites: diagnostics.bodyWrites, physicsOutputSkips: diagnostics.physicsOutputSkips },
      // Fixed so equal runs serialize to equal bytes.
      capturedAt: new Date(0).toISOString(),
      durationSeconds: recorder.elapsedSeconds,
    })
  }
  finally {
    host.dispose()
  }
}
