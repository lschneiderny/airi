import type { AttendIntent, RefractoryRemaining } from '@proj-airi/character-mind'
import type { BodyDirectorInput, BodyDirectorReport, BodyGoalEnd } from '@proj-airi/motion-driver-humanoid/director'
import type { StageTravelMeasure, StageTravelRequest, TravelStatus } from '@proj-airi/motion-driver-humanoid/library'
import type { BodyLocomotionReason } from '@proj-airi/motion-driver-humanoid/types'
import type { CursorReport } from '@proj-airi/motion-driver-natural/cursor-notice'
import type { NaturalIdleDrive } from '@proj-airi/motion-driver-natural/idle-activities'
import type { IdleReport } from '@proj-airi/motion-driver-natural/idle-schedule'
import type { NaturalOrders } from '@proj-airi/motion-driver-natural/natural-motion'
import type { PerformanceState } from '@proj-airi/stage-shared/performance-state'
import type { PlacementRect } from '@proj-airi/stage-shared/stage-placement'
import type { StageModelMeasure, StageWorld } from '@proj-airi/stage-shared/stage-world'

import type { MMDMotionSnapshot } from '../../stores/motion-diagnostics'
import type { MMDBodyToolResult } from './body-tool-port'
import type { MMDStageFrame } from './stage-performer'
import type { MMDStanceDirector } from './stance'

import { NO_WORLD_BODY_INPUT } from '@proj-airi/motion-driver-humanoid/director'
import { dormantIdleView } from '@proj-airi/motion-driver-natural/idle-schedule'
import { dipToPlane, rowInputs } from '@proj-airi/stage-shared/stage-world'

import { useMMDMotionDiagnostics } from '../../stores/motion-diagnostics'
import { useMMDPerformanceSettings } from '../../stores/performance-settings'
import { MMDBodyToolPort } from './body-tool-port'
import { LIBRARY_ARRIVAL_LEGS } from './body/library-travel'
import { MMDNaturalAdapter } from './natural/adapter'
import { MMDStagePerformer } from './stage-performer'
import { chatStand, cursorSampleDirectorMs, frameClocks } from './stance'

/**
 * Her travel after the last frame, as a renderer whose own motion plays matched travel reports it: her root x in model
 * units, the gait mode, her leg length, and whether she may walk at all.
 */
export interface TravelStageState {
  rootX: number
  mode: BodyDirectorInput['locomotionMode']
  legLength: number
  walks: boolean
  /**
   * The cursor beside her head in head widths, y up, for Natural's cursor notice; null while the renderer's own tracking
   * owns her gaze or there is no cursor. Absent counts as null.
   */
  cursor?: { x: number, y: number } | null
}

/**
 * How her last walk goal ended, read on the frame the director gave it up, in model units: where she stood, her gait
 * mode, how far she was from the goal and within what distance the director counts her as there. `outcome` is the
 * director's own decision (`BodyGoalEnd`): `arrived` at rest within that distance, also when a new goal starts on the
 * same frame, `short` when a cursor chase or visit ended within its stop distance of the cursor, `replaced` when a new
 * goal took its place before she arrived, `held` when a full-body clip holds it, and `cancelled` on Stop walking or a
 * drag. The host adds `placed` when a drag or teleport put her elsewhere and `cannot-walk` when she lost the ability
 * to walk.
 */
export interface TravelGoalEnd {
  goalX: number
  reason: BodyLocomotionReason
  rootX: number
  mode: TravelStageState['mode']
  distance: number
  tolerance: number
  outcome: 'arrived' | 'replaced' | 'placed' | 'cannot-walk' | 'short' | 'held' | 'cancelled'
  /** Director-clock time of the frame it ended, in milliseconds. */
  atMs: number
}

/** The director's goal ends in the diagnostics' words. */
const TRAVEL_GOAL_OUTCOME: Record<BodyGoalEnd['outcome'], TravelGoalEnd['outcome']> = {
  'arrived': 'arrived',
  'reached-cursor': 'short',
  'replaced': 'replaced',
  'held': 'held',
  'cancelled': 'cancelled',
  'no-ground': 'cannot-walk',
}

