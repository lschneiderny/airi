import type { Example, ExampleFile, Fault, FixReview, FixReviewEntry, FixReviewFile, ReviewEntry, ReviewStore, Scene, SceneFile, SceneSource, StoredFixReview, StoredScene } from './store'

import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { appendFile, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'

import { parsePoseRecording, POSE_RECORDING_FILES, PoseRecordingRefusal } from '@proj-airi/qa-tools/t2-3d/pose-recording'

import * as v from 'valibot'

import { exampleOf, ExampleSchema, FixReviewEntrySchema, fixReviewOf, FixReviewSchema, fixReviewSubject, parseFixReviewEntry, parseReviewEntry, ReviewEntrySchema, ReviewRefusal, sceneOf, SceneSchema, SIDES, storedFixReview, storedScene } from './store'

/** Where the review store lives under a checkout's `.temp/qa`, and under each checkout of the QA store. */
export const REVIEW_DIRECTORY = 'motion-review'

/** The manifest of a scene's directory and of a fix review's, and what the owner said about either, one JSON value a line. */
export const SCENE_FILE = 'scene.json'
export const FIX_REVIEW_FILE = 'fix-review.json'
export const EXAMPLE_FILE = 'example.json'
export const ENTRIES_FILE = 'review.jsonl'

/** An item of the store with the directories that hold it, in path order. */
type Found = { dirs: string[] } & ({ scene: Scene } | { fixReview: FixReview } | { example: Example })

/** The result of a read, or undefined when the file or directory does not exist. Every other failure is thrown. */
async function unlessMissing<T>(read: Promise<T>): Promise<T | undefined> {
  try {
    return await read
  }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return undefined
    throw error
  }
}

async function subdirectories(dir: string): Promise<string[]> {
  const entries = await unlessMissing(readdir(dir, { withFileTypes: true })) ?? []
  return entries.filter(entry => entry.isDirectory()).map(entry => join(dir, entry.name)).sort()
}

/**
 * The review store on disk. Each root is a `motion-review` directory or a QA store root, whose
 * `<machine>/<checkout>/motion-review` directories are all read, so an item made on one machine is reviewed on any.
 * A scene is a directory with a `scene.json`, a fix review one with a `fix-review.json`, and a word example one with an
 * `example.json`; a directory of that folder with none of them is not listed. Two checkouts that made an item from the same
 * recordings hold it under one id: it is listed once, with the entries of both directories, and what is appended goes
 * to the first directory by path.
 */
export class FolderReviewStore implements ReviewStore {
  /** The appends so far. Each is checked against what the store holds, which the append before it changes. */
  private appended: Promise<void> = Promise.resolve()

  constructor(private readonly roots: readonly string[]) {}

  async scenes(): Promise<StoredScene[]> {
    const stored: StoredScene[] = []
    for (const found of (await this.find()).values()) {
      if ('scene' in found)
        stored.push(storedScene(found.scene, await this.entries(found.dirs, ReviewEntrySchema, 'a mark, a rating or a retraction')))
    }
    return stored.sort((a, b) => a.scene.createdAt.localeCompare(b.scene.createdAt))
  }

  async fixReviews(): Promise<StoredFixReview[]> {
    const stored: StoredFixReview[] = []
    for (const found of (await this.find()).values()) {
      if ('fixReview' in found)
        stored.push(await this.readFixReview(found))
    }
    return stored.sort((a, b) => a.fixReview.createdAt.localeCompare(b.fixReview.createdAt))
  }

