import { isDitaMapPath } from '@dita/core';

/** `keys.ditamap` / `*-keys.ditamap` are supporting maps, never a manual root map. */
const KEYDEF_MAP_PATTERN = /(^|\/)(keys\.(?:ditamap|bookmap)|[^/]*-keys\.(?:ditamap|bookmap))$/i;

/**
 * Resolves the root map of a manual from its file tree: explicit default → root-level map →
 * first map anywhere. The same ordering the workbench uses when it boots a workspace, so a new
 * language manual opens on the map its source edition is built from.
 */
export function pickSourceRootMap(
  paths: readonly string[],
  defaultRootMap: string | null | undefined,
): string | null {
  const declared = defaultRootMap?.trim();
  if (declared && paths.includes(declared)) return declared;

  const maps = paths
    .filter((entry) => isDitaMapPath(entry))
    .sort((a, b) => a.localeCompare(b));
  const preferred = maps.filter((entry) => !KEYDEF_MAP_PATTERN.test(entry));
  const candidates = preferred.length > 0 ? preferred : maps;
  return candidates.find((entry) => !entry.includes('/')) ?? candidates[0] ?? null;
}
