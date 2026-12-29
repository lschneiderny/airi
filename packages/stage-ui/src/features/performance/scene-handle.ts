import type { PerformerCapabilities } from '@proj-airi/character-mind'
import type { LibraryActLabel } from '@proj-airi/motion-driver-humanoid/acting'
import type { StreamingControlGesture } from '@proj-airi/pipelines-audio'
import type { TachieEmotion } from '@proj-airi/stage-ui-tachie'

import type { ListedAction } from '../../composables/performance/stage-tools'
import type { StagePerformanceConductor } from '../../composables/performance/use-stage-performance-conductor'
import type { EmotionPayload } from '../../constants/emotions'
import type { ActionToolPort } from '../../tools/action'
import type { BodyToolPort } from '../../tools/body'
import type { StagePerformanceRenderer } from './renderer'
import type { PerformanceMoodSnapshot } from './runtime-state'

import { isLibraryActLabel, LIBRARY_ACT_LABELS } from '@proj-airi/motion-driver-humanoid/acting'

import { Emotion, EMOTION_EmotionMotionName_value, EMOTION_VRMExpressionName_value } from '../../constants/emotions'

/** A performance cue with its origin; the turn id keeps speech-bound expressions inside their turn. */
export interface StageFeeling {
  emotion?: EmotionPayload
  /** An LLM-named expression from an ACT marker for the active renderer. */
  expression?: string
  source: 'act' | 'devtools'
  turnId?: string
  /** Set when the ACT also named a Live2D motion, which the stage already played. */
  motionHandled?: boolean
}

/** The conductor methods a cue can end in. The stage passes its conductor with each cue, since the conductor itself reads the handle. */
export type CueConductor = Pick<StagePerformanceConductor, 'emotion' | 'expression' | 'action'>

interface MotionCue {
  kind: 'motion'
  /** The model's own motion group. */
  group: string
}

interface ExposedActionCue {
  kind: 'exposed-action'
  /** Resolved by the scene against the clips the user exposed. */
  label: string
  /** The cue gesture of the same ACT, so a clip can supersede it. */
  gesture?: StreamingControlGesture
}

interface LibraryActCue {
  kind: 'library-act'
  label?: string
  /** A nod asks for the library nod when `label` names no library act. */
  gesture?: StreamingControlGesture
}

interface FeelingCue {
  kind: 'feeling'
  feeling: StageFeeling
}

/**
 * The one way a cue reaches the selected renderer. A renderer ignores a cue it does not support.
 *
 * Any cue can select another renderer while it plays, so read the handle again for each cue.
 */
export interface SceneCue {
  /** Whether this renderer plays motion groups and so played this one. */
  (cue: MotionCue, conductor: CueConductor): boolean
  (cue: ExposedActionCue | LibraryActCue, conductor: CueConductor): void
  /** Settles when the renderer has taken the feeling. Rejects when a selected VRM has no viewer. */
  (cue: FeelingCue, conductor: CueConductor): Promise<void>
}

/** What the selected renderer does for the stage beside its performance scene. These work without a mounted scene. */
export interface SceneOperations {
  cue: SceneCue
  /** The body tool port, or undefined without body support. */
  bodyPort: () => BodyToolPort | undefined
  /** The action tool port, or undefined without one. */
  actionPort: () => ActionToolPort | undefined
  /** The labeled clips of the renderer, exposed or not. */
  listActions: () => readonly ListedAction[]
  /** Whether the renderer can perform its listed actions now. */
  performsActions: () => boolean
  /** The Natural mood of the mounted model, or null when none runs. */
  mood: () => PerformanceMoodSnapshot | null
}

/** The stage's access to the selected renderer. */
export interface StageSceneHandle extends StagePerformanceRenderer, SceneOperations {}

/** The renderers behind the operations. Each is read when an operation runs, never earlier, so a reactive caller tracks it. */
export interface SceneOperationsOptions {
  /** The renderer selected now. */
  renderer: () => string | undefined
  /** The capabilities the selected renderer declares now. */
  capabilities: () => PerformerCapabilities
  /** Live2D takes motion groups and expression names without a mounted scene. */
  live2d: {
    playMotion: (group: string) => void
    executeExpression: (request: { name: string }) => Promise<unknown>
    mood: () => PerformanceMoodSnapshot | null | undefined
  }
  mmd: () => {
    setClassicEmotion: (emotion: Emotion, intensity: number) => void
    bodyPort: BodyToolPort | null
    actionPort: ActionToolPort
    listActions: () => readonly ListedAction[]
    getMood: () => PerformanceMoodSnapshot | null
  } | undefined
  vrm: () => { setExpression: (expression: string, intensity: number) => void, performAct: (label: LibraryActLabel) => boolean } | undefined
  /** The body tools of a VRM on the desktop stage; undefined elsewhere. */
  vrmBody: () => BodyToolPort | undefined
  /** Whether VRM Natural plays the model now. */
  vrmReady: () => boolean
  spine: () => { setEmotion: (emotion: Emotion, intensity: number) => void } | undefined
  tachie: () => { setEmotion: (emotion: TachieEmotion, intensity: number) => void } | undefined
}

/** The library acts VRM Natural offers ACT. VRM has no `perform_action` port yet, so the bow is offered as a gesture too. */
const vrmLibraryActions: readonly ListedAction[] = LIBRARY_ACT_LABELS.map(label => ({ label, kind: 'gesture', exposed: true }))

interface CueHandlers {
  motion: (group: string) => boolean
  exposedAction: (conductor: CueConductor, label: string, gesture?: StreamingControlGesture) => void
  libraryAct: (label?: string, gesture?: StreamingControlGesture) => void
  feeling: (feeling: StageFeeling, conductor: CueConductor) => Promise<void>
}

