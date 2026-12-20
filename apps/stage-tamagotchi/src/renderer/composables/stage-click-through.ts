import type { PlacementRect } from '@proj-airi/stage-shared/stage-placement'

import { CanvasRegionAlphaReader, isCanvasRegionTransparent } from '@proj-airi/stage-ui/composables/canvas-alpha'

/** The padding around the character rect inside which the stage reads pixels back, in DIP. */
export const stageClickThroughPaddingDip = 8

/** How long the stage keeps the pointer after the last hit before a miss may release it. */
export const stageClickThroughReleaseDebounceMs = 250

/** Consecutive misses that release the pointer. One stray miss on a hair edge keeps it. */
const releaseMisses = 2

export interface StageClickThroughState {
  /** Whether the window lets clicks through to the desktop. The stage window starts click-through. */
  ignoring: boolean
  /** Consecutive readback misses since the last hit. */
  misses: number
  /** Time of the last hit, on the caller's clock; `null` before the first one. */
  lastHitMs: number | null
}

export interface StageClickThroughInput {
  nowMs: number
  /** Cursor in window DIP; `null` when unknown. */
  cursor: { x: number, y: number } | null
  /** The character rect in window DIP, unpadded; `null` before the scene publishes one. */
  rect: PlacementRect | null
  /**
   * Keeps the pointer whatever the pixels say: the controls are open or under the cursor, the stage is paused, or a
   * drag is running.
   */
  forceCapture: boolean
  /**
   * Lets every click through whatever the pixels say, and wins over `forceCapture`: click-through is not usable, so a
   * captured full-screen stage could not release the pointer reliably.
   */
  forceIgnore: boolean
  /**
   * This frame's alpha readback at the cursor: `true` when she is drawn there. `undefined` when the caller did not
   * read this frame, which leaves the state as it is.
   */
  hit?: boolean
  /**
   * Her standing rect, when `rect` is {@link stageHitBounds} widened beyond it. Outside its padded area only a
   * swinging limb or the desktop is drawn, so one miss releases the pointer there without the hair-edge debounce.
   */
  standing?: PlacementRect | null
}

export interface StageClickThroughResult {
  state: StageClickThroughState
  /** Whether `ignoring` differs from the previous state, so the caller calls `setIgnoreMouseEvents`. */
  changed: boolean
}

/** A still cursor re-reads only as often as her animation can change the pixel under it. */
export const stageRestingReadIntervalMs = 100

/**
 * A moving cursor reads at most this often. Each read ends in one synchronous GPU-process copy that occasionally
 * stalls for several milliseconds, so fewer reads mean fewer stalls; with the answer two or three frames after the
 * request, a hit is known within about this interval plus 50 ms.
 */
export const stageMovingReadIntervalMs = 50

export interface StageHitReadState {
  /** When the last read was requested, on the caller's clock; `null` before the first one. */
  lastReadMs: number | null
  /** The cursor of the last read. */
  lastCursor: { x: number, y: number } | null
}

export function createStageHitReadState(): StageHitReadState {
  return { lastReadMs: null, lastCursor: null }
}

/**
 * Decides whether this frame starts a pixel read under the cursor.
 *
 * No read is needed when the answer is known without one: the pointer is captured anyway, or it is outside the padded
 * character rect (click-through, see {@link resolveStageClickThrough}). Otherwise a still cursor re-reads every
 * {@link stageRestingReadIntervalMs} and a moving one at most every {@link stageMovingReadIntervalMs}; between reads
 * the click-through state keeps the last answer.
 * Passing `reuse` opts into updating that result and its state in place; initialize `state.lastCursor` once when
 * the caller needs an allocation-free frame path. Callers without `reuse` retain immutable state transitions.
 */
export function planStageHitRead(state: StageHitReadState, input: Pick<StageClickThroughInput, 'nowMs' | 'cursor' | 'rect' | 'forceCapture' | 'forceIgnore'>, reuse?: { read: boolean, state: StageHitReadState }): { read: boolean, state: StageHitReadState } {
  const { cursor, nowMs } = input
  if (reuse)
    reuse.read = false
  if (input.forceIgnore || input.forceCapture || !cursor || !isInsidePaddedRect(cursor, input.rect))
    return reuse ?? { read: false, state }
  if (state.lastReadMs !== null && state.lastCursor) {
    const moved = state.lastCursor.x !== cursor.x || state.lastCursor.y !== cursor.y
    const interval = moved ? stageMovingReadIntervalMs : stageRestingReadIntervalMs
    if (nowMs - state.lastReadMs < interval)
      return reuse ?? { read: false, state }
  }
  if (reuse) {
    state.lastReadMs = nowMs
    state.lastCursor ??= { x: 0, y: 0 }
    state.lastCursor.x = cursor.x
    state.lastCursor.y = cursor.y
    reuse.read = true
    return reuse
  }
  return { read: true, state: { lastReadMs: nowMs, lastCursor: { x: cursor.x, y: cursor.y } } }
}

