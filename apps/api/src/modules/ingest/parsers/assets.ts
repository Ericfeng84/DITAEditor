import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, resolve, sep } from 'node:path';
import {
  extractDataUriImages,
  type ExtractedDataUriImage,
  type ExtractedIngestAsset,
} from '@dita/core';

const IMAGE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.bmp',
  '.tif',
  '.tiff',
  '.avif',
]);

/** Directory names that must never be scanned for images, whatever the parser layout. */
const EXCLUDED_DIR_NAMES = new Set(['staged']);

export const ASSET_SCHEME = 'asset://';

/** Encodes `img_001` style ids with a stable 3-digit suffix (widening past `img_999`). */
export function assetIdFor(index: number): string {
  return `img_${String(index).padStart(3, '0')}`;
}

/** Highest `img_NNN` index already referenced by the Markdown, so new assets never collide. */
export function highestAssetIndex(markdown: string): number {
  let highest = 0;
  for (const match of markdown.matchAll(/asset:\/\/img_(\d+)\./g)) {
    const index = Number.parseInt(match[1] ?? '0', 10);
    if (Number.isFinite(index)) highest = Math.max(highest, index);
  }
  return highest;
}

function normalizeExtensionForAsset(extension: string): string {
  const lower = extension.toLowerCase();
  return lower === 'jpeg' ? 'jpg' : lower === 'svg+xml' ? 'svg' : lower;
}

/** Writes data-URI images to `assetsDir` and returns their asset metadata. */
export async function saveDataUriImages(
  images: readonly ExtractedDataUriImage[],
  assetsDir: string,
): Promise<ExtractedIngestAsset[]> {
  if (images.length === 0) return [];
  await mkdir(assetsDir, { recursive: true });
  const assets: ExtractedIngestAsset[] = [];
  for (const image of images) {
    const fileName = `${image.assetId}.${normalizeExtensionForAsset(image.extension)}`;
    await writeFile(join(assetsDir, fileName), Buffer.from(image.base64, 'base64'));
    assets.push({
      assetId: image.assetId,
      fileName,
      mediaType: image.mimeType,
      extension: normalizeExtensionForAsset(image.extension),
      byteLength: image.byteLength,
      base64: image.base64,
      origin: 'data-uri',
      sourcePath: join(assetsDir, fileName),
    });
  }
  return assets;
}

function isInsideDirectory(candidate: string, directory: string): boolean {
  const normalizedDirectory = resolve(directory);
  const normalizedCandidate = resolve(candidate);
  return (
    normalizedCandidate === normalizedDirectory ||
    normalizedCandidate.startsWith(normalizedDirectory + sep)
  );
}

/**
 * Recursively lists files under `dir` with the given extensions (sorted for determinism).
 * `excludeDirs` keeps parser asset directories out of the scan so freshly written images are
 * never re-copied as new assets.
 */
async function listFilesRecursive(
  dir: string,
  extensions: Set<string>,
  excludeDirs: readonly string[] = [],
): Promise<string[]> {
  const excluded = excludeDirs.map((entry) => resolve(entry));
  const found: string[] = [];

  const walk = async (current: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        if (EXCLUDED_DIR_NAMES.has(entry.name.toLowerCase())) continue;
        if (excluded.some((excludedDir) => resolve(full) === excludedDir)) continue;
        await walk(full);
        continue;
      }
      if (extensions.has(extname(entry.name).toLowerCase())) found.push(full);
    }
  };

  await walk(dir);
  return found;
}

export interface CopyReferencedImagesOptions {
  sourceDirs: readonly string[];
  assetsDir: string;
  startIndex?: number;
}

export interface CopyReferencedImagesResult {
  markdown: string;
  assets: ExtractedIngestAsset[];
  warnings: string[];
}

interface MarkdownImageRef {
  start: number;
  end: number;
  alt: string;
  target: string;
  /** Raw title including its surrounding quotes, or empty when absent. */
  title: string;
}

const MARKDOWN_SPACE = /[ \t\r\n]/;