/** A renderer that supports no cue. */
const ignoredCues: CueHandlers = {
  motion: () => false,
  exposedAction: () => {},
  libraryAct: () => {},
  feeling: async () => {},
}

function sceneCue(supported: Partial<CueHandlers>): SceneCue {
  const handlers = { ...ignoredCues, ...supported }
  function play(cue: MotionCue, conductor: CueConductor): boolean
  function play(cue: ExposedActionCue | LibraryActCue, conductor: CueConductor): void
  function play(cue: FeelingCue, conductor: CueConductor): Promise<void>
  function play(cue: MotionCue | ExposedActionCue | LibraryActCue | FeelingCue, conductor: CueConductor): boolean | void | Promise<void> {
    switch (cue.kind) {
      case 'motion':
        return handlers.motion(cue.group)
      case 'exposed-action':
        return handlers.exposedAction(conductor, cue.label, cue.gesture)
      case 'library-act':
        return handlers.libraryAct(cue.label, cue.gesture)
      case 'feeling':
        // The handler's own promise: another await here would delay the stage's next queued feeling.
        return handlers.feeling(cue.feeling, conductor)
    }
  }
  return play
}

/**
 * Tachie archives only hold the nine original emotion images, so the newer stage emotions
 * show the nearest one: love as happy, flustered as awkward, and sleepy as neutral.
 */
function toTachieEmotion(name: Emotion): TachieEmotion {
  switch (name) {
    case Emotion.Love:
      return 'happy'
    case Emotion.Flustered:
      return 'awkward'
    case Emotion.Sleepy:
      return 'neutral'
    default:
      return name
  }
}

/** Creates the operations of every renderer once and returns the lookup by renderer name. */
export function createSceneOperations(options: SceneOperationsOptions): (renderer: string | undefined) => SceneOperations {
  /** Declared faces use the mind; upstream drivers keep their own motion and expression paths. */
  function faceFeeling(showEmotion: (emotion: EmotionPayload, motionHandled: boolean | undefined) => void) {
    return async ({ emotion, expression, source, turnId, motionHandled }: StageFeeling, conductor: CueConductor) => {
      if (emotion) {
        if (options.capabilities().face)
          conductor.emotion(emotion.name, emotion.intensity, source, turnId)
        else
          showEmotion(emotion, motionHandled)
      }
      // After the emotion, so an explicit expression replaces the auto pick for its slot. The emotion can select
      // another renderer, so this reads the renderer and its face again.
      if (expression) {
        if (options.capabilities().face)
          conductor.expression(expression, undefined, 'act', turnId)
        else if (options.renderer() === 'live2d')
          await options.live2d.executeExpression({ name: expression })
      }
    }
  }

  const none: SceneOperations = {
    cue: sceneCue({}),
    bodyPort: () => undefined,
    actionPort: () => undefined,
    listActions: () => [],
    performsActions: () => options.capabilities().body,
    // Every renderer but MMD answers with the mood of the Live2D scene, which is null while that scene is not mounted.
    mood: () => options.live2d.mood() ?? null,
  }
  const live2d: SceneOperations = {
    ...none,
    cue: sceneCue({
      motion: (group) => {
        options.live2d.playMotion(group)
        return true
      },
      feeling: faceFeeling((emotion, motionHandled) => {
        if (!motionHandled)
          options.live2d.playMotion(EMOTION_EmotionMotionName_value[emotion.name])
      }),
    }),
  }
  const mmd: SceneOperations = {
    ...none,
    cue: sceneCue({
      // The MMD scene resolves the label against the clips the user exposed; the gesture rides along so it can be superseded.
      exposedAction: (conductor, label, gesture) => conductor.action(label, gesture),
      feeling: faceFeeling(emotion => options.mmd()?.setClassicEmotion(emotion.name, emotion.intensity)),
    }),
    bodyPort: () => options.mmd()?.bodyPort ?? undefined,
    actionPort: () => options.mmd()?.actionPort,
    listActions: () => options.mmd()?.listActions() ?? [],
    mood: () => options.mmd()?.getMood() ?? null,
  }
  const vrm: SceneOperations = {
    ...none,
    bodyPort: () => options.vrmBody(),
    listActions: () => vrmLibraryActions,
    // VRM Natural performs library acts without declaring body; the animation mode performs none.
    performsActions: () => options.vrmReady(),
    cue: sceneCue({
      // VRM Natural plays the library acts itself; a cue nod is its library nod.
      libraryAct: (action, gesture) => {
        const label = action && isLibraryActLabel(action) ? action : gesture?.kind === 'nod' ? 'nod' : null
        if (label)
          options.vrm()?.performAct(label)
      },
      feeling: async ({ emotion }) => {
        if (!emotion)
          return
        // console.debug('VRM emotion anime: ', ctx.data)
        const value = EMOTION_VRMExpressionName_value[emotion.name]
        if (!value)
          return

        await options.vrm()!.setExpression(value, emotion.intensity)
      },
    }),
  }
  const spine: SceneOperations = {
    ...none,
    cue: sceneCue({
      feeling: async ({ emotion }) => {
        if (emotion)
          options.spine()?.setEmotion(emotion.name, emotion.intensity)
      },
    }),
  }
  const tachie: SceneOperations = {
    ...none,
    cue: sceneCue({
      feeling: async ({ emotion }) => {
        if (emotion)
          options.tachie()?.setEmotion(toTachieEmotion(emotion.name), emotion.intensity)
      },
    }),
  }

  return (renderer) => {
    switch (renderer) {
      case 'live2d':
        return live2d
      case 'mmd':
        return mmd
      case 'vrm':
        return vrm
      case 'spine':
        return spine
      case 'tachie':
        return tachie
      default:
        return none
    }
  }
}
