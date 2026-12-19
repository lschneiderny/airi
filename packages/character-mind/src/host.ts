import type { IdleReport, IdleView } from '@proj-airi/motion-driver-natural/idle-schedule'

import type { PerformerCapabilities } from './capabilities'
import type { CharacterMind, MindStep } from './mind'
import type { MoodLevel } from './mood'
import type { RefractoryRemaining } from './refractory'
import type { MindIntent, MindSlowState, MindStimulus } from './types'

import { dormantIdleView } from '@proj-airi/motion-driver-natural/idle-schedule'

import { NO_CAPABILITIES } from './capabilities'
import { nextIdleWakeAt } from './idle'

/**
 * The intent kinds the host hands to stages, and where each goes, whichever caller's step decided them: idle acts,
 * errands, settles, and refractories go to every attached stage, and a cue around a line goes to the newest. A caller
 * that performs the answer to its own stimulus skips these kinds ({@link isMindStageIntent}); the host performs them.
 */
export const MIND_STAGE_ROUTES = {
  'idle-act': 'every',
  'idle-errand': 'every',
  'settle': 'every',
  'refractory': 'every',
  'cue': 'newest',
} as const satisfies Partial<Record<MindIntent['kind'], 'every' | 'newest'>>

/** The intents the host hands to stages by their kind; see {@link MIND_STAGE_ROUTES}. */
export type MindStageIntent = Extract<MindIntent, { kind: keyof typeof MIND_STAGE_ROUTES }>

/** Whether the host hands this intent to stages, so the caller whose stimulus it answers must not perform it too. */
export function isMindStageIntent(intent: MindIntent): intent is MindStageIntent {
  return Object.hasOwn(MIND_STAGE_ROUTES, intent.kind)
}

/**
 * What a stage starts from. A stage with a body takes `away` and `refractories`, and one with posture takes
 * `moodLevel` and `settled`; a stage drops the fields it does not declare. A reset sends only `settled` and
 * `refractories`: it gets her up and clears her refractories.
 */
export interface MindStageSeed {
  away?: boolean
  refractories?: RefractoryRemaining
  /** Her fast mood now; a stage reads it once for each Natural controller it creates. */
  moodLevel?: () => MoodLevel
  settled?: boolean
}

/** What a mounted stage lends the mind. */
export interface MindStage {
  capabilities: () => PerformerCapabilities
  /** Performs one intent the host routes to stages; the stage checks it against its own declaration. */
  perform: (intent: MindStageIntent) => void
  seed: (seed: MindStageSeed) => void
  /** Hands one detected beat to the stage's beat clock; a stage without one drops it. */
  beat?: (intervalSeconds: number) => void
}

/** The handle {@link MindHost.attach} returns. Only the newest stage's capabilities and idle reports reach the mind. */
export interface MindStageHandle {
  /** Hands the mind what this stage's Natural performer saw, under any driver; the host forwards it while posture is declared. */
  report: (reports: readonly IdleReport[]) => void
  /**
   * Reads the stage's capabilities again. The mind hears a change from the newest stage; a stage that gains a body
   * or posture is seeded, and one that loses posture holds the mind's idle view dormant until it regains it.
   * `reseed` seeds what the stage declares as if it had just gained it, for a stage that mounted a new scene.
   */
  sync: (options?: { reseed?: boolean }) => void
  /** Detaches the stage. When it was the newest, the mind hears the next stage's capabilities and the dormant view. */
  detach: () => void
}

/**
 * Arms one wake at `atMs`, epoch milliseconds of the mind's clock, and returns the function that cancels it. It calls
 * `wake` later, never from inside the call that arms it.
 */
export type MindWakeScheduler = (atMs: number, wake: () => void) => () => void

interface AttachedStage {
  readonly stage: MindStage
  /** The latest view the stage reported, under any driver. */
  view: IdleView | null
  posture: boolean
  body: boolean
  /** Whether the mind was told the dormant view for this stage's lost posture. */
  dormant: boolean
}

