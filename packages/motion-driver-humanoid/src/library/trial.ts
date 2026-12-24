import type { MotionLibrary, Vec3 } from '@proj-airi/motion-library'

import type { LibraryStyle } from '../acting'
import type { BodyActionFeedback, BodyActionRequest, BodyDirectorInput, BodyDirectorMemory } from '../director'
import type { TouchRegion } from './matching'
import type { LibraryActRequest, LibraryIntent, LibraryPerformerFrame, LibraryStress } from './performer'

import { libraryActOfClip } from '../acting'
import { decideBody, initialBodyDirectorMemory, NO_BODY_REFRACTORY, NO_WORLD_BODY_INPUT } from '../director'
import { libraryActRequest } from './acts'
import { createLibraryPerformer } from './performer'

/** A stress of a trial's speech, scene seconds. Its `id` is its own in the whole trial. */
export type LibraryTrialStress = Omit<LibraryStress, 'in'> & { at: number }

/** A cue of a controlled library trial, at scene seconds, in leg lengths. */
export type LibraryTrialCue
  = | { at: number, kind: 'goal', x: number, urgency: number }
    | { at: number, kind: 'wave', target: Vec3, accentIn?: number }
    | { at: number, kind: 'nod' | 'bow', accentIn?: number }
    /** A touch reaches the performer at once; the director only notes that she was touched. */
    | { at: number, kind: 'touch', region: TouchRegion }
    /** Ordinary attention: she looks at `target` until `until`, scene seconds. */
    | { at: number, kind: 'look', target: Vec3, until: number }
    /**
     * She speaks: her first sound could play at `at`, and her speech's stresses fall at `accents`, scene seconds as the
     * audio holds them, until `until`. The trial grants the opening lead-in her first beat asks for, up to the limit,
     * and delays the whole utterance by it, as the app's playback does.
     */
    | { at: number, kind: 'speak', accents: readonly LibraryTrialStress[], until: number }
    /** Her speech changes while she speaks: the stresses still to come, scene seconds before the lead-in. One that moved keeps its id. */
    | { at: number, kind: 'retime', accents: readonly LibraryTrialStress[] }
    /** Her speech stops early, as an interruption stops it. */
    | { at: number, kind: 'stop-speech' }

export interface LibraryTrialOptions {
  library: MotionLibrary
  seed: number
  start: { x: number, z: number, yaw: number, restPhase: number }
  cues: readonly LibraryTrialCue[]
  style?: LibraryStyle
  /** The most opening lead-in speech may take, seconds: the app's `SPEECH_LEAD_LIMIT_MS`. 0.15 when absent. */
  speechLeadLimit?: number
}

export interface LibraryTrialFrame extends LibraryPerformerFrame {
  /** What the director asked for this frame. */
  directed: { goalX: number | null, urgency: number, action: string | null }
  /** The lead-in granted to speech that began this frame, seconds; null on every other frame. */
  speechLead: number | null
  /** Whether she speaks this frame: from her first sound, after its lead-in, to the end of her speech. */
  speaking: boolean
}

/**
 * A controlled scene through the shared body director and the library performer: goal cues become the director's
 * debug walk goals on her stage line, act cues become action requests it accepts (a bow as a full-body action), touch
 * cues reach the performer and the director's touch count, look cues are ordinary attention, and the performer
 * realises its intent. The stage line is the world X axis in leg lengths, so the result does not depend on the rig.
 */
