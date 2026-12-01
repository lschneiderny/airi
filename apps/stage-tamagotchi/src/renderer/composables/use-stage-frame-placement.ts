import type { PlacementRect } from '@proj-airi/stage-shared/stage-placement'
import type { MaybeRefOrGetter, Ref } from 'vue'

import type { StageCharacterPlacement, StageDisplayInfo } from '../../shared/eventa'

import { clampStageFrameCenterX, stageFrameRect } from '@proj-airi/stage-shared/stage-placement'
import { useEventListener } from '@vueuse/core'
import { computed, shallowRef, toValue } from 'vue'

export interface StageFramePlacement {
  /** The frame in work-area DIP, or `null` while inactive or before the display and its home are known. */
  rect: Readonly<Ref<PlacementRect | null>>
  /** The frame in screen DIP, now and at its saved home, for the chat anchor. */
  placement: Readonly<Ref<StageCharacterPlacement | null>>
  /** True while a drag that {@link StageFramePlacement.beginDrag} started is held. */
  dragging: Readonly<Ref<boolean>>
  /** Starts moving the frame along the floor with this pointer, for the Controls Island grip. */
  beginDrag: (event: PointerEvent) => void
}

interface FrameDrag {
  pointerId: number
  startX: number
  startCenterX: number
  centerX: number
}

/**
 * Places a renderer that is fitted to its canvas (Live2D) on the desktop stage: a frame whose bottom edge stands on the
 * bottom of the work area, at the display's saved home.
 *
 * Use when:
 * - The desktop stage page shows a Live2D model; call once
 *
 * Expects:
 * - `display` is the display the stage window covers, and `centerXDip` its saved home in DIP from its work area's left
 * - `save` persists a new home for that display; it runs once per drag, on release
 *
 * Returns:
 * - The frame and its placement. A press on her is a touch, so only {@link StageFramePlacement.beginDrag} moves it.
 */
export function useStageFramePlacement(options: {
  active: MaybeRefOrGetter<boolean>
  display: MaybeRefOrGetter<StageDisplayInfo | null>
  centerXDip: MaybeRefOrGetter<number | null>
  heightDip: MaybeRefOrGetter<number>
  save: (display: StageDisplayInfo, centerXDip: number) => void
}): StageFramePlacement {
  const drag = shallowRef<FrameDrag | null>(null)

  function frameAt(display: StageDisplayInfo, centerXDip: number): PlacementRect {
    const { width, height } = display.workArea
    // A frame has no toes: her cut-off edge sits on the work area's bottom, so she rises from the screen edge.
    return stageFrameRect({ workArea: { width, height }, floorRowDip: height, heightDip: toValue(options.heightDip), centerXDip })
  }

  const rect = computed<PlacementRect | null>(() => {
    const display = toValue(options.display)
    const home = toValue(options.centerXDip)
    if (!toValue(options.active) || !display || home === null)
      return null
    return frameAt(display, drag.value?.centerX ?? home)
  })

  const placement = computed<StageCharacterPlacement | null>(() => {
    const display = toValue(options.display)
    const home = toValue(options.centerXDip)
    const now = rect.value
    if (!display || home === null || !now)
      return null
    const atHome = frameAt(display, home)
    const { x, y } = display.workArea
    return {
      displayId: display.id,
      bounds: { ...now, x: now.x + x, y: now.y + y },
      homeBounds: { ...atHome, x: atHome.x + x, y: atHome.y + y },
    }
  })

  function beginDrag(event: PointerEvent) {
    const frame = rect.value
    if (event.button !== 0 || !frame)
      return
    event.preventDefault()
    // Start where she is drawn: a saved home near an edge is clamped inward, and a drag must move from there.
    const center = frame.x + frame.width / 2
    drag.value = { pointerId: event.pointerId, startX: event.clientX, startCenterX: center, centerX: center }
  }

  useEventListener(window, 'pointermove', (event: PointerEvent) => {
    const current = drag.value
    const display = toValue(options.display)
    const frame = rect.value
    if (!current || !display || !frame || event.pointerId !== current.pointerId)
      return
    const centerX = clampStageFrameCenterX(display.workArea.width, frame.width, current.startCenterX + event.clientX - current.startX)
    drag.value = { ...current, centerX }
  })

  function endDrag(event: PointerEvent) {
    const current = drag.value
    if (!current || event.pointerId !== current.pointerId)
      return
    drag.value = null
    const display = toValue(options.display)
    if (display && current.centerX !== current.startCenterX)
      options.save(display, current.centerX)
  }
  useEventListener(window, 'pointerup', endDrag)
  useEventListener(window, 'pointercancel', endDrag)

  return { rect, placement, dragging: computed(() => drag.value !== null), beginDrag }
}
