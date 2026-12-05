import type { CapturedLibrary, CapturedLibraryFile } from './library'

import file from './100style.json'

import { decodeCapturedLibrary } from './library'

let decoded: CapturedLibrary | null = null

/**
 * The library a host passes to its performer (`createBodyPerformer`'s `captured`): twelve stands and the neutral walk
 * of the 100STYLE dataset (Mason, Starke and Komura, 2022, CC BY 4.0), solved by `pnpm lab:motion3d captured build`.
 * Decoded on first use.
 */
export function defaultCapturedLibrary(): CapturedLibrary {
  decoded ??= decodeCapturedLibrary(file as CapturedLibraryFile)
  return decoded
}
