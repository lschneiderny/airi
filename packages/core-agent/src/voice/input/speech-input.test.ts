import type { TranscriptDocument, TranscriptSegment } from '../index'

import { describe, expect, it } from 'vitest'

import { SpeechInput } from '../index'

const words: TranscriptSegment = { id: 'words', revision: 1, text: 'air', tokens: [{ text: 'air', start: 0, end: 3 }], final: false }
const more: TranscriptSegment = { id: 'more', revision: 0, text: ' listens', tokens: [], final: false }
const rename = { edits: [{ segmentId: 'words', range: { kind: 'segment' as const }, expectedText: 'air', replacement: 'AIRI' }], evidenceIds: [] }
// `openInput` corrects only `words`, so this edit overlaps no active correction.
const free = { edits: [{ segmentId: 'more', range: { kind: 'segment' as const }, expectedText: ' listens', replacement: ' hears' }], evidenceIds: [] }
const alice = { candidates: [{ speakerId: 'alice', score: 0.9 }], voicedMs: 400 }

/** An input at raw revision 3, with one correction and one speaker update. `trace` holds what a subscriber received. */
function openInput(segments = [words]) {
  const input = new SpeechInput('input', 'session')
  const trace: TranscriptDocument[] = []
  input.accept({ type: 'update', revision: 3, segments })
  input.patch('user', rename, true)
  input.updateSpeakers(alice)
  input.subscribe(document => trace.push(document))
  return { input, trace }
}

/** A copy of everything that a reader can see, so a change in place shows too. */
function visible({ document, transcript }: SpeechInput) {
  const { raw, corrected, history, patchHistory, ended } = transcript
  return structuredClone({ document, raw, corrected, history, patchHistory, ended })
}

