import type { MARK_WORDS } from './store'

/**
 * For each mark word, the fault that shows it most plainly and the scenario it shows best in. A fault is one of
 * `qa:motion3d run --fault`'s names; it breaks one generator's output and nothing else.
 */
export const WORD_EXAMPLES: Readonly<Record<typeof MARK_WORDS[number], { readonly fault: string, readonly scenario: 'idle' | 'walk' | 'talk' }>> = {
  'stiff': { fault: 'head-held', scenario: 'talk' },
  'floaty': { fault: 'arms-lag', scenario: 'talk' },
  'jerky': { fault: 'arms-stepped', scenario: 'walk' },
  'sliding': { fault: 'feet-travel-x0.5', scenario: 'walk' },
  'too-much': { fault: 'arms-swing-x3', scenario: 'walk' },
  'too-little': { fault: 'arms-x0.2', scenario: 'talk' },
  'off-balance': { fault: 'trunk-lean-14', scenario: 'idle' },
  'clipping': { fault: 'arms-in-12', scenario: 'talk' },
}

/** The seed and the scored length of every example run, with the scenario's own warm-up. */
export const WORD_EXAMPLE_RUN = { seed: 1, seconds: 30 } as const
