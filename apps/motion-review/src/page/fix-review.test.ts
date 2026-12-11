import type { SideMark } from '@proj-airi/lab-tools/t2-3d/review/store'

import type { FixReviewView } from '../fix-review-view'

import { describe, expect, it } from 'vitest'

import { answerOf, answerSummary, faultStatements, fixReviewSides, markSideNames } from './fix-review'

/** The recording after the fix is on the left. */
const SIDES: NonNullable<FixReviewView['sides']> = {
  left: { recording: 'after', commit: 'f1bed000ccdd', dirty: false },
  right: { recording: 'before', commit: 'c0ffee00aabb', dirty: false },
}
const mark = (side: SideMark['side'], order: number): SideMark => ({ kind: 'mark', at: '2026-12-06T10:05:00.000Z', session: '2026-12-06T10:04:00.000Z', order, time: 3, part: 'left-arm', word: null, note: null, side })
const answer = (over: Partial<NonNullable<FixReviewView['answer']>> = {}): FixReviewView['answer'] => ({ kind: 'answer', at: '2026-12-06T10:06:00.000Z', gone: 'yes', goneSide: 'left', worse: false, ...over })

describe('a fix review\'s sides', () => {
  it('have no name before an answer is saved', () => {
    expect(fixReviewSides({ sides: null })).toEqual([{ key: 'left', title: 'Left', detail: '' }, { key: 'right', title: 'Right', detail: '' }])
    expect(markSideNames({ sides: null })).toEqual({ left: 'Left side', right: 'Right side' })
  })

  it('name their recording and its commit afterwards', () => {
    expect(fixReviewSides({ sides: SIDES })).toEqual([
      { key: 'left', title: 'Left: after the fix', detail: 'f1bed000c' },
      { key: 'right', title: 'Right: before the fix', detail: 'c0ffee00a' },
    ])
    expect(markSideNames({ sides: SIDES })).toEqual({ left: 'After the fix', right: 'Before the fix' })
  })
})

describe('faultStatements', () => {
  const issue = { number: 181, title: 'Walk: head looks jerky', url: 'https://example.com/issues/181' }

  it('quotes the owner\'s description, then each mark with its word and its note', () => {
    expect(faultStatements({
      issue,
      parts: ['head'],
      marks: [{ scene: 'walk-1', part: 'head', time: 12.5, word: 'jerky', note: 'on every step' }, { scene: 'walk-2', part: 'head', time: 3, word: null, note: null }],
      words: 'the head bobs like a chicken',
    })).toEqual(['“the head bobs like a chicken”', 'Head · Jerky · “on every step”', 'Head'])
  })

  it('is empty when the fix review holds none of the owner\'s words', () => {
    expect(faultStatements({ issue, parts: [], marks: [], words: null })).toEqual([])
  })
})

describe('answerOf', () => {
  it('asks for what the draft still lacks, one thing at a time', () => {
    expect(answerOf({ gone: undefined, goneSide: undefined, worse: undefined }, 0)).toEqual({ missing: 'Say whether the fault is gone.' })
    expect(answerOf({ gone: 'partly', goneSide: undefined, worse: undefined }, 0)).toEqual({ missing: 'Choose the side on which the fault is gone.' })
    expect(answerOf({ gone: 'yes', goneSide: 'left', worse: undefined }, 0)).toEqual({ missing: 'Say whether anything got worse.' })
    expect(answerOf({ gone: 'yes', goneSide: 'left', worse: true }, 0)).toEqual({ missing: 'Mark what got worse, on the side where it looks worse.' })
    expect(answerOf({ gone: 'yes', goneSide: 'left', worse: false }, 2)).toEqual({ missing: 'Take back the 2 marks, or answer yes.' })
  })

  it('makes the answer the store takes', () => {
    expect(answerOf({ gone: 'yes', goneSide: 'right', worse: true }, 1)).toEqual({ answer: { kind: 'answer', gone: 'yes', goneSide: 'right', worse: true } })
    // "No" names no side, also when one was chosen before the owner changed the answer.
    expect(answerOf({ gone: 'no', goneSide: 'left', worse: false }, 0)).toEqual({ answer: { kind: 'answer', gone: 'no', goneSide: null, worse: false } })
  })
})

describe('answerSummary', () => {
  it('reads the side of the answer back into the recording it shows', () => {
    expect(answerSummary({ answer: answer(), sides: SIDES, marks: [] })).toEqual(['The fault is gone on the left, which is the recording after the fix.', 'Nothing got worse.'])
    expect(answerSummary({ answer: answer({ gone: 'partly', goneSide: 'right' }), sides: SIDES, marks: [] })[0])
      .toBe('You saw the fault partly gone on the right. That is the recording before the fix, so the fix did not remove it.')
    expect(answerSummary({ answer: answer({ gone: 'no', goneSide: null }), sides: SIDES, marks: [] })[0]).toBe('The fault is not gone.')
  })

  it('counts the marks by the recording they are on', () => {
    expect(answerSummary({ answer: answer({ worse: true }), sides: SIDES, marks: [mark('left', 1), mark('left', 2), mark('right', 3)] }).slice(1)).toEqual([
      '2 marks are on the recording after the fix: the fix made those worse.',
      '1 mark is on the recording before the fix: the fix made that better.',
    ])
  })

  it('says nothing while the fix review has no answer', () => {
    expect(answerSummary({ answer: null, sides: null, marks: [] })).toEqual([])
  })
})
