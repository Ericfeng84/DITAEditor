// ---------------------------------------------------------------------------
// DITAEditor — product package registry for the maintainability audit.
//
// Single source of truth for the five packages that take part in
// `pnpm audit:maintainability`. Everything else in the repository (e2e/,
// tools/, scripts/, dita-ot-plugins/) is deliberately out of scope, mirroring
// `eslint.config.mjs`, `.jscpd.json`, `.dependency-cruiser.mjs` and `knip.json`.
// ---------------------------------------------------------------------------
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Absolute path of `tools/maintainability/`. */
export const TOOLS_DIR = dirname(fileURLToPath(import.meta.url));

/** Absolute path of the repository root (two levels above this file). */
export const REPO_ROOT = resolve(TOOLS_DIR, '..', '..');

/**
 * The five product packages, in dependency order (bottom of the graph first).
 *
 * @typedef {object} ProductPackage
 * @property {string} id       short id used in reports and CLI filters (`dita-core`)
 * @property {string} name     package name (`@dita/core`)
 * @property {string} dir      repo-relative POSIX directory
 * @property {string} srcDir   repo-relative POSIX source directory used by every collector
 * @property {string} role     one-line responsibility summary (Chinese, for the report)
 */

/** @type {readonly ProductPackage[]} */
export const PACKAGES = Object.freeze([
  {
    id: 'dita-core',
    name: '@dita/core',
    dir: 'packages/dita-core',
    srcDir: 'packages/dita-core/src',
    role: '同构 DITA 1.3 XML / ProseMirror / CALS / AI / 翻译内核',
  },
  {
    id: 'api',
    name: '@dita/api',
    dir: 'apps/api',
    srcDir: 'apps/api/src',
    role: 'Fastify REST/SSE API、Git Worktree、SQLite 草稿层、DITA-OT 发布与导入 Agent',
  },
  {
    id: 'web',
    name: '@dita/web',
    dir: 'apps/web',
    srcDir: 'apps/web/src',
    role: 'React 19 双模编辑器、工作台、发布与双语审校界面',
  },
  {
    id: 'desktop',
    name: '@dita/desktop',
    dir: 'apps/desktop',
    srcDir: 'apps/desktop/src',
    role: 'Electron 35 桌面端壳层与首次启动组件引导',
  },
  {
    id: 'site',
    name: '@dita/site',
    dir: 'apps/site',
    srcDir: 'apps/site/src',
    role: 'Astro 5 官网、浏览器 DITA 沙箱与双语文档站',
  },
]);

/** Repo-relative POSIX source directories, in declaration order. */
export const SOURCE_DIRS = Object.freeze(PACKAGES.map((pkg) => pkg.srcDir));

/** Convert an OS-specific path to POSIX separators. */
export function toPosixPath(value) {
  return String(value).split(sep).join('/');
}

/**
 * Normalise any absolute / repo-relative (POSIX or Windows) path to a
 * repo-relative POSIX path. Paths outside the repository are returned as-is
 * (POSIX-normalised) so callers can detect them.
 *
 * @param {string} filePath
 * @returns {string}
 */
export function toRepoRelativePath(filePath) {
  if (typeof filePath !== 'string' || filePath.length === 0) return '';
  const raw = filePath.replace(/\\/g, '/');
  if (!isAbsolute(raw) && !/^[A-Za-z]:\//.test(raw)) {
    return raw.replace(/^\.\//, '').replace(/\/{2,}/g, '/');
  }
  const rel = relative(REPO_ROOT, raw).replace(/\\/g, '/');
  return rel;
}

/**
 * Resolve the owning product package for a file path.
 *
 * Handles absolute paths (POSIX and Windows) as well as repo-relative paths in
 * either separator style, and also accepts a bare `@dita/xxx` package name.
 *
 * @param {string} filePath
 * @returns {ProductPackage | null}
 */
export function resolvePackageByPath(filePath) {
  if (typeof filePath !== 'string' || filePath.length === 0) return null;
  const trimmed = filePath.trim();
  const byName = PACKAGES.find((pkg) => pkg.name === trimmed);
  if (byName) return byName;

  const rel = toRepoRelativePath(trimmed);
  for (const pkg of PACKAGES) {
    if (rel === pkg.dir || rel === pkg.srcDir) return pkg;
    if (rel.startsWith(`${pkg.dir}/`)) return pkg;
  }
  return null;
}

/**
 * @param {string} id
 * @returns {ProductPackage | null}
 */
export function packageById(id) {
  return PACKAGES.find((pkg) => pkg.id === id) ?? null;
}

/**
 * Map over the five packages and index the results by package id.
 *
 * @template T
 * @param {(pkg: ProductPackage) => T} fn
 * @returns {Record<string, T>}
 */
export function mapPackages(fn) {
  /** @type {Record<string, T>} */
  const out = {};
  for (const pkg of PACKAGES) out[pkg.id] = fn(pkg);
  return out;
}
