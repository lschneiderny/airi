import type { SecondaryChains, SecondarySource } from '../secondary/measure'
import type { MovementFault } from './faults'

import { FAST_SWING_DEG } from '../secondary/measure'
import { DEG, invertAffine, multiply, transform, turnBetween } from './matrix'

/** The parts the movement report splits: hair hangs from the head bone or below it, cloth from anywhere else. */
export const MOVEMENT_PARTS = ['hair', 'cloth'] as const
export type MovementPart = typeof MOVEMENT_PARTS[number]

/** A turn's first window: one second from the frame after the turn. */
export const FIRST_SECOND_FRAMES = 60
/** A turn's final window: the last two seconds of its hold. */
export const FINAL_FRAMES = 120
/**
 * A turn's settle level is this share of the largest anchor-relative peak in its hold, as a 2 % settling time reads a
 * step response. A held skeleton comes to rest only in the limit, so a level relative to the response is the one that
 * applies to every rig. A reading for review, not a limit.
 */
export const SETTLE_SHARE = 0.02
/**
 * A tip is still when it moves less than this against its anchor, bind heights per second, and its anchor moving is
 * faster than `ANCHOR_MOVING`. Both sit far under any motion a solver gives and far over float noise, so only a bone
 * that does not respond at all reads as frozen. Readings for review, not limits.
 */
export const FROZEN_SPEED = 1e-4
/** An anchor moves when its origin moves faster than this, bind heights per second, or it turns faster than `ANCHOR_TURNING` degrees per second. */
export const ANCHOR_MOVING = 1e-3
export const ANCHOR_TURNING = 0.05
/** A frozen episode is reported from this many frames on. */
export const FROZEN_MIN_FRAMES = 30
/** How many episodes and bones a list keeps, worst first. */
export const LIST_LENGTH = 10

/** The vertices the measure skins: those whose heaviest bone is a simulated bone the rig reader swings. */
export interface MovementVertices {
  /** Bind positions, bind matrix applied, 3 per vertex. */
  readonly bind: Float64Array
  readonly skinIndex: Uint16Array
  /** Weights normalized to sum to 1, 4 per vertex. */
  readonly skinWeight: Float32Array
  /** Index into `MOVEMENT_PARTS`. */
  readonly part: Uint8Array
  /** The vertex's heaviest bone, and that bone's anchor. */
  readonly bone: Int32Array
  readonly anchor: Int32Array
  /** 1 for a cloth vertex of the lower body, the vertices of the skirt width. */
  readonly skirt: Uint8Array
}

/** What the measure reads of a rig, once, before the run. */
export interface MovementSource {
  readonly bones: SecondarySource['bones']
  /** Each simulated bone's first body's bind transform, column-major, by bone; a tip is read at its body's centre. */
  readonly bodyRest: ReadonlyMap<number, ArrayLike<number>>
  readonly chains: SecondaryChains
  readonly vertices: MovementVertices
  /** The mesh's bind height, model units: every travel is divided by it. */
  readonly height: number
  /** The bone whose frame is the root's: the first bone without a parent. */
  readonly root: number
  /** The lower body bone the skirt width is read in, or null when the rig has none. */
  readonly hips: number | null
  /** The names of the bones whose limit readings the report must hold. */
  readonly tracked: readonly string[]
}

/** A one-frame turn of the held skeleton, by scored frame. */
export interface MovementTurn {
  readonly degrees: number
  readonly frame: number
}

/** A moment of a run: its scored frame and scored seconds. */
export interface MovementMoment {
  readonly frame: number
  readonly seconds: number
}

/** The fastest vertex of a part over some frames, with where it was in world space, for a textured replay. */
export interface MovementPeak extends MovementMoment {
  /** Bind heights per second. */
  readonly value: number
  /** The vertex's index into the measured vertices and its world position on that frame, model units. */
  readonly vertex: number
  readonly world: readonly [number, number, number]
}

/** Vertex travel of one part over some frames, bind heights per second. */
export interface MovementTravel {
  /** Relative to the anchor of each vertex's bone: what the chain does on its own. */
  readonly anchor: { readonly peak: MovementPeak | null, readonly p99: number }
  /** Relative to the root bone: the chain and the body above it. */
  readonly root: { readonly peak: number, readonly p99: number }
  /** In world space: what a camera sees. */
  readonly world: { readonly peak: number, readonly p99: number }
}

/** The largest swing of one bone against its parent between two frames. */
export interface MovementSwing extends MovementMoment {
  readonly degrees: number
  readonly bone: string | null
}

export interface MovementWindowPart {
  /** Null when no measured vertex belongs to the part: its bones still swing, but no mesh shows it. */
  readonly travel: MovementTravel | null
  readonly swing: MovementSwing
}

/** A window of frames, `[from, to)` in scored frames, read per part. */
export interface MovementWindow {
  readonly from: number
  readonly to: number
  readonly parts: Record<MovementPart, MovementWindowPart | null>
}

/** How one one-frame turn of the held skeleton went, per part. */
export interface MovementTurnReading {
  readonly degrees: number
  readonly frame: number
  readonly seconds: number
  /** The step into the turn's frame alone. */
  readonly turnFrame: MovementWindow
  /** The second after the turn's frame. */
  readonly firstSecond: MovementWindow
  /** The last two seconds of the hold. */
  readonly final: MovementWindow
  /**
   * Per part: `level` is `SETTLE_SHARE` of the largest anchor-relative peak in the hold, and `seconds` the time from the
   * turn's frame until the peak stays at or under it for the rest of the hold; null when it never does.
   */
  readonly settle: Record<MovementPart, { readonly level: number, readonly seconds: number | null } | null>
}

