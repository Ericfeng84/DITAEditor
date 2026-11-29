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
      return {
        exitCode: runExitCode,
        timedOut: false,
        cancelled: false,
        stdout: '',
        stderr: '',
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
