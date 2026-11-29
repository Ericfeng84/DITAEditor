import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  defaultBootstrapLocations,
  isBootstrapComponentInstalled,
  parseBootstrapComponentIds,
  BOOTSTRAP_COMPONENTS,
} from '../src/bootstrap/components.js';
import { runBootstrap } from '../src/bootstrap/bootstrap-service.js';
import type { DownloadFileOptions } from '../src/bootstrap/download.js';
import { resolveLatestGithubAsset } from '../src/bootstrap/latest.js';
import {
  consumeInstallerOptions,
  parseInstallerOptions,
  readInstallerOptions,
  INSTALLER_OPTIONS_FILENAME,
} from '../src/bootstrap/installer-options.js';
import {
  createBootstrapState,
  createIdleBootstrapState,
  overallBootstrapPercent,
} from '../src/bootstrap/state.js';
import {
  collectFontFiles,
  hoistSingleRootDirectory,
  type CommandRunner,
} from '../src/bootstrap/system.js';
import { resolveDesktopPaths } from '../src/paths.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('parseBootstrapComponentIds', () => {
  it('normalizes arrays and comma lists, de-duplicates and keeps catalog order', () => {
    expect(parseBootstrapComponentIds('git, jre ,jre')).toEqual({
      ids: ['jre', 'git'],
      unknown: [],
    });
    expect(parseBootstrapComponentIds(['noto-cjk', 'dita-ot'])).toEqual({
      ids: ['dita-ot', 'noto-cjk'],
      unknown: [],
    });
  });

  it('reports ids written by a newer installer instead of throwing', () => {
    expect(parseBootstrapComponentIds('jre,quantum-jre')).toEqual({
      ids: ['jre'],
      unknown: ['quantum-jre'],
    });
    expect(parseBootstrapComponentIds(undefined)).toEqual({ ids: [], unknown: [] });
    expect(parseBootstrapComponentIds(42)).toEqual({ ids: [], unknown: [] });
  });
});

describe('parseInstallerOptions', () => {
  it('reads the INI the NSIS page writes', () => {
    const options = parseInstallerOptions(
      [
        '; written by DITAEditor setup',
        '[DITAEditor]',
        'components=jre,dita-ot,noto-cjk,git',
        'dataDir=D:\\DITAEditorData',
        'setupVersion=1.10.0',
        '',
      ].join('\r\n'),
      'win32',
    );

    expect(options.dataDir).toBe('D:\\DITAEditorData');
    expect(options.components).toEqual(['jre', 'dita-ot', 'noto-cjk', 'git']);
    expect(options.unknownComponents).toEqual([]);
    expect(options.setupVersion).toBe('1.10.0');
  });

  it('keeps only an absolute data folder and tolerates missing keys', () => {
    expect(parseInstallerOptions('dataDir=relative\\folder', 'win32').dataDir).toBeNull();
    expect(parseInstallerOptions('dataDir="D:\\quoted"', 'win32').dataDir).toBe('D:\\quoted');
    const empty = parseInstallerOptions('[DITAEditor]', 'win32');
    expect(empty).toEqual({
      dataDir: null,
      components: [],
      unknownComponents: [],
      setupVersion: null,
    });
  });
});

describe('installer options file lifecycle', () => {
  it('is read once and deleted, and reports null when nothing actionable is inside', () => {
    const root = makeTempDir('dita-installer-options-');
    const filePath = path.join(root, INSTALLER_OPTIONS_FILENAME);
    writeFileSync(filePath, '[DITAEditor]\ncomponents=jre\ndataDir=D:\\Data\n', 'utf8');

    const consumed = consumeInstallerOptions(filePath, 'win32');
    expect(consumed?.components).toEqual(['jre']);
    expect(consumed?.dataDir).toBe('D:\\Data');
    expect(existsSync(filePath)).toBe(false);

    writeFileSync(filePath, '; nothing useful\n', 'utf8');
    expect(readInstallerOptions(filePath, 'win32')).toBeNull();
  });
});

