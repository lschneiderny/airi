import type { MotionScenarioClass } from '@proj-airi/motion-driver-humanoid/motion-trace'
import type { CueGestureKind } from '@proj-airi/motion-driver-natural/cue-gestures'
import type { IdleBehaviourKind } from '@proj-airi/motion-driver-natural/idle-activities'
import type { RandomStream } from '@proj-airi/motion-driver-natural/random'
import type { Band, PerformanceEmotion } from '@proj-airi/stage-shared/expression-performance'
import type { PerformanceMode } from '@proj-airi/stage-shared/performance-state'

import type { Motion3dIdleDrive } from './idle-drive'

import { WALK_URGENCY } from '@proj-airi/motion-driver-humanoid/types'
import { createRandomStream, deriveSeed } from '@proj-airi/motion-driver-natural/random'
import { PERFORMANCE_EMOTIONS } from '@proj-airi/stage-shared/expression-performance'

import { QA_DRIVE_AWAY, QA_DRIVE_CUED, QA_DRIVE_PRESENT } from './idle-drive'

export interface Motion3dScenario {
  /** Timeline version; a new version changes the cues, so traces of an older version are no longer its reference. */
  version: 1 | 2 | 3 | 4 | 5
  id: string
  class: MotionScenarioClass
  /** Simulated and discarded before scoring. */
  warmupSeconds: number
  /** Default scored length; --seconds overrides it, up to `maxSeconds`. */
  seconds: number
  /** Longest scored length the runner accepts; 120 s when omitted, 600 s for the idle-class scenarios (owner decision O1). */
  maxSeconds?: number
  /** Shortest scored length the runner accepts; any length with a frame when omitted. */
  minSeconds?: number
  /**
   * Records a `stance:<reason>` marker whenever the stance director's reason changes, from the first frame. Off unless
   * set, so the traces of scenarios that predate the marker stay byte-identical.
   */
  recordStance?: boolean
  /**
   * Natural's idle drive for the whole run, set before the first frame, so the idle scheduler runs and its start and
   * end reports are recorded as `idle:<kind>:<start|end>` markers. Unset leaves the scheduler inert, so the traces of
   * scenarios without a drive stay byte-identical. `--acts off` sets no drive.
   */
  idleDrive?: Motion3dIdleDrive
  /** The character mind hears music for the whole run: the runner sends it a `music` stimulus before the first frame. */
  music?: true
  /**
   * A detector's beats for the whole run, from the first warm-up frame: the runner hands each to Natural through the
   * MMD adapter at its frame (`scriptBeats`). Unset sends none, so the traces of scenarios without beats stay the same.
   */
  beats?: Motion3dBeats
  /** Pure timeline in seconds from scoring start; negative times are warm-up. */
  timeline: (seed: number, seconds: number) => Motion3dCue[]
}

export type Motion3dCue
  /**
   * A directed look holds the target over travel until the next gaze cue.
   * Gaze cursor is in head widths: x=3*sin(yaw), y=3*sin(pitch).
   * Targets are three head widths from the head; yaw/pitch are in [-90,90].
   * Reconstruct degrees as yaw=asin(x/3)*180/pi, pitch=asin(y/3)*180/pi,
   * then use design 10.1's world-point formula.
   * A zero cursor explicitly targets forward; null clears the target.
   */
  = | { at: number, kind: 'gaze', cursor: { x: number, y: number } | null, directed?: boolean }
    | { at: number, kind: 'voice', seconds: number, envelope: number[], emphasis: { at: number, strength: number }[] }
    | { at: number, kind: 'emotion', emotion: PerformanceEmotion, band: Band, trialId?: string }
    | { at: number, kind: 'placebo', trialId: string }
    | { at: number, kind: 'gesture', gesture: CueGestureKind, count?: number }
    /** A poke at a region-relative point, x and y from -1 to 1; only the head is petted, and the pet holds its hand at the start's point. */
    | { at: number, kind: 'touch', touch: 'poke', region: 'head' | 'body', x: number, y: number }
    | { at: number, kind: 'touch', touch: 'pet-start' | 'pet-end', region: 'head', x: number, y: number }
    | { at: number, kind: 'goal', x: number | null, urgency: number }
    /** Recorded as a `mode` event naming the mode, or `away` while the user is away. */
    | { at: number, kind: 'activity', mode: PerformanceMode, away?: boolean }
    | { at: number, kind: 'marker', label: string }
    /** User energy handed to Natural and the body, 0-1; the runner starts at 0.5. */
    | { at: number, kind: 'energy', level: number }
    /**
     * The mood the body reads from here on instead of Natural's, as `--mood` holds one for a whole run: valence and
     * arousal in [-1, 1], tension in [0, 1]. Recorded as a `mood:<valence>,<arousal>,<tension>` marker.
     */
    | { at: number, kind: 'mood', mood: Motion3dMood }
    /**
     * The chat panel at a point in head widths, as the gaze cursor; `unfold` reports a reply unfolding, the app's case
     * while she answers, so Natural glances at it. Null hides the chat.
     */
    | { at: number, kind: 'chat', target: { x: number, y: number } | null, unfold: boolean }
    /** The runner's synthetic right-arm clip starts or ends as the app's upper clip layer, with that layer's fade. */
    | { at: number, kind: 'clip-claim' | 'clip-release' }
    /** The run's character mind is asked to play this idle act, as the motion lab's buttons ask it (recorded as `play:<act>`). */
    | { at: number, kind: 'idle-play', act: IdleBehaviourKind }
    /**
     * From here to the end of the run the runner holds every bone the skeleton places, and her place on the ground,
     * where they are, so only the simulated bones still move (recorded as a `hold` marker).
     */
    | { at: number, kind: 'hold' }
    /**
     * While she is held, the upper body (`上半身`) turns this many more degrees about its own Z axis in one frame and holds
     * there, with no physics reset (recorded as a `hold-turn:<degrees>` marker). Needs an earlier `hold` cue.
     */
    | { at: number, kind: 'hold-turn', degrees: number }

/**
 * Facts of a spoken voice as the app's lip-sync level hands it to the body. A voiced run is a stretch with the mouth
 * open and a silence a stretch with it closed; a peak is a local maximum of the level inside a voiced run, `dipShare`
 * the lowest level between two peaks as a share of the lower one, `dipWidth` the share of the time between two peaks
 * the level is under halfway down that dip, and `dipWithGap` the rank correlation of a dip's share with the time
 * between its peaks. Each row holds the 5th, 25th, 50th, 75th and 95th percentile and `dipWidth` the median.
 * `lab:motion3d talk voice-fit` reads them from recorded voices and writes them to lab-tools'
 * `fixtures/motion3d/talk-voice-v1.json`; a lab-tools test holds this copy equal to that file.
 */
