import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { cp, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { httpError, isHttpError } from '../errors.js';
import type { GitManager } from '../git/git-manager.js';
import { sanitizeWorkspaceDirName } from '../files/workspace-fs.js';
import type { TranslationLinkService } from '../translation/link-service.js';
import type { TranslationManualSummary } from '../translation/types.js';
import type { ManualRegistryService, ManualView } from './manual-registry-service.js';
import { createZipFromDirectory } from '../publish/zip-store.js';

export interface ManualExportResult {
  zipPath: string;
  fileName: string;
  cleanup: () => Promise<void>;
}

export interface ManualExportServiceOptions {
  registry: ManualRegistryService;
  translationLinks: TranslationLinkService;
  git: GitManager;
  /** `<publishRoot>/exports`: temp materialization and the generated ZIP live here. */
  exportsRootDir: string;
}

interface EditionNode {
  key: string;
  manualId: string;
  branch: string;
  lang: string;
  manualName: string;
  rootDir: string;
  exists: boolean;
}

interface ManifestEdition {
  lang: string;
  manualId: string;
  manualName: string;
  branch: string;
  commit: string | null;
  role: 'source' | 'translation';
  fileCount: number;
  path: string;
  progressPercent: null;
}

interface ManifestFile {
  schemaVersion: 1;
  generator: 'DITAEditor';
  exportedAt: string;
  source: { manualId: string; name: string; lang: string };
  editions: ManifestEdition[];
  warnings: string[];
}

/** Directory names that are never part of a DITA baseline export. */
const EXPORT_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'out',
  '.turbo',
  'publish',
  'git-worktrees',
  'draft-assets',
  '.dita-workspaces',
  '.trash',
  '.DS_Store',
]);

function nodeKey(manualId: string, branch: string): string {
  return `${manualId}\u0000${branch}`;
}

function exportStamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}`
  );
}

async function countFiles(dir: string): Promise<number> {
  let total = 0;
  const walk = async (current: string): Promise<void> => {
    const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isDirectory()) {
        await walk(path.join(current, entry.name));
      } else if (entry.isFile()) {
        total += 1;
      }
    }
  };
  await walk(dir);
  return total;
}

/**
 * Phase 18 — export a manual and its complete connected language family as a DITA source ZIP.
 *
 * Reads only the clean baseline: Git manuals go through `git archive <branch>` (so untracked
 * files and every `working_drafts` row stay out), non-Git manuals copy the on-disk baseline with
 * operational directories filtered. No DITA-OT run, no XML rewrite, no permission by creator.
 */
export class ManualExportService {
  private readonly registry: ManualRegistryService;
  private readonly translationLinks: TranslationLinkService;
  private readonly git: GitManager;
  private readonly exportsRootDir: string;

  constructor(options: ManualExportServiceOptions) {
    this.registry = options.registry;
    this.translationLinks = options.translationLinks;
    this.git = options.git;
    this.exportsRootDir = path.resolve(options.exportsRootDir);
  }

  async createExport(manualId: string): Promise<ManualExportResult> {
    const seed = await this.registry.get(manualId);
    const generatedAt = new Date();
    mkdirSync(this.exportsRootDir, { recursive: true });
    const tmpRoot = path.join(this.exportsRootDir, `export-${randomUUID()}`);
    mkdirSync(tmpRoot, { recursive: true });
    const cleanup = async (): Promise<void> => {
      try {
        await rm(tmpRoot, { recursive: true, force: true });
      } catch {
        // A failed temp cleanup must never break the response.
      }
    };

    try {
      const result = await this.buildExport(seed, tmpRoot, generatedAt);
      return { ...result, cleanup };
    } catch (error) {
      await cleanup();
      if (isHttpError(error)) throw error;
      throw httpError(500, 'manuals.exportFailed', undefined, {
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async buildExport(
    seed: ManualView,
    tmpRoot: string,
    generatedAt: Date,
  ): Promise<{ zipPath: string; fileName: string }> {
    const warnings: string[] = [];
    const links = await this.translationLinks.listLinks({ manualId: seed.id });

    const nodes = new Map<string, EditionNode>();
    const outgoing = new Map<string, string[]>();
    const incoming = new Map<string, string>();

    const addNode = (node: EditionNode): void => {
      if (!nodes.has(node.key)) nodes.set(node.key, node);
    };
    const addEdge = (sourceKey: string, targetKey: string): void => {
      const targets = outgoing.get(sourceKey) ?? [];
      if (!targets.includes(targetKey)) targets.push(targetKey);
      outgoing.set(sourceKey, targets);
      if (!incoming.has(targetKey)) incoming.set(targetKey, sourceKey);
    };

    const seedKey = nodeKey(seed.id, seed.currentBranch);
    const seedNode: EditionNode = {
      key: seedKey,
      manualId: seed.id,
      branch: seed.currentBranch,
      lang: seed.sourceLang?.trim() || 'und',
      manualName: seed.name,
      rootDir: seed.rootDir,
      exists: seed.exists,
    };
    addNode(seedNode);

    for (const link of links) {
      const sourceNode = await this.endpointNode(
        link.sourceManualId,
        link.sourceBranch,
        link.sourceLang,
        link.sourceManual,
      );
      const targetNode = await this.endpointNode(
        link.targetManualId,
        link.targetBranch,
        link.targetLang,
        link.targetManual,
      );
      if (!sourceNode || !targetNode) {
        warnings.push(`translation link ${link.id} skipped: a manual no longer exists`);
        continue;
      }
      addNode(sourceNode);
      addNode(targetNode);
      addEdge(sourceNode.key, targetNode.key);
    }

    // Follow `target == current` edges upwards until no link points at the current node: that is
    // the family root, even when the caller opened a translated edition.
    let rootKey = seedKey;
    const walkedUp = new Set<string>();
    for (;;) {
      const parent = incoming.get(rootKey);
      if (!parent || walkedUp.has(rootKey) || parent === rootKey) break;
      walkedUp.add(rootKey);
      rootKey = parent;
      if (walkedUp.has(rootKey)) break;
    }

    // Depth-first over `source == current` edges, keeping the first edition per language.
    const editions: EditionNode[] = [];
    const visitedKeys = new Set<string>();
    const usedLangs = new Set<string>();
    const visit = (key: string): void => {
      if (visitedKeys.has(key)) return;
      visitedKeys.add(key);
      const node = nodes.get(key);
      if (!node) return;
      if (usedLangs.has(node.lang)) {
        warnings.push(`duplicate language ${node.lang} skipped (${node.manualId})`);
        return;
      }
      usedLangs.add(node.lang);
      editions.push(node);
      for (const target of outgoing.get(key) ?? []) visit(target);
    };
    visit(rootKey);
    if (editions.length === 0) throw httpError(409, 'manuals.exportEmpty');

    const safeName =
      sanitizeWorkspaceDirName(seed.name) || `manual-${seed.id.slice(0, 8)}`;
    const manualRoot = path.join(tmpRoot, safeName);
    mkdirSync(manualRoot, { recursive: true });

    const manifestEditions: ManifestEdition[] = [];
    let totalFiles = 0;
    for (const [index, edition] of editions.entries()) {
      const role: 'source' | 'translation' = index === 0 ? 'source' : 'translation';
      if (!edition.exists || !existsSync(edition.rootDir)) {
        if (index === 0) throw httpError(409, 'manuals.exportEmpty');
        warnings.push(`edition ${edition.lang} skipped: folder missing`);
        continue;
      }
      const destDir = path.join(manualRoot, edition.lang);
      let commit: string | null = null;
      try {
        commit = await this.materializeEdition(edition, destDir);
      } catch (error) {
        if (index === 0) {
          throw httpError(409, 'manuals.exportEmpty', undefined, {
            message: error instanceof Error ? error.message : String(error),
          });
        }
        await rm(destDir, { recursive: true, force: true }).catch(() => undefined);
        warnings.push(
          `edition ${edition.lang} skipped: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        continue;
      }
      const fileCount = await countFiles(destDir);
      if (fileCount === 0) {
        await rm(destDir, { recursive: true, force: true }).catch(() => undefined);
        if (index === 0) throw httpError(409, 'manuals.exportEmpty');
        warnings.push(`edition ${edition.lang} skipped: no baseline files`);
        continue;
      }
      totalFiles += fileCount;
      manifestEditions.push({
        lang: edition.lang,
        manualId: edition.manualId,
        manualName: edition.manualName,
        branch: edition.branch,
        commit,
        role,
        fileCount,
        path: `${edition.lang}/`,
        progressPercent: null,
      });
    }

    if (totalFiles === 0 || manifestEditions.length === 0) {
      throw httpError(409, 'manuals.exportEmpty');
    }

    const manifest: ManifestFile = {
      schemaVersion: 1,
      generator: 'DITAEditor',
      exportedAt: generatedAt.toISOString(),
      source: {
        manualId: seed.id,
        name: seed.name,
        lang: manifestEditions[0]?.lang ?? seedNode.lang,
      },
      editions: manifestEditions,
      warnings,
    };
    await writeFile(
      path.join(manualRoot, 'manifest.json'),
      `${JSON.stringify(manifest, null, 2)}\n`,
      'utf8',
    );

    const fileName = `${safeName}-${exportStamp(generatedAt)}.zip`;
    const zipPath = path.join(tmpRoot, fileName);
    const zip = await createZipFromDirectory(tmpRoot, zipPath);
    if (zip.entries === 0) throw httpError(409, 'manuals.exportEmpty');
    return { zipPath, fileName };
  }

  /** One endpoint of a translation link, falling back to the registry when the summary is gone. */
  private async endpointNode(
    manualId: string,
    branch: string,
    lang: string,
    summary: TranslationManualSummary | null,
  ): Promise<EditionNode | null> {
    if (summary) {
      return {
        key: nodeKey(manualId, branch),
        manualId,
        branch,
        lang: lang.trim() || 'und',
        manualName: summary.name,
        rootDir: summary.rootDir,
        exists: summary.exists,
      };
    }
    try {
      const manual = await this.registry.get(manualId);
      return {
        key: nodeKey(manualId, branch),
        manualId,
        branch,
        lang: lang.trim() || 'und',
        manualName: manual.name,
        rootDir: manual.rootDir,
        exists: manual.exists,
      };
    } catch {
      return null;
    }
  }

  /** Git: archive the branch (records the resolved SHA). Non-Git: copy the on-disk baseline. */
  private async materializeEdition(
    edition: EditionNode,
    destDir: string,
  ): Promise<string | null> {
    if (existsSync(path.join(edition.rootDir, '.git'))) {
      return await this.git.archiveRef(edition.rootDir, edition.branch, destDir);
    }
    const rootDir = edition.rootDir;
    await cp(rootDir, destDir, {
      recursive: true,
      force: true,
      dereference: false,
      filter: (source) => {
        if (path.resolve(source) === path.resolve(rootDir)) return true;
        return !EXPORT_SKIP_DIRS.has(path.basename(source));
      },
    });
    return null;
  }
}
