/**
 * Phase 23 — pure rules that drive the post-apply sync of the workbench.
 *
 * These live outside `App.tsx` because each one encodes a rule that is easy to get subtly wrong
 * (and impossible to unit-test while it is inlined in a 3k-line component):
 *
 * - `refactorReloadPaths`: which paths must be re-read from the server after a refactor apply.
 * - `refactorExpectedHashes`: which optimistic text hashes may be sent to `/api/refactor/apply`.
 * - `whereUsedSafeRenameRequest`: which rename request a Where-Used target maps onto.
 */
import type { RefactorRequest, WhereUsedTarget } from '@dita/core';
import type { RefactorAffectedFile } from './search-refactor-api.js';

/** The `renamed` payload shared by `RefactorApplyResult` and `MemoryRefactorApplyResult`. */
export interface RefactorRenameInfo {
  fromPath: string;
  toPath: string;
  isBinary: boolean;
}

/**
 * Maps a path through a completed rename. Open tabs and map buffers are remapped *before* any
 * content is reloaded, so every path handed to the server must go through this first.
 */
export function makeRefactorPathRemapper(
  renamed?: RefactorRenameInfo | undefined,
): (path: string) => string {
  return (path: string): string =>
    renamed && path === renamed.fromPath ? renamed.toPath : path;
}

/**
 * Paths to reload after an apply.
 *
 * Two rules matter:
 * 1. `appliedPaths` are reported against the *pre-rename* layout, so a primary file that was moved
 *    must be mapped forward — otherwise `reloadFilesFromDisk` 404s on the dead path.
 * 2. The rename target itself must be reloaded: its relative `<image>` / `<xref>` hrefs were
 *    rewritten by the move, and a stale in-memory tab would silently re-save the old hrefs.
 *    Binary renames carry no XML, so there is nothing to reload for them.
 */
export function refactorReloadPaths(input: {
  appliedPaths: readonly string[];
  renamed?: RefactorRenameInfo | undefined;
}): string[] {
  const renamePath = makeRefactorPathRemapper(input.renamed);
  return [
    ...new Set([
      ...input.appliedPaths.map(renamePath),
      ...(input.renamed && !input.renamed.isBinary ? [input.renamed.toPath] : []),
    ]),
  ];
}

/**
 * Optimistic hashes for `/api/refactor/apply`.
 *
 * Binary files never carry a text `baseHash` (`baseHash: ''`), and the server compares the value
 * against `computeContentHash(beforeXml)`. Sending `''` therefore looks like a stale document and
 * 409s every image rename from the UI.
 */
export function refactorExpectedHashes(
  files: readonly Pick<RefactorAffectedFile, 'filePath' | 'baseHash' | 'isBinary'>[],
): Record<string, string> {
  const hashes: Record<string, string> = {};
  for (const file of files) {
    if (!file.isBinary && file.baseHash) hashes[file.filePath] = file.baseHash;
  }
  return hashes;
}

/** Result of mapping a Where-Used target onto the safe-refactor dialog. */
export interface WhereUsedSafeRename {
  request: RefactorRequest;
  label: string;
}

/**
 * Where-Used → Safe Rename.
 *
 * `element` targets describing the topic root resolve to `targetKind: 'topic'` (there is no
 * element id to rename), which previously dead-ended the CTA. Every other target kind maps
 * straight onto its rename request.
 */
export function whereUsedSafeRenameRequest(
  target: WhereUsedTarget,
  rootMapPath: string | null,
): WhereUsedSafeRename {
  switch (target.kind) {
    case 'file':
    case 'asset':
      return {
        request: { kind: 'rename-file', fromPath: target.filePath, toPath: target.filePath, rootMapPath },
        label: target.filePath,
      };
    case 'key':
      return {
        request: {
          kind: 'rename-key',
          oldKey: target.key,
          newKey: target.key,
          ...(target.keyscope ? { keyscope: target.keyscope } : {}),
          rootMapPath,
        },
        label: target.key,
      };
    case 'element': {
      const elementId = target.elementId;
      if (!elementId || elementId === target.topicId) {
        // The reference points at the topic root: rename the topic id, not a phantom element.
        return {
          request: {
            kind: 'rename-id',
            filePath: target.filePath,
            oldId: target.topicId,
            newId: target.topicId,
            targetKind: 'topic',
            rootMapPath,
          },
          label: `${target.filePath}#${target.topicId}`,
        };
      }
      return {
        request: {
          kind: 'rename-id',
          filePath: target.filePath,
          oldId: elementId,
          newId: elementId,
          targetKind: 'element',
          topicId: target.topicId,
          rootMapPath,
        },
        label: `${target.filePath}#${elementId}`,
      };
    }
  }
}
