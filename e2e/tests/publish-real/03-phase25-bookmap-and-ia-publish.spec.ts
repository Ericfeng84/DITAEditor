/**
 * Stage 5 · Phase 25 — real DITA-OT 4.2.1 publishing of a Bookmap-first manual.
 *
 * Phase 25 made `<bookmap>`, `troubleshooting`, `glossentry`, `.ditaval` and `<reltable>` first-class
 * authoring objects. Everything in this spec therefore goes through the *real* pipeline: DITA-OT
 * 4.2.1 from `DITA_OT_HOME` with `--validate=yes --processing-mode=strict`, so a template that is
 * only "close enough" to the OASIS DTDs fails here instead of in a customer's build.
 *
 * Covered matrix:
 * - HTML5 with a `.ditaval` filter: the excluded paragraph disappears, the flagged paragraph keeps
 *   its flag colours, `<term>`/`<abbreviated-form>` resolve through the glossary key, and the
 *   `<reltable>` becomes a `related-links` block on the concept page.
 * - PDF with the Phase 15 `tech-manual` theme over a `<bookmap>`: FOP renders a real PDF artifact.
 * - Generated templates (`troubleshooting`, `glossentry`, `bookmap`, `.ditaval`, `<reltable>` +
 *   `updateBookmapMetadata`) strict-validate with zero diagnostics *and* publish clean.
 */
import { expect, test } from '../../fixtures/server-fixture';
import { E2E_USERS } from '../../fixtures/server-fixture';
import { createManual, uniqueName, type FixtureFile } from '../../fixtures/manuals';
import {
  downloadArtifact,
  fetchPreviewFile,
  jobMessages,
  publishAndWait,
  readPublishLog,
  type PublishJobView,
} from '../../fixtures/publish';
import {
  describeDiagnostics,
  readValidationRuntime,
  validateStrict,
} from '../../fixtures/validate';
import {
  createDitavalTemplate,
  createMapTemplate,
  createReltable,
  createTopicTemplate,
  updateBookmapMetadata,
} from '@dita/core';

const ROOT_MAP = 'book.ditamap';
const CONCEPT_PATH = 'concepts/api-latency.dita';
const TROUBLESHOOTING_PATH = 'troubleshooting/latency-runbook.dita';
const GLOSSARY_PATH = 'glossary/api-latency.dita';
const DITAVAL_PATH = 'filters/customer-release.ditaval';

/** Fragment of the glossary definition, chosen so HTML line wrapping cannot break the assertion. */
const GLOSSARY_DEFINITION_FRAGMENT = 'The time between a client request and the first response byte.';

/** Unique markers: no assertion below can pass on unrelated body text. */
const EXCLUDED_TEXT = 'INTERNAL-ONLY rollout note for staff engineers.';
const FLAGGED_TEXT = 'PRO-ONLY enterprise tier guidance.';

/**
 * Phase 25 Bookmap: `<booktitle>`/`<bookmeta>`/`<frontmatter>` (+ glossary `keydef`) /
 * `<chapter>` / `<backmatter><booklists><glossarylist>` / `<reltable>`. Element order follows
 * `bookmap.dtd` exactly — `<author>` inside `<bookmeta>` precedes `<bookid>`, and the publisher
 * lives in `<publisherinformation><organization>`.
 */
const BOOKMAP = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE bookmap PUBLIC "-//OASIS//DTD DITA BookMap//EN" "bookmap.dtd">
<bookmap id="ops_book" xml:lang="en-US">
  <booktitle>
    <mainbooktitle>Runtime operations handbook</mainbooktitle>
    <booktitlealt>Field edition</booktitlealt>
  </booktitle>
  <bookmeta>
    <author>Lin Wei</author>
    <publisherinformation>
      <organization>DITAEditor Press</organization>
    </publisherinformation>
    <bookid>
      <edition>2nd</edition>
    </bookid>
  </bookmeta>
  <frontmatter>
    <booklists>
      <toc/>
    </booklists>
    <keydef keys="term_api" href="${GLOSSARY_PATH}"/>
  </frontmatter>
  <chapter href="${TROUBLESHOOTING_PATH}"/>
  <chapter href="${CONCEPT_PATH}"/>
  <backmatter>
    <booklists>
      <glossarylist>
        <topicref href="${GLOSSARY_PATH}"/>
      </glossarylist>
    </booklists>
  </backmatter>
  <reltable>
    <title>Related information</title>
    <relheader>
      <relcolspec type="concept"/>
      <relcolspec type="troubleshooting"/>
    </relheader>
    <relrow>
      <relcell>
        <topicref href="${CONCEPT_PATH}"/>
      </relcell>
      <relcell>
        <topicref href="${TROUBLESHOOTING_PATH}"/>
      </relcell>
    </relrow>
  </reltable>
