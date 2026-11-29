/**
 * Installs the components a user ticked in the Windows setup wizard, on first launch.
 *
 * Design constraints:
 * - the installer only records choices (no downloads inside NSIS), so every failure is
 *   retryable from the app and a slow network never blocks `Setup`;
 * - one failing component never cancels the others (a missing DITA-OT must not stop the fonts);
 * - every step reports progress through `onState`, which `main.ts` forwards to the renderer.
 */

import { existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import {
  BOOTSTRAP_COMPONENTS,
  defaultBootstrapLocations,
  isBootstrapComponentInstalled,
  toolShimPath,
  type BootstrapComponentId,
  type BootstrapComponentLocations,
  type BootstrapComponentSpec,
} from './components.js';
import { downloadFile } from './download.js';
import { resolveLatestGithubAsset } from './latest.js';
import {
  createBootstrapState,
  overallBootstrapPercent,
  type BootstrapComponentState,
  type DesktopBootstrapState,
} from './state.js';
import {
  collectFontFiles,
  createCommandRunner,
  extractZipArchive,
  hoistSingleRootDirectory,
  installFontsForUser,
  moveDirectory,
  type CommandRunner,
} from './system.js';

export interface RunBootstrapOptions {
  components: readonly BootstrapComponentId[];
  /** Writable root (`<LOCALAPPDATA>\DITAEditor\tools` on Windows). */
  toolsDir: string;
  locations?: BootstrapComponentLocations;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** Electron passes `net.fetch`; tests pass a stub. */
  fetchImpl?: typeof fetch;
  run?: CommandRunner;
  download?: typeof downloadFile;
  signal?: AbortSignal;
  onState?: (state: DesktopBootstrapState) => void;
  log?: (message: string) => void;
  now?: () => Date;
}

/** Progress budget per phase, so the bar always moves forward inside one component. */
const DOWNLOAD_END = 90;
const EXTRACT_END = 96;

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function abortIfCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new Error('Component installation was cancelled.');
  }
}

/** Snapshot cloned on every emit: IPC serializes it and tests assert on past states. */
function snapshot(state: DesktopBootstrapState): DesktopBootstrapState {
  return {
    ...state,
    components: state.components.map((component) => ({ ...component })),
    unknownComponents: [...state.unknownComponents],
  };
}

async function installZipComponent(options: {
  id: BootstrapComponentId;
  toolsDir: string;
  archivePath: string;
  run: CommandRunner;
  platform: NodeJS.Platform;
  signal?: AbortSignal;
}): Promise<void> {
  const spec = BOOTSTRAP_COMPONENTS[options.id];
  const extractDir = path.join(options.toolsDir, 'downloads', `${options.id}-extract`);
  rmSync(extractDir, { recursive: true, force: true });

  await extractZipArchive(options.archivePath, extractDir, options.run, options.platform);
  abortIfCancelled(options.signal);
  if (spec.stripRootDir) {
    hoistSingleRootDirectory(extractDir);
  }

  const target = path.join(options.toolsDir, spec.targetDir ?? options.id);
  moveDirectory(extractDir, target);
}

async function installFontComponent(options: {
  component: BootstrapComponentState;
  toolsDir: string;
  archivePath: string;
  run: CommandRunner;
  platform: NodeJS.Platform;
  locations: BootstrapComponentLocations;
  log?: (message: string) => void;
  signal?: AbortSignal;
  setPhase: (phase: BootstrapComponentState['phase'], percent: number) => void;
}): Promise<void> {
  const extractDir = path.join(options.toolsDir, 'downloads', 'noto-cjk-extract');
  rmSync(extractDir, { recursive: true, force: true });
  await extractZipArchive(options.archivePath, extractDir, options.run, options.platform);
  abortIfCancelled(options.signal);

  const fontFiles = collectFontFiles(extractDir);
  if (fontFiles.length === 0) {
    throw new Error('The font archive did not contain any .otf/.ttf/.ttc files.');
  }

  options.setPhase('installing', EXTRACT_END);
  const result = await installFontsForUser({
    fontFiles,
    userFontsDir: options.locations.userFontsDir,
    run: options.run,
    platform: options.platform,
    ...(options.log ? { log: options.log } : {}),
  });
  options.component.message = `${result.copied.length} font files → ${options.locations.userFontsDir}`;
  rmSync(extractDir, { recursive: true, force: true });
}

