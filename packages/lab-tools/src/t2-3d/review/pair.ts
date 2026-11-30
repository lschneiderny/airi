import { readdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'

import * as v from 'valibot'

/** Where a pair's clips and verdicts live under a checkout's `.temp/qa`, and under each checkout of the QA store. */
export const REVIEW_DIRECTORY = 'motion-review'
export const PAIR_FILE = 'pair.json'
export const JUDGMENTS_FILE = 'judgments.jsonl'

/** Where the judge looked, or what differed. Ids are stable: verdicts store them. */
export const REVIEW_TAGS = [
  { id: 'arms', label: 'Arms' },
  { id: 'hands', label: 'Hands' },
  { id: 'trunk', label: 'Trunk' },
  { id: 'head', label: 'Head' },
  { id: 'legs', label: 'Legs and feet' },
  { id: 'timing', label: 'Timing' },
  { id: 'cloth', label: 'Hair and cloth' },
] as const
export const REVIEW_TAG_IDS = REVIEW_TAGS.map(tag => tag.id)

/** Verdicts from the screen's point of view. `both-wrong` says neither side moves like a person should. */
export const REVIEW_VERDICTS = ['left', 'right', 'same', 'both-wrong'] as const
export type ReviewVerdict = typeof REVIEW_VERDICTS[number]
/** A verdict turned from screen sides into the change it judges. */
export const REVIEW_OUTCOMES = ['tip-better', 'base-better', 'same', 'both-wrong'] as const

const groupSchema = v.strictObject({ frechet: v.number(), beyond: v.number(), ratio: v.number() })
const sideSchema = v.strictObject({
  /** Null when the run was not made in a git checkout. */
  commit: v.nullable(v.string()),
  dirty: v.nullable(v.boolean()),
  /** The run directory the clip was rendered from, as given to `review render`. */
  run: v.string(),
  clip: v.string(),
  vmd: v.string(),
  /** The run's realism reading against its human class; null when no class covers the scenario. */
  realism: v.nullable(v.strictObject({ class: v.string(), amount: groupSchema, manner: groupSchema })),
})
export type ReviewSide = v.InferOutput<typeof sideSchema>

export const ReviewPairSchema = v.strictObject({
  schema: v.literal('airi.motion-review-pair/v1'),
  id: v.string(),
  createdAt: v.pipe(v.string(), v.isoTimestamp()),
  /** What the change is meant to do, so the judge knows where to look without knowing which side has it. */
  subject: v.string(),
  scenario: v.string(),
  seed: v.number(),
  rig: v.strictObject({ id: v.string(), sha256: v.string() }),
  /** Motion seconds the clips show, from the run's own clock. */
  window: v.strictObject({ from: v.number(), to: v.number() }),
  render: v.strictObject({ blender: v.string(), fps: v.number(), physics: v.boolean(), notes: v.string() }),
  base: sideSchema,
  tip: sideSchema,
})
export type ReviewPair = v.InferOutput<typeof ReviewPairSchema>

export const ReviewJudgmentSchema = v.strictObject({
  schema: v.literal('airi.motion-review-judgment/v1'),
  judgmentId: v.string(),
  sessionId: v.string(),
  judge: v.string(),
  at: v.pipe(v.string(), v.isoTimestamp()),
  elapsedMs: v.nullable(v.pipe(v.number(), v.minValue(0))),
  pairId: v.string(),
  /** Which run the judge saw on the left. */
  left: v.picklist(['base', 'tip']),
  verdict: v.picklist(REVIEW_VERDICTS),
  outcome: v.picklist(REVIEW_OUTCOMES),
  tags: v.array(v.picklist(REVIEW_TAG_IDS)),
  note: v.string(),
})
export type ReviewJudgment = v.InferOutput<typeof ReviewJudgmentSchema>

/** Turns a verdict about screen sides into one about the change, given which run was on the left. */
export function outcomeOf(verdict: ReviewVerdict, left: 'base' | 'tip'): typeof REVIEW_OUTCOMES[number] {
  if (verdict === 'same' || verdict === 'both-wrong')
    return verdict
  return (verdict === 'left') === (left === 'tip') ? 'tip-better' : 'base-better'
}

export interface StoredPair {
  dir: string
  pair: ReviewPair
  judged: boolean
}

/**
 * Finds review pairs. Each root is a pair directory, a `motion-review` directory, or a QA store root, whose
 * `<machine>/<checkout>/motion-review` directories are searched so a pair rendered on one machine is reviewed on any.
 * A pair with a line in its `judgments.jsonl` is judged.
 */
export async function findPairs(roots: readonly string[]): Promise<StoredPair[]> {
  const found = new Map<string, StoredPair>()
  const subdirectories = async (dir: string) => (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter(entry => entry.isDirectory()).map(entry => join(dir, entry.name))
  const read = async (dir: string): Promise<boolean> => {
    const text = await readFile(join(dir, PAIR_FILE), 'utf8').catch(() => null)
    if (text === null)
      return false
    const pair = v.parse(ReviewPairSchema, JSON.parse(text))
    const judgments = await readFile(join(dir, JUDGMENTS_FILE), 'utf8').catch(() => '')
    found.set(pair.id, { dir, pair, judged: judgments.trim().length > 0 })
    return true
  }
  const readAll = async (reviewDir: string) => {
    for (const dir of await subdirectories(reviewDir))
      await read(dir)
  }
  for (const root of roots) {
    if (await read(root))
      continue
    if (basename(root) === REVIEW_DIRECTORY) {
      await readAll(root)
      continue
    }
    for (const machine of await subdirectories(root)) {
      for (const checkout of await subdirectories(machine))
        await readAll(join(checkout, REVIEW_DIRECTORY))
    }
  }
  return [...found.values()].sort((a, b) => a.pair.createdAt.localeCompare(b.pair.createdAt))
}