/**
 * What a renderer reports of its travel for the diagnostics: whether its rig may walk, or why not, and `takeMeasure`,
 * which returns its measured travel and starts a new skate peak window, so the host calls it only when it publishes.
 */
export interface TravelStageMeasured {
  travel: TravelStatus | null
  takeMeasure: () => StageTravelMeasure | null
  /** Its arms measured against its body on the skeleton as last drawn; null when it cannot measure them. */
  takeArms: () => MMDMotionSnapshot['arms']
  /** What its library performer plays and the last act it cut short; null outside the library. */
  library: () => MMDMotionSnapshot['library']
}

/** What the host reads from the stage for one director frame. */
export interface TravelStageInputs {
  world: StageWorld
  performance: PerformanceState
  speaking: boolean
  /** Cursor in window DIP, or null; `sampledAt` is when its source read it, in epoch milliseconds from `Date.now()`. */
  cursor: { x: number, y: number, sampledAt?: number } | null
  /** The open chat in screen DIP; `coversHome` marks a free chat over her home, which holds the walk home. */
  chat: { bounds: PlacementRect, visible: boolean, coversHome: boolean } | null
  screen: { windowBounds: PlacementRect } | null
  /** Her projected rect in work-area DIP, or null before she is measured. */
  placement: PlacementRect | null
  dragging: boolean
  /** Window DIP width of the document, which maps screen DIP onto the window. */
  clientWidth: number
}

/** The stage-wide settings and lab inputs the host reads every frame, and where it publishes what it decided. */
export interface TravelStageSources {
  /** Follow me: `roam` lets her wander and walk to the cursor's display. */
  roamMode: () => 'stay' | 'roam'
  /** The lab's "Walk here" goal. */
  debugGoal: () => { seq: number, x: number, urgency: number } | null
  /** The lab's director clock offset, in milliseconds. */
  directorClockOffsetMs: () => number
  reportIdle: (reports: readonly IdleReport[]) => void
  reportBody: (reports: BodyDirectorReport[]) => void
  /** Natural's cursor reports, which the character mind answers with cursor episodes. */
  reportCursor: (reports: readonly CursorReport[]) => void
  /** The user's cursor attention setting: off, Natural hears no cursor and she notices none. */
  cursorAttention: () => boolean
}

/**
 * Hosts the body director on the desktop stage for a renderer whose own motion plays matched travel, as the VRM's does.
 * The stage performer keeps the mind's attends, presence, settle and refractories and steps the director; a Natural
 * controller whose pose nothing writes runs her idle schedule, so its wanders reach the director as they do in the MMD
 * scene; and the director's locomotion goal becomes the travel request. The renderer's motion stays the only writer of
 * her pose.
 */
export class TravelStageHost {
  readonly performer = new MMDStagePerformer()
  readonly bodyToolPort = new MMDBodyToolPort()
  /**
   * The body tools this host can carry out: walking to the chat and home. The renderer has no gaze the director can aim,
   * so a look request is refused rather than acknowledged.
   */
  readonly bodyTools = {
    state: () => this.bodyToolPort.state(),
    comeHere: () => this.bodyToolPort.comeHere(),
    goHome: () => this.bodyToolPort.goHome(),
    lookAt: async (): Promise<MMDBodyToolResult> => ({ success: false, error: 'The character cannot turn to look on request with this model.' }),
  }

  private stance: MMDStanceDirector | undefined
  private natural: MMDNaturalAdapter | undefined
  private goal: Parameters<MMDStageFrame['body']['setLocomotionGoal']>[0] = null
  private lastMs: number | null = null
  private hostIdleDrive: NaturalIdleDrive | null = null
  private idleDrive: { source: NaturalIdleDrive, wander: boolean, drive: NaturalIdleDrive } | null = null
  private stopIdleReports: (() => void) | undefined
  private stopCursorReports: (() => void) | undefined