/** A run of frames in which one bone or tip did something, with its worst frame. */
export interface MovementEpisode {
  readonly bone: string
  readonly part: MovementPart
  readonly from: MovementMoment
  /** The last frame of the episode, inclusive. */
  readonly to: MovementMoment
  readonly frames: number
  /** The worst frame and its value: degrees for a fast swing, the anchor's speed for a frozen tip. */
  readonly peak: MovementMoment & { readonly value: number }
}

/** How the chain tips trail and swing back over the whole run, per part. */
export interface MovementFollow {
  readonly tips: number
  /** How far a tip sits from its drawn place against its anchor, bind heights, over every tip and frame. */
  readonly lag: { readonly median: number, readonly p95: number, readonly max: number, readonly at: MovementMoment & { readonly bone: string } }
  /**
   * Swing-backs: a tip reverses when its step against its anchor points against its last step that moved. `perSecond`
   * counts reversals per tip and second; an excursion is the distance between two reversals, bind heights.
   */
  readonly rebound: { readonly perSecond: number, readonly excursion: { readonly median: number, readonly p95: number, readonly max: number } }
  /**
   * Episodes of `FROZEN_MIN_FRAMES` or more in which a tip stood still against its anchor while the anchor moved, longest
   * first. Tips of chains the author locked to their anchor are left out: they stand still by design.
   */
  readonly frozen: { readonly episodes: number, readonly frames: number, readonly longest: readonly MovementEpisode[] }
  /** The tips of chains whose every hang joint allows no turn, which `frozen` leaves out, by bone name. */
  readonly locked: readonly string[]
}

/** Swings of single bones against their parent faster than `FAST_SWING_DEG` between two frames. */
export interface MovementFlips {
  readonly episodes: number
  readonly frames: number
  /** The episodes with the largest swing, worst first. */
  readonly worst: readonly MovementEpisode[]
}

/** The width of the skirt in the lower body's frame, as a share of its width at the bind pose. */
export interface MovementSkirt {
  readonly vertices: number
  readonly bindWidth: number
  readonly median: number
  readonly p5: number
  readonly min: MovementMoment & { readonly share: number }
  readonly max: MovementMoment & { readonly share: number }
}

/** One limited bone's turn past its hang joint's limit over the run, degrees. */
export interface MovementBoneLimit {
  readonly bone: string
  readonly part: MovementPart
  readonly limit: number
  /** Over every scored frame, a frame within the limit counting 0. */
  readonly median: number
  readonly max: MovementMoment & { readonly degrees: number }
  /** The longest run of frames past the limit; null when the bone never passed it. */
  readonly longest: { readonly from: MovementMoment, readonly to: MovementMoment, readonly frames: number } | null
  /** Its largest swing against its parent between two frames. */
  readonly swing: MovementMoment & { readonly degrees: number }
}

/**
 * What the report found of one injected fault: every fast swing of a bone at or under the faulted bone that touches the
 * flip's frame and the frame after it, or every frozen episode of a tip at or under it that overlaps the freeze, kept
 * apart from the worst-first lists so a fault the rig already has cannot hide it.
 */
export interface MovementFaultReading {
  readonly fault: MovementFault
  readonly flips: readonly MovementEpisode[]
  readonly frozen: readonly MovementEpisode[]
}

/** `movement`: how hair and cloth moved in a run, per part, from the deformed mesh and the simulated bones. */
export interface Motion3dMovement {
  readonly frames: number
  readonly vertices: Record<MovementPart, number>
  readonly bones: Record<MovementPart, number>
  readonly height: number
  /** The whole run, per part. */
  readonly run: MovementWindow
  readonly turns: readonly MovementTurnReading[]
  readonly follow: Record<MovementPart, MovementFollow | null>
  readonly flips: Record<MovementPart, MovementFlips>
  readonly skirt: MovementSkirt | null
  /**
   * Limit readings of the bones `tracked` names and of the bones with the largest turn past their limit and the largest
   * swing; `missing` lists each tracked name that is no limited bone of the rig.
   */
  readonly limits: { readonly bones: number, readonly readings: readonly MovementBoneLimit[], readonly missing: readonly { readonly bone: string, readonly reason: 'no-bone' | 'not-limited' }[] }
  /** One reading per fault the run injected into the measure's copy of the pose, in order. */
  readonly faults: readonly MovementFaultReading[]
}

/**
 * The chain tips the measure reads: the lowest swung bone of each chain that is the heaviest bone of a measured vertex,
 * with an anchor and a body to read it at. A helper such as a weight bone, which no vertex follows, shows nothing
 * however it moves.
 */
export function chainTips(source: Pick<MovementSource, 'bones' | 'bodyRest' | 'chains' | 'vertices'>): number[] {
  const { bones, chains } = source
  const carries = new Set(source.vertices.bone)
  const above = new Set<number>()
  for (const bone of carries) {
    for (let at = bones[bone].parent; at >= 0 && !above.has(at); at = bones[at].parent)
      above.add(at)
  }
  return [...carries].filter(bone => chains.swung[bone] && !above.has(bone) && chains.anchor[bone] >= 0 && source.bodyRest.has(bone)).sort((a, b) => a - b)
}

const IDENTITY = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
const SPACES = 3

/** The nearest-rank quantile of a sorted array, as the clearance measure reads one. */
function rank(sorted: ArrayLike<number>, at: number): number {
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * at))] : 0
}

function sortedCopy(values: ArrayLike<number>, length = values.length): Float64Array {
  return Float64Array.from({ length }, (_, i) => values[i]).sort()
}

