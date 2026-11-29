/**
 * Reads the one-shot options file the Windows installer writes after copying the app.
 *
 * The installer cannot merge into `desktop-settings.json` (no JSON parser in NSIS), so it drops
 * a tiny INI next to it instead. The main process consumes the file exactly once at startup:
 * either choice is applied, then it is deleted, and every later launch follows the normal
 * `desktop-settings.json` path.
 *
 * Format (written with `WriteINIStr`):
 *
 * ```ini
 * [DITAEditor]
 * dataDir=D:\DITAEditorData
 * components=jre,dita-ot,noto-cjk,git
 * setupVersion=1.10.0
 * ```
 */

import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import {
  parseBootstrapComponentIds,
  type BootstrapComponentId,
} from './components.js';

export const INSTALLER_OPTIONS_FILENAME = 'installer-options.ini';

export interface InstallerOptions {
  /** Absolute data folder chosen in the installer, or `null` to keep the current default. */
  dataDir: string | null;
  components: BootstrapComponentId[];
  unknownComponents: string[];
  setupVersion: string | null;
}

const EMPTY_OPTIONS: InstallerOptions = {
  dataDir: null,
  components: [],
  unknownComponents: [],
  setupVersion: null,
};

function toKeyValueLines(text: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';') || line.startsWith('#') || line.startsWith('[')) continue;
    const separator = line.indexOf('=');
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();
    if (key) values.set(key, value);
  }
  return values;
}

/**
 * Accepts an absolute Windows (`D:\data`) or POSIX path; anything relative is discarded so a
 * stray value can never resolve against the app's current working directory.
 */
function normalizeDataDir(raw: string, platform: NodeJS.Platform): string | null {
  const value = raw.trim().replace(/^"(.*)"$/, '$1').trim();
  if (!value) return null;
  if (platform === 'win32') {
    return path.win32.isAbsolute(value) ? path.win32.normalize(value) : null;
  }
  return path.isAbsolute(value) ? path.resolve(value) : null;
}

export function parseInstallerOptions(
  text: string,
  platform: NodeJS.Platform = process.platform,
): InstallerOptions {
  const values = toKeyValueLines(text);
  const dataDir = normalizeDataDir(values.get('datadir') ?? '', platform);
  const { ids, unknown } = parseBootstrapComponentIds(values.get('components') ?? '');
  const setupVersion = values.get('setupversion')?.trim() || null;
  return { dataDir, components: ids, unknownComponents: unknown, setupVersion };
}

/** `null` when the file is missing, unreadable, or carries nothing actionable. */
export function readInstallerOptions(
  filePath: string,
  platform: NodeJS.Platform = process.platform,
): InstallerOptions | null {
  let text: string;
  try {
    text = readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
  const options = parseInstallerOptions(text, platform);
  if (!options.dataDir && options.components.length === 0 && options.unknownComponents.length === 0) {
    return null;
  }
  return options;
}

/**
 * Reads the file and deletes it. A failed delete only means the next launch re-applies the same
 * idempotent choices, so it is swallowed.
 */
export function consumeInstallerOptions(
  filePath: string,
  platform: NodeJS.Platform = process.platform,
): InstallerOptions | null {
  const options = readInstallerOptions(filePath, platform);
  if (!options) return null;
  try {
    rmSync(filePath, { force: true });
  } catch {
    // Keep going: re-reading the same values is harmless.
  }
  return options;
}

export { EMPTY_OPTIONS };
