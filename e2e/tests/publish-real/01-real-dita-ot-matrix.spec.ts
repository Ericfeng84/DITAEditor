/**
 * Stage 4 · real DITA-OT matrix against the seeded `samples/demo-dita-project`.
 *
 * Unlike the Stage 2 publish specs (which build a small synthetic map), this suite publishes the
 * full sample manual: nested topicrefs, sub-maps, a relationship table, a DITAVAL-filtered
 * `product`/`otherprops` model, images, and Chinese body text. Nothing is mocked — DITA-OT 4.2.1
 * runs from `DITA_OT_HOME` and FOP embeds the Noto CJK faces from `DITAEDITOR_NOTO_CJK_DIR`.
 *
 * The sample project is seeded read-only into a throw-away workspace by `server-fixture.ts`, so
 * nothing here writes to `samples/demo-dita-project` or to `.dita-workspaces`.
 */
import { expect, test } from '../../fixtures/server-fixture';
import {
  downloadArtifact,
  fetchPreviewFile,
  jobMessages,
  publishAndWait,
  readPublishLog,
  type PublishJobView,
  type StartPublishOptions,
} from '../../fixtures/publish';
import { describeDiagnostics, readValidationRuntime, validateStrict } from '../../fixtures/validate';
import { readZipEntries } from '../../fixtures/zip';

/** Real theme ids (the product names in the plan map to these). */
const HTML_THEMES = {
  vanilla: 'vanilla',
  docs: 'tech-docs',
  editorial: 'editorial-paper',
} as const;

const PDF_THEMES = {
  vanilla: 'vanilla',
  modern: 'tech-manual',
  corporate: 'enterprise-spec',
} as const;

const CLOUD_FILTER = 'filters/cloud-edition.ditaval';
const ONPREM_FILTER = 'filters/onprem-admin.ditaval';
const PRODUCT_MAP = 'product-manual.ditamap';
const ADMIN_MAP = 'maps/admin-book.ditamap';

/**
 * The only `product="onprem"` topicref in `maps/admin-book.ditamap`.
 *
 * Assert on the output file, not the nav label: DITA-OT 4.2.1 writes the ToC entry with the
 * topic's own `<title>` (not the map `navtitle`), so the label is "手册、分支与个人草稿".
 */
const ONPREM_ONLY_TOPIC_REF = 'workspace-model.html';
/** A paragraph an `otherprops="internal"` DITAVAL exclusion removes. */
const INTERNAL_MARKER = '内部备注示例';
const CJK_MARKER = '单一信息源';

function previewPath(topicPath: string): string {
  return topicPath.replace(/\.dita$/, '.html');
}

/** Root-absolute `src`/`href` values break a ZIP opened over `file://`. */
function rootAbsoluteRefs(html: string): string[] {
  return [...html.matchAll(/(?:src|href)="(\/[^/"][^"]*)"/g)].map((match) => match[1] ?? '');
}

function expectPublishSucceeded(job: PublishJobView, label: string): void {
  expect(job.status, `${label}: ${JSON.stringify(jobMessages(job)).slice(0, 1200)}`).toBe(
    'succeeded',
  );
  expect(job.exitCode === null || job.exitCode === 0).toBe(true);
}

