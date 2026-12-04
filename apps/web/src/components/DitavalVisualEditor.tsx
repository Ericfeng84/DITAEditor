import { useMemo, useState } from 'react';
import {
  DITA_PROFILING_ATTRS,
  addDitavalRule,
  checkXmlWellFormed,
  deleteDitavalRule,
  parseEditableDitaval,
  reorderDitavalRule,
  setDitavalDefaultAction,
  setDitavalStyleConflict,
  updateDitavalRule,
  type DitavalAction,
  type DitavalDefaultAction,
  type DitavalFlagEndpoint,
  type EditableDitavalDocument,
  type EditableDitavalRule,
} from '@dita/core';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Code2,
  Eye,
  Filter,
  Lock,
  Plus,
  Trash2,
} from 'lucide-react';
import { useI18n } from '../i18n/index.js';

/**
 * Phase 25 Stage 4 — `.ditaval` dual-mode visual editor.
 *
 * The whole surface is a pure function of `xml`: every edit is expressed as one of the lossless
 * `@dita/core` mutators (`setDitavalDefaultAction`, `setDitavalStyleConflict`, `addDitavalRule`,
 * `updateDitavalRule`, `deleteDitavalRule`, `reorderDitavalRule`) applied to the current buffer and
 * handed back through `onChangeXml`, so the XML declaration, `<!DOCTYPE val …>`, comments, PIs and
 * unknown attributes survive untouched (AGENTS.md §4.1).
 *
 * Rules are addressed by `elementIndex` (0-based among the `<val>` element children), which is what
 * the kernel uses to anchor a rule even when two rules share the same `@att` / `@val`.
 */

export interface DitavalVisualEditorProps {
  filePath: string;
  xml: string;
  /** `true` while the file is not checked out — every edit attempt nudges instead of writing. */
  readOnly?: boolean;
  onReadOnlyEditAttempt?: () => void;
  /** Persists the mutated buffer into the active tab (one transaction per edit). */
  onChangeXml: (nextXml: string) => void;
  /** Switches the tab to XML Source (used by the quick switch and the malformed fallback). */
  onOpenSourceMode: () => void;
  /** This file is currently the Map panel's active preview filter. */
  isActivePreview: boolean;
  /** Makes this file the active preview filter (and switches to `dim-excluded` when needed). */
  onSetActivePreview: () => void;
  /** Suggested profiling values per attribute (`profilingCatalog` from the workspace index). */
  profilingCatalog?: Record<string, readonly string[]>;
}

/** Actions offered per rule kind (`<revprop>` never excludes — DITA 1.3 semantics). */
const PROP_ACTIONS: readonly DitavalAction[] = ['include', 'exclude', 'passthrough', 'flag'];
const REVPROP_ACTIONS: readonly DitavalAction[] = ['include', 'passthrough', 'flag'];
const DEFAULT_ACTIONS: readonly DitavalDefaultAction[] = ['include', 'exclude', 'passthrough'];
const STYLE_OPTIONS: readonly string[] = [
  'bold',
  'italic',
  'underline',
  'double-underline',
  'overline',
  'line-through',
];

const ACTION_PILL: Record<DitavalAction, string> = {
  include: 'bg-emerald-50 text-emerald-800 ring-emerald-200',
  exclude: 'bg-rose-50 text-rose-800 ring-rose-200',
  passthrough: 'bg-slate-100 text-slate-700 ring-slate-200',
  flag: 'bg-blue-50 text-blue-800 ring-blue-200',
};

type DitavalRulePatch = Parameters<typeof updateDitavalRule>[2];
type TranslateFn = ReturnType<typeof useI18n>['t'];

/**
 * Identity of a rule's expandable drawer.
 *
 * Keyed by kind + position **within its own rule list** (never by `elementIndex`): inserting the
 * global `<style-conflict>` element as a new first child of `<val>` shifts every `<prop>`'s
 * `elementIndex` by one, and an index-keyed drawer would silently jump to the neighbouring row.
 */
