import type { KnownIssue } from './findings'
import type { Fault, SideMark, StoredFixReview, StoredScene } from './store'

import { compareAsc } from 'date-fns'

import { issueKey, keysOf } from './findings'
import { BODY_PARTS, recordingOn, ReviewRefusal } from './store'

/**
 * What a fix review says of the fault its fix answers: the issue, the body parts the issue's keys name for the runs'
 * scenario and rig, and the owner's words. `words` is the owner's description as whoever makes the fix review quotes
 * it, and it stands alone. Without it the words are the owner's marks on those parts, oldest first. A mark counts when
 * the issue's body or one of its `comments` names both its scene and its session, as a filed finding does: a key names
 * a body part, and a mark the issue never cited may describe another fault.
 * Refuses an issue whose keys all name another scenario or rig: its fix is not what the runs show.
 */
export function faultOf(input: { issue: KnownIssue, comments?: readonly string[], scenario: string, assetSha256: string, scenes: readonly StoredScene[], words?: string }): Fault {
  const { issue, scenario, assetSha256 } = input
  const cited = [issue.body, ...input.comments ?? []]
  const keys = keysOf(issue)
  const parts = BODY_PARTS.filter(part => keys.includes(issueKey({ scenario, rig: { assetSha256 } }, part)))
  if (keys.length && !parts.length)
    throw new ReviewRefusal(`issue #${issue.number} is about ${keys.join(', ')}, and the runs are of the scenario ${scenario} on the rig ${assetSha256.slice(0, 12)}`)
  const words = input.words?.trim() || null
  const marks = words
    ? []
    : input.scenes
        .filter(({ scene }) => scene.scenario === scenario && scene.rig.assetSha256 === assetSha256)
        .flatMap(({ scene, marks }) => marks
          .filter(mark => parts.includes(mark.part) && cited.some(text => text.includes(scene.id) && text.includes(mark.session)))
          .map(mark => ({ scene: scene.id, mark })))
        .sort((a, b) => compareAsc(a.mark.at, b.mark.at))
        .map(({ scene, mark }) => ({ scene, part: mark.part, time: mark.time, word: mark.word, note: mark.note }))
  return { issue: { number: issue.number, title: issue.title, url: issue.url }, parts, marks, words }
}

const shortCommit = (commit: string | null) => commit?.slice(0, 9) ?? 'no commit'

function markLine({ fixReview }: StoredFixReview, mark: SideMark): string {
  const said = `${mark.part} at ${mark.time.toFixed(2)} s${mark.word ? `, ${mark.word}` : ''}${mark.note ? `: "${mark.note}"` : ''}`
  return recordingOn(fixReview, mark.side) === 'after'
    ? `${said}. Worse on the recording after the fix; its issue carries the key ${issueKey(fixReview, mark.part)}`
    : `${said}. Worse on the recording before the fix, so the fix made it better`
}

/** What an agent does with the answer, by the rule that only "yes" closes an issue. */
function nextStep(stored: StoredFixReview): string {
  const { fixReview, answer, marks } = stored
  const issue = `issue #${fixReview.fault.issue.number}`
  if (!answer)
    return `wait for the owner's answer; ${issue} stays as it is.`
  const steps: string[] = []
  const goneOn = answer.goneSide && recordingOn(fixReview, answer.goneSide)
  if (answer.gone === 'yes' && goneOn === 'after')
    steps.push(`close ${issue} with a comment that names the fix's commit ${shortCommit(fixReview.after.commit)}.`)
  else if (goneOn === 'before')
    steps.push(`leave ${issue} open and add the answer as a comment: the owner saw the fault less on the recording before the fix, so the fix did not remove it.`)
  else
    steps.push(`leave ${issue} open and add the answer as a comment.`)
  if (marks.some(mark => recordingOn(fixReview, mark.side) === 'after'))
    steps.push('Each mark that is worse on the recording after the fix joins the open issue with its key or opens one, as a finding does.')
  return steps.join(' ')
}

/**
 * The store's fix reviews as an agent reads them, oldest first: each with its issue, its two runs, the owner's answer
 * with the sides read back into the recordings before and after the fix, and what to do with the issue.
 */
export function fixReviewLines(fixReviews: readonly StoredFixReview[]): string[] {
  return fixReviews.flatMap((stored) => {
    const { fixReview, answer, marks } = stored
    const { issue } = fixReview.fault
    const lines = [
      `${fixReview.id}: issue #${issue.number} ${issue.title} (${issue.url})`,
      `  scenario ${fixReview.scenario}, rig ${fixReview.rig.assetSha256.slice(0, 12)}, seed ${fixReview.before.seed ?? 'none'}; before the fix ${shortCommit(fixReview.before.commit)}, after it ${shortCommit(fixReview.after.commit)}`,
    ]
    if (!answer) {
      lines.push(stored.revealed ? '  not answered: the owner took the answer back' : '  not answered yet')
    }
    else {
      const goneOn = answer.goneSide && recordingOn(fixReview, answer.goneSide)
      lines.push(
        `  answered ${answer.at}, ${stored.blind ? 'before the sides were named' : 'with the sides named, after an earlier answer was taken back'}:`,
        `    is the fault gone: ${answer.gone}${goneOn ? `, on the recording ${goneOn} the fix` : ''}`,
        `    did anything get worse: ${answer.worse ? `yes, ${marks.length} ${marks.length === 1 ? 'mark' : 'marks'}` : 'no'}`,
        ...marks.map(mark => `      ${markLine(stored, mark)}`),
      )
    }
    lines.push(`  to do: ${nextStep(stored)}`)
    return lines
  })
}
