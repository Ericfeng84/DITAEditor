/**
 * Canonical site URLs. Astro injects `SITE` / `BASE_URL` from `astro.config.mjs`, so the layout and
 * the components agree with the deployment target (root domain, sub-path, or file preview).
 */
const base = import.meta.env.BASE_URL || '/';
const site = (import.meta.env.SITE || 'https://ditaeditor.dev').replace(/\/$/, '');

const repo = 'https://github.com/Ericfeng84/DITAEditor';

/**
 * Release version injected at build time by `astro.config.ts` (`vite.define`) from
 * `RELEASE_VERSION` / `SITE_RELEASE_VERSION` or the root `package.json`. Desktop installers and
 * the web workbench share this single value, so a GitHub Release never needs a manual site bump.
 */
const releaseVersion =
  typeof __DITA_RELEASE_VERSION__ === 'string' && __DITA_RELEASE_VERSION__
    ? __DITA_RELEASE_VERSION__.replace(/^v/i, '')
    : '0.0.0';
const desktopTag = `v${releaseVersion}`;
const desktopVersion = releaseVersion;

/**
 * Download URLs deliberately target `/releases/latest/download/<asset>`: CI builds the
 * installers only after the GitHub Release is published, so pinning a tag (and its byte sizes)
 * would leave the site broken between the version bump and the finished build. GitHub resolves
 * the `latest` redirect to the newest non-draft, non-prerelease assets.
 */
function releaseAsset(name: string) {
  return {
    name,
    url: `${repo}/releases/latest/download/${name}`,
  };
}

export const DESKTOP = {
  version: desktopVersion,
  tag: desktopTag,
  macArch: 'Apple Silicon (arm64)',
  winArch: 'x64',
  dmg: releaseAsset(`DITAEditor-${desktopVersion}-mac-arm64.dmg`),
  macZip: releaseAsset(`DITAEditor-${desktopVersion}-mac-arm64.zip`),
  exe: releaseAsset(`DITAEditor-${desktopVersion}-win-x64.exe`),
  winZip: releaseAsset(`DITAEditor-${desktopVersion}-win-x64.zip`),
  releaseUrl: `${repo}/releases/tag/${desktopTag}`,
  latestUrl: `${repo}/releases/latest`,
  allReleasesUrl: `${repo}/releases`,
} as const;

export const SITE = {
  name: 'DITAEditor',
  /** Release version without a leading `v`, shared with the desktop/web builds. */
  version: releaseVersion,
  tag: desktopTag,
  tagline: {
    zh: '开源 Web DITA 1.3 结构化写作工作台',
    en: 'Open-source web workbench for DITA 1.3 structured authoring',
  },
  repo,
  licenseUrl: `${repo}/blob/main/LICENSE`,
  /**
   * Hosted full-trial workbench (GCP Cloud Run + subpath reverse proxy: DITA-OT
   * validation, HTML5 themes, Noto CJK PDF publishing, Git locks, AI proxy).
   * Every "online workbench" CTA across the site points here.
   */
  trialUrl: 'https://www.cemplatformcvs.cloud/dita',
  base,
  url: site,
  /** Bumped by hand when the site copy changes; printed in the footer for traceability. */
  edition: '2026.11',
} as const;

export function absoluteUrl(pathname: string): string {
  const clean = pathname.startsWith('/') ? pathname : `/${pathname}`;
  const prefixed = base === '/' ? clean : `${base.replace(/\/$/, '')}${clean}`;
  return `${site}${prefixed === '/' ? '/' : prefixed.replace(/\/{2,}/g, '/')}`;
}

export function assetUrl(pathname: string): string {
  const clean = pathname.startsWith('/') ? pathname : `/${pathname}`;
  return base === '/' ? clean : `${base.replace(/\/$/, '')}${clean}`;
}