/** A growable list of numbers. */
class Numbers {
  private data = new Float64Array(1024)
  length = 0
  push(value: number): void {
    if (this.length === this.data.length) {
      const grown = new Float64Array(this.data.length * 2)
      grown.set(this.data)
      this.data = grown
    }
    this.data[this.length++] = value
  }

  sorted(): Float64Array {
    return this.data.slice(0, this.length).sort()
  }
}

/** Runs of consecutive frames for which a test holds, each kept with its worst frame. */
class Episodes {
  readonly done: { from: number, to: number, peakFrame: number, peak: number }[] = []
  private open: { from: number, to: number, peakFrame: number, peak: number } | null = null

  /** `frame` must grow by one per call while the episode stays open. */
  step(frame: number, inside: boolean, value: number): void {
    if (inside) {
      if (this.open && this.open.to === frame - 1) {
        this.open.to = frame
        if (value > this.open.peak) {
          this.open.peak = value
          this.open.peakFrame = frame
        }
        return
      }
      this.close()
      this.open = { from: frame, to: frame, peakFrame: frame, peak: value }
      return
    }
    this.close()
  }

  close(): void {
    if (this.open)
      this.done.push(this.open)
    this.open = null
  }
}

interface Tip {
  readonly bone: number
  readonly part: number
  readonly anchor: number
  /** The tip's point in its anchor's bind frame: its body's centre at the bind pose. */
  readonly rest: readonly [number, number, number]
  readonly frozen: Episodes
  /** The tip's last position against its anchor, its last step that moved, and its place at its last reversal. */
  readonly last: Float64Array
  readonly step: Float64Array
  readonly turnedAt: Float64Array
  hasLast: boolean
  hasStep: boolean
  hasTurn: boolean
}

interface LimitTrack {
  readonly bone: number
  readonly parent: number
  readonly limit: number
  readonly part: number
  readonly excess: Numbers
  readonly over: Episodes
  max: number
  maxFrame: number
  swing: number
  swingFrame: number
}

/**
 * One measured frame's readings, for a replay that compares frames across display rates. `travel` and `swing` are the
 * step into the frame, so they read 0 on a frame without one before it.
 */
export interface MovementFrameReading {
  /** Per part: the largest vertex speed against the vertex's anchor, bind heights per second; null for a part without measured vertices. */
  readonly travel: Readonly<Record<MovementPart, number | null>>
  /** Per part: the largest single-bone swing against its parent, degrees. */
  readonly swing: Readonly<Record<MovementPart, number>>
  /** Per part: how far the chain tips sit from their drawn place against their anchors, bind heights; null without a tip. */
  readonly lag: Readonly<Record<MovementPart, { readonly mean: number, readonly max: number } | null>>
  /** The skirt's width as a share of its bind width; null without a skirt. */
  readonly skirtWidth: number | null
}

/**
 * Measures how hair and cloth move over a run, from the posed skeleton alone: vertex travel relative to each chain's
 * anchor, to the root bone and in world space; single-bone swings and flips; how chain tips trail, swing back or stand
 * frozen; the skirt's width; and each limited bone's turn past its limit. It reads one pose per frame and writes nothing
 * back, so the run it measures is the run without it.
 */
export class MovementMeasure {
  private readonly vertexCount: number
  /** Per vertex: its position in world space, against its anchor and against the root, this frame and the last. */
  private now: Float64Array
  private before: Float64Array
  private hasBefore = false
  /** Inverses of the bones the measure reads frames in, 16 each by bone. */
  private readonly inverses: Float64Array
  private readonly frameBones: readonly number[]
  /** Per part and space: the peak and the 99th percentile of this frame's speeds, by scored frame. */
  private readonly peak: Float32Array[]
  private readonly p99: Float32Array[]
  /** Per part: the vertex of the anchor peak on each frame, and its world position. */
  private readonly peakVertex: Int32Array[]
  private readonly peakWorld: Float32Array[]
  /** Per part: the largest single-bone swing on each frame and its bone. */
  private readonly swing: Float32Array[]
  private readonly swingBone: Int32Array[]
  private readonly scratch: Float64Array
  private readonly swung: readonly number[]
  private readonly flips: Episodes[]
  private readonly swingPart: Uint8Array
  /** Per swung bone: its first body's Y axis, which authors lay along the bone, turned by its rotation against its parent, this frame and the last. */
  private axes: Float64Array
  private axesBefore: Float64Array
  private readonly restAxes: Float64Array
  private hasAxes = false
  /** Per swung bone: its swing against its parent since the last frame, degrees; 0 on the first frame. */
  private readonly swingNow: Float64Array
  private readonly swungIndex: ReadonlyMap<number, number>
  private readonly parentInverse = new Float64Array(16)
  private readonly relative = new Float64Array(16)
  private readonly tips: Tip[]
  private readonly lag: Numbers[]
  /** Per part, this frame's tip lag: sum, count and largest. */
  private readonly frameLag = MOVEMENT_PARTS.map(() => ({ sum: 0, count: 0, max: 0 }))
  /** The interval into the frame being sampled, seconds: `dt` unless `sample` names another. */
  private interval: number
  private readonly lagMax: { value: number, frame: number, bone: number }[]
  private readonly excursions: Numbers[]
  private readonly reversals: number[]
  private readonly anchorBefore: Float64Array
  private readonly skirt: { vertices: number[], bindWidth: number, widths: Float32Array } | null
  private readonly limits: LimitTrack[]
  private frames = 0
  private lastFrame = -1

