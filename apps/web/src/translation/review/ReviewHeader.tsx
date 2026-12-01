/**
 * Review header (Phase 22): a single 48px row with three zones.
 *
 * Phase 16 stacked a title row, a file-switcher cluster and a `review-subbar` of pills, QA badges,
 * lock state, progress and action feedback. That sub-bar is gone:
 *
 *  - *where am I* moved to the left queue (`ReviewQueueSidebar`) and the bottom `ReviewStatusBar`;
 *  - *how healthy is this file* collapsed into one quality pill in `SegmentFilterBar`;
 *  - *who holds the lock* moved into the inspector `info` tab, keeping only the lock toggle next to
 *    the segment filters.
 *
 * What is left is exactly what a reviewer does here: switch file, switch layout, walk the
 * edit → save → apply → check-in hand-off. The hand-off stays strictly serial (one primary fill),
 * because "apply" reading as "delivered" was the Phase 16 bug this ordering exists to prevent.
 */
import {
  AlignJustify,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CheckCheck,
  Columns2,
  ExternalLink,
  FileDiff,
  Languages,
  Loader2,
  PanelLeftOpen,
  PanelRightOpen,
  Save,
  Send,
  Upload,
} from 'lucide-react';
import type { MessageKey } from '../../i18n/index.js';
import type { IdentityResponse, IdentityUser } from '../../services/identity-api.js';
import { DesktopSettingsButton } from '../../desktop/DesktopSettingsDialog.js';
import { SessionSettingsMenu } from '../../components/SessionSettingsMenu';
import type {
  TranslationAiReviewReport,
  TranslationDitaOtItemReport,
  TranslationLockInfo,
  TranslationReviewSiblingView,
} from '../../services/translation-api.js';
import {
  CHANGE_TONE,
  ITEM_TONE,
  type ReviewViewMode,
  type Translator,
} from './review-shared.js';

export interface ReviewHeaderProps {
  t: Translator;
  sourcePath: string;
  targetPath: string;
  status: TranslationReviewSiblingView['status'];
  siblings: TranslationReviewSiblingView[];
  activeItemId: string;
  pendingOnly: boolean;
  onTogglePendingOnly: () => void;
  onSelectItem: (itemId: string) => void;
  onPrevItem: () => void;
  onNextItem: () => void;
  hasPrevItem: boolean;
  hasNextItem: boolean;
  viewMode: ReviewViewMode;
  onViewModeChange: (mode: ReviewViewMode) => void;
  dirtyCount: number;
  xmlDirty: boolean;
  saving: boolean;
  applying: boolean;
  checkingIn: boolean;
  checkedInHash: string | null;
  canSave: boolean;
  canApply: boolean;
  canCheckin: boolean;
  /**
   * `true` once the proposal has been written into the target draft (`approved_draft`).
   * Re-applying stays legal to refresh that draft, so this — not `canApply` — tells the step
   * indicator that step 2 is already done.
   */
  draftApplied: boolean;
  onSave: () => void;
  onApply: () => void;
  onCheckin: () => void;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
  errorCount: number;
  warningCount: number;
  glossaryCount: number;
  lock: TranslationLockInfo | null;
  segmentProgress: string;
  actionMessage: string | null;
  actionError: string | null;
  readOnly: boolean;
  onBack: () => void;
  /** Session chrome: who the draft actions speak for, switchable without leaving the review. */
  identity: IdentityResponse | null;
  currentUser: IdentityUser | null;
  onSwitchIdentity: (userId: string) => void;
  /** `null` while there is no applied draft to open in the target editor. */
  onOpenTargetEditor: (() => void) | null;
  /** Phase 16 — reviewer AI verdict (consumed by the inspector quality tab). */
  aiReview?: TranslationAiReviewReport | null;
  /** Phase 16 — DITA-OT strict result (consumed by the inspector quality tab). */
  ditaOtReport?: TranslationDitaOtItemReport | null;
  /** Phase 16 — file-level reviewer of the open item (`null` when unassigned). */
  reviewerId: string | null;
  /** Roster the assignment select offers; a writer/admin may change it, a viewer may not. */
  reviewerOptions: IdentityUser[];
  canAssignReviewer: boolean;
  onAssignReviewer: (reviewerId: string | null) => void;
  /* Phase 22 — three-zone header chrome. All optional so a standalone header render still works. */
  /** Whether the left queue pane is expanded right now. */
  queueOpen?: boolean;
  /** Renders the expand-queue affordance only while the queue is collapsed. */
  onToggleQueue?: (() => void) | null;
  sourceLang?: string | null;
  targetLang?: string | null;
}