</bookmap>
`;

const TROUBLESHOOTING_TOPIC = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE troubleshooting PUBLIC "-//OASIS//DTD DITA Troubleshooting//EN" "troubleshooting.dtd">
<troubleshooting id="latency_runbook" xml:lang="en-US">
  <title>Diagnosing latency alerts</title>
  <shortdesc>Work through the alert triage in order.</shortdesc>
  <troublebody>
    <condition>
      <p>PagerDuty raises a p95 latency alert for the public API.</p>
    </condition>
    <troubleSolution>
      <cause>
        <p>A saturated connection pool in the edge tier.</p>
      </cause>
      <remedy>
        <steps>
          <step>
            <cmd>Check the pool metrics for the edge tier.</cmd>
          </step>
          <step>
            <cmd>Roll the edge deployment with the raised pool size.</cmd>
          </step>
        </steps>
      </remedy>
    </troubleSolution>
  </troublebody>
</troubleshooting>
`;

const GLOSSARY_TOPIC = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE glossentry PUBLIC "-//OASIS//DTD DITA Glossary Entry//EN" "glossentry.dtd">
<glossentry id="api_latency" xml:lang="en-US">
  <glossterm>API latency</glossterm>
  <glossdef>
    <p>The time between a client request and the first response byte.</p>
  </glossdef>
  <glossBody>
    <glossPartOfSpeech value="noun"/>
    <glossStatus value="preferred"/>
    <glossSurfaceForm>API latency</glossSurfaceForm>
    <glossAlt>
      <glossAcronym>AL</glossAcronym>
    </glossAlt>
  </glossBody>
</glossentry>
`;

const CONCEPT_TOPIC = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE concept PUBLIC "-//OASIS//DTD DITA Concept//EN" "concept.dtd">
<concept id="concept_api_latency" xml:lang="en-US">
  <title>Measuring API latency</title>
  <conbody>
    <p>Reported key term: <term keyref="term_api">API latency</term>.</p>
    <p>Short form: <abbreviated-form keyref="term_api"/>.</p>
    <p audience="internal">${EXCLUDED_TEXT}</p>
    <p product="pro">${FLAGGED_TEXT}</p>
    <p>KEY-ONLY glossary short definition.</p>
  </conbody>
</concept>
`;

const DITAVAL = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE val PUBLIC "-//OASIS//DTD DITA DITAVAL//EN" "ditaval.dtd">
<val>
  <prop att="audience" val="internal" action="exclude"/>
  <prop att="product" val="pro" action="flag" color="#c026d3" backcolor="#f5d0fe"/>
