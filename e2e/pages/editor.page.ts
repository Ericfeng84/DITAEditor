import { expect, type Locator, type Page } from '@playwright/test';

import { CheckinDialog } from './dialogs.page';

/** Visual | Split | Source, matching `WorkbenchHeader`'s segmented switch ids. */
export type EditorMode = 'visual' | 'split' | 'source';

/** DITA inline element bound to a ProseMirror keymap shortcut (`editor/visual/keymap.ts`). */
export type InlineElement = 'b' | 'i' | 'codeph';

/** `Mod-…` key that toggles each inline element (`Mod-b` / `Mod-i` / `Mod-e`). */
const INLINE_SHORTCUT_KEY: Record<InlineElement, string> = { b: 'b', i: 'i', codeph: 'e' };

export interface OpenEditorOptions {
  branch?: string;
  topic?: string;
  /** Absolute base URL; defaults to the context's `baseURL`. */
  baseUrl?: string;
}

/**
 * Workbench editor page object.
 *
 * It knows the three surfaces that matter for structural tests — the ProseMirror paper, the
 * CodeMirror source, and the header's mode/_tag-mode_ switches — and nothing about their styling.
 * Block-level DITA affordances (handles, type menus) stay out of it until a spec needs them.
 */
export class EditorPage {
  constructor(private readonly page: Page) {}

  // ---------------------------------------------------------------- navigation

  /** Deep-links to a topic: `initWorkspace({ topicPath })` opens it as the first tab. */
  async open(manualId: string, options: OpenEditorOptions = {}): Promise<void> {
    const params = new URLSearchParams();
    if (options.branch) params.set('branch', options.branch);
    if (options.topic) params.set('topic', options.topic);
    const query = params.toString();
    const path = `/manuals/${encodeURIComponent(manualId)}${query ? `?${query}` : ''}`;
    await this.page.goto(options.baseUrl ? `${options.baseUrl}${path}` : path);
    await this.waitForReady();
  }

  async waitForReady(): Promise<void> {
    await expect(this.page.getByTestId('header-mode-visual')).toBeVisible();
    await expect(this.visualEditor.or(this.sourceEditor)).toBeVisible();
  }

  async reload(): Promise<void> {
    await this.page.reload();
    await this.waitForReady();
  }

  // ------------------------------------------------------------------ surfaces

  get visualEditor(): Locator {
    return this.page.locator('.ProseMirror');
  }

  /** The page-like paper that carries `dita-tag-mode-<mode>`. */
  get visualPaper(): Locator {
    return this.page.locator('.dita-paper');
  }

  get sourceEditor(): Locator {
    return this.page.locator('.cm-content');
  }

  /** `role="alert"` banner SourceEditor renders when a mode switch is blocked. */
  get switchBlockedAlert(): Locator {
    return this.page.getByRole('alert').filter({ hasText: /blocked/i });
  }

  /** Compact `L12:7` pill in the header (visible from the `2xl` breakpoint up). */
  get xmlErrorPill(): Locator {
    return this.page.getByText(/^L\d+:\d+$/);
  }

  /** Parse-error banner that names `line N, column M` (e.g. while typing malformed XML). */
  get xmlErrorBanner(): Locator {
    return this.page.getByRole('alert').filter({ hasText: /line \d+, column \d+/i });
  }

  get tagModeSelect(): Locator {
    return this.page.getByTestId('tag-mode-select');
  }

  get saveButton(): Locator {
    return this.page.getByTestId('save-controls-save');
  }

  get lockTrigger(): Locator {
    return this.page.getByTestId('lock-status-trigger');
  }

  get lockMenu(): Locator {
    return this.page.getByTestId('lock-status-menu');
  }

  // --------------------------------------------------------------------- modes

  modeButton(mode: EditorMode): Locator {
    return this.page.getByTestId(`header-mode-${mode}`);
  }

