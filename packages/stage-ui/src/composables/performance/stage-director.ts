import type { NormalizedActPayload, StreamingControlEmotionPayload, StreamingControlLook } from '@proj-airi/pipelines-audio'
import type { PerformanceCueAttention } from '@proj-airi/stage-shared/performance-state'

import type { CueConductor, SceneOperations } from '../../features/performance/scene-handle'
import type { StagePerformanceConductor } from './use-stage-performance-conductor'

/** Attention that an ACT cue's `look` asked for, with the turn that asked. */
export interface StageLook {
  turnId: string | undefined
  attention: PerformanceCueAttention
}

/** The emotion and expression of one ACT cue, for the host to play. */
export interface ActFeeling {
  emotion?: StreamingControlEmotionPayload
  expression?: string
  source: 'act'
  turnId: string | undefined
  /** Set when the cue also named a motion group that the renderer played. */
  motionHandled: boolean
}

export interface StageDirectorHost {
  /** The one look value. The director writes it and the host reads it; each `look` writes a new object. */
  look: { value: StageLook | null }
  conductor: CueConductor & Pick<StagePerformanceConductor, 'gesture' | 'syncActiveTurns'>
  /** The renderer selected now, read again for each cue. A host without renderer cues leaves it out. */
  scene?: () => Pick<SceneOperations, 'cue'>
  /** Delivers a feeling. The host chooses to queue it or to play it at once. */
  feel: (feeling: ActFeeling) => void
}

const attentionByLook: Record<StreamingControlLook, PerformanceCueAttention> = {
  you: 'camera',
  screen: 'screen',
  away: 'aside',
}

/**
 * Decides which calls one ACT cue makes and in which order, and how long its look lasts. Every call is synchronous.
 * It has no Vue or Pinia import and holds no listener or timer, so it needs no cleanup.
 */
export class StageDirector {
  constructor(private readonly host: StageDirectorHost) {}

  /** Plays a normalized ACT cue. The host has already checked that the cue may move the character on stage. */
  act(act: NormalizedActPayload, turnId?: string) {
    const { look, conductor, scene, feel } = this.host
    if (act.look) {
      look.value = { turnId, attention: attentionByLook[act.look] }
    }
    else if (look.value && look.value.turnId !== turnId) {
      // A cue from another turn never carries its gaze over.
      look.value = null
    }
    const motionHandled = act.motion ? scene?.().cue({ kind: 'motion', group: act.motion }, conductor) ?? false : false
    // The mind hears it under every driver; the conductor plays its answer under the Natural driver of Live2D and MMD only.
    if (act.gesture)
      conductor.gesture(act.gesture.kind, act.gesture.count, 'act', turnId)
    if (act.action)
      scene?.().cue({ kind: 'exposed-action', label: act.action, gesture: act.gesture }, conductor)
    scene?.().cue({ kind: 'library-act', label: act.action, gesture: act.gesture }, conductor)
    if (act.emotion || act.expression)
      feel({ emotion: act.emotion, expression: act.expression, source: 'act', turnId, motionHandled })
  }

  /** Ends the look and the speech leases of each turn that is not among `turnIds`, the look first. */
  syncTurns(turnIds: readonly string[]) {
    const { look, conductor } = this.host
    const lookTurnId = look.value?.turnId
    if (look.value && (lookTurnId === undefined || !turnIds.includes(lookTurnId)))
      look.value = null
    conductor.syncActiveTurns(turnIds)
  }
}
