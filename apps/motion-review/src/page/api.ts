import type { Example, FixReviewEntry, ReviewEntry, Side, StoredScene } from '@proj-airi/lab-tools/t2-3d/review/store'
import type { PoseRecording } from '@proj-airi/qa-tools/t2-3d/pose-recording'
import type { SimulatedCapture } from '@proj-airi/qa-tools/t2-3d/simulated-capture'

import type { FixReviewView } from '../fix-review-view'
import type { MeasuredReport } from '../measured-contact'
import type { ReplaySideView, ReplayView } from '../replay-view'
import type { ModelLocation, SiteState } from '../server/site'
import type { WorstReading } from '../worst-moments'

import { ExampleSchema, MarkSchema, RatingSchema, SceneSchema } from '@proj-airi/lab-tools/t2-3d/review/store'
import { parsePoseRecording } from '@proj-airi/qa-tools/t2-3d/pose-recording'
import { checkCaptureBelongs, checkReplayPair, parseSimulatedCapture } from '@proj-airi/qa-tools/t2-3d/simulated-capture'

import * as v from 'valibot'

import { FixReviewViewSchema } from '../fix-review-view'
import { MeasuredReportSchema, REPLAY_REPORT_FILE } from '../measured-contact'
import { ReplayViewSchema } from '../replay-view'
import { worstMoments } from '../worst-moments'

const stateSchema = v.object({ judge: v.string() }) satisfies v.GenericSchema<unknown, SiteState>
const storedSceneSchema = v.object({
  scene: SceneSchema,
  marks: v.array(MarkSchema),
  takenBack: v.array(MarkSchema),
  ratings: v.array(RatingSchema),
}) satisfies v.GenericSchema<unknown, StoredScene>
const modelSchema = v.object({ file: v.string() }) satisfies v.GenericSchema<unknown, ModelLocation>
const failureSchema = v.object({ error: v.string() })

type WithoutTime<Entry> = Entry extends unknown ? Omit<Entry, 'at'> : never
/** A mark, a rating or a retraction as the page sends it. The server dates it. */
export type NewReviewEntry = WithoutTime<ReviewEntry>
/** What the owner says about a fix review, as the page sends it. */
export type NewFixReviewEntry = WithoutTime<FixReviewEntry>

/** A response of the site's server. A refusal is thrown with the reason the server gave. */
async function get(path: string, init?: RequestInit): Promise<Response> {
  // A request that reaches no server fails with the browser's own words, such as "Failed to fetch".
  const response = await fetch(path, init).catch(() => {
    throw new Error('The site\'s server did not answer')
  })
  if (!response.ok) {
    const failure = v.safeParse(failureSchema, await response.json().catch(() => undefined))
    throw new Error(failure.success ? failure.output.error : `The server answered ${response.status}`)
  }
  return response
}

export async function fetchState(): Promise<SiteState> {
  return v.parse(stateSchema, await (await get('/api/state')).json())
}

/** Every scene of the review store, oldest first. */
export async function fetchScenes(): Promise<StoredScene[]> {
  return v.parse(v.array(storedSceneSchema), await (await get('/api/scenes')).json())
}

/** Every fix review of the review store, oldest first. None names its sides before it has an answer. */
export async function fetchFixReviews(): Promise<FixReviewView[]> {
  return v.parse(v.array(FixReviewViewSchema), await (await get('/api/fix-reviews')).json())
}

/** Every word example of the review store, oldest first. */
export async function fetchExamples(): Promise<Example[]> {
  return v.parse(v.array(ExampleSchema), await (await get('/api/examples')).json())
}

function post(path: string, entry: unknown): Promise<Response> {
  return get(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(entry) })
}

/** Appends what the owner said about a scene to the review store, and returns the scene as the store now lists it. */
export async function appendEntry(sceneId: string, entry: NewReviewEntry): Promise<StoredScene> {
  return v.parse(storedSceneSchema, await (await post(`/api/scenes/${encodeURIComponent(sceneId)}/entries`, entry)).json())
}

/**
 * Appends what the owner said about a fix review, and returns the fix review as the store now lists it. After an
 * answer, that is the first time the page learns which side shows which recording.
 */
export async function appendFixReviewEntry(id: string, entry: NewFixReviewEntry): Promise<FixReviewView> {
  return v.parse(FixReviewViewSchema, await (await post(`/api/fix-reviews/${encodeURIComponent(id)}/entries`, entry)).json())
}

