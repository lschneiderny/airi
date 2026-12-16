import type { Motion3dCue } from './scenarios'

import { GOAL_MIN_DWELL_MS } from '@proj-airi/motion-driver-humanoid/director'
import { WALK_URGENCY } from '@proj-airi/motion-driver-humanoid/types'
import { IDLE_SCRIPTED_KINDS } from '@proj-airi/motion-driver-natural/idle-scripts'
import { defaultExpressionPerformanceSettings, PERFORMANCE_EMOTIONS } from '@proj-airi/stage-shared/expression-performance'
import { LAYER_FADE_SECONDS } from '@proj-airi/stage-ui-mmd/composables/mmd/layer-fade'
import { describe, expect, it } from 'vitest'

import { idleDriveDetail, QA_DRIVE_CUED, QA_IDLE_DRIVE } from './idle-drive'
import { IDLE_ACT_CUES, IDLE_HANDS_CUES, IDLE_POSTURE_EMOTIONS, IDLE_POSTURE_PLAYS, IDLE_SCRIPTED_CUES, IDLE_SELF_TOUCH_CUES, motion3dScenarios, scriptBeats, TALK_VOICE } from './scenarios'

describe('motion3d scenario timelines', () => {
  // Default seed-1 counts; gaze count varies with seeded hold/return durations.
  const counts = { 'idle': 1, 'idle-drive': 1, 'music': 1, 'music-beat': 1, 'gaze-shift': 18, 'speak': 11, 'speak-phrases': 5, 'talk': 6, 'gesture-under-clip': 9, 'emotions': 13, 'walk': 6, 'performance': 13, 'performance-attention': 13, 'settle': 3, 'jump': 4, 'walk-mood-arc': 13, 'touch': 10, 'sleepy-no-clip': 5, 'emotion-bands': 22, 'touch-sides': 9, 'emotion-compose': 12, 'idle-acts': 14, 'idle-self-touch': 18, 'idle-hands': 14, 'idle-postures': 22, 'idle-scripted': 12 } as const
  it.each(motion3dScenarios)('replays $id for equal seeds and varies for another seed', (scenario) => {
    const first = scenario.timeline(1, scenario.seconds)
    expect(scenario.timeline(1, scenario.seconds)).toEqual(first)
    expect(scenario.timeline(2, scenario.seconds)).not.toEqual(first)
    const expected = Object.entries(counts).find(([id]) => id === scenario.id)?.[1]
    if (expected === undefined)
      throw new Error(`Missing protocol count for ${scenario.id}`)
    expect(first).toHaveLength(expected)
    expect(first.every(cue => cue.at >= 0 && cue.at < scenario.seconds)).toBe(true)
    expect(first.map(cue => cue.at)).toEqual(first.map(cue => cue.at).sort((a, b) => a - b))
  })

  it('sends the performance\'s looks as ordinary attention in its attention take and changes nothing else', () => {
    const take = (id: string) => motion3dScenarios.find(scenario => scenario.id === id)!.timeline(2, 30)
    const directed = take('performance')
    const attention = take('performance-attention')
    expect(directed.filter(cue => cue.kind === 'gaze' && cue.directed)).toHaveLength(3)
    expect(attention.some(cue => cue.kind === 'gaze' && cue.directed)).toBe(false)
    expect(attention).toEqual(directed.map(cue => cue.kind === 'gaze' ? { at: cue.at, kind: cue.kind, cursor: cue.cursor } : cue))
  })

  it('holds all six gaze angles for three to five seconds with two to four seconds forward between them', () => {
    const scenario = motion3dScenarios.find(scenario => scenario.id === 'gaze-shift')
    if (!scenario)
      throw new Error('Missing gaze-shift scenario')
    const timeline = scenario.timeline(1, 60)
    const yaws = timeline.slice(0, 12).filter((_, i) => i % 2 === 0).map((cue) => {
      if (cue.kind !== 'gaze' || !cue.cursor)
        throw new Error('Expected a gaze cursor')
      return Math.round(Math.asin(cue.cursor.x / 3) * 180 / Math.PI)
    })
    expect(yaws.sort((a, b) => a - b)).toEqual([-80, -40, -15, 15, 40, 80])
    timeline.slice(1).forEach((cue, i) => {
      const spacing = cue.at - timeline[i].at
      expect(spacing).toBeGreaterThanOrEqual(i % 2 === 0 ? 3 : 2)
      expect(spacing).toBeLessThanOrEqual(i % 2 === 0 ? 5 : 4)
      if (i % 2 === 0) {
        if (cue.kind !== 'gaze')
          throw new Error('Expected a gaze return')
        expect(cue.cursor).toEqual({ x: 0, y: 0 })
      }
    })
  })

  it('walks version 3: right, back left, a turn-around and short legs at walk urgency, each cue at least 2 s after the previous leg ends', () => {
    const scenario = motion3dScenarios.find(scenario => scenario.id === 'walk')
    if (!scenario)
      throw new Error('Missing walk scenario')
    expect([scenario.version, scenario.seconds]).toEqual([3, 60])
    for (const seed of [1, 2]) {
      const goals = scenario.timeline(seed, 120).flatMap(cue => cue.kind === 'goal' ? [cue] : [])
      expect(goals.map(goal => [goal.at, goal.x, goal.urgency])).toEqual([[0.5, 19.5, WALK_URGENCY], [28, 8, WALK_URGENCY], [33, 19, WALK_URGENCY], [45, 16, WALK_URGENCY], [54.5, 19, WALK_URGENCY], [64, 16, WALK_URGENCY]])
      goals.slice(1).forEach((goal, i) => expect(goal.at - goals[i].at).toBeGreaterThanOrEqual(GOAL_MIN_DWELL_MS / 1000))
    }
  })

  it('settles after the walk: walk\'s cues before the hold, then a hold for the last 4 s', () => {
    const scenario = motion3dScenarios.find(scenario => scenario.id === 'settle')
    if (!scenario)
      throw new Error('Missing settle scenario')
    expect([scenario.version, scenario.class, scenario.seconds, scenario.warmupSeconds]).toEqual([1, 'walk', 30, 10])
    const walk = motion3dScenarios.find(scenario => scenario.id === 'walk')!
    for (const seconds of [30, 60]) {
      const cues = scenario.timeline(1, seconds)
      expect(cues.at(-1)).toEqual({ at: seconds - 4, kind: 'hold' })
      expect(cues.slice(0, -1)).toEqual(walk.timeline(1, seconds).filter(cue => cue.at < seconds - 4))
    }
    expect(scenario.timeline(1, 3).filter(cue => cue.kind === 'hold')).toEqual([{ at: 0, kind: 'hold' }])
  })

  it('walks the mood arc out and back every 30 s, changing the mood or energy halfway through a leg', () => {
    const scenario = motion3dScenarios.find(scenario => scenario.id === 'walk-mood-arc')
    if (!scenario)
      throw new Error('Missing walk-mood-arc scenario')
    const timeline = scenario.timeline(1, scenario.seconds)
    const goals = timeline.flatMap(cue => cue.kind === 'goal' ? [[cue.at, cue.x, cue.urgency]] : [])
    expect(goals).toEqual([[0.5, 19.5, WALK_URGENCY], [30, 0, WALK_URGENCY], [60, 19.5, WALK_URGENCY], [90, 0, WALK_URGENCY], [120, 19.5, WALK_URGENCY]])
    const changes = [...new Set(timeline.flatMap(cue => (cue.kind === 'mood' || cue.kind === 'energy') && cue.at > 0 ? [cue.at] : []))]
    expect(changes).toEqual([15, 45, 75, 105, 135])
    expect(timeline.find(cue => cue.kind === 'mood')?.at).toBe(0)
  })

  it('rests without clips: idle from the start after a 100 s warm-up, away at 40 s, back and idle at 80 s, listening at 90 s, recording stance reasons', () => {
    const scenario = motion3dScenarios.find(scenario => scenario.id === 'sleepy-no-clip')
    if (!scenario)
      throw new Error('Missing sleepy-no-clip scenario')
    expect([scenario.version, scenario.class, scenario.warmupSeconds, scenario.seconds, scenario.maxSeconds, scenario.recordStance]).toEqual([3, 'idle', 100, 120, 600, true])
    const activity = scenario.timeline(1, 120).flatMap(cue => cue.kind === 'activity' ? [[cue.at, cue.mode, cue.away ?? false]] : [])
    expect(activity).toEqual([[0, 'idle', false], [40, 'idle', true], [80, 'idle', false], [90, 'listening', false]])
    expect(motion3dScenarios.filter(scenario => scenario.recordStance).map(scenario => scenario.id)).toEqual(['sleepy-no-clip'])
  })

  it('asks for each whole-body act in turn while the scheduler starts none, and ends before the idle time that settles her in', () => {
    const scenario = motion3dScenarios.find(scenario => scenario.id === 'idle-acts')
    if (!scenario)
      throw new Error('Missing idle-acts scenario')
    expect(QA_DRIVE_CUED.drive).toEqual({ ...QA_IDLE_DRIVE, rate: 0 })
    // Natural settles her in after 120 s of continuous idle mode from load, warm-up included.
    expect(scenario.warmupSeconds + (scenario.maxSeconds ?? 0)).toBeLessThan(120)
    const plays = scenario.timeline(1, scenario.seconds).flatMap(cue => cue.kind === 'idle-play' ? [cue.act] : [])
    expect(plays).toEqual(IDLE_ACT_CUES.map(([, act]) => act))
    expect(new Set(plays)).toEqual(new Set(['shift-stance', 'shoulder-roll', 'hair-touch', 'sigh', 'yawn', 'clasp-hands', 'stretch', 'arm-swing', 'zone-out', 'look-around']))
  })

  it('asks for each self-touch act in turn while the scheduler starts none, and ends before the idle time that settles her in', () => {
    const scenario = motion3dScenarios.find(scenario => scenario.id === 'idle-self-touch')
    if (!scenario)
      throw new Error('Missing idle-self-touch scenario')
    expect(scenario.warmupSeconds + (scenario.maxSeconds ?? 0)).toBeLessThan(120)
    const plays = scenario.timeline(1, scenario.seconds).flatMap(cue => cue.kind === 'idle-play' ? [cue.act] : [])
    expect(plays).toEqual(IDLE_SELF_TOUCH_CUES.map(([, act]) => act))
    // The longest act, a hand inspect, lasts at most 4.4 s and lets go 0.4 s after; the next cue waits for both.
    IDLE_SELF_TOUCH_CUES.slice(1).forEach(([at], k) => expect(at - IDLE_SELF_TOUCH_CUES[k][0]).toBeGreaterThan(4.4 + 0.4))
  })

  it('asks for each hands-together act and the wrist glance in turn, each after the last has ended, and ends before the idle time that settles her in', () => {
    const scenario = motion3dScenarios.find(scenario => scenario.id === 'idle-hands')
    if (!scenario)
      throw new Error('Missing idle-hands scenario')
    expect(scenario.warmupSeconds + (scenario.maxSeconds ?? 0)).toBeLessThan(120)
    const plays = scenario.timeline(1, scenario.seconds).flatMap(cue => cue.kind === 'idle-play' ? [cue.act] : [])
    expect(plays).toEqual(IDLE_HANDS_CUES.map(([, act]) => act))
    // The longest draw is the push stretch's 5.6 s; an act let go fades 0.4 s.
    IDLE_HANDS_CUES.slice(1).forEach(([at], k) => expect(at - IDLE_HANDS_CUES[k][0]).toBeGreaterThan(5.6 + 0.4))
    expect(IDLE_HANDS_CUES.at(-1)![0] + 5.6 + 0.4).toBeLessThan(scenario.seconds)
  })

  it('lets each held posture go to the settle, speech and an emotion, each inside its hold, and asks for two while she is settled', () => {
    const scenario = motion3dScenarios.find(scenario => scenario.id === 'idle-postures')
    if (!scenario)
      throw new Error('Missing idle-postures scenario')
    const cues = scenario.timeline(1, scenario.seconds)
    const at = (kind: Motion3dCue['kind']) => cues.filter(cue => cue.kind === kind).map(cue => cue.at)
    expect(cues.flatMap(cue => cue.kind === 'idle-play' ? [[cue.at, cue.act]] : [])).toEqual(IDLE_POSTURE_PLAYS)
    expect(at('emotion')).toEqual(IDLE_POSTURE_EMOTIONS)
    // The mind settles her after 120 s of idle, warm-up included, and again 120 s after speech ends. Every emotion starts
    // the count over, so none may come before the second settle. A hold lasts at least 20 s after its rise.
    const rise = { 'clasp-hold': 1, 'contrapposto': 1.5, 'hands-on-hips': 1.1, 'hands-behind': 1.8 } as const
    const voices = at('voice')
    const settles = [120 - scenario.warmupSeconds, voices.at(-1)! + 3 + 120]
    expect(Math.min(...IDLE_POSTURE_EMOTIONS)).toBeGreaterThan(settles[1])
    // The first emotion gets her up; each later one ends the posture before it.
    const ends = [settles[0], voices[1], voices[2], settles[1], ...IDLE_POSTURE_EMOTIONS.slice(1)]
    const held = IDLE_POSTURE_PLAYS.filter(([play]) => play < settles[0] || play > voices[0])
    expect(held.map(([, act]) => act)).toEqual(['clasp-hold', 'clasp-hold', 'contrapposto', 'contrapposto', 'clasp-hold', 'contrapposto', 'hands-on-hips', 'hands-on-hips', 'hands-behind'])
    held.forEach(([play, act], k) => {
      expect(ends[k] - play, `${act} at ${play}`).toBeGreaterThan(rise[act])
      expect(ends[k] - play, `${act} at ${play}`).toBeLessThan(rise[act] + 20)
    })
    // The mind habituates a repeat of the emotion it showed last within 15 s into an episode without its gesture, which
    // would leave the posture held; the plays wait out each emotion's 13 s arm posture.
    IDLE_POSTURE_EMOTIONS.slice(1).forEach((emotion, k) => expect(emotion - IDLE_POSTURE_EMOTIONS[k]).toBeGreaterThan(15))
    held.filter(([play]) => play > IDLE_POSTURE_EMOTIONS[0]).forEach(([play]) => expect(play - Math.max(...IDLE_POSTURE_EMOTIONS.filter(emotion => emotion < play))).toBeGreaterThan(13))
    // Both kinds are asked for while she is settled, before speech stands her up.
    const refused = IDLE_POSTURE_PLAYS.filter(([play]) => play > settles[0] && play < voices[0])
    expect(refused.map(([, act]) => act)).toEqual(['clasp-hold', 'contrapposto'])
    expect(IDLE_POSTURE_EMOTIONS.at(-1)! + 3).toBeLessThan(scenario.seconds)
  })

  it('asks for every scripted act in turn, each after the last has ended, and ends before the idle time that settles her in', () => {
    const scenario = motion3dScenarios.find(scenario => scenario.id === 'idle-scripted')
    if (!scenario)
      throw new Error('Missing idle-scripted scenario')
    expect(scenario.warmupSeconds + (scenario.maxSeconds ?? 0)).toBeLessThan(120)
    const plays = scenario.timeline(1, scenario.seconds).flatMap(cue => cue.kind === 'idle-play' ? [cue.act] : [])
    expect(plays).toEqual(IDLE_SCRIPTED_CUES.map(([, act]) => act))
    // The self-touch kinds among them play in `idle-self-touch`, the hands-together ones and the wrist glance in `idle-hands`,
    // and the held postures in `idle-postures`; the four scenarios cue every scripted kind.
    const touches = [...IDLE_SELF_TOUCH_CUES, ...IDLE_HANDS_CUES, ...IDLE_POSTURE_PLAYS.filter(([, act]) => act !== 'contrapposto')].map(([, act]) => act)
    expect(plays.some(act => touches.includes(act))).toBe(false)
    expect(new Set([...plays, ...touches.filter(act => act !== 'hand-inspect')])).toEqual(new Set(IDLE_SCRIPTED_KINDS))
    // The longest scripted draw is an outfit look's 4.8 s; an act let go fades 0.4 s.
    IDLE_SCRIPTED_CUES.slice(1).forEach(([at], k) => expect(at - IDLE_SCRIPTED_CUES[k][0]).toBeGreaterThan(4.8 + 0.4))
    expect(IDLE_SCRIPTED_CUES.at(-1)![0] + 4.8 + 0.4).toBeLessThan(scenario.seconds)
  })

  it('sets an idle drive only in the scenarios that judge the idle scheduler, and replays idle\'s timeline in idle-drive, music, and music-beat', () => {
    expect(motion3dScenarios.filter(scenario => scenario.idleDrive).map(scenario => [scenario.id, scenario.idleDrive?.name])).toEqual([['idle-drive', 'qa-neutral-day'], ['music', 'qa-neutral-day'], ['music-beat', 'qa-neutral-day'], ['sleepy-no-clip', 'qa-neutral-day-away'], ['idle-acts', 'qa-cued-acts'], ['idle-self-touch', 'qa-cued-acts'], ['idle-hands', 'qa-cued-acts'], ['idle-postures', 'qa-cued-acts'], ['idle-scripted', 'qa-cued-acts']])
    const timeline = (id: string) => motion3dScenarios.find(scenario => scenario.id === id)?.timeline(3, 600)
    expect(timeline('idle-drive')).toEqual(timeline('idle'))
    expect(timeline('music')).toEqual(timeline('idle'))
    expect(timeline('music-beat')).toEqual(timeline('idle'))
  })

  it('runs music-beat as music with a detector\'s beats at 120 BPM, and sends beats in no other scenario', () => {
    const music = motion3dScenarios.find(scenario => scenario.id === 'music')
    const beat = motion3dScenarios.find(scenario => scenario.id === 'music-beat')
    expect(beat).toEqual({ ...music, id: 'music-beat', beats: { bpm: 120, jitterSeconds: 0.02 }, timeline: beat?.timeline })
    expect(motion3dScenarios.filter(scenario => scenario.beats).map(scenario => scenario.id)).toEqual(['music-beat'])
  })

  it('scripts a run\'s beats as a pure function of its seed: a loose detector\'s onsets around a steady beat', () => {
    const spec = { bpm: 120, jitterSeconds: 0.02 }
    const { beats, onsets } = scriptBeats(1, -10, 600, spec)
    expect(scriptBeats(1, -10, 600, spec)).toEqual({ beats, onsets })
    expect(scriptBeats(2, -10, 600, spec).onsets).not.toEqual(onsets)
    expect(beats).toHaveLength(1220)
    expect(beats.slice(1).every((at, i) => Math.abs(at - beats[i] - 0.5) < 1e-9)).toBe(true)
    // About one beat in ten missed and one extra in ten: as many onsets as beats, give or take.
    expect(Math.abs(onsets.length - beats.length)).toBeLessThan(0.05 * beats.length)
    expect(onsets.slice(1).every((onset, i) => onset.at >= onsets[i].at)).toBe(true)
    // Every onset arrives within its jitter of a beat or of an off-beat between two beats.
    const onBeat = onsets.filter(onset => beats.some(at => Math.abs(onset.at - at) <= 0.02 + 1e-9))
    expect(onBeat.length / beats.length).toBeGreaterThan(0.85)
    expect(onBeat.length / beats.length).toBeLessThan(0.95)
  })

  it('runs music as an idle-class scenario whose drive is the plain QA drive, named in its provenance', () => {
    const scenario = motion3dScenarios.find(scenario => scenario.id === 'music')
    if (!scenario?.idleDrive)
      throw new Error('Missing music scenario drive')
    expect([scenario.version, scenario.class, scenario.warmupSeconds, scenario.seconds, scenario.maxSeconds]).toEqual([1, 'idle', 10, 60, 600])
    const detail = idleDriveDetail(scenario.idleDrive)
    expect(detail.idleDrive).toBe('qa-neutral-day')
    expect(JSON.parse(detail.idleDriveValues)).toEqual(QA_IDLE_DRIVE)
    // The runner tells the character mind music plays; no other scenario does.
    expect(motion3dScenarios.filter(scenario => scenario.music).map(scenario => scenario.id)).toEqual(['music', 'music-beat'])
  })

  it.each([1, 2, 3])('speaks version 2 for seed %i: fifteen peaks at least 0.9 s apart, three energies and one chat reply', (seed) => {
    const scenario = motion3dScenarios.find(scenario => scenario.id === 'speak')
    if (!scenario)
      throw new Error('Missing speak scenario')
    expect(scenario.version).toBe(2)
    const cues = scenario.timeline(seed, 60)
    const voices = cues.flatMap(cue => cue.kind === 'voice' ? [cue] : [])
    expect(voices.map(cue => cue.seconds)).toEqual([8, 8, 8])
    for (const cue of voices) {
      expect(cue.emphasis).toHaveLength(5)
      expect(cue.envelope).toHaveLength(8 * 60)
      expect(cue.envelope.every(level => level >= 0 && level <= 1)).toBe(true)
      expect(cue.emphasis.every(peak => peak.at >= 0 && peak.at < cue.seconds && peak.strength >= 0.35 && peak.strength <= 0.95)).toBe(true)
      cue.emphasis.slice(1).forEach((peak, i) => expect(peak.at - cue.emphasis[i].at).toBeGreaterThanOrEqual(0.9))
      // The utterance's energy is set as it starts.
      expect(cues.find(other => other.kind === 'energy' && other.at === cue.at)).toBeDefined()
    }
    const levels = cues.flatMap(cue => cue.kind === 'energy' && voices.some(voice => voice.at === cue.at) ? [cue.level] : [])
    expect(levels.sort()).toEqual([0.45, 0.65, 0.85])
    const shown = cues.filter(cue => cue.kind === 'chat' && cue.target !== null)
    expect(shown).toHaveLength(1)
    expect(shown[0]).toMatchObject({ unfold: true })
    expect(voices.filter(voice => voice.at > shown[0].at && voice.at - shown[0].at <= 0.5)).toHaveLength(1)
  })

  it.each([1, 2, 3])('talks in turns for seed %i: a mouth level that opens and closes inside each turn, 3 to 6 s of listening between turns, and no energy or mood', (seed) => {
    const scenario = motion3dScenarios.find(scenario => scenario.id === 'talk')
    if (!scenario)
      throw new Error('Missing talk scenario')
    const cues = scenario.timeline(seed, 60)
    expect(cues.length).toBeGreaterThanOrEqual(1)
    expect(cues.every(cue => cue.kind === 'voice')).toBe(true)
    for (const cue of cues) {
      if (cue.kind !== 'voice')
        continue
      expect(cue.seconds).toBeGreaterThanOrEqual(2 - TALK_VOICE.voicedSeconds[0] - TALK_VOICE.silentSeconds[3])
      expect(cue.at + cue.seconds).toBeLessThanOrEqual(59.5)
      expect(cue.envelope).toHaveLength(Math.ceil(cue.seconds * 60))
      expect(cue.emphasis).toEqual([])
      expect(Math.min(...cue.envelope)).toBeGreaterThanOrEqual(0)
      // The lip-sync caps the mouth at the highest peak level measured.
      expect(Math.max(...cue.envelope)).toBeLessThanOrEqual(TALK_VOICE.peakLevel[4])
      expect(Math.max(...cue.envelope)).toBeGreaterThanOrEqual(TALK_VOICE.peakLevel[0])
      // No silence inside a turn outlasts the longest one drawn.
      let silent = 0
      for (const level of cue.envelope.slice(1)) {
        silent = level > 0 ? 0 : silent + 1
        expect(silent / 60).toBeLessThanOrEqual(TALK_VOICE.silentSeconds[3] + 1 / 60)
      }
    }
    cues.slice(1).forEach((cue, i) => {
      const previous = cues[i]
      if (cue.kind !== 'voice' || previous.kind !== 'voice')
        return
      expect(cue.at - previous.at - previous.seconds).toBeGreaterThanOrEqual(3)
      expect(cue.at - previous.at - previous.seconds).toBeLessThanOrEqual(6)
    })
  })

  it.each([1, 2, 3])('speaks in phrases for seed %i: two to four phrases an utterance, silent pauses between them, and no energy or mood', (seed) => {
    const scenario = motion3dScenarios.find(scenario => scenario.id === 'speak-phrases')
    if (!scenario)
      throw new Error('Missing speak-phrases scenario')
    const cues = scenario.timeline(seed, 60)
    expect(cues.every(cue => cue.kind === 'voice')).toBe(true)
    for (const cue of cues) {
      if (cue.kind !== 'voice')
        continue
      expect(cue.at + cue.seconds).toBeLessThanOrEqual(60)
      // A phrase is a run of frames on the 0.1 floor or above; a pause is a run of silent frames inside the utterance.
      const spoken = cue.envelope.map(level => level >= 0.1)
      const phrases = spoken.filter((on, i) => on && !spoken[i - 1]).length
      expect(phrases).toBeGreaterThanOrEqual(2)
      expect(phrases).toBeLessThanOrEqual(4)
      expect(cue.emphasis.length).toBeGreaterThanOrEqual(2 * phrases)
      expect(cue.emphasis.every(peak => spoken[Math.round(peak.at * 60)] && peak.strength >= 0.35 && peak.strength <= 0.95)).toBe(true)
    }
    cues.slice(1).forEach((cue, i) => {
      const previous = cues[i]
      if (cue.kind === 'voice' && previous.kind === 'voice')
        expect(cue.at - previous.at - previous.seconds).toBeGreaterThanOrEqual(2.5)
    })
  })

  // Version 3 (E/g3/own2/rules-v2.md): every time follows from the timeline's own labelled peaks and utterances, by one
  // rule for every seed. Seeds 1 to 6 are the criterion's pool.
  it('claims and pokes 50 ms after the A peaks nearest 3 s and 5 s, releases in the silence after B, and claims and releases again 50 ms after C\'s first and third peaks, for seeds 1 to 6', () => {
    const scenario = motion3dScenarios.find(scenario => scenario.id === 'gesture-under-clip')
    if (!scenario)
      throw new Error('Missing gesture-under-clip scenario')
    expect(scenario.version).toBe(3)
    for (let seed = 1; seed <= 6; seed++) {
      const cues = scenario.timeline(seed, 30)
      const [a, b, c] = cues.flatMap(cue => cue.kind === 'voice' ? [cue] : [])
      const [claim, second] = cues.filter(cue => cue.kind === 'clip-claim')
      const [release, secondRelease] = cues.filter(cue => cue.kind === 'clip-release')
      const poke = cues.find(cue => cue.kind === 'touch')
      if (!claim || !second || !release || !secondRelease || poke?.kind !== 'touch')
        throw new Error('Expected two claims, a poke and two releases')
      const nearestA = (t: number) => a.emphasis.map(peak => a.at + peak.at).reduce((best, peak) => Math.abs(peak - t) < Math.abs(best - t) ? peak : best)
      expect(claim.at).toBeCloseTo(nearestA(3) + 0.05, 9)
      expect(poke.at).toBeCloseTo(nearestA(5) + 0.05, 9)
      const full = { from: claim.at + LAYER_FADE_SECONDS.upperIn, to: release.at }
      expect(poke.at).toBeGreaterThan(full.from)
      expect(poke.at).toBeLessThan(a.at + a.seconds)
      expect(release.at).toBeCloseTo(b.at + b.seconds + 1.5, 9)
      // The stale window and the rest instant close before C can start a unit.
      expect(c.at).toBeGreaterThanOrEqual(release.at + 1 + LAYER_FADE_SECONDS.upperOut)
      const peaks = [a, b].flatMap(voice => voice.emphasis.map(peak => voice.at + peak.at))
      expect(full.to - full.from).toBeGreaterThanOrEqual(8)
      expect(peaks.filter(t => t >= full.from && t <= full.to).length).toBeGreaterThanOrEqual(3)
      // Revision B: the second claim and release follow C's labelled peaks, after the first release's stale window, and
      // its own stale window closes inside the run.
      const cPeaks = c.emphasis.map(peak => c.at + peak.at)
      expect(second.at).toBeCloseTo(cPeaks[0] + 0.05, 9)
      expect(secondRelease.at).toBeCloseTo(cPeaks[2] + 0.05, 9)
      expect(second.at).toBeGreaterThan(release.at + 1 + LAYER_FADE_SECONDS.upperOut)
      expect(secondRelease.at + 1 + LAYER_FADE_SECONDS.upperOut).toBeLessThan(30)
    }
  })

  it('pulses every emotion clear and then strong past the mind\'s habituation, never right after the same emotion', () => {
    const scenario = motion3dScenarios.find(scenario => scenario.id === 'emotion-bands')
    if (!scenario)
      throw new Error('Missing emotion-bands scenario')
    const { habituationWindow } = defaultExpressionPerformanceSettings.intensity
    for (const seed of [1, 2, 3]) {
      const pulses = scenario.timeline(seed, scenario.seconds).flatMap(cue => cue.kind === 'emotion' ? [cue] : [])
      expect(pulses.map(cue => `${cue.emotion}-${cue.band}`).sort()).toEqual(PERFORMANCE_EMOTIONS.filter(emotion => emotion !== 'neutral').flatMap(emotion => [`${emotion}-clear`, `${emotion}-strong`]).sort())
      pulses.forEach((cue, k) => {
        expect(cue.emotion, `${cue.trialId}`).not.toBe(pulses[k - 1]?.emotion)
        if (cue.band === 'strong')
          expect(cue.at - pulses.find(other => other.emotion === cue.emotion && other.band === 'clear')!.at, `${cue.trialId}`).toBeGreaterThan(habituationWindow)
      })
    }
  })

  it('covers every emotion three times across seeds one to six with unique pooled trial ids', () => {
    const scenario = motion3dScenarios.find(scenario => scenario.id === 'emotions')
    if (!scenario)
      throw new Error('Missing emotions scenario')
    const coverage = new Map<string, number>()
    const trialIds: string[] = []
    for (let seed = 1; seed <= 6; seed++) {
      const cues = scenario.timeline(seed, 120)
      const emotions = cues.filter(cue => cue.kind === 'emotion')
      const placebos = cues.filter(cue => cue.kind === 'placebo')
      const gestures = cues.filter(cue => cue.kind === 'gesture')
      expect(emotions).toHaveLength(6)
      expect(placebos).toHaveLength(2)
      expect(gestures.map(cue => cue.gesture).sort()).toEqual(['glance', 'lean', 'nod', 'shake', 'shrug'])
      expect(gestures.every(cue => cue.at >= 100 && cue.at < 120)).toBe(true)
      const trials = [...emotions, ...placebos].sort((a, b) => a.at - b.at)
      for (let i = 1; i < trials.length; i++)
        expect(trials[i].at - trials[i - 1].at).toBeCloseTo(12, 10)
      for (const cue of emotions) {
        coverage.set(cue.emotion, (coverage.get(cue.emotion) ?? 0) + 1)
        expect(cue.band).toBe('clear')
      }
      for (const cue of trials) {
        if (cue.trialId === undefined)
          throw new Error('Missing trial id')
        trialIds.push(cue.trialId)
      }
    }
    expect(Object.fromEntries(coverage)).toEqual(Object.fromEntries(PERFORMANCE_EMOTIONS.map(emotion => [emotion, 3])))
    expect(new Set(trialIds).size).toBe(48)
  })
})