  constructor(private readonly sources: TravelStageSources) {}

  /** A model loaded: a new director and a new Natural controller seeded from the model. */
  load(modelKey: string): void {
    this.unload()
    this.natural = new MMDNaturalAdapter(modelKey)
    this.performer.attachNatural(this.natural)
    this.stopIdleReports = this.natural.onIdleReports(reports => this.sources.reportIdle(reports))
    this.stopCursorReports = this.natural.onCursorReports(reports => this.sources.reportCursor(reports))
    this.stance = this.performer.load()
    this.lastMs = null
  }

  /** The model went away, or left the stage: the mind hears the dormant view and the director goes with it. */
  unload(): void {
    if (!this.natural)
      return
    this.stopIdleReports?.()
    this.stopIdleReports = undefined
    this.stopCursorReports?.()
    this.stopCursorReports = undefined
    this.sources.reportIdle([{ kind: 'view', view: dormantIdleView() }])
    this.performer.attachNatural(undefined)
    this.performer.unload()
    this.natural = undefined
    this.stance = undefined
    this.goal = null
    this.walkingTo = null
    this.last = null
    this.lastGoalEnd = null
    this.bodyToolPort.dispose()
  }

  get loaded(): boolean {
    return this.stance !== undefined
  }

  /** The director's diagnostics, for the motion diagnostics store; null while no model is on the stage. */
  get diagnostics() {
    return this.stance?.diagnostics ?? null
  }

  /** Whether Natural fixates the cursor now: the renderer looks at it only then. */
  get gazeOnCursor(): boolean {
    return this.natural?.natural.bodyIntent().gaze.on === 'cursor'
  }

  /** Natural's orders, which the conductor hands the mind's idle errands to. */
  naturalOrders(): NaturalOrders | undefined {
    return this.natural?.natural
  }

  setIdleDrive(drive: NaturalIdleDrive | null): void {
    this.hostIdleDrive = drive
  }

  attend(intent: AttendIntent): void {
    this.performer.attend(intent)
  }

  setAway(away: boolean): void {
    this.performer.setAway(away)
  }

  setSettled(settled: boolean): void {
    this.performer.setSettled(settled)
  }

  setRefractory(remaining: RefractoryRemaining): void {
    this.performer.setRefractory(remaining)
  }

  /** The user's Stop walking; see `MMDStagePerformer.stopWalking`. */
  stopWalking(): void {
    this.performer.stopWalking()
  }

  /** A drag ended; see `MMDStagePerformer.dragEnded`. */
  dragEnded(cursorX: number | null): void {
    this.performer.dragEnded(cursorX)
  }

  /** The host placed her: the director drops its goal, so the next frame does not walk her back. */
  placed(): void {
    this.stance?.clearGoal()
    this.goal = null
    this.endGoal('placed')
  }

