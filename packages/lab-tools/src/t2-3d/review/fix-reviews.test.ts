import type { KnownIssue } from './findings'
import type { Answer, Fault, Mark, SideMark, StoredFixReview, StoredScene } from './store'

import { describe, expect, it } from 'vitest'

import { faultOf, fixReviewLines } from './fix-reviews'
import { fixReviewOf, ReviewRefusal, sceneOf, storedFixReview } from './store'
import { poseHeader, TEST_RIG } from './test-recording'

const KEY = `motion-review:walk:${TEST_RIG.slice(0, 12)}`
const issue = (body: string): KnownIssue => ({ number: 181, title: 'Walk: head looks jerky', url: 'https://example.com/issues/181', body })
const mark = (over: Partial<Mark> = {}): Mark => ({ kind: 'mark', at: '2026-01-03T00:00:00.000Z', session: '2026-01-02T23:50:00.000Z', order: 1, time: 12.5, part: 'head', word: null, note: null, ...over })

function scene(id: string, marks: Mark[], over: Parameters<typeof poseHeader>[0] = {}): StoredScene {
  return { scene: sceneOf({ id, createdAt: '2026-01-01T00:00:00.000Z', recording: { header: poseHeader(over), run: '/home/user/run' } }), marks, takenBack: [], ratings: [] }
}

describe('faultOf', () => {
  const scenes = [
    scene('walk-later', [
      mark({ at: '2026-01-05T00:00:00.000Z', time: 20, word: 'jerky', note: 'bobs like a chicken' }),
      mark({ order: 2, part: 'left-arm' }),
      // Another session of a cited scene, which the issue does not cite.
      mark({ session: '2026-01-09T10:00:00.000Z', note: 'tilts when she stops' }),
    ]),
    scene('walk-first', [mark({ word: 'too-much' })]),
    scene('stand', [mark({ note: 'a stand, not a walk' })], { scenario: 'idle' }),
    scene('walk-other-rig', [mark({ note: 'another rig' })], { assetSha256: 'b'.repeat(64) }),
    // The issue never cites this scene, so its mark on the head may be about another fault.
    scene('walk-uncited', [mark({ note: 'looks down' })]),
  ]

  it('states the fault in the owner\'s marks on the part the issue\'s key names, in the scenes and sessions the issue cites, oldest first', () => {
    const fault = faultOf({
      issue: issue(`The owner marked the head in walk-first, stand and walk-other-rig, session 2026-01-02T23:50:00.000Z.\n\n\`${KEY}:head\``),
      comments: ['Marked again in walk-later, session 2026-01-02T23:50:00.000Z.'],
      scenario: 'walk',
      assetSha256: TEST_RIG,
      scenes,
    })

    expect(fault).toEqual({
      issue: { number: 181, title: 'Walk: head looks jerky', url: 'https://example.com/issues/181' },
      parts: ['head'],
      marks: [
        { scene: 'walk-first', part: 'head', time: 12.5, word: 'too-much', note: null },
        { scene: 'walk-later', part: 'head', time: 20, word: 'jerky', note: 'bobs like a chicken' },
      ],
      words: null,
    } satisfies Fault)
  })

  it('takes the words given alone, and leaves the marks out', () => {
    const fault = faultOf({
      issue: issue(`walk-first, session 2026-01-02T23:50:00.000Z.\n\n\`${KEY}:head\``),
      scenario: 'walk',
      assetSha256: TEST_RIG,
      scenes,
      words: 'her head jerks at the first step',
    })

    expect(fault).toMatchObject({ parts: ['head'], marks: [], words: 'her head jerks at the first step' })
  })

  it('has the title and the words given for an issue without a key', () => {
    const fault = faultOf({ issue: issue('Refit the head.'), scenario: 'walk', assetSha256: TEST_RIG, scenes, words: ' the head bobs like a chicken ' })

    expect(fault.parts).toEqual([])
    expect(fault.marks).toEqual([])
    expect(fault.words).toBe('the head bobs like a chicken')
  })

  it('refuses an issue whose keys name another scenario or another rig', () => {
    expect(() => faultOf({ issue: issue(`\`${KEY}:head\``), scenario: 'idle', assetSha256: TEST_RIG, scenes })).toThrow(ReviewRefusal)
    expect(() => faultOf({ issue: issue(`\`${KEY}:head\``), scenario: 'walk', assetSha256: 'b'.repeat(64), scenes })).toThrow(ReviewRefusal)
  })
})

