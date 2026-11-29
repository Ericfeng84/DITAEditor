/**
 * Catalog of the optional runtime components the Windows installer can pre-select.
 *
 * Everything here is data plus cheap filesystem predicates: the installer only records the
 * user's choices, and `@dita/desktop` downloads / unpacks the archives on the first launch
 * (see `bootstrap-service.ts`). Components that ship new versions frequently (`git`,
 * `markitdown`) carry a `githubRepo` + `assetPattern` so the newest stable release is resolved
 * at install time; the pinned `url` is the offline / rate-limited fallback.
 */

import { existsSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Optional components a Windows install can opt into. */
export type BootstrapComponentId = 'jre' | 'dita-ot' | 'noto-cjk' | 'git' | 'markitdown';

/** Display / iteration order of the installer checkboxes. */
export const BOOTSTRAP_COMPONENT_IDS = [
  'jre',
  'dita-ot',
  'noto-cjk',
  'git',
  'markitdown',
] as const satisfies readonly BootstrapComponentId[];

/** How a downloaded artifact is turned into an installed component. */
export type BootstrapComponentKind = 'zip' | 'user-fonts' | 'silent-installer' | 'uv-tool';

export interface BootstrapComponentSpec {
  readonly id: BootstrapComponentId;
  readonly kind: BootstrapComponentKind;
  /** Pinned download URL (fallback when the newest release cannot be resolved). */
  readonly url: string;
  /** Estimate shown before `Content-Length` arrives, in bytes. */
  readonly approxBytes: number;
  /** File name inside `<toolsDir>/downloads` (fallback layout). */
  readonly fileName: string;
  /** Resolve `<repo>/releases/latest` and pick the asset matching {@link assetPattern}. */
  readonly githubRepo?: string;
  /** RegExp source matched against GitHub release asset names. */
  readonly assetPattern?: string;
  /** `uv-tool` payloads: PyPI requirement installed through `uv tool install`. */
  readonly toolSpec?: string;
  /** `uv-tool` payloads: managed CPython version (MarkItDown supports 3.10–3.14). */
  readonly pythonVersion?: string;
  /** `uv-tool` payloads: executable the install must produce in `<toolsDir>/bin`. */
  readonly toolBinName?: string;
  /** `zip` payloads: directory under `<toolsDir>` that receives the archive contents. */
  readonly targetDir?: string;
  /** `zip` payloads: the archive wraps everything in one folder that must be hoisted. */
  readonly stripRootDir?: boolean;
  /** `silent-installer` payloads: arguments passed to the downloaded executable. */
  readonly silentArgs?: readonly string[];
}

/**
 * Pinned versions. Bumping one of these only affects installs that have not happened yet —
 * an already-extracted `<toolsDir>/<targetDir>` is treated as installed and never re-downloaded.
 */
export const BOOTSTRAP_COMPONENTS: Readonly<
  Record<BootstrapComponentId, BootstrapComponentSpec>
> = {
  jre: {
    id: 'jre',
    kind: 'zip',
    // Adoptium redirects to the newest matching Temurin 21 GA JRE build.
    url: 'https://api.adoptium.net/v3/binary/latest/21/ga/windows/x64/jre/hotspot/normal/eclipse?project=jdk',
    approxBytes: 49_108_427,
    fileName: 'temurin-jre21-win-x64.zip',
    targetDir: 'jre',
    stripRootDir: true,
  },
  'dita-ot': {
    id: 'dita-ot',
    kind: 'zip',
    url: 'https://github.com/dita-ot/dita-ot/releases/download/4.2.1/dita-ot-4.2.1.zip',
    approxBytes: 55_091_652,
    fileName: 'dita-ot-4.2.1.zip',
    targetDir: 'dita-ot',
    stripRootDir: true,
  },
  'noto-cjk': {
    id: 'noto-cjk',
    kind: 'user-fonts',
    // Simplified-Chinese subset (all Sans weights); the OTC/OTF full sets are 100-470 MB.
    url: 'https://github.com/notofonts/noto-cjk/releases/download/Sans2.004/08_NotoSansCJKsc.zip',
    approxBytes: 94_523_633,
    fileName: 'NotoSansCJKsc.zip',
  },
  git: {
    id: 'git',
    kind: 'silent-installer',
    // Git for Windows ships a new 64-bit installer per release; resolve the newest one and fall
    // back to the pinned URL below when the GitHub API is rate-limited or offline.
    githubRepo: 'git-for-windows/git',
    assetPattern: '^Git-\\d+(?:\\.\\d+)*-64-bit\\.exe$',
    url: 'https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.1/Git-2.56.1-64-bit.exe',
    approxBytes: 66_870_448,
    fileName: 'Git-2.56.1-64-bit.exe',
    // Per-user install, no elevation, nothing added to the system PATH.
    silentArgs: [
      '/VERYSILENT',
      '/NORESTART',
      '/NOCANCEL',
      '/SP-',
      '/CLOSEAPPLICATIONS',
      '/RESTARTAPPLICATIONS',
      '/COMPONENTS=icons,ext\\reg\\shellhere,assoc,assoc_sh',
    ],
  },
  markitdown: {
    id: 'markitdown',
    kind: 'uv-tool',
    // MarkItDown needs Python 3.10–3.14; instead of asking the user to install Python + pipx we
    // bootstrap it with `uv` (single binary, downloads a managed CPython) and run
    // `uv tool install 'markitdown[all]'`.
    githubRepo: 'astral-sh/uv',
    assetPattern: '^uv-x86_64-pc-windows-msvc\\.zip$',
    url: 'https://github.com/astral-sh/uv/releases/download/0.13.10/uv-x86_64-pc-windows-msvc.zip',
    approxBytes: 15_641_577,
    fileName: 'uv-x86_64-pc-windows-msvc.zip',
    toolSpec: 'markitdown[all]',
    pythonVersion: '3.12',
    toolBinName: 'markitdown',
  },
};

/** Where the components land; derived once per run so tests can point it at a temp folder. */
export interface BootstrapComponentLocations {
  /** Writable root for extracted runtimes (`<toolsDir>/jre`, `<toolsDir>/dita-ot`, `<toolsDir>/uv`). */
  toolsDir: string;
  /** Per-user font directory (`%LOCALAPPDATA%\Microsoft\Windows\Fonts` on Windows). */
  userFontsDir: string;
  /** `%LOCALAPPDATA%` — Git for Windows defaults to `Programs\Git` below it. */
  localAppDataDir: string;
  /** User profile root; `uv tool` shims land in `<toolsDir>/bin` (see {@link toolShimPath}). */
  homeDir: string;
}

export interface BootstrapLocationInput {
  toolsDir: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}

/** `uv tool install` writes console scripts here; `applyRuntimeOptions()` puts it on PATH. */
export function toolShimPath(
  toolsDir: string,
  toolName: string,
  platform: NodeJS.Platform = process.platform,
): string {
  return path.join(toolsDir, 'bin', platform === 'win32' ? `${toolName}.exe` : toolName);
}

export function defaultBootstrapLocations(
  input: BootstrapLocationInput,
): BootstrapComponentLocations {
  const platform = input.platform ?? process.platform;
  const env = input.env ?? process.env;
  const home = input.homeDir ?? os.homedir();

  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA?.trim() || path.join(home, 'AppData', 'Local');
    return {
      toolsDir: input.toolsDir,
      userFontsDir: path.join(localAppData, 'Microsoft', 'Windows', 'Fonts'),
      localAppDataDir: localAppData,
      homeDir: home,
    };
  }

  return {
    toolsDir: input.toolsDir,
    userFontsDir: path.join(home, 'Library', 'Fonts'),
    localAppDataDir: path.join(home, 'Library', 'Application Support'),
    homeDir: home,
  };
}