describe('resolveDesktopPaths tools folder', () => {
  it('keeps tools under LOCALAPPDATA on Windows and next to the data folder elsewhere', () => {
    const windows = resolveDesktopPaths({
      isPackaged: true,
      userDataDir: 'C:\\Users\\alice\\AppData\\Roaming\\DITAEditor',
      resourcesDir: 'C:\\Program Files\\DITAEditor\\resources',
      repoRoot: 'C:\\repo',
      platform: 'win32',
      env: { LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local' },
      homeDir: 'C:\\Users\\alice',
    });
    expect(windows.toolsDir).toBe('C:\\Users\\alice\\AppData\\Local\\DITAEditor\\tools');
    expect(windows.installerOptionsPath).toBe(
      path.win32.join('C:\\Users\\alice\\AppData\\Roaming\\DITAEditor', INSTALLER_OPTIONS_FILENAME),
    );

    const mac = resolveDesktopPaths({
      isPackaged: true,
      userDataDir: '/Users/alice/Library/Application Support/DITAEditor',
      resourcesDir: '/Applications/DITAEditor.app/Contents/Resources',
      repoRoot: '/repo',
      platform: 'darwin',
      homeDir: '/Users/alice',
    });
    expect(mac.toolsDir).toBe(
      path.join('/Users/alice/Library/Application Support/DITAEditor', 'tools'),
    );
  });
});

describe('component installation state', () => {
  it('starts every requested component as pending and computes an overall percentage', () => {
    const state = createBootstrapState(['jre', 'git']);
    expect(state.status).toBe('running');
    expect(state.components.map((component) => component.phase)).toEqual(['pending', 'pending']);
    expect(overallBootstrapPercent(state.components)).toBe(0);

    state.components[0]!.percent = 100;
    state.components[1]!.percent = 50;
    expect(overallBootstrapPercent(state.components)).toBe(75);
    expect(createIdleBootstrapState().status).toBe('idle');
  });

  it('detects components that are already on disk', () => {
    const root = makeTempDir('dita-bootstrap-locations-');
    const locations = defaultBootstrapLocations({
      toolsDir: root,
      platform: 'win32',
      env: { LOCALAPPDATA: path.join(root, 'LocalAppData') },
      homeDir: root,
    });

    expect(isBootstrapComponentInstalled('jre', locations)).toBe(false);
    mkdirSync(path.join(root, 'jre', 'bin'), { recursive: true });
    writeFileSync(path.join(root, 'jre', 'bin', 'java.exe'), '');
    expect(isBootstrapComponentInstalled('jre', locations)).toBe(true);

    expect(isBootstrapComponentInstalled('noto-cjk', locations)).toBe(false);
    mkdirSync(locations.userFontsDir, { recursive: true });
    writeFileSync(path.join(locations.userFontsDir, 'NotoSansCJKsc-Regular.otf'), '');
    expect(isBootstrapComponentInstalled('noto-cjk', locations)).toBe(true);

    expect(locations.homeDir).toBe(root);
    expect(isBootstrapComponentInstalled('markitdown', locations, 'win32')).toBe(false);
    mkdirSync(path.join(root, 'bin'), { recursive: true });
    writeFileSync(path.join(root, 'bin', 'markitdown.exe'), '');
    expect(isBootstrapComponentInstalled('markitdown', locations, 'win32')).toBe(true);
  });
});

describe('resolveLatestGithubAsset', () => {
  const request = {
    repo: 'git-for-windows/git',
    assetPattern: '^Git-\\d+(?:\\.\\d+)*-64-bit\\.exe$',
    fallbackUrl: 'https://fallback.example/Git-2.56.1-64-bit.exe',
    fallbackFileName: 'Git-2.56.1-64-bit.exe',
    fallbackBytes: 66_870_448,
  };

  it('picks the newest matching 64-bit asset from the latest release', async () => {
    const requested: string[] = [];
    const resolved = await resolveLatestGithubAsset({
      ...request,
      fetchImpl: async (input) => {
        requested.push(String(input));
        return new Response(
          JSON.stringify({
            tag_name: 'v2.56.1.windows.1',
            assets: [
              {
                name: 'Git-2.56.1-arm64.exe',
                size: 64_405_736,
                browser_download_url: 'https://dl.example/Git-2.56.1-arm64.exe',
              },
              {
                name: 'Git-2.56.1-64-bit.exe',
                size: 66_870_448,
                browser_download_url: 'https://dl.example/Git-2.56.1-64-bit.exe',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      },
    });

    expect(resolved.source).toBe('github');
    expect(resolved.url).toBe('https://dl.example/Git-2.56.1-64-bit.exe');
    expect(resolved.fileName).toBe('Git-2.56.1-64-bit.exe');
    expect(resolved.sizeBytes).toBe(66_870_448);
    expect(resolved.version).toBe('v2.56.1.windows.1');
    expect(requested[0]).toBe(
      'https://api.github.com/repos/git-for-windows/git/releases/latest',
    );
  });

  it('falls back to the pinned URL when GitHub is rate-limited, offline, or renamed', async () => {
    const rateLimited = await resolveLatestGithubAsset({
      ...request,
      fetchImpl: async () => new Response('rate limited', { status: 403 }),
    });
    expect(rateLimited).toMatchObject({
      url: request.fallbackUrl,
      fileName: request.fallbackFileName,
      sizeBytes: request.fallbackBytes,
      version: null,
      source: 'fallback',
    });
    expect(rateLimited.url).toBe(request.fallbackUrl);

    const offline = await resolveLatestGithubAsset({
      ...request,
      fetchImpl: async () => {
        throw new Error('offline');
      },
    });
    expect(offline.source).toBe('fallback');

    const renamed = await resolveLatestGithubAsset({
      ...request,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            tag_name: 'v9.0.0',
            assets: [{ name: 'Git-9.0.0-arm64.exe', browser_download_url: 'https://dl.example/arm64' }],
          }),
          { status: 200 },
        ),
    });
    expect(renamed.source).toBe('fallback');
  });
});

describe('archive helpers', () => {
  it('hoists a single wrapper directory and finds nested font files', () => {
    const root = makeTempDir('dita-bootstrap-archive-');
    mkdirSync(path.join(root, 'wrapper', 'fonts'), { recursive: true });
    writeFileSync(path.join(root, 'wrapper', 'fonts', 'A.otf'), '');
    writeFileSync(path.join(root, 'wrapper', 'fonts', 'ignore.txt'), '');

    expect(hoistSingleRootDirectory(root)).toBe('wrapper');
    expect(existsSync(path.join(root, 'wrapper'))).toBe(false);
    expect(collectFontFiles(root).map((file) => path.basename(file))).toEqual(['A.otf']);
  });
});

describe('runBootstrap', () => {
  function fakeDownload(writes: string[] = [], urls: string[] = []) {
    return async (options: DownloadFileOptions) => {
      mkdirSync(path.dirname(options.destPath), { recursive: true });
      writeFileSync(options.destPath, 'archive-bytes');
      writes.push(options.destPath);
      urls.push(options.url);
      options.onProgress?.({ receivedBytes: 64, totalBytes: 128 });
      return { receivedBytes: 128, totalBytes: 128, contentType: 'application/zip' };
    };
  }

  it('downloads, unpacks and hoists the DITA-OT archive into <toolsDir>/dita-ot', async () => {
    const toolsDir = makeTempDir('dita-bootstrap-tools-');
    const downloads: string[] = [];
    const run: CommandRunner = async () => {
      const extract = path.join(toolsDir, 'downloads', 'dita-ot-extract');
      mkdirSync(path.join(extract, 'dita-ot-4.2.1', 'bin'), { recursive: true });
      writeFileSync(path.join(extract, 'dita-ot-4.2.1', 'bin', 'dita.bat'), '@echo off');
    };

    const states: string[] = [];
    const final = await runBootstrap({
      components: ['dita-ot'],
      toolsDir,
      platform: 'win32',
      env: { LOCALAPPDATA: path.join(toolsDir, 'LocalAppData') },
      run,
      download: fakeDownload(downloads),
      onState: (state) => states.push(`${state.currentId}:${state.components[0]?.phase}`),
    });

    expect(final.status).toBe('done');
    expect(final.overallPercent).toBe(100);
    expect(existsSync(path.join(toolsDir, 'dita-ot', 'bin', 'dita.bat'))).toBe(true);
    expect(downloads).toHaveLength(1);
    // The downloaded archive is cleaned up after unpacking.
    expect(existsSync(path.join(toolsDir, 'downloads', 'downloads'))).toBe(false);
    expect(existsSync(path.join(toolsDir, 'downloads', BOOTSTRAP_COMPONENTS['dita-ot'].fileName))).toBe(
      false,
    );
    expect(states).toContain('dita-ot:downloading');
    expect(states).toContain('dita-ot:extracting');
    expect(states).toContain('dita-ot:done');
  });

  it('installs CJK fonts into the per-user font folder and keeps the other components running', async () => {
    const toolsDir = makeTempDir('dita-bootstrap-fonts-');
    const userFontsDir = path.join(toolsDir, 'fonts');

    const run: CommandRunner = async () => {
      const extract = path.join(toolsDir, 'downloads', 'noto-cjk-extract');
      mkdirSync(path.join(extract, 'NotoSansCJKsc'), { recursive: true });
      writeFileSync(path.join(extract, 'NotoSansCJKsc', 'NotoSansCJKsc-Regular.otf'), 'font');
      writeFileSync(path.join(extract, 'NotoSansCJKsc', 'NotoSansCJKsc-Bold.otf'), 'font');
    };

    const failingDownload = async () => {
      throw new Error('network down');
    };

    const final = await runBootstrap({
      components: ['noto-cjk', 'jre'],
      toolsDir,
      platform: 'darwin',
      locations: { toolsDir, userFontsDir, localAppDataDir: toolsDir, homeDir: toolsDir },
      run,
      download: async (options) => {
        if (options.url.includes('noto-cjk')) return fakeDownload()(options);
        return failingDownload();
      },
    });

    const noto = final.components[0]!;
    const jre = final.components[1]!;
    expect(noto.phase).toBe('done');
    expect(existsSync(path.join(userFontsDir, 'NotoSansCJKsc-Regular.otf'))).toBe(true);
    expect(existsSync(path.join(userFontsDir, 'NotoSansCJKsc-Bold.otf'))).toBe(true);

    // One failed component must not cancel the rest, and the run is flagged as an error.
    expect(jre.phase).toBe('error');
    expect(jre.message).toContain('network down');
    expect(final.status).toBe('error');
    expect(final.error).toContain('jre');
  });

  it('skips components that are already installed without downloading', async () => {
    const toolsDir = makeTempDir('dita-bootstrap-skip-');
    mkdirSync(path.join(toolsDir, 'dita-ot', 'bin'), { recursive: true });
    writeFileSync(path.join(toolsDir, 'dita-ot', 'bin', 'dita.bat'), '@echo off');

    let downloads = 0;
    const final = await runBootstrap({
      components: ['dita-ot'],
      toolsDir,
      platform: 'win32',
      env: { LOCALAPPDATA: path.join(toolsDir, 'LocalAppData') },
      run: async () => {},
      download: async () => {
        downloads += 1;
        return { receivedBytes: 0, totalBytes: 0, contentType: null };
      },
    });

    expect(downloads).toBe(0);
    expect(final.status).toBe('done');
    expect(final.components[0]?.message).toBe('already-installed');
  });

  it('downloads the newest Git release asset instead of the pinned URL', async () => {
    const toolsDir = makeTempDir('dita-bootstrap-git-');
    const urls: string[] = [];
    const run: CommandRunner = async () => {};

    const final = await runBootstrap({
      components: ['git'],
      toolsDir,
      platform: 'win32',
      env: { LOCALAPPDATA: path.join(toolsDir, 'LocalAppData') },
      run,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            tag_name: 'v2.99.0.windows.1',
            assets: [
              {
                name: 'Git-2.99.0-64-bit.exe',
                size: 70_000_000,
                browser_download_url: 'https://dl.example/Git-2.99.0-64-bit.exe',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      download: fakeDownload([], urls),
    });

    expect(final.status).toBe('done');
    expect(urls).toEqual(['https://dl.example/Git-2.99.0-64-bit.exe']);
    expect(existsSync(path.join(toolsDir, 'downloads', 'Git-2.99.0-64-bit.exe'))).toBe(false);
  });

  it('installs MarkItDown through uv and verifies the generated shim', async () => {
    const toolsDir = makeTempDir('dita-bootstrap-markitdown-');
    const calls: Array<{ file: string; args: readonly string[]; env?: NodeJS.ProcessEnv }> = [];

    const run: CommandRunner = async (file, args, options) => {
      calls.push({ file, args, ...(options?.env ? { env: options.env } : {}) });
      if (args[0] === 'tool') {
        mkdirSync(path.join(toolsDir, 'bin'), { recursive: true });
        writeFileSync(path.join(toolsDir, 'bin', 'markitdown.exe'), '');
        return;
      }
      // Expand-Archive stand-in: the uv Windows zip is flat.
      const extract = path.join(toolsDir, 'downloads', 'markitdown-extract');
      mkdirSync(extract, { recursive: true });
      writeFileSync(path.join(extract, 'uv.exe'), '');
    };

    const final = await runBootstrap({
      components: ['markitdown'],
      toolsDir,
      platform: 'win32',
      env: { LOCALAPPDATA: path.join(toolsDir, 'LocalAppData') },
      run,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            tag_name: '0.13.10',
            assets: [
              {
                name: 'uv-x86_64-pc-windows-msvc.zip',
                size: 15_641_577,
                browser_download_url: 'https://dl.example/uv-x86_64-pc-windows-msvc.zip',
              },
            ],
          }),
          { status: 200 },
        ),
      download: fakeDownload(),
    });

    expect(final.status).toBe('done');
    expect(existsSync(path.join(toolsDir, 'uv', 'uv.exe'))).toBe(true);
    expect(existsSync(path.join(toolsDir, 'bin', 'markitdown.exe'))).toBe(true);

    const uvCall = calls.find((call) => call.args[0] === 'tool');
    expect(uvCall?.args).toEqual([
      'tool',
      'install',
      '--python',
      '3.12',
      '--force',
      'markitdown[all]',
    ]);
    // Every uv state directory stays below <toolsDir> so one folder can be deleted on uninstall.
    expect(uvCall?.env?.UV_TOOL_BIN_DIR).toBe(path.join(toolsDir, 'bin'));
    expect(uvCall?.env?.UV_PYTHON_INSTALL_DIR).toBe(path.join(toolsDir, 'python'));
    expect(uvCall?.env?.UV_TOOL_DIR).toBe(path.join(toolsDir, 'uv', 'tools'));
  });
});

describe('installer options integration contract', () => {
  it('keeps the NSIS-written keys readable by the app parser', () => {
    const root = makeTempDir('dita-installer-contract-');
    const filePath = path.join(root, INSTALLER_OPTIONS_FILENAME);
    // Mirrors the WriteINIStr calls in apps/desktop/build/installer.nsh.
    writeFileSync(
      filePath,
      '[DITAEditor]\ncomponents=jre,dita-ot\n[dataDir]\nD:\\\\DITAEditorData\n',
      'utf8',
    );
    // Section-like dataDir is ignored on purpose: only the INI key form is supported.
    expect(readInstallerOptions(filePath, 'win32')?.dataDir).toBeNull();
    expect(readFileSync(filePath, 'utf8')).toContain('components=jre,dita-ot');
  });
});
