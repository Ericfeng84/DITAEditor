import { expect, type Locator, type Page } from '@playwright/test';

export type TranslationTab = 'files' | 'queue' | 'glossary' | 'settings';

/**
 * Translation center + bilingual review page objects.
 *
 * Both surfaces already ship rich `data-testid`s, so Stage 1 only wires the navigation and the
 * handful of anchors Stage 2's specs (Spec 10/11) build on.
 */
export class TranslationPage {
  constructor(private readonly page: Page) {}

  async open(manualId: string, options: { branch?: string; tab?: TranslationTab } = {}): Promise<void> {
    const params = new URLSearchParams();
    if (options.branch) params.set('branch', options.branch);
    if (options.tab) params.set('tab', options.tab);
    const query = params.toString();
    await this.page.goto(
      `/manuals/${encodeURIComponent(manualId)}/translation${query ? `?${query}` : ''}`,
    );
  }

  get backToEditor(): Locator {
    return this.page.getByTestId('translation-back-to-editor');
  }

  tab(tab: TranslationTab): Locator {
    return this.page.getByTestId(`translation-tab-${tab}`);
  }

  async openTab(tab: TranslationTab): Promise<void> {
    await this.tab(tab).click();
    await expect(this.tab(tab)).toHaveAttribute('aria-pressed', 'true');
  }

  // --------------------------------------------------------------- review page

  get bilingualReview(): Locator {
    return this.page.getByTestId('bilingual-review-page');
  }

  get reviewError(): Locator {
    return this.page.getByTestId('review-error');
  }

  get saveButton(): Locator {
    return this.page.getByTestId('review-save');
  }

  reviewRow(segmentId: string): Locator {
    return this.page.getByTestId(`review-row-${segmentId}`);
  }

  async openReviewItem(manualId: string, itemId: string, branch?: string): Promise<void> {
    const params = new URLSearchParams();
    if (branch) params.set('branch', branch);
    const query = params.toString();
    await this.page.goto(
      `/manuals/${encodeURIComponent(manualId)}/translation/review/${encodeURIComponent(itemId)}${
        query ? `?${query}` : ''
      }`,
    );
    await expect(this.bilingualReview.first()).toBeVisible();
  }
}
