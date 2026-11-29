/**
 * GitHub Releases update check for the Electron shell.
 *
 * Deliberately dependency-free: the desktop build ships unsigned installers, so
 * `electron-updater` (which insists on signed feeds) is not an option. Instead the main
 * process reads the public "latest release" API, matches an installer for the current
 * OS/arch, and lets the renderer show an opt-in banner. Everything here is pure logic with
 * injectable `fetchImpl` / `now` so it can be unit tested without Electron or the network.
 */

import type { DesktopUpdateState } from './preload.js';

/** Public "latest release" API for the DITAEditor repository. */
export const DEFAULT_RELEASE_API_URL =
  'https://api.github.com/repos/Ericfeng84/DITAEditor/releases/latest';
/** Human-facing fallback: GitHub redirects this to the newest published release. */
export const DEFAULT_RELEASE_WEB_URL =
  'https://github.com/Ericfeng84/DITAEditor/releases/latest';

/** AbortController budget for a single update check. */
export const DEFAULT_UPDATE_TIMEOUT_MS = 10_000;
/** Release notes are shown in a small dialog, so keep only a readable excerpt. */
export const MAX_RELEASE_NOTES_LENGTH = 1200;

/** Minimal `fetch` shape used here; lets tests inject a deterministic implementation. */
export type DesktopFetch = (url: string, init?: RequestInit) => Promise<Response>;

/** One release asset as returned by the GitHub API. */
export interface ReleaseAssetInput {
  name?: string | null;
  browser_download_url?: string | null;
  size?: number | null;
}

/** Installer picked for the running platform. */
export interface SelectedReleaseAsset {
  name: string;
  url: string;
  size: number | null;
}

/** Parsed semantic version. `null` fields mean "not a version this code understands". */
export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

export interface CheckForDesktopUpdateOptions {
  /** Version of the running desktop shell (`app.getVersion()`). */
  currentVersion: string;
  /** Version the user chose to skip; echoed back in the returned state. */
  dismissedVersion?: string | null;
  /** Defaults to `process.platform`. */
  platform?: string;
  /** Defaults to `process.arch`. */
  arch?: string;
  /** Overrides the GitHub API URL (tests / self-hosted mirrors). */
  apiUrl?: string;
  /**
   * Page used for the 403/429 rate-limit fallback. Passing it also enables the fallback when
   * a custom `apiUrl` was supplied, which keeps tests and mirrors working.
   */
  webLatestUrl?: string;
  fetchImpl?: DesktopFetch;
  /** Injectable clock (ms since epoch) for deterministic `checkedAt` assertions. */
  now?: () => number;
  timeoutMs?: number;
  releaseNotesLimit?: number;
}

const SEMVER_PATTERN =
  /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * Strips decoration a release tag may carry (`v` prefix, `refs/tags/`, whitespace).
 * Returns `null` when the remainder is not a semantic version.
 */
