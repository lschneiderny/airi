/** The measured eye anchor and the cursor unit (unscaled head width), all in model canvas px. */
export interface EyeUnit {
  anchorX: number
  anchorY: number
  unit: number
}

/** Model canvas px the pointer must travel before the offset is measured again; below this it has not moved. */
const POINTER_STILL_PX = 0.5

/**
 * Natural's cursor input: the pointer's offset from her eyes in head widths, y up.
 *
 * The eye anchor and the head width are measured on the deformed mesh, so they move whenever her head does. Measured
 * every frame, a pointer that rests would look to Natural like a pointer that moves, and her own head travel would
 * keep reporting it as a new cursor to notice. The offset is therefore measured again only when the pointer itself
 * moves in model space; while it rests, the last offset holds.
 */
export class CursorOffset {
  private pointer: { x: number, y: number } | null = null
  private offset: { x: number, y: number } | null = null

  /** The offset of the pointer at `x`, `y` (model canvas px); `eye` is read only when the pointer moved. */
  read(x: number, y: number, eye: () => EyeUnit): { x: number, y: number } {
    if (this.offset === null || this.pointer === null || Math.hypot(x - this.pointer.x, y - this.pointer.y) >= POINTER_STILL_PX) {
      const { anchorX, anchorY, unit } = eye()
      this.pointer = { x, y }
      this.offset = { x: (x - anchorX) / unit, y: (anchorY - y) / unit }
    }
    return { ...this.offset }
  }

  /** Forgets the pointer, so the next read measures again: the pointer left, or the model changed. */
  reset(): void {
    this.pointer = null
    this.offset = null
  }
}
