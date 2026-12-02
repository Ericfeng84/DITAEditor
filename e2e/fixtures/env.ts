/**
 * Environment loading for the E2E suite.
 *
 * Resolution order (first value wins, `process.env` always wins over a file):
 *   1. the shell that launched Playwright (CI secrets, `DEEPSEEK_API_KEY=… pnpm test:e2e`),
 *   2. `e2e/.env`   — suite-specific overrides, never committed,
 *   3. `<repo>/.env` — the same file the API/web dev servers read, never committed.
 *
 * Nothing here throws at import time: a missing LLM key must only fail the specs that genuinely
 * call a model (`@real-llm`), so the deterministic Stage 1/2 specs stay runnable offline.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadDotenvFile } from 'dotenv';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** `<repo>/e2e` */
export const E2E_DIR = path.resolve(HERE, '..');
/** `<repo>` — the monorepo root, used to locate built bundles and the sample project. */
export const REPO_ROOT = path.resolve(E2E_DIR, '..');
export const E2E_ENV_PATH = path.join(E2E_DIR, '.env');
export const ROOT_ENV_PATH = path.join(REPO_ROOT, '.env');

export const WEB_DIST_DIR = path.join(REPO_ROOT, 'apps', 'web', 'dist');
export const SITE_DIST_DIR = path.join(REPO_ROOT, 'apps', 'site', 'dist');
export const SAMPLE_PROJECT_DIR = path.join(REPO_ROOT, 'samples', 'demo-dita-project');
/** Hand-written fixture documents (full DITA 1.3 syntax, PNG assets) created per spec. */
export const SAMPLE_FILES_DIR = path.join(E2E_DIR, 'fixtures', 'sample-files');
export const DITA_FULL_SYNTAX_DIR = path.join(SAMPLE_FILES_DIR, 'dita-full-syntax');

/** Default per-request timeout for a real model call exercised by the suite. */
export const DEFAULT_LLM_TIMEOUT_MS = 120_000;

let envLoaded = false;

/** Load `e2e/.env` and then `<repo>/.env` without overriding anything already set. */
export function loadEnv(): void {
  if (envLoaded) return;
  envLoaded = true;
  for (const file of [E2E_ENV_PATH, ROOT_ENV_PATH]) {
    if (!existsSync(file)) continue;
    loadDotenvFile({ path: file, override: false, quiet: true });
  }
}

function readString(name: string): string | null {
  loadEnv();
  const raw = process.env[name];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readPositiveInt(name: string, fallback: number): number {
  const raw = readString(name);
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function readFloat(name: string, fallback: number): number {
  const raw = readString(name);
  if (!raw) return fallback;
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export interface LlmConfig {
  baseUrl: string;
  model: string;
  /** `null` when no key is configured — callers decide whether that is fatal. */
  apiKey: string | null;
  hasApiKey: boolean;
  timeoutMs: number;
  maxContextChars: number;
}

/** Primary model configuration (DeepSeek by default, any OpenAI-compatible endpoint works). */
export function readLlmConfig(): LlmConfig {
  const apiKey = readString('DEEPSEEK_API_KEY');
  return {
    baseUrl: readString('DEEPSEEK_BASE_URL') ?? 'https://api.deepseek.com/v1',
    model: readString('DEEPSEEK_MODEL') ?? 'deepseek-chat',
    apiKey,
    hasApiKey: apiKey !== null,
    timeoutMs: readPositiveInt('AI_TIMEOUT_MS', 90_000),
    maxContextChars: readPositiveInt('AI_MAX_CONTEXT_CHARS', 24_000),
  };
}

/**
 * Same as {@link readLlmConfig} but fails loudly with actionable guidance.
 *
 * `specName` is interpolated so the failure tells the reader which spec needs the key.
 */
export function requireLlmConfig(specName: string): LlmConfig & { apiKey: string } {
  const config = readLlmConfig();
  if (!config.apiKey) {
    throw new Error(
      [
        `[e2e] ${specName} needs a real model. DEEPSEEK_API_KEY is not set.`,
        '  Configure it in one of these places (first wins):',
        `    1. shell:  DEEPSEEK_API_KEY=sk-... pnpm test:e2e`,
        `    2. file:   ${E2E_ENV_PATH}   (copy .env.example, never commit it)`,
        `    3. file:   ${ROOT_ENV_PATH}`,
        '  Offline runs can skip this family with: pnpm test:e2e:web --grep-invert @real-llm',
      ].join('\n'),
    );
  }
  return { ...config, apiKey: config.apiKey };
}

export interface ReviewerConfig {
  baseUrl: string;
  model: string;
  apiKey: string | null;
  temperature: number;
  /** True when a distinct reviewer model is configured; otherwise the primary model is reused. */
  isDedicated: boolean;
}

export function readReviewerConfig(): ReviewerConfig {
  const primary = readLlmConfig();
  const apiKey = readString('AI_REVIEWER_API_KEY');
  const baseUrl = readString('AI_REVIEWER_BASE_URL');
  const model = readString('AI_REVIEWER_MODEL');
  return {
    baseUrl: baseUrl ?? primary.baseUrl,
    model: model ?? primary.model,
    apiKey: apiKey ?? primary.apiKey,
    temperature: readFloat('AI_REVIEWER_TEMPERATURE', 0.1),
    isDedicated: Boolean(apiKey || baseUrl || model),
  };
}

export interface DitaOtConfig {
  /** `DITA_OT_HOME` — the install directory, or `null` when unset. */
  home: string | null;
  /** `DITA_CMD` — an explicit launcher path, or `null` to rely on `dita` being on PATH. */
  cmd: string | null;
  /** Directory holding `NotoSansCJK*.ttc`, needed for PDF font embedding assertions. */
  notoCjkDir: string | null;
}

/**
 * DITA-OT is resolved by the API at boot (it probes `dita`/`DITA_CMD`/`DITA_OT_HOME`).
 * The suite only forwards the variables, so a machine without DITA-OT still runs every
 * deterministic spec and the publish specs report a readable skip reason.
 */
export function readDitaOtConfig(): DitaOtConfig {
  return {
    home: readString('DITA_OT_HOME'),
    cmd: readString('DITA_CMD'),
    notoCjkDir: readString('DITAEDITOR_NOTO_CJK_DIR'),
  };
}

/** Forward the DITA-OT variables into the API process that the fixture boots in this worker. */
export function applyDitaOtEnv(): void {
  const config = readDitaOtConfig();
  if (config.home && !process.env.DITA_OT_HOME) process.env.DITA_OT_HOME = config.home;
  if (config.cmd && !process.env.DITA_CMD) process.env.DITA_CMD = config.cmd;
  if (config.notoCjkDir && !process.env.DITAEDITOR_NOTO_CJK_DIR) {
    process.env.DITAEDITOR_NOTO_CJK_DIR = config.notoCjkDir;
  }
}

/** Wall-clock budget for a single real-LLM test (`E2E_LLM_TIMEOUT_MS`). */
export function readLlmTimeoutMs(): number {
  return readPositiveInt('E2E_LLM_TIMEOUT_MS', DEFAULT_LLM_TIMEOUT_MS);
}

/**
 * Optional dev-server override. When set, the suite drives that URL instead of the freshly
 * built `apps/web/dist` served by the ephemeral API server (useful while iterating on the UI).
 */
export function readWebUrlOverride(): string | null {
  return readString('E2E_WEB_URL');
}