/**
 * Installs a Python CLI through `uv` (MarkItDown). Every uv state directory is redirected below
 * `<toolsDir>` so the whole component can be removed by deleting one folder, and the generated
 * console script lands in `<toolsDir>/bin`, which `applyRuntimeOptions()` adds to PATH.
 */
async function installUvToolComponent(options: {
  component: BootstrapComponentState;
  spec: BootstrapComponentSpec;
  toolsDir: string;
  archivePath: string;
  run: CommandRunner;
  platform: NodeJS.Platform;
  signal?: AbortSignal;
  setPhase: (phase: BootstrapComponentState['phase'], percent: number) => void;
}): Promise<void> {
  const { spec, toolsDir, component } = options;
  const extractDir = path.join(toolsDir, 'downloads', `${spec.id}-extract`);
  rmSync(extractDir, { recursive: true, force: true });

  await extractZipArchive(options.archivePath, extractDir, options.run, options.platform);
  abortIfCancelled(options.signal);
  // uv's Windows zip is flat; macOS/Linux tarballs (dev only) wrap one folder.
  hoistSingleRootDirectory(extractDir);

  const uvDir = path.join(toolsDir, 'uv');
  moveDirectory(extractDir, uvDir);
  const uvExecutable = path.join(uvDir, options.platform === 'win32' ? 'uv.exe' : 'uv');
  if (!existsSync(uvExecutable)) {
    throw new Error('The uv archive did not contain the uv executable.');
  }

  options.setPhase('installing', EXTRACT_END);
  const binDir = path.join(toolsDir, 'bin');
  mkdirSync(binDir, { recursive: true });
  const toolSpec = spec.toolSpec ?? 'markitdown[all]';

  await options.run(
    uvExecutable,
    ['tool', 'install', '--python', spec.pythonVersion ?? '3.12', '--force', toolSpec],
    {
      env: {
        UV_TOOL_DIR: path.join(toolsDir, 'uv', 'tools'),
        UV_TOOL_BIN_DIR: binDir,
        UV_PYTHON_INSTALL_DIR: path.join(toolsDir, 'python'),
        UV_CACHE_DIR: path.join(toolsDir, 'uv', 'cache'),
        UV_NO_PROGRESS: '1',
        UV_LINK_MODE: 'copy',
      },
    },
  );

  const shim = toolShimPath(toolsDir, spec.toolBinName ?? 'markitdown', options.platform);
  if (!existsSync(shim)) {
    throw new Error(`uv finished but ${shim} was not created.`);
  }
  component.message = `${toolSpec} → ${shim}`;
  rmSync(extractDir, { recursive: true, force: true });
}

