import type { LeadershipSource, LeaderTenureHolder } from '../libs/pinia/leader-tenure'

import { LeaderTenure } from '../libs/pinia/leader-tenure'

const held: LeaderTenure[] = []

/**
 * Holds `holders` under a leader tenure of `leadership`, in the given order, until {@link endTenures}. A test that
 * drives one store's leadership holds it alone, in place of the app's one tenure per window.
 */
export function holdTenure(leadership: LeadershipSource, ...holders: LeaderTenureHolder[]): LeaderTenure {
  const tenure = new LeaderTenure(leadership, holders)
  held.push(tenure)
  return tenure
}

/** Disposes every tenure that {@link holdTenure} started, newest first. Call it in `afterEach`, before Pinia goes. */
export function endTenures() {
  for (const tenure of held.splice(0).reverse())
    tenure.dispose()
}
