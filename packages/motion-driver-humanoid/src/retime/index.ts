/**
 * Trusted timing a motion source supplies before playback, in seconds from the playback start.
 *
 * `points` are speech cues and beats; `intervals` are closed contact intervals such as foot plants. `audio` says how the
 * audio those points come from starts: `none` for motion with no audio dependency, `common-start` only when audio and
 * motion are guaranteed to start together before the director accepts the action, and `independent` for audio that runs
 * on its own schedule. Independent audio keeps the original timing, because settling or speech can delay the clip while
 * the audio advances.
 */
export interface MotionTiming {
  audio: 'none' | 'common-start' | 'independent'
  points: readonly number[]
  intervals: readonly (readonly [number, number])[]
}

export interface RetimeRequest {
  /** The source clip's length in seconds. */
  sourceSeconds: number
  /** Trusted timing, or null when the timing is unknown: an unmarked import or a cue without a reliable schedule. */
  timing: MotionTiming | null
  /** Where the free tail after the last protected time ends, in playback seconds. Defaults to `sourceSeconds`; never shorter. */
  endSeconds?: number
  /**
   * Relative playback time for stretches of source time: a source moment inside a span takes `weight` times the
   * playback time of a moment outside every span, so a weight above 1 plays it slower and below 1 faster. Spans only
   * redistribute time inside a free gap, whose ends stay fixed. Weights must be finite and positive.
   */
  pace?: readonly PaceSpan[]
}

/** A half-open stretch `[start, end)` of source seconds and its relative playback time. */
export interface PaceSpan {
  start: number
  end: number
  weight: number
}

/**
 * A monotonic, piecewise-linear map from playback seconds to source seconds. Knots are strictly increasing in both
 * coordinates and both start at 0. The last playback knot is the effective duration.
 */
export interface TimeMap {
  readonly playback: readonly number[]
  readonly source: readonly number[]
}

export function identityTimeMap(sourceSeconds: number): TimeMap {
  return { playback: [0, sourceSeconds], source: [0, sourceSeconds] }
}

export function timeMapDuration(map: TimeMap): number {
  return map.playback[map.playback.length - 1]
}

export function isIdentityTimeMap(map: TimeMap): boolean {
  return map.playback.every((value, index) => value === map.source[index])
}

/** The source time shown at `playbackSeconds`, clamped to the clip. */
export function sourceAt(map: TimeMap, playbackSeconds: number): number {
  const { playback, source } = map
  if (playbackSeconds <= 0)
    return 0
  const last = playback.length - 1
  if (playbackSeconds >= playback[last])
    return source[last]
  let low = 0
  let high = last
  while (high - low > 1) {
    const middle = (low + high) >> 1
    if (playback[middle] <= playbackSeconds)
      low = middle
    else
      high = middle
  }
  const fraction = (playbackSeconds - playback[low]) / (playback[high] - playback[low])
  return source[low] + fraction * (source[high] - source[low])
}

/** Sorted protected spans; a point is a span of zero length. Overlapping or touching spans merge. */
function protectedSpans(timing: MotionTiming, sourceSeconds: number): [number, number][] {
  const spans: [number, number][] = []
  const inside = (value: number) => Number.isFinite(value) && value >= 0 && value <= sourceSeconds
  for (const point of timing.points) {
    if (!inside(point))
      throw new RangeError(`protected time ${point} lies outside the clip [0, ${sourceSeconds}]`)
    spans.push([point, point])
  }
  for (const [start, end] of timing.intervals) {
    if (!inside(start) || !inside(end) || end < start)
      throw new RangeError(`protected interval [${start}, ${end}] is not a closed interval inside the clip [0, ${sourceSeconds}]`)
    spans.push([start, end])
  }
  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const merged: [number, number][] = []
  for (const span of spans) {
    const previous = merged[merged.length - 1]
    if (previous && span[0] <= previous[1])
      previous[1] = Math.max(previous[1], span[1])
    else
      merged.push([span[0], span[1]])
  }
  return merged
}

/**
 * Plans the time map for one playback before the director accepts it.
 *
 * Unknown timing and independent audio keep the original timing. Otherwise every protected point and every moment
 * inside a protected interval plays at its original time. Time inside each free gap is redistributed by `pace` while
 * both gap ends stay fixed, and the free tail after the last protected time stretches to `endSeconds`.
 */
export function planRetime(request: RetimeRequest): TimeMap {
  const { sourceSeconds, timing } = request
  if (!Number.isFinite(sourceSeconds) || sourceSeconds <= 0)
    throw new RangeError(`clip length ${sourceSeconds} must be positive`)
  const endSeconds = request.endSeconds ?? sourceSeconds
  if (!Number.isFinite(endSeconds) || endSeconds < sourceSeconds)
    throw new RangeError(`end ${endSeconds} may stretch the clip but not shorten it below ${sourceSeconds}`)
  for (const span of request.pace ?? []) {
    if (!Number.isFinite(span.start) || !Number.isFinite(span.end) || span.end < span.start || !Number.isFinite(span.weight) || span.weight <= 0)
      throw new RangeError(`pace span [${span.start}, ${span.end}) needs ordered finite ends and a finite positive weight, got ${span.weight}`)
  }
  if (timing === null || timing.audio === 'independent')
    return identityTimeMap(sourceSeconds)

  const spans = protectedSpans(timing, sourceSeconds)
  const playback: number[] = [0]
  const source: number[] = [0]
  const knot = (playbackSeconds: number, sourceSeconds: number) => {
    if (sourceSeconds <= source[source.length - 1])
      return
    if (!Number.isFinite(playbackSeconds) || playbackSeconds <= playback[playback.length - 1])
      throw new RangeError('pace weights must produce finite, strictly increasing playback times')
    playback.push(playbackSeconds)
    source.push(sourceSeconds)
  }
  // Fills the free gap from source `from` to `to`, ending at playback `playbackEnd`; the gap starts at the last knot.
  const fillGap = (from: number, to: number, playbackEnd: number) => {
    if (to <= from)
      return
    const start = playback[playback.length - 1]
    const playbackLength = playbackEnd - start
    if (!request.pace || request.pace.length === 0) {
      knot(playbackEnd, to)
      return
    }
    // Split the gap at every pace span edge inside it, so each piece has one weight however narrow its span is.
    const pace = request.pace
    const edges = [from, ...pace.flatMap(span => [span.start, span.end]).filter(edge => edge > from && edge < to), to]
      .sort((a, b) => a - b)
      .filter((edge, index, sorted) => index === 0 || edge > sorted[index - 1])
    const shares = edges.slice(1).map((edge, index) => {
      const left = edges[index]
      return (edge - left) * (pace.find(span => left >= span.start && left < span.end)?.weight ?? 1)
    })
    const total = shares.reduce((sum, share) => sum + share, 0)
    let elapsed = 0
    shares.forEach((share, index) => {
      elapsed += share
      // The last knot lands exactly on the gap end, so the protected time after it stays exact.
      const last = index === shares.length - 1
      knot(last ? playbackEnd : start + playbackLength * (elapsed / total), edges[index + 1])
    })
  }

  let cursor = 0
  for (const [start, end] of spans) {
    fillGap(cursor, start, start)
    // Inside a protected interval playback time equals source time.
    knot(end, end)
    cursor = end
  }
  fillGap(cursor, sourceSeconds, endSeconds)
  return { playback, source }
}