/** A pose recording from its two files under `path`, read and checked. */
async function recording(path: string): Promise<PoseRecording> {
  const [header, block] = await Promise.all([get(`${path}.pose.json`), get(`${path}.pose.bin`)])
  return parsePoseRecording(await header.json(), new Uint8Array(await block.arrayBuffer()))
}

/** One side of a scene: its pose recording. */
export function fetchRecording(sceneId: string, side: 'recording' | 'reference'): Promise<PoseRecording> {
  return recording(`/api/scenes/${encodeURIComponent(sceneId)}/files/${side}`)
}

/** The pose recording that one side of a fix review shows. */
export function fetchFixReviewRecording(id: string, side: Side): Promise<PoseRecording> {
  return recording(`/api/fix-reviews/${encodeURIComponent(id)}/files/${side}`)
}

/** One side of a word example: the broken run or the unbroken run. */
export function fetchExampleRecording(id: string, side: 'broken' | 'unbroken'): Promise<PoseRecording> {
  return recording(`/api/examples/${encodeURIComponent(id)}/files/${side}`)
}

/** Every replay of captured runs, oldest first, a replay that cannot play with its reason. */
export async function fetchReplays(): Promise<ReplayView[]> {
  return v.parse(v.array(ReplayViewSchema), await (await get('/api/replays')).json())
}

/** One side of a replay as the page reads it; `report` and `worst` are null for a side without a secondary report. */
interface ReplaySideRead {
  recording: PoseRecording
  capture: SimulatedCapture
  report: MeasuredReport | null
  worst: WorstReading | null
}

/** One side of a replay: its run's pose recording and the capture of its run's final skeleton. */
async function fetchReplaySide(id: string, side: ReplaySideView): Promise<ReplaySideRead> {
  const path = `/api/replays/${encodeURIComponent(id)}/files/${side.key}`
  const [recording, header, block, report] = await Promise.all([
    get(`${path}.pose.json`).then(async header => parsePoseRecording(await header.json(), new Uint8Array(await (await get(`${path}.pose.bin`)).arrayBuffer()))),
    get(`${path}.simulated.json`),
    get(`${path}.simulated.bin`),
    // The server serves a report only when it measures this side's run, and lists the side as measured then.
    side.measured ? get(`${path}.${REPLAY_REPORT_FILE}`).then(answer => answer.json() as Promise<unknown>) : null,
  ])
  return {
    recording,
    capture: parseSimulatedCapture(await header.json(), new Uint8Array(await block.arrayBuffer())),
    report: report === null ? null : v.parse(MeasuredReportSchema, report),
    worst: report === null ? null : worstMoments(report),
  }
}

/**
 * Both sides of a listed replay, refused when what arrived does not hold together or is not what the list showed:
 * the server checks each answer whole, but the files arrive in separate answers, and a replay can change between them.
 */
export async function fetchReplay(view: ReplayView & { problem: null }): Promise<ReplaySideRead[]> {
  const sides = await Promise.all(view.sides.map(side => fetchReplaySide(view.id, side)))
  sides.forEach(({ recording, capture }, index) => {
    checkCaptureBelongs(recording, capture)
    const { source, solver, capturedAt, omitted, rig, frames } = capture.header
    const listed = view.sides[index]
    if (source.gitSha !== listed.gitSha || source.dirty !== listed.dirty || solver.backend !== listed.solver || solver.hangDegrees !== listed.hangDegrees
      || capturedAt !== listed.capturedAt || omitted.join() !== listed.omitted.join() || rig.assetSha256 !== view.assetSha256 || frames !== view.frames) {
      throw new Error('The replay changed after the list was read; reload the page')
    }
  })
  checkReplayPair(sides[0].capture, sides[1].capture)
  return sides
}

/** The pose a hidden body part holds on both sides of a fix review, as `meanPose` lays it out. */
export async function fetchHeldPose(id: string): Promise<Float32Array> {
  return new Float32Array(await (await get(`/api/fix-reviews/${encodeURIComponent(id)}/held-pose`)).arrayBuffer())
}

/** The URL of the model file a recording names by hash. Its textures load from beside it. */
export async function fetchModelUrl(assetSha256: string): Promise<string> {
  const { file } = v.parse(modelSchema, await (await get(`/api/models/${assetSha256}`)).json())
  return `/models/${assetSha256}/${encodeURIComponent(file)}`
}
