import { defineConfig } from 'vitest/config'

export default defineConfig({
  root: import.meta.dirname,
  test: {
    // A scenario that a test imports creates a capture profile unless one is set. No test starts the app.
    env: { APP_USER_DATA_PATH: '/home/user/capture' },
    include: ['src/**/*.test.ts'],
  },
})
