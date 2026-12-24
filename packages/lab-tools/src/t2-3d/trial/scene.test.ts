import type { LibraryTrialCue, LibraryTrialFrame } from '@proj-airi/motion-driver-humanoid/library'

import type { TrialScene } from './scene'

import { describe, expect, it } from 'vitest'

import { heelStrikes, lastGoal, trialCues } from './scene'

const DEFAULT: TrialScene = { scene: 'default', speech: 'none', distance: 4, urgency: 0.5, goalAt: 1, waveAt: 2.4, waveSide: 'right' }
const PERFORMANCE: TrialScene = { ...DEFAULT, scene: 'performance', distance: 6.8 }

/** Each cue as `kind@time`, trial seconds to two places. */
function timeline(cues: readonly LibraryTrialCue[]): string[] {
  return cues.map(cue => `${cue.kind}@${cue.at.toFixed(2)}`)
}

function accentCount(cues: readonly LibraryTrialCue[], kind: 'speak' | 'retime'): number[] {
  return cues.flatMap(cue => cue.kind === kind ? [cue.accents.length] : [])
}

describe('trialCues', () => {
  it('walks the default scene to its goal and waves to the side it names, after the warm-up second', () => {
    expect(trialCues(DEFAULT)).toEqual([
      { at: 2, kind: 'goal', x: 4, urgency: 0.5 },
      { at: 3.4, kind: 'wave', target: [3, 1.5, 3] },
    ])
    expect(trialCues({ ...DEFAULT, waveSide: 'left' })[1]).toEqual({ at: 3.4, kind: 'wave', target: [3, 1.5, -3] })
    expect(timeline(trialCues({ ...DEFAULT, waveSide: 'none' }))).toEqual(['goal@2.00'])
  })

  it('plays the performance scene\'s acts when she does not speak', () => {
    expect(timeline(trialCues(PERFORMANCE))).toEqual([
      'look@3.25',
      'goal@5.25',
      'look@9.38',
      'look@13.50',
      'nod@18.60',
      'wave@20.80',
      'touch@26.00',
      'nod@29.30',
    ])
  })

  it('replaces the performance scene\'s acts with the three phrases and their variants', () => {
    const walk = ['look@3.25', 'goal@5.25', 'look@9.38', 'look@13.50']
    const phrases = trialCues({ ...PERFORMANCE, speech: 'phrases' })
    const retimed = trialCues({ ...PERFORMANCE, speech: 'retimed' })
    const interrupted = trialCues({ ...PERFORMANCE, speech: 'interrupted' })
    const late = trialCues({ ...PERFORMANCE, speech: 'late' })

    expect(timeline(phrases)).toEqual([...walk, 'speak@18.40', 'nod@29.30'])
    expect(accentCount(phrases, 'speak')).toEqual([10])
    expect(phrases.find(cue => cue.kind === 'speak')).toMatchObject({ until: 28.95 })
    expect(timeline(retimed)).toEqual([...walk, 'speak@18.40', 'retime@21.95', 'nod@29.30'])
    expect(accentCount(retimed, 'retime')).toEqual([7])
    expect(timeline(interrupted)).toEqual([...walk, 'speak@18.40', 'stop-speech@23.00', 'nod@29.30'])
    expect(timeline(late)).toEqual([...walk, 'speak@18.40', 'retime@26.08', 'nod@29.30'])
    expect(accentCount(late, 'speak')).toEqual([7])
    expect(accentCount(late, 'retime')).toEqual([3])
  })

  it('ends the bow scene at its goal and the idle scene where she started', () => {
    const bow = trialCues({ ...DEFAULT, scene: 'bow' })
    const idle = trialCues({ ...DEFAULT, scene: 'idle' })

    expect(timeline(bow)).toEqual(['bow@2.00', 'goal@2.60'])
    expect(lastGoal(bow)).toBe(3)
    expect(timeline(idle)).toEqual(['look@11.00', 'look@19.00', 'touch@26.00', 'look@41.00', 'nod@51.00', 'touch@61.00', 'bow@71.00', 'wave@81.00'])
    expect(lastGoal(idle)).toBe(0)
  })
})

describe('heelStrikes', () => {
  type Contacts = LibraryTrialFrame['pose']['contacts']
  const frame = (time: number, contacts: Contacts) => ({ time, pose: { root: [0, 0.9, 0] as const, facing: [0, 0, 0, 1] as const, rotations: {}, contacts } })

  it('reports each foot landing on its heel once, by frame index, and not a flat landing or a roll onto the ball', () => {
    const frames = [
      frame(0, { left: { pivot: 'flat', id: 1 }, right: { pivot: 'flat', id: 2 } }),
      frame(0.1, { left: { pivot: 'flat', id: 1 }, right: null }),
      frame(0.2, { left: { pivot: 'ball', id: 1 }, right: { pivot: 'heel', id: 3 } }),
      frame(0.3, { left: null, right: { pivot: 'heel', id: 3 } }),
      frame(0.4, { left: { pivot: 'heel', id: 4 }, right: { pivot: 'flat', id: 3 } }),
      frame(0.5, { left: { pivot: 'flat', id: 4 }, right: { pivot: 'ball', id: 3 } }),
    ]

    expect(heelStrikes(frames)).toEqual([
      { index: 2, time: 0.2, foot: 'right' },
      { index: 4, time: 0.4, foot: 'left' },
    ])
  })
})
