import { defineConfig } from 'vitest/config';

/**
 * `@dita/desktop` had no Vitest config: `vitest run` relied on the defaults (which pick up
 * `test/**\/*.test.ts` and `src/**\/*.test.ts`). Keep that discovery behaviour explicit so
 * `vitest run` and `vitest run --coverage` collect exactly the same suites as before.
 */
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    environment: 'node',
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'json-summary', 'lcov'],
      reportsDirectory: './coverage',
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'src/**/*.d.ts',
        'src/**/*.test.{ts,tsx}',
        'src/**/*.spec.{ts,tsx}',
        'src/**/__tests__/**',
      ],
    },
  },
});
