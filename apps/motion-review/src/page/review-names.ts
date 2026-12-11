import type { Mark, Rating } from '@proj-airi/lab-tools/t2-3d/review/store'

/** The word a mark can carry for how the part looks wrong, by the name the page shows. */
export const WORD_NAMES = {
  'stiff': 'Stiff',
  'floaty': 'Floaty',
  'jerky': 'Jerky',
  'sliding': 'Sliding',
  'too-much': 'Too much',
  'too-little': 'Too little',
  'off-balance': 'Off-balance',
  'clipping': 'Clipping',
} as const satisfies Record<NonNullable<Mark['word']>, string>

/** How far a scene is, by the name the page shows, worst first. */
export const RATING_NAMES = {
  'not-there': 'Not there',
  'close': 'Close',
  'acceptable': 'Acceptable',
} as const satisfies Record<Rating['rating'], string>
