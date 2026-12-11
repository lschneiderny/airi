import type { Side, StoredFixReview } from '@proj-airi/lab-tools/t2-3d/review/store'

import { AnswerSchema, FixReviewSchema, recordingOn, SideMarkSchema } from '@proj-airi/lab-tools/t2-3d/review/store'

import * as v from 'valibot'

const sideSchema = v.strictObject({
  recording: v.picklist(['before', 'after']),
  commit: v.nullable(v.string()),
  dirty: v.nullable(v.boolean()),
})

/**
 * A fix review as the server gives it to the page. `sides` says which recording each side shows, and it is null until
 * an answer has been saved: the page cannot name the sides before the store holds the answer, because it does not
 * know them. The server serves the recordings by side for the same reason.
 */
export const FixReviewViewSchema = v.strictObject({
  id: v.string(),
  createdAt: v.string(),
  scenario: v.string(),
  rig: v.strictObject({ assetSha256: v.string() }),
  fault: FixReviewSchema.entries.fault,
  sides: v.nullable(v.strictObject({ left: sideSchema, right: sideSchema })),
  marks: v.array(SideMarkSchema),
  takenBack: v.array(SideMarkSchema),
  answer: v.nullable(AnswerSchema),
  /** Whether the answer that stands was given before the sides were named. */
  blind: v.boolean(),
})
export type FixReviewView = v.InferOutput<typeof FixReviewViewSchema>

/** What the page may know of a stored fix review: everything but its runs, until an answer has been saved. */
export function fixReviewView(stored: StoredFixReview): FixReviewView {
  const { fixReview, marks, takenBack, answer, blind } = stored
  const side = (name: Side) => {
    const recording = recordingOn(fixReview, name)
    return { recording, commit: fixReview[recording].commit, dirty: fixReview[recording].dirty }
  }
  return {
    id: fixReview.id,
    createdAt: fixReview.createdAt,
    scenario: fixReview.scenario,
    rig: fixReview.rig,
    fault: fixReview.fault,
    sides: stored.revealed ? { left: side('left'), right: side('right') } : null,
    marks,
    takenBack,
    answer,
    blind,
  }
}
