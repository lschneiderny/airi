import type { CapturedLibrary, CapturedLibraryFile } from '@proj-airi/motion-driver-humanoid/captured'

import { errorMessageFrom } from '@moeru/std'
import { decodeCapturedLibrary } from '@proj-airi/motion-driver-humanoid/captured'

// The capture's licence forbids sharing what is made from it, so only a development build reads the local library: a
// production build is published. Tests play the built-in one. It is read as text, so invalid JSON cannot fail a build.
const files = import.meta.env.DEV && import.meta.env.MODE !== 'test'
  ? import.meta.glob<string>('../../../../../motion-driver-humanoid/src/captured/library.local.json', { eager: true, query: '?raw', import: 'default' })
  : {}

let decoded: CapturedLibrary | null | undefined

/**
 * The captured library built on this machine (`pnpm lab:motion3d captured build --zeroeggs`), or null when the
 * checkout has none, the file cannot be read, or the build is not a development build. The scene passes it to
 * `MMDBody`, which plays the built-in library without it.
 */
export function localCapturedLibrary(): CapturedLibrary | null {
  if (decoded !== undefined)
    return decoded
  const text = Object.values(files)[0]
  decoded = null
  if (text === undefined)
    return decoded
  try {
    const file = JSON.parse(text) as CapturedLibraryFile
    decoded = decodeCapturedLibrary(file)
    console.info(`[mmd] playing the local captured library (${(file.idleSource ?? file.source).dataset})`)
  }
  catch (error) {
    console.warn(`[mmd] the local captured library is unreadable, playing the built-in one: ${errorMessageFrom(error) ?? 'unknown error'}`)
  }
  return decoded
}
