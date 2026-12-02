import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Every suite here boots a real Fastify server, a SQLite database and (for several of them) a
    // Git repository. The Phase 13 overlay/versioning scenarios additionally drive worktrees and a
    // stubbed DITA-OT CLI, so the default 5s ceiling is too tight once files run in parallel.
    testTimeout: 20_000,
    hookTimeout: 20_000,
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
