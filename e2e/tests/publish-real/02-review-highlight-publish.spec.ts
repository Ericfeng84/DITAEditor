/**
 * Stage 4 · Phase 24 — real DITA-OT publish with review markup.
 *
 * A manual is imported with one topic that still carries Oxygen revision PIs
 * (`<?oxy_insert_start?>`, `<?oxy_delete content="…"?>`, `<?oxy_comment_start?>`) plus one open
 * SQLite SME review thread. Nothing is mocked: DITA-OT 4.2.1 runs from `DITA_OT_HOME`, so every
 * job below has to pass `--validate=yes --processing-mode=strict` on the *rewritten* snapshot —
 * which is the whole point, because review preprocessing injects `<ph>`/`<div>` wrappers.
 *
 * Covered matrix:
 * - `clean-reject` (default): inserted text dropped, deleted text restored, no highlight classes.
 * - `clean-accept`: inserted text kept, deleted text dropped.
 * - `review-highlight` + `includeSmeComments`: both revisions and the SME note are highlighted in
 *   HTML5 (with the review stylesheet) and in a PDF that FOP actually renders.
 */
import { expect, test } from '../../fixtures/server-fixture';
import { E2E_USERS } from '../../fixtures/server-fixture';
import { createManual, uniqueName, type FixtureFile } from '../../fixtures/manuals';
import {
  downloadArtifact,
  fetchPreviewFile,
  publishAndWait,
  readPublishLog,
  type PublishJobView,
} from '../../fixtures/publish';
import { readValidationRuntime } from '../../fixtures/validate';

const ROOT_MAP = 'review-publish.ditamap';
const TOPIC_PATH = 'topics/tracked-review.dita';

/** Unique markers, so an assertion can never pass on unrelated body text. */
const INSERTED = 'INSERTED';
const DELETED = 'DELETED';

const TOPIC = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE topic PUBLIC "-//OASIS//DTD DITA Topic//EN" "topic.dtd">
<topic id="tracked_review">
  <title>Tracked review publishing</title>
  <body>
    <p id="p_review_intro">Alpha <?oxy_insert_start author="Lin" timestamp="20260101T090000+0800"?>INSERTED <?oxy_insert_end?>omega <?oxy_delete author="Lin" timestamp="20260101T090000+0800" content="DELETED "?>tail text.</p>
    <p id="p_review_note">Reviewer note <?oxy_comment_start author="Oxygen User" timestamp="20260101T090000+0800" comment="Check this claim."?>inside the sentence<?oxy_comment_end?> end.</p>
  </body>
</topic>
`;

const MAP = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE map PUBLIC "-//OASIS//DTD DITA Map//EN" "map.dtd">
<map id="review_publish">
  <title>Review publish</title>
  <topicref href="topics/tracked-review.dita"/>
</map>
`;

const FILES: FixtureFile[] = [
  { path: ROOT_MAP, content: MAP },
  { path: TOPIC_PATH, content: TOPIC },
];

const PREVIEW_PATH = 'topics/tracked-review.html';

/** `<?oxy_` markers must never reach DITA-OT: the preprocessor removes or wraps them. */
function expectCleanOfPis(html: string): void {
  expect(html).not.toContain('oxy_insert');
  expect(html).not.toContain('oxy_delete');
}

