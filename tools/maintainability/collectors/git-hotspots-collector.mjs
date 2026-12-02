// ---------------------------------------------------------------------------
// Git evolution-hotspot collector.
//
// Parses `git log --numstat` for the five `src/` trees (full history and the
// last 90 days) and joins churn with SLOC + ESLint complexity to rank
// evolution hotspots (Churn × Complexity × Size), compute bus factor and
// temporal logical coupling (file pairs co-changed in commits touching ≤ 25
// files).
// ---------------------------------------------------------------------------
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

import { PACKAGES, REPO_ROOT, SOURCE_DIRS, resolvePackageByPath, toRepoRelativePath } from '../packages.mjs';
import { round } from './sloc-collector.mjs';

const WINDOW_DAYS = 90;
const MAX_COUPLING_FILES = 25;
const MAX_PAIRS_PER_COMMIT = 300;
const MIN_COUPLING_COUNT = 3;

/**
 * @param {string} commitDate ISO string
 * @param {number} nowMs
 */
function withinWindow(commitDate, nowMs) {
  const time = Date.parse(commitDate);
  return Number.isFinite(time) && nowMs - time <= WINDOW_DAYS * 24 * 60 * 60 * 1000;
}

/**
 * @param {{ repoRoot: string, since?: string | null, timeoutMs?: number }} options
 */
