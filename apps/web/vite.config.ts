import { defineConfig, type Plugin } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * slimdom-sax-parser imports `Readable` from Node's `stream` module for its unused `async()` helper.
 * Provide a zero-overhead browser stub so `@dita/core`'s synchronous parser runs cleanly in the browser.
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

/**
 * Version stamped into the bundle. A release build passes the tag it ships (`RELEASE_VERSION`), so
 * `v1.9.0` here and the Git tag can never drift; otherwise `apps/web/package.json` is the source.
 */
function resolveAppVersion(): string {
  const override = (process.env.VITE_APP_VERSION ?? process.env.RELEASE_VERSION ?? '')
    .trim()
    .replace(/^v/i, '');
  if (override) return override;
  const pkgPath = fileURLToPath(new URL('./package.json', import.meta.url));
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string };
  return (pkg.version ?? '0.0.0').trim().replace(/^v/i, '');
}

const appVersion = resolveAppVersion();

export default defineConfig({
  base: process.env.VITE_BASE ?? '/',
  plugins: [browserStreamStubPlugin(), tailwindcss(), react()],
  define: {
    // Read by `apps/web/src/lib/app-version.ts`; also what Vitest sees, so tests assert real values.
    'import.meta.env.VITE_APP_VERSION': JSON.stringify(appVersion),
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
    },
  },
  test: {
    // Node's `navigator.language` is `en-US`; pin the UI locale so existing assertions stay
    // written against the zh-CN default. Individual tests switch locale when they need English.
    setupFiles: ['./test/setup-dom.ts', './test/setup-locale.ts'],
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
          if (
            id.includes('node_modules/react-arborist/') ||
            id.includes('node_modules/react-dnd') ||
            id.includes('node_modules/react-window')
          ) {
            return 'vendor-tree';
          }
          if (
            id.includes('node_modules/slimdom') ||
            id.includes('node_modules/fontoxpath')
          ) {
            return 'vendor-xml-core';
          }
          if (
            id.includes('node_modules/@assistant-ui/') ||
            id.includes('node_modules/assistant-stream/') ||
            id.includes('node_modules/react-markdown/') ||
            id.includes('node_modules/remark-') ||
            id.includes('node_modules/mdast-') ||
            id.includes('node_modules/micromark') ||
            id.includes('node_modules/unified/')
          ) {
            return 'vendor-ai-ui';
          }
          if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/')) {
            return 'vendor-react';
          }
          return undefined;
        },
      },
    },
  },
});