</val>
`;

const FILES: FixtureFile[] = [
  { path: ROOT_MAP, content: BOOKMAP },
  { path: CONCEPT_PATH, content: CONCEPT_TOPIC },
  { path: TROUBLESHOOTING_PATH, content: TROUBLESHOOTING_TOPIC },
  { path: GLOSSARY_PATH, content: GLOSSARY_TOPIC },
  { path: DITAVAL_PATH, content: DITAVAL },
];

/**
 * `technical-slate` does not exist in the shipped matrix; `PDF_THEME_IDS`
 * (`apps/api/src/modules/publish/pdf-themes.ts`) is `tech-manual` / `enterprise-spec` /
 * `editorial-book` / `compact-guide` / `vanilla`, and `tech-manual` is the closest equivalent
 * (technical-manual typography with a slate accent). An unknown id is silently dropped by
 * `resolvePdfThemeOptions()`, so using the literal name from the task would have made this test
 * pass against the default theme and prove nothing.
 */
const PDF_THEME_ID = 'tech-manual';
const PDF_THEME_OPTIONS = {
  accent: '#0f766e',
  fontFamily: 'serif',
  fontSize: '11pt',
  headerText: 'Runtime operations handbook',
  footerText: 'Internal preview',
};

/** DITA-OT error/warning codes that mean "our XML does not match the OASIS grammar". */
const DTD_FAILURE_PATTERN = /\[DOTJ012F\]|\[DOTJ013E\]|\[DOTJ016F\]/;

function expectPublishSucceeded(job: PublishJobView, label: string): void {
  const detail = [job.error ?? '', ...jobMessages(job), ...job.diagnostics.map((d) => d.message)]
    .filter(Boolean)
    .join('\n');
  expect(job.status, `${label} status: ${detail}`).toBe('succeeded');
  expect(job.exitCode === null || job.exitCode === 0, `${label} exit code`).toBe(true);
}

async function createBookmapManual(
  server: Parameters<typeof createManual>[0],
  name = uniqueName('phase25-bookmap-publish'),
) {
  return createManual(server, {
    name,
    description: 'Phase 25 bookmap publish matrix',
    files: FILES,
    initGit: true,
  });
}

test.describe('Phase 25 · bookmap + glossary + ditaval publishing', () => {
  test.setTimeout(900_000);

  test.beforeAll(async ({ e2eServer }) => {
    const runtime = await readValidationRuntime(e2eServer);
    expect(runtime.available, 'DITA-OT must be configured (DITA_OT_HOME in .env)').toBe(true);
    expect(runtime.version ?? '').toMatch(/^4\./);
  });

  test('HTML5 with a .ditaval filter drops excluded content and keeps glossary + reltable output', async ({
    e2eServer,
  }) => {
    const manual = await createBookmapManual(e2eServer);

    const job = await publishAndWait(e2eServer, manual, {
      rootMap: ROOT_MAP,
      format: 'html5',
      ditaval: DITAVAL_PATH,
      title: 'Runtime operations handbook (customer release)',
    });
    expectPublishSucceeded(job, 'html5/ditaval');

    const log = await readPublishLog(e2eServer, manual, job.id);
    expect(log).toContain('--validate=yes');
    expect(log).toContain('--processing-mode=strict');
    expect(log).toContain('# exit code: 0');
    // No DTD mismatch survived: the bookmap, troubleshooting, glossentry and reltable all parse.
    expect(log).not.toMatch(DTD_FAILURE_PATTERN);

    // Published concept page: ditaval filtering + keyspace resolution + reltable links.
    const concept = await fetchPreviewFile(e2eServer, manual, job.id, 'concepts/api-latency.html');
    expect(concept.status).toBe(200);
    expect(concept.body).not.toContain(EXCLUDED_TEXT);
    // The excluded paragraph is gone as an element too, not merely hidden with CSS.
    expect(concept.body).not.toContain('audience="internal"');
    expect(concept.body).not.toContain('dita-ditaval-excluded');
    // Flagged content survives and keeps the DITAVAL colours.
    expect(concept.body).toContain(FLAGGED_TEXT);
    expect(concept.body).toMatch(/background-color:#f5d0fe/i);
    // `<term keyref>` + `<abbreviated-form keyref>` both resolve to the glossary entry.
    expect(concept.body).toContain('glossary/api-latency.html');
    expect(concept.body).toContain('AL');
    // `<reltable>` produced a related-links block pointing at the troubleshooting topic.
    expect(concept.body).toContain('class="related-links"');
    expect(concept.body).toContain('troubleshooting/latency-runbook.html');
    // Relative-only asset/link URLs (ZIPs must work over file://).
    expect(concept.body).not.toMatch(/(?:src|href)="\/[^/"]/);

    // Troubleshooting page rendered from the real `troubleshooting.dtd` topic.
    const troubleshooting = await fetchPreviewFile(
      e2eServer,
      manual,
      job.id,
      'troubleshooting/latency-runbook.html',
    );
    expect(troubleshooting.status).toBe(200);
    expect(troubleshooting.body).toContain('Diagnosing latency alerts');
    expect(troubleshooting.body).toContain('A saturated connection pool in the edge tier.');

    // Glossary page in the backmatter `<glossarylist>`.
    const glossary = await fetchPreviewFile(e2eServer, manual, job.id, 'glossary/api-latency.html');
    expect(glossary.status).toBe(200);
    expect(glossary.body).toContain('API latency');
    expect(glossary.body).toContain(GLOSSARY_DEFINITION_FRAGMENT);
  });

  test('PDF with the Phase 15 tech-manual theme renders a real artifact for a bookmap', async ({
    e2eServer,
  }) => {
    const manual = await createBookmapManual(e2eServer);

    const job = await publishAndWait(e2eServer, manual, {
      rootMap: ROOT_MAP,
      format: 'pdf',
      pdfThemeId: PDF_THEME_ID,
      pdfThemeOptions: PDF_THEME_OPTIONS,
      title: 'Runtime operations handbook',
    });
    expectPublishSucceeded(job, 'pdf/tech-manual');
    expect(job.pdfThemeId).toBe(PDF_THEME_ID);

    const log = await readPublishLog(e2eServer, manual, job.id);
    expect(log).toContain('--validate=yes');
    expect(log).toContain('--processing-mode=strict');
    expect(log).toContain('# exit code: 0');
    expect(log).not.toMatch(DTD_FAILURE_PATTERN);
    // The theme really went through `--customization.dir` (never `dita install`).
    expect(log).toMatch(/customization/i);
    // FOP must not have fallen back to a missing font for the CJK-capable theme base.
    expect(log).not.toMatch(/Fontconfig head is null/);

    const pdf = await downloadArtifact(e2eServer, manual, job.id);
    expect(pdf.byteLength).toBeGreaterThan(5_000);
    expect(pdf.subarray(0, 5).toString('utf8')).toBe('%PDF-');
    expect(pdf.subarray(-6).toString('utf8')).toContain('%%EOF');
    expect(job.artifactSize ?? 0).toBeGreaterThan(5_000);
  });

  test('generated Phase 25 templates strict-validate and publish without a DTD error', async ({
    e2eServer,
  }) => {
    // Everything below is produced by the *product* generators, not hand-written XML: this is the
    // regression guard for the DTD-order defects found while writing this spec (`<author>` after
    // `<bookid>`, `<publisherinformation><publisher>`, `<copyrfirst year="…">`, `bookvolume`).
    let bookmap = createMapTemplate('bookmap', {
      id: 'generated_book',
      title: 'Generated bookmap',
      subtitle: 'Template edition',
      edition: '3rd',
      lang: 'en-US',
    });
    bookmap = createReltable(bookmap, { preset: 'classic-3col', title: 'Related information' });
    bookmap = updateBookmapMetadata(bookmap, {
      author: 'Lin Wei',
      publisher: 'DITAEditor Press',
      copyrightHolder: 'DITAEditor',
      copyrightFirstYear: '2024',
      copyrightLastYear: '2026',
    });
    expect(bookmap).toContain('<organization>DITAEditor Press</organization>');
    // `<author>` is the first `<bookmeta>` child and `<bookid>` comes after it (OASIS order).
    expect(bookmap.indexOf('<author>')).toBeLessThan(bookmap.indexOf('<bookid>'));
    expect(bookmap).not.toContain('<publisher>');

    const files: FixtureFile[] = [
      { path: 'generated-book.ditamap', content: bookmap },
      {
        path: 'troubleshooting/generated-troubleshooting.dita',
        content: createTopicTemplate('troubleshooting', {
          id: 'generated_troubleshooting',
          title: 'Generated troubleshooting topic',
          lang: 'en-US',
        }),
      },
      {
        path: 'glossary/generated-glossentry.dita',
        content: createTopicTemplate('glossentry', {
          id: 'generated_glossentry',
          title: 'Generated glossary entry',
          lang: 'en-US',
        }),
      },
      { path: 'filters/generated.ditaval', content: createDitavalTemplate({ description: 'Generated' }) },
    ];

    const manual = await createManual(e2eServer, {
      name: uniqueName('phase25-generated-templates'),
      files,
      initGit: true,
    });

    // `.ditaval` is deliberately outside `VALIDATABLE_EXTENSIONS`
    // (`apps/api/src/modules/validate/strict-validator.ts` accepts `.dita`/`.ditamap`/`.bookmap`);
    // it is exercised through `ditavalPath`, which makes DITA-OT read it during the same build.
    const validation = await validateStrict(e2eServer, manual, {
      rootMapPath: 'generated-book.ditamap',
      paths: files.filter((file) => !file.path.endsWith('.ditaval')).map((file) => file.path),
      ditavalPath: 'filters/generated.ditaval',
      userId: E2E_USERS.admin,
    });
    expect(validation.available).toBe(true);
    expect(
      validation.ok,
      `strict validation failed:\n${describeDiagnostics(validation)}\n${validation.logTail}\n${JSON.stringify(validation)}`,
    ).toBe(true);
    expect(validation.diagnostics).toEqual([]);

    const job = await publishAndWait(e2eServer, manual, {
      rootMap: 'generated-book.ditamap',
      format: 'html5',
      ditaval: 'filters/generated.ditaval',
      title: 'Generated bookmap templates',
    });
    expectPublishSucceeded(job, 'html5/generated-templates');
    const log = await readPublishLog(e2eServer, manual, job.id);
    expect(log).toContain('# exit code: 0');
    expect(log).not.toMatch(DTD_FAILURE_PATTERN);
    expect(log).not.toContain('DOTX019W');

    // The bookmap root still produces the book landing page after the metadata + reltable edits.
    const mapPage = await fetchPreviewFile(e2eServer, manual, job.id, 'index.html');
    expect(mapPage.status).toBe(200);
    expect(mapPage.body).toContain('Generated bookmap');
  });
});