export const TALK_VOICE = {
  voicedSeconds: [0.217, 0.733, 1.25, 2.267, 5.25],
  silentSeconds: [0.033, 0.15, 0.383, 0.883, 5.299],
  peakGapSeconds: [0.117, 0.183, 0.25, 0.317, 0.5],
  peakLevel: [0.392, 0.576, 0.653, 0.689, 0.7],
  dipShare: [0.264, 0.562, 0.722, 0.833, 0.918],
  dipWidth: 0.357,
  dipWithGap: -0.548,
} as const

/**
 * A spoken turn's length in seconds at the same five percentiles: the word counts of the 1,193 saved model replies
 * under lab-tools' `model-eval/sets` (6, 13, 22, 41 and 128 words) at 2.5 words a second, a usual speaking rate that
 * is not measured on the app's voice.
 */
export const TALK_TURN_SECONDS = [2.4, 5.2, 8.8, 16.4, 51.2] as const

/**
 * The power of a cosine dip that spends `TALK_VOICE.dipWidth` of the time between two peaks under halfway down: a
 * cosine dip spends half of it there, and a measured dip is narrower.
 */
const TALK_DIP_SHAPE = Math.log(0.5) / Math.log((1 - Math.cos(Math.PI * (1 - TALK_VOICE.dipWidth))) / 2)

/** The shares of a distribution `TALK_VOICE` holds a value for. */
const TALK_SHARES = [0.05, 0.25, 0.5, 0.75, 0.95]

/**
 * A draw from a row of `TALK_VOICE`: the value at a seeded share between `from` and `to`, straight lines between the
 * row's percentiles, so no draw leaves the middle nine tenths of what was measured.
 */
function drawTalk(row: readonly number[], random: RandomStream, from = 0.05, to = 0.95): number {
  return talkValue(row, from + (to - from) * random())
}

/** The value of a row of `TALK_VOICE` at a share of its distribution. */
function talkValue(row: readonly number[], share: number): number {
  const upper = Math.max(1, TALK_SHARES.findIndex(at => at >= share))
  const span = (share - TALK_SHARES[upper - 1]) / (TALK_SHARES[upper] - TALK_SHARES[upper - 1])
  return row[upper - 1] + (row[upper] - row[upper - 1]) * span
}

/**
 * A voice cue that sounds like a spoken turn of about `target` seconds: voiced runs with silences between them, and in
 * each run peaks a drawn gap apart at drawn levels, the level falling between two peaks to a drawn share of the lower.
 * The level eases between those points on half a cosine, and from and to a closed mouth at a run's ends. Silences are
 * drawn up to their 75th percentile: the longer ones measured are a speaker's pauses for thought, which a synthesized
 * reply does not make. It labels no peak, so it records no `emphasis` event.
 */
function talkVoiceCue(at: number, target: number, random: RandomStream): Extract<Motion3dCue, { kind: 'voice' }> {
  /** The level's peaks in seconds from the cue, each with the level the dip after it falls to; a run's last has none. */
  const runs: { start: number, end: number, peaks: { t: number, level: number, dip: number }[] }[] = []
  let t = 0
  for (;;) {
    const end = t + Math.min(drawTalk(TALK_VOICE.voicedSeconds, random), target - t)
    const peaks = [{ t: t + Math.min(end - t, drawTalk(TALK_VOICE.peakGapSeconds, random)) / 2, level: drawTalk(TALK_VOICE.peakLevel, random), dip: 0 }]
    for (;;) {
      const last = peaks[peaks.length - 1]
      const share = 0.05 + 0.9 * random()
      const gap = talkValue(TALK_VOICE.peakGapSeconds, share)
      if (last.t + gap > end - TALK_VOICE.peakGapSeconds[0] / 2)
        break
      const level = drawTalk(TALK_VOICE.peakLevel, random)
      // A long gap goes with a deep dip: the dip takes the gap's share from the other end this often, so the two have the measured rank correlation.
      const dip = random() < -TALK_VOICE.dipWithGap ? talkValue(TALK_VOICE.dipShare, 1 - share) : drawTalk(TALK_VOICE.dipShare, random)
      last.dip = Math.min(last.level, level) * dip
      peaks.push({ t: last.t + gap, level, dip: 0 })
    }
    runs.push({ start: t, end, peaks })
    const silence = drawTalk(TALK_VOICE.silentSeconds, random, 0.05, 0.75)
    t = end
    if (target - end - silence < TALK_VOICE.voicedSeconds[0])
      break
    t += silence
  }
  const ease = (phase: number) => (1 - Math.cos(Math.PI * Math.max(0, Math.min(1, phase)))) / 2
  const envelope = Array.from({ length: Math.ceil(t * 60) }, (_, frame) => {
    const now = frame / 60
    const run = runs.find(run => now >= run.start && now < run.end)
    if (!run)
      return 0
    const next = run.peaks.findIndex(peak => peak.t > now)
    if (next === 0)
      return run.peaks[0].level * ease((now - run.start) / (run.peaks[0].t - run.start))
    const from = run.peaks[next < 0 ? run.peaks.length - 1 : next - 1]
    if (next < 0)
      return from.level * (1 - ease((now - from.t) / (run.end - from.t)))
    const to = run.peaks[next]
    const phase = (now - from.t) / (to.t - from.t)
    // From one peak to the next on half a cosine, less a dip that is `TALK_DIP_SHAPE` narrower than a cosine's.
    return from.level + (to.level - from.level) * ease(phase) - ((from.level + to.level) / 2 - from.dip) * ((1 - Math.cos(2 * Math.PI * phase)) / 2) ** TALK_DIP_SHAPE
  })
  return { at, kind: 'voice', seconds: t, envelope, emphasis: [] }
}

/**
 * Plan 2.2 peaks: the first 0.6 to 1.0 s into the utterance, then seeded gaps of 0.9 to 1.5 s, so no two are closer
 * than 0.9 s and no stroke period is imposed; strengths 0.35 to 0.95.
 */
function peaksFor(count: number, random: RandomStream): { at: number, strength: number }[] {
  let at = 0.6 + 0.4 * random()
  return Array.from({ length: count }, (_, i) => {
    if (i > 0)
      at += 0.9 + 0.6 * random()
    return { at, strength: 0.35 + 0.6 * random() }
  })
}

/**
 * A 0.1 floor under one 80 ms Gaussian per labelled peak, sampled at 60 Hz. Unlike version 1 the peak's level is its
 * labelled strength, so a 0.95 peak stays inside the [0, 1] voice level.
 */
function voiceCue(at: number, seconds: number, emphasis: { at: number, strength: number }[]): Motion3dCue {
  const envelope = Array.from({ length: Math.ceil(seconds * 60) }, (_, frame) =>
    0.1 + Math.max(...emphasis.map(peak => (peak.strength - 0.1) * Math.exp(-(((frame / 60 - peak.at) / 0.08) ** 2)))))
  return { at, kind: 'voice', seconds, envelope, emphasis }
}