test.describe('real DITA-OT 4.2.1 matrix on the sample project', () => {
  // Three PDF builds plus four HTML5 builds plus two map validations of the full sample manual.
  test.setTimeout(900_000);

  test('strict validation accepts the product and admin maps', async ({ e2eServer }) => {
    const manual = { id: e2eServer.manualId, currentBranch: e2eServer.manualBranch };

    const runtime = await readValidationRuntime(e2eServer);
    expect(runtime.available, 'DITA-OT must be configured (DITA_OT_HOME in .env)').toBe(true);
    expect(runtime.version ?? '').toMatch(/^4\./);

    for (const rootMapPath of [PRODUCT_MAP, ADMIN_MAP]) {
      const result = await validateStrict(e2eServer, manual, { rootMapPath, scope: 'baseline' });
      expect(result.available, `${rootMapPath}: DITA-OT unavailable`).toBe(true);
      expect(result.ok, `${rootMapPath}:\n${describeDiagnostics(result)}`).toBe(true);
      expect(result.entryPoint ?? '').toContain(rootMapPath);
      expect(result.targets.length).toBeGreaterThan(0);
      expect(result.durationMs).toBeGreaterThan(0);
      const errors = result.diagnostics.filter((diagnostic) =>
        /^(error|fatal)$/i.test(diagnostic.severity),
      );
      expect(errors, describeDiagnostics(result)).toEqual([]);
    }
  });

  test('HTML5 matrix: themes, DITAVAL filters, search index, relative paths, ZIP', async ({
    e2eServer,
  }) => {
    const manual = { id: e2eServer.manualId, currentBranch: e2eServer.manualBranch };
    const publish = async (options: StartPublishOptions) => {
      const job = await publishAndWait(e2eServer, manual, { format: 'html5', ...options });
      expectPublishSucceeded(job, `${options.themeId} ${options.ditaval ?? 'no filter'}`);
      return job;
    };

    // 1) Cloud edition of the admin book: the on-premises-only topic disappears from the ToC.
    const cloudAdmin = await publish({
      rootMap: ADMIN_MAP,
      themeId: HTML_THEMES.docs,
      ditaval: CLOUD_FILTER,
      title: 'Admin book · cloud edition',
    });
    const cloudIndex = await fetchPreviewFile(e2eServer, manual, cloudAdmin.id, 'index.html');
    expect(cloudIndex.status).toBe(200);
    expect(cloudIndex.body).not.toContain(ONPREM_ONLY_TOPIC_REF);
    expect(cloudIndex.body).toContain('DITAEditor 私有化部署与运维手册');
    expect(rootAbsoluteRefs(cloudIndex.body)).toEqual([]);
    expect(cloudIndex.body).toContain('_ditaeditor/theme.css');

    // 2) On-premises edition of the same map: the conditional topic is back.
    const onpremAdmin = await publish({
      rootMap: ADMIN_MAP,
      themeId: HTML_THEMES.docs,
      ditaval: ONPREM_FILTER,
      title: 'Admin book · on-premises edition',
    });
    const onpremIndex = await fetchPreviewFile(e2eServer, manual, onpremAdmin.id, 'index.html');
    expect(onpremIndex.status).toBe(200);
    expect(onpremIndex.body).toContain(ONPREM_ONLY_TOPIC_REF);
    // Both maps live in `maps/`, so raw DITA-OT output links topics as `../concepts/...` (the
    // input directory is the base, not the output root). That is upstream DITA-OT behaviour, not
    // the theme enhancer: the vanilla build shows the same hrefs. Only the no-root-absolute part is
    // an invariant this suite can own.
    expect(rootAbsoluteRefs(onpremIndex.body)).toEqual([]);

    // 3) Editorial build of the product manual with the cloud filter: the internal note is
    //    excluded, Chinese body text survives, and the deep topic keeps relative asset paths.
    const cloudProduct = await publish({
      rootMap: PRODUCT_MAP,
      themeId: HTML_THEMES.editorial,
      ditaval: CLOUD_FILTER,
      title: 'Product manual · cloud edition',
    });
    const filteredTopic = await fetchPreviewFile(
      e2eServer,
      manual,
      cloudProduct.id,
      previewPath('concepts/single-sourcing.dita'),
    );
    expect(filteredTopic.status).toBe(200);
    expect(filteredTopic.body).not.toContain(INTERNAL_MARKER);
    expect(filteredTopic.body).toContain(CJK_MARKER);
    expect(filteredTopic.body).toMatch(/(?:\.\.\/)+_ditaeditor\/theme\.css/);
    expect(rootAbsoluteRefs(filteredTopic.body)).toEqual([]);

    // Root-level map: every topic href in the ToC resolves through the preview mount.
    const productIndexHtml = await fetchPreviewFile(
      e2eServer,
      manual,
      cloudProduct.id,
      'index.html',
    );
    const topicHrefs = [...productIndexHtml.body.matchAll(/href="((?:concepts|tasks|references|maps)\/(?:[\w-]+\/)*[\w.-]+\.html)"/g)]
      .map((match) => match[1] ?? '')
      .filter((href, index, all) => all.indexOf(href) === index)
      .slice(0, 5);
    expect(topicHrefs.length).toBeGreaterThanOrEqual(3);
    for (const href of topicHrefs) {
      const page = await fetchPreviewFile(e2eServer, manual, cloudProduct.id, href);
      expect(page.status, `broken relative link ${href}`).toBe(200);
      expect(page.body).toContain('<html');
    }

    const searchIndex = await fetchPreviewFile(
      e2eServer,
      manual,
      cloudProduct.id,
      '_ditaeditor/search-index.js',
    );
    expect(searchIndex.status).toBe(200);
    expect(searchIndex.body).toContain(CJK_MARKER);
    expect(searchIndex.body).toContain('__DITA_SEARCH_INDEX__');

    const zip = await downloadArtifact(e2eServer, manual, cloudProduct.id);
    expect(zip.subarray(0, 2).toString('latin1')).toBe('PK');
    const zipNames = readZipEntries(zip).map((entry) => entry.name);
    expect(zipNames).toContain('index.html');
    expect(zipNames).toContain('_ditaeditor/search-index.js');
    expect(zipNames).toContain('_ditaeditor/theme.css');
    expect(zipNames.some((name) => name.endsWith('single-sourcing.html'))).toBe(true);

    // 4) Vanilla build without a filter: untouched DITA-OT output that still keeps the internal
    //    note, proving the exclusions above come from the DITAVAL and not from the content.
    const vanilla = await publish({
      rootMap: PRODUCT_MAP,
      themeId: HTML_THEMES.vanilla,
      title: 'Product manual · vanilla',
    });
    const vanillaIndex = await fetchPreviewFile(e2eServer, manual, vanilla.id, 'index.html');
    expect(vanillaIndex.status).toBe(200);
    expect(vanillaIndex.body).not.toContain('_ditaeditor/theme.css');
    const vanillaTopic = await fetchPreviewFile(
      e2eServer,
      manual,
      vanilla.id,
      previewPath('concepts/single-sourcing.dita'),
    );
    expect(vanillaTopic.status).toBe(200);
    expect(vanillaTopic.body).toContain(INTERNAL_MARKER);
    expect(vanillaTopic.body).toContain(CJK_MARKER);
    expect(rootAbsoluteRefs(vanillaTopic.body)).toEqual([]);
  });

  test('PDF matrix embeds Noto CJK across vanilla, modern and corporate themes', async ({
    e2eServer,
  }) => {
    const manual = { id: e2eServer.manualId, currentBranch: e2eServer.manualBranch };
    const builds: Array<{ label: string; pdfThemeId: string }> = [
      { label: 'vanilla', pdfThemeId: PDF_THEMES.vanilla },
      { label: 'modern', pdfThemeId: PDF_THEMES.modern },
      { label: 'corporate', pdfThemeId: PDF_THEMES.corporate },
    ];

    for (const build of builds) {
      const job = await publishAndWait(e2eServer, manual, {
        rootMap: PRODUCT_MAP,
        format: 'pdf',
        pdfThemeId: build.pdfThemeId,
        title: `Product manual · ${build.label}`,
        pdfThemeOptions: { pageSize: 'A4', fontFamily: 'sans' },
      });
      expectPublishSucceeded(job, `${build.label} PDF`);
      expect(job.pdfThemeId).toBe(build.pdfThemeId);

      const log = await readPublishLog(e2eServer, manual, job.id);
      expect(log, `${build.label}: FOP could not find or load a font`).not.toMatch(
        /Fontconfig head is null/i,
      );
      expect(log, `${build.label}: font lookup failure`).not.toMatch(
        /font[^\n]*not (?:be )?found|glyph[^\n]*not (?:be )?found/i,
      );
      expect(log, `${build.label}: FOP error`).not.toMatch(/PDFX013F|APACHE FOP[\s\S]{0,80}ERROR/);
      expect(log).toMatch(/# exit code: 0/);

      const pdf = await downloadArtifact(e2eServer, manual, job.id);
      expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
      expect(pdf.byteLength, `${build.label}: implausibly small PDF`).toBeGreaterThan(60_000);
      expect(pdf.subarray(-6).toString('latin1')).toMatch(/%%EOF\s*$/);
      expect(job.artifactSize ?? 0).toBe(pdf.byteLength);
    }
  });
});