  constructor(private readonly source: MovementSource, private readonly scoredFrames: number, private readonly dt: number, private readonly turns: readonly MovementTurn[] = [], private readonly faults: readonly MovementFault[] = []) {
    const { vertices, chains, bones } = source
    this.interval = dt
    this.vertexCount = vertices.part.length
    this.now = new Float64Array(this.vertexCount * 3 * SPACES)
    this.before = new Float64Array(this.vertexCount * 3 * SPACES)
    turns.forEach((turn, i) => {
      const next = i + 1 < turns.length ? turns[i + 1].frame : scoredFrames
      if (turn.frame < 1 || next - turn.frame <= FINAL_FRAMES)
        throw new RangeError(`the turn at scored frame ${turn.frame} needs a scored frame before it and more than ${FINAL_FRAMES} before the next turn or the end`)
    })
    const anchors = new Set<number>(vertices.anchor)
    const tipBones = chainTips(source)
    tipBones.forEach(bone => anchors.add(chains.anchor[bone]))
    this.frameBones = [...new Set([...anchors, source.root, ...source.hips === null ? [] : [source.hips]])].filter(bone => bone >= 0).sort((a, b) => a - b)
    this.inverses = new Float64Array(bones.length * 16)
    const series = () => MOVEMENT_PARTS.flatMap(() => Array.from({ length: SPACES }, () => new Float32Array(scoredFrames)))
    this.peak = series()
    this.p99 = series()
    this.peakVertex = MOVEMENT_PARTS.map(() => new Int32Array(scoredFrames).fill(-1))
    this.peakWorld = MOVEMENT_PARTS.map(() => new Float32Array(scoredFrames * 3))
    this.swing = MOVEMENT_PARTS.map(() => new Float32Array(scoredFrames))
    this.swingBone = MOVEMENT_PARTS.map(() => new Int32Array(scoredFrames).fill(-1))
    this.scratch = new Float64Array(this.vertexCount)
    this.swung = [...chains.firstOf.keys()].filter(bone => chains.swung[bone]).sort((a, b) => a - b)
    this.swingPart = Uint8Array.from(this.swung, bone => chains.headHung[bone] ? 0 : 1)
    this.flips = this.swung.map(() => new Episodes())
    this.axes = new Float64Array(this.swung.length * 3)
    this.axesBefore = new Float64Array(this.swung.length * 3)
    this.restAxes = Float64Array.from(this.swung.flatMap((bone) => {
      const rest = source.bodyRest.get(bone)
      return rest ? [rest[4], rest[5], rest[6]] : [0, 1, 0]
    }))
    this.swingNow = new Float64Array(this.swung.length)
    this.swungIndex = new Map(this.swung.map((bone, i) => [bone, i]))

    this.tips = tipBones.flatMap((bone) => {
      const anchor = chains.anchor[bone]
      const rest = source.bodyRest.get(bone)
      if (anchor < 0 || !rest)
        return []
      // At the bind pose every skinning matrix is the identity, so a point's place against its anchor is its bind place.
      return [{
        bone,
        part: chains.headHung[bone] ? 0 : 1,
        anchor,
        rest: [rest[12], rest[13], rest[14]] as const,
        frozen: new Episodes(),
        last: new Float64Array(3),
        step: new Float64Array(3),
        turnedAt: new Float64Array(3),
        hasLast: false,
        hasStep: false,
        hasTurn: false,
      }]
    })
    this.lag = MOVEMENT_PARTS.map(() => new Numbers())
    this.lagMax = MOVEMENT_PARTS.map(() => ({ value: -1, frame: -1, bone: -1 }))
    this.excursions = MOVEMENT_PARTS.map(() => new Numbers())
    this.reversals = MOVEMENT_PARTS.map(() => 0)
    this.anchorBefore = new Float64Array(bones.length * 16)

    const skirtVertices = [...vertices.skirt.keys()].filter(v => vertices.skirt[v])
    if (source.hips !== null && skirtVertices.length) {
      let min = Number.POSITIVE_INFINITY
      let max = Number.NEGATIVE_INFINITY
      for (const v of skirtVertices) {
        min = Math.min(min, vertices.bind[v * 3])
        max = Math.max(max, vertices.bind[v * 3])
      }
      this.skirt = { vertices: skirtVertices, bindWidth: max - min, widths: new Float32Array(scoredFrames) }
    }
    else {
      this.skirt = null
    }

    this.limits = chains.limited.map(entry => ({
      bone: entry.bone,
      parent: entry.parent,
      limit: entry.limit * DEG,
      part: chains.headHung[entry.bone] ? 0 : 1,
      excess: new Numbers(),
      over: new Episodes(),
      max: 0,
      maxFrame: -1,
      swing: 0,
      swingFrame: -1,
    }))
  }

  /**
   * Takes the pose before the first scored frame, the last warm-up frame, without scoring it: the step into scored
   * frame 0 then counts like every other. Without it, frame 0 has no step.
   */
  prime(skin: Float64Array): void {
    if (this.lastFrame >= 0)
      throw new RangeError('the measure takes the frame before the scored frames only before it scores any')
    this.priming = true
    for (const bone of this.frameBones)
      invertAffine(skin, bone * 16, this.inverses, bone * 16)
    this.sampleVertices(-1, skin)
    this.sampleSwings(-1, skin)
    this.sampleTips(-1, skin)
    this.anchorBefore.set(skin.subarray(0, this.anchorBefore.length))
    this.priming = false
    this.primed = true
  }

  private priming = false
  private primed = false