const VIEWS: Array<{
  id: ReviewViewMode;
  labelKey: MessageKey;
  Icon: typeof Columns2;
}> = [
  { id: 'sideBySide', labelKey: 'translation.review.viewSideBySide', Icon: Columns2 },
  { id: 'stacked', labelKey: 'translation.review.viewStacked', Icon: AlignJustify },
  { id: 'hoverReading', labelKey: 'translation.review.viewHover', Icon: BookOpen },
  { id: 'xmlDiff', labelKey: 'translation.review.xmlDiff', Icon: FileDiff },
];

type ReviewStep = 1 | 2 | 3;
type ReviewStepState = 'done' | 'current' | 'upcoming';

function stepCaptionKey(step: ReviewStep | null): MessageKey {
  switch (step) {
    case 1:
      return 'translation.review.stepCaption.save';
    case 2:
      return 'translation.review.stepCaption.apply';
    case 3:
      return 'translation.review.stepCaption.checkin';
    case null:
      return 'translation.review.stepCaption.done';
  }
}

/** Numbered badge next to the label; `aria-hidden` keeps the accessible name the plain label. */
function StepBadge({ step }: { step: ReviewStep }) {
  return (
    <span
      aria-hidden="true"
      className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border border-current text-[10px] font-semibold leading-none opacity-70"
    >
      {step}
    </span>
  );
}

const BUTTON_BASE =
  'review-button inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border px-2 text-[11.5px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40';
const BUTTON_IDLE =
  'border-slate-200 bg-white text-slate-600 hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700';
const BUTTON_PRIMARY =
  'review-button--primary border-blue-600 bg-blue-600 text-white hover:border-blue-700 hover:bg-blue-700';
const ICON_BUTTON =
  'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 transition-colors hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 disabled:cursor-not-allowed disabled:opacity-40';

function basename(path: string): string {
  return path.split('/').filter(Boolean).at(-1) ?? path;
}

