import type { Page } from 'playwright'

import process from 'node:process'

import { execFileSync } from 'node:child_process'
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { chooseClipCodec } from '@proj-airi/lab-tools/t2-3d/frames/clip'
import { chromium } from 'playwright'

import { itemAddress } from '../page/address'

/** How long one frame may take to draw: a heavy model on a software renderer takes a few seconds. */
const FRAME_TIMEOUT_MS = 120_000
/** The frames shown on each side of the peak in the diagnosis clip, and the rate it plays them at. */
export const DIAGNOSIS_MARGIN_FRAMES = 15
export const DIAGNOSIS_HZ = 10

/**
 * Headless Chromium draws WebGL on SwiftShader unless told otherwise, at several seconds per frame of a heavy model.
 * On Linux, ANGLE on Vulkan reaches the GPU from the headless shell, about 40 times faster. The renderer it got is
 * recorded with the clips.
 */
const LAUNCH_ARGS: Partial<Record<NodeJS.Platform, string[]>> = {
  linux: ['--use-angle=vulkan', '--enable-features=Vulkan', '--ignore-gpu-blocklist'],
}

/** One stretch of a replay to render: run frames, first and last inclusive, and the frame the real-time clip keeps. */
export interface ClipRequest {
  readonly replay: string
  readonly from: number
  readonly to: number
  readonly peak: number
  readonly out: string
}

/**
 * The frames a real-time clip shows when the video plays slower than the recording: every `hz / videoHz`-th frame,
 * counted from the peak, so the peak itself is always shown, however short. Run frames, ascending.
 */
export function realTimeFrames(from: number, to: number, peak: number, hz: number, videoHz: number): number[] {
  const step = Math.max(1, Math.round(hz / videoHz))
  const frames: number[] = []
  for (let frame = from; frame <= to; frame++) {
    if ((frame - peak) % step === 0)
      frames.push(frame)
  }
  return frames
}

async function shownFrame(page: Page, frame: number): Promise<void> {
  await page.waitForSelector(`[data-shown-frame="${frame}"]`, { state: 'attached', timeout: FRAME_TIMEOUT_MS })
}

/** Encodes `frames` of `dir/<frame>.png`, in order, at `rate` frames per second into `out`. */
async function encode(ffmpeg: string, dir: string, frames: readonly number[], rate: number, out: string): Promise<void> {
  const list = join(dir, `list-${rate}`)
  await rm(list, { recursive: true, force: true })
  await mkdir(list)
  await Promise.all(frames.map((frame, index) => symlink(join(dir, `${frame}.png`), join(list, `${String(index).padStart(5, '0')}.png`))))
  const codec = chooseClipCodec(out, execFileSync(ffmpeg, ['-hide_banner', '-encoders'], { encoding: 'utf8' }))
  if (!codec)
    throw new Error(`${ffmpeg} has no encoder for ${out}`)
  // H.264 needs even sides.
  execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-framerate', String(rate), '-i', join(list, '%05d.png'), '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', ...codec.args, out])
  await rm(list, { recursive: true, force: true })
}

/**
 * Renders each request on the review site at `siteUrl` in headless Chromium, one recorded frame after another: it opens
 * the replay paused at the request's first frame, steps with the page's own frame key and takes the sides and the
 * transport row once the page reports the frame drawn. Each request gives a real-time clip, a diagnosis clip of every
 * frame around the peak, and the peak as a still. The frames are deleted once encoded.
 */
export async function renderClips(siteUrl: string, requests: readonly ClipRequest[], options: { hz: number, videoHz: number, ffmpeg: string, log: (line: string) => void }): Promise<{ renderer: string, clips: { realTime: string, frames: string, peak: string, shownFrames: number[] }[] }> {
  const browser = await chromium.launch({ args: LAUNCH_ARGS[process.platform] ?? [] })
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1600 } })
    const renderer = await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2')
      return gl?.getParameter(gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER) as string | undefined ?? 'no WebGL 2'
    })
    options.log(`  renderer: ${renderer}`)
    const results = []
    for (const request of requests) {
      const dir = join(request.out, 'frames')
      await mkdir(dir, { recursive: true })
      await page.goto('about:blank')
      await page.goto(`${siteUrl}${itemAddress(request.replay, { frame: request.from, loop: [request.from, request.to] })}`)
      const started = Date.now()
      for (let frame = request.from; frame <= request.to; frame++) {
        if (frame > request.from)
          await page.keyboard.press('.')
        await shownFrame(page, frame)
        const stage = await page.locator('[data-stage]').boundingBox()
        const transport = await page.locator('[data-transport]').boundingBox()
        if (!stage || !transport)
          throw new Error('the review page shows no stage')
        await page.screenshot({ path: join(dir, `${frame}.png`), clip: { x: stage.x, y: stage.y, width: stage.width, height: transport.y + transport.height - stage.y } })
      }
      options.log(`  rendered ${request.replay} frames ${request.from}–${request.to} in ${((Date.now() - started) / 1000).toFixed(0)} s`)
      const shownFrames = realTimeFrames(request.from, request.to, request.peak, options.hz, options.videoHz)
      const realTime = join(request.out, 'real-time.mp4')
      const diagnosis = join(request.out, 'frame-by-frame.mp4')
      const peak = join(request.out, `peak-${request.peak}.png`)
      // Every shown frame stands for `step` recorded ones, so the clip plays in real time.
      await encode(options.ffmpeg, dir, shownFrames, options.hz / Math.max(1, Math.round(options.hz / options.videoHz)), realTime)
      const around: number[] = []
      for (let frame = Math.max(request.from, request.peak - DIAGNOSIS_MARGIN_FRAMES); frame <= Math.min(request.to, request.peak + DIAGNOSIS_MARGIN_FRAMES); frame++)
        around.push(frame)
      await encode(options.ffmpeg, dir, around, DIAGNOSIS_HZ, diagnosis)
      // A copy through the file system's own call fails on some network shares, so the bytes go through this process.
      await writeFile(peak, await readFile(join(dir, `${request.peak}.png`)))
      await rm(dir, { recursive: true, force: true })
      results.push({ realTime, frames: diagnosis, peak, shownFrames })
    }
    return { renderer, clips: results }
  }
  finally {
    await browser.close()
  }
}
