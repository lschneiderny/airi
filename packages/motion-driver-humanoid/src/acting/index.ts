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
/**
 * How far from its stress, seconds, a speech beat may stroke, and so how long a host lists a stress after it sounded.
 * A body hears a delivery up to a frame late, at most 1/20 s, so it cannot place a stress more finely. In 96 recorded
 * turns, beats missed a stress that had sounded by 5 to 16 ms, and one still to come by up to 42 ms, or 69 ms once.
 */
export const SPEECH_SYNC_SECONDS = 0.05
/** The range the style accepts; values outside it are clamped. */
export const STYLE_LIMITS = { energy: 1, armCarry: 6 } as const

/** A style inside {@link STYLE_LIMITS}; a value that is not a finite number becomes the calibrated default, 0. */
export function clampStyle(style: LibraryStyle): LibraryStyle {
  const clamp = (value: number, limit: number) => Number.isFinite(value) ? Math.max(-limit, Math.min(limit, value)) : 0
  return { energy: clamp(style.energy, STYLE_LIMITS.energy), armCarry: clamp(style.armCarry, STYLE_LIMITS.armCarry) }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** A non-array object whose `energy` and `armCarry` are numbers; a stored or synced value can be anything. */
function isStyle(value: unknown): value is LibraryStyle {
  return isRecord(value) && typeof value.energy === 'number' && typeof value.armCarry === 'number'
}

/**
 * A stored map of styles by model id, sanitised for a settings document: a value that is not a non-array object reads
 * as no styles, an entry that is not a style is dropped, and each kept style is clamped to its two fields.
 */
export function sanitizeLibraryStyles(value: unknown): Record<string, LibraryStyle> {
  if (!isRecord(value))
    return {}
  return Object.fromEntries(Object.entries(value).flatMap(([modelId, style]) => isStyle(style) ? [[modelId, clampStyle(style)]] : []))
}

/** The model's style, or the calibrated default when the map has none for it. */
export function libraryStyleOf(styles: Readonly<Record<string, LibraryStyle>>, modelId: string): LibraryStyle {
  return Object.hasOwn(styles, modelId) ? styles[modelId] : DEFAULT_STYLE
}

/**
 * The map after setting a model's style, clamped; null removes the model's entry, which returns it to the calibrated
 * default. `invalid` for an empty model id or a value that is not a style, `unchanged` when the map already holds the
 * result. The input map is never modified.
 */
export function nextLibraryStyles(styles: Readonly<Record<string, LibraryStyle>>, modelId: string, style: LibraryStyle | null): Record<string, LibraryStyle> | 'unchanged' | 'invalid' {
  if (!modelId)
    return 'invalid'
  // A synced action can carry an id that is not a string, and the map's keys are strings, so the removal compares the id as a key.
  if (style === null)
    return Object.hasOwn(styles, modelId) ? Object.fromEntries(Object.entries(styles).filter(([id]) => id !== String(modelId))) : 'unchanged'
  if (!isStyle(style))
    return 'invalid'
  const next = clampStyle(style)
  if (Object.hasOwn(styles, modelId) && styles[modelId].energy === next.energy && styles[modelId].armCarry === next.armCarry)
    return 'unchanged'
  return { ...styles, [modelId]: next }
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
