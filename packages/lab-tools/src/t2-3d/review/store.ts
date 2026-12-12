import type { PoseRecordingV1 } from '@proj-airi/qa-tools/t2-3d/pose-recording'

import { compareAsc } from 'date-fns'

import * as v from 'valibot'

/** The body parts a mark can name. Ids are stable: marks store them. */
export const BODY_PARTS = ['head', 'neck-shoulders', 'trunk', 'hips', 'left-arm', 'right-arm', 'left-hand', 'right-hand', 'left-leg', 'right-leg', 'feet'] as const
export type BodyPart = typeof BODY_PARTS[number]
/** The plain words a mark can carry for how the part looks wrong. */
export const MARK_WORDS = ['stiff', 'floaty', 'jerky', 'sliding', 'too-much', 'too-little', 'off-balance', 'clipping'] as const
/** How far a scene is, worst first. */
export const RATINGS = ['not-there', 'close', 'acceptable'] as const
/** The two sides a fix review shows. A hash of its recordings decides which one holds the recording before the fix. */
export const SIDES = ['left', 'right'] as const
export type Side = typeof SIDES[number]
/** The answers to whether the fault is gone. */
export const FAULT_GONE = ['yes', 'partly', 'no'] as const

/**
 * A scene's files beside its manifest: the header and the float block of its pose recording and of its reference
 * recording. A scene without a reference has the first two only.
 */
export const SCENE_FILES = ['recording.pose.json', 'recording.pose.bin', 'reference.pose.json', 'reference.pose.bin'] as const
export type SceneFile = typeof SCENE_FILES[number]

/** A fix review's files beside its manifest: the pose recordings before and after the fix. */
export const FIX_REVIEW_FILES = ['before.pose.json', 'before.pose.bin', 'after.pose.json', 'after.pose.bin'] as const
export type FixReviewFile = typeof FIX_REVIEW_FILES[number]

/** A word example's files beside its manifest: the pose recordings of the broken run and of the unbroken run. */
export const EXAMPLE_FILES = ['broken.pose.json', 'broken.pose.bin', 'unbroken.pose.json', 'unbroken.pose.bin'] as const
export type ExampleFile = typeof EXAMPLE_FILES[number]

const recordingSchema = v.strictObject({
  /** Null when the run was not made in a git checkout. */
  commit: v.nullable(v.string()),
  dirty: v.nullable(v.boolean()),
  seed: v.nullable(v.number()),
  /** The run directory the recording was copied from, on the machine that made the scene. Its trace is there. */
  run: v.string(),
})

export const SceneSchema = v.strictObject({
  schema: v.literal('airi.motion-review-scene/v1'),
  id: v.pipe(v.string(), v.nonEmpty()),
  createdAt: v.pipe(v.string(), v.isoTimestamp()),
  /** The scenario id of both recordings. */
  scenario: v.string(),
  /** The model both recordings pose. A player finds the model by this hash. */
  rig: v.strictObject({ assetSha256: v.string() }),
  /** The run under review. */
  recording: recordingSchema,
  /** Captured human motion on the same rig, shown beside the recording. */
  reference: v.nullable(recordingSchema),
})
export type Scene = v.InferOutput<typeof SceneSchema>

/**
 * A fix review: the recordings before and after one fix, of the same scenario and seed on the same rig, with the fault
 * the fix answers. The owner watches them on two sides that carry no name until the answer is saved.
 */
export const FixReviewSchema = v.strictObject({
  schema: v.literal('airi.motion-review-fix/v1'),
  id: v.pipe(v.string(), v.nonEmpty()),
  createdAt: v.pipe(v.string(), v.isoTimestamp()),
  scenario: v.string(),
  rig: v.strictObject({ assetSha256: v.string() }),
  before: recordingSchema,
  after: recordingSchema,
  /**
   * The side that shows the recording before the fix. A hash of the recordings decides it when the fix review is
   * made, so the owner cannot foresee it and a reload shows each recording where it was.
   */
  beforeSide: v.picklist(SIDES),
  /** What the fix was meant to answer, as far as the tracker and the store said it when the fix review was made. */
  fault: v.strictObject({
    /** The issue of the fork's tracker that the fix answers. */
    issue: v.strictObject({ number: v.pipe(v.number(), v.integer(), v.minValue(1)), title: v.string(), url: v.string() }),
    /** The body parts the issue's keys name for this scenario and rig. Empty for an issue without a key. */
    parts: v.array(v.picklist(BODY_PARTS)),
    /** The owner's marks on those parts in scenes of this scenario and rig, oldest first. */
    marks: v.array(v.strictObject({
      scene: v.string(),
      part: v.picklist(BODY_PARTS),
      time: v.number(),
      word: v.nullable(v.picklist(MARK_WORDS)),
      note: v.nullable(v.string()),
    })),
    /** The owner's own description of the fault, quoted by whoever made the fix review. Null when none was given. */
    words: v.nullable(v.string()),
  }),
})
export type FixReview = v.InferOutput<typeof FixReviewSchema>