describe('fixReviewLines', () => {
  const source = (gitSha: string) => ({ header: poseHeader({ gitSha }), run: '/home/user/run' })
  const fixReview = fixReviewOf({
    id: 'fix-181',
    createdAt: '2026-01-04T00:00:00.000Z',
    before: source('c0ffee00aa'),
    after: source('fixed00bb'),
    // The recording after the fix is on the left.
    beforeSide: 'right',
    fault: { issue: { number: 181, title: 'Walk: head looks jerky', url: 'https://example.com/issues/181' }, parts: ['head'], marks: [], words: null },
  })
  const answer = (over: Partial<Answer> = {}): Answer => ({ kind: 'answer', at: '2026-01-05T00:00:00.000Z', gone: 'yes', goneSide: 'left', worse: false, ...over })
  const sideMark = (side: SideMark['side'], order: number): SideMark => ({ ...mark({ order, part: 'left-arm', word: 'stiff' }), side })
  const lines = (...entries: Parameters<typeof storedFixReview>[1]) => fixReviewLines([storedFixReview(fixReview, entries)] satisfies StoredFixReview[]).join('\n')

  it('waits for the answer of a fix review that has none', () => {
    expect(lines()).toContain('not answered yet')
    expect(lines()).toContain('to do: wait for the owner\'s answer')
    expect(lines(answer(), { kind: 'answer-retraction', at: '2026-01-05T00:01:00.000Z' })).toContain('the owner took the answer back')
  })

  it('closes the issue only for "yes" on the recording after the fix', () => {
    const yes = lines(answer())
    expect(yes).toContain('before the sides were named')
    expect(yes).toContain('is the fault gone: yes, on the recording after the fix')
    expect(yes).toContain('to do: close issue #181 with a comment that names the fix\'s commit fixed00bb.')

    expect(lines(answer({ gone: 'partly' }))).toContain('to do: leave issue #181 open and add the answer as a comment.')
    expect(lines(answer({ gone: 'no', goneSide: null }))).toContain('to do: leave issue #181 open and add the answer as a comment.')
  })

  it('leaves the issue open when the owner saw the fault gone on the recording before the fix', () => {
    const backwards = lines(answer({ goneSide: 'right' }))

    expect(backwards).toContain('is the fault gone: yes, on the recording before the fix')
    expect(backwards).toContain('leave issue #181 open')
    expect(backwards).toContain('the fix did not remove it')
    expect(backwards).not.toContain('close issue')
  })

  it('reads each mark\'s side back into the recording where the part looks worse', () => {
    const worse = lines(sideMark('left', 1), sideMark('right', 2), answer({ worse: true }))

    expect(worse).toContain('did anything get worse: yes, 2 marks')
    expect(worse).toContain(`left-arm at 12.50 s, stiff. Worse on the recording after the fix; its issue carries the key ${KEY}:left-arm`)
    expect(worse).toContain('left-arm at 12.50 s, stiff. Worse on the recording before the fix, so the fix made it better')
    expect(worse).toContain('Each mark that is worse on the recording after the fix joins the open issue with its key or opens one')
  })

  it('says when an answer was given with the sides named', () => {
    const again = lines(answer(), { kind: 'answer-retraction', at: '2026-01-05T00:01:00.000Z' }, answer({ at: '2026-01-05T00:02:00.000Z' }))

    expect(again).toContain('with the sides named, after an earlier answer was taken back')
  })
})
