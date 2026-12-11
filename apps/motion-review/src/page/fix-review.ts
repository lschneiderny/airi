import type { Answer, Side } from '@proj-airi/lab-tools/t2-3d/review/store'

import type { FixReviewView } from '../fix-review-view'
import type { SideHeading } from './sides'

import { SIDES } from '@proj-airi/lab-tools/t2-3d/review/store'

import { BODY_PART_NAMES } from '../body-parts'
import { WORD_NAMES } from './review-names'

/** A side's name while the page does not know what it shows. */
export const SIDE_NAMES = { left: 'Left', right: 'Right' } as const satisfies Record<Side, string>

const RECORDING_NAMES = { before: 'Before the fix', after: 'After the fix' } as const

/** The headings of a fix review's two sides: bare until an answer has been saved, then with the recording and its commit. */
export function fixReviewSides(view: Pick<FixReviewView, 'sides'>): (SideHeading & { key: Side })[] {
  return SIDES.map((side) => {
    const shown = view.sides?.[side]
    return shown
      ? { key: side, title: `${SIDE_NAMES[side]}: ${RECORDING_NAMES[shown.recording].toLowerCase()}`, detail: shown.commit?.slice(0, 9) ?? 'no commit' }
      : { key: side, title: SIDE_NAMES[side], detail: '' }
  })
}

/**
 * What a mark's row calls its side: the side itself, or the recording it shows once the page knows it. The row names
 * a body part next, so the side says "side" to keep "Right side · Left arm" readable.
 */
export function markSideNames(view: Pick<FixReviewView, 'sides'>): Record<Side, string> {
  const { sides } = view
  return sides
    ? { left: RECORDING_NAMES[sides.left.recording], right: RECORDING_NAMES[sides.right.recording] }
    : { left: 'Left side', right: 'Right side' }
}

/**
 * The fault in the owner's own words, as far as the fix review holds them: the description quoted when it was made,
 * then each mark on the issue's body part. Empty when it holds neither, and the issue's title is all there is.
 */
export function faultStatements(fault: FixReviewView['fault']): string[] {
  return [
    ...fault.words ? [`“${fault.words}”`] : [],
    ...fault.marks.map(mark => [BODY_PART_NAMES[mark.part], ...mark.word ? [WORD_NAMES[mark.word]] : [], ...mark.note ? [`“${mark.note}”`] : []].join(' · ')),
  ]
}

/** The owner's answers to the two questions before they are saved. Undefined is a question not answered yet. */
export interface AnswerDraft {
  gone: Answer['gone'] | undefined
  goneSide: Side | undefined
  worse: boolean | undefined
}

/**
 * The answer a draft makes, or what it still lacks, in words for the owner. `marks` is how many marks the fix review
 * lists: "something got worse" needs one, and "nothing got worse" allows none, as the store rules.
 */
export function answerOf(draft: AnswerDraft, marks: number): { answer: Omit<Answer, 'at'> } | { missing: string } {
  if (draft.gone === undefined)
    return { missing: 'Say whether the fault is gone.' }
  if (draft.gone !== 'no' && draft.goneSide === undefined)
    return { missing: 'Choose the side on which the fault is gone.' }
  if (draft.worse === undefined)
    return { missing: 'Say whether anything got worse.' }
  if (draft.worse && marks === 0)
    return { missing: 'Mark what got worse, on the side where it looks worse.' }
  if (!draft.worse && marks > 0)
    return { missing: `Take back the ${marks === 1 ? 'mark' : `${marks} marks`}, or answer yes.` }
  return { answer: { kind: 'answer', gone: draft.gone, goneSide: draft.gone === 'no' ? null : draft.goneSide ?? null, worse: draft.worse } }
}

/**
 * The saved answer in sentences, with each side read back into the recording it shows. Empty while the fix review has
 * no answer.
 */
export function answerSummary(view: Pick<FixReviewView, 'answer' | 'sides' | 'marks'>): string[] {
  const { answer, sides, marks } = view
  if (!answer || !sides)
    return []
  const lines: string[] = []
  if (answer.goneSide === null) {
    lines.push('The fault is not gone.')
  }
  else {
    const gone = answer.gone === 'yes' ? 'gone' : 'partly gone'
    const side = SIDE_NAMES[answer.goneSide].toLowerCase()
    lines.push(sides[answer.goneSide].recording === 'after'
      ? `The fault is ${gone} on the ${side}, which is the recording after the fix.`
      : `You saw the fault ${gone} on the ${side}. That is the recording before the fix, so the fix did not remove it.`)
  }
  if (!answer.worse) {
    lines.push('Nothing got worse.')
    return lines
  }
  const count = (recording: 'before' | 'after') => marks.filter(mark => sides[mark.side].recording === recording).length
  const [after, before] = [count('after'), count('before')]
  if (after)
    lines.push(`${after === 1 ? '1 mark is' : `${after} marks are`} on the recording after the fix: the fix made ${after === 1 ? 'that' : 'those'} worse.`)
  if (before)
    lines.push(`${before === 1 ? '1 mark is' : `${before} marks are`} on the recording before the fix: the fix made ${before === 1 ? 'that' : 'those'} better.`)
  return lines
}
