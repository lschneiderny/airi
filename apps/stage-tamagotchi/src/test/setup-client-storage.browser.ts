import { beforeEach } from 'vitest'

// The modules load with the first test. A setup file that imports them at once also loads `@vueuse/core`, and the
// browser then keeps that copy, so the `vi.mock('@vueuse/core')` of a test file has no effect.
beforeEach(async () => {
  const [{ resetClientStorageMemoryForTesting }, { clearMemoryFallbackStorage }] = await Promise.all([
    import('@proj-airi/stage-shared/storage'),
    import('@proj-airi/stage-ui/database/storage'),
  ])
  resetClientStorageMemoryForTesting()
  clearMemoryFallbackStorage()
})
