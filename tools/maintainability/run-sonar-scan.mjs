#!/usr/bin/env node
// ---------------------------------------------------------------------------
// SonarQube scanner wrapper.
//
//   pnpm audit:sonar:scan              run the scan
//   pnpm audit:sonar:scan --dry-run    validate prerequisites, print the command
//   pnpm audit:sonar:scan --help       usage
//
// The scan reuses the raw reports produced by `pnpm audit:maintainability`
// (ESLint JSON + per-package LCOV) so SonarQube sees exactly the same data as
// the CLI evaluation — no second, differently-configured lint run.
// ---------------------------------------------------------------------------
import { execFile, spawn } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';

import { PACKAGES, REPO_ROOT, toRepoRelativePath } from './packages.mjs';

const execFileAsync = promisify(execFile);

const DEFAULT_HOST_URL = 'http://127.0.0.1:9000';
const SCANNER_IMAGE = 'sonarsource/sonar-scanner-cli:latest';
const ESLINT_REPORT = 'reports/maintainability/raw/eslint.json';
const MIN_LCOV_BYTES = 32;

const HELP = `SonarQube 扫描包装器（复用可维护性评估产物）

用法:
  node tools/maintainability/run-sonar-scan.mjs [options]

选项:
  --dry-run            只做前置校验并打印将执行的 docker 命令，不真正扫描
  --host <url>         覆盖 SONAR_HOST_URL（默认 ${DEFAULT_HOST_URL}）
  --no-health-check    跳过 SonarQube 健康检查（离线预演时使用）
  --help, -h           显示帮助

环境变量:
  SONAR_TOKEN          SonarQube 用户令牌（必填，--dry-run 时仅校验非空）
  SONAR_HOST_URL       SonarQube 地址（默认 ${DEFAULT_HOST_URL}）

前置条件:
  1. 已运行 pnpm audit:maintainability，生成 ${ESLINT_REPORT}
  2. 每个包存在非空 coverage/lcov.info
  3. 本地 Docker 可用，SonarQube 容器已通过 pnpm audit:sonar:up 启动

说明:
  在 macOS / Windows 上，localhost 会被替换为 host.docker.internal，
  以便容器内的 scanner 能访问宿主机上的 SonarQube。
`;

/**
 * @param {string[]} argv
 */
function parseArgs(argv) {
  const options = { dryRun: false, help: false, healthCheck: true, host: process.env.SONAR_HOST_URL || DEFAULT_HOST_URL };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--no-health-check') options.healthCheck = false;
    else if (arg === '--host') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error('--host 需要一个 URL');
      options.host = value;
      index += 1;
    } else if (arg.startsWith('--host=')) {
      options.host = arg.slice('--host='.length);
    } else if (arg.startsWith('-')) {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    }
  }
  return options;
}

/** @param {string} url */
function hostForDocker(url) {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return url;
  return url.replace(/\/\/(localhost|127\.0\.0\.1)([:/])/, '//host.docker.internal$2');
}

/** @param {string} hostUrl */
async function checkSonarHealth(hostUrl) {
  const endpoint = `${hostUrl.replace(/\/$/, '')}/api/system/status`;
  try {
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return { ok: false, detail: `HTTP ${response.status} — ${endpoint}` };
    const body = await response.json().catch(() => ({}));
    const status = body?.status ?? 'UNKNOWN';
    return {
      ok: status === 'UP',
      detail: `status=${status} — ${endpoint}`,
      status,
    };
  } catch (error) {
    return {
      ok: false,
      detail: `${endpoint} 不可达（${error instanceof Error ? error.message : String(error)}）`,
    };
  }
}

async function checkDocker() {
  try {
    const { stdout } = await execFileAsync('docker', ['--version'], { timeout: 10_000 });
    return { ok: true, detail: stdout.trim() };
  } catch {
    return { ok: false, detail: '未找到可用的 docker CLI' };
  }
}

/**

 * @param {string} filePath
 */
async function checkFile(filePath, minBytes = 1) {
  try {
    const absolute = resolve(REPO_ROOT, filePath);
    const content = await readFile(absolute);
    if (content.byteLength < minBytes) {
      return { ok: false, detail: `${filePath} 为空（${content.byteLength} 字节）` };
    }
    return { ok: true, detail: `${filePath}（${(content.byteLength / 1024).toFixed(1)} KB）` };
  } catch {
    return { ok: false, detail: `${filePath} 不存在` };
  }
}

async function checkSonarProperties() {
  try {
    const content = await readFile(resolve(REPO_ROOT, 'sonar-project.properties'), 'utf8');
    return { ok: content.includes('sonar.projectKey='), detail: 'sonar-project.properties 可读' };
  } catch {
    return { ok: false, detail: 'sonar-project.properties 不存在' };
  }
}

/**
 * @param {string} token
 */
function tokenLooksValid(token) {
  if (!token) return { ok: false, detail: 'SONAR_TOKEN 未设置' };
  if (/^(your|change|replace|xxx|placeholder)/i.test(token) || token.length < 20) {
    return { ok: false, detail: 'SONAR_TOKEN 看起来是占位符或长度不足（<20 字符）' };
  }
  return { ok: true, detail: `SONAR_TOKEN 已设置（${token.slice(0, 4)}…${token.slice(-4)}）` };
}

/**
 * @param {{ hostUrl: string, token: string }} input
 */
