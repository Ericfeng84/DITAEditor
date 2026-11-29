import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DitaRunOptions, DitaRunResult, DitaRuntimeInfo } from '../src/modules/dita-ot/dita-runtime.js';

/**
 * Phase 16 Stage 4 — validator-level contract for the batch DITA-OT path.
 *
 * Every test stubs the DITA-OT process plumbing, so these assertions cover exactly the parts the
 * batch validator depends on: `.bookmap` acceptance, `--format`/`--processing-mode` propagation,
 * the `rootMapPath` entry point, and bounded parallel validation.
 */
const runtimeInfo: DitaRuntimeInfo = {
  available: true,
  command: '/opt/dita/bin/dita',
  ditaHome: '/opt/dita',
  version: '4.2.1',
  pluginInstalled: true,
  pluginPath: '/opt/dita/plugins/com.ditaeditor.pdf-cjk',
  fopConfigPath: '/opt/dita/fop.xconf',
  fontsAvailable: true,
  fontsPath: '/usr/share/fonts/noto-cjk',
  checkedAt: new Date().toISOString(),
};

interface RunCall {
  args: string[];
  cwd: string;
}

const runCalls: RunCall[] = [];
let inFlight = 0;
let maxInFlight = 0;
let runDelayMs = 0;
let runExitCode = 0;
/** Per-`--processing-mode` scripted outcome, so a test can distinguish the strict and lax pulls. */
const modeOutcomes = new Map<string, { exitCode: number; stdout?: string; stderr?: string }>();

function modeOfArgs(args: string[]): string {
  return (
    args
      .find((arg) => arg.startsWith('--processing-mode='))
      ?.slice('--processing-mode='.length) ?? 'strict'
  );
}

vi.mock('../src/modules/dita-ot/dita-runtime.js', () => ({
  detectDitaRuntime: async () => runtimeInfo,
  resolveDitaCommand: () => '/opt/dita/bin/dita',
  runDita: async (options: DitaRunOptions): Promise<DitaRunResult> => {
    runCalls.push({ args: [...options.args], cwd: options.cwd });
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      if (runDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, runDelayMs));
      }
      const outcome = modeOutcomes.get(modeOfArgs(options.args));
      return {
        exitCode: outcome?.exitCode ?? runExitCode,
        timedOut: false,
        cancelled: false,
        stdout: outcome?.stdout ?? '',
        stderr: outcome?.stderr ?? '',
        commandLine: options.command,
      };
    } finally {
      inFlight -= 1;
    }
  },
}));

const { resolveValidationTarget, validateStrict } = await import(
  '../src/modules/validate/strict-validator.js'
);

let workDir = '';

function write(relativePath: string, content = '<topic id="t"/>'): void {
  const target = join(workDir, relativePath);
  mkdirSync(join(target, '..'), { recursive: true });
  writeFileSync(target, content, 'utf8');
}

function formatOf(call: RunCall | undefined): string | undefined {
  return call?.args.find((arg) => arg.startsWith('--format='));
}

function modeOf(call: RunCall | undefined): string | undefined {
  return call?.args.find((arg) => arg.startsWith('--processing-mode='));
}

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), 'strict-validator-test-'));
  runCalls.length = 0;
  inFlight = 0;
  maxInFlight = 0;
  runDelayMs = 0;
  runExitCode = 0;
  modeOutcomes.clear();
});

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true });
});

describe('strict validator — target resolution', () => {
  it('accepts .bookmap alongside .dita and .ditamap', () => {
    write('main.bookmap', '<bookmap id="b"/>');
    write('main.ditamap', '<map id="m"/>');
    write('topic.dita');

    expect(resolveValidationTarget(workDir, 'main.bookmap')).toBe('main.bookmap');
    expect(resolveValidationTarget(workDir, 'main.ditamap')).toBe('main.ditamap');
    expect(resolveValidationTarget(workDir, 'topic.dita')).toBe('topic.dita');
  });

  it('rejects a .ditaval as a validation target', () => {
    write('flags.ditaval', '<val/>');
    expect(() => resolveValidationTarget(workDir, 'flags.ditaval')).toThrow();
  });
});

describe('strict validator — DITA-OT invocation', () => {
  it('defaults to the html5 transtype and honours an explicit dita transtype', async () => {
    write('topic.dita');
    runDelayMs = 0;

    const html5 = await validateStrict({ workDir, paths: ['topic.dita'] });
    expect(html5.available).toBe(true);
    expect(formatOf(runCalls[0])).toBe('--format=html5');

    runCalls.length = 0;
    const dita = await validateStrict({ workDir, paths: ['topic.dita'], transtype: 'dita' });
    expect(dita.available).toBe(true);
    expect(formatOf(runCalls[0])).toBe('--format=dita');
  });

  it('passes processingMode through untouched (lax keeps collecting)', async () => {
    write('topic.dita');
    await validateStrict({ workDir, paths: ['topic.dita'], processingMode: 'lax' });
    expect(modeOf(runCalls[0])).toBe('--processing-mode=lax');
  });

  it('uses the root map as the single entry point instead of validating each target', async () => {
    write('wrapper.ditamap', '<map id="w"/>');
    write('topic.dita');

    const result = await validateStrict({
      workDir,
      paths: ['topic.dita'],
      rootMapPath: 'wrapper.ditamap',
    });

    expect(result.available).toBe(true);
    expect(result.entryPoint).toBe('wrapper.ditamap');
    expect(runCalls).toHaveLength(1);
    expect(runCalls[0]?.args[0]).toBe(`--input=${join(workDir, 'wrapper.ditamap')}`);
  });
});

