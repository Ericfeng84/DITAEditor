/**
 * Page object for the left sidebar and the Map Tree panel.
 *
 * Everything here is located through accessible roles, `data-*` attributes the tree already renders
 * (`data-outline-*`-style hooks) and the `map-lock-bar` testid, so it never depends on CSS classes.
 */
import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

export type SidebarTab = 'Files' | 'Map' | 'Git' | 'Tasks';
export type DitavalMode = 'Show All' | 'Dim' | 'Hide';

export class SidebarPage {
  constructor(protected readonly page: Page) {}

  get nav(): Locator {
    return this.page.getByRole('complementary', { name: 'Project navigation' });
  }

  tab(name: SidebarTab): Locator {
    return this.page.getByRole('button', { name, exact: true });
  }

  async openTab(name: SidebarTab): Promise<void> {
    await expect(this.nav).toBeVisible();
    const tab = this.tab(name);
    await tab.click();
    // Sidebar tabs are toggle buttons exposing `aria-selected`; require it before asserting on content.
    await expect(tab).toHaveAttribute('aria-selected', 'true');
  }

  /** The back-to-workbench button that proves the manual hub is reachable from the editor. */
  get workbenchBackButton(): Locator {
    return this.page.getByRole('button', { name: /Back to the manual workbench/i });
  }
}

export class MapTreePage extends SidebarPage {
  get panel(): Locator {
    return this.page.getByTestId('map-lock-bar');
  }

  get lockBar(): Locator {
    return this.page.getByTestId('map-lock-bar');
  }

  async open(): Promise<void> {
    await this.openTab('Map');
    await expect(this.lockBar.or(this.treeTab).first()).toBeVisible();
  }

  /** `data-lock-state` on the map check-out bar: viewer | unlocked | owned | locked-by-other. */
  async lockState(): Promise<string | null> {
    return this.lockBar.getAttribute('data-lock-state');
  }

  /**
   * Checks the active root map out. Files the current user just created are already owned, so the
   * bar reports `owned` without offering a `Check out` button — that is not a failure.
   */
  async checkoutMap(): Promise<void> {
    if ((await this.lockState()) === 'owned') return;
    await this.lockBar.getByRole('button', { name: /^Check out$/i }).click();
    await expect(this.lockBar).toHaveAttribute('data-lock-state', 'owned');
  }

  get lockHolder(): Locator {
    return this.page.getByTestId('map-lock-holder');
  }

  get viewTabs(): Locator {
    return this.page.getByRole('tablist', { name: 'Switch the Map panel view' });
  }
  /**
   * Search and the care report are tools of the Map panel (Phase 23 revision), so they are opened
   * from inside it instead of through a dedicated sidebar tab.
   */
  get toolSearchButton(): Locator {
    return this.page.getByTestId('map-tool-search');
  }

  get toolHealthButton(): Locator {
    return this.page.getByTestId('map-tool-health');
  }

  get toolView(): Locator {
    return this.page.getByTestId('map-tool-view');
  }

  /** Tree and Keys sit in the same segmented row as the Search / Health tools. */
  get treeTab(): Locator {
    return this.page.getByTestId('map-tab-tree');
  }

  get keysTab(): Locator {
    return this.page.getByTestId('map-tab-keys');
  }

  async openToolView(view: 'search' | 'health'): Promise<void> {
    await expect(this.panel.or(this.toolSearchButton).first()).toBeVisible();
    await (view === 'search' ? this.toolSearchButton : this.toolHealthButton).click();
    await expect(this.toolView).toHaveAttribute('data-tool', view);
  }

  /** Returning to the map is the Tree segment of the same switch row, not a separate back button. */
  async backToMapView(): Promise<void> {
    await this.treeTab.click();
    await expect(this.toolView).toHaveCount(0);
    await expect(this.treeTab).toHaveAttribute('aria-selected', 'true');
    await expect(this.toolSearchButton).toBeVisible();
  }

