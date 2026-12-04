/**
 * Page object for the sidebar `Files` tab (`apps/web/src/components/FileExplorerPanel.tsx`).
 *
 * Rows expose `data-testid="file-row"` with `data-file-path` / `data-file-kind`, folders expose
 * `data-testid="file-dir"`, and every action button carries an ARIA label, so the locators below
 * stay independent of styling and copy.
 */
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { SidebarPage } from './map-tree.page';

/** Phase 25 added the `troubleshooting` and `glossentry` specializations to the same dialog. */
export type NewTopicType =
  | 'Concept'
  | 'Task'
  | 'Reference'
  | 'Topic'
  | 'Troubleshooting'
  | 'Glossary entry';

export type NewMapKind = 'map' | 'bookmap';

export class FilesPage extends SidebarPage {
  constructor(page: Page) {
    super(page);
  }

  async open(): Promise<void> {
    await this.openTab('Files');
    await expect(this.newTopicButton).toBeVisible();
  }

  get newTopicButton(): Locator {
    return this.page.getByRole('button', { name: 'New topic' });
  }

  get newMapButton(): Locator {
    return this.page.getByRole('button', { name: 'New DITA map' });
  }

  get newFolderButton(): Locator {
    return this.page.getByRole('button', { name: 'New folder' });
  }

  /** Phase 25 Stage 4: `.ditaval` creation entry point in the Files toolbar. */
  get newDitavalButton(): Locator {
    return this.page.getByTestId('files-new-ditaval');
  }

  get rootMapSelect(): Locator {
    return this.page.locator('#file-root-map-select');
  }

  get searchInput(): Locator {
    return this.page.getByRole('searchbox', { name: 'Filter workspace files' });
  }

  row(path: string): Locator {
    return this.page.locator(`[data-testid="file-row"][data-file-path="${path}"]`).first();
  }

  get rows(): Locator {
    return this.page.locator('[data-testid="file-row"]');
  }

  dir(path: string): Locator {
    return this.page.locator(`[data-dir-path="${path}"]`).first();
  }

  /** The check-out badge on a locked row; `data-lock-owner` is `me` or `other`. */
  lockBadge(path: string): Locator {
    return this.row(path).getByTestId('file-lock-badge');
  }

  async openFile(path: string): Promise<void> {
    await this.row(path).getByRole('button').first().click();
  }

  /** Creates a topic at the workspace root through the toolbar (`Create & Open`). */
  async newTopic(
    type: NewTopicType,
    options: { title: string; id: string; dir?: string; mountOnly?: boolean },
  ): Promise<void> {
    await this.newTopicButton.click();
    const dialog = this.page.getByRole('dialog', { name: /New standard DITA 1.3 document/i });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: new RegExp(`^${type}\\b`) }).click();
    await dialog.locator('#new-topic-title').fill(options.title);
    await dialog.locator('#new-topic-id').fill(options.id);
    if (options.dir) await dialog.locator('#new-topic-dir').fill(options.dir);
    await dialog.getByRole('button', { name: /^Create & (Open|Mount)$/ }).click();
    await expect(dialog).toBeHidden();
  }

  async newMap(options: {
    title: string;
    file: string;
    id: string;
    dir?: string;
    kind?: NewMapKind;
    subtitle?: string;
  }): Promise<void> {
    await this.newMapButton.click();
    const dialog = this.page.getByRole('dialog', { name: /New DITA Map/i });
    await expect(dialog).toBeVisible();
    if (options.kind) {
      const kindButton = dialog.getByTestId(`new-map-kind-${options.kind}`);
      await kindButton.click();
      await expect(kindButton).toHaveAttribute('aria-checked', 'true');
    }
    await dialog.locator('#new-map-title').fill(options.title);
    if (options.subtitle !== undefined) {
      await dialog.getByTestId('new-map-subtitle').fill(options.subtitle);
    }
    await dialog.locator('#new-map-file').fill(options.file);
    await dialog.locator('#new-map-id').fill(options.id);
    if (options.dir) await dialog.locator('#new-map-dir').fill(options.dir);
    const submitLabel = options.kind === 'bookmap' ? 'Create Bookmap' : 'Create Map';
    await dialog.getByRole('button', { name: submitLabel }).click();
    await expect(dialog).toBeHidden();
  }

  /** Phase 25 Stage 4: creates a `.ditaval` through `NewDitavalDialog` and stays on the tab it opens. */
  async newDitaval(options: {
    fileName: string;
    dir?: string;
    description?: string;
    starterRules?: boolean;
  }): Promise<void> {
    await this.newDitavalButton.click();
    const dialog = this.page.getByRole('dialog', { name: /New \.ditaval/i });
    await expect(dialog).toBeVisible();
    await dialog.getByTestId('new-ditaval-file').fill(options.fileName);
    if (options.dir !== undefined) await dialog.getByTestId('new-ditaval-dir').fill(options.dir);
    if (options.description !== undefined) {
      await dialog.getByTestId('new-ditaval-desc').fill(options.description);
    }
    if (options.starterRules === false) {
      await dialog.getByTestId('new-ditaval-starter').uncheck();
    }
    await dialog.getByTestId('new-ditaval-submit').click();
    await expect(dialog).toBeHidden();
  }

  async newFolder(path: string): Promise<void> {
    await this.newFolderButton.click();
    const input = this.page.getByPlaceholder('e.g. concepts/v2');
    await input.fill(path);
    await input.press('Enter');
    await expect(this.dir(path)).toBeVisible();
  }

  /** Renames (or moves) a workspace file — a Phase 13 draft until check-in. */
  async rename(fromPath: string, toPath: string): Promise<void> {
    const name = fromPath.split('/').pop() ?? fromPath;
    await this.row(fromPath).hover();
    await this.page.getByRole('button', { name: `Rename ${name}`, exact: true }).click();
    const input = this.page.getByTestId('file-rename-input');
    await input.fill(toPath);
    await input.press('Enter');
    await expect(this.row(toPath)).toBeVisible();
  }

  async remove(path: string): Promise<void> {
    const name = path.split('/').pop() ?? path;
    await this.row(path).hover();
    await this.page.getByRole('button', { name: `Delete ${name}`, exact: true }).click();
    await expect(this.row(path)).toHaveCount(0);
  }

  /** Promotes a workspace map to root map through the toolbar selector. */
  async setRootMap(path: string): Promise<void> {
    await this.rootMapSelect.selectOption(path);
    await expect(this.rootMapSelect).toHaveValue(path);
  }
}
