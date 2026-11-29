import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_RELEASE_API_URL,
  DEFAULT_RELEASE_WEB_URL,
  MAX_RELEASE_NOTES_LENGTH,
  checkForDesktopUpdate,
  compareSemver,
  createInitialUpdateState,
  normalizeVersion,
  parseSemver,
  selectPlatformAsset,
  type DesktopFetch,
} from '../src/updater.js';
import type { DesktopUpdateState } from '../src/preload.js';

const FIXED_NOW = 1_760_000_000_000; // 2025-10-09T08:53:20.000Z

function fixedNow(): number {
  return FIXED_NOW;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function redirectResponse(location: string | null, status = 302): Response {
  const headers = new Headers();
  if (location) headers.set('location', location);
  return new Response(null, { status, headers });
}

interface RecordedCall {
  url: string;
  init: RequestInit | undefined;
}

function recordingFetch(handler: (call: RecordedCall, index: number) => Response | Promise<Response>) {
  const calls: RecordedCall[] = [];
  const impl: DesktopFetch = async (url, init) => {
    const call: RecordedCall = { url, init };
    calls.push(call);
    return handler(call, calls.length - 1);
  };
  return { calls, impl };
}

const MAC_ASSETS = [
  {
    name: 'DITAEditor-1.10.0-mac-arm64.zip',
    browser_download_url: 'https://example.com/mac-arm64.zip',
    size: 111,
  },
  {
    name: 'DITAEditor-1.10.0-mac-x64.dmg',
    browser_download_url: 'https://example.com/mac-x64.dmg',
    size: 222,
  },
  {
    name: 'DITAEditor-1.10.0-mac-arm64.dmg',
    browser_download_url: 'https://example.com/mac-arm64.dmg',
    size: 333,
  },
  {
    name: 'DITAEditor-1.10.0-win-x64.exe',
    browser_download_url: 'https://example.com/win-x64.exe',
    size: 444,
  },
];

function releasePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    tag_name: 'v1.10.0',
    name: 'DITAEditor 1.10.0',
    html_url: 'https://github.com/Ericfeng84/DITAEditor/releases/tag/v1.10.0',
    draft: false,
    prerelease: false,
    published_at: '2025-10-01T00:00:00Z',
    body: 'Highlights',
    assets: MAC_ASSETS,
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  delete process.env.DITA_UPDATE_CHECK_URL;
});

describe('release URLs', () => {
  it('targets the DITAEditor GitHub repository', () => {
    expect(DEFAULT_RELEASE_API_URL).toBe(
      'https://api.github.com/repos/Ericfeng84/DITAEditor/releases/latest',
    );
    expect(DEFAULT_RELEASE_WEB_URL).toBe(
      'https://github.com/Ericfeng84/DITAEditor/releases/latest',
    );
  });
});

describe('normalizeVersion', () => {
  it('strips a leading v/refs-tags prefix and whitespace', () => {
    expect(normalizeVersion('v1.10.0')).toBe('1.10.0');
    expect(normalizeVersion('  V2.0.0 ')).toBe('2.0.0');
    expect(normalizeVersion('refs/tags/v1.2.3')).toBe('1.2.3');
    expect(normalizeVersion('1.9.0')).toBe('1.9.0');
    expect(normalizeVersion('v1.10.0-beta.1')).toBe('1.10.0-beta.1');
  });

  it('rejects empty / malformed / non-string input', () => {
    expect(normalizeVersion('')).toBeNull();
    expect(normalizeVersion('   ')).toBeNull();
    expect(normalizeVersion('1.9')).toBeNull();
    expect(normalizeVersion('latest')).toBeNull();
    expect(normalizeVersion(undefined)).toBeNull();
    expect(normalizeVersion(42)).toBeNull();
  });
});

describe('parseSemver', () => {
  it('parses core numbers and prerelease identifiers', () => {
    expect(parseSemver('1.10.0')).toEqual({
      major: 1,
      minor: 10,
      patch: 0,
      prerelease: [],
    });
    expect(parseSemver('2.0.0-rc.1')).toEqual({
      major: 2,
      minor: 0,
      patch: 0,
      prerelease: ['rc', '1'],
    });
  });

  it('rejects incomplete and non-numeric versions', () => {
    expect(parseSemver('1.9')).toBeNull();
    expect(parseSemver('v1.9.0')).toBeNull();
    expect(parseSemver('1.9.x')).toBeNull();
    expect(parseSemver('')).toBeNull();
  });
});

