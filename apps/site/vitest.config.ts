import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

/**
 * Keep unit tests on the same release version the site build uses: `RELEASE_VERSION` /
 * `SITE_RELEASE_VERSION` override root `package.json`, mirroring `astro.config.ts`.
 */
function readReleaseVersion(): string {
  const fromEnv = (process.env.RELEASE_VERSION || process.env.SITE_RELEASE_VERSION || '')
    .trim()
    .replace(/^v/i, '');
  if (/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(fromEnv)) return fromEnv;
  for (const candidate of [
    resolve(process.cwd(), '../../package.json'),
    resolve(process.cwd(), 'package.json'),
  ]) {
    try {
      const parsed = JSON.parse(readFileSync(candidate, 'utf8')) as { version?: string };
      const version = (parsed.version ?? '').trim().replace(/^v/i, '');
      if (/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) return version;
    } catch {
      // try the next candidate
    }
  }
  return '0.0.0';
}

const releaseVersion = readReleaseVersion();

export default defineConfig({
  define: {
    __DITA_RELEASE_VERSION__: JSON.stringify(releaseVersion),
  },
  test: {
    include: ['test/**/*.test.ts'],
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
