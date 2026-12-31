import type { InferOutput } from 'valibot'

import { array, check, length, pipe, strictObject } from 'valibot'

import { parseClosed } from '../utils/closed-schema'
import { LAYOUT_REGIONS, layoutRegionSchema, viewportSchema } from './protocol'

/**
 * The pages whose layout a live inspection can measure. Main names one of them, and never an element, so a client cannot
 * reach any other part of a page.
 */
export type InspectedSurface = 'stage' | 'floating-chat' | 'developers'

/** Each region once, so a page cannot leave one out silently. */
const pageLayoutSchema = strictObject({
  viewport: viewportSchema,
  regions: pipe(array(layoutRegionSchema), length(LAYOUT_REGIONS.length), check(regions => new Set(regions.map(({ region }) => region)).size === regions.length)),
})

/** What a page tells main of its layout: the numbers and codes of inspection protocol 1, and never an element or a text. */
export type PageLayout = InferOutput<typeof pageLayoutSchema>
export type LayoutRegion = PageLayout['regions'][number]

/** Returns the layout that `value` holds, or `null` when anything in it is outside the lists. */
export const parsePageLayout = (value: unknown): PageLayout | null => parseClosed(pageLayoutSchema, value)
