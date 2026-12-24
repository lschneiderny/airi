import type { LibraryTrialCue, LibraryTrialFrame } from '@proj-airi/motion-driver-humanoid/library'
import type { Foot, Vec3 } from '@proj-airi/motion-library'

export const HZ = 60
/** Seconds she rests before scene time 0. Cue times are scene times. */
export const WARMUP_SECONDS = 1

export const SCENES = ['default', 'performance', 'bow', 'idle'] as const
export type Scene = typeof SCENES[number]
/**
 * Speech in the performance scene: none (the issue 371 scene with its acts), the three phrases from 17.4 s, the phrases
 * with stresses that move while she speaks, the phrases stopped during a beat's preparation, and the phrases whose last
 * stresses arrive with little warning.
 */
export const SPEECH = ['none', 'phrases', 'retimed', 'interrupted', 'late'] as const
export type Speech = typeof SPEECH[number]
/** Scene seconds at which her first phrase could start, and how long the three phrases last. */
export const PHRASES_AT = 17.4
export const PHRASES_SECONDS = 10.55
/** The stresses of the qa:motion3d performance scenario's three phrases: seconds after the first could start, strength. */
export const PHRASE_STRESSES: readonly (readonly [number, number])[] = [
  [0.58, 0.79],
  [1.32, 0.51],
  [2.25, 0.7],
  [3.74, 0.62],
  [4.83, 0.92],
  [5.49, 0.52],
  [6.21, 0.65],
  [7.83, 0.73],
  [8.78, 0.54],
  [9.94, 0.87],
]

/** The trial options its cue script reads. */
export interface TrialScene {
  scene: Scene
  speech: Speech
  /** Leg lengths along her stage line to the scene's goal. */
  distance: number
  urgency: number
  goalAt: number
  waveAt: number
  waveSide: 'right' | 'left' | 'none'
}

/**
 * She starts at the origin facing +X along her stage line; her right is +Z, toward the camera. The camera stands at
 * about (x, 1.5, 8) in leg lengths: the viewer she turns to.
 */