/**
 * A word example: a run with one generator broken on purpose so that the fault a mark word names is plain, beside the
 * unbroken run of the same scenario, seed and model. It teaches the word. It is not review material: the store lists
 * it apart from scenes and fix reviews, and takes no entry for it.
 */
export const ExampleSchema = v.strictObject({
  schema: v.literal('airi.motion-review-example/v1'),
  id: v.pipe(v.string(), v.nonEmpty()),
  createdAt: v.pipe(v.string(), v.isoTimestamp()),
  /** The mark word the example shows. */
  word: v.picklist(MARK_WORDS),
  scenario: v.string(),
  rig: v.strictObject({ assetSha256: v.string() }),
  broken: recordingSchema,
  unbroken: recordingSchema,
  /** How the broken run was made, so it can be made again on a later commit. */
  recipe: v.strictObject({
    /** The name `qa:motion3d run --fault` takes. */
    fault: v.pipe(v.string(), v.nonEmpty()),
    /** What the fault breaks, in plain words, as the runner describes it. */
    broken: v.string(),
    /**
     * The `qa:motion3d run` arguments of the broken run, without `--model` and `--out`. The unbroken run takes the same
     * arguments without `--fault`.
     */
    arguments: v.array(v.string()),
  }),
})
export type Example = v.InferOutput<typeof ExampleSchema>

/**
 * The review session a mark was made in, named by the time it started. A scene's latest session, the one that started
 * last, is its worst-first list.
 */
const sessionSchema = v.pipe(v.string(), v.isoTimestamp())
/** A mark's place in its session, from 1: the owner marks the worst thing first. */
const orderSchema = v.pipe(v.number(), v.integer(), v.minValue(1))

/**
 * A mark is known by its session and its order in it. A later mark with the same two revises the earlier one, which is
 * how a word or a note is added and how a mark that was taken back is put back.
 */
export const MarkSchema = v.strictObject({
  kind: v.literal('mark'),
  /** When this entry was appended: for a revised mark, the time of the revision. */
  at: v.pipe(v.string(), v.isoTimestamp()),
  session: sessionSchema,
  order: orderSchema,
  /** Motion time in seconds on the recording's clock. */
  time: v.pipe(v.number(), v.finite(), v.minValue(0)),
  part: v.picklist(BODY_PARTS),
  word: v.nullable(v.picklist(MARK_WORDS)),
  note: v.nullable(v.string()),
})
export type Mark = v.InferOutput<typeof MarkSchema>

export const RatingSchema = v.strictObject({
  kind: v.literal('rating'),
  at: v.pipe(v.string(), v.isoTimestamp()),
  rating: v.picklist(RATINGS),
  /** The commit of the recording the rating was given on. */
  commit: v.nullable(v.string()),
})
export type Rating = v.InferOutput<typeof RatingSchema>

/** Takes back the mark with this session and order. The mark stays in the store's file and is no longer listed. */
export const RetractionSchema = v.strictObject({
  kind: v.literal('retraction'),
  at: v.pipe(v.string(), v.isoTimestamp()),
  session: sessionSchema,
  order: orderSchema,
})
export type Retraction = v.InferOutput<typeof RetractionSchema>

/** What the owner can say about a scene. */
export const ReviewEntrySchema = v.variant('kind', [MarkSchema, RatingSchema, RetractionSchema])
export type ReviewEntry = v.InferOutput<typeof ReviewEntrySchema>

/** A mark in a fix review, which also names the side where the part looks worse. */
export const SideMarkSchema = v.strictObject({ ...MarkSchema.entries, side: v.picklist(SIDES) })
export type SideMark = v.InferOutput<typeof SideMarkSchema>

/**
 * The owner's answer to a fix review's two questions. The sides have no name while the owner answers, so the answer
 * says on which side the fault is gone, and the marks listed when it is saved say on which side something looks worse.
 */
