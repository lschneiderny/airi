import type { LayoutRegion } from '../../shared/window-inspection/page-layout'

import { parseClosed } from '../../shared/utils/closed-schema'
import { layoutRegionSchema } from '../../shared/window-inspection/protocol'
import { insetClip, scaleOf } from '../composables/window-backdrop'

type MeasuredRegion = Extract<LayoutRegion, { state: 'measured' }>
type Reach = Pick<MeasuredRegion, 'visibility' | 'stacking'>

interface Box { left: number, top: number, right: number, bottom: number }

/** Hit tests along each side of a region. Something smaller than a fifth of it can lie between them. */
const SAMPLES_PER_SIDE = 5
/** Layout and transforms round. Less than this is no cut that a user could see. */
const VISIBLE_CUT_PX = 0.5

const rounded = (value: number): number => Math.round(value * 100) / 100

/** Whether `style` places the `position: fixed` content in it, which otherwise belongs to the window. */
function placesFixedContent(style: CSSStyleDeclaration): boolean {
  return [style.transform, style.translate, style.rotate, style.scale, style.perspective, style.filter, style.backdropFilter].some(value => value !== 'none')
    || /paint|layout|strict|content/.test(style.contain)
    || /transform|translate|rotate|scale|perspective|filter/.test(style.willChange)
}

function cut(box: Box, by: Partial<Box>): Box {
  return {
    left: Math.max(box.left, by.left ?? -Infinity),
    top: Math.max(box.top, by.top ?? -Infinity),
    right: Math.min(box.right, by.right ?? Infinity),
    bottom: Math.min(box.bottom, by.bottom ?? Infinity),
  }
}

/** The part of `element` that neither the window nor a container cuts away. Other things can still lie over it. */
function shownPartOf(element: HTMLElement, rect: DOMRect): Box {
  let shown = cut(rect, { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight })
  let { position } = getComputedStyle(element)
  for (let current: HTMLElement | null = element; current; current = current.parentElement) {
    const style = getComputedStyle(current)
    const box = current.getBoundingClientRect()
    if (style.clipPath !== 'none') {
      const { x, y, width, height } = insetClip(style.clipPath, box, scaleOf(current, style, box))
      shown = cut(shown, { left: x, top: y, right: x + width, bottom: y + height })
    }
    // The own overflow of a region cuts its content. The one of the document belongs to the window.
    if (current === element || current === document.body || current === document.documentElement)
      continue
    // Overflow cuts only what the container places.
    if (position === 'fixed' && !placesFixedContent(style))
      continue
    if (position === 'absolute' && style.position === 'static' && !placesFixedContent(style))
      continue
    position = style.position
    if (style.display === 'inline' || style.display === 'contents')
      continue
    const scale = scaleOf(current, style, box)
    const left = box.left + current.clientLeft * scale.x
    const top = box.top + current.clientTop * scale.y
    if (style.overflowX !== 'visible')
      shown = cut(shown, { left, right: left + current.clientWidth * scale.x })
    if (style.overflowY !== 'visible')
      shown = cut(shown, { top, bottom: top + current.clientHeight * scale.y })
  }
  return shown
}

function visibilityOf(element: HTMLElement, rect: DOMRect, shown: Box): MeasuredRegion['visibility'] {
  if (!rect.width || !rect.height || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true }))
    return 'hidden'
  if (shown.right <= shown.left || shown.bottom <= shown.top)
    return 'outside'
  const cutBy = Math.max(shown.left - rect.left, shown.top - rect.top, rect.right - shown.right, rect.bottom - shown.bottom)
  return cutBy > VISIBLE_CUT_PX ? 'clipped' : 'visible'
}

/**
 * Asks the browser what a pointer would meet. A layer that lets the pointer through is therefore not seen, and an element
 * that takes no pointer itself cannot be placed among the others.
 */
function stackingOf(element: HTMLElement, shown: Box): MeasuredRegion['stacking'] {
  let free = 0
  let covered = 0
  for (let row = 0; row < SAMPLES_PER_SIDE; row++) {
    for (let column = 0; column < SAMPLES_PER_SIDE; column++) {
      const x = shown.left + (shown.right - shown.left) * (column + 0.5) / SAMPLES_PER_SIDE
      const y = shown.top + (shown.bottom - shown.top) * (row + 0.5) / SAMPLES_PER_SIDE
      const depth = document.elementsFromPoint(x, y).findIndex(hit => element.contains(hit))
      if (depth === 0)
        free += 1
      // Outside a round corner, the element is not there at all.
      else if (depth > 0)
        covered += 1
    }
  }
  if (!free && !covered)
    return 'unmeasured'
  if (!covered)
    return 'on-top'
  return free ? 'partly-covered' : 'covered'
}

function reachOf(element: HTMLElement): Reach & { rect: DOMRect } {
  const rect = element.getBoundingClientRect()
  const shown = shownPartOf(element, rect)
  const visibility = visibilityOf(element, rect, shown)
  const seen = visibility === 'visible' || visibility === 'clipped'
  return { rect, visibility, stacking: seen ? stackingOf(element, shown) : 'unmeasured' }
}

function interactionOf(control: HTMLElement, { visibility, stacking }: Reach): MeasuredRegion['interaction'] {
  if (control.matches(':disabled') || (control instanceof HTMLTextAreaElement && control.readOnly))
    return 'disabled'
  if (visibility === 'hidden' || visibility === 'outside' || stacking === 'covered')
    return 'blocked'
  if (stacking !== 'unmeasured')
    return 'available'
  return control.closest('[inert]') || getComputedStyle(control).pointerEvents === 'none' ? 'blocked' : 'unmeasured'
}

/** The control that a region is, or the text field of a composer. */
function controlOf(region: LayoutRegion['region'], element: HTMLElement): HTMLElement | null {
  if (region === 'composer')
    return element.querySelector('textarea')
  return element.matches('button') ? element : null
}

function measure(region: LayoutRegion['region'], element: HTMLElement): MeasuredRegion {
  const { rect, visibility, stacking } = reachOf(element)
  const style = getComputedStyle(element)
  const overflow = { x: element.scrollWidth > element.clientWidth, y: element.scrollHeight > element.clientHeight }
  const scrolls = (value: string): boolean => value === 'auto' || value === 'scroll'
  const control = controlOf(region, element)
  let interaction: MeasuredRegion['interaction'] = 'not-interactive'
  if (control)
    interaction = interactionOf(control, control === element ? { visibility, stacking } : reachOf(control))
  return {
    region,
    state: 'measured',
    bounds: { x: rounded(rect.x), y: rounded(rect.y), width: rounded(rect.width), height: rounded(rect.height) },
    visibility,
    overflow,
    scrollable: { x: overflow.x && scrolls(style.overflowX), y: overflow.y && scrolls(style.overflowY) },
    stacking,
    interaction,
  }
}

/**
 * Measures one region of a page for a live inspection, in this call and without a change of the page. The result has the
 * numbers and codes of inspection protocol 1. It is `absent` without an element in the page, and `unmeasured` when the
 * layout has something that this cannot follow, such as a clip path that is no rectangle.
 *
 * Whether the window itself lets the pointer through is a decision of main, which no page can measure.
 */
export function measureRegion(region: LayoutRegion['region'], element: unknown): LayoutRegion {
  if (!(element instanceof HTMLElement) || !element.isConnected)
    return { region, state: 'absent' }
  try {
    return parseClosed(layoutRegionSchema, measure(region, element)) ?? { region, state: 'unmeasured' }
  }
  catch {
    return { region, state: 'unmeasured' }
  }
}
