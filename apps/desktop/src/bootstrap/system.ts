/**
 * OS side of the component bootstrap: run a command, unpack a zip, install per-user fonts.
 *
 * `CommandRunner` is injected everywhere so the orchestrator can be unit tested on macOS
 * (where PowerShell and `%LOCALAPPDATA%` do not exist) without touching the real system.
 */

import { spawn } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  type Dirent,
} from 'node:fs';
import path from 'node:path';

/** Extra process environment for one command (e.g. uv's `UV_TOOL_BIN_DIR`). */
export interface CommandOptions {
  env?: NodeJS.ProcessEnv;
}

/** Runs a command and resolves only on exit code 0. */
export type CommandRunner = (
  file: string,
  args: readonly string[],
  options?: CommandOptions,
) => Promise<void>;

const FONT_EXTENSIONS = new Set(['.otf', '.ttf', '.ttc', '.otc']);

export interface CommandRunnerOptions {
  onLog?: (message: string) => void;
}

/**
 * Default runner: no shell (arguments stay literal), hidden window, bounded output capture so a
 * chatty installer cannot exhaust memory.
 */
export function createCommandRunner(options: CommandRunnerOptions = {}): CommandRunner {
  return (file, args, commandOptions) =>
    new Promise<void>((resolve, reject) => {
      const child = spawn(file, [...args], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: commandOptions?.env ? { ...process.env, ...commandOptions.env } : process.env,
      });
      let output = '';
      const capture = (chunk: Buffer | string): void => {
        output = `${output}${String(chunk)}`.slice(-8_000);
        options.onLog?.(String(chunk).trimEnd());
      };
      child.stdout?.on('data', capture);
      child.stderr?.on('data', capture);
      child.once('error', (error) => {
        reject(new Error(`Failed to start "${path.basename(file)}": ${error.message}`));
      });
      child.once('close', (code) => {
        if (code === 0) {
          resolve();
          return;
        }
        const detail = output.trim().split(/\r?\n/).slice(-3).join(' ') || `exit code ${code}`;
        reject(new Error(`"${path.basename(file)}" failed: ${detail}`));
      });
    });
}

/** PowerShell single-quoted literal: only `'` needs escaping (doubled). */
function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function powershellArgs(script: string): string[] {
  return ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script];
}

/**
 * Unpacks a zip into `destDir` (created if missing).
 *
 * Windows 10/11 ship PowerShell 5.1, whose `Expand-Archive` handles every archive we download;
 * macOS/Linux development builds fall back to the standard `unzip` binary.
 */
export async function extractZipArchive(
  zipPath: string,
  destDir: string,
  run: CommandRunner,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  mkdirSync(destDir, { recursive: true });
  if (platform === 'win32') {
    await run(
      'powershell.exe',
      powershellArgs(
        `$ErrorActionPreference='Stop'; Expand-Archive -LiteralPath ${psQuote(zipPath)} ` +
          `-DestinationPath ${psQuote(destDir)} -Force`,
      ),
    );
    return;
  }
  await run('unzip', ['-q', '-o', zipPath, '-d', destDir]);
}

/**
 * Most release archives wrap everything in one folder (`dita-ot-4.2.1/`,
 * `jdk-21.0.x-jre/`). Flattens that wrapper so `<toolsDir>/dita-ot/bin/dita.bat` is the path
 * every other module expects. Returns the hoisted folder name, or `null` when there was no
 * single wrapper.
 */
export function hoistSingleRootDirectory(dir: string): string | null {
  const entries = readdirSync(dir, { withFileTypes: true }).filter(
    (entry) => entry.name !== '.DS_Store' && entry.name !== '__MACOSX',
  );
  const only = entries[0];
  if (entries.length !== 1 || !only?.isDirectory()) return null;

  const wrapper = path.join(dir, only.name);
  for (const child of readdirSync(wrapper)) {
    renameSync(path.join(wrapper, child), path.join(dir, child));
  }
  rmSync(wrapper, { recursive: true, force: true });
  return only.name;
}

/** Recursively lists font files; the Noto archives nest them one or two levels deep. */
export function collectFontFiles(dir: string): string[] {
  const found: string[] = [];
  const walk = (current: string): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (FONT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        found.push(full);
      }
    }
  };
  walk(dir);
  return found.sort();
}

export interface InstallFontsOptions {
  fontFiles: readonly string[];
  userFontsDir: string;
  run: CommandRunner;
  platform?: NodeJS.Platform;
  log?: (message: string) => void;
}

export interface InstallFontsResult {
  /** Fonts copied into the per-user font folder during this run (already-present ones are skipped). */
  copied: string[];
  /** Registry entries written; 0 when registration failed but the files are in place. */
  registered: number;
}

/**
 * Copies fonts into `%LOCALAPPDATA%\Microsoft\Windows\Fonts` and registers them under
 * `HKCU\...\CurrentVersion\Fonts` (per-user, no elevation).
 *
 * Registration is best-effort: `@dita/api` discovers CJK fonts by scanning the directory and
 * embeds them through FOP, so a locked registry key must not fail the whole install. Windows
 * also needs `AddFontResource` + a logon for other apps to see them, which we accept.
 */
export async function installFontsForUser(
  options: InstallFontsOptions,
): Promise<InstallFontsResult> {
  const platform = options.platform ?? process.platform;
  mkdirSync(options.userFontsDir, { recursive: true });

  const copied: string[] = [];
  for (const source of options.fontFiles) {
    const target = path.join(options.userFontsDir, path.basename(source));
    try {
      if (existsSync(target) && statSync(target).size === statSync(source).size) continue;
    } catch {
      // Fall through and copy: a stale/partial file must be replaced.
    }
    copyFileSync(source, target);
    copied.push(target);
  }

  if (platform !== 'win32' || copied.length === 0) {
    return { copied, registered: 0 };
  }

  const entries = copied
    .map((target) => {
      const name = path.basename(target, path.extname(target));
      return `New-ItemProperty -Path $key -Name ${psQuote(`${name} (TrueType)`)} ` +
        `-Value ${psQuote(target)} -PropertyType String -Force | Out-Null`;
    })
    .join('; ');
  const script =
    "$ErrorActionPreference='Stop'; $key='HKCU:\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Fonts'; " +
    `New-Item -Path $key -Force | Out-Null; ${entries}`;

  try {
    await options.run('powershell.exe', powershellArgs(script));
    return { copied, registered: copied.length };
  } catch (error) {
    options.log?.(
      `Font registration failed (fonts are still usable for PDF): ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return { copied, registered: 0 };
  }
}

/** Moves an extracted folder into its final home, tolerating a cross-volume rename. */
export function moveDirectory(from: string, to: string): void {
  mkdirSync(path.dirname(to), { recursive: true });
  rmSync(to, { recursive: true, force: true });
  try {
    renameSync(from, to);
  } catch {
    // Different device (or a Windows lock): fall back to a recursive copy.
    copyRecursive(from, to);
    rmSync(from, { recursive: true, force: true });
  }
}

function copyRecursive(from: string, to: string): void {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) {
      copyRecursive(source, target);
    } else {
      copyFileSync(source, target);
    }
  }
}