/** Downloads + installs one component, updating `component` in place. */
async function installComponent(options: {  id: BootstrapComponentId;
  component: BootstrapComponentState;
  toolsDir: string;
  locations: BootstrapComponentLocations;
  platform: NodeJS.Platform;
  run: CommandRunner;
  download: typeof downloadFile;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  log?: (message: string) => void;
  emit: () => void;
}): Promise<void> {
  const { component, id } = options;
  const spec = BOOTSTRAP_COMPONENTS[id];
  const setPhase = (phase: BootstrapComponentState['phase'], percent: number): void => {
    component.phase = phase;
    component.percent = percent;
    options.emit();
  };

  const downloadsDir = path.join(options.toolsDir, 'downloads');

  setPhase('downloading', 0);
  // `git` / `markitdown` resolve the newest stable release; the pinned catalog URL is the
  // fallback when GitHub's API is unreachable or rate-limited.
  let url = spec.url;
  let fileName = spec.fileName;
  if (spec.githubRepo && spec.assetPattern) {
    const resolved = await resolveLatestGithubAsset({
      repo: spec.githubRepo,
      assetPattern: spec.assetPattern,
      fallbackUrl: spec.url,
      fallbackFileName: spec.fileName,
      fallbackBytes: spec.approxBytes,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.log ? { log: options.log } : {}),
    });
    url = resolved.url;
    fileName = resolved.fileName;
    if (resolved.sizeBytes) component.totalBytes = resolved.sizeBytes;
    if (resolved.version) component.message = resolved.version;
    options.emit();
  }
  const archivePath = path.join(downloadsDir, fileName);

  await options.download({
    url,
    destPath: archivePath,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    onProgress: (progress) => {
      component.receivedBytes = progress.receivedBytes;
      component.totalBytes = progress.totalBytes > 0 ? progress.totalBytes : spec.approxBytes;
      const ratio = component.totalBytes > 0 ? progress.receivedBytes / component.totalBytes : 0;
      component.percent = Math.max(
        component.percent,
        Math.min(DOWNLOAD_END, Math.round(ratio * DOWNLOAD_END)),
      );
      options.emit();
    },
  });
  abortIfCancelled(options.signal);
  setPhase('extracting', DOWNLOAD_END);

  if (spec.kind === 'zip') {
    await installZipComponent({
      id,
      toolsDir: options.toolsDir,
      archivePath,
      run: options.run,
      platform: options.platform,
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } else if (spec.kind === 'user-fonts') {
    await installFontComponent({
      component,
      toolsDir: options.toolsDir,
      archivePath,
      run: options.run,
      platform: options.platform,
      locations: options.locations,
      ...(options.log ? { log: options.log } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      setPhase,
    });
  } else if (spec.kind === 'uv-tool') {
    await installUvToolComponent({
      component,
      spec,
      toolsDir: options.toolsDir,
      archivePath,
      run: options.run,
      platform: options.platform,
      ...(options.signal ? { signal: options.signal } : {}),
      setPhase,
    });
  } else {
    setPhase('installing', DOWNLOAD_END);
    await options.run(archivePath, spec.silentArgs ?? []);
  }

  rmSync(archivePath, { force: true });
  setPhase('done', 100);
}

/**
 * Runs the requested components in catalog order and resolves with the final snapshot even when
 * some of them failed — the caller broadcasts it and offers a retry.
 */
export async function runBootstrap(
  options: RunBootstrapOptions,
): Promise<DesktopBootstrapState> {
  const platform = options.platform ?? process.platform;
  const locations =
    options.locations ??
    defaultBootstrapLocations({
      toolsDir: options.toolsDir,
      platform,
      ...(options.env ? { env: options.env } : {}),
    });
  const run = options.run ?? createCommandRunner({ ...(options.log ? { onLog: options.log } : {}) });
  const download = options.download ?? downloadFile;
  const now = options.now ?? (() => new Date());

  const state = createBootstrapState(options.components);
  if (state.status === 'running') {
    state.startedAt = now().toISOString();
  }
  const emit = (): void => {
    state.overallPercent = overallBootstrapPercent(state.components);
    options.onState?.(snapshot(state));
  };
  emit();

  for (const component of state.components) {
    abortIfCancelled(options.signal);
    state.currentId = component.id;

    if (isBootstrapComponentInstalled(component.id, locations, platform)) {
      component.phase = 'done';
      component.percent = 100;
      component.message = 'already-installed';
      options.log?.(`${component.id}: already installed, skipping`);
      emit();
      continue;
    }

    try {
      await installComponent({
        id: component.id,
        component,
        toolsDir: options.toolsDir,
        locations,
        platform,
        run,
        download,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.log ? { log: options.log } : {}),
        emit,
      });
    } catch (error) {
      if (options.signal?.aborted) throw error;
      component.phase = 'error';
      component.message = toMessage(error);
      state.error ??= `${component.id}: ${component.message}`;
      options.log?.(`${component.id} failed: ${component.message}`);
      emit();
    }
  }

  state.currentId = null;
  state.finishedAt = now().toISOString();
  state.status = state.components.some((component) => component.phase === 'error')
    ? 'error'
    : 'done';
  if (state.status === 'done') state.error = null;
  emit();
  return state;
}
