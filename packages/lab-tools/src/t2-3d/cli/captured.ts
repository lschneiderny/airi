import type { Motion3dCliContext } from '../../../bin/motion3d'

import { writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { errorMessageFrom } from '@moeru/std'
import { CAPTURED_CHANNELS, CapturedLibraryError, decodeCapturedLibrary } from '@proj-airi/motion-driver-humanoid/captured'
import { LOCAL_CAPTURED_LIBRARY_PATH } from '@proj-airi/qa-tools/t2-3d/runner/captured'

import { buildCapturedLibrary, CapturedBuildError } from '../captured/build'
import { ReferenceRefusal } from '../reference/bvh'

const usage = 'Usage: lab:motion3d captured build --reference <100STYLE directory> [--zeroeggs <ZeroEGGS retarget bvh directory> | --out <library.json>]'
/** The built-in library the performer plays, relative to the repository root. */
export const CAPTURED_LIBRARY_PATH = 'packages/motion-driver-humanoid/src/captured/100style.json'

/**
 * `lab:motion3d captured build`: solves the capture takes into the library the performer's base motion plays
 * (`BodyCapturedBase`) and prints each channel's range, so a rebuilt library can be read before it is committed.
 * With `--zeroeggs` the stands are that capture's relaxed ones and the library is the local one, which is never
 * committed (`LOCAL_CAPTURED_LIBRARY_PATH`).
 * Exit 0 when the library is written, 2 on a usage error or a take the build refuses, 130 on interrupt.
 */
export async function capturedMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  const [command, ...rest] = args
  const values = new Map<string, string>()
  for (let i = 0; i < rest.length; i += 2) {
    if (!rest[i].startsWith('--') || rest[i + 1] === undefined)
      break
    values.set(rest[i].slice(2), rest[i + 1])
  }
  const reference = values.get('reference')
  const relaxed = values.get('zeroeggs')
  // A build with the relaxed stands goes to the ignored local path only: `--out` could name a file that Git tracks.
  if (command !== 'build' || !reference || values.size * 2 !== rest.length || [...values.keys()].some(key => key !== 'reference' && key !== 'zeroeggs' && key !== 'out') || (relaxed !== undefined && values.has('out'))) {
    console.error(usage)
    return 2
  }
  try {
    const file = await buildCapturedLibrary(resolve(context.cwd, reference), relaxed === undefined ? undefined : resolve(context.cwd, relaxed))
    const out = relaxed !== undefined ? join(context.repoRoot, LOCAL_CAPTURED_LIBRARY_PATH) : values.has('out') ? resolve(context.cwd, values.get('out')!) : join(context.repoRoot, CAPTURED_LIBRARY_PATH)
    await writeFile(out, `${JSON.stringify(file)}\n`)
    const library = decodeCapturedLibrary(file)
    const degrees = 180 / Math.PI
    const range = (values: Float32Array, c: number) => {
      let min = Infinity
      let max = -Infinity
      let sum = 0
      for (let i = c; i < values.length; i += CAPTURED_CHANNELS.length) {
        min = Math.min(min, values[i])
        max = Math.max(max, values[i])
        sum += values[i]
      }
      const unit = c < 3 ? 100 : degrees
      return `${(sum / (values.length / CAPTURED_CHANNELS.length) * unit).toFixed(1)} [${(min * unit).toFixed(1)}, ${(max * unit).toFixed(1)}]`
    }
    console.info(`captured build: ${file.idle.length} idle clip(s), ${file.idle.map(clip => `${clip.id} ${(clip.frames / clip.hz).toFixed(1)} s`).join(', ')}; ${file.walk.strides} walk strides of ${file.walk.strideSeconds.toFixed(2)} s at ${file.walk.speed.toFixed(2)} leg lengths/s; to ${out}`)
    console.info(`  channel: ${file.idle[0].id} mean [min, max] | walk mean [min, max], degrees (pelvis in hundredths)`)
    CAPTURED_CHANNELS.forEach((name, c) => console.info(`  ${name}: ${range(library.idle[0].values, c)} | ${range(library.walk.values, c)}`))
    console.info(`  weight side of each stand, half ankle spacings toward the left: ${file.idle.map((clip, k) => `${clip.id} ${library.idle[2 * k].mean[0].toFixed(2)}`).join(', ')}`)
    return 0
  }
  catch (error) {
    if (context.signal.aborted)
      return 130
    if (!(error instanceof CapturedBuildError) && !(error instanceof CapturedLibraryError) && !(error instanceof ReferenceRefusal) && (error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw error
    console.error(`lab:motion3d captured: ${errorMessageFrom(error) ?? 'refused'}`)
    return 2
  }
}