function dockerArgs({ hostUrl, token }) {
  return [
    'run',
    '--rm',
    '-v',
    `${REPO_ROOT}:/usr/src`,
    '-w',
    '/usr/src',
    SCANNER_IMAGE,
    '-Dsonar.host.url=' + hostForDocker(hostUrl),
    '-Dsonar.login=' + token,
  ];
}

function printResults(results) {
  const ok = results.filter((result) => result.status === 'pass');
  const failed = results.filter((result) => result.status === 'fail');
  const warned = results.filter((result) => result.status === 'warn');
  console.log('');
  console.log('── SonarQube 前置校验 ───────────────────────────────────────');
  for (const result of results) {
    const icon = result.status === 'pass' ? '✓' : result.status === 'warn' ? '!' : '✗';
    console.log(`  ${icon} ${result.label}: ${result.detail}`);
  }
  console.log(`  结果: ${ok.length} 通过 · ${warned.length} 警告 · ${failed.length} 失败`);
  console.log('────────────────────────────────────────────────────────────');
  return failed.length === 0;
}

async function main() {
  const started = Date.now();
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(HELP);
    return;
  }

  const hostUrl = options.host.replace(/\/$/, '');
  const token = process.env.SONAR_TOKEN ?? '';
  /** @type {{ label: string, status: 'pass'|'warn'|'fail', detail: string }[]} */
  const results = [];

  const tokenCheck = tokenLooksValid(token);
  results.push({ label: 'SONAR_TOKEN', status: tokenCheck.ok ? 'pass' : 'fail', detail: tokenCheck.detail });

  const properties = await checkSonarProperties();
  results.push({ label: '项目配置', status: properties.ok ? 'pass' : 'fail', detail: properties.detail });

  results.push({ label: 'ESLint 报告', ...(await translate(await checkFile(ESLINT_REPORT))) });

  let lcovMissing = [];
  let lcovEmpty = [];
  for (const pkg of PACKAGES) {
    const path = `${pkg.dir}/coverage/lcov.info`;
    const check = await checkFile(path, MIN_LCOV_BYTES);
    if (!check.ok) {
      if (/不存在/.test(check.detail)) lcovMissing.push(pkg.id);
      else lcovEmpty.push(pkg.id);
    }
  }
  results.push({
    label: 'LCOV 报告',
    status: lcovMissing.length === 0 && lcovEmpty.length === 0 ? 'pass' : 'fail',
    detail:
      lcovMissing.length === 0 && lcovEmpty.length === 0
        ? `5 个包均存在非空 coverage/lcov.info`
        : [
            lcovMissing.length ? `缺失: ${lcovMissing.join(', ')}` : '',
            lcovEmpty.length ? `为空: ${lcovEmpty.join(', ')}` : '',
          ]
            .filter(Boolean)
            .join('；') + '（请先运行 pnpm audit:maintainability）',
  });

  const docker = await checkDocker();
  results.push({ label: 'Docker', status: docker.ok ? 'pass' : 'fail', detail: docker.detail });

  if (options.healthCheck) {
    const health = await checkSonarHealth(hostUrl);
    results.push({
      label: 'SonarQube 健康',
      status: health.ok ? 'pass' : 'warn',
      detail: `${health.detail}${health.ok ? '' : '（可先执行 pnpm audit:sonar:up）'}`,
    });
  } else {
    results.push({ label: 'SonarQube 健康', status: 'warn', detail: '已通过 --no-health-check 跳过' });
  }

  const passed = printResults(results);
  if (!passed) {
    console.error('✖ 前置校验失败，扫描未开始。修复上述 ✗ 项后重试。');
    process.exitCode = 1;
    return;
  }

  const args = dockerArgs({ hostUrl, token });
  const printable = ['docker', ...args.map((arg) => (arg.startsWith('-Dsonar.login=') ? '-Dsonar.login=***' : arg))]
    .map((arg) => (/[\s"']/.test(arg) ? JSON.stringify(arg) : arg))
    .join(' ');

  if (options.dryRun) {
    console.log('');
    console.log('▶ --dry-run：将执行以下命令（token 已脱敏）');
    console.log(`  ${printable}`);
    console.log('');
    console.log(`  宿主 SonarQube: ${hostUrl}`);
    console.log(`  容器内地址   : ${hostForDocker(hostUrl)}`);
    console.log(`  报告目录     : ${toRepoRelativePath(resolve(REPO_ROOT, 'reports/maintainability/raw'))}`);
    console.log('');
    console.log('✔ 预演完成，未启动扫描。');
    return;
  }

  console.log('');
  console.log('▶ 启动 SonarQube 扫描（docker）…');
  console.log(`  ${printable}`);
  console.log('');

  await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn('docker', args, { cwd: REPO_ROOT, stdio: 'inherit' });
    child.on('error', rejectPromise);
    child.on('close', (code) => {
      if (code === 0) resolvePromise(undefined);
      else rejectPromise(new Error(`sonar-scanner 退出码 ${code}`));
    });
  });

  console.log('');
  console.log(`✔ 扫描完成，用时 ${((Date.now() - started) / 1000).toFixed(1)}s。请打开 ${hostUrl}/dashboard 查看结果。`);
}

/**
 * @param {{ ok: boolean, detail: string }} check
 */
function translate(check) {
  return { status: check.ok ? 'pass' : 'fail', detail: check.detail };
}

main().catch((error) => {
  console.error('✖ SonarQube 扫描失败:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});

export { hostForDocker, parseArgs, tokenLooksValid };