  async openKeysView(): Promise<void> {
    await this.keysTab.click();
  }

  async openStructureView(): Promise<void> {
    await this.treeTab.click();
  }

  /** Tree rows carry `data-map-row` / `data-map-tag` / `data-map-path`; text is the navtitle. */
  row(name: string | RegExp): Locator {
    return this.page.locator('[data-map-row]').filter({ hasText: name }).first();
  }

  rowByPath(path: string): Locator {
    return this.page.locator(`[data-map-row][data-map-path="${path}"]`).first();
  }

  /** The root map switcher in the panel header. */
  get rootMapSwitcher(): Locator {
    return this.page.getByRole('button', {
      name: /Switch the root map or set it as the manual default/i,
    });
  }

  /** Opens the root-map switcher popover; a no-op when it is already open (the trigger toggles). */
  async openRootMapSwitcher(): Promise<void> {
    if (await this.page.getByRole('menuitemradio').first().isVisible().catch(() => false)) return;
    await this.rootMapSwitcher.click();
    await this.page.getByRole('menuitemradio').first().waitFor({ state: 'attached' });
  }

  /** The `Mount` trigger button (its accessible name is the literal text "Mount"). */
  get mountTrigger(): Locator {
    return this.page.locator('button[title^="Mount content"]');
  }

  /** `Mount` toolbar menu — a top-layer popover whose trigger only carries a tooltip. */
  async openMountMenu(): Promise<void> {
    await this.mountTrigger.click();
    await expect(this.page.getByRole('menu', { name: 'Choose how to mount' })).toBeVisible();
  }

  get searchInput(): Locator {
    return this.page.getByRole('searchbox', { name: /chapter titles, href, or key/i });
  }

  // --------------------------------------------------------------- DITAVAL

  async openDitavalControls(): Promise<void> {
    const toggle = this.page.getByRole('button', {
      name: 'Show or hide the DITAVAL filtering controls',
    });
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    await expect(this.page.locator('#map-ditaval-select')).toBeVisible();
  }

  /** Selects a `.ditaval` profile; pass `null` to switch conditional filtering off. */
  async selectDitaval(path: string | null): Promise<void> {
    await this.openDitavalControls();
    await this.page.locator('#map-ditaval-select').selectOption(path ?? '');
  }

  async setDitavalMode(mode: DitavalMode): Promise<void> {
    await this.page
      .getByRole('group', { name: 'DITAVAL conditional display mode' })
      .getByRole('button', { name: mode, exact: true })
      .click();
  }

  // ------------------------------------------------------------- file actions

  /** Per-row hover actions: create a child topic, or open the row context menu. */
  async createChildFromRow(name: string | RegExp): Promise<void> {
    const row = this.page.locator('[data-map-row]').filter({ hasText: name }).first();
    await row.hover();
    await row.getByRole('button', { name: 'Create and mount a child topic' }).click();
  }

  /**
   * The toolbar "Group" menu inserts structure directly under the root map. Inside a `<bookmap>`
   * it lists the Bookmap-legal children (`map-root-add-<tag>`), not `<topichead>`/`<topicgroup>`.
   */
  async openGroupMenu(): Promise<void> {
    await this.page.getByRole('button', { name: 'Group', exact: true }).click();
    await expect(this.page.getByRole('menu', { name: 'Choose the group type' })).toBeVisible();
  }

  async openRowContextMenu(name: string | RegExp): Promise<void> {
    const row = this.page.locator('[data-map-row]').filter({ hasText: name }).first();
    await row.click({ button: 'right' });
    await expect(this.page.getByRole('menu').first()).toBeVisible();
  }

  async clickMenuItem(name: string | RegExp): Promise<void> {
    await this.page.getByRole('menuitem', { name }).first().click();
  }
}

export type TopicType = 'Concept' | 'Task' | 'Reference' | 'Topic';