/**
 * Hosts one {@link CharacterMind} for the stages that perform it: the stage roster, the route of each stage intent,
 * the seeding of a stage, the idle view the mind hears, and the idle wake. It reads no framework, no clock, and no
 * timer of its own, so the app and a headless run host the mind alike.
 *
 * Every caller still steps the mind with `mind.receive` and performs the intents that answer its own stimulus. The
 * host listens to every step and hands the {@link MindStageIntent}s to the stages, so where they go never depends on
 * who called. After every step it arms one wake at `nextIdleWakeAt` and sends `idle-wake` when it fires.
 *
 * Idle view: the newest stage reports what its Natural performer saw. While it declares no posture, the mind hears
 * the dormant view; when posture returns, it hears the stage's latest view again. A newer stage that attaches, and a
 * newest stage that detaches, hand the mind the dormant view, so an act the old stage was asked for no longer holds it.
 */
export class MindHost {
  private readonly stages: AttachedStage[] = []
  /**
   * The view the mind last heard a stage report, which a reset hands the new state while the newest stage holds posture;
   * null after an attach or detach. The dormant views the host makes up are never kept.
   */
  private reportedView: IdleView | null = null
  private wake: { atMs: number, cancel: () => void } | null = null
  private readonly stopRoute: () => void

  constructor(readonly mind: CharacterMind, private readonly schedule: MindWakeScheduler) {
    this.stopRoute = mind.onStep(step => this.route(step))
  }

  /** Lends the mind a stage. The mind hears its capabilities at once, and the stage is seeded with what it declares. */
  attach(stage: MindStage): MindStageHandle {
    const attached: AttachedStage = { stage, view: null, posture: false, body: false, dormant: false }
    if (this.reportedView !== null) {
      // Not remembered: a reset before the new stage reports must not hand the new state this dormant view.
      this.reportedView = null
      this.mind.receive({ kind: 'idle', reports: [{ kind: 'view', view: dormantIdleView() }] })
    }
    this.stages.push(attached)
    this.sync(attached, true)
    return {
      report: reports => this.report(attached, reports),
      sync: options => this.stages.includes(attached) && this.sync(attached, options?.reseed ?? false),
      detach: () => this.detach(attached),
    }
  }

  /**
   * Starts the mind over from `slow`, then tells it what the stages and the host know: the newest stage's
   * capabilities, `replay` (the host's own settings), an away span open at the reset, and the latest idle view.
   */
  reset(slow: MindSlowState, replay: readonly MindStimulus[] = []): void {
    // Presence reaches the mind only as edges, so a reset while the user is away would lose the span and her return.
    const away = this.mind.state.presence.away
    this.mind.reset(slow)
    // A reset gets her up and clears her refractories: the new state has not settled, and no edge would tell the stages.
    for (const { stage } of this.stages)
      stage.seed({ settled: this.mind.state.idle.settle.settled, refractories: this.mind.refractories() })
    this.cancelWake()
    this.hearCapabilities(this.stages.at(-1)?.stage.capabilities() ?? NO_CAPABILITIES)
    for (const stimulus of replay)
      this.mind.receive(stimulus)
    if (away)
      this.mind.receive({ kind: 'presence', away: true, wake: null })
    // A stage reports its view only when it changes, so the new state hears the latest one now.
    if (this.reportedView && this.stages.length > 0 && !this.stages.at(-1)!.dormant)
      this.mind.receive({ kind: 'idle', reports: [{ kind: 'view', view: this.reportedView }] })
  }

  /** The newest attached stage: the one whose capabilities and idle reports the mind hears. */
  newest(): MindStage | undefined {
    return this.stages.at(-1)?.stage
  }

  /** Hands one detected beat to every attached stage. */
  beat(intervalSeconds: number): void {
    // A copy: a stage that detaches while it takes the beat must not skip the next one.
    for (const { stage } of [...this.stages])
      stage.beat?.(intervalSeconds)
  }

  /** Stops routing and the wake. The mind and its other listeners stay. */
  dispose(): void {
    this.stopRoute()
    this.cancelWake()
    this.stages.length = 0
  }