export const AnswerSchema = v.strictObject({
  kind: v.literal('answer'),
  at: v.pipe(v.string(), v.isoTimestamp()),
  /** Whether the fault is gone. */
  gone: v.picklist(FAULT_GONE),
  /** The side on which the fault is gone, or partly gone. Null when it is gone on neither. */
  goneSide: v.nullable(v.picklist(SIDES)),
  /** Whether anything got worse. When true, the fix review's listed marks say what, and on which side. */
  worse: v.boolean(),
})
export type Answer = v.InferOutput<typeof AnswerSchema>

/** Takes back the answer that stands. The answer stays in the store's file and is no longer listed. */
export const AnswerRetractionSchema = v.strictObject({
  kind: v.literal('answer-retraction'),
  at: v.pipe(v.string(), v.isoTimestamp()),
})
export type AnswerRetraction = v.InferOutput<typeof AnswerRetractionSchema>

/** What the owner can say about a fix review. */
export const FixReviewEntrySchema = v.variant('kind', [SideMarkSchema, RetractionSchema, AnswerSchema, AnswerRetractionSchema])
export type FixReviewEntry = v.InferOutput<typeof FixReviewEntrySchema>

/** A scene that cannot be made, or an entry that cannot be appended. */
export class ReviewRefusal extends Error {
  override readonly name = 'ReviewRefusal'
}

/** A scene with what the owner has said about it. */
export interface StoredScene {
  scene: Scene
  /** Each mark as last revised, without the marks taken back, in the order they were first made. */
  marks: Mark[]
  /**
   * The marks taken back, each as it was last listed. A page shows them so each can be put back, and gives none of
   * their orders to a new mark.
   */
  takenBack: Mark[]
  /** Every rating, oldest first. The last one is the scene's own; `standingRating` reads the one that counts. */
  ratings: Rating[]
}

/** A fix review with what the owner has said about it. */
export interface StoredFixReview {
  fixReview: FixReview
  /** Each mark as last revised, without the marks taken back, in the order they were first made. */
  marks: SideMark[]
  /** The marks taken back, each as it was last listed. */
  takenBack: SideMark[]
  /** The answer that stands. Null before the first answer, and after an answer was taken back. */
  answer: Answer | null
  /**
   * True when the answer that stands is the first one ever saved, so the owner gave it before any side had a name.
   * An answer given after one was taken back is not blind: the owner has seen which side is which.
   */
  blind: boolean
  /** True once any answer was saved, also one taken back since. From then on the sides are named. */
  revealed: boolean
}

/**
 * The `motion-review` folders of the QA store, which hold two kinds of item: scenes and fix reviews. Appending is the
 * only write: an item and its recordings never change once made, and no entry is edited or removed. A mark is revised
 * by a later mark and taken back by a retraction, and an answer is taken back by a retraction of its own.
 */
export interface ReviewStore {
  /** Every scene, oldest first. */
  scenes: () => Promise<StoredScene[]>
  /** Every fix review, oldest first. */
  fixReviews: () => Promise<StoredFixReview[]>
  /** Every word example, oldest first. Examples are never listed as scenes or fix reviews. */
  examples: () => Promise<Example[]>
  /** One file of a scene, a fix review or a word example, or undefined when the item does not exist or has no such file. */
  file: (id: string, name: SceneFile | FixReviewFile | ExampleFile) => Promise<Uint8Array | undefined>
  /**
   * Appends to the scene or the fix review `id`, and refuses an id that is neither: a word example takes no entry.
   *
   * For a scene it refuses an entry that is not a mark, a rating or a retraction, a rating on another commit than the
   * scene's recording, and a retraction of a mark the scene does not list.
   *
   * For a fix review it refuses an entry that is not a mark with its side, a retraction, an answer or an answer's
   * retraction. While an answer stands it refuses every entry but the answer's retraction, so the marks an answer was
   * given with do not change under it. It refuses an answer that says the fault is gone without its side, or not gone
   * with one, an answer that says something got worse while no mark is listed, or nothing while one is, and a
   * retraction of an answer when none stands.
   */
  append: (id: string, entry: ReviewEntry | FixReviewEntry) => Promise<void>
}

/** A pose recording's header and the run directory it came from. */
export interface SceneSource {
  header: PoseRecordingV1
  run: string
}

/**
 * The manifest of a scene for a run's recording and an optional reference recording. Refuses a recording that names no
 * model, and a reference of another model or another scenario: the two sides would not show the same motion on the
 * same body.
 */
