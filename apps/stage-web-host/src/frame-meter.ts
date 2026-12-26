/** Frame timing of the last window, read from the page's animation frames. */
export interface FrameReading {
  /** The window's real length in milliseconds. A window ends on the first frame past its nominal length. */
  windowMs: number
  /** Frames per second over the window. */
  fps: number
  /** The longest gap between two animation frames in the window, in milliseconds. */
  worstFrameMs: number
  /** Animation frames in the window that took longer than two 60 Hz frames. */
  longFrames: number
}

/** A frame longer than this is a visible hitch at 60 Hz. */
const LONG_FRAME_MS = 1000 / 60 * 2

/**
 * Summarizes the gaps between animation frames, one reading per window.
 *
 * Call `frame` with each animation frame's timestamp. It returns a reading when a window ends, and `null` otherwise.
 */
export function createFrameMeter(windowMs: number) {
  let windowStart: number | null = null
  let last: number | null = null
  let frames = 0
  let worst = 0
  let long = 0

  function frame(nowMs: number): FrameReading | null {
    if (windowStart === null || last === null) {
      windowStart = nowMs
      last = nowMs
      return null
    }

    const gap = nowMs - last
    last = nowMs
    frames += 1
    worst = Math.max(worst, gap)
    if (gap > LONG_FRAME_MS)
      long += 1

    const elapsed = nowMs - windowStart
    if (elapsed < windowMs)
      return null

    const reading: FrameReading = { windowMs: elapsed, fps: frames * 1000 / elapsed, worstFrameMs: worst, longFrames: long }
    windowStart = nowMs
    frames = 0
    worst = 0
    long = 0
    return reading
  }

  return { frame }
}