  async activeMode(): Promise<string | null> {
    const active = this.page.locator('[data-testid^="header-mode-"][data-active="true"]');
    if ((await active.count()) === 0) return null;
    const testId = await active.first().getAttribute('data-testid');
    return testId?.replace('header-mode-', '') ?? null;
  }

  /** Switches mode and waits for the target surface (visual → paper, source → CodeMirror). */
  async setMode(mode: EditorMode): Promise<void> {
    await this.modeButton(mode).click();
    await expect(this.modeButton(mode)).toHaveAttribute('data-active', 'true');
    if (mode === 'visual') await expect(this.visualEditor).toBeVisible();
    else await expect(this.sourceEditor).toBeVisible();
  }

  /** Attempts a switch that is expected to be refused (malformed XML in Source mode). */
  async trySetMode(mode: EditorMode): Promise<void> {
    await this.modeButton(mode).click();
  }

  async setTagDisplayMode(mode: 'none' | 'tags' | 'full'): Promise<void> {
    await this.tagModeSelect.selectOption(mode);
    await expect(this.visualPaper).toHaveClass(new RegExp(`dita-tag-mode-${mode}`));
  }

  // ---------------------------------------------------------------- visual edit

  /**
   * Places the caret at the end of the first body paragraph, ready for `typeText`.
   *
   * The visual editor renders every DITA tag as a `contenteditable=false` label chip, and clicking a
   * chip selects its *node* — typing would then replace the element instead of extending the text.
   * Anchoring on the first `<p>` inside the body container keeps the click on plain text.
   */
  async focusFirstBodyParagraph(): Promise<void> {
    const bodies = this.visualEditor.locator(
      '[data-dita-tag="conbody"], [data-dita-tag="taskbody"], [data-dita-tag="refbody"], [data-dita-tag="body"]',
    );
    const paragraphs = bodies.first().locator('p');
    // Some topics open on a title-only or table-first body; fall back to the paper itself.
    const target = (await paragraphs.count()) > 0 ? paragraphs.first() : this.visualEditor;
    await target.click();
    await this.page.keyboard.press('End');
  }

  async typeText(text: string): Promise<void> {
    // `insertText` fires one `beforeinput`/`input` pair, so ProseMirror sees a single typing run.
    await this.page.keyboard.insertText(text);
  }

  /** Extends the selection backwards over the last `count` characters (Shift+ArrowLeft). */
  async selectPreviousChars(count: number): Promise<void> {
    for (let index = 0; index < count; index += 1) {
      await this.page.keyboard.press('Shift+ArrowLeft');
    }
  }

  /** Applies a DITA inline element through the keymap: Mod-b / Mod-i / Mod-e. */
  async applyInlineShortcut(element: InlineElement): Promise<void> {
    await this.page.keyboard.press(`ControlOrMeta+${INLINE_SHORTCUT_KEY[element]}`);
    // Two formatting shortcuts fired back-to-back in the same frame drop the second one, so give the
    // editor a beat to commit the first toggle (this is also the pace a human types at).
    await this.page.waitForTimeout(150);
  }

  /** Types `text` at the caret, selects it, then wraps it in the given inline element. */
  async insertInlineElement(text: string, element: InlineElement): Promise<void> {
    await this.typeText(text);
    await this.selectPreviousChars(text.length);
    await this.applyInlineShortcut(element);
  }

  /**
   * Appends an inline element at the caret.
   *
   * A separator space is typed first (so the element wraps only the marker text) and the caret is
   * collapsed to the right edge of the new element afterwards, which keeps a following call from
   * nesting inside it.
   */
  async appendInlineElement(text: string, element: InlineElement): Promise<void> {
    await this.typeText(' ');
    await this.insertInlineElement(text, element);
    await this.page.keyboard.press('ArrowRight');
  }

  /** Text content of the whole visual document (whitespace-collapsed). */
  async visualText(): Promise<string> {
    return (await this.visualEditor.innerText()).replace(/\s+/g, ' ').trim();
  }

  // ---------------------------------------------------------------- source edit