  /**
   * One frame: Natural's idle schedule, the director from the stage and the mind's answers, and her travel request.
   * Returns null when she must stand where she is, as before she is loaded or on a rig that cannot walk. While a drag
   * holds her nothing turns her: no facing, and no turn to a wave, on any rig.
   */
  frame(state: TravelStageState, inputs: TravelStageInputs, nowMs: number): StageTravelRequest | null {
    const stance = this.stance
    if (!stance || !this.natural)
      return null
    const clocks = frameClocks(nowMs, this.sources.directorClockOffsetMs())
    const dt = this.lastMs === null ? 0 : Math.max(0, Math.min(0.1, (nowMs - this.lastMs) / 1000))
    this.lastMs = nowMs
    this.last = { state, directorMs: clocks.directorMs }
    const roamMode = this.sources.roamMode()
    this.natural.setIdleDrive(this.resolveIdleDrive(roamMode))
    this.performer.advanceNatural(dt, {
      performance: inputs.performance,
      energy: 0.5,
      pep: 0,
      voice: { speaking: inputs.speaking, speechActiveOrRecent: inputs.speaking, level: 0 },
      cursor: this.sources.cursorAttention() ? state.cursor ?? null : null,
      chat: null,
      placement: null,
      emotionStrengths: {},
      traveling: state.mode !== 'idle',
      // Library travel guards her attention itself, as on MMD: a granted glance is held briefly, not refused.
      travelGuarded: state.mode !== 'idle',
    }, clocks.naturalSeconds)
    const frame: MMDStageFrame = {
      directorMs: clocks.directorMs,
      body: this.body(state),
      performance: inputs.performance,
      slots: {},
      idleMotionName: '',
      isRegistered: () => false,
      // Without a walk the director gets no ground: it drops its goal, issues none, and refuses a pending tool request
      // as `no-world` instead of accepting one she cannot make.
      world: state.walks
        ? this.directorWorld(state, inputs, roamMode, clocks.directorMs)
        : { ...NO_WORLD_BODY_INPUT, rootX: state.rootX, homeX: inputs.world.homeX, roamMode, toolRequest: this.bodyToolPort.request },
      actionRequest: null,
      actionFeedback: null,
      dragging: inputs.dragging,
    }
    if (!state.walks) {
      // A goal she held or queued before she stopped walking, such as one held back while she spoke, must not walk her
      // when she can again; the groundless world above refuses a pending tool request.
      stance.clearGoal()
      this.standX = null
      this.endGoal('cannot-walk')
    }
    const base = this.performer.direct(frame)
    this.followGoal()
    if (base.reports.length > 0)
      this.sources.reportBody(base.reports)
    this.performer.answerErrands(clocks.directorMs)
    this.bodyToolPort.observe({
      rootX: state.rootX,
      homeX: inputs.world.homeX,
      standX: this.standX,
      locomotionMode: state.mode,
      directorMs: clocks.directorMs,
      diagnostics: stance.diagnostics,
    })
    const turnToWave = !inputs.dragging
    if (!state.walks)
      return turnToWave ? null : { goal: null, facing: null, turnToWave }
    const goal = this.goal
    return {
      goal: goal && goal.goalX !== null ? { x: goal.goalX, urgency: goal.urgency } : null,
      facing: goal && !inputs.dragging ? goal.arriveFacing : null,
      turnToWave,
    }
  }

  private standX: number | null = null
  /** The goal she walked to after the last frame, the state it was judged on, and how her last goal ended. */
  private walkingTo: { goalX: number, reason: BodyLocomotionReason } | null = null
  private last: { state: TravelStageState, directorMs: number } | null = null
  private lastGoalEnd: TravelGoalEnd | null = null

  /** How her last walk goal ended, or null before one has. */
  get goalEnd(): TravelGoalEnd | null {
    return this.lastGoalEnd
  }

  /** Within this distance of a goal the director counts her as there, model units; null before a frame. */
  get arrivalTolerance(): number | null {
    return this.last ? LIBRARY_ARRIVAL_LEGS * this.last.state.legLength : null
  }

  /** Records the end of the goal she walked to, when there was one. */
  private endGoal(outcome: TravelGoalEnd['outcome']): void {
    const from = this.walkingTo
    const last = this.last
    this.walkingTo = null
    if (!from || !last)
      return
    const distance = Math.abs(last.state.rootX - from.goalX)
    const tolerance = LIBRARY_ARRIVAL_LEGS * last.state.legLength
    this.lastGoalEnd = {
      ...from,
      rootX: last.state.rootX,
      mode: last.state.mode,
      distance,
      tolerance,
      outcome,
      atMs: last.directorMs,
    }
  }

