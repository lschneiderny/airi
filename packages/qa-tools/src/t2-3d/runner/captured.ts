import type { CapturedLibrary, CapturedLibraryFile } from '@proj-airi/motion-driver-humanoid/captured'

import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { errorMessageFrom } from '@moeru/std'
import { decodeCapturedLibrary } from '@proj-airi/motion-driver-humanoid/captured'

import { Motion3dUsageError } from './recipe'

/**
 * The local captured library, relative to the repository root: a library built on this machine from capture data whose
 * licence forbids sharing what is made from it. Git ignores it (`*.local.*`). A development build of the app plays it
 * in place of the built-in library (`localCapturedLibrary` in `@proj-airi/stage-ui-mmd`), and a headless run plays it
 * under `--captured local`.
 */
export const LOCAL_CAPTURED_LIBRARY_PATH = 'packages/motion-driver-humanoid/src/captured/library.local.json'

const file = fileURLToPath(new URL(`../../../../../${LOCAL_CAPTURED_LIBRARY_PATH}`, import.meta.url))

export function hasLocalCapturedLibrary(): boolean {
  return existsSync(file)
}

/** The local captured library; a `Motion3dUsageError` when this checkout has none or it cannot be read. */
export function readLocalCapturedLibrary(): CapturedLibrary {
  if (!hasLocalCapturedLibrary())
    throw new Motion3dUsageError(`--captured local needs ${LOCAL_CAPTURED_LIBRARY_PATH}; build it with \`pnpm lab:motion3d captured build --reference <100STYLE directory> --zeroeggs <ZeroEGGS retarget bvh directory> --out <that path>\``)
  try {
    return decodeCapturedLibrary(JSON.parse(readFileSync(file, 'utf8')) as CapturedLibraryFile)
  }
  catch (error) {
    throw new Motion3dUsageError(`${LOCAL_CAPTURED_LIBRARY_PATH}: ${errorMessageFrom(error) ?? 'unreadable'}`, { cause: error })
  }
}
