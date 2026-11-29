import {
  copyFileSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { apiT } from '../../i18n/messages.js';
import type { ApiLocale } from '../../i18n/locale.js';
import type { DraftService } from '../locks/draft-service.js';
import type { DitaRuntimeOptions } from '../dita-ot/dita-runtime.js';
import { validateStrict, type StrictValidationResult } from '../validate/strict-validator.js';
import { realignProposalAfterRepair, type AiTranslationOrchestrator } from './ai-translator.js';
import { mapWithConcurrency } from './concurrency.js';
import type { GlossaryService } from './glossary-service.js';
import type {
  TranslationDitaOtDiagnostic,
  TranslationDitaOtItemReport,
  TranslationJobValidationReport,
} from './types.js';
import type { TranslationLinkRow } from '../../db/schema.js';

/** One job item that still needs a DITA-OT verdict. */
export interface TranslationValidationTarget {
  itemId: string;
  targetPath: string;
  /** The proposal as it would be applied to the draft overlay. */
  proposedXml: string;
  /** Source document the proposal was generated from (repair context). */
  sourceXml?: string;
  segmentsJson: string | null;
}

export interface ValidateTranslationJobBatchInput {
  jobId: string;
  link: TranslationLinkRow;
  userId: string;
  sourceWorkDir: string;
  targetWorkDir: string | null;
  items: TranslationValidationTarget[];
  /** `false` skips DITA-OT entirely (link option `ditaOtStrictEnabled`). */
  ditaOtStrictEnabled?: boolean;
  customInstruction?: string;
  signal?: AbortSignal;
  locale?: ApiLocale;
}

export interface ValidatedTranslationItem {
  itemId: string;
  report: TranslationDitaOtItemReport;
  /** Set only when the DITA-OT repair actually replaced the proposal. */
  proposedXml?: string;
  segmentsJson?: string;
  qaReportJson?: string;
}

export interface ValidateTranslationJobBatchResult {
  validationReport: TranslationJobValidationReport;
  items: ValidatedTranslationItem[];
}

export interface ValidateTranslationItemInput {
  link: TranslationLinkRow;
  userId: string;
  sourceWorkDir: string;
  targetWorkDir: string | null;
  item: TranslationValidationTarget;
  customInstruction?: string;
  signal?: AbortSignal;
  locale?: ApiLocale;
}

export interface TranslationDitaOtValidatorOptions {
  translator: AiTranslationOrchestrator;
  /** Phase 13 overlay: layers 2+3 of the staging directory come from this service. */
  drafts?: DraftService;
  glossaries?: Pick<GlossaryService, 'resolveEffectiveGlossary'>;
  /** Injectable DITA-OT runner, so tests can script strict/lax outcomes. */
  strictValidator?: typeof validateStrict;
  /**
   * DITA-OT runtime options (`ditaHome`, `notoFontDir`, …). Passed by reference so desktop
   * settings changes are picked up without recreating the validator.
   */
  runtimeOptions?: DitaRuntimeOptions;
  /** Repair calls running in parallel (default 4, clamped to 1..8). */
  repairConcurrency?: number;
  /**
   * DITA-OT transtype used for validation. `dita` (default) still performs DTD/RNG validation and
   * key resolution but skips the HTML5 rendering pipeline, which is what makes batch validation
   * affordable; `html5` renders as well.
   */
  transtype?: 'html5' | 'dita';
  logger?: (message: string, error?: unknown) => void;
}

const STAGING_PREFIX = 'dita-translate-validate-';
const STAGING_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'out',
  '.turbo',
  '.dita-workspaces',
  '.DS_Store',
]);

/** Extensions DITA-OT can validate. Everything else (`.ditaval`, assets) is skipped, not failed. */
const VALIDATABLE_TARGET_EXTENSIONS = new Set(['.dita', '.ditamap', '.bookmap']);
/** Extensions that are maps (referenced with `<mapref>` from the synthetic wrapper). */
const MAP_TARGET_EXTENSIONS = new Set(['.ditamap']);
/** Topic files (`.dita`) need a map wrapper to be validated by DITA-OT. */
const TOPIC_TARGET_EXTENSIONS = new Set(['.dita']);
/** A bookmap is a map specialization: it is validated as its own entry point. */
const BOOKMAP_EXTENSIONS = new Set(['.bookmap']);
/** `keys.ditamap`, `product-keys.ditamap`, … — needed so keyrefs resolve during validation. */
const KEYDEF_MAP_PATTERN = /(^|\/)(keys\.ditamap|[^/]*-keys\.ditamap)$/i;