describe('strict validator — collectAllErrors', () => {
  it('stays a single strict JVM call when the strict pass succeeds', async () => {
    write('topic.dita');

    const result = await validateStrict({
      workDir,
      paths: ['topic.dita'],
      collectAllErrors: true,
    });

    expect(result.ok).toBe(true);
    expect(result.diagnostics).toEqual([]);
    expect(runCalls).toHaveLength(1);
    expect(modeOf(runCalls[0])).toBe('--processing-mode=strict');
  });

  it('re-runs a failed strict pass in lax mode and merges every diagnostic', async () => {
    write('topic.dita');
    modeOutcomes.set('strict', {
      exitCode: 1,
      stderr: [
        'ERROR: concepts/a.dita:12:5: Element "foo" not allowed.',
        'concepts/c.dita:9:1: [DOTX0120E][ERROR] Element "baz" not allowed.',
      ].join('\n'),
    });
    modeOutcomes.set('lax', {
      exitCode: 1,
      stderr: [
        // Same place/code as the strict error, but lax downgraded it to a warning.
        'WARN: concepts/a.dita:12:5: Continued past element "foo" which is not allowed.',
        // Exact duplicate of a strict diagnostic.
        'concepts/c.dita:9:1: [DOTX0120E][ERROR] Element "baz" not allowed.',
        // Only lax reaches this one, because strict aborted on a.dita.
        'concepts/b.dita:3:2: [DOTX0300W][WARN] Unresolved keyref: prod_name',
      ].join('\n'),
    });

    const result = await validateStrict({
      workDir,
      paths: ['topic.dita'],
      collectAllErrors: true,
    });

    expect(modeOf(runCalls[0])).toBe('--processing-mode=strict');
    expect(modeOf(runCalls[1])).toBe('--processing-mode=lax');
    expect(runCalls).toHaveLength(2);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((diagnostic) => `${diagnostic.filePath}:${diagnostic.line}`)).toEqual([
      'concepts/a.dita:12',
      'concepts/c.dita:9',
      'concepts/b.dita:3',
    ]);
    expect(result.diagnostics[0]).toMatchObject({ severity: 'error', column: 5 });
    expect(result.diagnostics[1]).toMatchObject({ code: 'DOTX0120E', severity: 'error' });
    expect(result.diagnostics[2]).toMatchObject({ code: 'DOTX0300W', severity: 'warning' });
    // The lax duplicate of c.dita and its downgraded warning for a.dita must not survive.
    expect(result.diagnostics).toHaveLength(3);
    expect(
      result.diagnostics.some(
        (diagnostic) => diagnostic.line === 12 && diagnostic.severity === 'warning',
      ),
    ).toBe(false);
  });

  it('keeps the strict pass alone when collectAllErrors is off', async () => {
    write('topic.dita');
    runExitCode = 1;

    const result = await validateStrict({ workDir, paths: ['topic.dita'] });

    expect(result.ok).toBe(false);
    expect(runCalls).toHaveLength(1);
    expect(modeOf(runCalls[0])).toBe('--processing-mode=strict');
  });
});

describe('strict validator — bounded parallel validation', () => {
  it('validates at most 3 targets at a time by default', async () => {
    const paths: string[] = [];
    for (let index = 0; index < 6; index += 1) {
      const path = `topic-${index}.dita`;
      write(path);
      paths.push(path);
    }
    runDelayMs = 15;

    const result = await validateStrict({ workDir, paths });

    expect(result.available).toBe(true);
    expect(runCalls).toHaveLength(6);
    expect(maxInFlight).toBe(3);
    expect(new Set(result.targets)).toEqual(new Set(paths));
  });

  it('honours an explicit concurrency and clamps it to 1..4', async () => {
    const paths: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      const path = `topic-${index}.dita`;
      write(path);
      paths.push(path);
    }

    runDelayMs = 15;
    maxInFlight = 0;
    await validateStrict({ workDir, paths, concurrency: 99 });
    expect(maxInFlight).toBe(4);

    runCalls.length = 0;
    maxInFlight = 0;
    await validateStrict({ workDir, paths, concurrency: 1 });
    expect(maxInFlight).toBe(1);

    runCalls.length = 0;
    maxInFlight = 0;
    await validateStrict({ workDir, paths, concurrency: 0 });
    expect(maxInFlight).toBe(1);
  });

  it('reports ok:false when any target exits non-zero', async () => {
    write('topic.dita');
    runExitCode = 1;
    const result = await validateStrict({ workDir, paths: ['topic.dita'] });
    expect(result.available).toBe(true);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.length).toBeGreaterThan(0);
  });
});
