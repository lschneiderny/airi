import type { ReplaySide } from '@proj-airi/qa-tools/t2-3d/simulated-capture-check'

import type { ReplayFile, ReplaySideKey, ReplayView } from '../replay-view'

import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { errorMessageFrom } from '@moeru/std'
import { POSE_RECORDING_FILES } from '@proj-airi/qa-tools/t2-3d/pose-recording'
import { checkReplayPair, SIMULATED_CAPTURE_FILES } from '@proj-airi/qa-tools/t2-3d/simulated-capture'
import { checkReplaySide } from '@proj-airi/qa-tools/t2-3d/simulated-capture-check'

import * as v from 'valibot'

import { REPLAY_FILES, REPLAY_SIDES } from '../replay-view'

/** The manifest of a replay's directory. */
const MANIFEST = 'replay.json'
const manifestSchema = v.strictObject({
  kind: v.literal('motion-review-replay'),
  version: v.literal(1),
  id: v.string(),
  createdAt: v.string(),
})

/** Where a side's file lies in a run directory. */
const RUN_FILES: Record<ReplayFile, string> = {
  'pose.json': POSE_RECORDING_FILES.header,
  'pose.bin': POSE_RECORDING_FILES.data,
  'simulated.json': SIMULATED_CAPTURE_FILES.header,
  'simulated.bin': SIMULATED_CAPTURE_FILES.data,
}

/** The file of one side as the replay directory names it, such as `a.simulated.bin`. */
const sideFile = (side: ReplaySideKey, file: ReplayFile) => `${side}.${file}`

/** Both sides' files of a replay, each read once. */
type ReplayFiles = Record<ReplaySideKey, Record<ReplayFile, Uint8Array>>

async function readFiles(read: (side: ReplaySideKey, file: ReplayFile) => Promise<Uint8Array>): Promise<ReplayFiles> {
  const sides = await Promise.all(REPLAY_SIDES.map(async side => Object.fromEntries(await Promise.all(REPLAY_FILES.map(async file => [file, await read(side, file)] as const)))))
  return { a: sides[0], b: sides[1] } as ReplayFiles
}

/** A replay checked whole from the bytes given: both sides, each against its own run, and against each other. */
function checkFiles(files: ReplayFiles): [ReplaySide, ReplaySide] {
  const json = (bytes: Uint8Array) => JSON.parse(Buffer.from(bytes).toString('utf8')) as unknown
  const [a, b] = REPLAY_SIDES.map(side => checkReplaySide({
    poseHeader: json(files[side]['pose.json']),
    poseData: files[side]['pose.bin'],
    captureHeader: json(files[side]['simulated.json']),
    captureData: files[side]['simulated.bin'],
  }))
  checkReplayPair(a.capture, b.capture)
  return [a, b]
}

/**
 * The id two sides make: the scenario, the seed and a hash of every file of both sides in a fixed order, so an id names
 * one replay's bytes. Each length goes in before its file, so no two sets of files hash alike by shifting bytes.
 */
function replayId(files: ReplayFiles, first: ReplaySide): string {
  const { scenario } = first.capture.header.source
  const hash = createHash('sha256')
  for (const side of REPLAY_SIDES) {
    for (const file of REPLAY_FILES)
      hash.update(`${files[side][file].byteLength}:`).update(files[side][file])
  }
  return `${scenario.id}-s${scenario.seed ?? 'none'}-${hash.digest('hex').slice(0, 12)}`
}

async function manifestOf(dir: string) {
  const manifest = v.safeParse(manifestSchema, await readFile(join(dir, MANIFEST), 'utf8').then(JSON.parse).catch(() => undefined))
  return manifest.success ? manifest.output : undefined
}

/**
 * The replays on disk: one directory each, holding a `replay.json` and both sides' pose recording and simulated
 * capture, copied from two `qa:motion3d capture` runs. Each read checks the whole replay from the bytes it read and
 * answers with those bytes, so a file changed or lost since shows as a problem and never plays.
 */
export class ReplayFolder {
  /** The reads in progress by id, so the page's requests for one replay's files share one read and check. */
  private readonly reading = new Map<string, Promise<{ files: ReplayFiles, sides: [ReplaySide, ReplaySide] }>>()

  constructor(private readonly root: string) {}