/**
 * A voice cue that speaks in phrases: the 0.1 floor of `voiceCue` only inside `spans`, silence between them, and one
 * 80 ms Gaussian per labelled peak whose level is its strength.
 */
function phrasedVoiceCue(at: number, seconds: number, spans: readonly { start: number, end: number }[], emphasis: { at: number, strength: number }[]): Motion3dCue {
  const envelope = Array.from({ length: Math.ceil(seconds * 60) }, (_, frame) => {
    const t = frame / 60
    const floor = spans.some(span => t >= span.start && t < span.end) ? 0.1 : 0
    return floor + Math.max(0, ...emphasis.map(peak => (peak.strength - 0.1) * Math.exp(-(((t - peak.at) / 0.08) ** 2))))
  })
  return { at, kind: 'voice', seconds, envelope, emphasis }
}

/** A chat panel 25 degrees to a seeded side and 10 degrees below the head, in head widths. */
function chatTarget(random: RandomStream): { x: number, y: number } {
  const side = random() < 0.5 ? -1 : 1
  return { x: 3 * Math.sin(side * 25 * Math.PI / 180), y: 3 * Math.sin(-10 * Math.PI / 180) }
}

const byTime = (a: Motion3dCue, b: Motion3dCue) => a.at - b.at

export interface Motion3dMood {
  readonly valence: number
  readonly arousal: number
  readonly tension: number
}

/** A scripted song's beats as a loose detector reports them. */
export interface Motion3dBeats {
  bpm: number
  /** Uniform jitter, ± seconds, of each beat's arrival at the stage. */
  jitterSeconds: number
}

/** The seed layer of a run's beats, apart from every stream the run's seed already feeds. */
const beatSeedLayer = 0xBEA7
/** One beat in ten is missed, and one in ten is followed by an extra off-beat, as the fork's loosened detector does. */
const beatDropShare = 0.1
const beatExtraShare = 0.1

/**
 * The beats of a run from `from` to `to` scored seconds, a pure function of the seed: `beats` are the song's true beat
 * times, and `onsets` are the detected beats as they reach the stage, each with its arrival time and the detector's
 * interval since its previous detected beat. Detection happens on the audio clock, so intervals carry no arrival
 * jitter; the first onset's interval counts from before the run.
 */
export function scriptBeats(seed: number, from: number, to: number, beats: Motion3dBeats) {
  const random = createRandomStream(deriveSeed(seed, beatSeedLayer))
  const period = 60 / beats.bpm
  const times: number[] = []
  for (let at = from; at < to; at += period)
    times.push(at)
  const detected: number[] = []
  for (const at of times) {
    if (random() >= beatDropShare)
      detected.push(at)
    if (random() < beatExtraShare)
      detected.push(at + (0.25 + 0.5 * random()) * period)
  }
  const onsets = detected.map((at, i) => ({ at: at + beats.jitterSeconds * (2 * random() - 1), intervalSeconds: i === 0 ? 5 : at - detected[i - 1] }))
  onsets.sort((a, b) => a.at - b.at)
  return { beats: times, onsets }
}

// A seeded observation marker carries no performer input: idle stays idle.
const idleTimeline: Motion3dScenario['timeline'] = (seed, seconds) => seconds > 0 ? [{ at: createRandomStream(seed)() * Math.min(1, seconds), kind: 'marker', label: 'observe-idle' }] : []

/**
 * Walk version 3 goals: scenario seconds and x in leg lengths. Each cue but the turn-around comes at the first 0.5 s mark
 * at least 2 s after the previous leg's arrival turn ends, as measured on version 2 (Chisa seed 1: legs of 25.48, 9.67,
 * 7.15 and 7.15 s from cue to arrival turn), so slower starts and stops still leave each turn in place. The third goal
 * comes 5 s after the second, behind her while she walks left (the turn-around); the last fires only in runs over 60 s.
 */
const WALK_GOALS = [[0.5, 19.5], [28, 8], [33, 19], [45, 16], [54.5, 19], [64, 16]] as const

/**
 * The 30 s performance, version 1: one take of the controlled scene in spec #365. A directed take stages each look as a
 * fixed point relative to the character that travel cannot override; an attention take sends the same looks as
 * ordinary held cursors, which Natural's attention and travel arbitrate as in the app.
 */
function performanceTimeline(directed: boolean): Motion3dScenario['timeline'] {
  return (seed) => {
    const random = createRandomStream(seed)
    const look = (at: number, yaw: number, pitch: number): Motion3dCue => ({
      at,
      kind: 'gaze',
      ...directed ? { directed: true } : {},
      cursor: { x: 3 * Math.sin(yaw * Math.PI / 180), y: 3 * Math.sin(pitch * Math.PI / 180) },
    })
    const glance = 8.1 + random() * 0.45
    return [
    // She catches sight of something, leans in and commits to the walk.
      look(2.25, 58, 7),
      { at: 2.52, kind: 'emotion', emotion: 'curious', band: 'clear' },
      { at: 4.25, kind: 'goal', x: 6.8, urgency: WALK_URGENCY },
      // Keep looking through the first step until travel can take over the turn.
      { at: 4.85, kind: 'gaze', cursor: null },
      look(glance, -46, 3),
      { at: glance + 1.18, kind: 'gaze', cursor: null },
      // The walk's arrival turn faces her to the viewer; a questioning tilt, then three phrases.
      { at: 15, kind: 'emotion', emotion: 'question', band: 'clear' },
      { at: 17.05, kind: 'energy', level: 0.78 },
      phrasedVoiceCue(17.4, 10.55, [
        { start: 0, end: 2.7 },
        { start: 3.45, end: 6.65 },
        { start: 7.5, end: 10.55 },
      ], [
        { at: 0.58, strength: 0.79 },
        { at: 1.32, strength: 0.51 },
        { at: 2.25, strength: 0.7 },
        { at: 3.74, strength: 0.62 },
        { at: 4.83, strength: 0.92 },
        { at: 5.49, strength: 0.52 },
        { at: 6.21, strength: 0.65 },
        { at: 7.83, strength: 0.73 },
        { at: 8.78, strength: 0.54 },
        { at: 9.94, strength: 0.87 },
      ]),
      look(20.15, 31, 6),
      { at: 21.22, kind: 'gaze', cursor: null },
      { at: 28.15, kind: 'energy', level: 0.5 },
      { at: 28.3, kind: 'gesture', gesture: 'nod' },
    ]
  }
}

/**
 * Walk mood arc version 1: the `walk` route's long first leg, 19.5 leg lengths, walked out and back five times at walk
 * pace, one leg every 30 s so even a sad or tired leg arrives before the next. The mood changes halfway through each
 * leg, so every change eases in while she walks, and each mood holds for half a leg either side of a turn: calm,
 * happy, sad, angry, then tired (calm with energy 0.05), and calm at energy 0.5 again for the last half leg. A calm
 * mood holds the resting tension 0.15, at which the walk style is the neutral walk.
 */
