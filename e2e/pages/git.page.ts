/**
 * Git side panel: branch switching, commit history, version diff/restore/revert and the merge
 * dialog. The panel has no dedicated testids for most controls, so the locators use the same
 * accessible names a screen-reader user gets (aria-labels, `title` tooltips, i18n button text).
 *
 * The panel is scenario-first: "my changes" and "held by others" are always visible, while
 * branch management, history, tags and the audit log sit behind collapsed accordions. `open()`
 * therefore also expands History, which the versioning specs assert against.
 */
import { expect, type Locator, type Page } from '@playwright/test';

interface MergeDialogSelection {
  sourceBranch: string;
  targetBranch: string;
}
import { SidebarPage } from './map-tree.page';

export interface MergeSelection {
  sourceBranch: string;
  targetBranch: string;
}

export class GitPanelPage extends SidebarPage {
  constructor(page: Page) {
    super(page);
  }

  get panel(): Locator {
    return this.page.getByTestId('git-panel-scroll');
  }

  get feedback(): Locator {
    return this.page.getByTestId('git-panel-feedback');
  }

  get branchSelect(): Locator {
    return this.page.getByLabel('Switch Git branch');
  }

  /** Commit rows of the History & recovery accordion only (never the change/lock lists). */
  get historyItems(): Locator {
    return this.page.getByTestId('git-history-list').locator('li');
  }

  get myChangesSection(): Locator {
    return this.page.getByTestId('git-my-changes');
  }

  get othersLocksSection(): Locator {
    return this.page.getByTestId('git-others-locks');
  }

  async open(): Promise<void> {
    await this.openTab('Git');
    await expect(this.panel).toBeVisible();
    await this.expandHistory();
  }

  /** History & recovery is collapsed by default; the version specs need its rows. */
  async expandHistory(): Promise<void> {
    const toggle = this.page.getByTestId('git-history-toggle');
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  }

  /** The new-branch form lives behind the branch-management toggle next to the branch select. */
  async expandBranchManage(): Promise<void> {
    const toggle = this.page.getByTestId('git-branch-toggle');
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  }

  /** Switch through the Git panel select and wait for the API round-trip that owns the state. */
  async switchBranch(branch: string): Promise<void> {
    const switched = this.page.waitForResponse(
      (response) =>
        response.url().includes('/api/git/switch-branch') && response.request().method() === 'POST',
      { timeout: 20_000 },
    );
    await this.branchSelect.selectOption(branch);
    const response = await switched;
    if (!response.ok()) {
      throw new Error(`[git] switch-branch failed: ${response.status()} ${await response.text()}`);
    }
    await expect(this.branchSelect).toHaveValue(branch);
  }

  async createBranch(name: string, base?: string): Promise<void> {
    await this.expandBranchManage();
    await this.page.getByLabel('New branch name').fill(name);
    if (base) await this.page.getByLabel('Choose the base branch for the new branch').selectOption(base);
    await this.page.locator('button[title="Create and switch to the new branch"]').click();
    await expect(this.branchSelect).toHaveValue(name);
    await expect(this.page.getByLabel('New branch name')).toHaveValue('');
  }

  /** One commit row, matched by message (the row also prints hash, author and date). */
  historyItem(message: string | RegExp): Locator {
    return this.historyItems.filter({ hasText: message }).first();
  }

  async expectHistoryEntry(message: string | RegExp): Promise<void> {
    await expect(this.historyItem(message)).toBeVisible();
  }

  /** `git.compareCommitTooltip` — renders only while a file tab supplies `activePath`. */
  async openCommitDiff(message: string | RegExp): Promise<Locator> {
    await this.historyItem(message)
      .locator('button[title="Compare this file at that commit"]')
      .click();
    const dialog = this.page.getByRole('dialog', { name: 'Version diff' });
    await expect(dialog).toBeVisible();
    return dialog;
  }

  async openWorkingTreeDiff(relativePath: string): Promise<Locator> {
    await this.page.locator(`button[title="View the working-tree diff for ${relativePath}"]`).click();
    const dialog = this.page.getByRole('dialog', { name: 'Version diff' });
    await expect(dialog).toBeVisible();
    return dialog;
  }

  /** Restores a revision into the draft overlay; the panel asks `window.confirm` first. */
  async restoreCommit(message: string | RegExp): Promise<void> {
    await this.historyItem(message)
      .locator('button[title="Restore this file from that commit into my drafts"]')
      .click();
  }

  /** Creates a revert commit; also behind `window.confirm`. */
  async revertCommitRow(message: string | RegExp): Promise<void> {
    await this.historyItem(message)
      .locator('button[title="Create a revert commit that undoes this change"]')
      .click();
  }

  async openMergeDialog(): Promise<Locator> {
    await this.page.getByRole('button', { name: 'Merge branch…' }).click();
    const dialog = this.page.getByRole('dialog', { name: 'Merge branches' });
    await expect(dialog).toBeVisible();
    return dialog;
  }

  /** Fills both branch selectors and runs the preview, which is required before merging. */
  /**
   * Point the dialog at a branch pair. The preview is automatic (there is no "check" button), so
   * this waits for the comparison result — conflicts, fast-forward, up-to-date or no-conflict.
   */
  async fillMergeDialog({ sourceBranch, targetBranch }: MergeDialogSelection): Promise<void> {
    const dialog = this.page.getByRole('dialog', { name: 'Merge branches' });
    await dialog.getByLabel('Source branch').selectOption(sourceBranch);
    await dialog.getByLabel('Target branch').selectOption(targetBranch);
    await expect(
      dialog.getByText(/Conflicting files|No conflicts detected|Fast-forward|already contains/i).first(),
    ).toBeVisible();
  }


  async executeMerge(): Promise<void> {
    const dialog = this.page.getByRole('dialog', { name: 'Merge branches' });
    await dialog.getByRole('button', { name: /^Merge$/ }).click();
    await expect(dialog).toBeHidden({ timeout: 60_000 });
  }
}