export function trialCues(options: TrialScene): LibraryTrialCue[] {
  const at = (time: number) => WARMUP_SECONDS + time
  if (options.scene === 'performance') {
    // The spec's 30-second performance with ordinary attention: no gaze is forced, and the director plays every act.
    const viewer: Vec3 = [options.distance, 1.5, 8]
    const walk: LibraryTrialCue[] = [
      { at: at(2.25), kind: 'look', target: [2, 1.4, 3], until: at(4) },
      { at: at(4.25), kind: 'goal', x: options.distance, urgency: options.urgency },
      { at: at(8.38), kind: 'look', target: [1, 1.5, 3.5], until: at(9.4) },
      { at: at(12.5), kind: 'look', target: viewer, until: at(30) },
    ]
    if (options.speech === 'none') {
      return [
        ...walk,
        { at: at(17.6), kind: 'nod' },
        { at: at(19.8), kind: 'wave', target: viewer },
        { at: at(25), kind: 'touch', region: 'right' },
        { at: at(28.3), kind: 'nod' },
      ]
    }
    // The spec's three phrases from 17.4 s, with the stresses of the qa:motion3d performance scenario, then the nod.
    const stress = (id: string, offset: number, strength: number) => ({ id, at: at(PHRASES_AT + offset), strength })
    const phrases = PHRASE_STRESSES.map(([offset, strength], index) => stress(`${index}`, offset, strength))
    const speech: LibraryTrialCue[] = []
    if (options.speech === 'late') {
      // She opens on a stress 0.12 s in, sooner than a beat can prepare, so her first sound waits for the rest of its
      // preparation. The third phrase's stresses become known only as it starts, the first with 0.15 s of warning.
      const opening = [stress('opening', 0.12, 0.79), ...phrases.slice(1).filter(accent => accent.at < at(PHRASES_AT + 7.5))]
      speech.push({ at: at(PHRASES_AT), kind: 'speak', accents: opening, until: at(PHRASES_AT + PHRASES_SECONDS) })
      speech.push({ at: at(PHRASES_AT + 7.83 - 0.15), kind: 'retime', accents: phrases.filter(accent => accent.at >= at(PHRASES_AT + 7.5)) })
    }
    else {
      speech.push({ at: at(PHRASES_AT), kind: 'speak', accents: phrases, until: at(PHRASES_AT + PHRASES_SECONDS) })
    }
    if (options.speech === 'retimed') {
      // While the second phrase's first beat prepares, the line is rephrased: its stresses move, one goes and one comes.
      speech.push({ at: at(PHRASES_AT + 3.55), kind: 'retime', accents: [stress('3', 3.86, 0.62), stress('4', 4.62, 0.92), stress('new', 5.55, 0.6), stress('6', 6.21, 0.65), ...phrases.filter(accent => accent.at >= at(PHRASES_AT + 7.5))] })
    }
    if (options.speech === 'interrupted') {
      // Stopped while the beat for the second phrase's second stress prepares.
      speech.push({ at: at(PHRASES_AT + 4.6), kind: 'stop-speech' })
    }
    return [...walk, ...speech, { at: at(28.3), kind: 'nod' }]
  }
  if (options.scene === 'bow') {
    // A bow at rest, and a goal that arrives during it and waits for it to end.
    return [{ at: at(1), kind: 'bow' }, { at: at(1.6), kind: 'goal', x: 3, urgency: 0.5 }]
  }
  if (options.scene === 'idle') {
    // A long rest with the odd look, touch, nod and bow, to show holds, rest changes and repetition.
    const viewer: Vec3 = [0, 1.5, 8]
    return [
      { at: at(10), kind: 'look', target: [3, 1.5, 4], until: at(13) },
      { at: at(18), kind: 'look', target: viewer, until: at(24) },
      { at: at(25), kind: 'touch', region: 'head' },
      { at: at(40), kind: 'look', target: [3, 1.4, -4], until: at(42) },
      { at: at(50), kind: 'nod' },
      { at: at(60), kind: 'touch', region: 'left' },
      { at: at(70), kind: 'bow' },
      { at: at(80), kind: 'wave', target: viewer },
    ]
  }
  const list: LibraryTrialCue[] = [{ at: at(options.goalAt), kind: 'goal', x: options.distance, urgency: options.urgency }]
  if (options.waveSide !== 'none')
    list.push({ at: at(options.waveAt), kind: 'wave', target: [options.distance * 0.75, 1.5, options.waveSide === 'right' ? 3 : -3] })
  return list
}

/** Where the scene asks her to end: at its last goal, or where she started when it sets none. */
export function lastGoal(list: readonly LibraryTrialCue[]): number {
  return [...list].reverse().find(cue => cue.kind === 'goal')?.x ?? 0
}

export interface Strike { index: number, time: number, foot: Foot }

/** Each heel landing of the scene, by scene frame index and time: the support events a reversal is aligned to. */
export function heelStrikes(frames: readonly { time: number, pose: LibraryTrialFrame['pose'] }[]): Strike[] {
  const strikes: Strike[] = []
  const seen: Record<Foot, number | null> = { left: null, right: null }
  frames.forEach((frame, index) => {
    for (const foot of ['left', 'right'] as const) {
      const contact = frame.pose.contacts[foot]
      if (contact && contact.id !== seen[foot] && contact.pivot === 'heel')
        strikes.push({ index, time: frame.time, foot })
      seen[foot] = contact?.id ?? seen[foot]
    }
  })
  return strikes
}

/**
 * A cue time that the trial delivers on scene frame `index`: a cue lands on the update whose time span holds it, so
 * the middle of that span is safe from float rounding.
 */
export function cueTimeOf(index: number): number {
  return (WARMUP_SECONDS * HZ + index + 0.5) / HZ
}
