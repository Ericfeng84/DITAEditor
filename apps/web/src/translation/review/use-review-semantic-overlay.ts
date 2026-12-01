/**
 * Phase 21 — semantic overlay for the read-only review paper.
 *
 * The review paper renders real DITA, so `keyref` / `conref` references must resolve against the
 * *manual the paper is showing* — the target manual when the reviewer reads the translation, the
 * source manual when they read the original. The workbench's active editor scope is a different
 * thing entirely, so the request carries explicit `x-dita-manual-id` / `x-dita-branch` headers and
 * lets the server pick the owning map (`autoRootMap: true`).
 *
 * Live edits make the XML change on every keystroke, so refetches are debounced; switching file or
 * language swaps immediately. Out-of-order responses are dropped by a monotonic request id, and a
 * failure is silent (`null`) because a missing keyref must never break the review.
 */
import { useEffect, useRef, useState } from 'react';
import type { DocumentSemanticOverlay } from '@dita/core';

import type { TranslationReviewPayload } from '../../services/translation-api.js';
import { resolveDocumentSemantics, type RequestScope } from '../../services/workspace-api.js';

const STATIC_DEMO = import.meta.env.VITE_STATIC_DEMO === 'true';

export interface ReviewSemanticOverlayParams {
  /** Only the visual paper resolves semantics; the outline fallback never does. */
  enabled: boolean;
  primary: 'target' | 'source';
  /** The XML currently rendered on the paper (live edits included). */
  xml: string;
  sourcePath: string;
  targetPath: string;
  link: TranslationReviewPayload['link'] | null;
  /** Debounce for live-edit refetches; the first load and scope switches stay immediate. */
  debounceMs?: number;
}

function normalizeOverlay(
  overlay: DocumentSemanticOverlay | null | undefined,
  filePath: string,
): DocumentSemanticOverlay | null {
  if (!overlay || typeof overlay !== 'object') return null;
  // Defensive: an older API build (or a mocked response) may omit the maps entirely.
  return {
    filePath: typeof overlay.filePath === 'string' ? overlay.filePath : filePath,
    rootMapPath: overlay.rootMapPath ?? null,
    keyrefs: overlay.keyrefs && typeof overlay.keyrefs === 'object' ? overlay.keyrefs : {},
    conrefs: overlay.conrefs && typeof overlay.conrefs === 'object' ? overlay.conrefs : {},
    diagnostics: Array.isArray(overlay.diagnostics) ? overlay.diagnostics : [],
  };
}

export function useReviewSemanticOverlay(
  params: ReviewSemanticOverlayParams,
): DocumentSemanticOverlay | null {
  const { enabled, primary, xml, sourcePath, targetPath, link, debounceMs = 250 } = params;

  const filePath = primary === 'target' ? targetPath : sourcePath;
  const manualId = primary === 'target' ? (link?.targetManualId ?? null) : (link?.sourceManualId ?? null);
  const branch = primary === 'target' ? (link?.targetBranch ?? null) : (link?.sourceBranch ?? null);

  const [overlay, setOverlay] = useState<DocumentSemanticOverlay | null>(null);
  const requestIdRef = useRef(0);
  const scopeKeyRef = useRef('');

  const scopeKey = `${primary}|${filePath}|${manualId ?? ''}|${branch ?? ''}`;
  const live = enabled && !STATIC_DEMO && Boolean(link) && Boolean(filePath) && Boolean(manualId);

  useEffect(() => {
    if (!live) {
      // Invalidate any in-flight response so it cannot resurrect a stale overlay.
      requestIdRef.current += 1;
      setOverlay(null);
      return;
    }

    const scopeChanged = scopeKeyRef.current !== scopeKey;
    scopeKeyRef.current = scopeKey;

    const scope: RequestScope = { manualId, branch };
    const requestId = (requestIdRef.current += 1);

    const run = async (): Promise<void> => {
      try {
        const next = await resolveDocumentSemantics(
          { filePath, rootMapPath: null, autoRootMap: true, xml },
          scope,
        );
        if (requestIdRef.current === requestId) setOverlay(normalizeOverlay(next, filePath));
      } catch {
        if (requestIdRef.current === requestId) setOverlay(null);
      }
    };

    const timer = setTimeout(() => {
      void run();
    }, scopeChanged ? 0 : debounceMs);
    return () => clearTimeout(timer);
  }, [live, scopeKey, filePath, manualId, branch, xml, debounceMs]);

  return overlay;
}