export function createLibraryTrial(options: LibraryTrialOptions) {
  const performer = createLibraryPerformer({ library: options.library, seed: options.seed, start: options.start, style: options.style })
  const cues = [...options.cues].sort((a, b) => a.at - b.at)
  let memory: BodyDirectorMemory = initialBodyDirectorMemory
  let time = 0
  let goalSeq = 0
  let actionSeq = 0
  let debugGoal: BodyDirectorInput['debugGoal'] = null
  let actionRequest: BodyActionRequest | null = null
  let actRequest: LibraryActRequest | null = null
  let pendingAct: LibraryTrialCue | null = null
  let touchSeq = 0
  /** Requests to the performer in the order they reach it, whichever path they came by. */
  let performerSeq = 0
  let look: { target: Vec3, until: number } | null = null
  let lastPlayedSeq = 0
  /** The director's action the performer plays, and whether its act has shown yet; it reports back as a host does. */
  let playing: { seq: number, shown: boolean } | null = null
  let feedback: BodyActionFeedback | null = null
  let rootX = options.start.x
  let walking = false
  /** Her speech: the lead-in it took, when its first sound plays, its stresses in trial seconds and when it ends. */
  let speech: { seq: number, lead: number, onset: number, accents: LibraryTrialStress[], until: number } | null = null
  let speechSeq = 0
  const leadLimit = options.speechLeadLimit ?? 0.15

  function step(dt: number): LibraryTrialFrame {
    time += dt
    let speechLead: number | null = null
    for (const cue of cues) {
      if (cue.at > time - dt && cue.at <= time) {
        if (cue.kind === 'speak') {
          const lead = Math.min(leadLimit, performer.speechLead(cue.accents.map(accent => ({ in: accent.at - time, strength: accent.strength })), leadLimit))
          speechLead = lead
          speech = { seq: ++speechSeq, lead, onset: time + lead, accents: cue.accents.map(accent => ({ ...accent, at: accent.at + lead })), until: cue.until + lead }
        }
        else if (cue.kind === 'retime') {
          if (speech)
            speech = { ...speech, seq: ++speechSeq, accents: cue.accents.map(accent => ({ ...accent, at: accent.at + speech!.lead })) }
        }
        else if (cue.kind === 'stop-speech') {
          if (speech)
            performer.cancelSpeech()
          speech = null
        }
        else if (cue.kind === 'goal') {
          debugGoal = { seq: ++goalSeq, x: cue.x, urgency: cue.urgency }
        }
        else if (cue.kind === 'touch') {
          touchSeq += 1
          actRequest = { seq: ++performerSeq, kind: 'touch', region: cue.region }
        }
        else if (cue.kind === 'look') {
          look = { target: cue.target, until: cue.until }
        }
        else {
          actionRequest = libraryActRequest(options.library, cue.kind, ++actionSeq, 'debug')
          pendingAct = cue
        }
      }
    }
    const input: BodyDirectorInput = {
      ...NO_WORLD_BODY_INPUT,
      nowMs: time * 1000,
      performance: { mode: 'idle' },
      away: false,
      speaking: speech !== null && time >= speech.onset,
      slots: { sit: false, sleep: false },
      attend: { untilMs: null, touchSeq, chatSeq: 0, chatOpenSeq: 0 },
      actionRequest,
      actionFeedback: feedback,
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
    // An act the director accepted plays once per request; the performer chooses the track.
    if (action && libraryActOfClip(action.clipId) !== null && action.phase === 'playing' && action.seq > lastPlayedSeq && pendingAct) {
      lastPlayedSeq = action.seq
      const cue = pendingAct
      if (cue.kind === 'wave')
        actRequest = { seq: ++performerSeq, kind: 'wave', target: cue.target, accentIn: cue.accentIn }
      else if (cue.kind === 'nod')
        actRequest = { seq: ++performerSeq, kind: 'nod', accentIn: cue.accentIn }
      else if (cue.kind === 'bow')
        actRequest = { seq: ++performerSeq, kind: 'bow' }
      pendingAct = null
      playing = { seq: action.seq, shown: false }
    }
    if (look && time > look.until)
      look = null
    if (speech && time > speech.until)
      speech = null
    const intent: LibraryIntent = {
      goal: locomotion.goalX === null ? null : { x: locomotion.goalX, z: 0, urgency: locomotion.urgency },
      act: actRequest,
      look: look && { target: look.target },
      speech: speech && { seq: speech.seq, accents: speech.accents.map(({ id, at, strength }) => ({ id, in: at - time, strength })) },
    }
    const frame = performer.step(dt, intent)
    if (playing) {
      if (frame.events.some(event => event.kind === 'fallback' && event.reason === 'no-act-for-request')) {
        feedback = { seq: playing.seq, state: 'failed' }
        playing = null
      }
      else if (frame.act) {
        playing.shown = true
      }
      else if (playing.shown) {
        feedback = { seq: playing.seq, state: 'finished' }
        playing = null
      }
    }
    rootX = frame.pose.root[0]
    walking = frame.travel.id.startsWith('walk-') || frame.travel.id.startsWith('step-') || frame.travel.id.startsWith('turn-')
    return { ...frame, directed: { goalX: locomotion.goalX, urgency: locomotion.urgency, action: action?.clipId ?? null }, speechLead, speaking: speech !== null && time >= speech.onset }
  }

  return { step }
}
