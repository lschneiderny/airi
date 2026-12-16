import type { CdpClient } from '@proj-airi/scenarios-stage-tamagotchi-electron/runtime/remote-debug'

import { Buffer } from 'node:buffer'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'

export interface ScreencastFrame {
  file: string
  /** Compositor time of the frame, seconds. */
  timestamp: number
}

/**
 * An ffmpeg concat list that shows each frame until the next one arrived. The concat demuxer drops the last duration,
 * so the last frame is listed twice. Play it with `ffmpeg -f concat -i recording.ffconcat -vsync vfr recording.mp4`.
 */
export function screencastConcat(frames: readonly ScreencastFrame[], end: number): string {
  const lines = ['ffconcat version 1.0']
  frames.forEach((frame, index) => {
    const next = frames[index + 1]?.timestamp ?? end
    lines.push(`file '${frame.file}'`, `duration ${Math.max(0, next - frame.timestamp).toFixed(6)}`)
  })
  if (frames.length)
    lines.push(`file '${frames.at(-1)!.file}'`)
  return `${lines.join('\n')}\n`
}

/**
 * Records the stage page for `seconds` through the CDP screencast into `dir`: one JPEG per painted frame and
 * `recording.ffconcat` with their timing. The page paints only while it animates, so a still stage gives few frames.
 */
export async function recordStage(stage: CdpClient, dir: string, seconds: number, signal?: AbortSignal): Promise<{ frames: number, seconds: number }> {
  mkdirSync(dir, { recursive: true })
  const frames: ScreencastFrame[] = []
  const unsubscribe = stage.on('Page.screencastFrame', (params) => {
    const metadata = params.metadata as { timestamp?: number } | undefined
    if (typeof params.data !== 'string' || typeof metadata?.timestamp !== 'number')
      return
    const file = `frame-${String(frames.length + 1).padStart(5, '0')}.jpg`
    writeFileSync(join(dir, file), Buffer.from(params.data, 'base64'))
    frames.push({ file, timestamp: metadata.timestamp })
    // An unacknowledged frame stops the stream.
    void stage.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {})
  })
  try {
    await stage.send('Page.startScreencast', { format: 'jpeg', quality: 90, everyNthFrame: 1 })
    await setTimeout(seconds * 1000, undefined, { signal })
    await stage.send('Page.stopScreencast')
  }
  finally {
    unsubscribe()
  }
  if (!frames.length)
    throw new Error(`The stage screencast delivered no frames in ${seconds} s; is the stage window hidden?`)
  const end = frames[0].timestamp + seconds
  writeFileSync(join(dir, 'recording.ffconcat'), screencastConcat(frames, end))
  return { frames: frames.length, seconds: frames.at(-1)!.timestamp - frames[0].timestamp }
}
