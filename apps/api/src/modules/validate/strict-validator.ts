import { apiT } from '../../i18n/messages.js';
import type { ApiLocale } from '../../i18n/locale.js';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  detectDitaRuntime,
  resolveDitaCommand,
  runDita,
  type DitaRuntimeInfo,
  type DitaRuntimeOptions,
} from '../dita-ot/dita-runtime.js';
import {
  fallbackDitaDiagnostic,
  normalizeDitaPath,
  parseDitaLog,
  type DitaDiagnostic,
} from '../dita-ot/dita-log-parser.js';
import { mapWithConcurrency } from '../translation/concurrency.js';

export type StrictDiagnostic = DitaDiagnostic;

export interface StrictValidationInput {
  workDir: string;
  /** Topic/map paths relative to `workDir`, or absolute paths inside it. */
  paths: string[];
  /** Optional root map used as the validation entry point. */
  rootMapPath?: string | null;
  /** Optional DITAVAL applied while validating. */
  ditavalPath?: string | null;
  runtimeOptions?: DitaRuntimeOptions;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** UI locale of the requesting client; diagnostics fall back messages follow it. */
  locale?: ApiLocale;
  /**
   * DITA-OT processing mode. `strict` (default) aborts on the first validation error, which is the
   * right default for a single confirmatory run; `lax` keeps going and reports every broken file in
   * one JVM call, so a multi-topic repair pass can see all failures at once.
   */
  processingMode?: 'strict' | 'lax';
  /**
   * DITA-OT transtype. `html5` (default) parses and renders every target, so it also validates
   * assets; `dita` skips the HTML rendering step but still runs the DTD/RNG validation and key
   * resolution, which is what a repair loop needs and is measurably cheaper per file.
   */
  transtype?: 'html5' | 'dita';
  /**
   * How many targets are validated in parallel when no root map is given (default 3, clamped
   * 1..4). Each target gets its own temp output directory and its own JVM, so this is bounded by
   * memory rather than by DITA-OT itself.
   */
  concurrency?: number;
  /**
   * Report every error instead of only the first one (default `false`).
   *
   * `--processing-mode=strict` aborts on the first validation error, which keeps the confirmatory
   * case cheap. When a caller needs the full error list, the failed strict pass is followed by one
   * `--processing-mode=lax` pass over the same inputs so DITA-OT continues past the first error and
   * reports the remaining errors/warnings; both passes are merged and deduplicated. A passing
   * strict pass never triggers the extra JVM call.
   */
  collectAllErrors?: boolean;
}

export interface StrictValidationResult {
  available: boolean;
  ok: boolean;
  /** Normalized project-relative targets that were validated. */
  targets: string[];
  /** Root map used as the build entry point when contextual validation was requested. */
  entryPoint?: string;
  diagnostics: StrictDiagnostic[];
  durationMs: number;
  command: string;
  logTail: string;
  runtime: DitaRuntimeInfo;
  message?: string;
}

const VALIDATABLE_EXTENSIONS = new Set(['.dita', '.ditamap', '.bookmap']);
const DEFAULT_TARGET_CONCURRENCY = 3;
const MAX_TARGET_CONCURRENCY = 4;
const DEFAULT_TIMEOUT_MS = 240_000;
const LOG_TAIL_BYTES = 12_000;

function toPosix(path: string): string {
  return path.split(sep).join('/');
}

function ensureInside(workDir: string, absPath: string, locale: ApiLocale): string {
  const rel = relative(workDir, absPath);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(apiT(locale, 'validate.pathOutside', { path: absPath }));
  }
  return toPosix(rel);
}

export function resolveValidationTarget(
  workDir: string,
  rawPath: string,
  locale: ApiLocale = 'zh-CN',
): string {
  const absPath = isAbsolute(rawPath) ? resolve(rawPath) : resolve(workDir, rawPath);
  const posixPath = ensureInside(workDir, absPath, locale);
  if (!existsSync(absPath)) {
    throw new Error(apiT(locale, 'validate.fileMissing', { path: posixPath }));
  }
  const extension = extname(absPath).toLowerCase();
  if (!VALIDATABLE_EXTENSIONS.has(extension)) {
    throw new Error(apiT(locale, 'validate.unsupportedType', { path: posixPath }));
  }
  return posixPath;
}

/** DITAVAL is only read by DITA-OT, so constrain it to the workspace and its expected suffix. */
export function resolveDitavalTarget(
  workDir: string,
  rawPath: string,
  locale: ApiLocale = 'zh-CN',
): string {
  const absPath = isAbsolute(rawPath) ? resolve(rawPath) : resolve(workDir, rawPath);
  const posixPath = ensureInside(workDir, absPath, locale);
  if (!existsSync(absPath)) {
    throw new Error(apiT(locale, 'validate.ditavalMissing', { path: posixPath }));
  }
  if (extname(absPath).toLowerCase() !== '.ditaval') {
    throw new Error(apiT(locale, 'validate.ditavalSuffix', { path: posixPath }));
  }
  return posixPath;
}

