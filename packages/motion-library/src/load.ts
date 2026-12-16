import type { ManifestEntry, Track, TravelIndex } from './format'

import { safeParse } from 'valibot'

import manifestJson from '../library/manifest.json'

import { LIBRARY_VERSION, manifestSchema, trackSchema, travelIndexSchema } from './format'
import { validateTrack, validateTravelIndex } from './validate'

export interface RejectedEntry {
  id: string
  reasons: string[]
}

export interface MotionLibrary {
  tracks: ReadonlyMap<string, Track>
  /** The travel index without the entries whose tracks were rejected. */
  travel: TravelIndex
  /** Entries left out, with why. A performer reports them in its diagnostics. */
  rejected: RejectedEntry[]
}

export class MotionLibraryError extends Error {
  constructor(readonly rejected: RejectedEntry[]) {
    super(`motion library rejected ${rejected.map(entry => `${entry.id} (${entry.reasons.join('; ')})`).join(', ')}`)
    this.name = 'MotionLibraryError'
  }
}

function manifestEntries(): ManifestEntry[] {
  const parsed = safeParse(manifestSchema, manifestJson)
  if (!parsed.success)
    throw new MotionLibraryError([{ id: 'manifest', reasons: parsed.issues.map(issue => issue.message) }])
  if (parsed.output.version !== LIBRARY_VERSION)
    throw new MotionLibraryError([{ id: 'manifest', reasons: [`is version ${parsed.output.version}, this loader reads ${LIBRARY_VERSION}`] }])
  return parsed.output.entries
}

// NOTICE: Each file is its own dynamic import, so a build emits one lazy chunk per track and only the 3D renderer that
// asks for a track loads it. Vite turns the template into a glob over `library/v1/tracks/*.json`.
async function importTrack(id: string): Promise<unknown> {
  return (await import(`../library/v1/tracks/${id}.json`) as { default: unknown }).default
}

async function readTrack(entry: ManifestEntry): Promise<Track | RejectedEntry> {
  if (entry.file !== `v${LIBRARY_VERSION}/tracks/${entry.id}.json`)
    return { id: entry.id, reasons: [`is listed at ${entry.file}, not under v${LIBRARY_VERSION}/tracks/`] }
  const parsed = safeParse(trackSchema, await importTrack(entry.id))
  if (!parsed.success)
    return { id: entry.id, reasons: parsed.issues.map(issue => `${issue.path?.map(item => String(item.key)).join('.') ?? ''} ${issue.message}`.trim()) }
  if (parsed.output.id !== entry.id || parsed.output.kind !== entry.kind)
    return { id: entry.id, reasons: [`holds ${parsed.output.kind} ${parsed.output.id}, not the listed ${entry.kind} ${entry.id}`] }
  const problems = validateTrack(parsed.output)
  return problems.length > 0 ? { id: entry.id, reasons: problems } : parsed.output
}

/** Loads one listed track and rejects it unless it passes validation. */
export async function loadMotionTrack(id: string): Promise<Track> {
  const entry = manifestEntries().find(candidate => candidate.id === id && candidate.kind !== 'travel-index')
  if (!entry)
    throw new MotionLibraryError([{ id, reasons: ['is not in the manifest'] }])
  const result = await readTrack(entry)
  if ('reasons' in result)
    throw new MotionLibraryError([result])
  return result
}

/** Loads every listed track and the travel index. Inconsistent entries are left out and reported. */
export async function loadMotionLibrary(): Promise<MotionLibrary> {
  const entries = manifestEntries()
  const tracks = new Map<string, Track>()
  const rejected: RejectedEntry[] = []
  for (const result of await Promise.all(entries.filter(entry => entry.kind !== 'travel-index').map(readTrack))) {
    if ('reasons' in result)
      rejected.push(result)
    else
      tracks.set(result.id, result)
  }
  const parsed = safeParse(travelIndexSchema, (await import('../library/v1/travel-index.json')).default)
  if (!parsed.success)
    throw new MotionLibraryError([...rejected, { id: 'travel-index', reasons: parsed.issues.map(issue => issue.message) }])
  const problems = validateTravelIndex(parsed.output, tracks)
  for (const [id, reasons] of problems) {
    tracks.delete(id)
    const known = rejected.find(entry => entry.id === id)
    if (!known)
      rejected.push({ id, reasons })
  }
  const travel: TravelIndex = { ...parsed.output, entries: parsed.output.entries.filter(entry => tracks.has(entry.id)) }
  return { tracks, travel, rejected }
}
