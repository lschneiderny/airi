import type { MotionTraceEvent } from '@proj-airi/motion-driver-humanoid/motion-trace'
import type { RunRecipeLabel } from '@proj-airi/qa-tools/t2-3d/runner/recipe'

import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, extname, join } from 'node:path'

import { ENERGY_MARKER, MOOD_MARKER } from '@proj-airi/qa-tools/t2-3d/runner/cues'
import { RUN_RECIPE_DETAIL_KEYS } from '@proj-airi/qa-tools/t2-3d/runner/recipe'

import { drawText, GLYPH_HEIGHT, GLYPH_WIDTH } from './font'

/** What a clip is and is not; printed by the command, written beside the clip and burned into its last line. */
export const CLIP_LIMITS = 'QA renderer: the posed mesh only, flat grey, no materials, face, lighting, physics-driven hair or cloth. It shows body motion; it is not how she looks in the app.'

/** An ffmpeg encoder and its output arguments. */
export interface ClipCodec {
  readonly encoder: string
  readonly args: readonly string[]
}

/**
 * The H.264 encoders an `.mp4` clip accepts, in order of preference. libopenh264 comes first because the Linux
 * distributions' ffmpeg builds carry it and not libx264; Homebrew's ffmpeg on macOS has libx264 and VideoToolbox.
 */
const H264_ENCODERS = ['libopenh264', 'libx264', 'h264_videotoolbox'] as const

/**
 * The first of `candidates` that `ffmpeg -encoders` printed in `encoderList`, or null. Only the name column counts:
 * `libx264rgb`'s description names libx264.
 */
function firstListedEncoder<T extends string>(encoderList: string, candidates: readonly T[]): T | null {
  const listed = new Set(encoderList.split('\n').map(line => /^\s*[A-Z.]{6}\s+(\S+)/.exec(line)?.[1]))
  return candidates.find(encoder => listed.has(encoder)) ?? null
}