function ruleKey(
  rule: Pick<EditableDitavalRule, 'kind' | 'elementIndex'>,
  siblings?: readonly EditableDitavalRule[],
): string {
  const position = siblings ? siblings.indexOf(rule as EditableDitavalRule) : -1;
  return `${rule.kind}:${position >= 0 ? position : rule.elementIndex}`;
}

/** `#rrggbb` guard: a native colour swatch can only round-trip a hex value. */
function hexOrFallback(value: string | undefined): string {
  return value && /^#[0-9a-fA-F]{6}$/.test(value) ? value : '#000000';
}

interface ColorFieldProps {
  label: string;
  value: string | undefined;
  placeholder: string;
  readOnly: boolean;
  onAttempt: (next: string) => void;
}

function ColorField({ label, value, placeholder, readOnly, onAttempt }: ColorFieldProps) {
  // A native `<input type="color">` cannot express "unset": it always reports a hex value, so an
  // empty `<prop>` colour would paint a solid black swatch. Render our own swatch (dashed +
  // diagonal slash when unset, the real colour when set) and keep the native picker transparent
  // on top of it as the click target.
  const isSet = value !== undefined && /^#[0-9a-fA-F]{6}$/.test(value);
  return (
    <div className="flex min-w-0 items-center gap-1">
      <span
        className={`relative h-6 w-7 shrink-0 overflow-hidden rounded border ${
          isSet ? 'border-slate-300' : 'border-dashed border-slate-300 bg-slate-50'
        } ${readOnly ? 'cursor-not-allowed opacity-60' : ''}`}
        style={isSet ? { backgroundColor: value } : undefined}
        data-testid="ditaval-color-swatch"
        data-color-set={isSet ? 'true' : 'false'}
        title={isSet ? value : placeholder}
      >
        {isSet ? null : (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-[linear-gradient(135deg,transparent_45%,#cbd5e1_45%,#cbd5e1_55%,transparent_55%)]"
          />
        )}
        <input
          type="color"
          aria-label={label}
          value={hexOrFallback(value)}
          aria-disabled={readOnly}
          data-readonly={readOnly ? 'true' : 'false'}
          onChange={(ev) => onAttempt(ev.target.value)}
          className="absolute inset-0 h-full w-full cursor-pointer border-0 bg-transparent p-0 opacity-0"
        />
      </span>
      <input
        type="text"
        aria-label={label}
        value={value ?? ''}
        placeholder={placeholder}
        aria-disabled={readOnly}
        data-readonly={readOnly ? 'true' : 'false'}
        onChange={(ev) => onAttempt(ev.target.value)}
        className={`min-w-0 flex-1 rounded border border-slate-200 px-1.5 py-1 font-mono text-[11px] text-slate-800 focus:border-blue-500 focus:outline-none ${
          readOnly ? 'cursor-not-allowed bg-slate-50 text-slate-500' : 'bg-white'
        }`}
      />
    </div>
  );
}

interface FlagStylingPanelProps {
  rule: EditableDitavalRule;
  readOnly: boolean;
  onAttempt: (patch: DitavalRulePatch) => void;
  t: TranslateFn;
}

/** Expandable `<startflag>` / `<endflag>` / colour / style drawer of a single rule. */
function FlagStylingPanel({ rule, readOnly, onAttempt, t }: FlagStylingPanelProps) {
  const flagEndpoint = (
    which: 'startFlag' | 'endFlag',
    endpoint: DitavalFlagEndpoint | undefined,
  ) => (
    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
      <label className="block">
        <span className="mb-0.5 block text-[10px] font-medium text-slate-500">
          {t('ditaval.flag.imageref')}
        </span>
        <input
          type="text"
          value={endpoint?.imageref ?? ''}
          placeholder={t('ditaval.flag.imagerefPlaceholder')}
          aria-disabled={readOnly}
          data-readonly={readOnly ? 'true' : 'false'}
          data-testid={`ditaval-${which}-imageref`}
          onChange={(ev) => {
            const next = { ...(endpoint ?? {}), imageref: ev.target.value };
            onAttempt(which === 'startFlag' ? { startFlag: next } : { endFlag: next });
          }}
          className="w-full rounded border border-slate-200 px-1.5 py-1 font-mono text-[11px] text-slate-800 focus:border-blue-500 focus:outline-none"
        />
      </label>
      <label className="block">
        <span className="mb-0.5 block text-[10px] font-medium text-slate-500">
          {t('ditaval.flag.altText')}
        </span>
        <input
          type="text"
          value={endpoint?.altText ?? ''}
          placeholder={t('ditaval.flag.altPlaceholder')}
          aria-disabled={readOnly}
          data-readonly={readOnly ? 'true' : 'false'}
          data-testid={`ditaval-${which}-alt`}
          onChange={(ev) => {
            const next = { ...(endpoint ?? {}), altText: ev.target.value };
            onAttempt(which === 'startFlag' ? { startFlag: next } : { endFlag: next });
          }}
          className="w-full rounded border border-slate-200 px-1.5 py-1 font-mono text-[11px] text-slate-800 focus:border-blue-500 focus:outline-none"
        />
      </label>
    </div>
  );

  return (
    <div className="space-y-2 border-t border-slate-200 bg-slate-50/80 px-2.5 py-2">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <div>
          <span className="mb-0.5 block text-[10px] font-medium text-slate-500">
            {t('ditaval.flag.color')}
          </span>
          <ColorField
            label={t('ditaval.flag.color')}
            value={rule.color}
            placeholder="#cc0000"
            readOnly={readOnly}
            onAttempt={(next) => onAttempt({ color: next })}
          />
        </div>
        <div>
          <span className="mb-0.5 block text-[10px] font-medium text-slate-500">
            {t('ditaval.flag.backcolor')}
          </span>
          <ColorField
            label={t('ditaval.flag.backcolor')}
            value={rule.backcolor}
            placeholder="#fff4c2"
            readOnly={readOnly}
            onAttempt={(next) => onAttempt({ backcolor: next })}
          />
        </div>
        <label className="block">
          <span className="mb-0.5 block text-[10px] font-medium text-slate-500">
            {t('ditaval.flag.style')}
          </span>
          <select
            value={rule.style ?? ''}
            aria-disabled={readOnly}
            data-readonly={readOnly ? 'true' : 'false'}
            onChange={(ev) => onAttempt({ style: ev.target.value })}
            className="w-full rounded border border-slate-200 bg-white px-1.5 py-1 text-[11px] text-slate-800 focus:border-blue-500 focus:outline-none"
          >
            <option value="">{t('ditaval.flag.styleNone')}</option>
            {STYLE_OPTIONS.map((style) => (
              <option key={style} value={style}>
                {style}
              </option>
            ))}
          </select>
        </label>
      </div>

      {rule.kind === 'revprop' ? (
        <label className="block">
          <span className="mb-0.5 block text-[10px] font-medium text-slate-500">
            {t('ditaval.flag.changebar')}
          </span>
          <input
            type="text"
            value={rule.changebar ?? ''}
            placeholder="style:solid"
            aria-disabled={readOnly}
            data-readonly={readOnly ? 'true' : 'false'}
            onChange={(ev) => onAttempt({ changebar: ev.target.value })}
            className="w-full rounded border border-slate-200 px-1.5 py-1 font-mono text-[11px] text-slate-800 focus:border-blue-500 focus:outline-none"
          />
        </label>
      ) : null}

      <div>
        <p className="mb-1 text-[10px] font-semibold tracking-wide text-slate-500 uppercase">
          {t('ditaval.flag.startflag')}
        </p>
        {flagEndpoint('startFlag', rule.startFlag)}
      </div>
      <div>
        <p className="mb-1 text-[10px] font-semibold tracking-wide text-slate-500 uppercase">
          {t('ditaval.flag.endflag')}
        </p>
        {flagEndpoint('endFlag', rule.endFlag)}
      </div>
    </div>
  );
}

export function DitavalVisualEditor({
  filePath,
  xml,
  readOnly = false,
  onReadOnlyEditAttempt,
  onChangeXml,
  onOpenSourceMode,
  isActivePreview,
  onSetActivePreview,
  profilingCatalog = {},
}: DitavalVisualEditorProps) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  // Malformed XML must never reach the visual surface (AGENTS.md §4.3): fall back to Source.
  const parseState = useMemo(() => {
    const wellFormed = checkXmlWellFormed(xml, { position: false });
    if (!wellFormed.ok) {
      return {
        doc: null as EditableDitavalDocument | null,
        error: `L${wellFormed.error.line}:${wellFormed.error.column} — ${wellFormed.error.message}`,
      };
    }
    try {
      return { doc: parseEditableDitaval(xml), error: null as string | null };
    } catch (error) {
      return {
        doc: null as EditableDitavalDocument | null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }, [xml]);

  const doc = parseState.doc;

  /** Attribute names offered by the `att` combobox: OASIS defaults + whatever the workspace uses. */
  const attOptions = useMemo(() => {
    const out = new Set<string>(DITA_PROFILING_ATTRS);
    for (const key of Object.keys(profilingCatalog)) out.add(key);
    return [...out];
  }, [profilingCatalog]);

  const commit = (nextXml: string) => {
    if (nextXml === xml) return;
    onChangeXml(nextXml);
  };

  /** Every write goes through here so a not-checked-out file nudges instead of mutating. */
  const attempt = (run: () => void) => {
    if (readOnly) {
      onReadOnlyEditAttempt?.();
      return;
    }
    run();
  };

  const patchRule = (rule: EditableDitavalRule, patch: DitavalRulePatch) =>
    attempt(() => commit(updateDitavalRule(xml, rule.elementIndex, patch)));

  const removeRule = (rule: EditableDitavalRule) =>
    attempt(() => commit(deleteDitavalRule(xml, rule.elementIndex)));

  const moveRule = (
    rule: EditableDitavalRule,
    direction: -1 | 1,
    siblings: readonly EditableDitavalRule[],
  ) => {
    const position = siblings.findIndex((item) => item.elementIndex === rule.elementIndex);
    const neighbor = siblings[position + direction];
    if (!neighbor) return;
    // `reorderDitavalRule` puts the node at element-child index `to` in the final list, so the
    // neighbour's own index is exactly the target slot for a single-step move.
    attempt(() => commit(reorderDitavalRule(xml, rule.elementIndex, neighbor.elementIndex)));
  };

  const addPropRule = () =>
    attempt(() =>
      commit(
        addDitavalRule(xml, {
          kind: 'prop',
          att: attOptions[0] ?? 'audience',
          action: 'exclude',
        }),
      ),
    );

  const addRevpropRule = () =>
    attempt(() => commit(addDitavalRule(xml, { kind: 'revprop', action: 'flag' })));

  const applyStyleConflict = (fg: string | undefined, bg: string | undefined) =>
    attempt(() =>
      commit(
        setDitavalStyleConflict(
          xml,
          fg || bg
            ? {
                ...(fg ? { foregroundConflictColor: fg } : {}),
                ...(bg ? { backgroundConflictColor: bg } : {}),
              }
            : null,
        ),
      ),
    );

  if (!doc) {
    return (
      <div className="dita-scroller h-full overflow-y-auto bg-slate-100/80 p-6">
        <div className="mx-auto max-w-3xl rounded-xl border border-rose-200 bg-white p-6 shadow-xs">
          <div className="flex items-center gap-2 text-sm font-semibold text-rose-800">
            <AlertTriangle className="h-4 w-4 text-rose-600" aria-hidden="true" />
            <span>{t('ditaval.parseErrorTitle')}</span>
          </div>
          <p className="mt-2 font-mono text-xs text-rose-700">{parseState.error}</p>
          <button
            type="button"
            onClick={onOpenSourceMode}
            data-testid="ditaval-fix-in-source"
            className="mt-4 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-500"
          >
            {t('ditaval.fixInSource')}
          </button>
        </div>
      </div>
    );
  }

  const propRules = doc.propRules.filter(
    (rule) => rule.elementIndex !== doc.defaultRuleElementIndex,
  );
  const revpropRules = doc.revpropRules;

  const renderRuleRow = (
    rule: EditableDitavalRule,
    siblings: readonly EditableDitavalRule[],
    actions: readonly DitavalAction[],
    valueOptions: readonly string[],
  ) => {
    const key = ruleKey(rule, siblings);
    const isExpanded = expanded[key] === true;
    const attListId = `ditaval-att-${key}`;
    const valListId = `ditaval-val-${key}`;
    return (
      <div key={key} className="border-b border-slate-100 last:border-b-0">
        <div className="flex flex-wrap items-center gap-1.5 px-2.5 py-2">
          {rule.kind === 'prop' ? (
            <div className="min-w-[8rem] flex-1">
              <input
                type="text"
                list={attListId}
                aria-label={t('ditaval.col.att')}
                value={rule.att ?? ''}
                placeholder={t('ditaval.col.attPlaceholder')}
                aria-disabled={readOnly}
                data-readonly={readOnly ? 'true' : 'false'}
                data-testid="ditaval-rule-att"
                onChange={(ev) => patchRule(rule, { att: ev.target.value })}
                className="w-full rounded border border-slate-200 px-1.5 py-1 font-mono text-[11px] text-slate-800 focus:border-blue-500 focus:outline-none"
              />
              <datalist id={attListId}>
                {attOptions.map((att) => (
                  <option key={att} value={att} />
                ))}
              </datalist>
            </div>
          ) : (
            <span className="min-w-[8rem] flex-1 rounded border border-slate-100 bg-slate-50 px-1.5 py-1 font-mono text-[11px] text-slate-500">
              {t('ditaval.col.revpropTag')}
            </span>
          )}

          <div className="min-w-[8rem] flex-1">
            <input
              type="text"
              list={valListId}
              aria-label={t('ditaval.col.val')}
              value={rule.val ?? ''}
              placeholder={t('ditaval.col.valPlaceholder')}
              aria-disabled={readOnly}
              data-readonly={readOnly ? 'true' : 'false'}
              data-testid="ditaval-rule-val"
              onChange={(ev) => patchRule(rule, { val: ev.target.value })}
              className="w-full rounded border border-slate-200 px-1.5 py-1 font-mono text-[11px] text-slate-800 focus:border-blue-500 focus:outline-none"
            />
            <datalist id={valListId}>
              {valueOptions.map((val) => (
                <option key={val} value={val} />
              ))}
            </datalist>
          </div>

          <select
            aria-label={t('ditaval.col.action')}
            value={rule.action}
            aria-disabled={readOnly}
            data-readonly={readOnly ? 'true' : 'false'}
            data-testid="ditaval-rule-action"
            onChange={(ev) => patchRule(rule, { action: ev.target.value as DitavalAction })}
            className={`rounded px-1.5 py-1 text-[11px] font-semibold ring-1 focus:outline-none ${
              ACTION_PILL[rule.action]
            }`}
          >
            {actions.map((action) => (
              <option key={action} value={action}>
                {t(`ditaval.action.${action}`)}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setExpanded((prev) => ({ ...prev, [key]: !prev[key] }))}
            aria-expanded={isExpanded}
            data-testid="ditaval-rule-flags"
            className="rounded border border-slate-200 px-1.5 py-1 text-[10px] font-medium text-slate-600 hover:bg-slate-50"
          >
            {t('ditaval.flagsToggle')}
          </button>
          <button
            type="button"
            onClick={() => moveRule(rule, -1, siblings)}
            aria-label={t('ditaval.moveUp')}
            title={t('ditaval.moveUp')}
            className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
          >
            <ArrowUp className="h-3 w-3" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => moveRule(rule, 1, siblings)}
            aria-label={t('ditaval.moveDown')}
            title={t('ditaval.moveDown')}
            className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
          >
            <ArrowDown className="h-3 w-3" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => removeRule(rule)}
            aria-label={t('ditaval.deleteRule')}
            title={t('ditaval.deleteRule')}
            data-testid="ditaval-rule-delete"
            className="rounded p-1 text-slate-500 hover:bg-rose-100 hover:text-rose-600"
          >
            <Trash2 className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>

        {isExpanded ? (
          <FlagStylingPanel
            rule={rule}
            readOnly={readOnly}
            onAttempt={(patch) => patchRule(rule, patch)}
            t={t}
          />
        ) : null}
      </div>
    );
  };

  return (
    <div className="dita-scroller h-full overflow-y-auto bg-slate-100/80 p-6">
      <div className="mx-auto max-w-4xl space-y-5">
        {/* Header ----------------------------------------------------------- */}
        <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded bg-teal-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-teal-800">
              &lt;val&gt;
            </span>
            <span
              className="min-w-0 flex-1 truncate font-mono text-xs text-slate-600"
              title={filePath}
            >
              {filePath}
            </span>
            {isActivePreview ? (
              <span
                data-testid="ditaval-active-badge"
                className="inline-flex items-center gap-1 rounded-full bg-teal-50 px-2 py-0.5 text-[10px] font-semibold text-teal-800 ring-1 ring-teal-200"
              >
                <Filter className="h-3 w-3" aria-hidden="true" />
                {t('ditaval.activeBadge')}
              </span>
            ) : null}
            <button
              type="button"
              onClick={onSetActivePreview}
              data-testid="ditaval-set-active-preview"
              title={t('ditaval.setActiveTooltip')}
              className="inline-flex items-center gap-1 rounded-lg border border-teal-200 bg-teal-50 px-2.5 py-1 text-xs font-medium text-teal-800 hover:bg-teal-100"
            >
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              {t('ditaval.setActive')}
            </button>
            <button
              type="button"
              onClick={onOpenSourceMode}
              data-testid="ditaval-open-source"
              title={t('ditaval.openSourceTooltip')}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
              {t('ditaval.openSource')}
            </button>
          </div>

          <p className="mt-3 text-xs text-slate-500">{t('ditaval.headerHint')}</p>

          {readOnly ? (
            <div
              data-testid="ditaval-readonly-banner"
              className="mt-3 flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
            >
              <Lock className="h-3.5 w-3.5 shrink-0 text-amber-600" aria-hidden="true" />
              <span>{t('ditaval.readOnlyBanner')}</span>
            </div>
          ) : null}

          <p className="mt-3 font-mono text-[11px] text-slate-400">
            {t('ditaval.preserved', {
              doctype: doc.preservedMeta.hasDoctype
                ? t('ditaval.metaYes')
                : t('ditaval.metaNo'),
              comments: doc.preservedMeta.commentCount,
              pis: doc.preservedMeta.piCount,
            })}
          </p>
        </div>

        {/* Global policy --------------------------------------------------- */}
        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-xs">
          <h2 className="text-sm font-semibold text-slate-900">{t('ditaval.policyTitle')}</h2>
          <p className="mt-0.5 text-xs text-slate-500">{t('ditaval.policyHint')}</p>

          <div className="mt-3">
            <span className="mb-1 block text-[11px] font-medium text-slate-600">
              {t('ditaval.defaultActionLabel')}
            </span>
            <div
              role="group"
              aria-label={t('ditaval.defaultActionLabel')}
              className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-100/90 p-0.5"
            >
              {DEFAULT_ACTIONS.map((action) => {
                const selected = doc.defaultAction === action;
                return (
                  <button
                    key={action}
                    type="button"
                    aria-pressed={selected}
                    data-testid={`ditaval-default-${action}`}
                    data-readonly={readOnly ? 'true' : 'false'}
                    onClick={() => attempt(() => commit(setDitavalDefaultAction(xml, action)))}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                      selected
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {t(`ditaval.action.${action}`)}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <span className="mb-1 block text-[11px] font-medium text-slate-600">
                {t('ditaval.conflict.fg')}
              </span>
              <ColorField
                label={t('ditaval.conflict.fg')}
                value={doc.styleConflict?.foregroundConflictColor}
                placeholder="#cc0000"
                readOnly={readOnly}
                onAttempt={(next) =>
                  applyStyleConflict(next, doc.styleConflict?.backgroundConflictColor)
                }
              />
            </div>
            <div>
              <span className="mb-1 block text-[11px] font-medium text-slate-600">
                {t('ditaval.conflict.bg')}
              </span>
              <ColorField
                label={t('ditaval.conflict.bg')}
                value={doc.styleConflict?.backgroundConflictColor}
                placeholder="#fff4c2"
                readOnly={readOnly}
                onAttempt={(next) =>
                  applyStyleConflict(doc.styleConflict?.foregroundConflictColor, next)
                }
              />
            </div>
          </div>

          {doc.styleConflict ? (
            <button
              type="button"
              onClick={() => applyStyleConflict(undefined, undefined)}
              data-testid="ditaval-conflict-clear"
              className="mt-3 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              {t('ditaval.conflict.clear')}
            </button>
          ) : null}
        </section>

        {/* <prop> rules ------------------------------------------------------ */}
        <section className="rounded-xl border border-slate-200 bg-white shadow-xs">
          <div className="flex items-center gap-2 border-b border-slate-100 px-6 py-4">
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-semibold text-slate-900">{t('ditaval.propTitle')}</h2>
              <p className="mt-0.5 text-xs text-slate-500">{t('ditaval.propHint')}</p>
            </div>
            <button
              type="button"
              onClick={addPropRule}
              data-testid="ditaval-add-prop-rule"
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              {t('ditaval.addProp')}
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-100 bg-slate-50/60 px-2.5 py-1.5 text-[10px] font-semibold tracking-wide text-slate-500 uppercase">
            <span className="min-w-[8rem] flex-1">{t('ditaval.col.att')}</span>
            <span className="min-w-[8rem] flex-1">{t('ditaval.col.val')}</span>
            <span>{t('ditaval.col.action')}</span>
          </div>
          {propRules.length === 0 ? (
            <p className="px-6 py-5 text-xs text-slate-400">{t('ditaval.propEmpty')}</p>
          ) : (
            propRules.map((rule) =>
              renderRuleRow(
                rule,
                propRules,
                PROP_ACTIONS,
                (rule.att ? profilingCatalog[rule.att] : undefined) ?? [],
              ),
            )
          )}
        </section>

        {/* <revprop> rules --------------------------------------------------- */}
        <section className="rounded-xl border border-slate-200 bg-white shadow-xs">
          <div className="flex items-center gap-2 border-b border-slate-100 px-6 py-4">
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-semibold text-slate-900">{t('ditaval.revpropTitle')}</h2>
              <p className="mt-0.5 text-xs text-slate-500">{t('ditaval.revpropHint')}</p>
            </div>
            <button
              type="button"
              onClick={addRevpropRule}
              data-testid="ditaval-add-revprop-rule"
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              {t('ditaval.addRevprop')}
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-100 bg-slate-50/60 px-2.5 py-1.5 text-[10px] font-semibold tracking-wide text-slate-500 uppercase">
            <span className="min-w-[8rem] flex-1">{t('ditaval.col.revpropTag')}</span>
            <span className="min-w-[8rem] flex-1">{t('ditaval.col.val')}</span>
            <span>{t('ditaval.col.action')}</span>
          </div>
          {revpropRules.length === 0 ? (
            <p className="px-6 py-5 text-xs text-slate-400">{t('ditaval.revpropEmpty')}</p>
          ) : (
            revpropRules.map((rule) =>
              renderRuleRow(rule, revpropRules, REVPROP_ACTIONS, profilingCatalog.rev ?? []),
            )
          )}
        </section>
      </div>
    </div>
  );
}
