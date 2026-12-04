/**
 * Phase 24 review & track-changes contracts, shared by `@dita/core`, `@dita/api`
 * and `@dita/web`. Zero Node dependencies so the same kernel runs in the browser
 * (`memory` workspace mode) and inside the API process.
 *
 * Binding design: docs/plans/phase24-comments-track-changes-review.md (Stage 1).
 */

/** Three-state track-changes canvas view. Only `all` is editable. */
export type TrackChangesDisplayMode = 'all' | 'final' | 'original';

/** Publish-time handling of pending revisions and XML comments. */
export type PublishReviewMode = 'clean-reject' | 'clean-accept' | 'review-highlight';

export type OxyChangeKind = 'insert' | 'delete';

/**
 * Decoded pseudo-attributes of an Oxygen `<?oxy_*?>` processing instruction.
 * Unknown keys written by external Oxygen releases are preserved in insertion order.
 */
export interface OxyPiAttributes {
  author: string;
  timestamp: string; // Oxygen format: YYYYMMDDTHHMMSS+ZZZZ
  comment?: string;
  content?: string;
  id?: string;
  parentID?: string;
  flag?: string; // 'done' when resolved
  mid?: string; // disambiguates overlapping ranges
  type?: string; // e.g. 'split'
  [extra: string]: string | undefined;
}

export interface OxyTrackedChange {
  /** Stable deterministic id derived from PI occurrence index + author + timestamp (or explicit id). */
  id: string;
  kind: OxyChangeKind;
  author: string;
  timestamp: string;
  /** Plain text preview for sidebar cards & tooltips. */
  textPreview: string;
  /** Raw deleted XML fragment (for `delete`) or inner XML (for `insert`). */
  rawContent: string;
  /** True when the PI pair spans block elements (e.g. around `<hazardstatement>`). */
  isBlockLevel: boolean;
  /** Source offsets (UTF-16 indices into XML string) for jump-to-source & exact edits. */
  startOffset: number;
  endOffset: number;
  line: number;
  column: number;
  /** Enclosing element path (0-based element child indices). */
  elementPath: number[];
}

export interface OxyCommentReply {
  id: string;
  parentId: string;
  author: string;
  timestamp: string;
  comment: string;
  resolved: boolean;
  startOffset: number;
  endOffset: number;
}

export interface OxyCommentItem {
  id: string;
  author: string;
  timestamp: string;
  comment: string;
  resolved: boolean;
  mid?: string;
  textPreview: string;
  isBlockLevel: boolean;
  startOffset: number;
  endOffset: number;
  line: number;
  column: number;
  elementPath: number[];
  replies: OxyCommentReply[];
}

export interface OxyReviewParseResult {
  changes: OxyTrackedChange[];
  comments: OxyCommentItem[];
  /** Unpaired / malformed oxy_* PIs preserved untouched and surfaced as diagnostics. */
  orphanedPis: Array<{ target: string; offset: number; line: number }>;
}

/** Three-signal anchor persisted in SQLite `review_threads` and resolved against DOM / PM Doc. */
export interface ReviewAnchor {
  elementId?: string | null;
  structuralPath: string; // e.g. "/task[0]/taskbody[0]/steps[0]/step[1]/cmd[0]"
  elementPath?: number[]; // optional fast path matching DitaMapNode.elementPath
  textQuote: string;
  textPrefix?: string;
  textSuffix?: string;
  /** Character offset inside the target element's flattened text at creation time. */
  quoteOffset?: number;
}

export interface ResolvedReviewAnchor {
  matched: boolean;
  confidence: 'exact-id' | 'structural-path' | 'quote-fallback' | 'orphaned';
  elementPath: number[] | null;
  /** ProseMirror document positions when resolved against a PM Doc. */
  pmFrom?: number;
  pmTo?: number;
  /** Source 1-based line for CodeMirror navigation. */
  line?: number;
}

export interface PublishSmeCommentInput {
  id: string;
  authorName: string;
  createdAt: string;
  body: string;
  suggestedText?: string | null;
  anchor: ReviewAnchor;
  replies: Array<{ authorName: string; createdAt: string; body: string }>;
}

/** Compact pending-revision summary used by the Check-in gate and sidebar badges. */
export interface PendingTrackedChangesSummary {
  insertions: number;
  deletions: number;
  total: number;
  xmlCommentsOpen: number;
}
