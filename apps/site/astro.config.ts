import { defineConfig } from 'astro/config';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
import react from '@astrojs/react';
import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';

/**
 * `slimdom-sax-parser` imports `Readable` from Node's `stream` module for its unused `async()`
 * helper. Stub it so `@dita/core` runs unchanged inside the browser playground island.
 * Keep in sync with `apps/web/vite.config.ts`.
 */
function browserStreamStubPlugin(): Plugin {
  const virtualId = '\0virtual:stream-stub';
  return {
    name: 'dita-browser-stream-stub',
    enforce: 'pre',
    resolveId(id) {
      if (id === 'stream' || id === 'node:stream') {
        return virtualId;
      }
      return null;
    },
    load(id) {
      if (id === virtualId) {
        return 'export class Readable {} export default { Readable };';
      }
      return null;
    },
  };
}

/** Lowercase the host so `github.repository_owner` casing never leaks into canonicals. */
function normaliseOrigin(value: string): string {
  try {
    const url = new URL(value);
    url.hostname = url.hostname.toLowerCase();
    return url.toString().replace(/\/$/, '');
  } catch {
    return value.replace(/\/$/, '');
  }
}

const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function normalizeReleaseVersion(value: string | undefined): string | null {
  const trimmed = (value ?? '').trim().replace(/^v/i, '');
  return SEMVER_PATTERN.test(trimmed) ? trimmed : null;
}

/**
 * Release version for the public site: CI injects `RELEASE_VERSION` from the GitHub Release tag;
 * local builds fall back to the root `package.json`. The config may be bundled, so probe the
 * config directory first and then the working directory instead of trusting one path shape.
 */
function readRootPackageVersion(): string | null {
  const candidates = new Set<string>();
  try {
    candidates.add(resolve(dirname(fileURLToPath(import.meta.url)), '../../package.json'));
  } catch {
    // `import.meta.url` can be a data: URL while the config is bundled.
  }
  candidates.add(resolve(process.cwd(), '../../package.json'));
  candidates.add(resolve(process.cwd(), 'package.json'));
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      const parsed = JSON.parse(readFileSync(candidate, 'utf8')) as { version?: string };
      const version = normalizeReleaseVersion(parsed.version);
      if (version) return version;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

const releaseVersion =
  normalizeReleaseVersion(process.env.RELEASE_VERSION) ??
  normalizeReleaseVersion(process.env.SITE_RELEASE_VERSION) ??
  readRootPackageVersion() ??
  '0.0.0';

const site = normaliseOrigin(process.env.SITE_URL ?? 'https://ditaeditor.dev');
// GitHub Pages project sites live under https://<user>.github.io/<repo>, so allow a sub-path base.
const base = process.env.SITE_BASE ?? '/';

export default defineConfig({
  site,
  base,
  output: 'static',
  trailingSlash: 'ignore',
  integrations: [
    react(),
    sitemap({
      // Emit xhtml:link alternates so search engines pair the zh/en twins.
      i18n: { defaultLocale: 'zh', locales: { zh: 'zh-CN', en: 'en' } },
    }),
  ],
  i18n: {
    defaultLocale: 'zh',
    locales: ['zh', 'en'],
    routing: { prefixDefaultLocale: false },
  },
  markdown: {
    shikiConfig: {
      theme: 'github-dark',
      wrap: false,
    },
  },
  vite: {
    define: {
      __DITA_RELEASE_VERSION__: JSON.stringify(releaseVersion),
    },
    plugins: [browserStreamStubPlugin(), tailwindcss()],
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules/@codemirror/') || id.includes('node_modules/@lezer/')) {
              return 'vendor-codemirror';
            }
            if (id.includes('node_modules/prosemirror-')) {
              return 'vendor-prosemirror';
            }
            if (id.includes('node_modules/slimdom') || id.includes('node_modules/fontoxpath')) {
              return 'vendor-xml-core';
            }
            if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/')) {
              return 'vendor-react';
            }
            return undefined;
          },
        },
      },
    },
  },
});
