import { execFile } from 'node:child_process'

import { errorMessageFrom } from '@moeru/std'

/**
 * What `lab:motion3d review render` needs outside the repository, as found on PATH:
 * Blender with MMD Tools for that Blender version, and ffmpeg with the encoder its `.mp4` clips use.
 */
export interface RenderTools {
  /** `null` when `blender` is not on PATH or did not answer. */
  blender: { version: string, mmdTools: boolean } | null
  /** `null` when `ffmpeg` is not on PATH or did not answer; `h264` is the encoder an `.mp4` would use, `null` when it has none. */
  ffmpeg: { h264: string | null } | null
}

/**
 * The H.264 encoders an `.mp4` clip or review pair accepts, in order of preference. libopenh264 comes first because the
 * Linux distributions' ffmpeg builds carry it and not libx264; Homebrew's ffmpeg on macOS has libx264 and VideoToolbox.
 */
export const H264_ENCODERS = ['libopenh264', 'libx264', 'h264_videotoolbox'] as const

/**
 * The first of `candidates` that `ffmpeg -encoders` printed in `encoderList`, or null. Only the name column counts:
 * `libx264rgb`'s description names libx264.
 */
export function firstListedEncoder<T extends string>(encoderList: string, candidates: readonly T[]): T | null {
  const listed = new Set(encoderList.split('\n').map(line => /^\s*[A-Z.]{6}\s+(\S+)/.exec(line)?.[1]))
  return candidates.find(encoder => listed.has(encoder)) ?? null
}

const probeTimeoutMs = 10_000

// Loads MMD Tools the way packages/lab-tools/scripts/render-review-clip.py does, so a pass here means the render can
// load it. Leaving with os._exit skips Blender's teardown, which saves no preferences and avoids the crash at exit
// that render-review-clip.py documents.
const mmdToolsProbe = `
import bpy, os
try:
    bpy.ops.preferences.addon_enable(module="bl_ext.blender_org.mmd_tools")
    loaded = "yes"
except Exception:
    loaded = "no"
print(f"AIRI_RENDER_TOOLS blender={bpy.app.version_string} mmd_tools={loaded}", flush=True)
os._exit(0)
`

function run(command: string, args: readonly string[], timeout: number): Promise<string | null> {
  return new Promise((resolvePromise) => {
    execFile(command, args, { encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
      resolvePromise(error && !stdout ? null : stdout)
    })
  })
}

/** Runs the Blender and ffmpeg on PATH to see what the review render would get. Never throws. */
export async function probeRenderTools(): Promise<RenderTools> {
  const [blender, encoders] = await Promise.all([
    run('blender', ['-b', '-noaudio', '--python-expr', mmdToolsProbe], probeTimeoutMs),
    run('ffmpeg', ['-hide_banner', '-encoders'], probeTimeoutMs),
  ])
  return { blender: blender === null ? null : parseBlenderProbe(blender), ffmpeg: encoders === null ? null : { h264: firstListedEncoder(encoders, H264_ENCODERS) } }
}

/** Reads the probe's line from Blender's output; the version can hold a space, as in `4.5.0 LTS`. */
export function parseBlenderProbe(output: string): RenderTools['blender'] {
  const line = /AIRI_RENDER_TOOLS blender=(.+) mmd_tools=(yes|no)/.exec(output)
  return line ? { version: line[1], mmdTools: line[2] === 'yes' } : null
}

/** Installs and enables MMD Tools from extensions.blender.org for the Blender on PATH; the caller checks the result. */
export async function installMmdTools(): Promise<void> {
  // Background Blender keeps online access off unless --online-mode is passed, and the install needs the remote listing.
  await new Promise<void>((resolvePromise, reject) => {
    execFile('blender', ['--online-mode', '-b', '-noaudio', '-c', 'extension', 'install', '--sync', '--enable', 'blender_org.mmd_tools'], { encoding: 'utf8', timeout: 300_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error)
        reject(new Error(`blender could not install MMD Tools: ${`${stdout}${stderr}`.trim().split('\n').slice(-4).join(' ') || errorMessageFrom(error) || 'no output'}`))
      else
        resolvePromise()
    })
  })
}

/** `pnpm qa:setup blender`: install MMD Tools for the Blender on PATH unless it already loads, then check that it does. */
export async function setupBlender(
  probe: () => Promise<RenderTools> = probeRenderTools,
  install: () => Promise<void> = installMmdTools,
): Promise<string> {
  const before = (await probe()).blender
  if (!before)
    throw new Error('blender is not on PATH; install Blender 4.2 or later, then run this again')
  if (before.mmdTools)
    return `skip: MMD Tools already loads in Blender ${before.version}`
  await install()
  const after = (await probe()).blender
  if (!after?.mmdTools)
    throw new Error(`MMD Tools still does not load in Blender ${before.version} after the install; install it from Edit > Preferences > Get Extensions`)
  return `installed MMD Tools for Blender ${after.version}`
}
