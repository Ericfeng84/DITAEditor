/**
 * Resolves the newest stable GitHub release asset for components that must not be pinned.
 *
 * `git` and `markitdown` (via `uv`) ship fixes continuously, so the installer records only the
 * component id and the download URL is resolved at install time:
 *
 * - success → `assets[]` of `<repo>/releases/latest`, first name matching the pattern;
 * - offline / 403 rate limit / renamed asset → the pinned fallback URL from the catalog.
 *
 * The resolver never throws: a component install must degrade to "slightly older but working"
 * instead of failing because GitHub's unauthenticated API quota (60/h per IP) is exhausted.
 */

export interface GithubAssetRequest {
  repo: string;
  /** RegExp source matched against asset names. */
  assetPattern: string;
  fallbackUrl: string;
  fallbackFileName: string;
  fallbackBytes?: number;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  log?: (message: string) => void;
}

export interface ResolvedGithubAsset {
  url: string;
  fileName: string;
  sizeBytes: number | null;
  /** Release tag (`v2.56.1.windows.1`) or `null` for the fallback. */
  version: string | null;
  source: 'github' | 'fallback';
}

interface GithubAssetJson {
  name?: unknown;
  browser_download_url?: unknown;
  size?: unknown;
}

interface GithubReleaseJson {
  tag_name?: unknown;
  assets?: unknown;
}

function readAsset(value: unknown): GithubAssetJson | null {
  if (!value || typeof value !== 'object') return null;
  return value as GithubAssetJson;
}

function readSize(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

export async function resolveLatestGithubAsset(
  request: GithubAssetRequest,
): Promise<ResolvedGithubAsset> {
  const fallback: ResolvedGithubAsset = {
    url: request.fallbackUrl,
    fileName: request.fallbackFileName,
    sizeBytes: request.fallbackBytes ?? null,
    version: null,
    source: 'fallback',
  };

  const fetchImpl = request.fetchImpl ?? fetch;
  try {
    const response = await fetchImpl(`https://api.github.com/repos/${request.repo}/releases/latest`, {
      redirect: 'follow',
      headers: {
        accept: 'application/vnd.github+json',
        // GitHub rejects API requests without a User-Agent.
        'user-agent': 'DITAEditor-Desktop',
      },
      ...(request.signal ? { signal: request.signal } : {}),
    });
    if (!response.ok) {
      request.log?.(`${request.repo}: GitHub API returned ${response.status}, using the pinned URL`);
      return fallback;
    }

    const release = (await response.json()) as GithubReleaseJson;
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const pattern = new RegExp(request.assetPattern);
    const version = typeof release.tag_name === 'string' ? release.tag_name : null;

    for (const entry of assets) {
      const asset = readAsset(entry);
      if (typeof asset?.name !== 'string' || !pattern.test(asset.name)) continue;
      if (typeof asset.browser_download_url !== 'string') continue;
      return {
        url: asset.browser_download_url,
        fileName: asset.name,
        sizeBytes: readSize(asset.size),
        version,
        source: 'github',
      };
    }

    request.log?.(
      `${request.repo}: no asset matched ${request.assetPattern} in ${version ?? 'latest'}, using the pinned URL`,
    );
    return fallback;
  } catch (error) {
    request.log?.(
      `${request.repo}: release lookup failed (${
        error instanceof Error ? error.message : String(error)
      }), using the pinned URL`,
    );
    return fallback;
  }
}
