import type { InvocableEventContext } from '@moeru/eventa'

import type { InspectedSurface, LayoutRegion, PageLayout } from '../../shared/window-inspection/page-layout'

import { defineInvokeHandler } from '@moeru/eventa'
import { onBeforeUnmount, onMounted } from 'vue'

import { windowLayoutPull } from '../../shared/eventa/window-layout'
import { LAYOUT_REGIONS } from '../../shared/window-inspection/protocol'
import { measureRegion } from '../utils/region-layout'

/** The elements of a surface now, for example the `$el` of a component. A region without one is absent. */
type RegionElements = Partial<Record<LayoutRegion['region'], unknown>>

/** The surfaces that this document shows. Only their components can put an element here. */
const surfaces = new Map<InspectedSurface, () => RegionElements | null>()

/**
 * Names the elements that a live inspection can measure on this surface, while the calling component is mounted.
 * `elements` runs only when main asks. It returns `null` while the component does not show the surface.
 */
export function useInspectedSurface(surface: InspectedSurface, elements: () => RegionElements | null): void {
  onMounted(() => surfaces.set(surface, elements))
  onBeforeUnmount(() => {
    // The next page can mount before this one goes.
    if (surfaces.get(surface) === elements)
      surfaces.delete(surface)
  })
}

function layoutOf(surface: InspectedSurface): PageLayout | null {
  const elements = surfaces.get(surface)?.()
  if (!elements)
    return null
  return {
    viewport: { width: window.innerWidth, height: window.innerHeight },
    regions: LAYOUT_REGIONS.map(region => measureRegion(region, elements[region])),
  }
}

/** Answers main when a client of a live inspection asks for the layout of this window. Main decides whether one may. */
export function installLayoutPulls<Extensions, EmitOptions extends { raw?: unknown }>(context: InvocableEventContext<Extensions, EmitOptions>): void {
  defineInvokeHandler(context, windowLayoutPull, ({ surface }) => layoutOf(surface))
}
