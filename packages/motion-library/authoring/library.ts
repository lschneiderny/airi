import type { Manifest, ManifestEntry, Provenance, Track, TravelIndex } from '../src/format'

import { createHash } from 'node:crypto'

import { LIBRARY_VERSION, MANIFEST_FORMAT, TRAVEL_INDEX_FORMAT } from '../src/format'
import { travelFeatures, validateTrack, validateTravelIndex } from '../src/validate'
import { actingClips, restClips } from './acting'
import { bakeClip } from './bake-clip'
import { idleClip } from './idle'
import { speechClips } from './speech'
import { travelClips } from './walk'
import { gestureClips } from './wave'

/** Every entry of the starter library is authored in this directory and owes nothing to a recording. */
export const ORIGINAL: Provenance = {
  source: 'original',
  authors: ['AIRI fork contributors'],
  method: 'Key poses authored in packages/motion-library/authoring and baked by `pnpm -F @proj-airi/motion-library bake`; no capture, recording or third-party clip is read.',
  license: 'MIT',
  attribution: 'Original motion authored for the AIRI fork.',
  permittedUses: ['transform', 'repository', 'package', 'redistribute'],
}

/** A JSON file's content identity: SHA-256 of its text as `JSON.stringify` writes it, so formatting does not count. */
export function contentId(value: unknown): string {
  return `sha256:${createHash('sha256').update(JSON.stringify(value)).digest('hex')}`
}

export interface BakedLibrary {
  /** Library-relative path to file contents. */
  files: Map<string, unknown>
  problems: Map<string, string[]>
}

/** Bakes every authored clip, validates the result, and lays out the files of the library directory. */
export function bakeLibrary(): BakedLibrary {
  const problems = new Map<string, string[]>()
  const tracks = new Map<string, Track>()
  const travel = travelClips()
  for (const clip of [...travel.map(entry => entry.clip), ...gestureClips(), ...actingClips(), ...speechClips(), idleClip(), ...restClips()]) {
    const track = bakeClip(clip)
    const found = validateTrack(track)
    if (found.length > 0)
      problems.set(track.id, found)
    tracks.set(track.id, track)
  }
  const index: TravelIndex = {
    format: TRAVEL_INDEX_FORMAT,
    entries: travel.map(entry => travelFeatures(tracks.get(entry.clip.id)!, entry.role, entry.foot, {
      max: Math.round(entry.turn.max * Math.PI / 180 * 1e4) / 1e4,
      start: entry.turn.start,
      end: entry.turn.end,
    })),
  }
  for (const [id, found] of validateTravelIndex(index, tracks))
    problems.set(id, [...(problems.get(id) ?? []), ...found])

  const files = new Map<string, unknown>()
  const entries: ManifestEntry[] = []
  for (const track of tracks.values()) {
    const file = `v${LIBRARY_VERSION}/tracks/${track.id}.json`
    files.set(file, track)
    entries.push({ id: track.id, kind: track.kind, file, contentId: contentId(track), provenance: ORIGINAL })
  }
  const indexFile = `v${LIBRARY_VERSION}/travel-index.json`
  files.set(indexFile, index)
  entries.push({ id: 'travel-index', kind: 'travel-index', file: indexFile, contentId: contentId(index), provenance: ORIGINAL })
  const manifest: Manifest = { format: MANIFEST_FORMAT, version: LIBRARY_VERSION, entries }
  files.set('manifest.json', manifest)
  return { files, problems }
}
