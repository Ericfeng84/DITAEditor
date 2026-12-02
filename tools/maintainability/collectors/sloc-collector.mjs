// ---------------------------------------------------------------------------
// SLOC collector — file counts, physical lines, source lines and comments.
//
// Scope: `src/**/*.{ts,tsx,astro,js,mjs}` in the five product packages, with
// declarations/tests/specs and build output excluded. Comment handling is a
// small character scanner (line / block comments, single / double / template
// strings) so that `//` inside a string is not counted as a comment and a
// multi-line block comment is attributed to every line it covers.
// ---------------------------------------------------------------------------
import { readdir, readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';

import { PACKAGES, REPO_ROOT, toRepoRelativePath } from '../packages.mjs';

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.astro', '.js', '.mjs', '.jsx', '.cjs']);
const EXCLUDED_DIRS = new Set(['dist', 'coverage', 'node_modules', '.turbo', '.astro', '.vite']);
const EXCLUDED_FILE = /\.(d\.ts|test\.[cm]?[jt]sx?|spec\.[cm]?[jt]sx?)$/i;

/**
 * @param {string} name
 * @returns {boolean}
 */
function isSourceFile(name) {
  if (EXCLUDED_FILE.test(name)) return false;
  return SOURCE_EXTENSIONS.has(extname(name).toLowerCase());
}

/**
 * Recursively collect source files below `dir` (absolute paths).
 *
 * @param {string} dir
 * @param {string[]} [out]
 * @returns {Promise<string[]>}
 */
async function walkSourceFiles(dir, out = []) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      await walkSourceFiles(join(dir, entry.name), out);
      continue;
    }
    if (entry.isFile() && isSourceFile(entry.name)) out.push(join(dir, entry.name));
  }
  return out;
}

/**
 * Classify every physical line as containing code and/or a comment.
 *
 * @param {string} text
 * @returns {{ lines: number, sloc: number, commentLines: number }}
 */
export function analyzeSourceText(text) {
  /** @type {{ code: boolean, comment: boolean }[]} */
  const flags = [{ code: false, comment: false }];
  let state = 'code';
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    const next = text[i + 1];
    const current = flags[flags.length - 1];

    if (char === '\n') {
      if (state === 'line') state = 'code';
      flags.push({ code: false, comment: false });
      continue;
    }

    switch (state) {
      case 'line':
        if (!/\s/.test(char)) current.comment = true;
        break;
      case 'block':
        if (!/\s/.test(char) || char === '*' || char === '/') current.comment = true;
        if (char === '*' && next === '/') {
          state = 'code';
          i += 1;
        }
        break;
      case 'single':
      case 'double':
      case 'template': {
        if (char === '\\') {
          current.code = true;
          i += 1;
        } else if (
          (state === 'single' && char === "'") ||
          (state === 'double' && char === '"') ||
          (state === 'template' && char === '`')
        ) {
          state = 'code';
        } else if (!/\s/.test(char)) {
          current.code = true;
        }
        break;
      }
      default:
        if (/\s/.test(char)) break;
        if (char === '/' && next === '/') {
          state = 'line';
          current.comment = true;
          i += 1;
        } else if (char === '/' && next === '*') {
          state = 'block';
          current.comment = true;
          i += 1;
        } else {
          current.code = true;
          if (char === "'") state = 'single';
          else if (char === '"') state = 'double';
          else if (char === '`') state = 'template';
        }
        break;
    }
  }

  // A trailing newline produces one trailing empty record — not a physical line.
  if (flags.length > 1 && flags[flags.length - 1].code === false && flags[flags.length - 1].comment === false) {
    flags.pop();
  }

  let sloc = 0;
  let commentLines = 0;
  for (const flag of flags) {
    if (flag.code) sloc += 1;
    if (flag.comment) commentLines += 1;
  }
  return { lines: flags.length, sloc, commentLines };
}

/**
 * @param {number[]} values
 * @param {number} fallback
 */