const VALIDATE_WRAPPER_NAME = '.ditaeditor-batch-validate.ditamap';
const CONFIRM_WRAPPER_NAME = '.ditaeditor-batch-confirm.ditamap';
const DEFAULT_REPAIR_CONCURRENCY = 4;
const MAX_REPAIR_CONCURRENCY = 8;

/** How one DITA-OT call is driven: an entry point (`rootMapPath`) plus the targets it covers. */
interface ValidationPlan {
  rootMapPath: string | null;
  paths: string[];
}

function toIso(ms: number): string {
  return new Date(ms).toISOString();
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function normalizePath(filePath: string): string {
  return filePath
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/{2,}/g, '/')
    .trim();
}

function extensionOf(filePath: string): string {
  const normalized = normalizePath(filePath);
  const dot = normalized.lastIndexOf('.');
  const slash = normalized.lastIndexOf('/');
  return dot > slash ? normalized.slice(dot).toLowerCase() : '';
}

function isDitaOtValidatable(filePath: string): boolean {
  return VALIDATABLE_TARGET_EXTENSIONS.has(extensionOf(filePath));
}

function isBookmap(filePath: string): boolean {
  return BOOKMAP_EXTENSIONS.has(extensionOf(filePath));
}

/** Topics are validated through a map; a map is its own DITA-OT entry point. */
function isTopicPath(filePath: string): boolean {
  return TOPIC_TARGET_EXTENSIONS.has(extensionOf(filePath));
}

function escapeXmlAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Rejects any path that could escape the staging directory. */
function safeRelativePath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/').trim();
  if (
    !normalized ||
    normalized.startsWith('/') ||
    normalized.includes('\u0000') ||
    normalized.split('/').some((segment) => segment === '..')
  ) {
    throw new Error(`Unsafe translation path: ${filePath}`);
  }
  return normalized;
}

/**
 * Writes into the staging tree without ever mutating the shared `workDir`.
 *
 * The staging tree hardlinks baseline files, so a plain `writeFileSync` here would rewrite the
 * baseline through the shared inode. Writing to a sibling temp file and `rename()`-ing it replaces
 * only the staging directory entry.
 */
function writeStagingFile(root: string, filePath: string, content: string): void {
  const relative = safeRelativePath(filePath);
  const target = join(root, relative);
  mkdirSync(dirname(target), { recursive: true });
  const temp = `${target}.ditaeditor-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`;
  writeFileSync(temp, content, 'utf8');
  renameSync(temp, target);
}

/**
 * Mirrors a workspace tree into the staging directory using hardlinks, falling back to a copy.
 *
 * A deep `cpSync` cost seconds per job (images, fonts, large manuals) and the staging tree is only
 * ever *read* by DITA-OT plus rewritten through `writeStagingFile`'s rename. The destination entry
 * is unlinked first: `linkSync` would otherwise fail with `EEXIST` and the copy fallback would
 * write through the source inode, corrupting the shared worktree.
 */