  async examples(): Promise<Example[]> {
    return [...(await this.find()).values()]
      .flatMap(found => 'example' in found ? [found.example] : [])
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  async file(id: string, name: SceneFile | FixReviewFile | ExampleFile): Promise<Uint8Array | undefined> {
    const found = (await this.find()).get(id)
    return found && unlessMissing(readFile(join(found.dirs[0], name)))
  }

  /** Appends one at a time, so two entries sent together are never both checked against the store without the other. */
  append(id: string, entry: ReviewEntry | FixReviewEntry): Promise<void> {
    const appended = this.appended.then(() => this.appendChecked(id, entry))
    this.appended = appended.catch(() => {})
    return appended
  }

  private async appendChecked(id: string, entry: ReviewEntry | FixReviewEntry): Promise<void> {
    const found = (await this.find()).get(id)
    if (!found || 'example' in found)
      throw new ReviewRefusal(found ? `${id} is a word example, which takes no marks, ratings or answers` : `no scene or fix review ${id}`)
    const checked = 'scene' in found
      ? parseReviewEntry(storedScene(found.scene, await this.entries(found.dirs, ReviewEntrySchema, 'a mark, a rating or a retraction')), entry)
      : parseFixReviewEntry(await this.readFixReview(found), entry)
    await appendFile(join(found.dirs[0], ENTRIES_FILE), `${JSON.stringify(checked)}\n`)
  }

  private async readFixReview(found: { dirs: string[], fixReview: FixReview }): Promise<StoredFixReview> {
    return storedFixReview(found.fixReview, await this.entries(found.dirs, FixReviewEntrySchema, 'a mark with its side, a retraction, an answer or an answer\'s retraction'))
  }

  /** The entries of every directory that holds an item, each checked against the item's `schema`. */
  private async entries<Entry>(dirs: readonly string[], schema: v.GenericSchema<unknown, Entry>, what: string): Promise<Entry[]> {
    const entries: Entry[] = []
    for (const dir of dirs) {
      const text = await unlessMissing(readFile(join(dir, ENTRIES_FILE), 'utf8')) ?? ''
      text.split('\n').filter(line => line.trim()).forEach((line, index) => {
        try {
          entries.push(v.parse(schema, JSON.parse(line)))
        }
        catch (error) {
          throw new Error(`${join(dir, ENTRIES_FILE)} line ${index + 1} is not ${what}`, { cause: error })
        }
      })
    }
    return entries
  }

  /** Every scene and fix review by id, with the directories that hold it in path order. */
  private async find(): Promise<Map<string, Found>> {
    const reviewDirectories: string[] = []
    for (const root of this.roots) {
      if (basename(root) === REVIEW_DIRECTORY) {
        reviewDirectories.push(root)
        continue
      }
      for (const machine of await subdirectories(root)) {
        for (const checkout of await subdirectories(machine))
          reviewDirectories.push(join(checkout, REVIEW_DIRECTORY))
      }
    }
    const found = new Map<string, Found>()
    // A caller may name a QA store root and one of its own `motion-review` directories; each is read once.
    for (const reviewDirectory of new Set(reviewDirectories)) {
      for (const dir of await subdirectories(reviewDirectory)) {
        const item = await readManifest(dir, SCENE_FILE, SceneSchema, 'a scene manifest').then(scene => scene && { scene })
          ?? await readManifest(dir, FIX_REVIEW_FILE, FixReviewSchema, 'a fix review manifest').then(fixReview => fixReview && { fixReview })
          ?? await readManifest(dir, EXAMPLE_FILE, ExampleSchema, 'a word example manifest').then(example => example && { example })
        if (!item)
          continue
        const id = 'scene' in item ? item.scene.id : 'fixReview' in item ? item.fixReview.id : item.example.id
        const known = found.get(id)
        if (known)
          known.dirs.push(dir)
        else
          found.set(id, { dirs: [dir], ...item })
      }
    }
    return found
  }
}

/** The manifest `name` of an item's directory, or undefined when the directory has none. */
async function readManifest<Manifest>(dir: string, name: string, schema: v.GenericSchema<unknown, Manifest>, what: string): Promise<Manifest | undefined> {
  const text = await unlessMissing(readFile(join(dir, name), 'utf8'))
  if (text === undefined)
    return undefined
  try {
    return v.parse(schema, JSON.parse(text))
  }
  catch (error) {
    throw new Error(`${join(dir, name)} is not ${what}`, { cause: error })
  }
}

/** A run's pose recording, checked: the two files as stored, and the header as parsed. */
async function readRunRecording(run: string): Promise<SceneSource & { files: [header: Uint8Array, data: Uint8Array] }> {
  const header = await unlessMissing(readFile(join(run, POSE_RECORDING_FILES.header)))
  const data = await unlessMissing(readFile(join(run, POSE_RECORDING_FILES.data)))
  if (!header || !data)
    throw new ReviewRefusal(`${run} holds no pose recording (${POSE_RECORDING_FILES.header} and ${POSE_RECORDING_FILES.data}); record the run again with pnpm qa:motion3d run`)
  try {
    return { run, header: parsePoseRecording(JSON.parse(header.toString()), data).header, files: [header, data] }
  }
  catch (error) {
    if (error instanceof PoseRecordingRefusal || error instanceof SyntaxError)
      throw new ReviewRefusal(`${run} holds a pose recording that cannot be read: ${error.message}`)
    throw error
  }
}

/**
 * Writes an item's directory in a `motion-review` directory: its recordings, then its manifest. A directory of another
 * name is refused, because the store reads it as a QA store root and would not list the item. An id that exists is
 * refused instead of written over.
 */
async function writeItem(reviewDirectory: string, id: string, manifest: { name: string, value: unknown }, files: readonly [SceneFile | FixReviewFile | ExampleFile, Uint8Array][], what: string): Promise<string> {
  const dir = join(reviewDirectory, id)
  await mkdir(reviewDirectory, { recursive: true })
  // Making the directory claims the id: of two writers of one item, one makes it and the other is refused.
  try {
    await mkdir(dir)
  }
  catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST')
      throw error
    throw new ReviewRefusal(await unlessMissing(readFile(join(dir, manifest.name)))
      ? `${dir} already holds this ${what}`
      : `${dir} exists without a ${manifest.name}: another write of this ${what} is running or was interrupted; remove the directory to make the ${what} again`)
  }
  // The bytes written are the bytes the caller checked and hashed, not a second read of the run.
  for (const [name, bytes] of files)
    await writeFile(join(dir, name), bytes)
  // The manifest is written last, and renamed into place: a store never lists an item whose recordings are incomplete,
  // and never reads half a manifest.
  await writeFile(join(dir, `${manifest.name}.tmp`), `${JSON.stringify(manifest.value, null, 2)}\n`)
  await rename(join(dir, `${manifest.name}.tmp`), join(dir, manifest.name))
  return dir
}