export function sceneOf(input: { id: string, createdAt: string, recording: SceneSource, reference?: SceneSource }): Scene {
  const { recording, reference } = input
  const { scenario } = recording.header.source
  const { assetSha256 } = recording.header.rig
  if (assetSha256 === null)
    throw new ReviewRefusal(`the recording of ${recording.run} names no model hash, so no player can find its model`)
  if (reference && reference.header.rig.assetSha256 !== assetSha256)
    throw new ReviewRefusal(`the reference was recorded on another rig: its model hashes to ${reference.header.rig.assetSha256 ?? 'nothing'}, the run's to ${assetSha256}`)
  if (reference && reference.header.source.scenario.id !== scenario.id)
    throw new ReviewRefusal(`the reference is a recording of the scenario ${reference.header.source.scenario.id}, the run of ${scenario.id}`)
  const side = ({ header, run }: SceneSource) => ({ commit: header.source.gitSha, dirty: header.source.dirty, seed: header.source.scenario.seed, run })
  return v.parse(SceneSchema, {
    schema: 'airi.motion-review-scene/v1',
    id: input.id,
    createdAt: input.createdAt,
    scenario: scenario.id,
    rig: { assetSha256 },
    recording: side(recording),
    reference: reference ? side(reference) : null,
  })
}

/** The issue a fix answers, as the tracker gave it, and what the store holds of the fault in the owner's words. */
export type Fault = FixReview['fault']

/**
 * What the runs before and after a fix share. Refuses a recording that names no model, and runs that differ in rig,
 * scenario or seed: the two sides would then differ in more than the fix.
 */
export function fixReviewSubject(before: SceneSource, after: SceneSource): Pick<FixReview, 'scenario' | 'rig'> {
  const { scenario } = before.header.source
  const { assetSha256 } = before.header.rig
  if (assetSha256 === null)
    throw new ReviewRefusal(`the recording of ${before.run} names no model hash, so no player can find its model`)
  if (after.header.rig.assetSha256 !== assetSha256)
    throw new ReviewRefusal(`the runs were recorded on two rigs: the model of ${before.run} hashes to ${assetSha256}, the model of ${after.run} to ${after.header.rig.assetSha256 ?? 'nothing'}`)
  if (after.header.source.scenario.id !== scenario.id)
    throw new ReviewRefusal(`the runs are of two scenarios: ${before.run} of ${scenario.id}, ${after.run} of ${after.header.source.scenario.id}`)
  if (after.header.source.scenario.seed !== scenario.seed)
    throw new ReviewRefusal(`the runs have two seeds: ${before.run} has ${scenario.seed ?? 'none'}, ${after.run} has ${after.header.source.scenario.seed ?? 'none'}`)
  // The sides share one clock from the end of the warm-up, so a mark's time is the same moment of both recordings.
  if (after.header.scoredFrom !== before.header.scoredFrom)
    throw new ReviewRefusal(`the runs have two warm-ups: ${before.run} is scored from ${before.header.scoredFrom} s, ${after.run} from ${after.header.scoredFrom} s`)
  return { scenario: scenario.id, rig: { assetSha256 } }
}

/**
 * The manifest of a word example for a broken run and the unbroken run beside it. Refuses what `fixReviewSubject`
 * refuses: the two runs must differ in the fault alone.
 */
export function exampleOf(input: { id: string, createdAt: string, word: Example['word'], broken: SceneSource, unbroken: SceneSource, recipe: Example['recipe'] }): Example {
  const side = ({ header, run }: SceneSource) => ({ commit: header.source.gitSha, dirty: header.source.dirty, seed: header.source.scenario.seed, run })
  return v.parse(ExampleSchema, {
    schema: 'airi.motion-review-example/v1',
    id: input.id,
    createdAt: input.createdAt,
    word: input.word,
    ...fixReviewSubject(input.broken, input.unbroken),
    broken: side(input.broken),
    unbroken: side(input.unbroken),
    recipe: input.recipe,
  })
}

/** The manifest of a fix review for the runs before and after one fix. Refuses what `fixReviewSubject` refuses. */
export function fixReviewOf(input: { id: string, createdAt: string, before: SceneSource, after: SceneSource, beforeSide: Side, fault: Fault }): FixReview {
  const side = ({ header, run }: SceneSource) => ({ commit: header.source.gitSha, dirty: header.source.dirty, seed: header.source.scenario.seed, run })
  return v.parse(FixReviewSchema, {
    schema: 'airi.motion-review-fix/v1',
    id: input.id,
    createdAt: input.createdAt,
    ...fixReviewSubject(input.before, input.after),
    before: side(input.before),
    after: side(input.after),
    beforeSide: input.beforeSide,
    fault: input.fault,
  })
}

