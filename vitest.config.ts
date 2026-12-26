import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    globalSetup: ['tests/helpers/globalSetup.ts'],
    setupFiles: ['tests/helpers/setup.ts'],
    // Each test starts many Git processes, which is slow on Windows.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