test.describe('Phase 24 · review markup publishing', () => {
  test.setTimeout(900_000);

  test.beforeAll(async ({ e2eServer }) => {
    const runtime = await readValidationRuntime(e2eServer);
    expect(runtime.available, 'DITA-OT must be configured (DITA_OT_HOME in .env)').toBe(true);
    expect(runtime.version ?? '').toMatch(/^4\./);
  });

  test('clean-reject drops insertions, restores deletions and adds no highlight markup', async ({
    e2eServer,
  }) => {
    const manual = await createReviewManual(e2eServer);
    const job = await publishAndWait(e2eServer, manual, {
      rootMap: ROOT_MAP,
      format: 'html5',
      reviewMode: 'clean-reject',
      title: 'Review clean reject',
    });
    expectPublishSucceeded(job, 'html5/clean-reject');

    const page = await fetchPreviewFile(e2eServer, manual, job.id, PREVIEW_PATH);
    expect(page.status).toBe(200);
    // Rejected insertion is gone; the rejected deletion text comes back from `content="…"`.
    expect(page.body).not.toContain(INSERTED);
    expect(page.body).toContain('DELETED');
    expect(page.body).toContain('omega');
    // No revision markers survive, and no highlight wrapper classes leak into clean output.
    expectCleanOfPis(page.body);
    expect(page.body).not.toContain('ditaeditor-oxy-');
    expect(page.body).not.toContain('ditaeditor-sme-note');

    const log = await readPublishLog(e2eServer, manual, job.id);
    expect(log).toContain('# review: clean-reject');
    expect(log).toContain('--validate=yes');
    expect(log).toContain('--processing-mode=strict');
    expect(log).toContain('# exit code: 0');
    expect(log).not.toContain('# review warning:');
  });

  test('clean-accept keeps insertions and drops deletions', async ({ e2eServer }) => {
    const manual = await createReviewManual(e2eServer);
    const job = await publishAndWait(e2eServer, manual, {
      rootMap: ROOT_MAP,
      format: 'html5',
      reviewMode: 'clean-accept',
      title: 'Review clean accept',
    });
    expectPublishSucceeded(job, 'html5/clean-accept');

    const page = await fetchPreviewFile(e2eServer, manual, job.id, PREVIEW_PATH);
    expect(page.status).toBe(200);
    expect(page.body).toContain(INSERTED);
    expect(page.body).not.toContain(DELETED);
    expectCleanOfPis(page.body);
    expect(page.body).not.toContain('ditaeditor-oxy-');

    const log = await readPublishLog(e2eServer, manual, job.id);
    expect(log).toContain('# review: clean-accept');
    expect(log).toContain('# exit code: 0');
  });

  test('review-highlight publishes revisions + SME notes to HTML5 and PDF', async ({
    e2eServer,
  }) => {
    const manual = await createReviewManual(e2eServer);

    const htmlJob = await publishAndWait(e2eServer, manual, {
      rootMap: ROOT_MAP,
      format: 'html5',
      themeId: 'vanilla',
      reviewMode: 'review-highlight',
      includeSmeComments: true,
      title: 'Review highlight',
    });
    expectPublishSucceeded(htmlJob, 'html5/review-highlight');

    const page = await fetchPreviewFile(e2eServer, manual, htmlJob.id, PREVIEW_PATH);
    expect(page.status).toBe(200);
    expect(page.body).toContain('ditaeditor-oxy-insert');
    expect(page.body).toContain('ditaeditor-oxy-delete');
    expect(page.body).toContain('ditaeditor-sme-note');
    expect(page.body).toContain(INSERTED);
    expect(page.body).toContain(DELETED);
    expect(page.body).toContain('SME');
    expectCleanOfPis(page.body);

    // The `vanilla` theme gets the review rules as a separate, relatively linked stylesheet so a
    // downloaded ZIP still renders when opened over `file://`.
    const reviewCss = await fetchPreviewFile(
      e2eServer,
      manual,
      htmlJob.id,
      '_ditaeditor/review-highlight.css',
    );
    expect(reviewCss.status).toBe(200);
    expect(reviewCss.body).toContain('ditaeditor-oxy-insert');
    expect(reviewCss.body).toContain('ditaeditor-sme-note');
    expect(page.body).toContain('review-highlight.css');
    expect(page.body).not.toMatch(/(?:src|href)="\/[^/"]/);

    const htmlLog = await readPublishLog(e2eServer, manual, htmlJob.id);
    expect(htmlLog).toContain('# review: review-highlight + sme comments');
    expect(htmlLog).toContain('--processing-mode=strict');
    expect(htmlLog).toContain('# exit code: 0');

    const pdfJob = await publishAndWait(e2eServer, manual, {
      rootMap: ROOT_MAP,
      format: 'pdf',
      pdfThemeId: 'vanilla',
      reviewMode: 'review-highlight',
      includeSmeComments: true,
      title: 'Review highlight pdf',
    });
    expectPublishSucceeded(pdfJob, 'pdf/review-highlight');

    const pdf = await downloadArtifact(e2eServer, manual, pdfJob.id);
    expect(pdf.byteLength).toBeGreaterThan(20_000);
    expect(pdf.subarray(0, 5).toString('utf8')).toBe('%PDF-');
    expect(pdf.subarray(-6).toString('utf8')).toContain('%%EOF');

    const pdfLog = await readPublishLog(e2eServer, manual, pdfJob.id);
    expect(pdfLog).toContain('# review: review-highlight + sme comments');
    expect(pdfLog).toContain('# exit code: 0');
    expect(pdfLog).not.toContain('review warning:');
  });
});

/**
 * Imports the tracked topic + map and opens one SME thread against the un-tracked paragraph, so the
 * publish preprocessor has both an `oxy_*` revision set and a database comment thread to render.
 */
async function createReviewManual(e2eServer: Parameters<typeof createManual>[0]) {
  const manual = await createManual(e2eServer, {
    name: uniqueName('phase24-publish'),
    description: 'Phase 24 review publish fixtures',
    files: FILES,
    initGit: true,
  });
  await e2eServer.api.post(
    '/api/review/threads',
    {
      filePath: TOPIC_PATH,
      anchor: {
        elementId: 'p_review_note',
        structuralPath: '/topic[0]/body[0]/p[1]',
        textQuote: 'Reviewer note',
        quoteOffset: 0,
      },
      body: 'Please re-check this claim before publishing.',
      mentionedUserIds: [E2E_USERS.writerLin],
    },
    { user: E2E_USERS.viewerZhou, manualId: manual.id, branch: manual.currentBranch },
  );
  return manual;
}

/** Assert a job really succeeded — `status` alone would hide a non-zero DITA-OT exit code. */
function expectPublishSucceeded(job: PublishJobView, label: string): void {
  expect(job.status, `${label} status: ${job.error ?? ''}\n${job.diagnostics ?? ''}`).toBe(
    'succeeded',
  );
  expect(job.exitCode === null || job.exitCode === 0, `${label} exit code`).toBe(true);
}