/** Same balanced-bracket/escaped-quote grammar as `@dita/core`'s data-URI scanner. */
function scanMarkdownImageRefs(markdown: string): MarkdownImageRef[] {
  const refs: MarkdownImageRef[] = [];
  let searchFrom = 0;
  for (;;) {
    const start = markdown.indexOf('![', searchFrom);
    if (start < 0) break;
    let index = start + 2;
    let depth = 1;
    let altEnd = -1;
    while (index < markdown.length) {
      const char = markdown[index]!;
      if (char === '\\') {
        index += 2;
        continue;
      }
      if (char === '[') depth += 1;
      else if (char === ']') {
        depth -= 1;
        if (depth === 0) {
          altEnd = index;
          break;
        }
      }
      index += 1;
    }
    if (altEnd < 0) {
      searchFrom = start + 2;
      continue;
    }
    const alt = markdown.slice(start + 2, altEnd);
    let cursor = altEnd + 1;
    if (markdown[cursor] !== '(') {
      searchFrom = start + 2;
      continue;
    }
    cursor += 1;
    while (cursor < markdown.length && MARKDOWN_SPACE.test(markdown[cursor]!)) cursor += 1;

    let target: string;
    if (markdown[cursor] === '<') {
      const targetStart = cursor + 1;
      cursor += 1;
      while (cursor < markdown.length && markdown[cursor] !== '>') {
        if (markdown[cursor] === '\\') cursor += 1;
        cursor += 1;
      }
      if (cursor >= markdown.length) {
        searchFrom = start + 2;
        continue;
      }
      target = markdown.slice(targetStart, cursor);
      cursor += 1;
    } else {
      const targetStart = cursor;
      const isDataUri = markdown.startsWith('data:', targetStart);
      while (cursor < markdown.length) {
        const char = markdown[cursor]!;
        if (char === ')') break;
        if (MARKDOWN_SPACE.test(char)) {
          if (!isDataUri) break;
          let lookahead = cursor;
          while (lookahead < markdown.length && MARKDOWN_SPACE.test(markdown[lookahead]!)) {
            lookahead += 1;
          }
          const next = markdown[lookahead];
          if (next === ')' || next === '"' || next === "'") break;
          cursor = lookahead;
          continue;
        }
        cursor += 1;
      }
      target = markdown.slice(targetStart, cursor);
    }

    while (cursor < markdown.length && MARKDOWN_SPACE.test(markdown[cursor]!)) cursor += 1;
    let title = '';
    const opener = markdown[cursor];
    if (opener === '"' || opener === "'" || opener === '(') {
      const closer = opener === '(' ? ')' : opener;
      const titleStart = cursor;
      cursor += 1;
      let closed = false;
      while (cursor < markdown.length) {
        const char = markdown[cursor]!;
        if (char === '\\') {
          cursor += 2;
          continue;
        }
        if (char === closer) {
          cursor += 1;
          closed = true;
          break;
        }
        cursor += 1;
      }
      if (!closed) {
        searchFrom = start + 2;
        continue;
      }
      title = markdown.slice(titleStart, cursor);
      while (cursor < markdown.length && MARKDOWN_SPACE.test(markdown[cursor]!)) cursor += 1;
    }

    if (markdown[cursor] !== ')') {
      searchFrom = start + 2;
      continue;
    }
    refs.push({ start, end: cursor + 1, alt, target, title });
    searchFrom = cursor + 1;
  }
  return refs;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function normalizeReferencePath(value: string): string {
  return safeDecode(value.split('#')[0]!.split('?')[0]!)
    .replace(/\\/g, '/')
    .replace(/^\.\//, '');
}

function mediaTypeForExtension(extension: string): string {
  const lower = extension.toLowerCase();
  if (lower === 'jpg' || lower === 'jpeg') return 'image/jpeg';
  if (lower === 'svg') return 'image/svg+xml';
  if (lower === 'tif' || lower === 'tiff') return 'image/tiff';
  return `image/${lower}`;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Copies only the images the Markdown actually references out of parser output directories into
 * `assetsDir` and rewrites every reference to `asset://<fileName>`. Images already sitting in
 * `assetsDir` (data URIs materialised up front, MarkItDown media helper crops) are registered
 * in place — never copied a second time. Remote URLs and `asset://` references are untouched.
 */
export async function copyReferencedImages(
  markdown: string,
  options: CopyReferencedImagesOptions,
): Promise<CopyReferencedImagesResult> {
  const refs = scanMarkdownImageRefs(markdown).filter((ref) => {
    if (!ref.target) return false;
    if (ref.target.startsWith(ASSET_SCHEME)) return false;
    return !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(ref.target);
  });
  if (refs.length === 0) {
    const stripped = stripDataUris(markdown);
    return { markdown: stripped.markdown, assets: [], warnings: stripped.warnings };
  }

  const assetsDir = resolve(options.assetsDir);
  const sourceDirs = options.sourceDirs.map((dir) => resolve(dir));
  await mkdir(assetsDir, { recursive: true });

  const byName = new Map<string, string>();
  for (const file of await listFilesRecursive(assetsDir, IMAGE_EXTENSIONS)) {
    const name = basename(file);
    if (!byName.has(name)) byName.set(name, file);
  }

  const discovered: string[] = [];
  for (const dir of sourceDirs) {
    if (isInsideDirectory(dir, assetsDir)) continue;
    discovered.push(...(await listFilesRecursive(dir, IMAGE_EXTENSIONS, [assetsDir])));
  }
  for (const file of discovered) {
    const name = basename(file);
    if (!byName.has(name)) byName.set(name, file);
  }

  const assets: ExtractedIngestAsset[] = [];
  const warnings: string[] = [];
  const registered = new Map<string, string>();
  let index = options.startIndex ?? 1;

  const register = async (file: string): Promise<string> => {
    const existing = registered.get(file);
    if (existing) return existing;

    const insideAssetsDir = isInsideDirectory(file, assetsDir);
    const extension = extname(file).slice(1).toLowerCase();
    let fileName = basename(file);
    if (!insideAssetsDir) {
      fileName = `${assetIdFor(index++)}.${normalizeExtensionForAsset(extension)}`;
      await copyFile(file, join(assetsDir, fileName));
    }
    registered.set(file, fileName);
    if (!assets.some((asset) => asset.fileName === fileName)) {
      const size = (await stat(join(assetsDir, fileName))).size;
      assets.push({
        assetId: fileName.replace(/\.[^.]+$/, ''),
        fileName,
        mediaType: mediaTypeForExtension(extension),
        extension: normalizeExtensionForAsset(extension),
        byteLength: size,
        origin: 'referenced',
        sourcePath: join(assetsDir, fileName),
      });
    }
    return fileName;
  };

  let output = '';
  let cursor = 0;
  const missing: string[] = [];
  for (const ref of refs) {
    const cleaned = normalizeReferencePath(ref.target);
    const name = basename(cleaned);
    let file: string | undefined;
    if (isAbsolute(cleaned) && (await fileExists(cleaned))) {
      file = cleaned;
    } else {
      const assetCandidate = byName.get(name);
      if (assetCandidate) file = assetCandidate;
    }
    if (!file) {
      missing.push(ref.target);
      continue;
    }
    const fileName = await register(file);
    output += markdown.slice(cursor, ref.start);
    output += `![${ref.alt}](${ASSET_SCHEME}${fileName}${ref.title ? ` ${ref.title}` : ''})`;
    cursor = ref.end;
  }
  output += markdown.slice(cursor);

  if (missing.length > 0) {
    warnings.push(
      `Referenced images could not be located and were left in place: ${missing
        .slice(0, 5)
        .join(', ')}${missing.length > 5 ? ` (+${missing.length - 5} more)` : ''}.`,
    );
  }

  const stripped = stripDataUris(output);
  return { markdown: stripped.markdown, assets, warnings: [...warnings, ...stripped.warnings] };
}

/** Removes any leftover data URIs that were not converted into assets, reporting each type. */
function stripDataUris(markdown: string): { markdown: string; warnings: string[] } {
  const types = new Set<string>();
  let count = 0;
  const stripped = markdown.replace(
    /data:image\/([a-z0-9.+-]+);base64,[A-Za-z0-9+/=\s]+/gi,
    (_match, subtype: string) => {
      count += 1;
      types.add(`image/${subtype.toLowerCase()}`);
      return '';
    },
  );
  const warnings =
    count > 0
      ? [
          `Removed ${count} unextracted inline image data URI${count === 1 ? '' : 's'} (${[
            ...types,
          ].join(', ')}); the parser could not save them as assets.`,
        ]
      : [];
  return { markdown: stripped, warnings };
}

/**
 * Shared post-processing for every parser: lifts data URIs out of the Markdown, then copies the
 * images the Markdown references from parser output directories and rewrites those references.
 */
export async function materializeMarkdownAssets(
  markdown: string,
  assetsDir: string,
  referencedDirs: readonly string[] = [],
): Promise<{ markdown: string; assets: ExtractedIngestAsset[]; warnings: string[] }> {
  const extracted = extractDataUriImages(markdown);
  const dataUriAssets = await saveDataUriImages(extracted.images, assetsDir);
  const startIndex = highestAssetIndex(extracted.markdown) + 1;

  const copied = await copyReferencedImages(extracted.markdown, {
    sourceDirs: referencedDirs,
    assetsDir,
    startIndex,
  });
  return {
    markdown: copied.markdown,
    assets: [...dataUriAssets, ...copied.assets],
    warnings: copied.warnings,
  };
}

/** Finds the Markdown file a CLI engine produced inside its output directory. */
export async function findProducedMarkdown(outputDir: string): Promise<string | null> {
  const files = await listFilesRecursive(outputDir, new Set(['.md', '.markdown']));
  if (files.length === 0) return null;
  return files[0] ?? null;
}

export async function readTextFile(path: string): Promise<string> {
  return await readFile(path, 'utf8');
}

export type { ExtractedIngestAsset };
