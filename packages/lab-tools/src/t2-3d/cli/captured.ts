import type { Motion3dCliContext } from '../../../bin/motion3d'

import { writeFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'

import { errorMessageFrom } from '@moeru/std'
import { CAPTURED_CHANNELS, CapturedLibraryError, decodeCapturedLibrary } from '@proj-airi/motion-driver-humanoid/captured'

import { buildCapturedLibrary, CapturedBuildError } from '../captured/build'
import { ReferenceRefusal } from '../reference/bvh'

const usage = 'Usage: lab:motion3d captured build --reference <100STYLE directory> --out <library.json> [--zeroeggs <ZeroEGGS retarget bvh directory>]'

/**
 * `lab:motion3d captured build`: solves the capture takes into the performer's channels, writes them to `--out` as a
 * captured library file (`CapturedLibraryFile`), and prints each channel's range. It has no default output, so it
 * writes into no package unless `--out` names a file there.
 * With `--zeroeggs` the stands are that capture's relaxed ones, whose licence forbids sharing anything made from them,
 * so `--out` must then be a `*.local.*` name, which Git ignores in this repository.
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
  const target = values.get('out')
  if (command !== 'build' || !reference || !target || values.size * 2 !== rest.length || [...values.keys()].some(key => key !== 'reference' && key !== 'zeroeggs' && key !== 'out')) {
    console.error(usage)
    return 2
  }
  if (relaxed !== undefined && !/\.local\./.test(basename(target))) {
    console.error(`lab:motion3d captured: with --zeroeggs, --out must be a *.local.* file, which Git ignores: ${target}`)
    return 2
  }
  try {
    const file = await buildCapturedLibrary(resolve(context.cwd, reference), relaxed === undefined ? undefined : resolve(context.cwd, relaxed))
    const out = resolve(context.cwd, target)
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