function requireReviewDirectory(reviewDirectory: string): void {
  if (basename(reviewDirectory) !== REVIEW_DIRECTORY)
    throw new ReviewRefusal(`${reviewDirectory} is not a ${REVIEW_DIRECTORY} directory; the review store finds scenes and fix reviews only in directories of that name`)
}

/**
 * Makes a scene in a `motion-review` directory from a run directory and an optional reference run directory, and
 * returns where it is. The scene holds copies of the pose recordings, so it plays when the runs are gone. Its id ends
 * in a hash of the recordings, so making the same scene twice is refused instead of written twice.
 */
export async function writeScene(reviewDirectory: string, runs: { recording: string, reference?: string }, createdAt = new Date().toISOString()): Promise<{ dir: string, scene: Scene }> {
  requireReviewDirectory(reviewDirectory)
  const recording = await readRunRecording(runs.recording)
  const reference = runs.reference === undefined ? undefined : await readRunRecording(runs.reference)
  const digest = createHash('sha256')
  for (const bytes of [...recording.files, ...reference?.files ?? []])
    digest.update(bytes)
  const { scenario, gitSha } = recording.header.source
  const id = [scenario.id, `s${scenario.seed ?? 'none'}`, (gitSha ?? 'no-git').slice(0, 8), digest.digest('hex').slice(0, 6)].join('-')
  const scene = sceneOf({ id, createdAt, recording, reference })

  const files: [SceneFile, Uint8Array][] = [['recording.pose.json', recording.files[0]], ['recording.pose.bin', recording.files[1]]]
  if (reference)
    files.push(['reference.pose.json', reference.files[0]], ['reference.pose.bin', reference.files[1]])
  return { dir: await writeItem(reviewDirectory, id, { name: SCENE_FILE, value: scene }, files, 'scene'), scene }
}

/**
 * Makes a fix review in a `motion-review` directory from the run directories before and after one fix, and returns
 * where it is. It holds copies of both pose recordings. `fault` says what the fix answers, once the runs are known to
 * show one scenario on one rig. The id names the issue and ends in a hash of the fault and the recordings, so the same
 * fix review is refused instead of made twice, and one with another statement of the fault is another fix review.
 * The id says nothing of the runs' commits, because the page shows it. The same hash
 * decides which side shows the recording before the fix: the owner cannot foresee it, and two checkouts that make the
 * same fix review give it the same sides, so the store can read their entries as one. Runs that hold the same poses
 * are refused: the two sides would show one motion.
 */