export function normalizeVersion(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let value = raw.trim();
  if (value.length === 0) return null;
  value = value.replace(/^refs\/tags\//i, '');
  value = value.replace(/^[vV]/, '');
  value = value.trim();
  return parseSemver(value) ? value : null;
}

/** Parses `1.10.0-beta.1`; returns `null` for anything else. */
export function parseSemver(raw: unknown): ParsedSemver | null {
  if (typeof raw !== 'string') return null;
  const match = SEMVER_PATTERN.exec(raw.trim());
  if (!match) return null;
  const [, major, minor, patch, prerelease] = match;
  if (major === undefined || minor === undefined || patch === undefined) return null;
  return {
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
    prerelease: prerelease ? prerelease.split('.') : [],
  };
}

function comparePrereleaseIdentifiers(left: string, right: string): number {
  const leftNumeric = /^\d+$/.test(left);
  const rightNumeric = /^\d+$/.test(right);
  if (leftNumeric && rightNumeric) {
    return Math.sign(Number(left) - Number(right));
  }
  // Numeric identifiers always sort before alphanumeric ones.
  if (leftNumeric) return -1;
  if (rightNumeric) return 1;
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/**
 * Semver precedence comparison. Accepts `v`-prefixed tags.
 * Returns `null` when either side is not a semantic version, so callers can never treat
 * garbage as "up to date".
 */
export function compareSemver(left: unknown, right: unknown): number | null {
  const a = parseSemver(normalizeVersion(left) ?? left);
  const b = parseSemver(normalizeVersion(right) ?? right);
  if (!a || !b) return null;

  const core =
    Math.sign(a.major - b.major) ||
    Math.sign(a.minor - b.minor) ||
    Math.sign(a.patch - b.patch);
  if (core !== 0) return core;

  // A release outranks any prerelease of the same core version.
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;

  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const leftId = a.prerelease[index];
    const rightId = b.prerelease[index];
    // Fewer identifiers sort first (`1.0.0-alpha` < `1.0.0-alpha.1`).
    if (leftId === undefined) return -1;
    if (rightId === undefined) return 1;
    const diff = comparePrereleaseIdentifiers(leftId, rightId);
    if (diff !== 0) return diff;
  }
  return 0;
}

function preferAsset(
  assets: readonly ReleaseAssetInput[],
  matcher: (name: string) => boolean,
): SelectedReleaseAsset | null {
  for (const asset of assets) {
    if (typeof asset.name !== 'string') continue;
    const name = asset.name.trim();
    if (!name || !matcher(name.toLowerCase())) continue;
    const url =
      typeof asset.browser_download_url === 'string' ? asset.browser_download_url.trim() : '';
    if (!url) continue;
    return {
      name,
      url,
      size: typeof asset.size === 'number' && Number.isFinite(asset.size) ? asset.size : null,
    };
  }
  return null;
}

function endsWithAny(name: string, suffixes: readonly string[]): boolean {
  return suffixes.some((suffix) => name.endsWith(suffix));
}

/**
 * Picks the installer matching the running OS/arch. Order of preference:
 *
 * - macOS: `mac-<arch>.dmg` → any `.dmg` → `mac-<arch>.zip` → any `.zip`
 * - Windows: `win-<arch>.exe` → any `.exe` → `win-<arch>.zip` → any `.zip`
 *
 * The ZIP fallbacks matter when `electron-builder` published only archives; the release page
 * remains the last resort (handled by `checkForDesktopUpdate`).
 */
export function selectPlatformAsset(
  assets: readonly ReleaseAssetInput[] | null | undefined,
  platform: string,
  arch: string,
): SelectedReleaseAsset | null {
  if (!Array.isArray(assets) || assets.length === 0) return null;
  const normalizedArch = (arch || '').trim().toLowerCase();
  const archSuffix = normalizedArch ? `-${normalizedArch}` : '';
  const preferredBase = archSuffix ? [`mac${archSuffix}`, `win${archSuffix}`] : [];

  if (platform === 'darwin') {
    const [macPreferred] = preferredBase;
    return (
      (macPreferred ? preferAsset(assets, (name) => name.endsWith(`${macPreferred}.dmg`)) : null) ??
      preferAsset(assets, (name) => endsWithAny(name, ['.dmg'])) ??
      (macPreferred ? preferAsset(assets, (name) => name.endsWith(`${macPreferred}.zip`)) : null) ??
      preferAsset(assets, (name) => endsWithAny(name, ['.zip']))
    );
  }

  if (platform === 'win32') {
    const winPreferred = preferredBase[1];
    return (
      (winPreferred ? preferAsset(assets, (name) => name.endsWith(`${winPreferred}.exe`)) : null) ??
      preferAsset(assets, (name) => endsWithAny(name, ['.exe'])) ??
      (winPreferred ? preferAsset(assets, (name) => name.endsWith(`${winPreferred}.zip`)) : null) ??
      preferAsset(assets, (name) => endsWithAny(name, ['.zip']))
    );
  }

  return null;
}

/** Blank/cached state used before the first check and on every error path. */
export function createInitialUpdateState(
  currentVersion: string,
  dismissedVersion?: string | null,
): DesktopUpdateState {
  return {
    status: 'idle',
    currentVersion: typeof currentVersion === 'string' ? currentVersion.trim() : '',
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
    dismissedVersion: dismissedVersion ? dismissedVersion.trim() || null : null,
    error: null,
  };
}

interface GitHubReleasePayload {
  tag_name?: unknown;
  name?: unknown;
  html_url?: unknown;
  draft?: unknown;
  prerelease?: unknown;
  published_at?: unknown;
  body?: unknown;
  assets?: unknown;
}

function readString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function truncateReleaseNotes(body: unknown, limit: number): string | null {
  const text = readString(body);
  if (!text) return null;
  if (text.length <= limit) return text;
  return `${text.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
}

/** Turns a 403/429 rate-limit response into a tag via the `/releases/latest` redirect. */
async function resolveTagFromReleaseRedirect(
  fetchImpl: DesktopFetch,
  webLatestUrl: string,
  userAgent: string,
  signal: AbortSignal,
): Promise<string | null> {
  const response = await fetchImpl(webLatestUrl, {
    method: 'GET',
    redirect: 'manual',
    headers: {
      Accept: 'text/html',
      'User-Agent': userAgent,
    },
    signal,
  });
  const location =
    typeof response.headers?.get === 'function' ? response.headers.get('location') : null;
  if (!location) return null;
  const match = /\/releases\/tag\/([^/?#]+)\/?$/.exec(location.trim());
  if (!match || !match[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

function releasePageForTag(webLatestUrl: string, tag: string): string {
  try {
    const base = new URL(webLatestUrl);
    const trimmedPath = base.pathname.replace(/\/latest\/?$/, '');
    base.pathname = `${trimmedPath}/tag/${encodeURIComponent(tag)}`;
    base.search = '';
    base.hash = '';
    return base.toString();
  } catch {
    return `${DEFAULT_RELEASE_WEB_URL.replace(/\/latest$/, '')}/tag/${encodeURIComponent(tag)}`;
  }
}

function resolveReleaseUrl(htmlUrl: unknown, tag: string, webLatestUrl: string): string {
  const direct = readString(htmlUrl);
  if (direct) {
    try {
      const parsed = new URL(direct);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return direct;
    } catch {
      // Fall through to the derived URL.
    }
  }
  return releasePageForTag(webLatestUrl, tag);
}

/**
 * Checks GitHub Releases for a newer stable build.
 *
 * Never throws: every failure (offline, timeout, rate limit, malformed payload) is reported
 * as `status: 'error'` so a background check can never crash the shell.
 */
export async function checkForDesktopUpdate(
  options: CheckForDesktopUpdateOptions,
): Promise<DesktopUpdateState> {
  const now = options.now ?? Date.now;
  const fetchImpl: DesktopFetch = options.fetchImpl ?? ((url, init) => globalThis.fetch(url, init));
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_UPDATE_TIMEOUT_MS;
  const releaseNotesLimit = options.releaseNotesLimit ?? MAX_RELEASE_NOTES_LENGTH;

  const initial = createInitialUpdateState(options.currentVersion, options.dismissedVersion);
  const checkedAt = new Date(now()).toISOString();
  const errorState = (message: string): DesktopUpdateState => ({
    ...initial,
    status: 'error',
    checkedAt,
    error: message,
  });

  const explicitApiUrl = options.apiUrl?.trim() ?? '';
  const envApiUrl = process.env.DITA_UPDATE_CHECK_URL?.trim() ?? '';
  const apiUrl = explicitApiUrl || envApiUrl || DEFAULT_RELEASE_API_URL;
  const webLatestUrl = options.webLatestUrl?.trim() || DEFAULT_RELEASE_WEB_URL;
  // A custom endpoint may be a mirror that also rate limits; only the public GitHub API (or
  // an explicitly injected fallback page) can rely on the `/releases/latest` redirect.
  const canFallback = !explicitApiUrl && !envApiUrl ? true : Boolean(options.webLatestUrl);
  const userAgent = `DITAEditor/${initial.currentVersion || '0.0.0'}`;

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const describeFailure = (error: unknown): string => {
    if (timedOut) return `Update check timed out after ${timeoutMs} ms.`;
    if (error instanceof Error) {
      if (error.name === 'AbortError') return `Update check timed out after ${timeoutMs} ms.`;
      return error.message || 'Update check failed.';
    }
    return String(error);
  };

  try {
    let response: Response;
    try {
      response = await fetchImpl(apiUrl, {
        method: 'GET',
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': userAgent,
        },
        signal: controller.signal,
      });
    } catch (error) {
      return errorState(describeFailure(error));
    }

    if ((response.status === 403 || response.status === 429) && canFallback) {
      // GitHub rate-limits unauthenticated API calls; the HTML `latest` redirect still works.
      let tag: string | null = null;
      try {
        tag = await resolveTagFromReleaseRedirect(
          fetchImpl,
          webLatestUrl,
          userAgent,
          controller.signal,
        );
      } catch (error) {
        return errorState(
          `GitHub rate limit reached and the release redirect failed: ${describeFailure(error)}`,
        );
      }
      if (!tag) {
        return errorState(
          'GitHub rate limit reached and no release tag could be resolved from the redirect.',
        );
      }
      const latestVersion = normalizeVersion(tag);
      if (!latestVersion) return errorState(`Unrecognised release tag: ${tag}`);
      const releaseUrl = releasePageForTag(webLatestUrl, tag);
      const updateAvailable = (compareSemver(latestVersion, initial.currentVersion) ?? 0) > 0;
      return {
        ...initial,
        status: updateAvailable ? 'available' : 'up-to-date',
        latestVersion,
        latestTag: tag,
        releaseUrl,
        downloadUrl: releaseUrl,
        checkedAt,
      };
    }

    if (!response.ok) {
      return errorState(`GitHub release API responded with HTTP ${response.status}.`);
    }

    let payload: GitHubReleasePayload;
    try {
      payload = (await response.json()) as GitHubReleasePayload;
    } catch {
      return errorState('GitHub release API returned an invalid JSON payload.');
    }
    if (!payload || typeof payload !== 'object') {
      return errorState('GitHub release API returned an unexpected payload.');
    }

    // Drafts and prereleases are invisible to the "stable update" story: report up to date.
    if (payload.draft === true || payload.prerelease === true) {
      return { ...initial, status: 'up-to-date', checkedAt };
    }

    const latestTag = readString(payload.tag_name);
    if (!latestTag) return errorState('GitHub release API did not return a release tag.');
    const latestVersion = normalizeVersion(latestTag);
    if (!latestVersion) return errorState(`Unrecognised release tag: ${latestTag}`);

    const releaseUrl = resolveReleaseUrl(payload.html_url, latestTag, webLatestUrl);
    const assets = Array.isArray(payload.assets)
      ? (payload.assets as ReleaseAssetInput[])
      : [];
    const asset = selectPlatformAsset(assets, platform, arch);
    const updateAvailable = (compareSemver(latestVersion, initial.currentVersion) ?? 0) > 0;

    return {
      ...initial,
      status: updateAvailable ? 'available' : 'up-to-date',
      latestVersion,
      latestTag,
      releaseName: readString(payload.name),
      releaseUrl,
      downloadUrl: asset ? asset.url : releaseUrl,
      assetName: asset ? asset.name : null,
      assetSize: asset ? asset.size : null,
      publishedAt: readString(payload.published_at),
      releaseNotes: truncateReleaseNotes(payload.body, releaseNotesLimit),
      checkedAt,
    };
  } catch (error) {
    return errorState(describeFailure(error));
  } finally {
    clearTimeout(timer);
  }
}
