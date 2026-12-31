import type { InspectedSurface, PageLayout } from '../window-inspection/page-layout'

import { defineInvokeEventa } from '@moeru/eventa'

/**
 * Main asks the page of one window for its layout during a live inspection. The page answers `null` when it does not
 * show that surface. Main checks every answer with `parsePageLayout`.
 */
export const windowLayoutPull = defineInvokeEventa<PageLayout | null, { surface: InspectedSurface }>('eventa:invoke:electron:window-layout:pull')