const MOOD_ARC_GOALS = [[0.5, 19.5], [30, 0], [60, 19.5], [90, 0], [120, 19.5]] as const
const CALM: Motion3dMood = { valence: 0, arousal: 0, tension: 0.15 }
const MOOD_ARC: readonly Motion3dCue[] = [
  { at: 0, kind: 'mood', mood: CALM },
  { at: 15, kind: 'mood', mood: { valence: 0.8, arousal: 0.7, tension: 0.15 } },
  { at: 45, kind: 'mood', mood: { valence: -0.8, arousal: -0.6, tension: 0.15 } },
  { at: 75, kind: 'mood', mood: { valence: -0.7, arousal: 0.8, tension: 0.9 } },
  { at: 105, kind: 'mood', mood: CALM },
  { at: 105, kind: 'energy', level: 0.05 },
  { at: 135, kind: 'energy', level: 0.5 },
]

/** Seconds between `emotion-bands` pulses: a clear pulse has released to under 2 % of its hold 8 s after its cue. */
const EMOTION_BAND_SPACING = 9

function shuffled<T>(values: readonly T[], random: RandomStream): T[] {
  const result = [...values]
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[result[i], result[j]] = [result[j], result[i]]
  }
  return result
}

/**
 * Each 120 s emotions run has six pulses and two placebos, 12 s apart in the
 * first 100 s, then nod/shake/shrug/lean/glance once each in the last 20 s.
 * With E=PERFORMANCE_EMOTIONS, k=(seed-1) mod 6 and p=floor(k/2), rotate E by
 * 3p and take its first half for even k or second half for odd k. Seeds 1..6
 * give each emotion three trials and twelve placebos. Run seeds 1..6 and gate
 * them together; higher seeds repeat the sets in different seeded orders.
 * Shorter runs truncate trials; the full pooling guarantee requires 120 s.
 */
/**
 * `idle-acts`' cues: when each whole-body act is asked for, seconds of scored time. Each start leaves room for the
 * longest length its kind draws (`idle-activities.ts`) and the act's exit, so no act is asked for while another plays;
 * the stance shift comes twice, so a second re-plant starts from where the first left the foot.
 */
export const IDLE_ACT_CUES: readonly (readonly [at: number, act: IdleBehaviourKind])[] = [
  [2, 'shift-stance'],
  [7, 'shoulder-roll'],
  [15, 'hair-touch'],
  [21, 'sigh'],
  [28, 'shift-stance'],
  [33, 'yawn'],
  [41, 'clasp-hands'],
  [53, 'stretch'],
  [61, 'arm-swing'],
  [68, 'hair-touch'],
  [74, 'zone-out'],
  [95, 'look-around'],
]

/**
 * `idle-self-touch`'s cues (the idle variance plan's family A), seconds of scored time, laid out as `IDLE_ACT_CUES`:
 * each start leaves room for its kind's longest draw and its exit. The hand inspect comes four times, so the seed draws
 * both of its hands; then the eye rub, the cheek scratch, the lip tap, the thigh drum, the nape scratch and the head
 * rub, twice each, 6 s apart (the longest draw is a head rub's 5 s).
 */
export const IDLE_SELF_TOUCH_CUES: readonly (readonly [at: number, act: IdleBehaviourKind])[] = [
  [2, 'hand-inspect'],
  [9, 'hand-inspect'],
  [16, 'hand-inspect'],
  [23, 'hand-inspect'],
  ...(['eye-rub', 'cheek-scratch', 'lip-tap', 'thigh-drum', 'nape-scratch', 'head-rub', 'eye-rub', 'cheek-scratch', 'lip-tap', 'thigh-drum', 'nape-scratch', 'head-rub'] as const).map((act, k) => [30 + 6 * k, act] as const),
]

/**
 * `idle-scripted`'s cues: every scripted kind of the idle variance plan (families C, F and H, played from phase
 * tables) but the self-touch ones, which `idle-self-touch` cues, seconds of scored time, 6.5 s apart. The longest draw is an outfit look's 4.8 s and an act let go fades 0.4 s,
 * so each ends before the next. The neck stretch and the shake out come twice, so a seed can draw both of their variants.
 */
export const IDLE_SCRIPTED_CUES: readonly (readonly [at: number, act: IdleBehaviourKind])[] = (['side-bend', 'neck-stretch', 'shake-out', 'look-up', 'outfit-look', 'shoulder-look', 'fly-follow', 'head-shake', 'neck-stretch', 'shake-out'] as const)
  .map((act, k) => [2 + 6.5 * k, act] as const)

/**
 * `idle-hands`' cues: the idle variance plan's hands-together acts (the rub, the wring and the thumb twiddle at the
 * clasp, the clap and the push stretch) and the wrist glance, twice each, 6.5 s apart from 2 s. The longest draw is the
 * push stretch's 5.6 s and an act let go fades 0.4 s, so each ends before the next. They are not in `idle-self-touch`,
 * whose cues already fill the time before she settles in.
 */
const IDLE_HANDS_KINDS = ['hand-rub', 'hand-wring', 'thumb-twiddle', 'clap', 'push-stretch', 'wrist-glance'] as const
export const IDLE_HANDS_CUES: readonly (readonly [at: number, act: IdleBehaviourKind])[] = [...IDLE_HANDS_KINDS, ...IDLE_HANDS_KINDS]
  .map((act, k) => [2 + 6.5 * k, act] as const)

/**
 * `idle-postures`' cues (idle variance plan S5): each held posture let go by each thing that ends one. The character
 * mind settles her after 120 s of idle (110 s of scored time) and starts the count over at every emotion, so the
 * emotions come last. The first settle ends the clasp from 92 s; the plays at 114 and 116 s, while she is settled, are
 * refused, and speech at 118 s stands her up again. Speech ends the clasp from 128 s and the contrapposto from 148 s.
 * The second settle, 120 s after the speech at 158 s ends, ends the contrapposto from 262 s. An emotion at 290 s gets
 * her up, and from 304 s each of the five postures starts 14 s after an emotion, clear of its 13 s arm posture, and the
 * next emotion, 10 s after the play, ends it. The emotions are 24 s apart, so the mind never habituates one into an
 * episode without its gesture, which is what ends a posture. A hold lasts at least 20 s after a rise of at most 1.1 s
 * (the clasp, the hands on hips), 1.5 s (the contrapposto) or 1.8 s (the hands behind the back), so each ending lands in
 * its hold.
 */
export const IDLE_POSTURE_PLAYS = [[92, 'clasp-hold'], [114, 'clasp-hold'], [116, 'contrapposto'], [128, 'clasp-hold'], [148, 'contrapposto'], [262, 'contrapposto'], [304, 'clasp-hold'], [328, 'contrapposto'], [352, 'hands-on-hips'], [376, 'hands-on-hips'], [400, 'hands-behind']] as const satisfies readonly (readonly [at: number, act: IdleBehaviourKind])[]

