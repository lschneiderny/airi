import type { Scene } from '@proj-airi/lab-tools/t2-3d/review/store'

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
