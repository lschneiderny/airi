/**
 * The acting contract a host reads without loading the motion library: the acts it may ask for by label, how a director
 * clip id names one, and the optional per-model style. Settings stores and stage routing import only this.
 */

/**
 * Optional style on top of the rig's calibration. `energy` from -1 to 1 makes acts smaller and slower or larger and
 * quicker; `armCarry` moves the resting arm hang, degrees, away from (positive) or toward the body. Zero for both is the
 * calibrated default.
 */
export interface LibraryStyle {
  energy: number
  armCarry: number
}

export const DEFAULT_STYLE: LibraryStyle = { energy: 0, armCarry: 0 }
/** The range the style accepts; values outside it are clamped. */
export const STYLE_LIMITS = { energy: 1, armCarry: 6 } as const

/** A style inside {@link STYLE_LIMITS}; a value that is not a finite number becomes the calibrated default, 0. */
export function clampStyle(style: LibraryStyle): LibraryStyle {
  const clamp = (value: number, limit: number) => Number.isFinite(value) ? Math.max(-limit, Math.min(limit, value)) : 0
  return { energy: clamp(style.energy, STYLE_LIMITS.energy), armCarry: clamp(style.armCarry, STYLE_LIMITS.armCarry) }
}

/** The directed acts a host offers by label, as an ACT `action` names a clip. A touch reaction is never asked by label. */
export const LIBRARY_ACT_LABELS = ['wave', 'nod', 'bow'] as const
export type LibraryActLabel = typeof LIBRARY_ACT_LABELS[number]

const CLIP_PREFIX = 'library:'

export function isLibraryActLabel(label: string): label is LibraryActLabel {
  return (LIBRARY_ACT_LABELS as readonly string[]).includes(label)
}

/** The director clip id of a library act; it names no clip, only the act the performer chooses a track for. */
export function libraryActClipId(label: LibraryActLabel): string {
  return `${CLIP_PREFIX}${label}`
}

/** The act a director clip id stands for, or null when it names an ordinary clip. */
export function libraryActOfClip(clipId: string): LibraryActLabel | null {
  const label = clipId.startsWith(CLIP_PREFIX) ? clipId.slice(CLIP_PREFIX.length) : ''
  return isLibraryActLabel(label) ? label : null
}
