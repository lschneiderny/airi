import type { MotionLibrary, Vec3 } from '@proj-airi/motion-library'

import type { BodyActionRequest, BodyDirectorInput, BodyDirectorMemory } from '../director'
import type { LibraryIntent, LibraryPerformerFrame } from './performer'

import { decideBody, initialBodyDirectorMemory, NO_BODY_REFRACTORY, NO_WORLD_BODY_INPUT } from '../director'
import { createLibraryPerformer } from './performer'

/** A cue of a controlled library trial, at scene seconds, in leg lengths. */
export type LibraryTrialCue
  = | { at: number, kind: 'goal', x: number, urgency: number }
    | { at: number, kind: 'wave', target: Vec3, accentIn?: number }

export interface LibraryTrialOptions {
  library: MotionLibrary
  seed: number
  start: { x: number, z: number, yaw: number, restPhase: number }
  cues: readonly LibraryTrialCue[]
}

export interface LibraryTrialFrame extends LibraryPerformerFrame {
  /** What the director asked for this frame. */
  directed: { goalX: number | null, urgency: number, action: string | null }
}

/** The clip id the director accepts for a directed wave; the performer picks the hand. */
export const WAVE_CLIP_ID = 'wave'

/**
 * A controlled scene through the shared body director and the library performer: goal cues become the director's
 * debug walk goals on her stage line, wave cues become gesture requests it accepts while she walks, and the performer
 * realises its intent. The stage line is the world X axis in leg lengths, so the result does not depend on the rig.
 */
export function createLibraryTrial(options: LibraryTrialOptions) {
  const performer = createLibraryPerformer({ library: options.library, seed: options.seed, start: options.start })
  const cues = [...options.cues].sort((a, b) => a.at - b.at)
  let memory: BodyDirectorMemory = initialBodyDirectorMemory
  let time = 0
  let goalSeq = 0
  let actionSeq = 0
  let debugGoal: BodyDirectorInput['debugGoal'] = null
  let actionRequest: BodyActionRequest | null = null
  let waveRequest: LibraryIntent['wave'] = null
  let pendingTarget: { target: Vec3, accentIn?: number } | null = null
  let lastPlayedSeq = 0
  let rootX = options.start.x
  let walking = false

  function step(dt: number): LibraryTrialFrame {
    time += dt
    for (const cue of cues) {
      if (cue.at > time - dt && cue.at <= time) {
        if (cue.kind === 'goal') {
          debugGoal = { seq: ++goalSeq, x: cue.x, urgency: cue.urgency }
        }
        else {
          actionRequest = { seq: ++actionSeq, clipId: WAVE_CLIP_ID, kind: 'gesture', layer: 'upper', loop: false, durationMs: 2600, source: 'debug' }
          pendingTarget = { target: cue.target, accentIn: cue.accentIn }
        }
      }
    }
    const input: BodyDirectorInput = {
      ...NO_WORLD_BODY_INPUT,
      nowMs: time * 1000,
      performance: { mode: 'idle' },
      away: false,
      slots: { sit: false, sleep: false },
      attend: { untilMs: null, touchSeq: 0, chatSeq: 0, chatOpenSeq: 0 },
      actionRequest,
      actionFeedback: null,
      refractory: NO_BODY_REFRACTORY,
      dragging: false,
      idle: { settled: false, asleep: false },
      ground: { minX: -100, maxX: 100 },
      rootX,
      homeX: options.start.x,
      locomotionMode: walking ? 'walking' : 'idle',
      debugGoal,
      legLength: 1,
      seed: options.seed,
    }
    const decision = decideBody(input, memory)
    memory = decision.memory
    const { locomotion, action } = decision.intent
    // A gesture the director accepted plays once per request; the performer chooses which hand.
    if (action && action.clipId === WAVE_CLIP_ID && action.phase === 'playing' && action.seq > lastPlayedSeq && pendingTarget) {
      lastPlayedSeq = action.seq
      waveRequest = { seq: action.seq, ...pendingTarget }
      pendingTarget = null
    }
    const intent: LibraryIntent = {
      goal: locomotion.goalX === null ? null : { x: locomotion.goalX, z: 0, urgency: locomotion.urgency },
      wave: waveRequest,
    }
    const frame = performer.step(dt, intent)
    rootX = frame.pose.root[0]
    walking = frame.travel.id !== 'idle-breathe'
    return { ...frame, directed: { goalX: locomotion.goalX, urgency: locomotion.urgency, action: action?.clipId ?? null } }
  }

  return { step }
}