export function ReviewHeader({
  t,
  sourcePath,
  targetPath,
  status,
  activeItemId,
  siblings,
  dirtyCount,
  xmlDirty,
  saving,
  applying,
  checkingIn,
  checkedInHash,
  canSave,
  canApply,
  canCheckin,
  draftApplied,
  errorCount,
  warningCount,
  aiReview,
  ditaOtReport,
  onSave,
  onApply,
  onCheckin,
  viewMode,
  onViewModeChange,
  readOnly,
  onBack,
  onOpenTargetEditor,
  hasNextItem,
  onNextItem,
  identity,
  currentUser,
  onSwitchIdentity,
  inspectorOpen,
  onToggleInspector,
  queueOpen = false,
  onToggleQueue = null,
  sourceLang = null,
  targetLang = null,
}: ReviewHeaderProps) {
  const dirty = dirtyCount > 0 || xmlDirty;
  // Legality and progress are different questions. `canApply` stays true after a draft exists —
  // re-applying is how a reviewer refreshes the draft with newer revisions — so a finished step
  // must be read from the item's state, not from whether the button is enabled.
  const currentStep: ReviewStep | null = readOnly ? null : dirty ? 1 : draftApplied ? 3 : 2;
  const stepState = (step: ReviewStep): ReviewStepState => {
    if (currentStep === null) return 'done';
    if (step === currentStep) return 'current';
    return step < currentStep ? 'done' : 'upcoming';
  };
  const checkedIn = status === 'checked_in' || checkedInHash !== null;
  /* Mirror of the filter bar's gate aggregation: the toggle dot must never disagree with the pill. */
  const inspectorBadge: 'error' | 'warn' | null =
    errorCount > 0 || aiReview?.verdict === 'error' || ditaOtReport?.status === 'failed'
      ? 'error'
      : warningCount > 0 || aiReview?.verdict === 'revise'
        ? 'warn'
        : null;

  return (
    <header
      data-testid="review-header"
      aria-label={t('translation.review.headerAria')}
      className="grid h-12 w-full shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 border-b border-slate-200 bg-white/95 px-3 backdrop-blur"
    >
      {/* Zone 1 — identity: queue affordance, back, language pair, file, state. It owns the only
          flexible track in the header, so every child truncates instead of pushing zone 3 out. */}
      <div className="flex min-w-0 items-center gap-2 overflow-hidden">
        {!queueOpen && onToggleQueue ? (
          <button
            type="button"
            data-testid="review-expand-queue"
            onClick={onToggleQueue}
            title={t('translation.review.queueExpand')}
            aria-label={t('translation.review.queueExpand')}
            className={ICON_BUTTON}
          >
            <PanelLeftOpen className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        ) : null}
        <button
          type="button"
          onClick={onBack}
          className={`${BUTTON_BASE} ${BUTTON_IDLE}`}
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="hidden md:inline">{t('translation.review.back')}</span>
        </button>
        <span className="h-5 w-px shrink-0 bg-slate-200" aria-hidden="true" />
        <span
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white"
          aria-hidden="true"
        >
          <Languages className="h-3.5 w-3.5" />
        </span>
        <div className="min-w-0 leading-tight">
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              data-testid="review-language-pair"
              className="flex shrink-0 items-center gap-0.5 font-mono text-[10.5px] font-medium"
            >
              <span className="rounded bg-slate-100 px-1 py-[1px] text-slate-600">
                {sourceLang ?? '—'}
              </span>
              <span aria-hidden="true" className="text-slate-400">
                →
              </span>
              {/* The target language is what the reviewer edits, so it carries the accent. */}
              <span className="rounded bg-blue-50 px-1 py-[1px] text-blue-700 ring-1 ring-inset ring-blue-200/80">
                {targetLang ?? '—'}
              </span>
            </span>
            <h1
              data-testid="review-file-name"
              className="truncate text-xs font-bold tracking-tight text-slate-900"
            >
              {basename(targetPath)}
            </h1>
            <span
              className={`shrink-0 whitespace-nowrap rounded border px-1.5 py-[0.5px] text-[10px] font-medium ${
                ITEM_TONE[status] ?? ITEM_TONE.ready_for_review
              }`}
              data-testid="review-item-status"
            >
              {t(`translation.itemStatus.${status}` as never)}
            </span>
            {checkedIn && checkedInHash ? (
              <span
                className={`shrink-0 items-center gap-1 whitespace-nowrap rounded border px-1.5 py-[0.5px] font-mono text-[10px] font-medium ${CHANGE_TONE.added} inline-flex`}
                data-testid="review-checked-in-pill"
                title={t('translation.review.checkedIn', { hash: checkedInHash })}
              >
                <CheckCheck className="h-2.5 w-2.5" aria-hidden="true" />
                {checkedInHash.slice(0, 7)}
              </span>
            ) : null}
            {dirty ? (
              <span
                className={`shrink-0 whitespace-nowrap rounded border px-1.5 py-[0.5px] text-[10px] font-medium ${CHANGE_TONE.modified}`}
                data-testid="review-dirty-pill"
                title={t('translation.review.unsavedGuard')}
              >
                {t('translation.review.dirty', { count: dirtyCount })}
              </span>
            ) : null}
            {readOnly ? (
              <span
                className={`shrink-0 whitespace-nowrap rounded border px-1.5 py-[0.5px] text-[10px] font-medium ${CHANGE_TONE.protected}`}
                data-testid="review-readonly-pill"
                title={t('translation.review.readOnlyHint')}
              >
                {t('translation.review.readOnlyPill')}
              </span>
            ) : null}
          </div>
          <div
            className="flex min-w-0 items-center gap-1 font-mono text-[10px] text-slate-400"
            title={`${sourcePath} → ${targetPath}`}
          >
            <span className="max-w-[16rem] truncate text-slate-500">{sourcePath}</span>
            <span aria-hidden="true">→</span>
            <span className="max-w-[20rem] truncate font-medium text-blue-700">{targetPath}</span>
          </div>
        </div>
      </div>

      {/* Zone 2 — layout. A three-track grid (`minmax(0,1fr) auto minmax(0,1fr)`) is the only way
          this switcher is *mathematically* centred: with two flexible flex zones the middle group
          drifts right as soon as one side gets wider. Labels stay in the DOM at every width (they
          carry the accessible name); only their text is `md:`-hidden on very narrow screens. */}
      <div
        role="group"
        aria-label={t('translation.review.viewSwitchAria')}
        className="flex shrink-0 items-center justify-self-center gap-0.5 rounded-lg border border-slate-200 bg-slate-100/90 p-0.5"
      >
        {VIEWS.map(({ id, labelKey, Icon }) => {
          const active = viewMode === id;
          return (
            <button
              key={id}
              type="button"
              data-testid={`review-view-${id}`}
              aria-pressed={active}
              onClick={() => onViewModeChange(id)}
              className={`inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium transition-colors ${
                active
                  ? 'bg-white text-blue-700 shadow-sm ring-1 ring-inset ring-blue-200'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <Icon className="h-3 w-3" aria-hidden="true" />
              {/* The label carries the accessible name at every width; only its visual weight is
                  dropped on narrow screens so the four-way switch always fits. */}
              <span className="hidden md:inline">{t(labelKey)}</span>
            </button>
          );
        })}
      </div>

      {/* Zone 3 — delivery hand-off. `shrink-0` is the fix for the right-edge clipping bug: while
          this zone was `flex-1 basis-0` its non-truncating caption plus the step/settings buttons
          needed more than half the viewport at 1536–1700px, which pushed the header (and the
          inspector anchored to it) past `100vw`. */}
      <div className="flex min-w-0 max-w-full items-center justify-end justify-self-end gap-1.5">
        <span
          data-testid="review-step-caption"
          className="hidden max-w-[10rem] truncate text-[10.5px] text-slate-500 2xl:inline"
        >
          {t(stepCaptionKey(currentStep))}
        </span>

        {/* No second "all steps done" pill here: the caption above already spells the hand-off out,
            and `review-item-status` / the green `ReviewReadOnlyBanner` state the same fact. The old
            pill cost ~130px in this zone and pushed the buttons off the right edge on `checked_in`. */}

        <button
          type="button"
          className={`${BUTTON_BASE} ${currentStep === 1 ? BUTTON_PRIMARY : BUTTON_IDLE}`}
          data-testid="review-save"
          data-step="1"
          data-step-state={stepState(1)}
          title={t('translation.review.saveRevisions')}
          disabled={!canSave || saving}
          onClick={onSave}
        >
          <StepBadge step={1} />
          {saving ? (
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
          ) : (
            <Save className="h-3 w-3" aria-hidden="true" />
          )}
          {/* `readOnly` items cannot run any step, so the three step buttons collapse to icon
              chips (`sr-only` keeps their accessible names) and leave the width to the hand-off
              CTAs and the settings menus instead of overflowing this grid track. */}
          <span className={readOnly ? 'sr-only' : 'hidden lg:inline'}>
            {saving ? t('translation.review.saving') : t('translation.review.saveRevisions')}
          </span>
        </button>
        <button
          type="button"
          className={`${BUTTON_BASE} ${currentStep === 2 ? BUTTON_PRIMARY : BUTTON_IDLE}`}
          data-testid="review-apply-draft"
          data-step="2"
          data-step-state={stepState(2)}
          title={t('translation.review.applyDraft')}
          disabled={!canApply || applying || readOnly}
          onClick={onApply}
        >
          <StepBadge step={2} />
          {applying ? (
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
          ) : (
            <Upload className="h-3 w-3" aria-hidden="true" />
          )}
          <span className={readOnly ? 'sr-only' : 'hidden xl:inline'}>
            {applying ? t('translation.review.applying') : t('translation.review.applyDraft')}
          </span>
        </button>
        <button
          type="button"
          className={`${BUTTON_BASE} ${currentStep === 3 ? BUTTON_PRIMARY : BUTTON_IDLE}`}
          data-testid="review-checkin"
          data-step="3"
          data-step-state={stepState(3)}
          title={t('translation.review.checkin')}
          disabled={!canCheckin || checkingIn}
          onClick={onCheckin}
        >
          <StepBadge step={3} />
          {checkingIn ? (
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
          ) : (
            <Send className="h-3 w-3" aria-hidden="true" />
          )}
          <span className={readOnly ? 'sr-only' : 'hidden xl:inline'}>
            {checkedInHash
              ? t('translation.review.checkedIn', { hash: checkedInHash.slice(0, 7) })
              : t('translation.review.checkin')}
          </span>
        </button>

        {/* Secondary hand-off affordances: they appear *after* the step that makes them legal, so a
            reviewer never sees a dead "next file" button before the draft exists. */}
        {(draftApplied || checkedIn) && hasNextItem ? (
          <button
            type="button"
            className={`${BUTTON_BASE} ${checkedIn ? BUTTON_PRIMARY : BUTTON_IDLE}`}
            data-testid="review-next-after-apply"
            title={t('translation.review.nextAfterApply')}
            onClick={onNextItem}
          >
            <ArrowRight className="h-3 w-3" aria-hidden="true" />
            <span className="hidden 2xl:inline">{t('translation.review.nextAfterApply')}</span>
          </button>
        ) : null}
        {onOpenTargetEditor ? (
          <button
            type="button"
            className={`${BUTTON_BASE} ${BUTTON_IDLE}`}
            data-testid="review-open-target-editor"
            title={t('translation.review.openTargetEditor')}
            onClick={onOpenTargetEditor}
          >
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
            <span className="hidden 2xl:inline">{t('translation.review.openTargetEditor')}</span>
          </button>
        ) : null}

        <span className="h-5 w-px shrink-0 bg-slate-200" aria-hidden="true" />
        <DesktopSettingsButton className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 transition-colors hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700" />
        <SessionSettingsMenu
          identity={identity}
          currentUser={currentUser}
          onChangeIdentity={onSwitchIdentity}
          testId="review-settings-button"
          menuTestId="review-settings-menu"
        />
        {!inspectorOpen ? (
          <button
            type="button"
            className={`${ICON_BUTTON} relative`}
            data-testid="review-toggle-inspector"
            aria-pressed={false}
            title={t('translation.review.inspectorShow')}
            aria-label={t('translation.review.inspectorShow')}
            onClick={onToggleInspector}
          >
            <PanelRightOpen className="h-3.5 w-3.5" aria-hidden="true" />
            {/* A closed inspector must still advertise a red gate, otherwise the pill is the only
                surviving clue and it lives in a different row. */}
            {inspectorBadge ? (
              <span
                data-testid="review-toggle-inspector-badge"
                data-tone={inspectorBadge}
                aria-hidden="true"
                className={`absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full ring-1 ring-white ${
                  inspectorBadge === 'error' ? 'bg-rose-500' : 'bg-amber-500'
                }`}
              />
            ) : null}
          </button>
        ) : null}
      </div>
    </header>
  );
}
