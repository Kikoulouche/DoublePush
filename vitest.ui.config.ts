import { defineConfig } from 'vitest/config';

/** The real application, driven by Playwright. On Linux: npm run test:ui, on a virtual screen. */
export default defineConfig({
  test: {
    include: ['tests/ui/**/*.test.ts'],
    globalSetup: ['tests/helpers/globalSetupApp.ts'],
    setupFiles: ['tests/helpers/setup.ts'],
    testTimeout: 90_000,
    hookTimeout: 60_000,
    // Each worker has its own application.
    maxWorkers: 4,
  },
});
