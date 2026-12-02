/**
 * Minimal static file server used by the `site-e2e` project (and by Stage 4's sandbox specs).
 *
 * `astro build` emits a plain directory of HTML, so validating it does not need a bundler — only
 * correct MIME types, directory indexes, and the SPA fallback for `/workbench/*` (the workbench
 * sandbox route is client-routed, so a deep link such as `/workbench/manuals/abc` must resolve to
 * the shell instead of a 404).
 */
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.wasm': 'application/wasm',
  '.dita': 'application/xml; charset=utf-8',
  '.ditamap': 'application/xml; charset=utf-8',
};

/** Route prefixes that render client-side and must fall back to their directory shell. */
const DEFAULT_SPA_PREFIXES = ['/workbench'];

export interface StaticServerOptions {
  /** Directory to serve, normally `apps/site/dist`. */
  root: string;
  /** Client-routed prefixes resolved to `<root><prefix>/index.html`, else `<root>/index.html`. */
  spaPrefixes?: string[];
}

export interface StaticServer {
  origin: string;
  port: number;
  close: () => Promise<void>;
}

function mimeFor(filePath: string): string {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

/** Resolves `urlPath` inside `root`, returning null for anything that escapes it. */
function resolveWithinRoot(root: string, urlPath: string): string | null {
  const decoded = decodeURIComponent(urlPath.split('?')[0]?.split('#')[0] ?? '/');
  const candidate = path.resolve(root, `.${decoded.replace(/\/{2,}/g, '/')}`);
  const rootWithSep = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  if (candidate !== root && !candidate.startsWith(rootWithSep)) return null;
  return candidate;
}

function isFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/** Maps a request path to a servable file, applying directory indexes and SPA fallbacks. */
function pickFile(root: string, urlPath: string, spaPrefixes: string[]): string | null {
  const resolved = resolveWithinRoot(root, urlPath);
  if (!resolved) return null;

  if (isFile(resolved)) return resolved;
  if (isFile(path.join(resolved, 'index.html'))) return path.join(resolved, 'index.html');

  const normalised = urlPath.split('?')[0] ?? '/';
  const isSpaRoute = spaPrefixes.some(
    (prefix) => normalised === prefix || normalised.startsWith(`${prefix}/`),
  );
  if (!isSpaRoute) return null;

  const prefix = spaPrefixes.find(
    (candidate) => normalised === candidate || normalised.startsWith(`${candidate}/`),
  );
  if (prefix) {
    const shell = path.join(root, prefix.replace(/^\//, ''), 'index.html');
    if (isFile(shell)) return shell;
  }
  const rootIndex = path.join(root, 'index.html');
  return isFile(rootIndex) ? rootIndex : null;
}

function writeFile(res: ServerResponse, method: string, filePath: string): void {
  res.writeHead(200, {
    'content-type': mimeFor(filePath),
    // No caching: specs assert on freshly built output, and stale HTML hides regressions.
    'cache-control': 'no-store',
    'content-length': statSync(filePath).size,
  });
  if (method === 'HEAD') {
    res.end();
    return;
  }
  createReadStream(filePath).pipe(res);
}

function writeNotFound(res: ServerResponse, root: string, origin: string): void {
  const custom404 = path.join(root, '404.html');
  if (isFile(custom404)) {
    res.writeHead(404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    createReadStream(custom404).pipe(res);
    return;
  }
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
  res.end(`Not found: ${origin}`);
}

/** Starts the server on an ephemeral port; call `close()` in the fixture teardown. */
export async function startStaticServer(options: StaticServerOptions): Promise<StaticServer> {
  const root = path.resolve(options.root);
  if (!existsSync(path.join(root, 'index.html'))) {
    throw new Error(
      `[e2e] static root has no index.html (${root}).\n` +
        '  Build the site first: pnpm --filter @dita/site build',
    );
  }
  const spaPrefixes = options.spaPrefixes ?? DEFAULT_SPA_PREFIXES;

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const method = req.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' });
      res.end();
      return;
    }

    const urlPath = req.url ?? '/';
    const filePath = pickFile(root, urlPath, spaPrefixes);
    if (!filePath) {
      writeNotFound(res, root, urlPath);
      return;
    }
    writeFile(res, method, filePath);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw new Error('[e2e] the static server did not expose a TCP port');
  }

  return {
    origin: `http://127.0.0.1:${address.port}`,
    port: address.port,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}
