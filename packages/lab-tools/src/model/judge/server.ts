import type { JudgePair, JudgeReply, PersonaJudgment } from './pairs'

import * as v from 'valibot'

import { PairwiseServer } from '../../judging/server'
import { PERSONA_TAG_IDS, PERSONA_TAGS, PersonaJudgmentSchema, VERDICTS } from './pairs'

const judgmentBody = v.strictObject({
  pairId: v.string(),
  verdict: v.picklist(VERDICTS),
  leftTags: v.array(v.picklist(PERSONA_TAG_IDS)),
  rightTags: v.array(v.picklist(PERSONA_TAG_IDS)),
  note: v.pipe(v.string(), v.maxLength(2000)),
  elapsedMs: v.nullable(v.pipe(v.number(), v.minValue(0))),
})

export interface JudgeServerOptions {
  pairs: readonly JudgePair[]
  /** The JSONL file that receives one judgment per line. Earlier lines are kept. */
  out: string
  judge: string
  page: string
  /** Pairs judged before this session, for the progress count. */
  judgedBefore?: number
}

/** Serves one persona judging session on loopback. Contender names leave the server only in the answer to a saved verdict. */
export class JudgeServer extends PairwiseServer<JudgePair, v.InferOutput<typeof judgmentBody>> {
  constructor(options: JudgeServerOptions) {
    super({
      pairs: options.pairs,
      page: options.page,
      judgedBefore: options.judgedBefore,
      state: { judge: options.judge, tags: PERSONA_TAGS, verdicts: VERDICTS },
      view,
      input: judgmentBody,
      out: () => options.out,
      record: (pair, input, session): PersonaJudgment => v.parse(PersonaJudgmentSchema, {
        schema: 'airi.persona-judgment/v1',
        judgmentId: session.judgmentId,
        sessionId: session.sessionId,
        judge: options.judge,
        at: session.at,
        elapsedMs: input.elapsedMs,
        slot: pair.left.slot,
        left: { replyId: pair.left.replyId, runKey: pair.left.runKey, contender: pair.left.contender, tags: input.leftTags },
        right: { replyId: pair.right.replyId, runKey: pair.right.runKey, contender: pair.right.contender, tags: input.rightTags },
        verdict: input.verdict,
        note: input.note,
      }),
      reveal: pair => ({ left: pair.left.contender, right: pair.right.contender }),
    })
  }
}

/** The blind view of a pair: everything the judge needs to read it, and nothing that names a contender. */
function view(pair: JudgePair) {
  const side = (reply: JudgeReply) => ({ spoken: reply.spoken, cues: reply.cues, previous: reply.previous })
  return {
    id: pair.id,
    turn: pair.left.slot.turn,
    user: pair.left.slot.user,
    seed: pair.left.slot.seed,
    stage: pair.left.slot.stage,
    earlier: pair.left.previous?.user ?? null,
    left: side(pair.left),
    right: side(pair.right),
  }
}