/** The alpha at or above which a stage pixel counts as drawn. */
const hitAlphaThreshold = 10

/**
 * Reads whether she is drawn within `radius` DIP of the cursor, for a page that plans its reads with
 * {@link planStageHitRead}.
 *
 * Right after the scene submits its frame, a synchronous readPixels waits for the GPU (4-5 ms measured). On WebGL2
 * the reader copies the region asynchronously and answers a frame or two later; WebGL1 falls back to a synchronous
 * read. The canvas must keep its drawing buffer. Call `dispose` when the page goes away.
 */
export class StageCanvasHitReader {
  private alpha: { gl: WebGL2RenderingContext, reader: CanvasRegionAlphaReader } | null = null
  /** The cursor of the read in flight. */
  private readonly requestedAt = { x: 0, y: 0 }
  /** The cursor of the read behind the last answer `read` returned; `answered` is `false` before the first answer. */
  readonly answeredAt = { x: 0, y: 0, answered: false }

  constructor(private readonly radius: number, private readonly onReadback: (durationMs: number) => void) {}

  /** Whether the last answer was read at `cursor`, so a cursor that moved since has no answer yet. */
  answeredFor(cursor: { x: number, y: number }): boolean {
    return this.answeredAt.answered && this.answeredAt.x === cursor.x && this.answeredAt.y === cursor.y
  }

  /** Drops the last answer, for a caller whose pixel was covered or left since it was read. */
  forget(): void {
    this.answeredAt.answered = false
  }

  private answer(at: { x: number, y: number }, hit: boolean): boolean {
    this.answeredAt.x = at.x
    this.answeredAt.y = at.y
    this.answeredAt.answered = true
    return hit
  }

  /**
   * Polls the read in flight and, when `request` is set, starts a read under the cursor, in window DIP. Returns
   * whether her pixel is there, or `undefined` when no answer arrived this frame. A request without a canvas or context
   * answers no hit. Call it every frame while a read is in flight, so the answer arrives two or three frames after the
   * request whatever the request interval.
   */
  read(canvas: HTMLCanvasElement | undefined, cursor: { x: number, y: number }, request: boolean): boolean | undefined {
    if (!canvas)
      return request ? this.answer(cursor, false) : undefined
    const gl = (canvas.getContext('webgl2') || canvas.getContext('webgl')) as WebGL2RenderingContext | WebGLRenderingContext | null
    if (!gl)
      return request ? this.answer(cursor, false) : undefined
    if (!(gl instanceof WebGL2RenderingContext)) {
      if (!request)
        return undefined
      const bounds = canvas.getBoundingClientRect()
      const readbackStart = performance.now()
      const transparent = isCanvasRegionTransparent({ gl, clientX: cursor.x, clientY: cursor.y, left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height, radius: this.radius, threshold: hitAlphaThreshold })
      this.onReadback(performance.now() - readbackStart)
      return this.answer(cursor, !transparent)
    }
    if (this.alpha?.gl !== gl) {
      this.alpha?.reader.dispose()
      this.alpha = { gl, reader: new CanvasRegionAlphaReader(gl) }
    }
    const { reader } = this.alpha
    if (!request && !reader.pending)
      return undefined
    const bounds = request ? canvas.getBoundingClientRect() : null
    const readbackStart = performance.now()
    const finished = reader.poll()
    let hit = finished === undefined ? undefined : this.answer(this.requestedAt, !finished)
    if (bounds) {
      const started = reader.request({ clientX: cursor.x, clientY: cursor.y, left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height, radius: this.radius, threshold: hitAlphaThreshold })
      if (started === 'started') {
        this.requestedAt.x = cursor.x
        this.requestedAt.y = cursor.y
      }
      else if (started === 'transparent') {
        hit = this.answer(cursor, false)
      }
    }
    this.onReadback(performance.now() - readbackStart)
    return hit
  }

  dispose(): void {
    this.alpha?.reader.dispose()
    this.alpha = null
    this.forget()
  }
}

export function createStageClickThroughState(): StageClickThroughState {
  return { ignoring: true, misses: 0, lastHitMs: null }
}

/** Whether the cursor is inside `rect` grown by `padDip` on every side, {@link stageClickThroughPaddingDip} by default. */
export function isInsidePaddedRect(cursor: { x: number, y: number } | null, rect: PlacementRect | null, padDip = stageClickThroughPaddingDip): boolean {
  if (!cursor || !rect)
    return false
  const pad = padDip
  return cursor.x >= rect.x - pad && cursor.x <= rect.x + rect.width + pad
    && cursor.y >= rect.y - pad && cursor.y <= rect.y + rect.height + pad
}

