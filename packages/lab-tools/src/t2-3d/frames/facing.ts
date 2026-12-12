/**
 * Seconds of root yaw a close-up's facing averages, centred on the frame. The root yaw is the hips' yaw and carries the
 * pelvis twist of every step; one stride of a walk (about 1.1 s) cancels it, so the views do not swing with each step.
 */
export const FACING_WINDOW_SECONDS = 1

/**
 * Her facing on every frame from the hips' yaw on every frame, in radians: the yaw made continuous across a half turn,
 * then averaged over `FACING_WINDOW_SECONDS` centred on the frame. It imports nothing, so the motion review page can
 * turn its close-up with the same facing as `lab:motion3d clip --focus`.
 */
export function facingFromYaw(yaw: ArrayLike<number>, hz: number): Float64Array {
  const frames = yaw.length
  const half = Math.max(0, Math.round(FACING_WINDOW_SECONDS * hz / 2))
  const sums = new Float64Array(frames + 1)
  let offset = 0
  for (let f = 0; f < frames; f++) {
    // A step of more than half a turn between two frames is the angle wrapping, not a turn.
    if (f > 0)
      offset -= Math.round((yaw[f] - yaw[f - 1]) / (2 * Math.PI)) * 2 * Math.PI
    sums[f + 1] = sums[f] + yaw[f] + offset
  }
  return Float64Array.from({ length: frames }, (_, f) => {
    const from = Math.max(0, f - half)
    const to = Math.min(frames, f + half + 1)
    return (sums[to] - sums[from]) / (to - from)
  })
}