export async function writeFixReview(
  reviewDirectory: string,
  runs: { before: string, after: string },
  fault: (subject: Pick<FixReview, 'scenario' | 'rig'>) => Fault | Promise<Fault>,
  createdAt = new Date().toISOString(),
): Promise<{ dir: string, fixReview: FixReview }> {
  requireReviewDirectory(reviewDirectory)
  const before = await readRunRecording(runs.before)
  const after = await readRunRecording(runs.after)
  const subject = fixReviewSubject(before, after)
  if (Buffer.from(before.files[1]).equals(after.files[1]))
    throw new ReviewRefusal(`${runs.before} and ${runs.after} hold the same poses, so the fix changed nothing a review could show`)
  const answered = await fault(subject)
  const digest = createHash('sha256').update(JSON.stringify(answered))
  for (const bytes of [...before.files, ...after.files])
    digest.update(bytes)
  const hash = digest.digest()
  const { seed } = before.header.source.scenario
  const id = ['fix', answered.issue.number, subject.scenario, `s${seed ?? 'none'}`, hash.toString('hex').slice(0, 8)].join('-')
  // The side comes from the end of the hash, which the id does not show.
  const fixReview = fixReviewOf({ id, createdAt, before, after, beforeSide: SIDES[hash[hash.length - 1] % SIDES.length], fault: answered })

  const files: [FixReviewFile, Uint8Array][] = [
    ['before.pose.json', before.files[0]],
    ['before.pose.bin', before.files[1]],
    ['after.pose.json', after.files[0]],
    ['after.pose.bin', after.files[1]],
  ]
  return { dir: await writeItem(reviewDirectory, id, { name: FIX_REVIEW_FILE, value: fixReview }, files, 'fix review'), fixReview }
}

/**
 * Makes a word example in a `motion-review` directory from a broken run and the unbroken run beside it, and returns
 * where it is. It holds copies of both pose recordings. The id names the word and ends in a hash of the recipe and the
 * recordings, so the same example is kept instead of made twice, and one built on a later commit is another example.
 * `written` is false when the store already held it, so a build run again goes on to the words it still lacks. Runs that
 * hold the same poses are refused: the fault broke nothing a viewer could see.
 */
export async function writeExample(
  reviewDirectory: string,
  input: { word: Example['word'], runs: { broken: string, unbroken: string }, recipe: Example['recipe'] },
  createdAt = new Date().toISOString(),
): Promise<{ dir: string, example: Example, written: boolean }> {
  requireReviewDirectory(reviewDirectory)
  const broken = await readRunRecording(input.runs.broken)
  const unbroken = await readRunRecording(input.runs.unbroken)
  if (Buffer.from(broken.files[1]).equals(unbroken.files[1]))
    throw new ReviewRefusal(`${input.runs.broken} and ${input.runs.unbroken} hold the same poses, so the fault ${input.recipe.fault} broke nothing`)
  const digest = createHash('sha256').update(JSON.stringify(input.recipe))
  for (const bytes of [...broken.files, ...unbroken.files])
    digest.update(bytes)
  const { scenario } = broken.header.source
  const id = ['example', input.word, scenario.id, `s${scenario.seed ?? 'none'}`, digest.digest('hex').slice(0, 8)].join('-')
  const held = await readManifest(join(reviewDirectory, id), EXAMPLE_FILE, ExampleSchema, 'a word example manifest')
  if (held)
    return { dir: join(reviewDirectory, id), example: held, written: false }
  const example = exampleOf({ id, createdAt, word: input.word, broken, unbroken, recipe: input.recipe })
  const files: [ExampleFile, Uint8Array][] = [
    ['broken.pose.json', broken.files[0]],
    ['broken.pose.bin', broken.files[1]],
    ['unbroken.pose.json', unbroken.files[0]],
    ['unbroken.pose.bin', unbroken.files[1]],
  ]
  return { dir: await writeItem(reviewDirectory, id, { name: EXAMPLE_FILE, value: example }, files, 'word example'), example, written: true }
}