/**
 * The Map panel's mount flows (`Mount` toolbar menu → `New & Mount` / `Mount Existing`) plus the
 * root-map switcher. Both dialogs are native `<dialog>` elements with labelled `select`/`input`
 * ids, so nothing here needs a new testid.
 */
export class MapMountPage extends MapTreePage {
  /** Creates a topic through `New & Mount` and mounts it under the current map root. */
  async mountNewTopic(
    type: TopicType,
    options: { title: string; id: string; dir?: string; lang?: 'en-US' | 'zh-CN' | 'ja-JP' },
  ): Promise<void> {
    await this.openMountMenu();
    await this.clickMenuItem('New & Mount');
    const dialog = this.page.getByRole('dialog', { name: /New topic mounted into the map/i });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: new RegExp(`^${type}\\b`) }).click();
    await dialog.locator('#new-topic-title').fill(options.title);
    await dialog.locator('#new-topic-id').fill(options.id);
    if (options.dir) await dialog.locator('#new-topic-dir').fill(options.dir);
    if (options.lang) await dialog.locator('#new-topic-lang').selectOption(options.lang);
    await dialog.getByRole('button', { name: 'Create & Mount' }).click();
    await expect(dialog).toBeHidden();
  }

  /** Mounts an existing workspace file as a `<topicref>` or `<mapref>` under the map root. */
  async mountExisting(options: {
    file: string;
    tag?: 'topicref' | 'mapref';
    navtitle?: string;
  }): Promise<void> {
    await this.openMountMenu();
    await this.clickMenuItem('Mount Existing');
    const dialog = this.page.getByRole('dialog', { name: /Mount Existing Topic/i });
    await expect(dialog).toBeVisible();
    // The picker is fed by a fresh workspace scan, so the new file can appear a beat later.
    // Phase 25 replaced the single <select> with a searchable checkbox list.
    const fileRow = dialog.getByTestId(`mount-existing-${options.file}`);
    await expect(fileRow).toBeVisible({ timeout: 10_000 });
    const fileCheckbox = dialog.getByTestId(`mount-existing-checkbox-${options.file}`);
    await fileCheckbox.check();
    await expect(fileCheckbox).toBeChecked();
    const tagSelect = dialog.locator('#mount-tag-select');
    if (await tagSelect.isEnabled()) {
      await tagSelect.selectOption(options.tag ?? 'topicref');
    } else {
      await expect(tagSelect).toHaveValue(options.tag ?? 'mapref');
    }
    if (options.navtitle) await dialog.locator('#mount-navtitle').fill(options.navtitle);
    await dialog.getByRole('button', { name: 'Mount into Map' }).click();
    await expect(dialog).toBeHidden();
  }

  /** Root-map switcher: activates another workspace map as the tree root. */
  async switchRootMap(titleOrPath: string | RegExp): Promise<void> {
    await this.openRootMapSwitcher();
    // Items are accessible-named by title only, so match the rendered text (title + path). The menu
    // lives in a native popover that light-dismisses on outside pointer events, so click through the
    // DOM instead of moving the real pointer onto it.
    const item = this.page.getByRole('menuitemradio').filter({ hasText: titleOrPath }).first();
    await item.waitFor({ state: 'attached' });
    await item.evaluate((element) => (element as HTMLElement).click());
    await expect(this.page.getByRole('menuitemradio')).toHaveCount(0);
  }

  async setDefaultRootMap(): Promise<void> {
    await this.openRootMapSwitcher();
    const item = this.page
      .getByRole('menuitem')
      .filter({ hasText: /Set as the manual default root map/i })
      .first();
    await item.waitFor({ state: 'attached' });
    await item.evaluate((element) => (element as HTMLElement).click());
  }

  async expectLockState(state: 'viewer' | 'unlocked' | 'owned' | 'locked-by-other'): Promise<void> {
    await expect(this.lockBar).toHaveAttribute('data-lock-state', state);
  }

  /** Structural rows only (sub-maps render as `mapref` rows). */
  get rows(): Locator {
    return this.page.locator('[data-map-row]');
  }
}