/** Which recording a side of a fix review shows. */
export function recordingOn(fixReview: Pick<FixReview, 'beforeSide'>, side: Side): 'before' | 'after' {
  return side === fixReview.beforeSide ? 'before' : 'after'
}

/** Checks an entry before either adapter appends it to the scene `stored`. */
export function parseReviewEntry(stored: StoredScene, entry: unknown): ReviewEntry {
  const parsed = v.safeParse(ReviewEntrySchema, entry)
  if (!parsed.success)
    throw new ReviewRefusal(`not a mark, a rating or a retraction: ${v.summarize(parsed.issues)}`)
  const { output } = parsed
  const { commit } = stored.scene.recording
  if (output.kind === 'rating' && output.commit !== commit)
    throw new ReviewRefusal(`the rating names the commit ${output.commit ?? 'none'}, the scene's recording was made on ${commit ?? 'none'}`)
  if (output.kind === 'retraction' && !stored.marks.some(mark => mark.session === output.session && mark.order === output.order))
    throw new ReviewRefusal(`the scene lists no mark ${output.order} of the session ${output.session} to take back`)
  return output
}

/** Checks an entry before either adapter appends it to the fix review `stored`. */
export function parseFixReviewEntry(stored: StoredFixReview, entry: unknown): FixReviewEntry {
  const parsed = v.safeParse(FixReviewEntrySchema, entry)
  if (!parsed.success)
    throw new ReviewRefusal(`not a mark with its side, a retraction, an answer or an answer's retraction: ${v.summarize(parsed.issues)}`)
  const { output } = parsed
  if (output.kind === 'answer-retraction') {
    if (!stored.answer)
      throw new ReviewRefusal('the fix review has no answer to take back')
    return output
  }
  if (stored.answer)
    throw new ReviewRefusal('the fix review is answered; take the answer back before anything else is said about it')
  if (output.kind === 'retraction' && !stored.marks.some(mark => mark.session === output.session && mark.order === output.order))
    throw new ReviewRefusal(`the fix review lists no mark ${output.order} of the session ${output.session} to take back`)
  if (output.kind === 'answer') {
    if ((output.gone === 'no') !== (output.goneSide === null))
      throw new ReviewRefusal(output.gone === 'no' ? 'an answer that the fault is not gone names no side' : 'an answer that the fault is gone, or partly gone, names the side on which it is')
    if (output.worse && !stored.marks.length)
      throw new ReviewRefusal('an answer that something got worse needs a mark on the worse side')
    if (!output.worse && stored.marks.length)
      throw new ReviewRefusal(`the fix review lists ${stored.marks.length} ${stored.marks.length === 1 ? 'mark' : 'marks'} of what got worse; take them back before answering that nothing did`)
  }
  return output
}

/**
 * The marks among `oldestFirst`, each as last revised. For each mark the last entry decides: a later mark revises it,
 * and a retraction takes it back.
 */
function readMarks<M extends Mark>(oldestFirst: readonly (M | Retraction | { kind: 'rating' | 'answer' | 'answer-retraction' })[]): { marks: M[], takenBack: M[] } {
  // A map keeps the place of a key's first entry, so a revised mark stays where it was first made.
  const marks = new Map<string, { mark: M, listed: boolean }>()
  for (const entry of oldestFirst) {
    if (entry.kind !== 'mark' && entry.kind !== 'retraction')
      continue
    const key = JSON.stringify([entry.session, entry.order])
    const mark = entry.kind === 'mark' ? entry : marks.get(key)?.mark
    if (mark)
      marks.set(key, { mark, listed: entry.kind === 'mark' })
  }
  const known = [...marks.values()]
  return {
    marks: known.filter(({ listed }) => listed).map(({ mark }) => mark),
    takenBack: known.filter(({ listed }) => !listed).map(({ mark }) => mark),
  }
}

/**
 * A scene with its appended entries read into marks and ratings. The entries are read oldest first by `at`, because
 * the entries of a scene that two checkouts hold come from two files.
 */
export function storedScene(scene: Scene, entries: readonly ReviewEntry[]): StoredScene {
  const oldestFirst = entries.toSorted((a, b) => compareAsc(a.at, b.at))
  return { scene, ...readMarks<Mark>(oldestFirst), ratings: oldestFirst.filter(entry => entry.kind === 'rating') }
}

