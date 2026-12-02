import { expect, type Locator, type Page } from '@playwright/test';

/** Create/attach manual dialog (`workbench/ManualFormDialog.tsx`). */
export class ManualFormDialog {
  constructor(private readonly page: Page) {}

  get root(): Locator {
    return this.page.getByTestId('manual-form-dialog');
  }

  get nameInput(): Locator {
    return this.page.getByTestId('manual-form-name');
  }

  get submitButton(): Locator {
    return this.page.getByTestId('manual-form-submit');
  }

  async expectOpen(): Promise<void> {
    await expect(this.root).toBeVisible();
  }

  async selectMode(mode: 'create' | 'attach'): Promise<void> {
    await this.page.getByTestId(`manual-form-mode-${mode}`).click();
    await expect(this.page.getByTestId(`manual-form-mode-${mode}`)).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  }

  async fillName(name: string): Promise<void> {
    await this.nameInput.fill(name);
  }

  async submit(): Promise<void> {
    await this.submitButton.click();
  }

  async expectClosed(): Promise<void> {
    await expect(this.root).toBeHidden();
  }
}

/** Check-in dialog (`components/CheckinDialog.tsx`). */
export class CheckinDialog {
  constructor(private readonly page: Page) {}

  get root(): Locator {
    return this.page.getByRole('dialog').filter({ has: this.messageInput });
  }

  get messageInput(): Locator {
    return this.page.getByTestId('checkin-message');
  }

  get submitButton(): Locator {
    return this.page.getByTestId('checkin-submit');
  }

  get blockingErrors(): Locator {
    return this.page.getByTestId('checkin-blocking-errors');
  }

  /** Phase 10: the auto-complete offer only renders when an open assignment owns the file. */
  get assignmentCheckbox(): Locator {
    return this.root.getByRole('checkbox', { name: /also mark the .* assignment/i });
  }

  async expectOpen(): Promise<void> {
    await expect(this.messageInput).toBeVisible();
  }

  async commit(message: string): Promise<void> {
    await this.expectOpen();
    await expect(this.blockingErrors).toHaveCount(0);
    await this.messageInput.fill(message);
    await expect(this.submitButton).toBeEnabled();
    await this.submitButton.click();
    await expect(this.messageInput).toBeHidden();
  }
}

/** Publish dialog (`components/publish/PublishDialog.tsx`); used from Stage 2/4 onwards. */
export class PublishDialog {
  constructor(private readonly page: Page) {}

  get root(): Locator {
    return this.page.getByTestId('publish-dialog');
  }

  get startButton(): Locator {
    return this.page.getByTestId('publish-start');
  }

  async expectOpen(): Promise<void> {
    await expect(this.root).toBeVisible();
  }
}

/** Phase 18 permanent-delete dialog (`workbench/PurgeManualDialog.tsx`). */
export class PurgeManualDialog {
  constructor(private readonly page: Page) {}

  get root(): Locator {
    return this.page.getByTestId('purge-dialog');
  }

  get impact(): Locator {
    return this.page.getByTestId('purge-impact');
  }

  get draftOwners(): Locator {
    return this.page.getByTestId('purge-draft-owners');
  }

  get externalPathNotice(): Locator {
    return this.page.getByTestId('purge-external-path');
  }

  get confirmInput(): Locator {
    return this.page.getByTestId('purge-confirm-input');
  }

  get confirmButton(): Locator {
    return this.page.getByTestId('purge-confirm-button');
  }

  async expectOpen(): Promise<void> {
    await expect(this.root).toBeVisible();
    // The impact report is fetched when the dialog opens; assert it rendered instead of racing it.
    await expect(this.impact).toBeVisible();
  }

  async confirm(name: string): Promise<void> {
    await this.confirmInput.fill(name);
    await expect(this.confirmButton).toBeEnabled();
    await this.confirmButton.click();
    await expect(this.root).toBeHidden();
  }
}

/** Multi-role topic delegation (`workbench/DelegateTopicDialog.tsx`). */
export class DelegateTopicDialog {
  constructor(private readonly page: Page) {}

  /** Only the opened dialog counts: the explorer row *and* the editor banner both mount one. */
  get root(): Locator {
    return this.page.locator('[data-testid="delegate-topic-dialog"][open]');
  }

  get assigneeSelect(): Locator {
    return this.page.getByTestId('delegate-topic-assignee');
  }

  get noteInput(): Locator {
    return this.page.getByTestId('delegate-topic-note');
  }

  get dueInput(): Locator {
    return this.page.getByTestId('delegate-topic-due');
  }

  get submitButton(): Locator {
    return this.page.getByTestId('delegate-topic-submit');
  }

  async expectOpen(): Promise<void> {
    await expect(this.root).toBeVisible();
  }

  /** Picks the assignee by its ids: the option value is the raw user id. */
  async assignTo(userId: string): Promise<void> {
    await this.assigneeSelect.selectOption(userId);
  }

  async submit(): Promise<void> {
    await this.submitButton.click();
    await expect(this.root).toBeHidden();
  }
}

/** Document ingest dialog (`ingest/DocumentIngestDialog.tsx`); used from Stage 3 onwards. */
export class IngestDialog {
  constructor(private readonly page: Page) {}

  get root(): Locator {
    return this.page.getByTestId('ingest-dialog');
  }

  get fileInput(): Locator {
    return this.page.getByTestId('ingest-file-input');
  }

  get uploadSubmit(): Locator {
    return this.page.getByTestId('ingest-upload-submit');
  }

  get approvePlan(): Locator {
    return this.page.getByTestId('ingest-plan-approve');
  }

  async expectOpen(): Promise<void> {
    await expect(this.root).toBeVisible();
  }
}
