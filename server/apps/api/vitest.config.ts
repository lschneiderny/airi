import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    hookTimeout: 60_000,
    // The database tests open a PGlite for each test, so one worker can pass 3 GB, and one for each core fills the memory
    // of a desktop. Two keep the suite under 8 GB. The longer timeout covers a run beside the rest of the workspace.
    maxWorkers: 2,
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      include: [
        'src/**/*.ts',
      ],
      reporter: [
        'text',
        'json',
        'html',
      ],
      thresholds: {
        lines: 100,
        functions: 100,
        branches: 100,
        statements: 100,
      },
    },
  },
})