describe('compareSemver', () => {
  it('orders numeric segments, not lexicographically', () => {
    expect(compareSemver('1.10.0', '1.9.0')).toBe(1);
    expect(compareSemver('1.9.0', '1.10.0')).toBe(-1);
    expect(compareSemver('v1.10.0', '1.10.0')).toBe(0);
    expect(compareSemver('2.0.0', '1.99.99')).toBe(1);
  });

  it('sorts a release above its prereleases', () => {
    expect(compareSemver('1.10.0-beta.1', '1.10.0')).toBe(-1);
    expect(compareSemver('1.10.0', '1.10.0-beta.1')).toBe(1);
    expect(compareSemver('1.10.0-beta.1', '1.10.0-beta.2')).toBe(-1);
    expect(compareSemver('1.10.0-alpha', '1.10.0-beta')).toBe(-1);
    // Fewer identifiers sort first.
    expect(compareSemver('1.0.0-alpha', '1.0.0-alpha.1')).toBe(-1);
    // Numeric identifiers sort before alphanumeric ones.
    expect(compareSemver('1.0.0-1', '1.0.0-alpha')).toBe(-1);
  });

  it('returns null instead of guessing for invalid input', () => {
    expect(compareSemver('nope', '1.0.0')).toBeNull();
    expect(compareSemver('1.0.0', null)).toBeNull();
  });
});

describe('selectPlatformAsset', () => {
  it('prefers the macOS arch-specific dmg', () => {
    expect(selectPlatformAsset(MAC_ASSETS, 'darwin', 'arm64')).toEqual({
      name: 'DITAEditor-1.10.0-mac-arm64.dmg',
      url: 'https://example.com/mac-arm64.dmg',
      size: 333,
    });
  });

  it('falls back to any dmg, then arch-specific zip, then any zip', () => {
    const onlyX64Dmg = MAC_ASSETS.filter((asset) => asset.name.endsWith('mac-x64.dmg'));
    expect(selectPlatformAsset(onlyX64Dmg, 'darwin', 'arm64')?.name).toBe(
      'DITAEditor-1.10.0-mac-x64.dmg',
    );

    const zips = MAC_ASSETS.filter((asset) => asset.name.endsWith('.zip'));
    expect(selectPlatformAsset(zips, 'darwin', 'arm64')?.name).toBe(
      'DITAEditor-1.10.0-mac-arm64.zip',
    );

    const otherZip = [{ name: 'release.zip', browser_download_url: 'https://example.com/r.zip' }];
    expect(selectPlatformAsset(otherZip, 'darwin', 'arm64')).toEqual({
      name: 'release.zip',
      url: 'https://example.com/r.zip',
      size: null,
    });
  });

  it('prefers the Windows arch-specific exe and falls back gracefully', () => {
    expect(selectPlatformAsset(MAC_ASSETS, 'win32', 'x64')).toEqual({
      name: 'DITAEditor-1.10.0-win-x64.exe',
      url: 'https://example.com/win-x64.exe',
      size: 444,
    });

    const genericExe = [{ name: 'Setup.exe', browser_download_url: 'https://example.com/setup.exe' }];
    expect(selectPlatformAsset(genericExe, 'win32', 'arm64')?.name).toBe('Setup.exe');

    const winZip = [
      { name: 'DITAEditor-win-x64.zip', browser_download_url: 'https://example.com/win.zip' },
    ];
    expect(selectPlatformAsset(winZip, 'win32', 'x64')?.name).toBe('DITAEditor-win-x64.zip');
  });

  it('returns null for empty/unknown platforms or assets without a URL', () => {
    expect(selectPlatformAsset([], 'darwin', 'arm64')).toBeNull();
    expect(selectPlatformAsset(null, 'darwin', 'arm64')).toBeNull();
    expect(selectPlatformAsset(MAC_ASSETS, 'linux', 'x64')).toBeNull();
    expect(
      selectPlatformAsset([{ name: 'mac-arm64.dmg', browser_download_url: '' }], 'darwin', 'arm64'),
    ).toBeNull();
  });
});

