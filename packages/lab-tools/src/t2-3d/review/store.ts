import type { PoseRecordingV1 } from '@proj-airi/qa-tools/t2-3d/pose-recording'

import * as v from 'valibot'

/** The body parts a mark can name. Ids are stable: marks store them. */
export const BODY_PARTS = ['head', 'neck-shoulders', 'trunk', 'hips', 'left-arm', 'right-arm', 'left-hand', 'right-hand', 'left-leg', 'right-leg', 'feet'] as const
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

export const MarkSchema = v.strictObject({
  kind: v.literal('mark'),
  at: v.pipe(v.string(), v.isoTimestamp()),
  /** The review session the mark was made in. A scene's latest session is its worst-first list. */
  session: v.pipe(v.string(), v.nonEmpty()),
  /** The mark's place in its session, from 1: the owner marks the worst thing first. */
  order: v.pipe(v.number(), v.integer(), v.minValue(1)),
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

/** What the owner can say about a scene. */
export const ReviewEntrySchema = v.variant('kind', [MarkSchema, RatingSchema])
export type ReviewEntry = v.InferOutput<typeof ReviewEntrySchema>

/** A scene that cannot be made, or an entry that cannot be appended. */
export class ReviewRefusal extends Error {
  override readonly name = 'ReviewRefusal'
}

/** A scene with what the owner has said about it, each list in the order it was appended. */
export interface StoredScene {
  scene: Scene
  marks: Mark[]
  ratings: Rating[]
}

/**
 * The `motion-review` folders of the QA store. Appending is the only write: a scene and its recordings never change
 * once made, and no mark or rating is edited or removed.
 */
export interface ReviewStore {
  /** Every scene, oldest first. */
  scenes: () => Promise<StoredScene[]>
  /** One file of a scene, or undefined when the scene does not exist or has no such file. */
  file: (id: string, name: SceneFile) => Promise<Uint8Array | undefined>
  /** Refuses an unknown scene, an entry that is not a mark or a rating, and a rating on another commit than the scene's recording. */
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

/** Checks an entry before either adapter appends it to `scene`. */
export function parseReviewEntry(scene: Scene, entry: unknown): ReviewEntry {
  const parsed = v.safeParse(ReviewEntrySchema, entry)
  if (!parsed.success)
    throw new ReviewRefusal(`not a mark or a rating: ${v.summarize(parsed.issues)}`)
  if (parsed.output.kind === 'rating' && parsed.output.commit !== scene.recording.commit)
    throw new ReviewRefusal(`the rating names the commit ${parsed.output.commit ?? 'none'}, the scene's recording was made on ${scene.recording.commit ?? 'none'}`)
  return parsed.output
}

/** A scene with its appended entries sorted into marks and ratings. */
export function storedScene(scene: Scene, entries: readonly ReviewEntry[]): StoredScene {
  return {
    scene,
    marks: entries.filter(entry => entry.kind === 'mark'),
    ratings: entries.filter(entry => entry.kind === 'rating'),
  }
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
    item.entries.push(parseReviewEntry(item.scene, entry))
  }
}
