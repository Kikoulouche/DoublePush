import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/{unit,integration}/**/*.test.ts'],
    globalSetup: ['tests/helpers/globalSetup.ts'],
    setupFiles: ['tests/helpers/setup.ts'],
    // Each test starts many Git processes, which is slow on Windows.
    testTimeout: process.platform === 'win32' ? 600_000 : 60_000,
    hookTimeout: 60_000,
    // A slow machine is not a failure.
    expect: { poll: { timeout: 15_000 } },
  },
});
