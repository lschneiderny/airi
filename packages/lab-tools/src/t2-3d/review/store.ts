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

/**
 * A scene's files beside its manifest: the header and the float block of its pose recording and of its reference
 * recording. A scene without a reference has the first two only.
 */
export const SCENE_FILES = ['recording.pose.json', 'recording.pose.bin', 'reference.pose.json', 'reference.pose.bin'] as const
export type SceneFile = typeof SCENE_FILES[number]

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

/**
 * The `motion-review` folders of the QA store. Appending is the only write: a scene and its recordings never change
 * once made, and no entry is edited or removed. A mark is revised by a later mark and taken back by a retraction.
 */
export interface ReviewStore {
  /** Every scene, oldest first. */
  scenes: () => Promise<StoredScene[]>
  /** One file of a scene, or undefined when the scene does not exist or has no such file. */
  file: (id: string, name: SceneFile) => Promise<Uint8Array | undefined>
  /**
   * Refuses an unknown scene, an entry that is not a mark, a rating or a retraction, a rating on another commit than
   * the scene's recording, and a retraction of a mark the scene does not list.
   */
  append: (id: string, entry: ReviewEntry) => Promise<void>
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

/**
 * A scene with its appended entries read into marks and ratings. The entries are read oldest first by `at`, because
 * the entries of a scene that two checkouts hold come from two files. For each mark, the last entry decides: a later
 * mark revises it, and a retraction takes it back.
 */
export function storedScene(scene: Scene, entries: readonly ReviewEntry[]): StoredScene {
  const oldestFirst = entries.toSorted((a, b) => compareAsc(a.at, b.at))
  // A map keeps the place of a key's first entry, so a revised mark stays where it was first made.
  const marks = new Map<string, { mark: Mark, listed: boolean }>()
  for (const entry of oldestFirst) {
    if (entry.kind === 'rating')
      continue
    const key = JSON.stringify([entry.session, entry.order])
    const mark = entry.kind === 'mark' ? entry : marks.get(key)?.mark
    if (mark)
      marks.set(key, { mark, listed: entry.kind === 'mark' })
  }
  const known = [...marks.values()]
  return {
    scene,
    marks: known.filter(({ listed }) => listed).map(({ mark }) => mark),
    takenBack: known.filter(({ listed }) => !listed).map(({ mark }) => mark),
    ratings: oldestFirst.filter(entry => entry.kind === 'rating'),
  }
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

/**
 * The review store in memory, for tests and for callers that need no folder. Like the folder, it gives every reader a
 * copy, so nothing a caller holds can change what is stored.
 */
export class MemoryReviewStore implements ReviewStore {
  private readonly items = new Map<string, { scene: Scene, files: Partial<Record<SceneFile, Uint8Array>>, entries: ReviewEntry[] }>()

  constructor(scenes: readonly { scene: Scene, files?: Partial<Record<SceneFile, Uint8Array>> }[] = []) {
    for (const { scene, files } of scenes)
      this.items.set(scene.id, structuredClone({ scene, files: files ?? {}, entries: [] }))
  }

  async scenes(): Promise<StoredScene[]> {
    return [...this.items.values()]
      .sort((a, b) => a.scene.createdAt.localeCompare(b.scene.createdAt))
      .map(item => structuredClone(storedScene(item.scene, item.entries)))
  }

  async file(id: string, name: SceneFile): Promise<Uint8Array | undefined> {
    return this.items.get(id)?.files[name]?.slice()
  }

  async append(id: string, entry: ReviewEntry): Promise<void> {
    const item = this.items.get(id)
    if (!item)
      throw new ReviewRefusal(`no scene ${id}`)
    item.entries.push(parseReviewEntry(storedScene(item.scene, item.entries), entry))
  }
}
