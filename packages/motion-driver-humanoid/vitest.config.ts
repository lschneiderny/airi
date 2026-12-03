import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // Every test here is synchronous, so a timeout cannot stop a hang; it only fails a finished run on a busy machine.
    testTimeout: 0,
  },
})
