/**
 * Stage 2 — Spec 04: DITA map tree and workspace file operations.
 *
 * Covers `docs/plans/e2e-testing-plan.md` §4.2 / Stage 2 item 04:
 * - map check-out lock guard (`map-lock-bar`) before any structural edit,
 * - `New & Mount` for concept / task / reference topics,
 * - `Mount Existing` for an existing topic and for a sub-map (`<mapref>`),
 * - `RootMapSwitcher` + "set as the manual default root map",
 * - `FileExplorerPanel` create / rename / delete as Phase 13 drafts that only reach the shared
 *   worktree on check-in.
 */
import { expect, test } from '../../fixtures/multi-user-fixture';
import {
  createFullSyntaxManual,
  FULL_SYNTAX_MAP,
  FULL_SYNTAX_TOPIC,
} from '../../fixtures/dita-full-syntax';
import {
  findManualByName,
  listWorkspacePaths,
  readGitStatus,
  readManualText,
  uniqueName,
} from '../../fixtures/manuals';
import { EditorPage } from '../../pages/editor.page';
import { FilesPage } from '../../pages/files.page';
import { MapMountPage } from '../../pages/map-tree.page';

test.describe('DITA map tree and workspace files', () => {
  test.setTimeout(120_000);

  /**
   * Resolves the real on-disk path of a file the app just created. The app slugifies ids
   * (`draft_overlay` → `draft-overlay.dita`) and the draft overlay reaches `GET /api/files/tree`
   * asynchronously, so poll instead of reading once.
   */
  async function findCreatedPath(
    server: Parameters<typeof listWorkspacePaths>[0],
    manual: Parameters<typeof listWorkspacePaths>[1],
    suffix: string,
  ): Promise<string> {
    let found = '';
    await expect
      .poll(
        async () => {
          const match = (await listWorkspacePaths(server, manual)).find((path) => path.endsWith(suffix));
          found = match ?? '';
          return found;
        },
        { message: `no workspace file ending with ${suffix}`, timeout: 15_000 },
      )
      .not.toBe('');
    return found;
  }

  test('locks structural map edits behind a map check-out', async ({ adminPage, e2eServer }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('stage2-map-lock'));
    const editor = new EditorPage(adminPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_TOPIC });

    const mapTree = new MapMountPage(adminPage);
    await mapTree.open();
    await mapTree.expectLockState('unlocked');
    await expect(mapTree.rows).not.toHaveCount(0);

    // The Mount action only becomes destructive after the map itself is checked out.
    await mapTree.checkoutMap();
    await mapTree.expectLockState('owned');
    await expect(mapTree.lockBar).toContainText(/checked out/i);
    await expect(mapTree.mountTrigger).toBeEnabled();
  });

  test('creates and mounts concept, task and reference topics', async ({ adminPage, e2eServer }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('stage2-map-create'));
    const editor = new EditorPage(adminPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_TOPIC });

    const mapTree = new MapMountPage(adminPage);
    await mapTree.open();
    await mapTree.checkoutMap();

    await mapTree.mountNewTopic('Concept', {
      title: 'Mounted concept',
      id: 'mounted_concept',
      dir: 'mounted',
    });
    await mapTree.mountNewTopic('Task', { title: 'Mounted task', id: 'mounted_task', dir: 'mounted' });
    await mapTree.mountNewTopic('Reference', {
      title: 'Mounted reference',
      id: 'mounted_reference',
      dir: 'mounted',
    });

    const conceptPath = await findCreatedPath(e2eServer, manual, 'mounted-concept.dita');
    const taskPath = await findCreatedPath(e2eServer, manual, 'mounted-task.dita');
    const referencePath = await findCreatedPath(e2eServer, manual, 'mounted-reference.dita');

    // The template for each type really is the matching DITA 1.3 topic type.
    expect(await readManualText(e2eServer, manual, conceptPath)).toContain('<concept');
    expect(await readManualText(e2eServer, manual, taskPath)).toContain('<task');
    expect(await readManualText(e2eServer, manual, referencePath)).toContain('<reference');

    // Mounting is buffered in the map editor: persist it before asserting on the serialized XML.
    const files = new FilesPage(adminPage);
    await files.open();
    await files.openFile(FULL_SYNTAX_MAP);
    await editor.saveAllDrafts();

    const mapXml = await readManualText(e2eServer, manual, FULL_SYNTAX_MAP);
    for (const [path, type] of [
      [conceptPath, 'concept'],
      [taskPath, 'task'],
      [referencePath, 'reference'],
    ]) {
      expect(mapXml).toContain(`href="${path}"`);
      expect(mapXml).toMatch(new RegExp(`href="${path}"[^>]*type="${type}"`));
    }
    // The pre-existing topicrefs survive the edit (no destructive rewrite of the map).
    expect(mapXml).toContain('href="topics/full-topic.dita"');
    expect(mapXml).toContain('keys="prod_name"');
  });

  test('mounts an existing topic through Mount Existing', async ({ adminPage, e2eServer }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('stage2-mount-topic'));
    const editor = new EditorPage(adminPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_TOPIC });

    const mapTree = new MapMountPage(adminPage);
    await mapTree.open();
    await mapTree.checkoutMap();
    await mapTree.mountExisting({ file: 'misc/edge-cases.dita', tag: 'topicref', navtitle: 'Edge cases' });
    await expect(
      adminPage.locator('[data-map-row][data-map-path="misc/edge-cases.dita"]'),
    ).toHaveCount(1);

    const files = new FilesPage(adminPage);
    await files.open();
    await files.openFile(FULL_SYNTAX_MAP);
    await editor.saveAllDrafts();

    const mapXml = await readManualText(e2eServer, manual, FULL_SYNTAX_MAP);
    expect(mapXml).toContain('<topicref href="misc/edge-cases.dita"');
    expect(mapXml).toContain('navtitle="Edge cases"');
    // Mounting appends: the fixture's own topicrefs and keydefs stay untouched and in order.
    expect(mapXml.indexOf('href="topics/task-informal.dita"')).toBeLessThan(
      mapXml.indexOf('href="misc/edge-cases.dita"'),
    );
  });

  test('mounts a sub-map through Mount Existing', async ({ adminPage, e2eServer }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('stage2-mount-map'));
    const editor = new EditorPage(adminPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_TOPIC });

    const files = new FilesPage(adminPage);
    await files.open();
    await files.newMap({ title: 'Ops sub-map', file: 'ops/sub-map.ditamap', id: 'ops_sub_map' });

    const mapTree = new MapMountPage(adminPage);
    await mapTree.open();
    // `New DITA map` creates *and activates* the map, so switch the tree back to the root map.
    await mapTree.switchRootMap(/full-syntax\.ditamap/i);
    await mapTree.checkoutMap();
    await mapTree.mountExisting({ file: 'ops/sub-map.ditamap', tag: 'mapref', navtitle: 'Ops sub-map' });

    await files.open();
    await files.openFile(FULL_SYNTAX_MAP);
    await editor.saveAllDrafts();

    const mapXml = await readManualText(e2eServer, manual, FULL_SYNTAX_MAP);
    expect(mapXml).toContain('<mapref href="ops/sub-map.ditamap"');
    expect(mapXml).toContain('navtitle="Ops sub-map"');
  });

  test('switches the root map and pins it as the manual default', async ({
    adminPage,
    e2eServer,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('stage2-root'));
    const editor = new EditorPage(adminPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_TOPIC });

    const files = new FilesPage(adminPage);
    await files.open();
    await files.newMap({ title: 'Second root map', file: 'second-root.ditamap', id: 'second_root' });

    const mapTree = new MapMountPage(adminPage);
    await mapTree.open();
    await mapTree.checkoutMap();
    await mapTree.switchRootMap(/second-root\.ditamap/i);
    await mapTree.setDefaultRootMap();

    await expect
      .poll(async () => (await findManualByName(e2eServer, manual.name))?.defaultRootMap)
      .toBe('second-root.ditamap');
  });

  test('keeps file create/rename/delete inside the draft overlay until check-in', async ({
    adminPage,
    e2eServer,
  }) => {
    const manual = await createFullSyntaxManual(e2eServer, uniqueName('stage2-drafts'));
    const editor = new EditorPage(adminPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: FULL_SYNTAX_TOPIC });

    const files = new FilesPage(adminPage);
    await files.open();
    await files.newFolder('drafts');
    await files.newTopic('Concept', { title: 'Draft overlay topic', id: 'draft_overlay', dir: 'drafts' });

    const created = await findCreatedPath(e2eServer, manual, 'drafts/draft-overlay.dita');
    let paths = await listWorkspacePaths(e2eServer, manual);

    // Phase 13: the file exists only as this user's draft.
    let status = await readGitStatus(e2eServer, manual);
    expect(status.dirtyFiles.map((file) => file.path)).toContain(created);
    expect(status.externalDirtyCount).toBe(0);

    await files.rename(created, 'drafts/draft-overlay-renamed.dita');
    paths = await listWorkspacePaths(e2eServer, manual);
    expect(paths).toContain('drafts/draft-overlay-renamed.dita');
    expect(paths).not.toContain(created);

    await files.remove('drafts/draft-overlay-renamed.dita');
    paths = await listWorkspacePaths(e2eServer, manual);
    expect(paths).not.toContain('drafts/draft-overlay-renamed.dita');

    // Deleting a tracked file is also a draft: the shared worktree keeps the file.
    await files.remove('misc/edge-cases.dita');
    status = await readGitStatus(e2eServer, manual);
    expect(status.dirtyFiles.some((file) => file.path === 'misc/edge-cases.dita')).toBe(true);
    expect(status.externalDirtyCount).toBe(0);

    // Phase 13 isolation: the deletion is visible to its owner and invisible to everyone else.
    await expect(readManualText(e2eServer, manual, 'misc/edge-cases.dita')).rejects.toThrow(/404/);
    await expect(
      readManualText(e2eServer, manual, 'misc/edge-cases.dita', 'u-writer-lin'),
    ).resolves.toContain('Lossless Edge Cases');
  });
});