function tail(text: string, maxBytes = LOG_TAIL_BYTES): string {
  return text.length <= maxBytes ? text : text.slice(text.length - maxBytes);
}

interface SingleTargetResult {
  target: string;
  exitCode: number | null;
  timedOut: boolean;
  cancelled: boolean;
  stdout: string;
  stderr: string;
  commandLine: string;
}

/**
 * Run DITA-OT's built-in DTD/RNG validation in strict processing mode against topics or maps.
 * Each target gets its own temporary output directory so a map cannot mask a sibling failure.
 */
export async function validateStrict(input: StrictValidationInput): Promise<StrictValidationResult> {
  const locale: ApiLocale = input.locale ?? 'zh-CN';
  const startedAt = Date.now();
  const workDir = resolve(input.workDir);
  const runtimeOptions = input.runtimeOptions ?? {};
  const command = resolveDitaCommand(runtimeOptions);
  const runtime = await detectDitaRuntime(runtimeOptions, { locale });
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  if (!runtime.available) {
    return {
      available: false,
      ok: false,
      targets: [],
      diagnostics: [],
      durationMs: Date.now() - startedAt,
      command,
      logTail: '',
      runtime,
      message: runtime.error ?? apiT(locale, 'validate.noCli'),
    };
  }

  let targets: string[];
  try {
    targets = [
      ...new Set(input.paths.map((path) => resolveValidationTarget(workDir, path, locale))),
    ];
  } catch (err) {
    return {
      available: true,
      ok: false,
      targets: [],
      diagnostics: [],
      durationMs: Date.now() - startedAt,
      command,
      logTail: '',
      runtime,
      message: err instanceof Error ? err.message : String(err),
    };
  }
  if (targets.length === 0) {
    return {
      available: true,
      ok: false,
      targets,
      diagnostics: [],
      durationMs: Date.now() - startedAt,
      command,
      logTail: '',
      runtime,
      message: apiT(locale, 'validate.selectTargets'),
    };
  }

  let rootMap: string | null = null;
  if (input.rootMapPath) {
    try {
      rootMap = resolveValidationTarget(workDir, input.rootMapPath, locale);
    } catch (err) {
      return {
        available: true,
        ok: false,
        targets,
        diagnostics: [],
        durationMs: Date.now() - startedAt,
        command,
        logTail: '',
        runtime,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  let filterAbs: string | null = null;
  if (input.ditavalPath) {
    try {
      filterAbs = join(workDir, resolveDitavalTarget(workDir, input.ditavalPath));
    } catch (err) {
      return {
        available: true,
        ok: false,
        targets,
        diagnostics: [],
        durationMs: Date.now() - startedAt,
        command,
        logTail: '',
        runtime,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  const tempRoot = mkdtempSync(join(tmpdir(), 'dita-strict-'));
  // With a root map, run a single contextual build so keyref/conkeyref and conref targets
  // resolve exactly as they will during publishing. Without it, each topic is validated in
  // isolation and key-resolution diagnostics are downgraded to warnings.
  const entries = rootMap ? [rootMap] : targets;
  const transtype = input.transtype ?? 'html5';
  const primaryMode = input.processingMode ?? 'strict';
  const concurrency = Math.min(
    MAX_TARGET_CONCURRENCY,
    Math.max(1, Math.trunc(input.concurrency ?? DEFAULT_TARGET_CONCURRENCY) || 1),
  );
  const validateTarget = async (
    target: string,
    index: number,
    processingMode: 'strict' | 'lax',
  ): Promise<SingleTargetResult | undefined> => {
    // The worker is the abort gate rather than `mapWithConcurrency`: a cancelled batch keeps the
    // diagnostics it already collected instead of throwing them away.
    if (input.signal?.aborted) return undefined;
    const outputDir = join(tempRoot, `${processingMode}-out-${index}`);
    const args = [
      `--input=${join(workDir, target)}`,
      `--format=${transtype}`,
      `--output=${outputDir}`,
      '--validate=yes',
      `--processing-mode=${processingMode}`,
    ];
    if (filterAbs) args.push(`--filter=${filterAbs}`);
    try {
      const result = await runDita({
        command,
        args,
        cwd: workDir,
        timeoutMs,
        signal: input.signal,
        onOutput: undefined,
      });
      return {
        target,
        exitCode: result.exitCode,
        timedOut: result.timedOut,
        cancelled: result.cancelled,
        stdout: result.stdout,
        stderr: result.stderr,
        commandLine: result.commandLine,
      };
    } catch (err) {
      return {
        target,
        exitCode: null,
        timedOut: false,
        cancelled: false,
        stdout: '',
        stderr: err instanceof Error ? err.message : String(err),
        commandLine: [command, ...args].join(' '),
      };
    }
  };

  const roots = [{ absolute: workDir, displayPrefix: '' }];
  const runPass = async (processingMode: 'strict' | 'lax'): Promise<SingleTargetResult[]> => {
    const mapped = await mapWithConcurrency(entries, concurrency, (target, index) =>
      validateTarget(target, index, processingMode),
    );
    return mapped.filter((result): result is SingleTargetResult => result !== undefined);
  };

  type PassSummary = {
    results: SingleTargetResult[];
    diagnostics: StrictDiagnostic[];
    log: string;
    ok: boolean;
  };

  const summarizePass = (results: SingleTargetResult[]): PassSummary => {
    const diagnostics: StrictDiagnostic[] = [];
    let combinedLog = '';
    for (const result of results) {
      const log = `${result.stdout}\n${result.stderr}`.trim();
      combinedLog += `\n$ ${result.commandLine}\n${log}\n`;
      const parsed = parseDitaLog(log, { roots, fallbackPath: result.target });
      diagnostics.push(
        ...parsed.map((diagnostic) =>
          !rootMap && diagnostic.code === 'DOTJ046E'
            ? { ...diagnostic, severity: 'warning' as const }
            : diagnostic,
        ),
      );
      if (parsed.length === 0 && (result.exitCode !== 0 || result.timedOut || result.cancelled)) {
        diagnostics.push(
          fallbackDitaDiagnostic(
            result.target,
            result.timedOut
              ? apiT(locale, 'validate.timeout')
              : result.cancelled
                ? apiT(locale, 'validate.cancelled')
                : apiT(locale, 'validate.failed'),
          ),
        );
      }
    }
    const hasError = diagnostics.some((diagnostic) => diagnostic.severity === 'error');
    const ok =
      results.length === entries.length &&
      results.every((result) => result.exitCode === 0 && !result.timedOut && !result.cancelled) &&
      !hasError;
    return { results, diagnostics, log: combinedLog, ok };
  };

  let primary: PassSummary;
  let followUp: PassSummary | null = null;
  try {
    primary = summarizePass(await runPass(primaryMode));
    const primaryAborted = primary.results.some(
      (result) => result.timedOut || result.cancelled || result.exitCode === null,
    );
    // `strict` stops at the first error, so one follow-up `lax` pass collects the rest. A passing
    // strict run stays a single JVM call, and an aborted run must not start another JVM.
    if (
      input.collectAllErrors &&
      primaryMode !== 'lax' &&
      !primary.ok &&
      !primaryAborted &&
      !input.signal?.aborted
    ) {
      followUp = summarizePass(await runPass('lax'));
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }

  const merged = mergePassDiagnostics(primary.diagnostics, followUp?.diagnostics ?? []);
  const ok = primary.ok;
  const results = primary.results;
  const combinedLog = `${primary.log}${followUp ? followUp.log : ''}`;

  return {
    available: true,
    ok,
    targets,
    ...(rootMap ? { entryPoint: rootMap } : {}),
    diagnostics: merged,
    durationMs: Date.now() - startedAt,
    command: results[0]?.commandLine ?? command,
    logTail: tail(combinedLog),
    runtime,
  };
}

function diagnosticKey(diagnostic: StrictDiagnostic): string {
  return `${diagnostic.filePath}:${diagnostic.line}:${diagnostic.column}:${diagnostic.code ?? ''}:${diagnostic.message}`;
}

/**
 * Merge the `strict` and `lax` passes: strict diagnostics keep their order and win ties, lax only
 * contributes diagnostics the strict pass could not reach. A `lax` warning for an issue the strict
 * pass already reported as an error at the same place/code is dropped, because `lax` happily
 * downgrades hard failures into warnings and would otherwise flip a real error's severity.
 */
export function mergePassDiagnostics(
  strictDiagnostics: StrictDiagnostic[],
  laxDiagnostics: StrictDiagnostic[],
): StrictDiagnostic[] {
  const merged = [...strictDiagnostics];
  const seen = new Set(merged.map(diagnosticKey));
  const errorLocations = new Set(
    strictDiagnostics
      .filter((diagnostic) => diagnostic.severity === 'error')
      .map(
        (diagnostic) =>
          `${diagnostic.filePath}:${diagnostic.line}:${diagnostic.column}:${diagnostic.code ?? ''}`,
      ),
  );
  for (const diagnostic of laxDiagnostics) {
    const key = diagnosticKey(diagnostic);
    if (seen.has(key)) continue;
    if (
      diagnostic.severity === 'warning' &&
      errorLocations.has(
        `${diagnostic.filePath}:${diagnostic.line}:${diagnostic.column}:${diagnostic.code ?? ''}`,
      )
    ) {
      continue;
    }
    seen.add(key);
    merged.push(diagnostic);
  }
  return merged;
}

/** Read the last part of a build log without loading multi-megabyte tail files. */
export function readLogTail(logPath: string, maxBytes = LOG_TAIL_BYTES): string {
  try {
    const size = statSync(logPath).size;
    const content = readFileSync(logPath);
    return content.subarray(Math.max(0, size - maxBytes)).toString('utf8');
  } catch {
    return '';
  }
}

export { normalizeDitaPath };
