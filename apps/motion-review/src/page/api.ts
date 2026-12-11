import type { StoredScene } from '@proj-airi/lab-tools/t2-3d/review/store'
import type { PoseRecording } from '@proj-airi/qa-tools/t2-3d/pose-recording'

import type { ModelLocation, SiteState } from '../server/site'

import { MarkSchema, RatingSchema, SceneSchema } from '@proj-airi/lab-tools/t2-3d/review/store'
import { parsePoseRecording } from '@proj-airi/qa-tools/t2-3d/pose-recording'

import * as v from 'valibot'

const stateSchema = v.object({ judge: v.string() }) satisfies v.GenericSchema<unknown, SiteState>
const scenesSchema = v.array(v.object({
  scene: SceneSchema,
  marks: v.array(MarkSchema),
  takenBack: v.array(MarkSchema),
  ratings: v.array(RatingSchema),
})) satisfies v.GenericSchema<unknown, StoredScene[]>
const modelSchema = v.object({ file: v.string() }) satisfies v.GenericSchema<unknown, ModelLocation>
const failureSchema = v.object({ error: v.string() })

/** A response of the site's server. A refusal is thrown with the reason the server gave. */
async function get(path: string): Promise<Response> {
  const response = await fetch(path)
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
  return v.parse(scenesSchema, await (await get('/api/scenes')).json())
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