describe('createInitialUpdateState', () => {
  it('builds an idle snapshot and normalises the dismissed version', () => {
    expect(createInitialUpdateState('1.9.0', ' 1.10.0 ')).toEqual({
      status: 'idle',
      currentVersion: '1.9.0',
      latestVersion: null,
      latestTag: null,
      releaseName: null,
      releaseUrl: null,
      downloadUrl: null,
      assetName: null,
      assetSize: null,
      publishedAt: null,
      releaseNotes: null,
      checkedAt: null,
      dismissedVersion: '1.10.0',
      error: null,
    });
    expect(createInitialUpdateState('1.9.0').dismissedVersion).toBeNull();
  });
});

describe('checkForDesktopUpdate', () => {
  it('reports an available macOS arm64 update with the matching installer', async () => {
    const { calls, impl } = recordingFetch(() => jsonResponse(releasePayload()));
    const state = await checkForDesktopUpdate({
      currentVersion: '1.9.0',
      platform: 'darwin',
      arch: 'arm64',
      fetchImpl: impl,
      now: fixedNow,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(DEFAULT_RELEASE_API_URL);
    expect(calls[0]?.init?.headers).toEqual({
      Accept: 'application/vnd.github+json',
      'User-Agent': 'DITAEditor/1.9.0',
    });

    expect(state.status).toBe('available');
    expect(state.currentVersion).toBe('1.9.0');
    expect(state.latestVersion).toBe('1.10.0');
    expect(state.latestTag).toBe('v1.10.0');
    expect(state.releaseName).toBe('DITAEditor 1.10.0');
    expect(state.downloadUrl).toBe('https://example.com/mac-arm64.dmg');
    expect(state.assetName).toBe('DITAEditor-1.10.0-mac-arm64.dmg');
    expect(state.assetSize).toBe(333);
    expect(state.releaseUrl).toBe(
      'https://github.com/Ericfeng84/DITAEditor/releases/tag/v1.10.0',
    );
    expect(state.publishedAt).toBe('2025-10-01T00:00:00Z');
    expect(state.releaseNotes).toBe('Highlights');
    expect(state.checkedAt).toBe(new Date(FIXED_NOW).toISOString());
    expect(state.error).toBeNull();
  });

  it('falls back to the release page when no asset matches the platform', async () => {
    const payload = releasePayload({
      assets: [{ name: 'DITAEditor-linux-x64.AppImage', browser_download_url: 'https://x/y' }],
    });
    const state = await checkForDesktopUpdate({
      currentVersion: '1.9.0',
      platform: 'win32',
      arch: 'x64',
      fetchImpl: async () => jsonResponse(payload),
      now: fixedNow,
    });
    expect(state.status).toBe('available');
    expect(state.downloadUrl).toBe(
      'https://github.com/Ericfeng84/DITAEditor/releases/tag/v1.10.0',
    );
    expect(state.assetName).toBeNull();
    expect(state.assetSize).toBeNull();
  });

  it('reports up-to-date when the latest release is not newer', async () => {
    const state = await checkForDesktopUpdate({
      currentVersion: '1.10.0',
      platform: 'darwin',
      arch: 'arm64',
      fetchImpl: async () => jsonResponse(releasePayload()),
      now: fixedNow,
    });
    expect(state.status).toBe('up-to-date');
    expect(state.latestVersion).toBe('1.10.0');
  });

  it('ignores drafts and prereleases', async () => {
    const draft = await checkForDesktopUpdate({
      currentVersion: '1.9.0',
      fetchImpl: async () => jsonResponse(releasePayload({ draft: true })),
      now: fixedNow,
    });
    expect(draft.status).toBe('up-to-date');
    expect(draft.latestVersion).toBeNull();

    const prerelease = await checkForDesktopUpdate({
      currentVersion: '1.9.0',
      fetchImpl: async () => jsonResponse(releasePayload({ prerelease: true, tag_name: 'v2.0.0-rc.1' })),
      now: fixedNow,
    });
    expect(prerelease.status).toBe('up-to-date');
    expect(prerelease.latestVersion).toBeNull();
  });

  it('falls back to the releases/latest redirect on HTTP 403 rate limits', async () => {
    const { calls, impl } = recordingFetch((call, index) => {
      if (index === 0) return jsonResponse({ message: 'API rate limit exceeded' }, 403);
      return redirectResponse(
        'https://github.com/Ericfeng84/DITAEditor/releases/tag/v1.12.0',
        302,
      );
    });

    const state = await checkForDesktopUpdate({
      currentVersion: '1.9.0',
      platform: 'darwin',
      arch: 'arm64',
      fetchImpl: impl,
      now: fixedNow,
    });

    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toBe(DEFAULT_RELEASE_API_URL);
    expect(calls[1]?.url).toBe(DEFAULT_RELEASE_WEB_URL);
    expect(calls[1]?.init?.redirect).toBe('manual');

    expect(state.status).toBe('available');
    expect(state.latestVersion).toBe('1.12.0');
    expect(state.latestTag).toBe('v1.12.0');
    expect(state.downloadUrl).toBe(
      'https://github.com/Ericfeng84/DITAEditor/releases/tag/v1.12.0',
    );
    expect(state.releaseUrl).toBe(
      'https://github.com/Ericfeng84/DITAEditor/releases/tag/v1.12.0',
    );
    expect(state.error).toBeNull();
  });

  it('handles HTTP 429 rate limits the same way', async () => {
    const state = await checkForDesktopUpdate({
      currentVersion: '1.9.0',
      fetchImpl: recordingFetch((_call, index) =>
        index === 0
          ? jsonResponse({ message: 'secondary rate limit' }, 429)
          : redirectResponse('https://github.com/Ericfeng84/DITAEditor/releases/tag/v1.9.0'),
      ).impl,
      now: fixedNow,
    });
    expect(state.status).toBe('up-to-date');
    expect(state.latestVersion).toBe('1.9.0');
  });

  it('uses an injected webLatestUrl for the fallback even with a custom apiUrl', async () => {
    const { calls, impl } = recordingFetch((_call, index) =>
      index === 0
        ? jsonResponse({}, 403)
        : redirectResponse('https://mirror.example.com/releases/tag/v1.11.0'),
    );
    const state = await checkForDesktopUpdate({
      currentVersion: '1.9.0',
      apiUrl: 'https://mirror.example.com/api/latest',
      webLatestUrl: 'https://mirror.example.com/releases/latest',
      fetchImpl: impl,
      now: fixedNow,
    });
    expect(calls[1]?.url).toBe('https://mirror.example.com/releases/latest');
    expect(state.status).toBe('available');
    expect(state.latestVersion).toBe('1.11.0');
    expect(state.releaseUrl).toBe('https://mirror.example.com/releases/tag/v1.11.0');
  });

  it('errors when a custom apiUrl is rate limited and no fallback page is available', async () => {
    const { calls, impl } = recordingFetch(() => jsonResponse({}, 403));
    const state = await checkForDesktopUpdate({
      currentVersion: '1.9.0',
      apiUrl: 'https://mirror.example.com/api/latest',
      fetchImpl: impl,
      now: fixedNow,
    });
    expect(calls).toHaveLength(1);
    expect(state.status).toBe('error');
    expect(state.error).toContain('403');
  });

  it('errors when the rate-limit redirect has no tag', async () => {
    const state = await checkForDesktopUpdate({
      currentVersion: '1.9.0',
      fetchImpl: recordingFetch((_call, index) =>
        index === 0 ? jsonResponse({}, 403) : redirectResponse(null, 302),
      ).impl,
      now: fixedNow,
    });
    expect(state.status).toBe('error');
    expect(state.error).toMatch(/rate limit/i);
  });

  it('honours DITA_UPDATE_CHECK_URL when no apiUrl is given', async () => {
    process.env.DITA_UPDATE_CHECK_URL = 'https://mirror.example.com/releases/latest';
    const { calls, impl } = recordingFetch(() => jsonResponse(releasePayload()));
    const state = await checkForDesktopUpdate({
      currentVersion: '1.9.0',
      fetchImpl: impl,
      now: fixedNow,
    });
    expect(calls[0]?.url).toBe('https://mirror.example.com/releases/latest');
    expect(state.status).toBe('available');
  });

  it('reports network failures without throwing', async () => {
    const state = await checkForDesktopUpdate({
      currentVersion: '1.9.0',
      fetchImpl: async () => {
        throw new TypeError('fetch failed');
      },
      now: fixedNow,
    });
    expect(state.status).toBe('error');
    expect(state.error).toBe('fetch failed');
    expect(state.checkedAt).toBe(new Date(FIXED_NOW).toISOString());
    expect(state.downloadUrl).toBeNull();
  });

  it('reports malformed JSON without throwing', async () => {
    const state = await checkForDesktopUpdate({
      currentVersion: '1.9.0',
      fetchImpl: async () => new Response('<html>nope</html>', { status: 200 }),
      now: fixedNow,
    });
    expect(state.status).toBe('error');
    expect(state.error).toMatch(/invalid JSON/i);
  });

  it('reports unexpected payloads and non-2xx responses', async () => {
    const notAnObject = await checkForDesktopUpdate({
      currentVersion: '1.9.0',
      fetchImpl: async () => jsonResponse('nope'),
      now: fixedNow,
    });
    expect(notAnObject.status).toBe('error');

    const serverError = await checkForDesktopUpdate({
      currentVersion: '1.9.0',
      fetchImpl: async () => jsonResponse({}, 500),
      now: fixedNow,
    });
    expect(serverError.status).toBe('error');
    expect(serverError.error).toContain('500');
  });

  it('aborts and reports a timeout', async () => {
    const hangingFetch: DesktopFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        const signal = init?.signal;
        const abort = () => {
          const error = new Error('The operation was aborted');
          error.name = 'AbortError';
          reject(error);
        };
        if (signal?.aborted) {
          abort();
          return;
        }
        signal?.addEventListener('abort', abort, { once: true });
      });

    const state = await checkForDesktopUpdate({
      currentVersion: '1.9.0',
      fetchImpl: hangingFetch,
      timeoutMs: 10,
      now: fixedNow,
    });
    expect(state.status).toBe('error');
    expect(state.error).toMatch(/timed out after 10 ms/);
  });

  it('trims release notes and echoes the dismissed version', async () => {
    const longBody = 'x'.repeat(MAX_RELEASE_NOTES_LENGTH * 2);
    const state = await checkForDesktopUpdate({
      currentVersion: '1.9.0',
      dismissedVersion: '1.10.0',
      fetchImpl: async () => jsonResponse(releasePayload({ body: longBody })),
      now: fixedNow,
    });
    expect(state.releaseNotes).not.toBeNull();
    expect(state.releaseNotes?.length).toBeLessThanOrEqual(MAX_RELEASE_NOTES_LENGTH);
    expect(state.releaseNotes?.endsWith('…')).toBe(true);
    expect(state.dismissedVersion).toBe('1.10.0');
  });

  it('ignores an invalid html_url and derives the tag page', async () => {
    const state = await checkForDesktopUpdate({
      currentVersion: '1.9.0',
      fetchImpl: async () => jsonResponse(releasePayload({ html_url: 'javascript:alert(1)' })),
      now: fixedNow,
    });
    expect(state.releaseUrl).toBe(
      'https://github.com/Ericfeng84/DITAEditor/releases/tag/v1.10.0',
    );
  });
});

describe('DesktopUpdateState shape', () => {
  it('matches the section-2 IPC contract', () => {
    const state = createInitialUpdateState('1.9.0');
    // Compile-time contract check plus runtime key assertion.
    const keys: (keyof DesktopUpdateState)[] = [
      'status',
      'currentVersion',
      'latestVersion',
      'latestTag',
      'releaseName',
      'releaseUrl',
      'downloadUrl',
      'assetName',
      'assetSize',
      'publishedAt',
      'releaseNotes',
      'checkedAt',
      'dismissedVersion',
      'error',
    ];
    expect(Object.keys(state).sort()).toEqual([...keys].sort());
  });
});
