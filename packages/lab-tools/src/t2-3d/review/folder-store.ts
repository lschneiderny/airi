import type { ReviewEntry, ReviewStore, Scene, SceneFile, SceneSource, StoredScene } from './store'

import { createHash } from 'node:crypto'
import { appendFile, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'

import { parsePoseRecording, POSE_RECORDING_FILES, PoseRecordingRefusal } from '@proj-airi/qa-tools/t2-3d/pose-recording'

import * as v from 'valibot'

import { REVIEW_DIRECTORY } from './pair'
import { parseReviewEntry, ReviewEntrySchema, ReviewRefusal, sceneOf, SceneSchema, storedScene } from './store'

/** A scene directory's manifest, and the marks and ratings appended to it, one JSON value a line. */
export const SCENE_FILE = 'scene.json'
export const ENTRIES_FILE = 'review.jsonl'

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
 * `<machine>/<checkout>/motion-review` directories are all read, so a scene made on one machine is reviewed on any.
 * A scene is a directory with a `scene.json`; a directory of that folder without one, such as a version 1 review pair,
 * is not listed. Two checkouts that made a scene from the same recordings hold it under one id: it is listed once, with
 * the marks and ratings of both directories, and what is appended goes to the first directory by path.
 */
export class FolderReviewStore implements ReviewStore {
  constructor(private readonly roots: readonly string[]) {}

  async scenes(): Promise<StoredScene[]> {
    const stored: StoredScene[] = []
    for (const found of (await this.find()).values())
      stored.push(await this.read(found))
    return stored.sort((a, b) => a.scene.createdAt.localeCompare(b.scene.createdAt))
  }

  async file(id: string, name: SceneFile): Promise<Uint8Array | undefined> {
    const found = (await this.find()).get(id)
    return found && unlessMissing(readFile(join(found.dirs[0], name)))
  }

  async append(id: string, entry: ReviewEntry): Promise<void> {
    const found = (await this.find()).get(id)
    if (!found)
      throw new ReviewRefusal(`no scene ${id}`)
    await appendFile(join(found.dirs[0], ENTRIES_FILE), `${JSON.stringify(parseReviewEntry(await this.read(found), entry))}\n`)
  }

  /** A scene with the entries of every directory that holds it. */
  private async read({ dirs, scene }: { dirs: string[], scene: Scene }): Promise<StoredScene> {
    const entries: ReviewEntry[] = []
    for (const dir of dirs) {
      const text = await unlessMissing(readFile(join(dir, ENTRIES_FILE), 'utf8')) ?? ''
      text.split('\n').filter(line => line.trim()).forEach((line, index) => {
        try {
          entries.push(v.parse(ReviewEntrySchema, JSON.parse(line)))
        }
        catch (error) {
          throw new Error(`${join(dir, ENTRIES_FILE)} line ${index + 1} is not a mark, a rating or a retraction`, { cause: error })
        }
      })
    }
    return storedScene(scene, entries)
  }

  /** Every scene by id, with the directories that hold it in path order. */
  private async find(): Promise<Map<string, { dirs: string[], scene: Scene }>> {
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
    const found = new Map<string, { dirs: string[], scene: Scene }>()
    // A caller may name a QA store root and one of its own `motion-review` directories; each is read once.
    for (const reviewDirectory of new Set(reviewDirectories)) {
      for (const dir of await subdirectories(reviewDirectory)) {
        const text = await unlessMissing(readFile(join(dir, SCENE_FILE), 'utf8'))
        if (text === undefined)
          continue
        let scene: Scene
        try {
          scene = v.parse(SceneSchema, JSON.parse(text))
        }
        catch (error) {
          throw new Error(`${join(dir, SCENE_FILE)} is not a scene manifest`, { cause: error })
        }
        const known = found.get(scene.id)
        if (known)
          known.dirs.push(dir)
        else
          found.set(scene.id, { dirs: [dir], scene })
      }
    }
    return found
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
 * Makes a scene in a `motion-review` directory from a run directory and an optional reference run directory, and
 * returns where it is. The scene holds copies of the pose recordings, so it plays when the runs are gone. Its id ends
 * in a hash of the recordings, so making the same scene twice is refused instead of written twice. A directory of
 * another name is refused, because the store reads it as a QA store root and would not list the scene.
 */
export async function writeScene(reviewDirectory: string, runs: { recording: string, reference?: string }, createdAt = new Date().toISOString()): Promise<{ dir: string, scene: Scene }> {
  if (basename(reviewDirectory) !== REVIEW_DIRECTORY)
    throw new ReviewRefusal(`${reviewDirectory} is not a ${REVIEW_DIRECTORY} directory; the review store finds scenes only in directories of that name`)
  const recording = await readRunRecording(runs.recording)
  const reference = runs.reference === undefined ? undefined : await readRunRecording(runs.reference)
  const digest = createHash('sha256')
  for (const bytes of [...recording.files, ...reference?.files ?? []])
    digest.update(bytes)
  const { scenario, gitSha } = recording.header.source
  const id = [scenario.id, `s${scenario.seed ?? 'none'}`, (gitSha ?? 'no-git').slice(0, 8), digest.digest('hex').slice(0, 6)].join('-')
  const scene = sceneOf({ id, createdAt, recording, reference })

  const dir = join(reviewDirectory, id)
  await mkdir(reviewDirectory, { recursive: true })
  // Making the directory claims the id: of two writers of one scene, one makes it and the other is refused.
  try {
    await mkdir(dir)
  }
  catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST')
      throw error
    throw new ReviewRefusal(await unlessMissing(readFile(join(dir, SCENE_FILE)))
      ? `${dir} already holds this scene`
      : `${dir} exists without a ${SCENE_FILE}: another write of this scene is running or was interrupted; remove the directory to make the scene again`)
  }
  const files: [SceneFile, Uint8Array][] = [['recording.pose.json', recording.files[0]], ['recording.pose.bin', recording.files[1]]]
  if (reference)
    files.push(['reference.pose.json', reference.files[0]], ['reference.pose.bin', reference.files[1]])
  // The bytes written are the bytes checked and hashed above, not a second read of the run.
  for (const [name, bytes] of files)
    await writeFile(join(dir, name), bytes)
  // The manifest is written last, and renamed into place: a store never lists a scene whose recordings are incomplete,
  // and never reads half a manifest.
  await writeFile(join(dir, `${SCENE_FILE}.tmp`), `${JSON.stringify(scene, null, 2)}\n`)
  await rename(join(dir, `${SCENE_FILE}.tmp`), join(dir, SCENE_FILE))
  return { dir, scene }
}