  /**
   * Measures one posed frame: `frame` is the scored frame, which grows by one per call; `skin` holds each bone's skinning
   * matrix. `interval` is the time since the frame before, `dt` unless a replay's frame came late.
   */
  sample(frame: number, skin: Float64Array, interval = this.dt): void {
    if (frame !== this.lastFrame + 1 || frame >= this.scoredFrames)
      throw new RangeError(`scored frame ${frame} after ${this.lastFrame} in a run of ${this.scoredFrames}`)
    if (!(interval > 0))
      throw new RangeError(`scored frame ${frame} needs a positive interval, not ${interval}`)
    this.interval = interval
    this.lastFrame = frame
    this.frames++
    for (const bone of this.frameBones)
      invertAffine(skin, bone * 16, this.inverses, bone * 16)
    this.sampleVertices(frame, skin)
    this.sampleSwings(frame, skin)
    this.sampleTips(frame, skin)
    this.sampleSkirt(frame)
    this.sampleLimits(frame, skin)
    this.anchorBefore.set(skin.subarray(0, this.anchorBefore.length))
  }

  private sampleVertices(frame: number, skin: Float64Array): void {
    const { bind, skinIndex, skinWeight, part, anchor } = this.source.vertices
    const { now, before, inverses, scratch } = this
    const root = this.source.root * 16
    const n = this.vertexCount
    for (let v = 0; v < n; v++) {
      const x = bind[v * 3]
      const y = bind[v * 3 + 1]
      const z = bind[v * 3 + 2]
      let wx = 0
      let wy = 0
      let wz = 0
      for (let k = 0; k < 4; k++) {
        const w = skinWeight[v * 4 + k]
        if (w === 0)
          continue
        const o = skinIndex[v * 4 + k] * 16
        wx += w * (skin[o] * x + skin[o + 4] * y + skin[o + 8] * z + skin[o + 12])
        wy += w * (skin[o + 1] * x + skin[o + 5] * y + skin[o + 9] * z + skin[o + 13])
        wz += w * (skin[o + 2] * x + skin[o + 6] * y + skin[o + 10] * z + skin[o + 14])
      }
      const p = v * 3 * SPACES
      now[p] = wx
      now[p + 1] = wy
      now[p + 2] = wz
      transform(inverses, anchor[v] * 16, wx, wy, wz, now, p + 3)
      transform(inverses, root, wx, wy, wz, now, p + 6)
    }
    if (this.hasBefore && !this.priming) {
      const scale = 1 / (this.source.height * this.interval)
      for (let partIndex = 0; partIndex < MOVEMENT_PARTS.length; partIndex++) {
        for (let space = 0; space < SPACES; space++) {
          let count = 0
          let peak = 0
          let peakVertex = -1
          for (let v = 0; v < n; v++) {
            if (part[v] !== partIndex)
              continue
            const p = v * 3 * SPACES + space * 3
            const speed = Math.hypot(now[p] - before[p], now[p + 1] - before[p + 1], now[p + 2] - before[p + 2]) * scale
            scratch[count++] = speed
            if (speed > peak) {
              peak = speed
              peakVertex = v
            }
          }
          const s = partIndex * SPACES + space
          this.peak[s][frame] = peak
          this.p99[s][frame] = count ? rank(scratch.subarray(0, count).sort(), 0.99) : 0
          // Space 1 is the anchor's: its peak vertex is the one a replay looks at.
          if (space === 1 && peakVertex >= 0) {
            this.peakVertex[partIndex][frame] = peakVertex
            this.peakWorld[partIndex].set(now.subarray(peakVertex * 3 * SPACES, peakVertex * 3 * SPACES + 3), frame * 3)
          }
        }
      }
    }
    this.now = before
    this.before = now
    this.hasBefore = true
  }

  /**
   * Each swung bone's swing against its parent since the last frame: the turn of its first body's Y axis by the bone's
   * rotation against its parent, as `swingStep` reads it, so a twist about the bone does not count.
   */
  private sampleSwings(frame: number, skin: Float64Array): void {
    const { bones } = this.source
    const { axes, axesBefore, parentInverse, relative, restAxes } = this
    this.swung.forEach((bone, i) => {
      const parent = bones[bone].parent
      if (parent < 0) {
        relative.set(skin.subarray(bone * 16, bone * 16 + 16))
      }
      else {
        invertAffine(skin, parent * 16, parentInverse, 0)
        multiply(parentInverse, 0, skin, bone * 16, relative, 0)
      }
      const o = i * 3
      for (let row = 0; row < 3; row++)
        axes[o + row] = relative[row] * restAxes[o] + relative[4 + row] * restAxes[o + 1] + relative[8 + row] * restAxes[o + 2]
      if (!this.hasAxes || this.priming)
        return
      const dot = axes[o] * axesBefore[o] + axes[o + 1] * axesBefore[o + 1] + axes[o + 2] * axesBefore[o + 2]
      const lengths = Math.hypot(axes[o], axes[o + 1], axes[o + 2]) * Math.hypot(axesBefore[o], axesBefore[o + 1], axesBefore[o + 2])
      const degrees = lengths === 0 ? 0 : Math.acos(Math.max(-1, Math.min(1, dot / lengths))) * DEG
      this.swingNow[i] = degrees
      const part = this.swingPart[i]
      if (degrees > this.swing[part][frame]) {
        this.swing[part][frame] = degrees
        this.swingBone[part][frame] = bone
      }
      this.flips[i].step(frame, degrees > FAST_SWING_DEG, degrees)
    })
    this.axesBefore = axes
    this.axes = axesBefore
    this.hasAxes = true
  }

