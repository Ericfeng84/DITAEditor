/**
 * XML diff layout (Phase 22): a real CodeMirror 6 `MergeView` instead of two `<textarea>`s.
 *
 * Phase 16 rendered the T0 baseline and the T1 proposal as plain textareas, so a reviewer had to
 * eyeball 200 lines of XML to find what changed, and got no syntax highlighting, no folding and no
 * undo. The merge view gives the same two panes the editor's own XML experience: XML parsing,
 * collapsing unchanged lines, a well-formedness badge, and — on the proposal side only — editing
 * with history.
 *
 * Guard rails kept from Phase 16: the baseline is never editable (it is the pre-translation
 * snapshot), the proposal pane is editable only while the surface is (`editable`), and external
 * state (a draft reset, a segment apply) is pushed in without re-emitting `onXmlDraftChange`, which
 * would otherwise loop.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { MergeView } from '@codemirror/merge';
import { xml as xmlLang } from '@codemirror/lang-xml';
import { history, historyKeymap, defaultKeymap, indentWithTab } from '@codemirror/commands';
import { EditorView, keymap, lineNumbers, highlightActiveLine } from '@codemirror/view';
import { checkXmlWellFormed } from '@dita/core';
import { AlertTriangle, CheckCircle2, Rows2 } from 'lucide-react';
import type { Translator } from './review-shared.js';

export interface XmlDiffViewProps {
  t: Translator;
  xmlDraft: string;
  baselineXml: string;
  editable: boolean;
  onXmlDraftChange: (value: string) => void;
  hint?: string | null;
}

const xmlTheme = EditorView.theme({
  '&': { height: '100%', fontSize: '11.5px' },
  '.cm-scroller': {
    overflow: 'auto',
    lineHeight: '1.6',
    fontFamily: 'var(--app-font-mono, "JetBrains Mono", "SFMono-Regular", Menlo, Consolas, monospace)',
  },
  '.cm-content': { padding: '6px 0' },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 6px 0 10px', minWidth: '28px' },
  '&.cm-focused': { outline: 'none' },
});

/**
 * The draft is an XML *fragment* while it is being edited (`<p>…</p>`), which a strict parser
 * rejects for the wrong reason. Wrapping lets the badge answer the only question it is asked: is
 * this still parseable XML?
 */
function isWellFormed(xml: string): { ok: boolean; message: string | null } {
  if (xml.trim().length === 0) return { ok: true, message: null };
  const direct = checkXmlWellFormed(xml, { position: false });
  if (direct.ok) return { ok: true, message: null };
  const wrapped = checkXmlWellFormed(`<review-fragment>${xml}</review-fragment>`, {
    position: false,
  });
  if (wrapped.ok) return { ok: true, message: null };
  return { ok: false, message: wrapped.error.message };
}

