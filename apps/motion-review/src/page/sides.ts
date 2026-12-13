import type { Scene } from '@proj-airi/lab-tools/t2-3d/review/store'

import { DEFAULT_HANG_DEGREES } from '@proj-airi/motion-driver-humanoid/secondary-solver'

/** What stands over one side of the player view. */
export interface SideHeading {
  key: string
  title: string
  /** A commit or another detail, in the mono font. Empty when the side has none to show. */
  detail: string
}

const shortCommit = (commit: string | null) => commit?.slice(0, 9) ?? 'no commit'

/** The sides of a scene: the generated recording, then the reference recording where the scene has one. */
export function sceneSides(scene: Scene): (SideHeading & { key: 'recording' | 'reference' })[] {
  return [
    { key: 'recording', title: 'Generated', detail: `${shortCommit(scene.recording.commit)} · seed ${scene.recording.seed ?? 'none'}` },
    ...scene.reference ? [{ key: 'reference' as const, title: 'Reference', detail: `${shortCommit(scene.reference.commit)} · captured motion` }] : [],
  ]
}

/** The hang setting's range, degrees, as the spec of the secondary solver sets it. */
const HANG_DEGREES = { min: 0, max: 30 } as const

/**
 * The hang setting every side's secondary solver takes: `?hang=<degrees>` in the page's address, the default without
 * it. A hang outside 0 to 30 takes the nearer end, and one that is not a number takes the default.
 */
export function hangFromAddress(search: string): number {
  const hang = Number(new URLSearchParams(search).get('hang') || DEFAULT_HANG_DEGREES)
  return Number.isFinite(hang) ? Math.min(Math.max(Math.round(hang), HANG_DEGREES.min), HANG_DEGREES.max) : DEFAULT_HANG_DEGREES
}