  private sampleTips(frame: number, skin: Float64Array): void {
    const { inverses, anchorBefore } = this
    const point = new Float64Array(6)
    const joint = new Float64Array(6)
    const scale = 1 / this.source.height
    for (const lag of this.frameLag) {
      lag.sum = 0
      lag.count = 0
      lag.max = 0
    }
    for (const tip of this.tips) {
      const rest = this.source.bodyRest.get(tip.bone)!
      transform(skin, tip.bone * 16, rest[12], rest[13], rest[14], point, 0)
      transform(inverses, tip.anchor * 16, point[0], point[1], point[2], point, 3)
      if (this.priming) {
        tip.last.set(point.subarray(3, 6))
        tip.hasLast = true
        continue
      }
      const lag = Math.hypot(point[3] - tip.rest[0], point[4] - tip.rest[1], point[5] - tip.rest[2]) * scale
      this.lag[tip.part].push(lag)
      const now = this.frameLag[tip.part]
      now.sum += lag
      now.count++
      now.max = Math.max(now.max, lag)
      const max = this.lagMax[tip.part]
      if (lag > max.value) {
        max.value = lag
        max.frame = frame
        max.bone = tip.bone
      }
      if (tip.hasLast) {
        const dx = point[3] - tip.last[0]
        const dy = point[4] - tip.last[1]
        const dz = point[5] - tip.last[2]
        const speed = Math.hypot(dx, dy, dz) * scale / this.interval
        // The anchor's joint where this frame's and the last frame's skinning matrices carry its bind position.
        const a = tip.anchor * 16
        const [jx, jy, jz] = this.source.bones[tip.anchor].position
        transform(skin, a, jx, jy, jz, joint, 0)
        transform(anchorBefore, a, jx, jy, jz, joint, 3)
        const anchorSpeed = Math.hypot(joint[0] - joint[3], joint[1] - joint[4], joint[2] - joint[5]) * scale / this.interval
        const anchorTurn = turnBetween(anchorBefore, a, skin, a) / this.interval
        const moving = anchorSpeed > ANCHOR_MOVING || anchorTurn > ANCHOR_TURNING
        tip.frozen.step(frame, moving && speed < FROZEN_SPEED, Math.max(anchorSpeed, anchorTurn))
        if (speed >= FROZEN_SPEED) {
          if (tip.hasStep && dx * tip.step[0] + dy * tip.step[1] + dz * tip.step[2] < 0) {
            this.reversals[tip.part]++
            if (tip.hasTurn)
              this.excursions[tip.part].push(Math.hypot(tip.last[0] - tip.turnedAt[0], tip.last[1] - tip.turnedAt[1], tip.last[2] - tip.turnedAt[2]) * scale)
            tip.turnedAt.set(tip.last)
            tip.hasTurn = true
          }
          tip.step[0] = dx
          tip.step[1] = dy
          tip.step[2] = dz
          tip.hasStep = true
        }
      }
      tip.last.set(point.subarray(3, 6))
      tip.hasLast = true
    }
  }

  private sampleSkirt(frame: number): void {
    if (!this.skirt || this.source.hips === null)
      return
    const { inverses } = this
    // `before` holds this frame's positions once `sampleVertices` swapped the buffers.
    const positions = this.before
    const h = this.source.hips * 16
    let min = Number.POSITIVE_INFINITY
    let max = Number.NEGATIVE_INFINITY
    for (const v of this.skirt.vertices) {
      const p = v * 3 * SPACES
      const x = inverses[h] * positions[p] + inverses[h + 4] * positions[p + 1] + inverses[h + 8] * positions[p + 2] + inverses[h + 12]
      min = Math.min(min, x)
      max = Math.max(max, x)
    }
    this.skirt.widths[frame] = this.skirt.bindWidth > 0 ? (max - min) / this.skirt.bindWidth : 0
  }

  private sampleLimits(frame: number, skin: Float64Array): void {
    const { parentInverse, relative } = this
    for (const track of this.limits) {
      if (track.parent < 0) {
        relative.set(skin.subarray(track.bone * 16, track.bone * 16 + 16))
      }
      else {
        invertAffine(skin, track.parent * 16, parentInverse, 0)
        multiply(parentInverse, 0, skin, track.bone * 16, relative, 0)
      }
      // Against the bind pose, whose relative rotation is the identity: the whole turn of the bone against its parent.
      const excess = Math.max(0, turnBetween(IDENTITY, 0, relative, 0) - track.limit)
      track.excess.push(excess)
      track.over.step(frame, excess > 0, excess)
      if (excess > track.max) {
        track.max = excess
        track.maxFrame = frame
      }
      const i = this.swungIndex.get(track.bone)
      const swing = i === undefined ? 0 : this.swingNow[i]
      if (swing > track.swing) {
        track.swing = swing
        track.swingFrame = frame
      }
    }
  }

  /** The readings of scored frame `frame`, the last one sampled. */
  frameReading(frame: number): MovementFrameReading {
    if (frame !== this.lastFrame)
      throw new RangeError(`the measure holds scored frame ${this.lastFrame}, not ${frame}`)
    const byPart = <T>(read: (part: number) => T) => Object.fromEntries(MOVEMENT_PARTS.map((name, part) => [name, read(part)])) as Record<MovementPart, T>
    return {
      travel: byPart(part => this.source.vertices.part.includes(part) ? this.peak[part * SPACES + 1][frame] : null),
      swing: byPart(part => this.swing[part][frame]),
      lag: byPart(part => this.frameLag[part].count ? { mean: this.frameLag[part].sum / this.frameLag[part].count, max: this.frameLag[part].max } : null),
      skirtWidth: this.skirt ? this.skirt.widths[frame] : null,
    }
  }