function linkWorkspaceTree(sourceDir: string, destDir: string): void {
  let entries;
  try {
    entries = readdirSync(sourceDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (STAGING_SKIP_DIRS.has(entry.name)) continue;
    const from = join(sourceDir, entry.name);
    const to = join(destDir, entry.name);
    if (entry.isDirectory()) {
      mkdirSync(to, { recursive: true });
      linkWorkspaceTree(from, to);
    } else if (entry.isSymbolicLink()) {
      try {
        copyFileSync(from, to);
      } catch {
        // Unresolvable symlink: skip rather than fail the whole validation.
      }
    } else if (entry.isFile()) {
      try {
        rmSync(to, { force: true });
        linkSync(from, to);
      } catch {
        try {
          copyFileSync(from, to);
        } catch {
          // Unreadable file: DITA-OT will report it if the map actually references it.
        }
      }
    }
  }
}

function itemReport(input: {
  status: TranslationDitaOtItemReport['status'];
  repaired: boolean;
  repairAttempts: number;
  diagnostics: TranslationDitaOtDiagnostic[];
  reason?: string;
}): TranslationDitaOtItemReport {
  const diagnostics = input.diagnostics;
  return {
    status: input.status,
    repaired: input.repaired,
    repairAttempts: input.repairAttempts,
    errorCount: diagnostics.filter((diagnostic) => diagnostic.severity === 'error').length,
    warningCount: diagnostics.filter((diagnostic) => diagnostic.severity === 'warning').length,
    diagnostics,
    ...(input.reason ? { reason: input.reason } : {}),
    stale: false,
    updatedAt: toIso(Date.now()),
  };
}

/**
 * Phase 16 Stage 4 — job-level DITA-OT strict validation.
 *
 * The validator materialises an isolated 4-layer staging directory and runs DITA-OT there:
 *
 *   1. the source manual tree (`sourceCommit`, read-only) for `keys.ditamap`, siblings and images,
 *   2. the target manual `HEAD` tree (overrides layer 1),
 *   3. the job owner's Phase 13 `working_drafts` overlay for the target manual,
 *   4. this job's proposals (highest priority).
 *
 * It never writes into the shared `sourceWorkDir`/`targetWorkDir`: the staging directory lives under
 * `os.tmpdir()` and is removed in a `finally`.
 */
export class TranslationDitaOtValidator {
  private readonly translator: AiTranslationOrchestrator;
  private readonly drafts: DraftService | null;
  private readonly glossaries: Pick<GlossaryService, 'resolveEffectiveGlossary'> | null;
  private readonly strictValidator: typeof validateStrict;
  private readonly runtimeOptions: DitaRuntimeOptions;
  private readonly repairConcurrency: number;
  private readonly transtype: 'html5' | 'dita';
  private readonly logger: (message: string, error?: unknown) => void;

  constructor(options: TranslationDitaOtValidatorOptions) {
    this.translator = options.translator;
    this.drafts = options.drafts ?? null;
    this.glossaries = options.glossaries ?? null;
    this.strictValidator = options.strictValidator ?? validateStrict;
    this.runtimeOptions = options.runtimeOptions ?? {};
    this.repairConcurrency = Math.min(
      MAX_REPAIR_CONCURRENCY,
      Math.max(1, Math.trunc(options.repairConcurrency ?? DEFAULT_REPAIR_CONCURRENCY) || 1),
    );
    this.transtype = options.transtype ?? 'dita';
    this.logger = options.logger ?? (() => undefined);
  }

  // ------------------------------------------------------------------ job batch

  async validateJobBatch(
    input: ValidateTranslationJobBatchInput,
  ): Promise<ValidateTranslationJobBatchResult> {
    const startedAt = Date.now();
    const locale: ApiLocale = input.locale ?? 'zh-CN';
    const proposed = input.items.filter((item) => item.proposedXml.trim().length > 0);
    // A `.ditaval` (or an asset that slipped through) has no DITA-OT validation of its own: it is
    // reported as skipped so one unvalidatable file can never fail an otherwise valid batch.
    const targets = proposed.filter((item) => isDitaOtValidatable(item.targetPath));
    const unsupported = proposed.filter((item) => !isDitaOtValidatable(item.targetPath));

    if (input.ditaOtStrictEnabled === false) {
      return this.skippedBatch(proposed, startedAt, apiT(locale, 'translation.ditaOtDisabled'), 'skipped');
    }
    if (targets.length === 0) {
      return this.skippedBatch(
        proposed.length > 0 ? proposed : targets,
        startedAt,
        apiT(locale, 'translation.ditaOtNoTargets'),
        'skipped',
      );
    }

    let stagingDir: string | null = null;
    try {
      stagingDir = await this.prepareStagingDir(input, targets);
      const paths = [...new Set(targets.map((item) => normalizePath(item.targetPath)))];
      const plans = this.planValidation(stagingDir, paths, VALIDATE_WRAPPER_NAME);

      let runs = await this.executePlans(stagingDir, plans, 'strict', input.signal, locale);
      if (!runs.available) {
        return this.skippedBatch(
          proposed,
          startedAt,
          runs.message ?? apiT(locale, 'translation.ditaOtUnavailable'),
          'skipped',
        );
      }

      let attributed = this.mergeAttributed(runs.results, targets);
      if (targets.length > 1 && this.hasErrors(attributed)) {
        // Strict aborts at the first error; one lax sweep reports every broken file at once so the
        // batch can repair (and attribute) them in a single pass.
        const lax = await this.executePlans(stagingDir, plans, 'lax', input.signal, locale);
        if (lax.available) {
          attributed = this.mergeAttributed(lax.results, targets);
          runs = lax;
        }
      }

      const diagnosticsByItem = attributed;
      const broken = targets.filter((item) =>
        (diagnosticsByItem.get(item.itemId) ?? []).some(
          (diagnostic) => diagnostic.severity === 'error',
        ),
      );
      const errorFiles = broken.length;
      const validated = new Map<string, ValidatedTranslationItem>();
      const pathById = new Map(
        targets.map((item) => [item.itemId, normalizePath(item.targetPath)] as const),
      );

      // Repairs are independent model calls; running them in parallel is what keeps a batch of
      // broken topics inside a single wall-clock time budget.
      const repairOutcomes = await mapWithConcurrency(
        broken,
        this.repairConcurrency,
        async (item) => {
          if (input.signal?.aborted) return null;
          const diagnostics = (diagnosticsByItem.get(item.itemId) ?? []).filter(
            (diagnostic) => diagnostic.severity === 'error',
          );
          let repair;
          try {
            const glossary = this.glossaryEntries(input.link);
            repair = await this.translator.repairDocumentForDitaOt({
              link: input.link,
              sourcePath: item.targetPath,
              user: this.repairUser(input),
              sourceXml: item.sourceXml ?? item.proposedXml,
              proposedXml: item.proposedXml,
              filePath: item.targetPath,
              sourceLang: input.link.sourceLang,
              targetLang: input.link.targetLang,
              ditaOtDiagnostics: diagnostics,
              ...(glossary.length > 0 ? { glossary } : {}),
              ...(input.customInstruction ? { customInstruction: input.customInstruction } : {}),
              ...(input.signal ? { signal: input.signal } : {}),
            });
          } catch (error) {
            this.logger(`translation DITA-OT repair failed for ${item.targetPath}`, error);
            repair = { repaired: false, xml: item.proposedXml, message: describeError(error) };
          }
          if (!repair.repaired) {
            return {
              itemId: item.itemId,
              report: itemReport({
                status: 'failed' as const,
                repaired: false,
                repairAttempts: 1,
                diagnostics,
                reason: repair.message ?? apiT(locale, 'translation.ditaOtRepairFailed'),
              }),
            } satisfies ValidatedTranslationItem;
          }
          writeStagingFile(stagingDir as string, item.targetPath, repair.xml);
          const derived = this.realign(input.link, item, repair.xml);
          return {
            itemId: item.itemId,
            report: itemReport({
              status: 'passed' as const,
              repaired: true,
              repairAttempts: 1,
              diagnostics: [],
            }),
            proposedXml: repair.xml,
            ...(derived
              ? { segmentsJson: derived.segmentsJson, qaReportJson: derived.qaReportJson }
              : {}),
          } satisfies ValidatedTranslationItem;
        },
      );
      for (const outcome of repairOutcomes) {
        if (outcome) validated.set(outcome.itemId, outcome);
      }
      // Confirmation order follows the target order, never the repair completion order.
      const repairedItems = targets
        .map((item) => validated.get(item.itemId))
        .filter((entry): entry is ValidatedTranslationItem => entry?.report.repaired === true);

      // Mandatory outer deterministic confirmation: never trust the repair alone.
      let confirmed: Map<string, TranslationDitaOtDiagnostic[]> = new Map();
      if (repairedItems.length > 0) {
        // Only topics were repaired ⇒ only those topics need re-validating (plus the keydef maps
        // the wrapper pulls in). A repaired map can affect anything it references, so that case
        // re-confirms the whole batch.
        const mapRepaired = repairedItems.some(
          (entry) => !isTopicPath(pathById.get(entry.itemId) ?? ''),
        );
        const confirmTargets = mapRepaired ? targets : repairedItems;
        const confirmPaths = [
          ...new Set(
            confirmTargets.map(
              (item) =>
                ('targetPath' in item ? normalizePath(item.targetPath) : '') ||
                pathById.get(item.itemId) ||
                '',
            ),
          ),
        ].filter((path) => path.length > 0);
        if (confirmPaths.length > 0) {
          const confirmPlans = this.planValidation(stagingDir, confirmPaths, CONFIRM_WRAPPER_NAME);
          const confirm = await this.executePlans(
            stagingDir,
            confirmPlans,
            'strict',
            input.signal,
            locale,
          );
          if (!confirm.available) {
            this.logger(
              `translation DITA-OT confirmation unavailable: ${confirm.message ?? 'unknown'}`,
            );
            confirmed = new Map();
          } else {
            confirmed = this.mergeAttributed(confirm.results, targets);
            if (confirmTargets.length > 1 && this.hasErrors(confirmed)) {
              const lax = await this.executePlans(
                stagingDir,
                confirmPlans,
                'lax',
                input.signal,
                locale,
              );
              if (lax.available) confirmed = this.mergeAttributed(lax.results, targets);
            }
          }
        }
      }

      const results: ValidatedTranslationItem[] = targets.map((item) => {
        const existing = validated.get(item.itemId);
        const errors = (confirmed.get(item.itemId) ?? []).filter(
          (diagnostic) => diagnostic.severity === 'error',
        );
        if (errors.length > 0) {
          return {
            itemId: item.itemId,
            report: itemReport({
              status: 'failed',
              repaired: existing?.report.repaired ?? false,
              repairAttempts: existing?.report.repairAttempts ?? 0,
              diagnostics: confirmed.get(item.itemId) ?? [],
              reason: apiT(locale, 'translation.ditaOtErrorsRemain'),
            }),
            ...(existing?.proposedXml ? { proposedXml: existing.proposedXml } : {}),
            ...(existing?.segmentsJson ? { segmentsJson: existing.segmentsJson } : {}),
            ...(existing?.qaReportJson ? { qaReportJson: existing.qaReportJson } : {}),
          };
        }
        if (existing) return existing;
        return {
          itemId: item.itemId,
          report: itemReport({
            status: 'passed',
            repaired: false,
            repairAttempts: 0,
            diagnostics: diagnosticsByItem.get(item.itemId) ?? [],
          }),
        };
      });
      const skipped = unsupported.map((item) => this.skippedItem(item, locale));

      const remainingErrorFiles = results.filter(
        (result) => result.report.status === 'failed',
      ).length;
      const status: TranslationJobValidationReport['status'] =
        remainingErrorFiles > 0 ? 'failed' : 'passed';
      return {
        validationReport: {
          status,
          checkedFiles: targets.length,
          errorFiles,
          repairedFiles: results.filter((result) => result.report.repaired).length,
          remainingErrorFiles,
          durationMs: Date.now() - startedAt,
          ...(remainingErrorFiles > 0 ? { reason: apiT(locale, 'translation.ditaOtErrorsRemain') } : {}),
          updatedAt: toIso(Date.now()),
        },
        items: [...results, ...skipped],
      };
    } catch (error) {
      this.logger('translation DITA-OT batch validation failed', error);
      return {
        validationReport: {
          status: 'skipped',
          checkedFiles: targets.length,
          errorFiles: 0,
          repairedFiles: 0,
          remainingErrorFiles: 0,
          durationMs: Date.now() - startedAt,
          reason: describeError(error),
          updatedAt: toIso(Date.now()),
        },
        items: proposed.map((item) => ({
          itemId: item.itemId,
          report: itemReport({
            status: 'skipped',
            repaired: false,
            repairAttempts: 0,
            diagnostics: [],
            reason: describeError(error),
          }),
        })),
      };
    } finally {
      if (stagingDir) rmSync(stagingDir, { recursive: true, force: true });
    }
  }

  // ----------------------------------------------------------------- single item

  async validateSingleItem(input: ValidateTranslationItemInput): Promise<ValidatedTranslationItem> {
    const locale: ApiLocale = input.locale ?? 'zh-CN';
    const item = input.item;
    if (!item.proposedXml.trim()) {
      return {
        itemId: item.itemId,
        report: itemReport({
          status: 'skipped',
          repaired: false,
          repairAttempts: 0,
          diagnostics: [],
          reason: apiT(locale, 'translation.noProposal', { path: item.targetPath }),
        }),
      };
    }
    if (!isDitaOtValidatable(item.targetPath)) {
      return this.skippedItem(item, locale);
    }
    let stagingDir: string | null = null;
    try {
      stagingDir = await this.prepareStagingDir(
        {
          jobId: '',
          link: input.link,
          userId: input.userId,
          sourceWorkDir: input.sourceWorkDir,
          targetWorkDir: input.targetWorkDir,
          items: [item],
          ...(input.customInstruction ? { customInstruction: input.customInstruction } : {}),
          ...(input.signal ? { signal: input.signal } : {}),
          locale,
        },
        [item],
      );
      const plans = this.planValidation(
        stagingDir,
        [normalizePath(item.targetPath)],
        VALIDATE_WRAPPER_NAME,
      );
      const runs = await this.executePlans(stagingDir, plans, 'strict', input.signal, locale);
      if (!runs.available) {
        return {
          itemId: item.itemId,
          report: itemReport({
            status: 'skipped',
            repaired: false,
            repairAttempts: 0,
            diagnostics: [],
            reason: runs.message ?? apiT(locale, 'translation.ditaOtUnavailable'),
          }),
        };
      }
      const diagnostics = this.mergeAttributed(runs.results, [item]).get(item.itemId) ?? [];
      const hasErrors = diagnostics.some((diagnostic) => diagnostic.severity === 'error');
      return {
        itemId: item.itemId,
        report: itemReport({
          status: hasErrors ? 'failed' : 'passed',
          repaired: false,
          repairAttempts: 0,
          diagnostics,
          ...(hasErrors ? { reason: apiT(locale, 'translation.ditaOtErrorsRemain') } : {}),
        }),
      };
    } catch (error) {
      return {
        itemId: item.itemId,
        report: itemReport({
          status: 'skipped',
          repaired: false,
          repairAttempts: 0,
          diagnostics: [],
          reason: describeError(error),
        }),
      };
    } finally {
      if (stagingDir) rmSync(stagingDir, { recursive: true, force: true });
    }
  }

  // -------------------------------------------------------------------- internals

  private async prepareStagingDir(
    input: ValidateTranslationJobBatchInput,
    items: readonly TranslationValidationTarget[],
  ): Promise<string> {
    const stagingDir = mkdtempSync(join(tmpdir(), STAGING_PREFIX));
    try {
      if (input.targetWorkDir) {
        // Layer 1: source baseline (keys.ditamap, sibling topics, images) …
        if (input.sourceWorkDir) linkWorkspaceTree(input.sourceWorkDir, stagingDir);
        // … layers 2+3: target HEAD tree overrides it, then the owner's Phase 13 overlay.
        if (this.drafts) {
          await this.drafts.materializeOverlayDir({
            baselineDir: input.targetWorkDir,
            projectId: input.link.targetManualId,
            branch: input.link.targetBranch,
            userId: input.userId,
            destDir: stagingDir,
          });
        } else {
          linkWorkspaceTree(input.targetWorkDir, stagingDir);
        }
      } else if (input.sourceWorkDir) {
        linkWorkspaceTree(input.sourceWorkDir, stagingDir);
      }
      // Layer 4: this job's proposals win over everything else.
      for (const item of items) writeStagingFile(stagingDir, item.targetPath, item.proposedXml);
      return stagingDir;
    } catch (error) {
      rmSync(stagingDir, { recursive: true, force: true });
      throw error;
    }
  }

  /**
   * Splits the targets into DITA-OT entry points.
   *
   * A single map (`.ditamap`/`.bookmap`) is its own entry point. A bookmap mixed with other
   * targets is validated on its own (it is a map specialization with its own content model) while
   * the rest go through one synthetic wrapper map, so a batch costs one JVM call instead of one per
   * file. The wrapper references the discovered keydef maps as `resource-only` so `keyref`s inside
   * the translated topics still resolve.
   */
  private planValidation(
    stagingDir: string,
    paths: readonly string[],
    wrapperName: string,
  ): ValidationPlan[] {
    const unique = [...new Set(paths.map((path) => normalizePath(path)))].filter(
      (path) => path.length > 0,
    );
    const bookmaps = unique.filter(isBookmap);
    const rest = unique.filter((path) => !isBookmap(path));
    const plans: ValidationPlan[] = bookmaps.map((bookmap) => ({
      rootMapPath: bookmap,
      paths: [bookmap],
    }));
    if (rest.length === 1 && !isTopicPath(rest[0] ?? '')) {
      const single = rest[0] as string;
      plans.push({ rootMapPath: single, paths: [single] });
      return plans;
    }
    if (rest.length > 0) {
      writeStagingFile(stagingDir, wrapperName, this.buildWrapperMap(stagingDir, rest));
      plans.push({ rootMapPath: normalizePath(wrapperName), paths: rest });
    }
    return plans;
  }

  private buildWrapperMap(stagingDir: string, paths: readonly string[]): string {
    const included = new Set(paths);
    const keydefs = this.discoverKeydefMaps(stagingDir).filter((path) => !included.has(path));
    const lines = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE map PUBLIC "-//OASIS//DTD DITA Map//EN" "map.dtd">',
      '<map id="ditaeditor-batch-validation">',
      '  <title>DITAEditor batch validation</title>',
    ];
    for (const keydef of keydefs) {
      lines.push(
        `  <mapref href="${escapeXmlAttribute(keydef)}" format="ditamap" processing-role="resource-only"/>`,
      );
    }
    for (const path of paths) {
      const href = escapeXmlAttribute(path);
      lines.push(
        MAP_TARGET_EXTENSIONS.has(extensionOf(path))
          ? `  <mapref href="${href}" format="ditamap"/>`
          : `  <topicref href="${href}"/>`,
      );
    }
    lines.push('</map>');
    return `${lines.join('\n')}\n`;
  }

  /** Project-relative keydef maps in the staging tree, sorted for a deterministic wrapper. */
  private discoverKeydefMaps(stagingDir: string, prefix = ''): string[] {
    let entries;
    try {
      entries = readdirSync(join(stagingDir, prefix), { withFileTypes: true });
    } catch {
      return [];
    }
    const found: string[] = [];
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (STAGING_SKIP_DIRS.has(entry.name)) continue;
        found.push(...this.discoverKeydefMaps(stagingDir, relative));
        continue;
      }
      if (!entry.isFile()) continue;
      if (!KEYDEF_MAP_PATTERN.test(relative)) continue;
      if (relative === VALIDATE_WRAPPER_NAME || relative === CONFIRM_WRAPPER_NAME) continue;
      found.push(relative);
    }
    return found.sort();
  }

  private async executePlans(
    workDir: string,
    plans: readonly ValidationPlan[],
    processingMode: 'strict' | 'lax',
    signal: AbortSignal | undefined,
    locale: ApiLocale,
  ): Promise<{
    available: boolean;
    message?: string;
    results: Array<{ plan: ValidationPlan; run: StrictValidationResult }>;
  }> {
    const results: Array<{ plan: ValidationPlan; run: StrictValidationResult }> = [];
    for (const plan of plans) {
      if (signal?.aborted) break;
      const run = await this.runStrict({
        workDir,
        paths: plan.paths,
        processingMode,
        ...(plan.rootMapPath ? { rootMapPath: plan.rootMapPath } : {}),
        ...(signal ? { signal } : {}),
        locale,
      });
      if (!run.available) {
        return { available: false, results: [], ...(run.message ? { message: run.message } : {}) };
      }
      results.push({ plan, run });
    }
    return { available: results.length > 0, results };
  }

  private async runStrict(input: {
    workDir: string;
    paths: string[];
    rootMapPath?: string;
    processingMode: 'strict' | 'lax';
    signal?: AbortSignal;
    locale: ApiLocale;
  }): Promise<StrictValidationResult> {
    return await this.strictValidator({
      workDir: input.workDir,
      paths: input.paths,
      ...(input.rootMapPath ? { rootMapPath: input.rootMapPath } : {}),
      transtype: this.transtype,
      processingMode: input.processingMode,
      runtimeOptions: this.runtimeOptions,
      locale: input.locale,
      ...(input.signal ? { signal: input.signal } : {}),
    });
  }

  private mergeAttributed(
    results: ReadonlyArray<{ plan: ValidationPlan; run: StrictValidationResult }>,
    items: readonly TranslationValidationTarget[],
  ): Map<string, TranslationDitaOtDiagnostic[]> {
    const merged = new Map<string, TranslationDitaOtDiagnostic[]>();
    for (const entry of results) {
      for (const [itemId, diagnostics] of this.attribute(entry.run, items)) {
        merged.set(itemId, [...(merged.get(itemId) ?? []), ...diagnostics]);
      }
    }
    return merged;
  }

  /** Strict attribution: only errors in files this job owns count, baseline noise is ignored. */
  private attribute(
    run: StrictValidationResult,
    items: readonly TranslationValidationTarget[],
  ): Map<string, TranslationDitaOtDiagnostic[]> {
    const byPath = new Map<string, string>();
    for (const item of items) byPath.set(normalizePath(item.targetPath), item.itemId);
    const result = new Map<string, TranslationDitaOtDiagnostic[]>();
    const seen = new Set<string>();
    for (const raw of run.diagnostics) {
      const filePath = (raw.filePath ?? '').trim();
      if (!filePath) continue;
      const itemId = byPath.get(normalizePath(filePath));
      if (!itemId) continue;
      const key = `${itemId}:${raw.severity}:${raw.code ?? ''}:${raw.line ?? ''}:${raw.column ?? ''}:${raw.message}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const bucket = result.get(itemId) ?? [];
      bucket.push({
        severity: raw.severity,
        ...(raw.code ? { code: raw.code } : {}),
        message: raw.message,
        ...(raw.filePath ? { filePath: normalizePath(raw.filePath) } : {}),
        ...(raw.line !== undefined ? { line: raw.line } : {}),
        ...(raw.column !== undefined ? { column: raw.column } : {}),
      });
      result.set(itemId, bucket);
    }
    return result;
  }

  private hasErrors(attributed: Map<string, TranslationDitaOtDiagnostic[]>): boolean {
    for (const diagnostics of attributed.values()) {
      if (diagnostics.some((diagnostic) => diagnostic.severity === 'error')) return true;
    }
    return false;
  }

  private realign(
    link: TranslationLinkRow,
    item: TranslationValidationTarget,
    proposedXml: string,
  ): { segmentsJson: string; qaReportJson: string } | null {
    try {
      return realignProposalAfterRepair({
        segmentsJson: item.segmentsJson,
        proposedXml,
        glossary: this.glossaryEntries(link),
      });
    } catch (error) {
      this.logger(`translation segment realignment failed for ${item.targetPath}`, error);
      return null;
    }
  }

  /** Effective glossary entries for the source manual (the glossary belongs to the source side). */
  private glossaryEntries(link: TranslationLinkRow) {
    if (!this.glossaries) return [];
    try {
      return this.glossaries.resolveEffectiveGlossary({
        manualId: link.sourceManualId,
        sourceLang: link.sourceLang,
        targetLang: link.targetLang,
      }).entries;
    } catch (error) {
      this.logger('translation glossary resolution failed', error);
      return [];
    }
  }

  private repairUser(input: ValidateTranslationJobBatchInput): {
    id: string;
    displayName: string;
    role: 'writer';
    email: string;
    color: string;
    initials: string;
  } {
    return {
      id: input.userId,
      displayName: input.userId,
      role: 'writer',
      email: '',
      color: '#64748b',
      initials: 'TR',
    };
  }

  private skippedItem(
    item: TranslationValidationTarget,
    locale: ApiLocale,
  ): ValidatedTranslationItem {
    return {
      itemId: item.itemId,
      report: itemReport({
        status: 'skipped',
        repaired: false,
        repairAttempts: 0,
        diagnostics: [],
        reason: apiT(locale, 'translation.ditaOtNoTargets'),
      }),
    };
  }

  private skippedBatch(
    targets: readonly TranslationValidationTarget[],
    startedAt: number,
    reason: string,
    status: TranslationJobValidationReport['status'],
  ): ValidateTranslationJobBatchResult {
    return {
      validationReport: {
        status,
        checkedFiles: targets.length,
        errorFiles: 0,
        repairedFiles: 0,
        remainingErrorFiles: 0,
        durationMs: Date.now() - startedAt,
        reason,
        updatedAt: toIso(Date.now()),
      },
      items: targets.map((item) => ({
        itemId: item.itemId,
        report: itemReport({
          status: status === 'skipped' ? 'skipped' : 'passed',
          repaired: false,
          repairAttempts: 0,
          diagnostics: [],
          reason,
        }),
      })),
    };
  }
}