  private route({ intents }: MindStep) {
    for (const intent of intents) {
      if (!isMindStageIntent(intent))
        continue
      if (MIND_STAGE_ROUTES[intent.kind] === 'newest')
        this.stages.at(-1)?.stage.perform(intent)
      else
        // A copy: a stage that detaches while it performs must not skip the next one.
        [...this.stages].forEach(({ stage }) => stage.perform(intent))
    }
    this.armWake()
  }

  private report(attached: AttachedStage, reports: readonly IdleReport[]) {
    for (const report of reports) {
      if (report.kind === 'view')
        attached.view = report.view
    }
    if (this.stages.at(-1) !== attached)
      return
    if (!attached.stage.capabilities().posture) {
      this.sync(attached, false)
      return
    }
    attached.dormant = false
    this.tell(reports)
  }

  private sync(attached: AttachedStage, reseed: boolean) {
    const capabilities = attached.stage.capabilities()
    const newest = this.stages.at(-1) === attached
    if (newest)
      this.hearCapabilities(capabilities)
    const { posture, body } = capabilities
    const seed: MindStageSeed = {}
    if (body && (reseed || !attached.body)) {
      seed.away = this.mind.state.presence.away
      seed.refractories = this.mind.refractories()
    }
    // A stage that attaches or becomes Natural again starts from her mood and her settle, not from its controller's.
    if (posture && (reseed || !attached.posture)) {
      seed.moodLevel = () => this.mind.moodLevel()
      seed.settled = this.mind.state.idle.settle.settled
    }
    attached.body = body
    attached.posture = posture
    if (Object.keys(seed).length > 0)
      attached.stage.seed(seed)
    // Every stage tracks its lost posture, so an older stage that becomes the newest replays its view when posture returns.
    // The seed may have attached another stage, so the newest is read again.
    const tells = this.stages.at(-1) === attached
    if (!posture && !attached.dormant) {
      attached.dormant = true
      // Not remembered, like every dormant view the host makes up: a reset hands the new state only reported views.
      if (tells)
        this.mind.receive({ kind: 'idle', reports: [{ kind: 'view', view: dormantIdleView() }] })
    }
    else if (posture && attached.dormant) {
      attached.dormant = false
      if (tells && attached.view)
        this.tell([{ kind: 'view', view: attached.view }])
    }
  }

  private detach(attached: AttachedStage) {
    const index = this.stages.indexOf(attached)
    if (index === -1)
      return
    const newest = index === this.stages.length - 1
    this.stages.splice(index, 1)
    if (!newest)
      return
    this.hearCapabilities(this.stages.at(-1)?.stage.capabilities() ?? NO_CAPABILITIES)
    this.reportedView = null
    this.mind.receive({ kind: 'idle', reports: [{ kind: 'view', view: dormantIdleView() }] })
  }

  /** Hands the mind a stage's idle reports and remembers the latest view among them. */
  private tell(reports: readonly IdleReport[]) {
    for (const report of reports) {
      if (report.kind === 'view')
        this.reportedView = report.view
    }
    this.mind.receive({ kind: 'idle', reports })
  }

  /** Declares the capabilities to the mind when they differ from the ones it holds. */
  private hearCapabilities(capabilities: PerformerCapabilities) {
    if (JSON.stringify(capabilities) !== JSON.stringify(this.mind.state.performer))
      this.mind.receive({ kind: 'performer', capabilities })
  }

  /** Arms the one wake at the mind's next idle deadline, when it moved. */
  private armWake() {
    const atMs = nextIdleWakeAt(this.mind.state.idle)
    if (atMs === (this.wake?.atMs ?? null))
      return
    this.cancelWake()
    if (atMs === null)
      return
    const wake = {
      atMs,
      cancel: this.schedule(atMs, () => {
        if (this.wake !== wake)
          return
        this.wake = null
        this.mind.receive({ kind: 'idle-wake' })
      }),
    }
    this.wake = wake
  }

  private cancelWake() {
    this.wake?.cancel()
    this.wake = null
  }
}