  /**
   * Reads the CodeMirror document by concatenating rendered lines.
   *
   * Acceptable for fixtures under one viewport of code (CodeMirror virtualises long documents);
   * specs that need the full serialized text after a save should read it from `E2eApi.readFile`.
   */
  async readSourceXml(): Promise<string> {
    return this.sourceEditor.evaluate((element) =>
      Array.from(element.querySelectorAll('.cm-line'))
        .map((line) => line.textContent ?? '')
        .join('\n'),
    );
  }

  /** Replaces the whole document in Source mode. */
  async setSourceXml(xml: string): Promise<void> {
    await this.sourceEditor.click();
    await this.page.keyboard.press('ControlOrMeta+a');
    await this.page.keyboard.insertText(xml);
    // CodeMirror is the source of truth while Source/Split is active, so the document must really
    // hold the new text before a spec asserts on what the mode switch makes of it.
    await expect
      .poll(async () => (await this.readSourceXml()).trim(), {
        message: 'the CodeMirror document must contain the pasted XML',
        timeout: 5_000,
      })
      .toBe(xml.trim());
  }

  // --------------------------------------------------------------------- locks

  private async lockLabel(): Promise<string> {
    if ((await this.lockTrigger.count()) === 0) return '';
    return (await this.lockTrigger.getAttribute('aria-label')) ?? '';
  }

  private async openLockMenu(): Promise<void> {
    await this.lockTrigger.click();
    await expect(this.lockMenu).toBeVisible();
  }

  /**
   * Checks the file out for the current user.
   *
   * A read-only file shows the `ReadOnlyBanner` above the canvas; an editable file shows the compact
   * `lock-status-trigger` chip instead, so the two entry points are handled explicitly. Idempotent
   * on purpose: `--repeat-each` reuses one worker (and one workspace), so a repeat starts with the
   * lock already held by the same user and must not fail.
   */
  async checkout(): Promise<void> {
    if (/^checked out$/i.test(await this.lockLabel())) return;

    const bannerCheckout = this.page.getByTestId('readonly-checkout');
    if ((await bannerCheckout.count()) > 0) {
      await bannerCheckout.click();
    } else {
      await this.openLockMenu();
      await this.lockMenu.getByRole('menuitem', { name: /check\s*out/i }).click();
      await expect(this.lockMenu).toBeHidden();
    }

    // Holding the lock swaps the banner for the compact chip in the topic toolbar.
    await expect(this.lockTrigger).toBeVisible();
    await expect(this.lockTrigger).toHaveAttribute('aria-label', /checked out/i);
  }

  /** The check-in dialog as a page object, for specs that assert inside it before submitting. */
  get checkinDialog(): CheckinDialog {
    return new CheckinDialog(this.page);
  }

  /** Opens the check-in dialog from the lock menu (needs a checked-out file). */
  async openCheckinDialog(): Promise<void> {
    await this.openLockMenu();
    await this.lockMenu.getByRole('menuitem', { name: /check\s*in/i }).click();
  }

  /**
   * Commits the active file through `CheckinDialog` and waits for the dialog to close.
   *
   * `checkin-submit` stays disabled until the file list is valid, so clicking it is itself the
   * assertion that the strict pre-commit gate let the draft through.
   */
  async checkin(message: string): Promise<void> {
    await this.openCheckinDialog();
    const dialog = this.page.getByRole('dialog', { name: 'Check in the checked-out files' });
    await expect(dialog).toBeVisible();
    await dialog.getByTestId('checkin-message').fill(message);
    const submit = dialog.getByTestId('checkin-submit');
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(dialog).toBeHidden();
  }

  // --------------------------------------------------------------------- saving