// No test here awaits. A write that is visible only after a microtask fails.
describe('speechInput writes', () => {
  it('shows each change to the reader and the subscriber before the write returns', () => {
    const input = new SpeechInput('input', 'session')
    const trace: TranscriptDocument[] = []
    input.subscribe(document => trace.push(document))

    input.accept({ type: 'update', revision: 1, segments: [words] })
    expect(input.document).toMatchObject({ version: 1, raw: { revision: 1, text: 'air' }, corrected: { revision: 1, text: 'air' } })
    expect(trace).toEqual([input.document])

    expect(input.patch('user', rename, true)).toEqual({ status: 'applied' })
    expect(input.document).toMatchObject({ version: 2, raw: { revision: 1, text: 'air' }, corrected: { revision: 2, text: 'AIRI' } })
    expect(trace.slice(1)).toEqual([input.document])

    expect(input.updateSpeakers(alice)).toEqual({ status: 'applied' })
    expect(input.document).toMatchObject({ version: 3, raw: { revision: 1 }, corrected: { revision: 2 }, speakers: { ...alice, revision: 1 } })
    expect(trace.slice(2)).toEqual([input.document])

    expect(input.updateSpeakers({ ...alice, voicedMs: 800 })).toEqual({ status: 'applied' })
    expect(input.document).toMatchObject({ version: 4, speakers: { voicedMs: 800, revision: 2 } })
    expect(trace.slice(3)).toEqual([input.document])
  })

  it('accepts a gap in raw revisions and an unchanged segment at its old revision', () => {
    const { input, trace } = openInput()

    input.accept({ type: 'update', revision: 9, segments: [words, more] })

    expect(input.document).toMatchObject({ version: 4, raw: { revision: 9, text: 'air listens' }, corrected: { revision: 3, text: 'AIRI listens' } })
    expect(input.document.raw.segments[0].revision).toBe(1)
    expect(input.transcript.history.map(({ revision, text }) => [revision, text])).toEqual([[3, 'air'], [9, 'air listens']])
    expect(trace).toEqual([input.document])
  })

  it('raises the corrected revision when a raw update invalidates an edit', () => {
    const { input, trace } = openInput()
    const before = input.document.corrected.revision

    input.accept({ type: 'update', revision: 4, segments: [{ ...words, revision: 2, text: 'hair', tokens: [] }] })

    expect(input.document).toMatchObject({ version: 4, raw: { revision: 4 }, corrected: { text: 'hair' } })
    expect(input.document.corrected.revision).toBeGreaterThan(before)
    expect(input.transcript.patchHistory).toMatchObject([{ author: 'user', active: false }])
    expect(trace).toEqual([input.document])
  })

  it.each([
    ['equal', 3],
    ['lower', 2],
    ['fractional', 3.5],
    ['unsafe', Number.MAX_SAFE_INTEGER + 1],
  ])('changes nothing for an %s raw revision', (_, revision) => {
    const { input, trace } = openInput()
    const before = visible(input)

    expect(() => input.accept({ type: 'update', revision, segments: [{ ...words, revision: 2, text: 'hair', tokens: [] }] })).toThrow('Transcription revisions must increase')

    expect(visible(input)).toEqual(before)
    expect(trace).toEqual([])
  })

  it.each<[string, Partial<TranscriptSegment>]>([
    ['text', { text: 'airy' }],
    ['tokens', { tokens: [{ text: 'ai', start: 0, end: 2 }, { text: 'r', start: 2, end: 3 }] }],
    ['token range', { tokens: [{ text: 'ai', start: 0, end: 2 }] }],
    ['finality', { final: true }],
    ['revision to a lower one', { revision: 0 }],
  ])('changes nothing for a segment that changes its %s without a newer revision', (_, change) => {
    // The same change is valid at a newer segment revision, so only the old revision can refuse it.
    expect(() => openInput().input.accept({ type: 'update', revision: 4, segments: [{ ...words, ...change, revision: 2 }] })).not.toThrow()

    const { input, trace } = openInput()
    const before = visible(input)

    expect(() => input.accept({ type: 'update', revision: 4, segments: [{ ...words, ...change }] })).toThrow('Changed segment requires a new revision')

    expect(visible(input)).toEqual(before)
    expect(trace).toEqual([])
  })

  it('changes nothing for an edit that is stale, conflicts, or comes from a plugin during transcription', () => {
    const { input, trace } = openInput([words, more])
    const before = visible(input)

    expect(input.patch('user', { edits: [{ ...rename.edits[0], segmentId: 'gone' }], evidenceIds: [] }, true)).toEqual({ status: 'rejected', reason: 'stale' })
    expect(input.patch('user', rename, true)).toEqual({ status: 'rejected', reason: 'conflict' })
    expect(input.patch('plugin', free)).toEqual({ status: 'rejected', reason: 'denied' })

    expect(visible(input)).toEqual(before)
    expect(trace).toEqual([])
    // The same edit applies for the user, so only its plugin origin can cause the refusal.
    expect(input.patch('user', free, true)).toEqual({ status: 'applied' })
  })

  it.each<[string, Partial<typeof alice>]>([
    ['a negative duration', { voicedMs: -1 }],
    ['a duration that is not finite', { voicedMs: Number.NaN }],
    ['a score that is not finite', { candidates: [{ speakerId: 'alice', score: Number.NaN }] }],
    ['an empty speaker ID', { candidates: [{ speakerId: '', score: 0.9 }] }],
  ])('changes nothing for speaker evidence with %s', (_, change) => {
    const { input, trace } = openInput()
    const before = visible(input)

    expect(() => input.updateSpeakers({ ...alice, ...change })).toThrow('Invalid speaker evidence')

    expect(visible(input)).toEqual(before)
    expect(trace).toEqual([])
    // The same input still takes valid evidence, so only the changed field can cause the refusal.
    expect(input.updateSpeakers(alice)).toEqual({ status: 'applied' })
  })

  it('completes only at the final raw revision, and adds no raw revision', () => {
    const { input, trace } = openInput()
    const open = visible(input)
    expect(() => input.accept({ type: 'complete', revision: 3 })).toThrow('Transcription completion does not match final text')
    expect(visible(input)).toEqual(open)

    input.accept({ type: 'update', revision: 4, segments: [{ ...words, revision: 2, final: true }] })
    const final = visible(input)
    expect(() => input.accept({ type: 'complete', revision: 5 })).toThrow('Transcription completion does not match final text')
    expect(visible(input)).toEqual(final)

    input.accept({ type: 'complete', revision: 4 })
    expect(visible(input)).toEqual({ ...final, document: { ...final.document, version: 5 }, ended: true })
    expect(trace.map(({ version, raw }) => [version, raw.revision])).toEqual([[4, 4], [5, 4]])

    const completed = visible(input)
    expect(() => input.accept({ type: 'update', revision: 5, segments: [] })).toThrow('Transcription emitted after completion')
    expect(visible(input)).toEqual(completed)
    expect(trace).toHaveLength(2)
  })

  it('takes a plugin edit but no speaker update once transcription ends', () => {
    const input = new SpeechInput('input', 'session')
    const trace: TranscriptDocument[] = []
    input.accept({ type: 'update', revision: 1, segments: [{ ...words, final: true }] })
    input.accept({ type: 'complete', revision: 1 })
    input.finishTranscription()
    input.subscribe(document => trace.push(document))
    const before = visible(input)

    expect(input.updateSpeakers(alice)).toEqual({ status: 'rejected', reason: 'closed' })
    expect(visible(input)).toEqual(before)
    expect(trace).toEqual([])

    expect(input.patch('plugin', rename)).toEqual({ status: 'applied' })
    expect(input.document).toMatchObject({ version: 3, raw: { revision: 1, text: 'air' }, corrected: { revision: 2, text: 'AIRI' } })
    expect(trace).toEqual([input.document])
  })

  it('refuses every write after the seal', () => {
    // The same edit applies before the seal, so only the seal can refuse it.
    expect(openInput([words, more]).input.patch('user', free, true)).toEqual({ status: 'applied' })

    const { input, trace } = openInput([words, more])
    input.seal()
    const before = visible(input)

    expect(() => input.accept({ type: 'update', revision: 4, segments: [{ ...words, revision: 2, text: 'hair', tokens: [] }] })).toThrow('Speech input is closed')
    expect(input.patch('user', free, true)).toEqual({ status: 'rejected', reason: 'closed' })
    expect(input.updateSpeakers(alice)).toEqual({ status: 'rejected', reason: 'closed' })

    expect(visible(input)).toEqual(before)
    expect(trace).toEqual([])
  })
})
