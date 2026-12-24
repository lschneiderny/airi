import type { ClipCodec } from './clip'

import process from 'node:process'

import { execFileSync, spawn } from 'node:child_process'
import { finished } from 'node:stream'

import { chooseClipCodec, findOnPath, isExecutableFile } from './clip'

/** What a command that encodes raw frames found: ffmpeg and its first encoder for the output, or what is missing. */
export type ClipEncoderSetup
  = | { readonly kind: 'ready', readonly ffmpeg: string, readonly codec: ClipCodec }
    | { readonly kind: 'no-ffmpeg' }
    | { readonly kind: 'no-encoder', readonly ffmpeg: string }

/**
 * Finds ffmpeg on `path` and the first of its encoders that can write `out`. `listEncoders` returns what
 * `ffmpeg -encoders` prints; its failure is thrown, not taken as a missing encoder.
 */
export function findClipEncoder(
  out: string,
  path = process.env.PATH,
  listEncoders = (ffmpeg: string) => execFileSync(ffmpeg, ['-hide_banner', '-encoders'], { encoding: 'utf8' }),
): ClipEncoderSetup {
  const ffmpeg = findOnPath('ffmpeg', path, isExecutableFile)
  if (!ffmpeg)
    return { kind: 'no-ffmpeg' }
  const codec = chooseClipCodec(out, listEncoders(ffmpeg))
  return codec ? { kind: 'ready', ffmpeg, codec } : { kind: 'no-encoder', ffmpeg }
}

/** How an ffmpeg encode ended: its exit code, and the first error of its input pipe or of the child's `error` event, or null. */
export interface RawFrameEncoderExit {
  readonly code: number | null
  readonly error: Error | null
}

/** An ffmpeg process that encodes rgb24 frames written to its input. */
export interface RawFrameEncoder {
  /**
   * Writes one rgb24 frame. While the pipe is full it waits for the first of a drain, a pipe error and ffmpeg's exit.
   * Once `broken`, it writes nothing and resolves at once. It never rejects for a pipe error.
   */
  write: (rgb: Uint8Array) => Promise<void>
  /** Ends the input and waits for ffmpeg and its input pipe to close. It never rejects for a pipe error. */
  close: () => Promise<RawFrameEncoderExit>
  /** Whether the input pipe or the child has emitted `error`, or ffmpeg has exited, so the caller stops drawing. */
  readonly broken: boolean
}

/** Spawns ffmpeg to encode `width` by `height` rgb24 frames at `hz` frames per second to `out` with `codec`. */
export function openRawFrameEncoder(ffmpeg: string, codec: ClipCodec, out: string, width: number, height: number, hz: number): RawFrameEncoder {
  const child = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${width}x${height}`, '-r', String(hz), '-i', '-', ...codec.args, out], { stdio: ['pipe', 'inherit', 'inherit'] })
  const { stdin } = child
  let error: Error | null = null
  let exited = false
  const broken = () => error !== null || exited
  // The first error of a pipe that breaks when ffmpeg exits early, or of the child's `error` event for a spawn that
  // fails after it started, such as a missing executable, is kept and reported with the exit code.
  const keepFirstError = (cause: Error) => {
    error ??= cause
  }
  stdin.on('error', keepFirstError)
  child.on('error', keepFirstError)
  const closed = new Promise<number | null>(resolve => child.on('close', (code) => {
    exited = true
    resolve(code)
  }))
  // The pipe's error can follow ffmpeg's exit, so closing waits for both.
  const pipeClosed = new Promise<void>(resolve => finished(stdin, () => resolve()))

  return {
    get broken() {
      return broken()
    },
    async write(rgb) {
      if (broken() || stdin.write(rgb))
        return
      // Listeners of its own: the promise of `events.once(stdin, 'drain')` rejects when stdin emits `error`, and a pipe
      // that breaks while full would then throw past the caller's exit report.
      await new Promise<void>((resolve) => {
        const settle = () => {
          stdin.off('drain', settle)
          stdin.off('error', settle)
          child.off('close', settle)
          resolve()
        }
        stdin.on('drain', settle)
        stdin.on('error', settle)
        child.on('close', settle)
      })
    },
    async close() {
      stdin.end()
      const code = await closed
      await pipeClosed
      return { code, error }
    },
  }
}