/**
 * The rect the desktop stage's hit test reads pixels inside, for a character who stands in the world.
 *
 * Use when:
 * - A 3D character's standing placement rect bounds the pointer hit test
 *
 * Expects:
 * - `rect` is her standing placement rect in window DIP, from her height and standing width
 *
 * Returns:
 * - `rect` widened to at least her height, about its center. A foot that swings through a turn or a stride, or an arm
 *   held out, stays within about half her height of her center, so its pixels remain eligible for the alpha read while
 *   the standing rect stays as it is for placement. The top and bottom stay, because the rect already spans her
 *   height and her soles. Pixel alpha still decides inside it.
 */
export function stageHitBounds(rect: PlacementRect): PlacementRect {
  const width = Math.max(rect.width, rect.height)
  return { x: rect.x + (rect.width - width) / 2, y: rect.y, width, height: rect.height }
}

/**
 * Decides whether the full-screen stage lets the pointer through, one animation frame at a time.
 *
 * Use when:
 * - The desktop stage page runs its per-frame hit test
 *
 * Expects:
 * - `input.hit` comes from at most one readback this frame, taken only while the cursor is inside the padded rect
 *
 * Returns:
 * - The next state. Outside the padded rect the window lets clicks through at once, without a readback. Inside, a hit
 *   captures at once, so the first click on her never falls through; a release needs two misses in a row and
 *   {@link stageClickThroughReleaseDebounceMs} since the last hit.
 */
export function resolveStageClickThrough(state: StageClickThroughState, input: StageClickThroughInput): StageClickThroughResult {
  const next = nextState(state, input)
  return { state: next, changed: next.ignoring !== state.ignoring }
}

function nextState(state: StageClickThroughState, input: StageClickThroughInput): StageClickThroughState {
  if (input.forceIgnore)
    return { ignoring: true, misses: 0, lastHitMs: state.lastHitMs }

  if (input.forceCapture)
    return { ignoring: false, misses: 0, lastHitMs: input.nowMs }

  if (!isInsidePaddedRect(input.cursor, input.rect))
    return { ignoring: true, misses: 0, lastHitMs: state.lastHitMs }

  if (input.hit === undefined)
    return state

  if (input.hit)
    return { ignoring: false, misses: 0, lastHitMs: input.nowMs }

  const misses = state.misses + 1
  if (state.ignoring)
    return { ...state, misses }

  if (input.standing && !isInsidePaddedRect(input.cursor, input.standing))
    return { ignoring: true, misses, lastHitMs: state.lastHitMs }

  const debounced = state.lastHitMs === null || input.nowMs - state.lastHitMs >= stageClickThroughReleaseDebounceMs
  return { ignoring: misses >= releaseMisses && debounced, misses, lastHitMs: state.lastHitMs }
}

/**
 * How long the host cursor reading must have stood still before the window's own pointer events, seen elsewhere, mark
 * it stale. A live reading follows a moving pointer within a few frames.
 */
export const stageCursorStaleAfterMs = 250

/** Pointer events within this distance of the host reading agree with it, in DIP. */
const cursorAgreementDip = 2

export interface StageCursorTrust {
  /** The host cursor reading in window DIP; `null` when unknown. */
  reading: { x: number, y: number } | null
  /** When the reading last changed, on the caller's clock. */
  changedAtMs: number
  /** Whether the window's own pointer events contradicted this reading. It is trusted again once it moves. */
  stale: boolean
}

export function createStageCursorTrust(): StageCursorTrust {
  return { reading: null, changedAtMs: 0, stale: false }
}

/** Records this frame's host cursor reading. A reading that moved is trusted again. */
export function observeStageCursor(trust: StageCursorTrust, cursor: { x: number, y: number } | null, nowMs: number): StageCursorTrust {
  if (trust.reading?.x === cursor?.x && trust.reading?.y === cursor?.y)
    return trust
  return { reading: cursor ? { x: cursor.x, y: cursor.y } : null, changedAtMs: nowMs, stale: false }
}

/**
 * Checks the host reading against a pointer event the window received, in window DIP.
 *
 * A captured stage receives the real pointer position, so a reading that stood still for
 * {@link stageCursorStaleAfterMs} while the window saw the pointer elsewhere is stale. On X11 the Electron cursor stays
 * put under a foreign fullscreen window; a stale reading over the character would keep the whole stage capturing.
 */
export function contradictStageCursor(trust: StageCursorTrust, pointer: { x: number, y: number }, nowMs: number): StageCursorTrust {
  const { reading } = trust
  if (!reading || trust.stale || nowMs - trust.changedAtMs < stageCursorStaleAfterMs)
    return trust
  if (Math.abs(pointer.x - reading.x) <= cursorAgreementDip && Math.abs(pointer.y - reading.y) <= cursorAgreementDip)
    return trust
  return { ...trust, stale: true }
}

/** The cursor the hit test may use: the host reading, unless the window contradicted it. */
export function trustedStageCursor(trust: StageCursorTrust): { x: number, y: number } | null {
  return trust.stale ? null : trust.reading
}
