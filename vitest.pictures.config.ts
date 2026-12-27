import { defineConfig } from 'vitest/config';

/** Makes the pictures of the documentation: npm run pictures. */
export default defineConfig({
  test: {
    include: ['tests/pictures/**/*.test.ts'],
    globalSetup: ['tests/helpers/globalSetupApp.ts'],
    setupFiles: ['tests/helpers/setup.ts'],
    testTimeout: 90_000,
    hookTimeout: 60_000,
  },
});
