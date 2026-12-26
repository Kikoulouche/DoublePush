import { defineConfig } from 'vitest/config';

/** Tests against real servers, started on purpose: see scripts/test-forgejo.mjs. */
export default defineConfig({
  test: {
    include: ['tests/real/**/*.test.ts'],
    globalSetup: ['tests/helpers/globalSetup.ts'],
    setupFiles: ['tests/helpers/setup.ts'],
    testTimeout: 120_000,
  },
});