  /**
   * Saves the active draft and waits for the write to actually reach the API.
   *
   * The save button is `disabled` both *while* the request is in flight and once nothing is dirty,
   * so waiting for `disabled` alone can race the `PUT /api/files/content` call. Waiting for that
   * response first makes every later `E2eApi.readFile()` assertion deterministic.
   */
  /**
   * Flushes every dirty buffer. `SaveControls` saves the active tab when it is dirty and otherwise
   * saves all dirty files, so a second click is needed when the active tab was clean — this loops
   * until `data-dirty-count` reaches 0 instead of guessing.
   */
  async saveAllDrafts(): Promise<void> {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const dirty = (await this.saveButton.getAttribute('data-dirty-count')) ?? '0';
      if (dirty === '0') return;
      const written = this.page.waitForResponse(
        (response) =>
          response.url().includes('/api/files/content') && response.request().method() === 'PUT',
        { timeout: 15_000 },
      );
      await this.saveButton.click();
      await written;
    }
    await expect(this.saveButton).toHaveAttribute('data-dirty-count', '0');
  }

  async saveDraft(): Promise<void> {
    await expect(this.saveButton).toBeEnabled();
    const written = this.page.waitForResponse(
      (response) =>
        response.url().includes('/api/files/content') && response.request().method() === 'PUT',
    );
    await this.saveButton.click();
    const response = await written;
    expect(response.ok(), `draft save failed with HTTP ${response.status()}`).toBe(true);
    await expect(this.saveButton).toBeDisabled();
  }

  /** Saves only when the active tab is dirty; returns whether a write was issued. */
  async saveDraftIfDirty(): Promise<boolean> {
    if ((await this.dirtyCount()) === 0) return false;
    await this.saveDraft();
    return true;
  }

  async dirtyCount(): Promise<number> {
    return Number((await this.saveButton.getAttribute('data-dirty-count')) ?? '0');
  }

  // ------------------------------------------------------------- insertion menu

  /** Toolbar trigger of `InsertElementMenu` (the only entry point that does not need a `/`). */
  get insertMenuTrigger(): Locator {
    return this.page
      .getByRole('button', { name: /Open the contextually valid element menu/i })
      .first();
  }

  get insertMenu(): Locator {
    return this.page.getByRole('listbox', { name: 'Context-legal DITA element insert menu' });
  }

  /** Floating inline-conversion bubble shown while text is selected (`inlineToolbar.aria`). */
  get inlineBubble(): Locator {
    return this.page.locator('.dita-bubble').first();
  }

  /**
   * Opens the context-legal insert menu and reports every offered tag.
   *
   * Each option starts with its own tag in a `<code>` chip (`<note>Note / Callout…`), which is the
   * only stable handle: the labels and descriptions are localized copy.
   */
  async openInsertMenu(): Promise<string[]> {
    // The inline conversion bubble floats over the toolbar while text is selected, so collapse the
    // selection first — otherwise it intercepts the click on the trigger.
    if (await this.inlineBubble.isVisible().catch(() => false)) {
      await this.page.keyboard.press('ArrowRight');
    }
    await this.insertMenuTrigger.click();
    await expect(this.insertMenu).toBeVisible();
    const labels = await this.insertMenu.getByRole('option').allTextContents();
    return labels
      .map((label) => /^<([^>]+)>/.exec(label.trim())?.[1])
      .filter((tag): tag is string => Boolean(tag));
  }

  /** Clicks the menu option whose tag chip is exactly `<tag>` and waits for the menu to close. */
  async insertElement(tag: string): Promise<void> {
    if (!(await this.insertMenu.isVisible().catch(() => false))) await this.openInsertMenu();
    await this.insertMenu
      .getByRole('option')
      .filter({ hasText: new RegExp(`^<${tag}>`) })
      .first()
      .click();
    await expect(this.insertMenu).toBeHidden();
  }

  /**
   * Inserts a `<keyword keyref="…"/>` (or `ph`/`xref`/`term`) through the toolbar keyref dialog.
   *
   * The dialog needs a legal inline caret, so callers focus a paragraph first.
   */
  async insertKeyref(
    key: string,
    fallback = '',
    tag: 'keyword' | 'ph' | 'xref' | 'term' = 'keyword',
  ): Promise<void> {
    await this.page
      .getByRole('button', { name: 'Insert keyref variable reference' })
      .first()
      .click();
    const dialog = this.page.getByRole('dialog').filter({ has: this.page.locator('#keyref-input') });
    await expect(dialog).toBeVisible();
    // The keyspace list loads asynchronously and resets the free-text field, so pick the key from the
    // definition list the way an author does instead of typing it immediately after the dialog opens.
    const keyOption = dialog.getByRole('button', { name: new RegExp(`^${key}\\b`) }).first();
    await expect(keyOption).toBeVisible();
    await keyOption.click();
    await expect(dialog.locator('#keyref-input')).toHaveValue(key);
    await dialog.locator('#keyref-tag').selectOption(tag);
    if (fallback) await dialog.locator('#keyref-fallback').fill(fallback);
    // The submit button is labelled `Insert <keyword>` (the host element is part of the label).
    const submit = dialog.getByRole('button', { name: /^Insert\b/ });
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(dialog).toBeHidden();
  }

  /**
   * Creates a reusable snippet in an existing warehouse file and references it with `conref`.
   *
   * Entry point is the insert menu's `Reuse & snippets` special action, which is the only path that
   * offers the create-snippet dialog from the caret position.
   */
  async insertConref(options: {
    targetPath: string;
    tag?: 'p' | 'note' | 'section' | 'ul' | 'table' | 'fig';
    content: string;
    id: string;
  }): Promise<void> {
    if (!(await this.insertMenu.isVisible().catch(() => false))) await this.openInsertMenu();
    // The insert menu's reuse entry opens the right-hand Reuse inspector tab (`openReuseTab`), not the
    // snippet dialog; the dialog is behind that panel's own "New snippet" button.
    await this.insertMenu
      .getByRole('option')
      .filter({ hasText: /Insert reusable content/i })
      .first()
      .click();
    const newSnippet = this.page.getByRole('button', { name: /New snippet/i }).first();
    await expect(newSnippet).toBeVisible();
    await newSnippet.click();
    const dialog = this.page.getByTestId('reusable-snippet-dialog');
    await expect(dialog).toBeVisible();
    const target = dialog.locator('#reuse-target');
    // Warehouse targets are listed with a `★ ` prefix, so match the option by its value.
    await expect(target.locator(`option[value="${options.targetPath}"]`)).toHaveCount(1);
    await target.selectOption(options.targetPath);
    await dialog.locator('#reuse-tag').selectOption(options.tag ?? 'p');
    await dialog.locator('#reuse-content').fill(options.content);
    await dialog.locator('#reuse-id').fill(options.id);
    if (!(await dialog.locator('input[type="checkbox"]').first().isChecked().catch(() => true))) {
      await dialog.locator('input[type="checkbox"]').first().check();
    }
    const submit = dialog.getByRole('button', { name: /Create snippet/i });
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(dialog).toBeHidden();
  }

  // ------------------------------------------------------------- outline panel

  get outlinePanel(): Locator {
    return this.page.locator('[data-outline-panel="true"]');
  }

  /** Documents outline rows (`OutlineTreeRow`): `data-outline-pos` is the ProseMirror position. */
  get outlineRows(): Locator {
    return this.outlinePanel.locator('[data-outline-pos]');
  }

  async openOutline(): Promise<void> {
    if (!(await this.outlinePanel.isVisible().catch(() => false))) {
      await this.page.keyboard.press('ControlOrMeta+Shift+O');
    }
    await expect(this.outlinePanel).toBeVisible();
  }

  /** Structure of the outline as `{tag,label}` pairs, for order assertions. */
  async outlineStructure(): Promise<Array<{ tag: string; label: string }>> {
    await this.openOutline();
    return this.outlineRows.evaluateAll((rows) =>
      rows.map((row) => ({
        tag: row.getAttribute('data-outline-tag') ?? '',
        label: (row.textContent ?? '').trim(),
      })),
    );
  }

  async clickOutlineRow(label: string | RegExp): Promise<void> {
    await this.openOutline();
    await this.outlineRows.filter({ hasText: label }).first().click();
  }

  /**
   * Drags an outline row by its grip handle onto another row.
   *
   * `useOutlineDrag` is pointer-driven (plain `pointerdown`/`pointermove` past a 4px threshold), so
   * Playwright's raw mouse works; containers split into before/after/inside zones at 25%/75% height,
   * everything else at 50%, which is why `placement` maps to an explicit Y offset.
   */
  async dragOutlineRow(
    source: string | { tag: string; path?: string } | { path: string },
    target: string | RegExp | { path: string },
    placement: 'before' | 'after' | 'inside' = 'before',
  ): Promise<void> {
    await this.openOutline();
    const sourceRow =
      typeof source === 'string'
        ? this.outlineRows
            .filter({ has: this.outlinePanel.getByRole('button', { name: `Drag <${source}> to reorder` }) })
            .first()
        : source.path
          ? this.outlineRowByPath(source.path)
          : this.outlineRows
              .filter({ hasText: new RegExp(`^${(source as { tag: string }).tag}\\b`) })
              .first();
    const handle = sourceRow.getByRole('button', { name: /to reorder$/ });
    const targetRow =
      typeof target === 'string' || target instanceof RegExp
        ? this.outlineRows.filter({ hasText: target }).first()
        : this.outlineRowByPath(target.path);
    const handleBox = await handle.boundingBox();
    const targetBox = await targetRow.boundingBox();
    if (!handleBox || !targetBox) throw new Error('outline drag needs both rows to be visible');
    const fraction = placement === 'before' ? 0.1 : placement === 'after' ? 0.9 : 0.5;
    await this.page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
    await this.page.mouse.down();
    await this.page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + 12, { steps: 4 });
    await this.page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height * fraction, {
      steps: 8,
    });
    await this.page.mouse.up();
  }

  /** Outline row by its structural path (`data-outline-id`, e.g. `2/4`). */
  outlineRowByPath(path: string): Locator {
    return this.outlinePanel.locator(`[data-outline-id="${path}"]`);
  }

  // ---------------------------------------------------------- inspector panels

  get attributesTab(): Locator {
    return this.page.getByRole('tab', { name: /^Attributes$/ });
  }

  async openAttributes(): Promise<void> {
    await this.attributesTab.click();
    await expect(this.attributesTab).toHaveAttribute('aria-selected', 'true');
  }

  get attributeSearch(): Locator {
    return this.page.getByRole('searchbox', { name: 'Search DITA attributes' });
  }

  /**
   * Filters the inspector down to one attribute and returns its editor control.
   *
   * Rows mix collapsed groups with a live filter; typing in the search box force-opens every group
   * that matches, which is the only reliable way to reach an attribute that is not yet set. Enumerated
   * attributes render a `<select>`, free-text ones an `<input>`, both under `dita-attr-<pos>-<name>`.
   */
  async attributeControl(name: string): Promise<Locator> {
    await this.openAttributes();
    await this.attributeSearch.fill(name);
    const control = this.page.locator(`[id^="dita-attr-"][id$="-${name}"]`).first();
    await expect(control).toBeVisible();
    return control;
  }

  /** Sets (or clears, with `null`) one attribute through the Attributes panel. */
  async setAttribute(name: string, value: string | null): Promise<void> {
    const control = await this.attributeControl(name);
    if ((await control.evaluate((element) => element.tagName)) === 'SELECT') {
      await control.selectOption(value ?? '');
      return;
    }
    await control.fill(value ?? '');
    await control.press('Enter');
  }

  async attributeValue(name: string): Promise<string> {
    const control = await this.attributeControl(name);
    return control.evaluate((element) =>
      element.tagName === 'SELECT' ? (element as HTMLSelectElement).value : (element as HTMLInputElement).value,
    );
  }

  /** Selects a node by its `xml:id` in the paper (used before attribute/table assertions). */
  async selectById(id: string): Promise<void> {
    await this.visualEditor.locator(`[data-dita-id="${id}"]`).first().click();
  }

  get breadcrumbs(): Locator {
    return this.page.getByRole('navigation', { name: 'DITA element hierarchy breadcrumb' });
  }

  /**
   * Pins one element in the inspector, the way an author does it.
   *
   * Clicking an element only places the caret *inside* it, so the inspector still inspects the
   * deepest text block. `BreadcrumbBar` pins the inspected node (`onSelectCrumb`), which is what makes
   * an attribute panel show a `<note>`'s own `type` instead of its child `<p>`'s `id`.
   */
  async selectElement(
    tag: string,
    options: { index?: number; id?: string; text?: string | RegExp } = {},
  ): Promise<void> {
    // Clicking a node box centre can land on a sibling (the paper is dense), so callers may point at
    // a descendant text or at the node's own `data-dita-id` instead — both are what an author clicks.
    if (options.text !== undefined) {
      await this.visualEditor.getByText(options.text).first().click();
    } else if (options.id) {
      const byId = this.visualEditor.locator(`[data-dita-id="${options.id}"]`);
      if ((await byId.count()) > 0) await byId.first().click();
      else await this.visualEditor.locator(`[data-dita-tag="${tag}"]`).nth(options.index ?? 0).click();
    } else {
      await this.visualEditor.locator(`[data-dita-tag="${tag}"]`).nth(options.index ?? 0).click();
    }
    // Crumbs render `<code>tag</code><span>#id</span>`, so the accessible name is `note #note_warning`
    // (Playwright inserts a space between the two elements).
    const name = options.id
      ? new RegExp(`^${tag}\\s*#${options.id}\\b`)
      : new RegExp(`^${tag}(\\s*#|\\s*$)`);
    const crumb = this.breadcrumbs.getByRole('button', { name }).first();
    await expect(crumb).toBeVisible();
    await crumb.click();
    await this.openAttributes();
  }

  /** Places the caret inside an element by clicking a descendant text run. */
  async caretIn(tag: string, text: string | RegExp): Promise<void> {
    void tag;
    await this.visualEditor.getByText(text).first().click();
  }

  // ------------------------------------------------------------------- tables

  /** Contextual table strip in the toolbar (only rendered while the caret is inside a table). */
  get tableStrip(): Locator {
    return this.page.getByRole('group', { name: 'Table operations' });
  }

  async tableSummary(): Promise<string> {
    return (await this.tableStrip.textContent())?.replace(/\s+/g, ' ').trim() ?? '';
  }

  /** Clicks a table button by its `title` (the buttons carry no `aria-label`). */
  async tableAction(title: string): Promise<void> {
    await expect(this.tableStrip).toBeVisible();
    await this.tableStrip.locator(`button[title="${title}"]`).click();
  }

  /** Puts the caret into a CALS/simpletable cell by visible text. */
  async focusTableCell(text: string): Promise<void> {
    const cell = this.visualEditor
      .locator('[data-dita-tag="entry"], [data-dita-tag="stentry"]')
      .filter({ hasText: text })
      .last();
    await cell.click();
    await expect(this.tableStrip).toBeVisible();
  }

  // ------------------------------------------------------------ task model + problems

  get taskModelSelect(): Locator {
    return this.page.getByTestId('task-model-select');
  }

  async setTaskModel(model: 'auto' | 'strict' | 'general'): Promise<void> {
    await this.taskModelSelect.selectOption(model);
  }

  /** Phase 10: delegation entry points and the read-only assignment chip in the toolbar strip. */
  get delegateButton(): Locator {
    return this.page.getByRole('button', { name: 'Assign', exact: true });
  }

  get assignmentChip(): Locator {
    return this.page.getByText(/^Assigned to you · (Pending|In progress)$/);
  }

  get problemsPanel(): Locator {
    return this.page.getByRole('region', { name: 'Problems' });
  }

  /** Opens the bottom Problems panel from the header diagnostics pill. */
  async openProblems(): Promise<void> {
    if (await this.problemsPanel.isVisible().catch(() => false)) return;
    await this.page.getByTitle('Show / hide the problems panel').click();
    await expect(this.problemsPanel).toBeVisible();
  }
}
