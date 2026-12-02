import { expect, type Download, type Locator, type Page } from '@playwright/test';

/**
 * Hub (manual library) page object.
 *
 * Locators prefer the semantic `data-testid`s added in Stage 1 (`hub-search`, `manual-card-*`) and
 * fall back to roles/names so a spec never depends on layout wrappers.
 */
export class HubPage {
  constructor(private readonly page: Page) {}

  get root(): Locator {
    return this.page.locator('body');
  }

  get search(): Locator {
    return this.page.getByTestId('hub-search');
  }

  get newManualButton(): Locator {
    return this.page.getByTestId('hub-new-manual');
  }

  get importManualButton(): Locator {
    return this.page.getByTestId('hub-import-manual');
  }

  get attachManualButton(): Locator {
    return this.page.getByTestId('hub-attach-manual');
  }

  get manualCards(): Locator {
    return this.page.locator('article[data-testid^="manual-card-"]');
  }

  get includeArchivedCheckbox(): Locator {
    return this.page.getByRole('checkbox', { name: /Show archived/i });
  }

  /** Card by manual id — the stable identity, independent of a renamed heading. */
  cardById(manualId: string): Locator {
    return this.page.getByTestId(`manual-card-${manualId}`);
  }

  /** Everything below the card menu lives behind one button, so specs share these three steps. */
  async openCardMenu(manualId: string): Promise<void> {
    await this.page.getByTestId(`manual-menu-${manualId}`).click();
    await expect(this.page.getByRole('menu')).toBeVisible();
  }

  async clickCardMenuItem(name: string | RegExp): Promise<void> {
    await this.page.getByRole('menuitem', { name }).click();
  }

  /** Card for a manual by name; the heading text is the card's stable identity in the UI. */
  manualCard(name: string): Locator {
    return this.manualCards.filter({
      has: this.page.getByRole('heading', { name, exact: true }),
    });
  }

  /** Hub "My assignments" column — books the whole panel, so cards are scoped to it. */
  get assignmentsPanel(): Locator {
    return this.page
      .getByRole('complementary')
      .filter({ has: this.page.getByRole('heading', { name: 'My assignments' }) });
  }

  /** Card for one topic inside the assignment panel (`AssignmentCard` = `<article>`). */
  assignmentCard(topicTitle: string | RegExp): Locator {
    return this.assignmentsPanel
      .locator('article')
      .filter({ has: this.page.getByRole('heading', { name: topicTitle }) });
  }

  /**
   * Switch the assignment panel tab. The tab labels carry a count suffix, so match the prefix.
   * `mine` = assigned to the signed-in user, `delegated` = assigned by them.
   */
  async showAssignments(tab: 'mine' | 'delegated'): Promise<void> {
    await expect(this.assignmentsPanel).toBeVisible();
    const label = tab === 'mine' ? /^Assigned to me/ : /^Delegated by me/;
    await this.assignmentsPanel.getByRole('tab', { name: label }).click();
  }

  /** Deep link from an assignment card: `?topic=…&assignment=…`. */
  async openAssignment(topicTitle: string | RegExp): Promise<void> {
    const card = this.assignmentCard(topicTitle);
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: 'Open topic' }).click();
    await expect(this.page).toHaveURL(/[?&]topic=/);
    await expect(this.page).toHaveURL(/[?&]assignment=/);
  }

  async goto(): Promise<void> {
    await this.page.goto('/');
    await this.waitForReady();
  }

  async waitForReady(): Promise<void> {
    await expect(this.search).toBeVisible();
    await expect(this.manualCards.first()).toBeVisible();
  }

  async expectManualVisible(name: string): Promise<void> {
    await expect(this.manualCard(name)).toBeVisible();
  }

  /** Clicks the card's "Open editor" button and waits for the editor route to mount. */
  async openManual(name: string): Promise<void> {
    const card = this.manualCard(name);
    await expect(card).toBeVisible();
    await card.getByTestId(/^manual-open-/).click();
    await expect(this.page).toHaveURL(/\/manuals\/[^/]+/);
  }

  async searchFor(query: string): Promise<void> {
    await this.search.fill(query);
  }

  async openManualForm(): Promise<void> {
    await this.newManualButton.click();
  }

  /** Menu → Edit details (opens `ManualFormDialog` in `edit` mode). */
  async openEditDialog(manualId: string): Promise<void> {
    await this.openCardMenu(manualId);
    await this.clickCardMenuItem(/edit details/i);
    await expect(this.page.getByTestId('manual-form-dialog')).toBeVisible();
  }

  /** Menu → Archive / Unarchive. */
  async toggleArchive(manualId: string): Promise<void> {
    await this.openCardMenu(manualId);
    await this.clickCardMenuItem(/^(archive|unarchive)$/i);
  }

  /** Menu → Export, returning the real browser download. */
  async exportManual(manualId: string): Promise<Download> {
    await this.openCardMenu(manualId);
    const downloadPromise = this.page.waitForEvent('download');
    await this.clickCardMenuItem(/^export$/i);
    return downloadPromise;
  }

  /** Menu → Purge manual (admin only), opening the impact-preview dialog. */
  async openPurgeDialog(manualId: string): Promise<void> {
    await this.openCardMenu(manualId);
    await this.clickCardMenuItem(/purge manual/i);
    await expect(this.page.getByTestId('purge-dialog')).toBeVisible();
  }
}
