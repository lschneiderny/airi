import { motion3dFault } from '@proj-airi/qa-tools/t2-3d/runner/faults'
import { runRecipeFrom } from '@proj-airi/qa-tools/t2-3d/runner/recipe'
import { describe, expect, it } from 'vitest'

import { MARK_WORDS } from './store'
import { WORD_EXAMPLE_RUN, WORD_EXAMPLES } from './word-examples'

describe('wORD_EXAMPLES', () => {
  it.each(MARK_WORDS)('gives %s a fault the runner knows, in a scenario that runs the example\'s length', (word) => {
    const { fault, scenario } = WORD_EXAMPLES[word]
    expect(motion3dFault(fault)).toBeDefined()
    expect(runRecipeFrom({ scenario, fault, seed: String(WORD_EXAMPLE_RUN.seed), seconds: String(WORD_EXAMPLE_RUN.seconds) }).fault?.name).toBe(fault)
  })

  it('breaks a different thing for every word', () => {
    const faults = MARK_WORDS.map(word => WORD_EXAMPLES[word].fault)
    expect(new Set(faults).size).toBe(faults.length)
  })
})
