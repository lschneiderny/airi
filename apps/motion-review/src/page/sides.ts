import type { Scene } from '@proj-airi/lab-tools/t2-3d/review/store'

import type { SecondaryBackend } from '../player/motion-player'
import type { ReplaySideView } from '../replay-view'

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
 * The secondary solver, when the page's address asks for it: `?secondary`, and `&hang=<degrees>` for another hang
 * setting than the default. A hang outside 0 to 30 takes the nearer end, and one that is not a number takes the
 * default. Undefined when the address does not ask.
 */
export function secondaryFromAddress(search: string): SecondaryBackend | undefined {
  const query = new URLSearchParams(search)
  if (!query.has('secondary'))
    return undefined
  const hang = Number(query.get('hang') || DEFAULT_HANG_DEGREES)
  const hangDegrees = Number.isFinite(hang) ? Math.min(Math.max(Math.round(hang), HANG_DEGREES.min), HANG_DEGREES.max) : DEFAULT_HANG_DEGREES
  return { solver: 'secondary', hangDegrees }
}

/** The sides of a scene's generated recording played twice: hair and cloth on Bullet, then on the secondary solver. */
export function solverSides(scene: Scene, hangDegrees: number): (SideHeading & { key: 'bullet' | 'secondary' })[] {
  const detail = `generated · ${shortCommit(scene.recording.commit)} · seed ${scene.recording.seed ?? 'none'}`
  return [
    { key: 'bullet', title: 'Bullet', detail },
    { key: 'secondary', title: 'Secondary solver', detail: `hang ${hangDegrees}° · ${detail}` },
  ]
}

/** What moved hair and cloth in a captured run, as a side's heading names it. */
function physicsName(side: Pick<ReplaySideView, 'solver' | 'hangDegrees'>): string {
  return side.solver === 'bullet' ? 'Bullet' : `Secondary solver, hang ${side.hangDegrees}°`
}

/**
 * The sides of a replay: two captured runs, A on the left. Each heading names the physics and its settings, then the
 * commit of the build that ran it; the replay is named, not blind. A side whose skeleton took injected faults says so
 * first, and names them.
 */
export function replaySides(sides: readonly ReplaySideView[]): SideHeading[] {
  return sides.map(side => ({
    key: side.key,
    title: `${side.key.toUpperCase()} · ${side.secondaryFault ? 'Injected fault · ' : ''}${physicsName(side)}`,
    detail: `${shortCommit(side.gitSha)}${side.dirty ? ' with changes' : ''} · recorded${side.secondaryFault ? ` · ${side.secondaryFault}` : ''}`,
  }))
}

/** The line that names what the replay's runs left out: once when both sides left out the same, else per side. */
export function replayOmissions(sides: readonly ReplaySideView[]): string {
  const list = (omitted: readonly string[]) => omitted.join(', ') || 'nothing'
  if (sides.every(side => side.omitted.join() === sides[0].omitted.join()))
    return `Not in these runs, so on neither side: ${list(sides[0].omitted)}.`
  return sides.map(side => `Not in run ${side.key.toUpperCase()}: ${list(side.omitted)}.`).join(' ')
}