  /** Follows the director's goal after a frame: a goal that went or changed ended there, as the director decided. */
  private followGoal(): void {
    const goal = this.goal
    const next = goal && goal.goalX !== null ? { goalX: goal.goalX, reason: goal.reason } : null
    const from = this.walkingTo
    const director = this.stance?.diagnostics
    const end = director?.goalEnd
    // A goal ends on the frame the director says it did, even when the next one repeats its spot and reason, and at the
    // spot the director last gave it, which a walk to the moving chat can change on that very frame.
    if (from && end && end.atMs === director.nowMs && end.reason === from.reason) {
      this.walkingTo = { goalX: end.goalX, reason: end.reason }
      this.endGoal(TRAVEL_GOAL_OUTCOME[end.outcome])
    }
    this.walkingTo = next
  }

  private body(state: TravelStageState): MMDStageFrame['body'] {
    return {
      directorWorld: { restX: null, locomotionMode: state.mode, clipOwnsRoot: false },
      setLocomotionGoal: (goal) => {
        this.goal = goal
      },
    }
  }

  /** The stage's half of the director's world, as the MMD scene builds it. */
  private directorWorld(state: TravelStageState, inputs: TravelStageInputs, roamMode: 'stay' | 'roam', directorMs: number): NonNullable<MMDStageFrame['world']> {
    const { world } = inputs
    const { calibration } = world
    const legLength = state.legLength
    const dipScale = inputs.screen && inputs.clientWidth > 0 ? inputs.screen.windowBounds.width / inputs.clientWidth : 0
    const chat = inputs.chat?.visible ? inputs.chat.bounds : null
    const cursor = inputs.cursor
    const screen = inputs.screen
    const onRow = world.row && screen
      ? rowInputs(world.row, { cursor: cursor ? { x: cursor.x + screen.windowBounds.x, y: cursor.y + screen.windowBounds.y } : null, chat })
      : null
    const edges = onRow
      ? onRow.chat && [onRow.chat.minX, onRow.chat.maxX]
      : chat && screen && dipScale > 0
        ? [chat.x, chat.x + chat.width].map(x => dipToPlane(calibration, { x: (x - screen.windowBounds.x) / dipScale, y: calibration.floorRowDip }, 0).x)
        : null
    const halfWidth = (inputs.placement?.width ?? 0) / 2 * calibration.unitsPerDip
    const chatAt = edges ? chatStand({ minX: edges[0]!, maxX: edges[1]! }, state.rootX, halfWidth, legLength, onRow?.chat?.ground ?? world.ground) : null
    this.standX = chatAt?.standX ?? null
    return {
      ground: world.ground,
      reach: onRow?.reach,
      rootX: state.rootX,
      homeX: world.homeX,
      speaking: inputs.speaking,
      roamMode,
      chat: chatAt && { ...chatAt, coversHome: !!inputs.chat?.visible && inputs.chat.coversHome },
      cursorX: onRow ? onRow.cursorX : cursor ? dipToPlane(calibration, cursor, 0).x : null,
      cursorSampledAtMs: cursorSampleDirectorMs(directorMs, cursor?.sampledAt, Date.now()),
      cursorOnStage: onRow ? onRow.cursorOnStage : !!cursor && cursor.x >= 0 && cursor.y >= 0 && cursor.x <= world.workArea.width && cursor.y <= world.workArea.height,
      toolRequest: this.bodyToolPort.request,
      debugGoal: this.sources.debugGoal(),
      legLength,
      seed: 1,
      arrivalTolerance: LIBRARY_ARRIVAL_LEGS * legLength,
    }
  }

  /**
   * The stage's drive with only the errand she can realise here: a wander in roam mode. Rebuilt only when the stage's
   * drive or the roam mode changes, so Natural sees a new drive only then.
   */
  private resolveIdleDrive(roamMode: 'stay' | 'roam'): NaturalIdleDrive | null {
    const source = this.hostIdleDrive
    if (source === null)
      return null
    const wander = roamMode === 'roam'
    if (this.idleDrive?.source !== source || this.idleDrive.wander !== wander)
      this.idleDrive = { source, wander, drive: { ...source, errands: wander ? ['wander'] : [] } }
    return this.idleDrive.drive
  }
}