  /** Every measured vertex's position against its anchor on the last sampled frame, model units, 3 per vertex in `MovementSource.vertices` order. */
  anchorPositions(out = new Float32Array(this.vertexCount * 3)): Float32Array {
    // `before` holds the last frame's positions once `sampleVertices` swapped the buffers.
    const positions = this.before
    for (let v = 0; v < this.vertexCount; v++) {
      const p = v * 3 * SPACES + 3
      out[v * 3] = positions[p]
      out[v * 3 + 1] = positions[p + 1]
      out[v * 3 + 2] = positions[p + 2]
    }
    return out
  }

  private moment(frame: number): MovementMoment {
    return { frame, seconds: frame * this.dt }
  }

  private window(from: number, to: number): MovementWindow {
    const { bones } = this.source
    const parts = {} as Record<MovementPart, MovementWindowPart | null>
    MOVEMENT_PARTS.forEach((name, part) => {
      if (!this.source.vertices.part.includes(part) && !this.swingPart.includes(part)) {
        parts[name] = null
        return
      }
      const max = (values: Float32Array) => {
        let best = 0
        let at = -1
        // Frame 0 has a step only when the measure took the frame before it.
        for (let f = Math.max(this.primed ? 0 : 1, from); f < to; f++) {
          if (values[f] > best) {
            best = values[f]
            at = f
          }
        }
        return { best, at }
      }
      const anchorPeak = max(this.peak[part * SPACES + 1])
      const swing = max(this.swing[part])
      const vertex = anchorPeak.at < 0 ? -1 : this.peakVertex[part][anchorPeak.at]
      parts[name] = {
        travel: !this.source.vertices.part.includes(part)
          ? null
          : {
              anchor: {
                peak: anchorPeak.at < 0 || vertex < 0
                  ? null
                  : { ...this.moment(anchorPeak.at), value: anchorPeak.best, vertex, world: [...this.peakWorld[part].subarray(anchorPeak.at * 3, anchorPeak.at * 3 + 3)] as [number, number, number] },
                p99: max(this.p99[part * SPACES + 1]).best,
              },
              root: { peak: max(this.peak[part * SPACES + 2]).best, p99: max(this.p99[part * SPACES + 2]).best },
              world: { peak: max(this.peak[part * SPACES]).best, p99: max(this.p99[part * SPACES]).best },
            },
        swing: { ...this.moment(Math.max(swing.at, 0)), degrees: swing.best, bone: swing.at < 0 ? null : bones[this.swingBone[part][swing.at]]?.name ?? null },
      }
    })
    return { from, to, parts }
  }

  private turnReading(turn: MovementTurn, next: number): MovementTurnReading {
    const settle = {} as MovementTurnReading['settle']
    MOVEMENT_PARTS.forEach((name, part) => {
      if (!this.source.vertices.part.includes(part)) {
        settle[name] = null
        return
      }
      const peaks = this.peak[part * SPACES + 1]
      let largest = 0
      for (let f = turn.frame; f < next; f++)
        largest = Math.max(largest, peaks[f])
      const level = SETTLE_SHARE * largest
      let last = turn.frame - 1
      for (let f = turn.frame; f < next; f++) {
        if (peaks[f] > level)
          last = f
      }
      settle[name] = { level, seconds: last === next - 1 ? null : (last + 1 - turn.frame) * this.dt }
    })
    return {
      degrees: turn.degrees,
      ...this.moment(turn.frame),
      turnFrame: this.window(turn.frame, turn.frame + 1),
      firstSecond: this.window(turn.frame + 1, Math.min(turn.frame + 1 + FIRST_SECOND_FRAMES, next)),
      final: this.window(next - FINAL_FRAMES, next),
      settle,
    }
  }

  private episode(bone: number, part: number, e: { from: number, to: number, peakFrame: number, peak: number }): MovementEpisode {
    return { bone: this.source.bones[bone].name, part: MOVEMENT_PARTS[part], from: this.moment(e.from), to: this.moment(e.to), frames: e.to - e.from + 1, peak: { ...this.moment(e.peakFrame), value: e.peak } }
  }

  private follow(part: number): MovementFollow | null {
    const tips = this.tips.filter(tip => tip.part === part)
    if (!tips.length)
      return null
    const lag = this.lag[part].sorted()
    const excursions = this.excursions[part].sorted()
    const max = this.lagMax[part]
    const frozen = tips.flatMap((tip) => {
      tip.frozen.close()
      if (this.source.chains.locked[tip.bone])
        return []
      return tip.frozen.done.filter(e => e.to - e.from + 1 >= FROZEN_MIN_FRAMES).map(e => ({ tip, e }))
    })
    frozen.sort((a, b) => (b.e.to - b.e.from) - (a.e.to - a.e.from) || a.e.from - b.e.from || a.tip.bone - b.tip.bone)
    return {
      tips: tips.length,
      lag: { median: rank(lag, 0.5), p95: rank(lag, 0.95), max: Math.max(0, max.value), at: { ...this.moment(Math.max(0, max.frame)), bone: max.bone < 0 ? '' : this.source.bones[max.bone].name } },
      rebound: {
        perSecond: this.frames > 1 ? this.reversals[part] / (tips.length * (this.frames - 1) * this.dt) : 0,
        excursion: { median: rank(excursions, 0.5), p95: rank(excursions, 0.95), max: excursions.length ? excursions[excursions.length - 1] : 0 },
      },
      frozen: {
        episodes: frozen.length,
        frames: frozen.reduce((sum, { e }) => sum + e.to - e.from + 1, 0),
        longest: frozen.slice(0, LIST_LENGTH).map(({ tip, e }) => this.episode(tip.bone, part, e)),
      },
      locked: tips.filter(tip => this.source.chains.locked[tip.bone]).map(tip => this.source.bones[tip.bone].name),
    }
  }