/** `idle-postures`' emotions: the first gets her up from the second settle, and each later one ends a posture. */
export const IDLE_POSTURE_EMOTIONS = [290, 314, 338, 362, 386, 410] as const

const walkTimeline: Motion3dScenario['timeline'] = (seed, seconds) => [
  { at: createRandomStream(seed)() * Math.min(1, seconds), kind: 'marker', label: 'observe-walk' } satisfies Motion3dCue,
  ...WALK_GOALS.map(([at, x]): Motion3dCue => ({ at, kind: 'goal', x, urgency: WALK_URGENCY })),
].filter(cue => cue.at < Math.min(seconds, 120)).sort(byTime)

/** The `settle` scenario's hold: the last seconds of the run, in which only the simulated bones move. */
export const SETTLE_HOLD_SECONDS = 4
/**
 * The `jump` scenario's one-frame turns of the held upper body, degrees, in order. Each is followed by
 * `JUMP_HOLD_SECONDS` of stillness, the last of them at the end of the run.
 */
export const JUMP_TURNS_DEG = [5, 25] as const
export const JUMP_HOLD_SECONDS = 5

export const motion3dScenarios: readonly Motion3dScenario[] = [
  {
    version: 1,
    id: 'idle',
    class: 'idle',
    warmupSeconds: 10,
    seconds: 60,
    maxSeconds: 600,
    timeline: idleTimeline,
  },
  {
    /**
     * C001 (goal 4, owner decision "Idle wording: Amend it"): the `idle` timeline with the fixed QA idle drive (neutral
     * mood, daytime, the user present and inactive), so the idle scheduler decides her idle acts. Its `--acts off`
     * companion sets no drive.
     */
    version: 1,
    id: 'idle-drive',
    class: 'idle',
    warmupSeconds: 10,
    seconds: 60,
    maxSeconds: 600,
    idleDrive: QA_DRIVE_PRESENT,
    timeline: idleTimeline,
  },
  {
    /**
     * CM5 (character mind music): the `idle` timeline with the QA idle drive while the character mind hears music, so it
     * may draw her groove (the `sway` act). Its runs are the base that proves music's move into the mind unchanged.
     */
    version: 1,
    id: 'music',
    class: 'idle',
    warmupSeconds: 10,
    seconds: 60,
    maxSeconds: 600,
    idleDrive: QA_DRIVE_PRESENT,
    music: true,
    timeline: idleTimeline,
  },
  {
    /**
     * CM5b (the groove's beat lock): `music` with a detector's beats at 120 BPM, so a groove the mind draws binds to the
     * beat clock. The beats draw nothing, so it draws its sways at the same times as `music` for the same seed.
     */
    version: 1,
    id: 'music-beat',
    class: 'idle',
    warmupSeconds: 10,
    seconds: 60,
    maxSeconds: 600,
    idleDrive: QA_DRIVE_PRESENT,
    music: true,
    beats: { bpm: 120, jitterSeconds: 0.02 },
    timeline: idleTimeline,
  },
  {
    version: 1,
    id: 'gaze-shift',
    class: 'gaze',
    warmupSeconds: 10,
    seconds: 60,
    timeline(seed, seconds) {
      const random = createRandomStream(seed)
      const cues: Motion3dCue[] = []
      let at = 0
      let angles: number[] = []
      const duration = Math.min(seconds, 120)
      for (let i = 0; at < duration; i++) {
        if (i % 6 === 0)
          angles = shuffled([-80, -40, -15, 15, 40, 80], random)
        cues.push({ at, kind: 'gaze', cursor: { x: 3 * Math.sin(angles[i % 6] * Math.PI / 180), y: 0 } })
        at += 3 + 2 * random()
        if (at < duration)
          cues.push({ at, kind: 'gaze', cursor: { x: 0, y: 0 } })
        at += 2 + 2 * random()
      }
      return cues
    },
  },
  {
    /**
     * Version 2 (plan 2.2): three 8 s utterances, each with five labelled peaks at seeded spacings of at least 0.9 s
     * and strengths of 0.35 to 0.95, at a seeded order of the energies 0.45, 0.65 and 0.85 (0.5 again after each
     * utterance). During one seeded utterance a chat panel shows and unfolds a reply. No emotion pulse. A run shorter
     * than 60 s drops the utterances that do not fit.
     */
    version: 2,
    id: 'speak',
    class: 'talk',
    warmupSeconds: 10,
    seconds: 60,
    timeline(seed, seconds) {
      const random = createRandomStream(seed)
      const duration = Math.min(seconds, 120)
      const energies = shuffled([0.45, 0.65, 0.85], random)
      const chatTurn = Math.floor(random() * 3)
      const chat = chatTarget(random)
      return Array.from({ length: 3 }, (_, turn): Motion3dCue[] => {
        const at = (turn + 0.1 + 0.1 * random()) * 20
        const emphasis = peaksFor(5, random)
        const cues: Motion3dCue[] = [
          { at, kind: 'energy', level: energies[turn] },
          voiceCue(at, 8, emphasis),
          { at: at + 8, kind: 'energy', level: 0.5 },
        ]
        if (turn === chatTurn)
          cues.push({ at: at - 0.5, kind: 'chat', target: chat, unfold: true }, { at: at + 8, kind: 'chat', target: null, unfold: false })
        return at + 8 <= duration ? cues : []
      }).flat().sort(byTime)
    },
  },
  {
    /**
     * Version 1, the scenario talk is measured on: spoken turns whose voice level is like the app's lip-sync level of
     * a voice (`TALK_VOICE`), with 3 to 6 s of silence between turns. It sends no activity cue, so between turns she
     * is in idle mode, not listening. A turn that would pass the end of the run is cut to end half a second before it,
     * and dropped under two seconds. It sets no energy or mood, so `--energy` and
     * `--mood` hold for the whole run, and it shows no chat panel.
     */
    version: 1,
    id: 'talk',
    class: 'talk',
    warmupSeconds: 10,
    seconds: 60,
    timeline(seed, seconds) {
      const random = createRandomStream(seed)
      const duration = Math.min(seconds, 120)
      const cues: Motion3dCue[] = []
      let at = 1 + random()
      for (;;) {
        const target = Math.min(drawTalk(TALK_TURN_SECONDS, random), duration - 0.5 - at)
        if (target < 2)
          return cues
        const cue = talkVoiceCue(at, target, random)
        cues.push(cue)
        at += cue.seconds + 3 + 3 * random()
      }
    },
  },
  {
    /**
     * Version 1, for visual review of speech gestures; no report judges it. Utterances of two to four phrases, each
     * with two to four labelled peaks 0.55 to 1.0 s apart at strengths 0.35 to 0.95, the phrases 0.5 to 1.1 s of
     * silence apart, and 2.5 to 5 s of silence between utterances. It sets no energy or mood, so `--energy` and
     * `--mood` hold for the whole run and a calm and an excited run of one seed say the same words.
     */
    version: 1,
    id: 'speak-phrases',
    class: 'talk',
    warmupSeconds: 10,
    seconds: 60,
    timeline(seed, seconds) {
      const random = createRandomStream(seed)
      const duration = Math.min(seconds, 120)
      const cues: Motion3dCue[] = []
      let at = 1 + random()
      for (;;) {
        const spans: { start: number, end: number }[] = []
        const emphasis: { at: number, strength: number }[] = []
        const phrases = 2 + Math.floor(3 * random())
        let t = 0
        for (let p = 0; p < phrases; p++) {
          if (p > 0)
            t += 0.5 + 0.6 * random()
          const start = t
          let peak = t + 0.35 + 0.25 * random()
          const count = 2 + Math.floor(3 * random())
          for (let k = 0; k < count; k++) {
            if (k > 0)
              peak += 0.55 + 0.45 * random()
            emphasis.push({ at: peak, strength: 0.35 + 0.6 * random() })
          }
          t = peak + 0.3 + 0.2 * random()
          spans.push({ start, end: t })
        }
        if (at + t > duration)
          return cues
        cues.push(phrasedVoiceCue(at, t, spans, emphasis))
        at += t + 2.5 + 2.5 * random()
      }
    },
  },
  {
    /**
     * Plan 2.5 (C004), 30 s, class talk, with the app's upper-layer fade (smoothstep, 0.25 s in and 0.3 s out).
     * Version 3 (ownership report version 2, E/g3/own2/rules-v2.md) derives every time from the timeline itself, by one
     * rule for every seed:
     * - utterance A at 0.5 s (8 s, five peaks) at energy 0.85;
     * - the synthetic clip claims the right arm and fingers 50 ms after the A peak nearest 3 s, inside a stroke on it;
     * - a body poke lands 50 ms after the A peak nearest 5 s, inside utterance A's gesture unit, with the arm owned;
     * - utterance B at 8.5 s (10 s, six peaks): only the left arm may gesture;
     * - the clip releases 1.5 s after B ends, when no gesture unit can run, so the free left arm is out of a unit at
     *   release + 0.5 s;
     * - utterance C 2 s after the release (7 s, four peaks), with both arms free;
     * - revision B: the clip claims the right arm again 50 ms after C's first peak and releases it 50 ms after C's third,
     *   while C's gesture unit runs, so a stroke is in progress at that release and C's fourth peak remains for the arm
     *   to rejoin at.
     * Version 2 claimed at 3.0 s, poked near 12 s and released at 14 s; the seeded peaks are unchanged.
     */
    version: 3,
    id: 'gesture-under-clip',
    class: 'talk',
    warmupSeconds: 10,
    seconds: 30,
    timeline(seed, seconds) {
      const random = createRandomStream(seed)
      const a = peaksFor(5, random)
      const b = peaksFor(6, random)
      const c = peaksFor(4, random)
      const start = { a: 0.5, b: 8.5 }
      const afterA = (t: number) => start.a + a.reduce((best, peak) => Math.abs(start.a + peak.at - t) < Math.abs(start.a + best.at - t) ? peak : best).at + 0.05
      const release = start.b + 10 + 1.5
      const startC = release + 2
      const cues: Motion3dCue[] = [
        { at: start.a, kind: 'energy', level: 0.85 },
        voiceCue(start.a, 8, a),
        { at: afterA(3), kind: 'clip-claim' },
        voiceCue(start.b, 10, b),
        { at: afterA(5), kind: 'touch', touch: 'poke', region: 'body', x: random() * 2 - 1, y: random() * 2 - 1 },
        { at: release, kind: 'clip-release' },
        voiceCue(startC, 7, c),
        { at: startC + c[0].at + 0.05, kind: 'clip-claim' },
        { at: startC + c[2].at + 0.05, kind: 'clip-release' },
      ]
      return cues.filter(cue => cue.at < Math.min(seconds, 120)).sort(byTime)
    },
  },
  {
    version: 1,
    id: 'emotions',
    class: 'emotion',
    warmupSeconds: 10,
    seconds: 120,
    timeline(seed, seconds) {
      const duration = Math.min(seconds, 120)
      if (duration <= 0)
        return []
      const random = createRandomStream(seed)
      const k = ((seed - 1) % 6 + 6) % 6
      const start = 3 * Math.floor(k / 2) + (k % 2) * 6
      const trials: Motion3dCue[] = Array.from({ length: 6 }, (_, i) => ({
        at: 0,
        kind: 'emotion',
        emotion: PERFORMANCE_EMOTIONS[(start + i) % 12],
        band: 'clear',
        trialId: `s${seed}-emotion-${i}`,
      }))
      trials.push({ at: 0, kind: 'placebo', trialId: `s${seed}-placebo-0` }, { at: 0, kind: 'placebo', trialId: `s${seed}-placebo-1` })
      const gestureStart = Math.max(0, duration - 20)
      const lead = 1 + random()
      const cues = shuffled(trials, random).map((cue, i) => ({ ...cue, at: lead + i * 12 })).filter(cue => cue.at < gestureStart)
      const gestures = shuffled<CueGestureKind>(['nod', 'shake', 'shrug', 'lean', 'glance'], random)
      return [
        ...cues,
        ...gestures.map((gesture, i): Motion3dCue => ({ at: gestureStart + i * Math.min(4, duration / 5), kind: 'gesture', gesture })),
      ]
    },
  },
  ...([['performance', true], ['performance-attention', false]] as const).map(([id, directed]): Motion3dScenario => ({
    version: 1,
    id,
    class: 'walk',
    seconds: 30,
    minSeconds: 30,
    maxSeconds: 30,
    warmupSeconds: 10,
    timeline: performanceTimeline(directed),
  })),
  {
    /**
     * Version 3 (goal 4, plan D1 as unit M revised it, with 2 s of slack after each leg): every goal at walk urgency (owner
     * decision O5). A long leg to the right (about 22 s of walking, so the gate places three 10 s windows), back to the
     * left, a goal behind her while she walks left (the turn-around), then short legs, for 8 turns in 60 s. Goals are in
     * leg lengths and at least the director's goal dwell apart; only the seeded observation marker depends on the seed.
     */
    version: 3,
    id: 'walk',
    class: 'walk',
    warmupSeconds: 10,
    seconds: 60,
    timeline: walkTimeline,
  },
  {
    /**
     * Version 1, the secondary motion `settle` scenario: the `walk` cues that come before the hold, then the skeleton
     * outside the simulated bones holds still for the last 4 s, so hair and cloth come to rest and a run reports their
     * rest jitter. The hold stops her wherever the walk has her.
     */
    version: 1,
    id: 'settle',
    class: 'walk',
    warmupSeconds: 10,
    seconds: 30,
    timeline: (seed, seconds) => {
      const hold = Math.max(0, seconds - SETTLE_HOLD_SECONDS)
      return [...walkTimeline(seed, seconds).filter(cue => cue.at < hold), { at: hold, kind: 'hold' } satisfies Motion3dCue]
    },
  },
  {
    /**
     * Version 1, the secondary motion `jump` scenario: she stands, the skeleton outside the simulated bones holds still,
     * then the upper body turns 5 degrees in one frame, holds, turns 25 degrees more in one frame, and holds again, with
     * no physics reset, so a run reports whether hair and cloth settle after a one-frame jump of the skeleton. Each turn
     * gets `JUMP_HOLD_SECONDS`; the run's earlier seconds are a hold that lets them settle first. Only the seeded
     * observation marker depends on the seed.
     */
    version: 1,
    id: 'jump',
    class: 'idle',
    warmupSeconds: 10,
    seconds: 30,
    // A second of hold before the first turn, so its frame has a scored frame before it.
    minSeconds: JUMP_TURNS_DEG.length * JUMP_HOLD_SECONDS + 1,
    timeline: (seed, seconds) => {
      const first = Math.max(0, seconds - JUMP_TURNS_DEG.length * JUMP_HOLD_SECONDS)
      return [
        { at: 0, kind: 'hold' } satisfies Motion3dCue,
        { at: createRandomStream(seed)() * Math.min(1, seconds), kind: 'marker', label: 'observe-jump' } satisfies Motion3dCue,
        ...JUMP_TURNS_DEG.map((degrees, i): Motion3dCue => ({ at: first + i * JUMP_HOLD_SECONDS, kind: 'hold-turn', degrees })),
      ].sort(byTime)
    },
  },
  {
    version: 1,
    id: 'walk-mood-arc',
    class: 'walk',
    warmupSeconds: 10,
    seconds: 150,
    maxSeconds: 150,
    timeline: (seed, seconds) => [
      { at: createRandomStream(seed)() * Math.min(1, seconds), kind: 'marker', label: 'observe-walk' } satisfies Motion3dCue,
      ...MOOD_ARC_GOALS.map(([at, x]): Motion3dCue => ({ at, kind: 'goal', x, urgency: WALK_URGENCY })),
      ...MOOD_ARC,
    ].filter(cue => cue.at < Math.min(seconds, 150)).sort(byTime),
  },
  {
    /**
     * Plan C004 (goal 4): no stance clip is ever assigned. The 100 s warm-up puts the director's idle-to-sit time (120 s
     * after load) at 20 s of scenario time, so the clip-free rest fallback has 20 s of idle before the user goes away at
     * 40 s; the user returns at 80 s and input becomes `listening` at 90 s. Only the seeded observation marker depends on
     * the seed. Version 2 sets the QA idle drive with the user away from 40 s, so the idle scheduler falls asleep 12 to
     * 30 s after the away cue. Version 3 returns her to idle mode before listening: a return straight into `listening`
     * released the sleep as a mode that claims her, so the mind's gentle wake on the return found her awake.
     */
    version: 3,
    id: 'sleepy-no-clip',
    class: 'idle',
    warmupSeconds: 100,
    seconds: 120,
    maxSeconds: 600,
    recordStance: true,
    idleDrive: QA_DRIVE_AWAY,
    timeline: (seed, seconds) => ([
      { at: 0, kind: 'activity', mode: 'idle' },
      { at: createRandomStream(seed)() * Math.min(1, seconds), kind: 'marker', label: 'observe-sleepy' },
      { at: 40, kind: 'activity', mode: 'idle', away: true },
      { at: 80, kind: 'activity', mode: 'idle' },
      { at: 90, kind: 'activity', mode: 'listening' },
    ] satisfies Motion3dCue[]).filter(cue => cue.at < seconds).sort(byTime),
  },
  {
    /**
     * Each whole-body idle act in turn, for a visual review of the acts and for before and after comparisons that do not
     * hang on the scheduler's draw. The drive's rate is 0, so the scheduler starts nothing itself, and each act is asked
     * for by name (`IDLE_ACT_CUES`); the seed draws only each act's own shape (side, length, repeats). The run ends
     * before the 120 s of idle mode after load that settle her in, so every act plays standing.
     */
    version: 1,
    id: 'idle-acts',
    class: 'idle',
    warmupSeconds: 10,
    seconds: 105,
    maxSeconds: 105,
    idleDrive: QA_DRIVE_CUED,
    timeline: (seed, seconds) => ([
      { at: 0, kind: 'activity', mode: 'idle' },
      { at: createRandomStream(seed)() * Math.min(1, seconds), kind: 'marker', label: 'observe-idle-acts' },
      ...IDLE_ACT_CUES.map(([at, act]): Motion3dCue => ({ at, kind: 'idle-play', act })),
    ] satisfies Motion3dCue[]).filter(cue => cue.at < seconds).sort(byTime),
  },
  {
    version: 3,
    id: 'idle-self-touch',
    class: 'idle',
    warmupSeconds: 10,
    seconds: 102,
    maxSeconds: 102,
    idleDrive: QA_DRIVE_CUED,
    timeline: (seed, seconds) => ([
      { at: 0, kind: 'activity', mode: 'idle' },
      { at: createRandomStream(seed)() * Math.min(1, seconds), kind: 'marker', label: 'observe-idle-self-touch' },
      ...IDLE_SELF_TOUCH_CUES.map(([at, act]): Motion3dCue => ({ at, kind: 'idle-play', act })),
    ] satisfies Motion3dCue[]).filter(cue => cue.at < seconds).sort(byTime),
  },
  {
    version: 2,
    id: 'idle-hands',
    class: 'idle',
    warmupSeconds: 10,
    seconds: 80,
    maxSeconds: 80,
    idleDrive: QA_DRIVE_CUED,
    timeline: (seed, seconds) => ([
      { at: 0, kind: 'activity', mode: 'idle' },
      { at: createRandomStream(seed)() * Math.min(1, seconds), kind: 'marker', label: 'observe-idle-hands' },
      ...IDLE_HANDS_CUES.map(([at, act]): Motion3dCue => ({ at, kind: 'idle-play', act })),
    ] satisfies Motion3dCue[]).filter(cue => cue.at < seconds).sort(byTime),
  },
  {
    version: 5,
    id: 'idle-postures',
    class: 'idle',
    warmupSeconds: 10,
    seconds: 420,
    maxSeconds: 420,
    idleDrive: QA_DRIVE_CUED,
    timeline: (seed, seconds) => ([
      { at: 0, kind: 'activity', mode: 'idle' },
      { at: createRandomStream(seed)() * Math.min(1, seconds), kind: 'marker', label: 'observe-idle-postures' },
      ...IDLE_POSTURE_PLAYS.map(([at, act]): Motion3dCue => ({ at, kind: 'idle-play', act })),
      voiceCue(118, 3, [{ at: 1, strength: 0.6 }]),
      voiceCue(138, 3, [{ at: 1, strength: 0.6 }]),
      voiceCue(158, 3, [{ at: 1, strength: 0.6 }]),
      ...IDLE_POSTURE_EMOTIONS.map((at): Motion3dCue => ({ at, kind: 'emotion', emotion: 'happy', band: 'clear' })),
    ] satisfies Motion3dCue[]).filter(cue => cue.at < seconds).sort(byTime),
  },
  {
    version: 1,
    id: 'idle-scripted',
    class: 'idle',
    warmupSeconds: 10,
    seconds: 68,
    maxSeconds: 68,
    idleDrive: QA_DRIVE_CUED,
    timeline: (seed, seconds) => ([
      { at: 0, kind: 'activity', mode: 'idle' },
      { at: createRandomStream(seed)() * Math.min(1, seconds), kind: 'marker', label: 'observe-idle-scripted' },
      ...IDLE_SCRIPTED_CUES.map(([at, act]): Motion3dCue => ({ at, kind: 'idle-play', act })),
    ] satisfies Motion3dCue[]).filter(cue => cue.at < seconds).sort(byTime),
  },
  {
    version: 1,
    id: 'touch',
    class: 'react',
    warmupSeconds: 10,
    seconds: 60,
    timeline(seed, seconds) {
      const random = createRandomStream(seed)
      return Array.from({ length: Math.floor(Math.min(seconds, 120) / 6) }, (_, i): Motion3dCue => ({
        at: (i + 0.2 + random() * 0.2) * 6,
        kind: 'touch',
        touch: 'poke',
        region: random() < 0.5 ? 'head' : 'body',
        x: random() * 2 - 1,
        y: random() * 2 - 1,
      }))
    },
  },
  {
    /**
     * Version 2, for visual review of the emotion postures at two strengths: every emotion but neutral as a clear pulse
     * and, 18 s later, as a strong one, in a seeded order of emotions, one pulse every 9 s from 1 s, so each pulse holds
     * and has released before the next. The next emotion's clear pulse sits between an emotion's clear and strong
     * pulses, because the mind habituates a new episode of the emotion it showed last within its habituation window
     * (15 s): version 1's strong pulse, 9 s after the clear one, became a clear episode.
     */
    version: 2,
    id: 'emotion-bands',
    class: 'emotion',
    warmupSeconds: 10,
    seconds: 200,
    maxSeconds: 200,
    timeline(seed, seconds) {
      const order = shuffled(PERFORMANCE_EMOTIONS.filter(emotion => emotion !== 'neutral'), createRandomStream(seed))
      const pulses = [
        ...order.flatMap((emotion, i) => [{ emotion, band: 'clear' as const }, ...(i > 0 ? [{ emotion: order[i - 1], band: 'strong' as const }] : [])]),
        { emotion: order.at(-1)!, band: 'strong' as const },
      ]
      return pulses.map(({ emotion, band }, k): Motion3dCue => ({
        at: 1 + k * EMOTION_BAND_SPACING,
        kind: 'emotion',
        emotion,
        band,
        trialId: `s${seed}-${emotion}-${band}`,
      })).filter(cue => cue.at < Math.min(seconds, 200))
    },
  },
  {
    /**
     * Version 1, for visual review of where a touch lands: a head poke on her left and one on her right, a body poke on
     * her left, one on her right and one low in the middle, 6 s apart from 1 s, then a held head pet on her left (4 s)
     * and one on her right (4 s), 8 s apart. Touch x runs from the viewer's left (-1) to the viewer's right (1), as the
     * stage reports it, so +x is her left while she faces the viewer. Only a seeded jitter of each place depends on the
     * seed.
     */
    version: 1,
    id: 'touch-sides',
    class: 'react',
    warmupSeconds: 10,
    seconds: 50,
    maxSeconds: 50,
    timeline(seed, seconds) {
      const random = createRandomStream(seed)
      const jitter = () => 0.1 * (random() * 2 - 1)
      const pokes = ([['head', 0.7, -0.2], ['head', -0.7, -0.2], ['body', 0.7, 0], ['body', -0.7, 0], ['body', 0, 0.6]] as const)
        .map(([region, x, y], i): Motion3dCue => ({ at: 1 + 6 * i, kind: 'touch', touch: 'poke', region, x: x + jitter(), y: y + jitter() }))
      const pets = [0.45, -0.45].flatMap((x, i): Motion3dCue[] => [
        { at: 31 + 8 * i, kind: 'touch', touch: 'pet-start', region: 'head', x: x + jitter(), y: 0.2 },
        { at: 35 + 8 * i, kind: 'touch', touch: 'pet-end', region: 'head', x: 0, y: 0 },
      ])
      return [...pokes, ...pets].filter(cue => cue.at < Math.min(seconds, 50))
    },
  },
  {
    /**
     * Version 1, for visual review of an emotion over other performances: two 7 s utterances at energy 0.65 with five
     * seeded peaks each, love pulsed 2 s into the first and angry 2 s into the second; then a walk to +8 leg lengths at
     * 20 s with happy pulsed 3 s into it, and back to 0 at 34 s with surprised pulsed 3 s into that leg. Every pulse
     * is clear. Only the speech peaks depend on the seed.
     */
    version: 1,
    id: 'emotion-compose',
    class: 'emotion',
    warmupSeconds: 10,
    seconds: 50,
    maxSeconds: 50,
    timeline(seed, seconds) {
      const random = createRandomStream(seed)
      const utterances = [1, 10].flatMap((at): Motion3dCue[] => [
        { at, kind: 'energy', level: 0.65 },
        voiceCue(at, 7, peaksFor(5, random)),
        { at: at + 7, kind: 'energy', level: 0.5 },
      ])
      const pulses = ([[3, 'love'], [12, 'angry'], [23, 'happy'], [37, 'surprised']] as const)
        .map(([at, emotion]): Motion3dCue => ({ at, kind: 'emotion', emotion, band: 'clear' }))
      const goals: Motion3dCue[] = [{ at: 20, kind: 'goal', x: 8, urgency: WALK_URGENCY }, { at: 34, kind: 'goal', x: 0, urgency: WALK_URGENCY }]
      return [...utterances, ...pulses, ...goals].filter(cue => cue.at < Math.min(seconds, 50)).sort(byTime)
    },
  },
]

/** Whether a clip claims an arm in the scenario's timeline, as in `gesture-under-clip`: the performer does not drive such an arm. */
export function clipClaimsAnArm(scenario: Motion3dScenario, seed: number, seconds: number): boolean {
  return scenario.timeline(seed, seconds).some(cue => cue.kind === 'clip-claim')
}