/**
 * The travel stage host on the app's stores: Follow me, the lab's goal and clock, and the motion diagnostics the
 * desktop stage and the lab read. Load it with a dynamic import, only when such a renderer stands on the desktop stage.
 */
export function createTravelStageHost(report: Pick<TravelStageSources, 'reportIdle' | 'reportBody' | 'reportCursor' | 'cursorAttention'>) {
  const settings = useMMDPerformanceSettings()
  const diagnostics = useMMDMotionDiagnostics()
  const host = new TravelStageHost({
    ...report,
    roamMode: () => settings.roamMode,
    debugGoal: () => diagnostics.goalRequest,
    directorClockOffsetMs: () => diagnostics.directorClockOffsetMs,
  })
  let lastPublishMs = -Infinity
  // The lab's roam switch, as MMD.vue answers it; a request made before she stood on the stage is not replayed.
  let roamSeq = diagnostics.roamModeRequest?.seq ?? 0
  return {
    host,
    /** Counts a spring reset of the VRM it walks, which a running measurement reports as `physicsResets`. */
    physicsReset: () => diagnostics.recordPhysicsReset(),
    /**
     * Publishes what the desktop stage reads to place her and what the lab reads, at most ten times a second, with the
     * renderer's `measured` travel, so each snapshot carries the skate peak since the previous one.
     */
    publish(nowMs: number, snapshot: { modelKey: string | null, stageModel: StageModelMeasure | null, placement: PlacementRect | null, world: StageWorld | undefined, measured?: TravelStageMeasured }, force = false) {
      const roam = diagnostics.roamModeRequest
      if (roam && roam.seq !== roamSeq) {
        roamSeq = roam.seq
        void settings.update({ roamMode: roam.mode })
      }
      if (!force && nowMs - lastPublishMs < 100)
        return
      lastPublishMs = nowMs
      const { world, stageModel } = snapshot
      const director = host.diagnostics
      const measure = snapshot.measured?.takeMeasure() ?? null
      const goal = director && director.goalX !== null ? director : null
      diagnostics.publish({
        travel: snapshot.measured?.travel ?? null,
        arms: snapshot.measured?.takeArms() ?? null,
        library: snapshot.measured?.library() ?? null,
        feet: measure && { maxError: Math.max(measure.feet.errorL, measure.feet.errorR), errorL: measure.feet.errorL, errorR: measure.feet.errorR, contact: measure.feet.contact, pivots: measure.feet.pivots },
        locomotion: measure && {
          source: 'library',
          mode: measure.mode,
          position: { x: measure.root.x, z: measure.root.z },
          yaw: measure.root.yaw,
          goalX: goal?.goalX ?? null,
          reason: goal?.reason ?? null,
          urgency: goal?.urgency ?? null,
          speed: measure.speed,
          phase: 0,
          weight: measure.weight,
          skate: measure.feet.skate,
          leashClamps: 0,
          enabled: true,
          skateContact: measure.feet.skate,
          skateContactPeak: measure.skatePeak,
          attention: measure.attention,
          arrivalTolerance: host.arrivalTolerance,
          goalEnd: host.goalEnd,
          posed: null,
        },
        loadedModelKey: snapshot.modelKey,
        stageModel,
        characterPlacement: snapshot.placement,
        director: director && { ...director, clockOffsetMs: diagnostics.directorClockOffsetMs, centerY: null },
        world: world && stageModel
          ? {
              unitsPerDip: world.calibration.unitsPerDip,
              floorRowDip: world.calibration.floorRowDip,
              ground: { minX: world.ground.minX, maxX: world.ground.maxX },
              homeX: world.homeX,
              characterHeightDip: stageModel.height / world.calibration.unitsPerDip,
              originX: world.calibration.originX,
              reach: world.row?.slots.map(slot => ({ minX: slot.ground.minX, maxX: slot.ground.maxX })) ?? null,
            }
          : null,
      })
    },
  }
}

export type TravelStage = ReturnType<typeof createTravelStageHost>