  private flipsOf(part: number): MovementFlips {
    const episodes = this.swung.flatMap((bone, i) => {
      if (this.swingPart[i] !== part)
        return []
      this.flips[i].close()
      return this.flips[i].done.map(e => ({ bone, e }))
    })
    episodes.sort((a, b) => b.e.peak - a.e.peak || a.e.from - b.e.from || a.bone - b.bone)
    return {
      episodes: episodes.length,
      frames: episodes.reduce((sum, { e }) => sum + e.to - e.from + 1, 0),
      worst: episodes.slice(0, LIST_LENGTH).map(({ bone, e }) => this.episode(bone, part, e)),
    }
  }

  private skirtReading(): MovementSkirt | null {
    if (!this.skirt || this.frames === 0)
      return null
    const widths = this.skirt.widths.subarray(0, this.frames)
    const sorted = sortedCopy(widths)
    let min = 0
    let max = 0
    widths.forEach((width, f) => {
      if (width < widths[min])
        min = f
      if (width > widths[max])
        max = f
    })
    return {
      vertices: this.skirt.vertices.length,
      bindWidth: this.skirt.bindWidth / this.source.height,
      median: rank(sorted, 0.5),
      p5: rank(sorted, 0.05),
      min: { ...this.moment(min), share: widths[min] },
      max: { ...this.moment(max), share: widths[max] },
    }
  }

  private limitReadings(): Motion3dMovement['limits'] {
    const { bones } = this.source
    const reading = (track: LimitTrack): MovementBoneLimit => {
      track.over.close()
      const longest = track.over.done.reduce<LimitTrack['over']['done'][number] | null>((best, e) => !best || e.to - e.from > best.to - best.from ? e : best, null)
      return {
        bone: bones[track.bone].name,
        part: MOVEMENT_PARTS[track.part],
        limit: track.limit,
        median: rank(track.excess.sorted(), 0.5),
        max: { ...this.moment(Math.max(0, track.maxFrame)), degrees: track.max },
        longest: longest && { from: this.moment(longest.from), to: this.moment(longest.to), frames: longest.to - longest.from + 1 },
        swing: { ...this.moment(Math.max(0, track.swingFrame)), degrees: track.swing },
      }
    }
    const byName = new Map(this.limits.map(track => [bones[track.bone].name, track]))
    const chosen = new Set<LimitTrack>()
    const missing: Motion3dMovement['limits']['missing'][number][] = []
    for (const name of this.source.tracked) {
      const track = byName.get(name)
      if (track)
        chosen.add(track)
      else
        missing.push({ bone: name, reason: bones.some(bone => bone.name === name) ? 'not-limited' : 'no-bone' })
    }
    ;[...this.limits].sort((a, b) => b.max - a.max || a.bone - b.bone).slice(0, LIST_LENGTH).forEach(track => chosen.add(track))
    ;[...this.limits].sort((a, b) => b.swing - a.swing || a.bone - b.bone).slice(0, LIST_LENGTH).forEach(track => chosen.add(track))
    return { bones: this.limits.length, readings: [...chosen].map(reading), missing }
  }

  /** Whether `bone` is `top` or hangs under it. */
  private under(bone: number, top: number): boolean {
    for (let at = bone; at >= 0; at = this.source.bones[at].parent) {
      if (at === top)
        return true
    }
    return false
  }

  private faultReading(fault: MovementFault): MovementFaultReading {
    const top = this.source.bones.findIndex(bone => bone.name === fault.bone)
    const [from, to] = fault.kind === 'flip' ? [fault.frame, fault.frame + 1] : [fault.from, fault.to - 1]
    const overlaps = (e: { from: number, to: number }) => e.from <= to && e.to >= from
    const flips = fault.kind !== 'flip'
      ? []
      : this.swung.flatMap((bone, i) => this.under(bone, top) ? this.flips[i].done.filter(overlaps).map(e => this.episode(bone, this.swingPart[i], e)) : [])
    const frozen = fault.kind !== 'freeze'
      ? []
      : this.tips.flatMap(tip => this.under(tip.bone, top) ? tip.frozen.done.filter(e => e.to - e.from + 1 >= FROZEN_MIN_FRAMES && overlaps(e)).map(e => this.episode(tip.bone, tip.part, e)) : [])
    return { fault, flips, frozen }
  }

  finish(): Motion3dMovement {
    const count = (values: Uint8Array, part: number) => values.reduce((sum, value) => sum + (value === part ? 1 : 0), 0)
    return {
      frames: this.frames,
      vertices: { hair: count(this.source.vertices.part, 0), cloth: count(this.source.vertices.part, 1) },
      bones: { hair: count(this.swingPart, 0), cloth: count(this.swingPart, 1) },
      height: this.source.height,
      run: this.window(0, this.frames),
      turns: this.turns.map((turn, i) => this.turnReading(turn, i + 1 < this.turns.length ? this.turns[i + 1].frame : this.frames)),
      follow: { hair: this.follow(0), cloth: this.follow(1) },
      flips: { hair: this.flipsOf(0), cloth: this.flipsOf(1) },
      // After `follow` and `flips`, which close every episode.
      faults: this.faults.map(fault => this.faultReading(fault)),
      skirt: this.skirtReading(),
      limits: this.limitReadings(),
    }
  }
}