function readGitLog({ repoRoot, timeoutMs = 120_000 }) {
  return new Promise((resolvePromise) => {
    const args = [
      'log',
      '--numstat',
      '--format=%x1e%H%x1f%an%x1f%aI',
      '--',
      ...SOURCE_DIRS,
    ];
    const child = spawn('git', args, { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolvePromise({ ok: false, stdout, error: String(error), timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolvePromise({ ok: code === 0, stdout, error: stderr.trim(), code, timedOut });
    });
  });
}

/**
 * @param {string} raw git log stdout
 */
export function parseGitLog(raw) {
  /** @type {{ hash: string, author: string, date: string, files: { path: string, added: number, deleted: number }[] }[]} */
  const commits = [];
  for (const record of raw.split('\u001e')) {
    const trimmed = record.replace(/^\n+/, '');
    if (!trimmed.trim()) continue;
    const [header, ...bodyLines] = trimmed.split('\n');
    const [hash, author, date] = header.split('\u001f');
    if (!hash || !date) continue;
    /** @type {{ path: string, added: number, deleted: number }[]} */
    const files = [];
    for (const line of bodyLines) {
      if (!line.trim()) continue;
      const parts = line.split('\t');
      if (parts.length < 3) continue;
      const [addedRaw, deletedRaw, ...pathParts] = parts;
      const filePath = pathParts.join('\t');
      if (!filePath || filePath.includes('=>')) continue;
      const added = Number.parseInt(addedRaw, 10);
      const deleted = Number.parseInt(deletedRaw, 10);
      files.push({
        path: toRepoRelativePath(filePath.trim()),
        added: Number.isFinite(added) ? added : 0,
        deleted: Number.isFinite(deleted) ? deleted : 0,
      });
    }
    commits.push({ hash, author: author ?? 'unknown', date, files });
  }
  return commits;
}

/**
 * @param {{ repoRoot?: string, sloc?: any, eslint?: any, now?: number }} [options]
 */
export async function collectGitHotspots({ repoRoot = REPO_ROOT, sloc, eslint, coverage, now = Date.now() } = {}) {
  const log = await readGitLog({ repoRoot });
  if (!log.ok) {
    return {
      status: 'failed',
      generatedAt: new Date().toISOString(),
      error: log.error || 'git log failed',
      windowDays: WINDOW_DAYS,
      totalCommits: 0,
      packages: {},
      topHotspots: [],
      temporalCoupling: [],
    };
  }

  const commits = parseGitLog(log.stdout);
  const currentFiles = new Set(Object.keys(sloc?.files ?? {}));
  const eslintFiles = eslint?.fileStats ?? {};
  /** @type {Map<string, number>} */
  const coverageFiles = new Map();
  for (const pkgCoverage of Object.values(coverage?.packages ?? {})) {
    for (const file of pkgCoverage?.files ?? []) {
      if (file?.path) coverageFiles.set(file.path, file.linesPct);
    }
  }

  /** @type {Map<string, { path: string, commits: number, commits90d: number, linesAdded: number, linesDeleted: number, linesChanged: number, authors: Set<string>, lastCommit: string }>} */
  const fileStats = new Map();
  /** @type {Map<string, number>} */
  const pairCounts = new Map();
  let couplingTruncated = false;

  for (const commit of commits) {
    const relevant = commit.files.filter(
      (file) => currentFiles.size === 0 || currentFiles.has(file.path) || resolvePackageByPath(file.path),
    );
    for (const file of relevant) {
      if (!fileStats.has(file.path)) {
        fileStats.set(file.path, {
          path: file.path,
          commits: 0,
          commits90d: 0,
          linesAdded: 0,
          linesDeleted: 0,
          linesChanged: 0,
          authors: new Set(),
          lastCommit: commit.date,
        });
      }
      const stats = fileStats.get(file.path);
      stats.commits += 1;
      if (withinWindow(commit.date, now)) stats.commits90d += 1;
      stats.linesAdded += file.added;
      stats.linesDeleted += file.deleted;
      stats.linesChanged += file.added + file.deleted;
      stats.authors.add(commit.author);
      if (Date.parse(commit.date) > Date.parse(stats.lastCommit)) stats.lastCommit = commit.date;
    }

    if (relevant.length > 1 && relevant.length <= MAX_COUPLING_FILES) {
      const paths = [...new Set(relevant.map((file) => file.path))].sort();
      let pairs = 0;
      for (let i = 0; i < paths.length && pairs < MAX_PAIRS_PER_COMMIT; i += 1) {
        for (let j = i + 1; j < paths.length && pairs < MAX_PAIRS_PER_COMMIT; j += 1) {
          const key = `${paths[i]}\u0000${paths[j]}`;
          pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
          pairs += 1;
        }
      }
      if (pairs >= MAX_PAIRS_PER_COMMIT) couplingTruncated = true;
    }
  }

  /** @type {any[]} */
  const enriched = [];
  for (const stats of fileStats.values()) {
    if (currentFiles.size > 0 && !currentFiles.has(stats.path)) continue;
    const fileSloc = sloc?.files?.[stats.path]?.sloc ?? 0;
    const lint = eslintFiles[stats.path] ?? { warnings: 0, complexity: 0, cognitive: 0 };
    const complexity = Math.max(lint.complexity ?? 0, lint.cognitive ?? 0);
    const churn = stats.commits + stats.linesChanged / 200;
    const hotspotScore = churn * (1 + (lint.warnings ?? 0)) * (fileSloc / 100);
    enriched.push({
      path: stats.path,
      packageId: resolvePackageByPath(stats.path)?.id ?? 'root',
      commits: stats.commits,
      commits90d: stats.commits90d,
      linesAdded: stats.linesAdded,
      linesDeleted: stats.linesDeleted,
      linesChanged: stats.linesChanged,
      authors: stats.authors.size,
      authorNames: [...stats.authors].slice(0, 10),
      lastCommit: stats.lastCommit,
      sloc: fileSloc,
      warnings: lint.warnings ?? 0,
      complexity,
      cognitive: lint.cognitive ?? 0,
      coveragePct: coverageFiles.has(stats.path) ? coverageFiles.get(stats.path) : null,
      hotspotScore: round(hotspotScore),
    });
  }

  /** @type {Record<string, any>} */
  const packages = {};
  for (const pkg of PACKAGES) {
    const files = enriched.filter((file) => file.packageId === pkg.id);
    const byCommits = [...files].sort((a, b) => b.commits - a.commits || b.linesChanged - a.linesChanged);
    const byDensity = [...files].sort(
      (a, b) => b.warnings / Math.max(1, b.sloc) - a.warnings / Math.max(1, a.sloc),
    );
    const churnCut = Math.max(1, Math.ceil(files.length * 0.2));
    const churnTop = new Set(byCommits.slice(0, churnCut).map((file) => file.path));
    const complexityTop = new Set(byDensity.slice(0, churnCut).map((file) => file.path));
    const hotspotFiles = files.filter((file) => churnTop.has(file.path) && complexityTop.has(file.path));
    packages[pkg.id] = {
      id: pkg.id,
      fileCount: files.length,
      trackedFileCount: byCommits.length,
      hotspotCount: hotspotFiles.length,
      hotspotRatio: files.length > 0 ? round((hotspotFiles.length / files.length) * 100) : 0,
      hotspotFiles: hotspotFiles
        .sort((a, b) => b.hotspotScore - a.hotspotScore)
        .slice(0, 20)
        .map((file) => file.path),
      topHotspots: [...files].sort((a, b) => b.hotspotScore - a.hotspotScore).slice(0, 10),
      avgCommits: files.length > 0 ? round(files.reduce((sum, file) => sum + file.commits, 0) / files.length) : 0,
      avgLinesChanged:
        files.length > 0 ? round(files.reduce((sum, file) => sum + file.linesChanged, 0) / files.length) : 0,
      singleAuthorFiles: files.filter((file) => file.authors === 1).length,
      singleAuthorRatio: files.length > 0 ? round((files.filter((file) => file.authors === 1).length / files.length) * 100) : 0,
    };
  }

  const topHotspots = [...enriched].sort((a, b) => b.hotspotScore - a.hotspotScore).slice(0, 20);

  /** @type {{ firstFile: string, secondFile: string, commits: number, firstPackage: string | null, secondPackage: string | null }[]} */
  const temporalCoupling = [];
  for (const [key, count] of pairCounts) {
    if (count < MIN_COUPLING_COUNT) continue;
    const [firstFile, secondFile] = key.split('\u0000');
    if (!currentFiles.has(firstFile) || !currentFiles.has(secondFile)) continue;
    temporalCoupling.push({
      firstFile,
      secondFile,
      commits: count,
      firstPackage: resolvePackageByPath(firstFile)?.id ?? null,
      secondPackage: resolvePackageByPath(secondFile)?.id ?? null,
    });
  }
  temporalCoupling.sort((a, b) => b.commits - a.commits);

  const allFiles = enriched;
  const byCommits = [...allFiles].sort((a, b) => b.commits - a.commits);
  const byDensity = [...allFiles].sort(
    (a, b) => b.warnings / Math.max(1, b.sloc) - a.warnings / Math.max(1, a.sloc),
  );
  const repoChurnCut = Math.max(1, Math.ceil(allFiles.length * 0.2));
  const repoChurnTop = new Set(byCommits.slice(0, repoChurnCut).map((file) => file.path));
  const repoComplexityTop = new Set(byDensity.slice(0, repoChurnCut).map((file) => file.path));
  const repoHotspotCount = allFiles.filter((file) => repoChurnTop.has(file.path) && repoComplexityTop.has(file.path)).length;

  return {
    status: 'collected',
    generatedAt: new Date().toISOString(),
    windowDays: WINDOW_DAYS,
    totalCommits: commits.length,
    couplingTruncated,
    commitWindow: commits.length > 0 ? { first: commits[commits.length - 1].date, last: commits[0].date } : null,
    fileCount: allFiles.length,
    hotspotCount: repoHotspotCount,
    hotspotRatio: allFiles.length > 0 ? round((repoHotspotCount / allFiles.length) * 100) : 0,
    avgCommits: allFiles.length > 0 ? round(allFiles.reduce((sum, file) => sum + file.commits, 0) / allFiles.length) : 0,
    singleAuthorFiles: allFiles.filter((file) => file.authors === 1).length,
    topHotspots,
    temporalCoupling: temporalCoupling.slice(0, 30),
    temporalCouplingTotal: temporalCoupling.length,
    packages,
  };
}
