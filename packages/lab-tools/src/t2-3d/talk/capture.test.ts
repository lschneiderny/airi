import process from 'node:process'

import { parseTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'
import { describe, expect, it } from 'vitest'

import { ingestSpeakerTake, SPEAKERS, speakerTakeName, speakerTakes } from './capture'

const mocapDir = process.env.AIRI_QA_MOCAP_DIR

describe('the set with many speakers', () => {
  it('names a take by its speaker\'s and its own number', () => {
    expect(speakerTakeName({ speaker: 3, take: 9 })).toBe('speaker-03-take-009')
    expect(speakerTakeName({ speaker: 30, take: 111 })).toBe('speaker-30-take-111')
  })

  it.runIf(mocapDir)('holds the takes every speaker recorded, and one speaker lacks one', async () => {
    const counts = await Promise.all(Array.from({ length: SPEAKERS.count }, async (_, i) => (await speakerTakes(mocapDir ?? '', i + 1)).length))
    expect(counts.filter(count => count === SPEAKERS.takes.length)).toHaveLength(SPEAKERS.count - 1)
    expect(counts[14]).toBe(SPEAKERS.takes.length - 1)
  })

  it.runIf(mocapDir)('reads a take through the joints the talk reading needs, also a file that ends before its header\'s count', async () => {
    // Speaker 5's take 16 holds 9,093 rows at 120 Hz for the 9,120 its header counts.
    const take = (await speakerTakes(mocapDir ?? '', 5)).find(own => own.take === 16)!
    const { trace } = parseTrace(await ingestSpeakerTake(mocapDir ?? '', take))
    expect(trace.frames).toBe(Math.floor(9093 / 2))
    for (const bone of ['hips', 'upperChest', 'head', 'leftUpperArm', 'rightHand'] as const)
      expect(trace.rig.bones, bone).toContain(bone)
  }, 120000)
})