/**
 * A fix review with its appended entries read into marks and the answer that stands, oldest first by `at` as a scene's
 * are. The last answer stands unless a retraction follows it.
 */
export function storedFixReview(fixReview: FixReview, entries: readonly FixReviewEntry[]): StoredFixReview {
  const oldestFirst = entries.toSorted((a, b) => compareAsc(a.at, b.at))
  let answer: Answer | null = null
  let answers = 0
  for (const entry of oldestFirst) {
    if (entry.kind === 'answer') {
      answer = entry
      answers++
    }
    else if (entry.kind === 'answer-retraction') {
      answer = null
    }
  }
  return { fixReview, ...readMarks<SideMark>(oldestFirst), answer, blind: answer !== null && answers === 1, revealed: answers > 0 }
}

/**
 * The rating that stands for a scene: the latest one given on any recording of the same scenario and rig. A rating
 * belongs to the scenario and the rig, so it carries forward from the recording it was given on to every other one
 * until the owner rates again. Nothing is copied: the rating stays with the scene it was given on, which `given` names.
 */
export function standingRating(scenes: readonly StoredScene[], scene: Scene): { rating: Rating, given: Scene } | undefined {
  let standing: { rating: Rating, given: Scene } | undefined
  for (const stored of scenes) {
    const rating = stored.ratings.at(-1)
    if (!rating || stored.scene.scenario !== scene.scenario || stored.scene.rig.assetSha256 !== scene.rig.assetSha256)
      continue
    if (!standing || compareAsc(rating.at, standing.rating.at) > 0)
      standing = { rating, given: stored.scene }
  }
  return standing
}

type MemoryItem = { files: Partial<Record<SceneFile | FixReviewFile | ExampleFile, Uint8Array>> } & (
  | { scene: Scene, entries: ReviewEntry[] }
  | { fixReview: FixReview, entries: FixReviewEntry[] }
  | { example: Example }
)

/**
 * The review store in memory, for tests and for callers that need no folder. Like the folder, it gives every reader a
 * copy, so nothing a caller holds can change what is stored.
 */
export class MemoryReviewStore implements ReviewStore {
  private readonly items = new Map<string, MemoryItem>()

  constructor(
    scenes: readonly { scene: Scene, files?: Partial<Record<SceneFile, Uint8Array>> }[] = [],
    fixReviews: readonly { fixReview: FixReview, files?: Partial<Record<FixReviewFile, Uint8Array>> }[] = [],
    examples: readonly { example: Example, files?: Partial<Record<ExampleFile, Uint8Array>> }[] = [],
  ) {
    for (const { scene, files } of scenes)
      this.items.set(scene.id, structuredClone({ scene, files: files ?? {}, entries: [] }))
    for (const { fixReview, files } of fixReviews)
      this.items.set(fixReview.id, structuredClone({ fixReview, files: files ?? {}, entries: [] }))
    for (const { example, files } of examples)
      this.items.set(example.id, structuredClone({ example, files: files ?? {} }))
  }

  async scenes(): Promise<StoredScene[]> {
    return [...this.items.values()]
      .flatMap(item => 'scene' in item ? [storedScene(item.scene, item.entries)] : [])
      .sort((a, b) => a.scene.createdAt.localeCompare(b.scene.createdAt))
      .map(stored => structuredClone(stored))
  }

  async fixReviews(): Promise<StoredFixReview[]> {
    return [...this.items.values()]
      .flatMap(item => 'fixReview' in item ? [storedFixReview(item.fixReview, item.entries)] : [])
      .sort((a, b) => a.fixReview.createdAt.localeCompare(b.fixReview.createdAt))
      .map(stored => structuredClone(stored))
  }

  async examples(): Promise<Example[]> {
    return [...this.items.values()]
      .flatMap(item => 'example' in item ? [structuredClone(item.example)] : [])
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  async file(id: string, name: SceneFile | FixReviewFile | ExampleFile): Promise<Uint8Array | undefined> {
    return this.items.get(id)?.files[name]?.slice()
  }

  async append(id: string, entry: ReviewEntry | FixReviewEntry): Promise<void> {
    const item = this.items.get(id)
    if (!item || 'example' in item)
      throw new ReviewRefusal(item ? `${id} is a word example, which takes no marks, ratings or answers` : `no scene or fix review ${id}`)
    if ('scene' in item)
      item.entries.push(parseReviewEntry(storedScene(item.scene, item.entries), entry))
    else
      item.entries.push(parseFixReviewEntry(storedFixReview(item.fixReview, item.entries), entry))
  }
}