function average(values, fallback = 0) {
  if (values.length === 0) return fallback;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/**
 * @param {number} value
 * @param {number} digits
 */
export function round(value, digits = 2) {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * Collect SLOC metrics for every product package.
 *
 * @param {{ repoRoot?: string }} [options]
 * @returns {Promise<{
 *   generatedAt: string,
 *   totals: {
 *     fileCount: number, totalLines: number, sloc: number, commentLines: number,
 *     commentRatio: number, avgFileLines: number, maxFileLines: number,
 *     giantFiles500: number, giantFiles1000: number
 *   },
 *   packages: Record<string, any>,
 *   files: Record<string, { packageId: string, totalLines: number, sloc: number, commentLines: number }>
 * }>}
 */
export async function collectSloc({ repoRoot = REPO_ROOT } = {}) {
  /** @type {Record<string, { packageId: string, totalLines: number, sloc: number, commentLines: number }>} */
  const files = {};
  /** @type {Record<string, any>} */
  const packages = {};

  for (const pkg of PACKAGES) {
    const srcDir = resolve(repoRoot, pkg.srcDir);
    const absoluteFiles = await walkSourceFiles(srcDir);
    /** @type {{ path: string, totalLines: number, sloc: number, commentLines: number }[]} */
    const packageFiles = [];

    for (const absoluteFile of absoluteFiles) {
      let text = '';
      try {
        text = await readFile(absoluteFile, 'utf8');
      } catch {
        continue;
      }
      const relPath = toRepoRelativePath(absoluteFile);
      const stats = analyzeSourceText(text);
      const record = { packageId: pkg.id, totalLines: stats.lines, sloc: stats.sloc, commentLines: stats.commentLines };
      files[relPath] = record;
      packageFiles.push({ path: relPath, ...record });
    }

    const totalLines = packageFiles.reduce((sum, file) => sum + file.totalLines, 0);
    const sloc = packageFiles.reduce((sum, file) => sum + file.sloc, 0);
    const commentLines = packageFiles.reduce((sum, file) => sum + file.commentLines, 0);
    const sortedBySloc = [...packageFiles].sort((a, b) => b.sloc - a.sloc || a.path.localeCompare(b.path));
    const maxFile = sortedBySloc[0] ?? { path: '', sloc: 0, totalLines: 0 };

    packages[pkg.id] = {
      id: pkg.id,
      name: pkg.name,
      dir: pkg.dir,
      srcDir: pkg.srcDir,
      role: pkg.role,
      fileCount: packageFiles.length,
      totalLines,
      sloc,
      commentLines,
      commentRatio: totalLines > 0 ? round((commentLines / totalLines) * 100) : 0,
      avgFileLines: round(average(packageFiles.map((file) => file.totalLines))),
      maxFileLines: maxFile.totalLines,
      maxFileSloc: maxFile.sloc,
      maxFile: maxFile.path,
      giantFiles500: sortedBySloc.filter((file) => file.sloc > 500).length,
      giantFiles1000: sortedBySloc.filter((file) => file.sloc > 1000).length,
      giantFileList: sortedBySloc
        .filter((file) => file.sloc > 500)
        .map((file) => ({ path: file.path, sloc: file.sloc, totalLines: file.totalLines })),
      files: sortedBySloc.map((file) => ({ path: file.path, sloc: file.sloc, totalLines: file.totalLines })),
    };
  }

  const allFiles = Object.values(files);
  const totalLines = allFiles.reduce((sum, file) => sum + file.totalLines, 0);
  const sloc = allFiles.reduce((sum, file) => sum + file.sloc, 0);
  const commentLines = allFiles.reduce((sum, file) => sum + file.commentLines, 0);
  const allPackageFiles = Object.values(packages).flatMap((pkg) => pkg.files);
  const maxFile = allPackageFiles.reduce((max, file) => (file.totalLines > max.totalLines ? file : max), {
    path: '',
    totalLines: 0,
    sloc: 0,
  });

  return {
    generatedAt: new Date().toISOString(),
    totals: {
      fileCount: allFiles.length,
      totalLines,
      sloc,
      commentLines,
      commentRatio: totalLines > 0 ? round((commentLines / totalLines) * 100) : 0,
      avgFileLines: round(average(allPackageFiles.map((file) => file.totalLines))),
      maxFileLines: maxFile.totalLines,
      maxFileSloc: maxFile.sloc,
      maxFile: maxFile.path,
      giantFiles500: Object.values(packages).reduce((sum, pkg) => sum + pkg.giantFiles500, 0),
      giantFiles1000: Object.values(packages).reduce((sum, pkg) => sum + pkg.giantFiles1000, 0),
    },
    packages,
    files,
  };
}