  /**
   * Copies two capture runs into a new replay and returns its id, or the id of the replay they already make. Refuses
   * runs that cannot be compared, a file that is missing, and a capture that is truncated or of another run, before it
   * writes anything. It writes the bytes it checked.
   */
  async add(runA: string, runB: string, now = new Date()): Promise<string> {
    const runs = { a: runA, b: runB }
    const files = await readFiles((side, file) => readFile(join(runs[side], RUN_FILES[file])).catch(() => {
      throw new Error(`run ${side.toUpperCase()} has no ${RUN_FILES[file]}: make each run with qa:motion3d capture`)
    }))
    const [a] = checkFiles(files)
    const id = replayId(files, a)
    const dir = join(this.root, id)
    // The same two captures again are the replay already made, once it is checked whole.
    if (await manifestOf(dir))
      return this.existing(id)
    // Each import stages on its own, so two of one pair at once never write into each other's files.
    const staging = `${dir}.${randomUUID()}.partial`
    await mkdir(staging, { recursive: true })
    for (const side of REPLAY_SIDES) {
      for (const file of REPLAY_FILES)
        await writeFile(join(staging, sideFile(side, file)), files[side][file])
    }
    await writeFile(join(staging, MANIFEST), `${JSON.stringify({ kind: 'motion-review-replay', version: 1, id, createdAt: now.toISOString() } satisfies v.InferOutput<typeof manifestSchema>)}\n`)
    // A replay appears whole or not at all. When another import of the pair got there first, its replay is this one.
    try {
      await rename(staging, dir)
    }
    catch (error) {
      await rm(staging, { recursive: true, force: true })
      if ((await manifestOf(dir))?.id !== id)
        throw error
      return this.existing(id)
    }
    return id
  }

  /** Every replay, oldest first, each with what tells its sides apart or with the reason it cannot play. */
  async list(): Promise<ReplayView[]> {
    const entries = await readdir(this.root, { withFileTypes: true }).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
        return []
      throw error
    })
    const views: ReplayView[] = []
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.endsWith('.partial'))
        continue
      const manifest = await manifestOf(join(this.root, entry.name))
      if (manifest?.id !== entry.name)
        continue
      const { id, createdAt } = manifest
      try {
        const [a, b] = (await this.checked(id)).sides
        const first = a.capture.header
        views.push({
          id,
          createdAt,
          problem: null,
          scenario: first.source.scenario,
          assetSha256: first.rig.assetSha256 ?? '',
          hz: first.hz,
          frames: first.frames,
          scoredFrom: first.scoredFrom,
          sides: [sideView('a', a), sideView('b', b)],
        })
      }
      catch (error) {
        views.push({ id, createdAt, problem: errorMessageFrom(error) ?? 'The replay cannot be read' })
      }
    }
    return views.sort((x, y) => x.createdAt.localeCompare(y.createdAt))
  }

  /**
   * One side's file of a replay, or undefined when there is none or the replay does not hold together. The whole
   * replay is checked from the bytes read for this answer, and those bytes are the ones its id names, so every answer
   * for one id serves the same replay.
   */
  async file(id: string, side: ReplaySideKey, file: ReplayFile): Promise<Uint8Array | undefined> {
    if ((await manifestOf(join(this.root, id)))?.id !== id)
      return undefined
    return this.checked(id).then(({ files }) => files[side][file], () => undefined)
  }

  /** The id of a replay already on disk, or an error naming what is wrong with it: a damaged replay is never taken as made. */
  private async existing(id: string): Promise<string> {
    try {
      if ((await manifestOf(join(this.root, id)))?.id !== id)
        throw new Error('its replay.json is missing or names another replay')
      await this.checked(id)
      return id
    }
    catch (error) {
      throw new Error(`the replay ${id} exists but cannot be played (${errorMessageFrom(error) ?? 'unreadable'}): remove its directory and add the runs again`)
    }
  }

  /** A replay read and checked whole, refused when its captures are not the ones its id names. */
  private checked(id: string) {
    const inProgress = this.reading.get(id)
    if (inProgress)
      return inProgress
    const dir = join(this.root, id)
    const read = (async () => {
      const files = await readFiles((side, file) => readFile(join(dir, sideFile(side, file))))
      const sides = checkFiles(files)
      if (replayId(files, sides[0]) !== id)
        throw new Error('the replay\'s captures are not the ones its id names')
      return { files, sides }
    })().finally(() => this.reading.delete(id))
    this.reading.set(id, read)
    return read
  }
}

function sideView(key: ReplaySideKey, side: ReplaySide) {
  const { source, solver, capturedAt, omitted } = side.capture.header
  return { key, gitSha: source.gitSha, dirty: source.dirty, solver: solver.backend, hangDegrees: solver.hangDegrees, capturedAt, omitted }
}
