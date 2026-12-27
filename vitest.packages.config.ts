import { defineConfig } from 'vitest/config';

/** Tests of the packages themselves: see scripts/test-packages.mjs. */
export default defineConfig({
  test: {
    include: ['tests/packages/**/*.test.ts'],
    globalSetup: ['tests/helpers/globalSetup.ts'],
    setupFiles: ['tests/helpers/setup.ts'],
    testTimeout: 90_000,
    hookTimeout: 60_000,
  },
});
