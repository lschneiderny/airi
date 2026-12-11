import type { ReviewEntry, StoredScene } from '@proj-airi/lab-tools/t2-3d/review/store'
import type { PoseRecording } from '@proj-airi/qa-tools/t2-3d/pose-recording'

import type { ModelLocation, SiteState } from '../server/site'

import { MarkSchema, RatingSchema, SceneSchema } from '@proj-airi/lab-tools/t2-3d/review/store'
import { parsePoseRecording } from '@proj-airi/qa-tools/t2-3d/pose-recording'

import * as v from 'valibot'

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

/** Appends what the owner said about a scene to the review store, and returns the scene as the store now lists it. */
export async function appendEntry(sceneId: string, entry: NewReviewEntry): Promise<StoredScene> {
  const response = await get(`/api/scenes/${encodeURIComponent(sceneId)}/entries`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(entry),
  })
  return v.parse(storedSceneSchema, await response.json())
}

/** One side of a scene: its pose recording, read and checked. */
export async function fetchRecording(sceneId: string, side: 'recording' | 'reference'): Promise<PoseRecording> {
  const file = (extension: 'json' | 'bin') => get(`/api/scenes/${encodeURIComponent(sceneId)}/files/${side}.pose.${extension}`)
  const [header, block] = await Promise.all([file('json'), file('bin')])
  return parsePoseRecording(await header.json(), new Uint8Array(await block.arrayBuffer()))
}

/** The URL of the model file a recording names by hash. Its textures load from beside it. */
export async function fetchModelUrl(assetSha256: string): Promise<string> {
  const { file } = v.parse(modelSchema, await (await get(`/api/models/${assetSha256}`)).json())
  return `/models/${assetSha256}/${encodeURIComponent(file)}`
}
