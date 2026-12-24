import type { SpeechActingBody, SpeechStress } from './speech-acting'

import { describe, expect, it, vi } from 'vitest'

import { SpeechActing } from './speech-acting'

const RATE = 16000

/** One syllable 180 ms long at `at` seconds, in `seconds` of quiet audio. */
function syllableAt(seconds: number, at: number[]): Float32Array {
  const samples = new Float32Array(Math.round(seconds * RATE))
  for (const start of at) {
    for (let i = 0; i < 0.18 * RATE; i++)
      samples[Math.round(start * RATE) + i] = 0.4 * Math.sin(2 * Math.PI * 220 * i / RATE)
  }
  return samples
}

function fakeBody(lead: number) {
  const spoken: (readonly SpeechStress[] | null)[] = []
  const body: SpeechActingBody & { spoken: typeof spoken } = {
    spoken,
    speechLead: vi.fn(() => lead),
    speak: stresses => spoken.push(stresses),
    cancelSpeech: vi.fn(),
  }
  return body
}

describe('speechActing', () => {
  it('asks for the opening lead within the allowance and times the stresses from the delayed first sample', () => {
    const body = fakeBody(0.3)
    let now = 1000
    const acting = new SpeechActing({ body: () => body, nowMs: () => now, allowanceMs: 150 })
    const lead = acting.ready('a', { samples: syllableAt(1, [0.1, 0.6]), sampleRate: RATE, offsetMs: 0, playableAtMs: 1000, first: true, opening: true })

    expect(lead).toBe(150)
    expect(body.speechLead).toHaveBeenCalledWith([{ in: expect.closeTo(0.1, 1), strength: expect.closeTo(1, 1) }, { in: expect.closeTo(0.6, 1), strength: expect.closeTo(1, 1) }], 0.15)
    const stresses = body.spoken.at(-1)!
    expect(stresses.map(stress => stress.in)).toEqual([expect.closeTo(0.25, 1), expect.closeTo(0.75, 1)])

    // Once the sample plays, a few milliseconds late, the stresses follow the played audio.
    now = 1160
    acting.started('a', 1160)
    expect(body.spoken.at(-1)!.map(stress => stress.in)).toEqual([expect.closeTo(0.1, 1), expect.closeTo(0.6, 1)])
  })

  it('asks for nothing on a later clip, without a stress, or without an acting body', () => {
    const body = fakeBody(0.3)
    const acting = new SpeechActing({ body: () => body, nowMs: () => 0, allowanceMs: 150 })
    expect(acting.ready('later', { samples: syllableAt(1, [0.1]), sampleRate: RATE, offsetMs: 0, playableAtMs: 0, first: true, opening: false })).toBe(0)
    expect(acting.ready('quiet', { samples: new Float32Array(RATE), sampleRate: RATE, offsetMs: 0, playableAtMs: 0, first: true, opening: true })).toBe(0)
    const none = new SpeechActing({ body: () => null, nowMs: () => 0, allowanceMs: 150 })
    expect(none.ready('a', { samples: syllableAt(1, [0.1]), sampleRate: RATE, offsetMs: 0, playableAtMs: 0, first: true, opening: true })).toBe(0)
    expect(body.speechLead).not.toHaveBeenCalled()
  })

  it('cancels what the body prepared when the clip is withdrawn before it is heard, and reports both', () => {
    const body = fakeBody(0.3)
    const onReport = vi.fn()
    const acting = new SpeechActing({ body: () => body, nowMs: () => 0, allowanceMs: 150, onReport })
    acting.ready('a', { samples: syllableAt(1, [0.1]), sampleRate: RATE, offsetMs: 0, playableAtMs: 0, first: true, opening: true })
    acting.ended('a', 'withdrawn')
    expect(body.cancelSpeech).toHaveBeenCalledOnce()
    expect(body.spoken.at(-1)).toBeNull()
    // The syllable's rise is dated to the last quiet 10 ms frame before it.
    expect(onReport.mock.calls.map(([report]) => report)).toEqual([
      { phase: 'ready', opening: true, acting: true, leadMs: 150, firstStressMs: 90, stresses: 1 },
      { phase: 'cancel', status: 'withdrawn' },
    ])
  })

  it('cancels the prepared beat when the turn is interrupted, before its clip reports the withdrawal', () => {
    const body = fakeBody(0.3)
    const acting = new SpeechActing({ body: () => body, nowMs: () => 0, allowanceMs: 150 })
    acting.ready('a', { samples: syllableAt(1, [0.1]), sampleRate: RATE, offsetMs: 0, playableAtMs: 0, first: true, opening: true })
    // An interrupt drains the turn first; the clip's own withdrawal arrives after the clips are gone.
    acting.clear()
    acting.ended('a', 'withdrawn')
    expect(body.cancelSpeech).toHaveBeenCalledOnce()
  })

  it('times a streamed block that arrives late from when it plays, not from the clip\'s first sample', () => {
    const body = fakeBody(0)
    const acting = new SpeechActing({ body: () => body, nowMs: () => 0, allowanceMs: 150 })
    const audio = syllableAt(1, [0.1, 0.7])
    const half = RATE / 2
    acting.ready('s', { samples: audio.subarray(0, half), sampleRate: RATE, offsetMs: 0, playableAtMs: 0, first: true, opening: true })
    // The second half would follow at 500 ms, but arrives late and plays from 900 ms.
    acting.ready('s', { samples: audio.subarray(half), sampleRate: RATE, offsetMs: 500, playableAtMs: 900, first: false, opening: false })
    expect(body.spoken.at(-1)!.map(stress => stress.in)).toEqual([expect.closeTo(0.1, 1), expect.closeTo(1.1, 1)])
  })

  it('names each stress the same in every delivery, and lists one that sounded for 50 ms more', () => {
    const body = fakeBody(0)
    let now = 0
    const acting = new SpeechActing({ body: () => body, nowMs: () => now, allowanceMs: 150 })
    const clip = (id: string, playableAtMs: number) => acting.ready(id, { samples: syllableAt(1, [0.1, 0.6]), sampleRate: RATE, offsetMs: 0, playableAtMs, first: true, opening: false })
    clip('a', 0)
    clip('b', 1000)
    const ids = body.spoken.at(-1)!.map(stress => stress.id)
    expect(new Set(ids).size).toBe(4)

    // The second clip starts 400 ms late, 20 ms after the first clip's last stress and just after that clip ended.
    now = 620
    acting.ended('a', 'ended')
    acting.started('b', 1400)
    expect(body.spoken.at(-1)!.map(stress => stress.id)).toEqual(ids.slice(1))
    expect(body.spoken.at(-1)!.map(stress => stress.in)).toEqual([expect.closeTo(-0.02, 2), expect.closeTo(0.87, 2), expect.closeTo(1.38, 2)])
    now = 660
    acting.started('b', 1400)
    expect(body.spoken.at(-1)!.map(stress => stress.id)).toEqual(ids.slice(2))
  })

  it('withdraws a stopped clip\'s stresses, sounded or not, and still delivers the clips that remain', () => {
    const body = fakeBody(0)
    let now = 0
    const acting = new SpeechActing({ body: () => body, nowMs: () => now, allowanceMs: 150 })
    acting.ready('stopped', { samples: syllableAt(1, [0.1, 0.6]), sampleRate: RATE, offsetMs: 0, playableAtMs: 0, first: true, opening: false })
    acting.ready('remains', { samples: syllableAt(1, [0.1]), sampleRate: RATE, offsetMs: 0, playableAtMs: 1000, first: true, opening: false })
    const last = body.spoken.at(-1)!.at(-1)!.id
    now = 110
    acting.ended('stopped', 'stopped')
    expect(body.cancelSpeech).toHaveBeenCalledOnce()
    expect(body.spoken.at(-1)!.map(stress => stress.id)).toEqual([last])
  })

  it('adds a streamed clip\'s later stresses as their buffers arrive, without a lead', () => {
    const body = fakeBody(0.3)
    const acting = new SpeechActing({ body: () => body, nowMs: () => 0, allowanceMs: 150 })
    const audio = syllableAt(1, [0.1, 0.7])
    const half = RATE / 2
    expect(acting.ready('s', { samples: audio.subarray(0, half), sampleRate: RATE, offsetMs: 0, playableAtMs: 0, first: true, opening: true })).toBe(150)
    expect(acting.ready('s', { samples: audio.subarray(half), sampleRate: RATE, offsetMs: 500, playableAtMs: 650, first: false, opening: false })).toBe(0)
    expect(body.spoken.at(-1)!.map(stress => stress.in)).toEqual([expect.closeTo(0.25, 1), expect.closeTo(0.85, 1)])
    acting.ended('s', 'ended')
    expect(body.cancelSpeech).not.toHaveBeenCalled()
  })
})