export function XmlDiffView({
  t,
  xmlDraft,
  baselineXml,
  editable,
  onXmlDraftChange,
  hint,
}: XmlDiffViewProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const mergeRef = useRef<MergeView | null>(null);
  /** Latest emitted value — lets the sync effect skip the echo of our own edit. */
  const emittedRef = useRef(xmlDraft);
  const onChangeRef = useRef(onXmlDraftChange);
  const draftRef = useRef(xmlDraft);
  const [collapse, setCollapse] = useState(true);

  onChangeRef.current = onXmlDraftChange;
  draftRef.current = xmlDraft;

  const wellFormed = useMemo(() => isWellFormed(xmlDraft), [xmlDraft]);

  // Mount per (collapse, editable) change: MergeView owns both panes, so re-creating is the only
  // honest way to toggle `collapseUnchanged`, and `editable` is a facet that would otherwise need a
  // Compartment for a control a reviewer toggles at most once per file.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    host.innerHTML = '';
    const merge = new MergeView({
      a: {
        doc: baselineXml,
        extensions: [
          EditorView.editable.of(false),
          EditorView.lineWrapping,
          lineNumbers(),
          xmlLang(),
          xmlTheme,
        ],
      },
      b: {
        doc: draftRef.current,
        extensions: [
          EditorView.editable.of(editable),
          EditorView.lineWrapping,
          lineNumbers(),
          highlightActiveLine(),
          xmlLang(),
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
          xmlTheme,
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return;
            const next = update.state.doc.toString();
            if (next === emittedRef.current) return;
            emittedRef.current = next;
            onChangeRef.current(next);
          }),
        ],
      },
      parent: host,
      highlightChanges: true,
      gutter: true,
      collapseUnchanged: collapse ? { margin: 3, minSize: 4 } : undefined,
    });
    merge.dom.style.height = '100%';
    merge.dom.style.width = '100%';
    merge.dom.style.minWidth = '0';
    merge.dom.style.overflow = 'auto';
    merge.a.dom.dataset.testid = 'review-xml-baseline';
    merge.b.dom.dataset.testid = 'review-xml-editor';
    mergeRef.current = merge;
    return () => {
      // A detached MergeView keeps listening to window resize; destroying it here is what keeps the
      // page from leaking one observer per layout switch (the Phase 16 textareas were free).
      mergeRef.current = null;
      merge.destroy();
      host.innerHTML = '';
    };
  }, [collapse, editable, baselineXml]);

  // External sync (draft applied, segment switched, discard): push the new text into the proposal
  // pane without echoing it back through `onXmlDraftChange`.
  useEffect(() => {
    const view = mergeRef.current?.b;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === xmlDraft) return;
    emittedRef.current = xmlDraft;
    view.dispatch({ changes: { from: 0, to: current.length, insert: xmlDraft } });
  }, [xmlDraft]);

  // Baseline changes only on a file switch, which the mount effect already handles.

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-slate-100/90" data-testid="review-xml-diff">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-slate-200 bg-white px-3">
        <p className="min-w-0 flex-1 truncate text-[11px] text-slate-500">
          {hint ?? t('translation.review.xmlDiffHint')}
        </p>
        {editable ? null : (
          <span className="shrink-0 rounded border border-slate-200 bg-slate-50 px-1.5 py-[0.5px] text-[10px] font-medium text-slate-500">
            {t('translation.review.xmlReadOnly')}
          </span>
        )}
        <button
          type="button"
          data-testid="review-xml-collapse-unchanged"
          aria-pressed={collapse}
          onClick={() => setCollapse((value) => !value)}
          className={`inline-flex h-6 shrink-0 items-center gap-1 rounded-md border px-1.5 text-[10.5px] font-medium transition-colors ${
            collapse
              ? 'border-blue-200 bg-blue-50 text-blue-700'
              : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-100'
          }`}
        >
          <Rows2 className="h-3 w-3" aria-hidden="true" />
          {t('translation.review.xmlCollapseUnchanged')}
        </button>
        <span
          data-testid="review-xml-wellformed"
          data-state={wellFormed.ok ? 'ok' : 'invalid'}
          aria-label={t('translation.review.xmlWellFormedAria')}
          title={wellFormed.ok ? t('translation.review.xmlWellFormed') : (wellFormed.message ?? '')}
          className={`inline-flex h-6 shrink-0 items-center gap-1 rounded-md border px-1.5 text-[10.5px] font-medium ${
            wellFormed.ok
              ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
              : 'border-rose-200 bg-rose-50 text-rose-700'
          }`}
        >
          {wellFormed.ok ? (
            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
          ) : (
            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
          )}
          <span className="max-w-[18rem] truncate">
            {wellFormed.ok
              ? t('translation.review.xmlWellFormed')
              : t('translation.review.xmlMalformed', { message: wellFormed.message ?? '' })}
          </span>
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-2 px-3 pt-2 text-[10.5px] text-slate-500">
        <span className="w-1/2 shrink-0 truncate rounded-t-md border border-b-0 border-slate-200 bg-slate-50/80 px-2 py-1 font-semibold uppercase tracking-wide">
          {t('translation.review.xmlPaneBaseline')} · {t('translation.review.targetT0')}
        </span>
        <span className="w-1/2 shrink-0 truncate rounded-t-md border border-b-0 border-slate-200 bg-slate-50/80 px-2 py-1 font-semibold uppercase tracking-wide">
          {t('translation.review.xmlPaneProposal')} · {t('translation.review.targetT1')}
        </span>
      </div>
      <div
        ref={hostRef}
        className="mx-3 mb-2 min-h-0 flex-1 overflow-hidden rounded-b-xl rounded-tr-xl border border-slate-200/90 bg-white"
      />
    </div>
  );
}
