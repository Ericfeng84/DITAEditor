// ---------------------------------------------------------------------------
// Supply-chain health collector — `pnpm audit --json`.
//
// `pnpm audit` exits non-zero whenever vulnerabilities exist, and some
// registries (e.g. npmmirror) do not expose the advisories bulk endpoint at all.
// Both are normal outcomes: the collector parses stdout and degrades gracefully
// to `{ status: 'skipped', reason }` instead of failing the evaluation.
// ---------------------------------------------------------------------------
import { spawn } from 'node:child_process';
import { REPO_ROOT } from '../packages.mjs';

const AUDIT_TIMEOUT_MS = 20_000;
const SEVERITIES = ['critical', 'high', 'moderate', 'low', 'info'];

/**
 * @param {{ repoRoot?: string, timeoutMs?: number }} [options]
 */
function runAudit({ repoRoot = REPO_ROOT, timeoutMs = AUDIT_TIMEOUT_MS } = {}) {
  return new Promise((resolvePromise) => {
    const child = spawn('pnpm', ['audit', '--json'], {
      cwd: repoRoot,
      shell: process.platform === 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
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
      resolvePromise({ code: null, stdout, stderr: `${stderr}${String(error)}`, timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolvePromise({ code, stdout, stderr, timedOut });
    });
  });
}

/**
 * @param {string} stderr
 * @param {string} stdout
 */
function classifyReason(stderr, stdout) {
  const haystack = `${stderr}\n${stdout}`;
  if (/ERR_PNPM_AUDIT_ENDPOINT_NOT_EXISTS/i.test(haystack)) {
    return '当前 npm registry 未提供 audit advisories 端点（ERR_PNPM_AUDIT_ENDPOINT_NOT_EXISTS）';
  }
  if (/ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|network|socket hang up/i.test(haystack)) {
    return '网络不可达或请求超时，已跳过供应链审计';
  }
  return haystack.trim().split('\n').slice(0, 3).join(' ').slice(0, 300) || 'pnpm audit 未返回可解析的 JSON';
}

/**
 * @param {any} json
 */
function extractAdvisories(json) {
  /** @type {any[]} */
  const advisories = [];

  if (json?.advisories && typeof json.advisories === 'object') {
    for (const [id, advisory] of Object.entries(json.advisories)) {
      advisories.push({
        id: String(advisory?.id ?? id),
        name: advisory?.module_name ?? advisory?.name ?? 'unknown',
        severity: String(advisory?.severity ?? 'unknown').toLowerCase(),
        title: advisory?.title ?? '',
        url: advisory?.url ?? '',
        vulnerableVersions: advisory?.vulnerable_versions ?? '',
        patchedVersions: advisory?.patched_versions ?? '',
      });
    }
  }

  if (Array.isArray(json?.actions)) {
    for (const action of json.actions) {
      for (const resolution of action?.resolves ?? []) {
        advisories.push({
          id: String(resolution?.id ?? ''),
          name: resolution?.path ?? action?.module ?? 'unknown',
          severity: String(action?.severity ?? 'unknown').toLowerCase(),
          title: action?.module ?? '',
          url: '',
          vulnerableVersions: action?.target ?? '',
          patchedVersions: '',
        });
      }
    }
  }

  return advisories;
}

/**
 * @param {{ skipNetwork?: boolean, repoRoot?: string }} [options]
 */
export async function collectDepsHealth({ skipNetwork = false, repoRoot = REPO_ROOT } = {}) {
  if (skipNetwork) {
    return {
      status: 'skipped',
      generatedAt: new Date().toISOString(),
      reason: '已通过 --skip-network 跳过供应链审计',
      critical: 0,
      high: 0,
      moderate: 0,
      low: 0,
      info: 0,
      total: 0,
      advisories: [],
    };
  }

  const result = await runAudit({ repoRoot });
  if (result.timedOut) {
    return {
      status: 'skipped',
      generatedAt: new Date().toISOString(),
      reason: `pnpm audit 超时（>${AUDIT_TIMEOUT_MS / 1000}s），已跳过`,
      critical: 0,
      high: 0,
      moderate: 0,
      low: 0,
      info: 0,
      total: 0,
      advisories: [],
    };
  }

  /** @type {any} */
  let json = null;
  const stdout = result.stdout.trim();
  if (stdout.startsWith('{') || stdout.startsWith('[')) {
    try {
      json = JSON.parse(stdout);
    } catch {
      json = null;
    }
  }

  if (!json || json.error) {
    return {
      status: 'skipped',
      generatedAt: new Date().toISOString(),
      reason: json?.error?.message ? `${json.error.code ?? 'AUDIT_ERROR'}: ${json.error.message}` : classifyReason(result.stderr, result.stdout),
      exitCode: result.code,
      critical: 0,
      high: 0,
      moderate: 0,
      low: 0,
      info: 0,
      total: 0,
      advisories: [],
    };
  }

  const advisories = extractAdvisories(json);
  /** @type {Record<string, number>} */
  const counts = { critical: 0, high: 0, moderate: 0, low: 0, info: 0 };
  for (const advisory of advisories) {
    if (counts[advisory.severity] === undefined) counts[advisory.severity] = 0;
    counts[advisory.severity] += 1;
  }
  // `metadata.vulnerabilities` is authoritative when present (npm v7 shape).
  for (const severity of SEVERITIES) {
    const fromMetadata = json?.metadata?.vulnerabilities?.[severity];
    if (typeof fromMetadata === 'number') counts[severity] = fromMetadata;
  }
  const totalFromMetadata = json?.metadata?.vulnerabilities?.total;
  const total = typeof totalFromMetadata === 'number' ? totalFromMetadata : advisories.length;

  return {
    status: 'ok',
    generatedAt: new Date().toISOString(),
    exitCode: result.code,
    critical: counts.critical ?? 0,
    high: counts.high ?? 0,
    moderate: counts.moderate ?? 0,
    low: counts.low ?? 0,
    info: counts.info ?? 0,
    total,
    advisories: advisories
      .filter((advisory) => advisory.severity === 'critical' || advisory.severity === 'high')
      .sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity))
      .slice(0, 20),
    stderr: result.stderr.trim().slice(0, 1000),
  };
}