const CLIP_CODECS: Readonly<Record<string, readonly ClipCodec[]>> = {
  '.mp4': H264_ENCODERS.map(encoder => ({ encoder, args: ['-c:v', encoder, '-b:v', '2M', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'] })),
  '.webm': [{ encoder: 'libvpx-vp9', args: ['-c:v', 'libvpx-vp9', '-crf', '32', '-b:v', '0', '-pix_fmt', 'yuv420p'] }],
  '.webp': [{ encoder: 'libwebp_anim', args: ['-c:v', 'libwebp_anim', '-loop', '0', '-quality', '75', '-pix_fmt', 'yuv420p'] }],
  '.gif': [{ encoder: 'gif', args: ['-c:v', 'gif', '-loop', '0'] }],
}

/** The encoders that can write `out`, in order of preference; empty for an extension the command does not write. */
export function clipCodecs(out: string): readonly ClipCodec[] {
  return CLIP_CODECS[extname(out).toLowerCase()] ?? []
}

/** The first of `out`'s encoders that `ffmpeg -encoders` printed in `encoderList`, or null when it has none of them. */
export function chooseClipCodec(out: string, encoderList: string): ClipCodec | null {
  const codecs = clipCodecs(out)
  const encoder = firstListedEncoder(encoderList, codecs.map(codec => codec.encoder))
  return codecs.find(codec => codec.encoder === encoder) ?? null
}

/** The first `binary` executable on `path`, or null. `isFile` is injected so the lookup is testable without this machine's PATH. */
export function findOnPath(binary: string, path: string | undefined, isFile: (candidate: string) => boolean): string | null {
  for (const dir of (path ?? '').split(delimiter).filter(Boolean)) {
    const candidate = join(dir, binary)
    if (isFile(candidate))
      return candidate
  }
  return null
}

/** Whether `path` is a file this process may execute. */
export function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  }
  catch {
    return false
  }
}

/** Motion times drawn at `hz` from `from` to `to` inclusive; the clip plays them at `hz` frames per second, so in real time. */
export function clipTimes(from: number, to: number, hz: number): number[] {
  return Array.from({ length: Math.floor((to - from) * hz + 1e-6) + 1 }, (_, i) => from + i / hz)
}

/**
 * Header lines naming what a run held at `t`: the labels of the knobs its recipe set (`runRecipeLabels`), in recipe
 * order, with the recorded mood and energy replaced by the scenario's latest `mood:` and `energy:` cue markers up to
 * `t`. The clip wraps a long style line.
 */
export function heldLines(events: readonly MotionTraceEvent[], labels: readonly RunRecipeLabel[], t: number): string[] {
  const cued: Partial<Record<RunRecipeLabel['key'], string>> = {}
  for (const event of events) {
    if (event.t > t + 1e-9 || event.kind !== 'marker')
      continue
    if (event.label.startsWith(MOOD_MARKER))
      cued.mood = `mood ${event.label.slice(MOOD_MARKER.length)}`
    else if (event.label.startsWith(ENERGY_MARKER))
      cued.energy = `energy ${event.label.slice(ENERGY_MARKER.length)}`
  }
  return RUN_RECIPE_DETAIL_KEYS.flatMap((key) => {
    const text = cued[key] ?? labels.find(label => label.key === key)?.text
    return text === undefined ? [] : [text]
  })
}

/** Events in the last `holdSeconds` before `t`, newest first, so a marker stays on screen long enough to read. */
export function activeEvents(events: readonly MotionTraceEvent[], t: number, label: (event: MotionTraceEvent) => string, holdSeconds = 1): string[] {
  return events.filter(event => event.t <= t + 1e-9 && event.t > t - holdSeconds).sort((a, b) => b.t - a.t).map(event => `${event.t.toFixed(2)} ${label(event)}`)
}

/**
 * Where a camera that follows the body's average progress stands at each frame: `places` averaged over `window` frames
 * centred on the frame, the two end frames at half weight when `window` is even. A window of one stride takes the
 * travel of each step out of a walk and keeps the walk. Nearer than half a window to either end, the average is over
 * as many frames as lie on both sides, so the camera does not fall behind a walk there.
 */
export function averageProgress(places: readonly number[], window: number): number[] {
  const half = Math.floor(window / 2)
  return places.map((_, i) => {
    const reach = Math.min(half, i, places.length - 1 - i)
    const halved = reach === half && window % 2 === 0
    let sum = 0
    for (let k = i - reach; k <= i + reach; k++)
      sum += places[k] * (halved && Math.abs(k - i) === half ? 0.5 : 1)
    return sum / (2 * reach + (halved ? 0 : 1))
  })
}

export interface ClipPanel {
  readonly rgb: Uint8Array
}

export interface ClipBlock {
  /** One panel per view, left to right. */
  readonly panels: readonly ClipPanel[]
  /** Text lines drawn above this run's panels. */
  readonly header: readonly string[]
}

const SEPARATOR = 6
const SCALE = 2

function wrapWords(line: string, columns: number): string[] {
  const lines: string[] = []
  let current = ''
  for (const word of line.split(' ')) {
    if (current && current.length + 1 + word.length > columns) {
      lines.push(current)
      current = word
    }
    else {
      current = current ? `${current} ${word}` : word
    }
  }
  return current ? [...lines, current] : lines
}

/** A run block's header lines, wrapped to the width of its `views` panels. */
export function wrapHeader(header: readonly string[], panelWidth: number, views: number): string[] {
  return header.flatMap(line => wrapWords(line, Math.floor((views * panelWidth - 4) / (GLYPH_WIDTH * SCALE))))
}

/**
 * One clip frame: run blocks left to right (before, then after), each a header of `headerLines` wrapped lines over its
 * view panels, and the footer across the bottom. Width and height are even, as yuv420p needs. The first frame sizes the
 * video, so a caller passes the most header lines any frame of the clip wraps to.
 */
export function composeClipFrame(blocks: readonly ClipBlock[], panelWidth: number, panelHeight: number, footer: readonly string[], headerLines: number): { rgb: Uint8Array, width: number, height: number } {
  const views = Math.max(...blocks.map(block => block.panels.length))
  const headerHeight = headerLines * GLYPH_HEIGHT * SCALE + 6
  const rawWidth = blocks.length * views * panelWidth + (blocks.length - 1) * SEPARATOR
  const width = rawWidth + (rawWidth % 2)
  const footerLines = footer.flatMap(line => wrapWords(line, Math.floor((width - 4) / GLYPH_WIDTH)))
  const footerHeight = footerLines.length * (GLYPH_HEIGHT + 2) + 6
  const rawHeight = headerHeight + panelHeight + footerHeight
  const height = rawHeight + (rawHeight % 2)
  const rgb = new Uint8Array(width * height * 3).fill(255)
  const columns = Math.floor((views * panelWidth - 4) / (GLYPH_WIDTH * SCALE))
  blocks.forEach((block, b) => {
    const x0 = b * (views * panelWidth + SEPARATOR)
    if (b > 0) {
      for (let y = 0; y < headerHeight + panelHeight; y++)
        rgb.fill(60, ((y * width) + x0 - SEPARATOR) * 3, ((y * width) + x0) * 3)
    }
    wrapHeader(block.header, panelWidth, views).slice(0, headerLines).forEach((line, i) => drawText(rgb, width, height, x0 + 2, 3 + i * GLYPH_HEIGHT * SCALE, line.slice(0, columns), SCALE))
    block.panels.forEach((panel, v) => {
      for (let y = 0; y < panelHeight; y++)
        rgb.set(panel.rgb.subarray(y * panelWidth * 3, (y + 1) * panelWidth * 3), ((headerHeight + y) * width + x0 + v * panelWidth) * 3)
    })
  })
  footerLines.forEach((line, i) => drawText(rgb, width, height, 2, headerHeight + panelHeight + 3 + i * (GLYPH_HEIGHT + 2), line, 1, [90, 90, 90]))
  return { rgb, width, height }
}
