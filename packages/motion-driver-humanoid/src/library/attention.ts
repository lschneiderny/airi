/** A gaze direction in her heading frame, radians: yaw toward her left, pitch down. */
export interface GazeAngles {
  yaw: number
  pitch: number
}

export interface AttentionLimits {
  /** How far the eyes turn in the head, radians. */
  eyeYaw: number
  eyePitch: number
  /** How far the head and neck together turn from the trunk, radians. */
  headYaw: number
  headPitch: number
}

const DEG = Math.PI / 180

/** Limits at rest; walking narrows the head so the trunk keeps facing her way. */
export const REST_ATTENTION: AttentionLimits = { eyeYaw: 25 * DEG, eyePitch: 15 * DEG, headYaw: 62 * DEG, headPitch: 25 * DEG }
export const TRAVEL_ATTENTION: AttentionLimits = { eyeYaw: 25 * DEG, eyePitch: 15 * DEG, headYaw: 50 * DEG, headPitch: 15 * DEG }

/** Seconds the eyes take to cover about two thirds of a jump: a saccade lands within about a tenth of a second. */
const EYE_TAU = 0.035
/** The head's spring, radians a second: it settles in about half a second and never overshoots. */
const HEAD_OMEGA = 9
/** The longest interval advanced at once, seconds: the head's spring diverges on steps longer than about 90 ms. */
const HEAD_MAX_STEP = 1 / 20
/** The most time one step simulates, seconds: by then the head is within 0.01 degrees of its turn to a fixed goal, and the eyes settled before it. */
const HEAD_SETTLE = 2
/** Small shifts stay with the eyes; the head takes what lies beyond this much. */
const EYE_ONLY = 7 * DEG

function clamp(value: number, limit: number): number {
  return Math.max(-limit, Math.min(limit, value))
}

/** Beyond `zone` either way, how much is left; inside it, nothing. */
function beyond(value: number, zone: number): number {
  return Math.sign(value) * Math.max(0, Math.abs(value) - zone)
}

/**
 * Ordinary attention: the eyes jump to what she attends to, the head follows what the eyes found with a critically
 * damped spring, and the eyes give back what the head takes, so the gaze stays on the target. A goal of `null` looks
 * ahead. Advanced by explicit seconds, so equal inputs give equal angles.
 */
export function createAttention() {
  const eyes: GazeAngles = { yaw: 0, pitch: 0 }
  const head: GazeAngles = { yaw: 0, pitch: 0 }
  const speed: GazeAngles = { yaw: 0, pitch: 0 }

  function advance(dt: number, goal: GazeAngles | null, limits: AttentionLimits): void {
    const want = goal ?? { yaw: 0, pitch: 0 }
    const reach = { yaw: clamp(want.yaw, limits.headYaw + limits.eyeYaw), pitch: clamp(want.pitch, limits.headPitch + limits.eyePitch) }
    const follow = 1 - Math.exp(-dt / EYE_TAU)
    eyes.yaw += (clamp(reach.yaw - head.yaw, limits.eyeYaw) - eyes.yaw) * follow
    eyes.pitch += (clamp(reach.pitch - head.pitch, limits.eyePitch) - eyes.pitch) * follow
    // The head chases where the eyes look now, so it starts after them. Once the eyes are most of the way to a goal
    // beyond their reach, the head aims at the goal itself rather than crawling just behind them.
    const gaze = { yaw: head.yaw + eyes.yaw, pitch: head.pitch + eyes.pitch }
    for (const axis of ['yaw', 'pitch'] as const) {
      const limit = axis === 'yaw' ? limits.headYaw : limits.headPitch
      const eyeLimit = axis === 'yaw' ? limits.eyeYaw : limits.eyePitch
      const aim = Math.abs(reach[axis] - head[axis]) > eyeLimit && Math.abs(eyes[axis]) >= eyeLimit * 0.75 ? reach[axis] : gaze[axis]
      const target = clamp(beyond(aim, EYE_ONLY), limit)
      speed[axis] += (HEAD_OMEGA * HEAD_OMEGA * (target - head[axis]) - 2 * HEAD_OMEGA * speed[axis]) * dt
      head[axis] += speed[axis] * dt
    }
    // The eyes hold the gaze while the head turns under them.
    eyes.yaw = clamp(gaze.yaw - head.yaw, limits.eyeYaw)
    eyes.pitch = clamp(gaze.pitch - head.pitch, limits.eyePitch)
  }

  /** Plays a long frame as equal short intervals toward the same goal, at most `HEAD_SETTLE` seconds of it, so it ends where that much time in short frames would. */
  function step(dt: number, goal: GazeAngles | null, limits: AttentionLimits): { eyes: GazeAngles, head: GazeAngles } {
    const seconds = Math.min(dt, HEAD_SETTLE)
    const intervals = Math.max(1, Math.ceil(seconds / HEAD_MAX_STEP))
    for (let i = 0; i < intervals; i++)
      advance(seconds / intervals, goal, limits)
    return { eyes: { ...eyes }, head: { ...head } }
  }

  /**
   * Starts the head again from the `share` of its turn that her pose shows, as when an act that held the head lets go:
   * the spring then carries it to the goal from there. The eyes keep where they are in the head.
   */
  function resumeHead(share: number): void {
    for (const axis of ['yaw', 'pitch'] as const) {
      head[axis] *= share
      speed[axis] *= share
    }
  }

  return { step, resumeHead }
}