/** Executable (or file) that proves a component finished installing. */
function installedMarker(
  id: BootstrapComponentId,
  locations: BootstrapComponentLocations,
  platform: NodeJS.Platform,
): string {
  switch (id) {
    case 'jre':
      return path.join(locations.toolsDir, 'jre', 'bin', 'java.exe');
    case 'dita-ot':
      return path.join(locations.toolsDir, 'dita-ot', 'bin', 'dita.bat');
    case 'git':
      return path.join(locations.localAppDataDir, 'Programs', 'Git', 'cmd', 'git.exe');
    case 'markitdown':
      return toolShimPath(locations.toolsDir, 'markitdown', platform);
    case 'noto-cjk':
      return path.join(locations.userFontsDir, 'NotoSansCJK');
  }
}

/**
 * Cheap "already satisfied" probe so a retry never re-downloads 95 MB of fonts and a second
 * launch of the installer does not stack duplicate runtimes.
 */
export function isBootstrapComponentInstalled(
  id: BootstrapComponentId,
  locations: BootstrapComponentLocations,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const marker = installedMarker(id, locations, platform);
  if (id === 'noto-cjk') {
    try {
      return readdirSync(locations.userFontsDir).some(
        (entry) => entry.startsWith('NotoSansCJK') || entry.startsWith('NotoSansSC'),
      );
    } catch {
      return false;
    }
  }
  return existsSync(marker);
}

export interface ParsedBootstrapComponentIds {
  /** Known ids, in catalog order, de-duplicated. */
  ids: BootstrapComponentId[];
  /** Values the caller supplied that this build does not know (e.g. a newer installer). */
  unknown: string[];
}

/**
 * Normalizes `["jre","dita-ot"]` / `"jre,dita-ot"` / `undefined` into a stable id list.
 *
 * Unknown ids are reported instead of thrown: an installer built by a newer release must not
 * brick the first launch of an older shell.
 */
export function parseBootstrapComponentIds(raw: unknown): ParsedBootstrapComponentIds {
  const requested = new Set<string>();
  const push = (value: unknown): void => {
    if (typeof value !== 'string') return;
    const trimmed = value.trim().toLowerCase();
    if (trimmed) requested.add(trimmed);
  };

  if (typeof raw === 'string') {
    for (const part of raw.split(',')) push(part);
  } else if (Array.isArray(raw)) {
    for (const entry of raw) push(entry);
  }

  const ids = BOOTSTRAP_COMPONENT_IDS.filter((id) => requested.has(id));
  const unknown = [...requested].filter(
    (value) => !(BOOTSTRAP_COMPONENT_IDS as readonly string[]).includes(value),
  );
  return { ids, unknown };
}
