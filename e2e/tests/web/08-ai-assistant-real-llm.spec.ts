/**
 * Stage 3 · the real LLM assistant (`Phase 6`), no mocks anywhere.
 *
 * `DEEPSEEK_*` from `.env` are loaded by `e2e/fixtures/env.ts` and the API talks to that provider for
 * real, so this file is **serial** and gets a generous timeout. Every assertion is structural —
 * stream settled, XML well-formed, prolog/DOCTYPE/comment preserved, diff non-empty, usage recorded —
 * because a model's exact wording is not a contract.
 */
import { checkXmlWellFormed } from '@dita/core';
import { expect, test } from '../../fixtures/multi-user-fixture';
import { checkoutFile } from '../../fixtures/collab';
import { readLlmTimeoutMs } from '../../fixtures/env';
import { llmSkipReason, llmTargetLabel, sendAiPromptUntilChanged } from '../../fixtures/llm';
import { createManual, readManualFile, uniqueName } from '../../fixtures/manuals';
import { E2E_USERS, type E2eServer } from '../../fixtures/server-fixture';
import { EditorPage } from '../../pages/editor.page';

/**
 * A topic written to exercise the lossless-prolog contract: XML declaration, `<!DOCTYPE>` and a
 * comment *before* the root element (reused verbatim by the full-document splice) plus a body comment
 * and inline elements the model must keep.
 */
const AI_TOPIC_PATH = 'topics/ai-rewrite.dita';
const AI_TOPIC_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE topic PUBLIC "-//OASIS//DTD DITA Topic//EN" "topic.dtd">
<!-- Stage 3 fixture: this comment lives before the root element and must survive every AI patch. -->
<topic id="ai_rewrite_topic" xml:lang="en-US">
  <title>Configuring the workspace</title>
  <shortdesc>The workspace keeps manuals, maps and topics in one folder.</shortdesc>
  <body>
    <p>Open <uicontrol>Settings</uicontrol> and pick a workspace folder.</p>
    <p>Every manual is a Git repository, so the command <codeph>git status</codeph> lists your drafts.</p>
  </body>
</topic>
`;

const AI_MAP_PATH = 'ai-rewrite.ditamap';
const AI_MAP_XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE map PUBLIC "-//OASIS//DTD DITA Map//EN" "map.dtd">
<map>
  <title>AI rewrite fixture</title>
  <topicref href="topics/ai-rewrite.dita"/>
</map>
`;

/** `GET /api/ai/config` (`AiPublicConfig`), the only shape the browser ever receives. */
interface AiPublicConfigView {
  configured: boolean;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  apiKeySource: 'db' | 'env' | 'none';
  maskedApiKey: string | null;
  temperature: number;
  maxRetries: number;
  timeoutMs: number;
  canEdit: boolean;
}

/** `GET /api/ai/usage` (`AiUsageSummary`), admin-only. */
interface AiUsageSummaryView {
  totals: { promptTokens: number; completionTokens: number; totalTokens: number; calls: number };
}

async function createAiManual(server: E2eServer) {
  return createManual(server, {
    name: uniqueName('stage3-ai'),
    description: 'Stage 3 real-LLM fixture',
    files: [
      { path: AI_MAP_PATH, content: AI_MAP_XML },
      { path: AI_TOPIC_PATH, content: AI_TOPIC_XML },
    ],
  });
}

test.describe('Phase 6 real LLM assistant', () => {
  // One provider round-trip per test (up to two attempts when the model returns no change).
  test.setTimeout(readLlmTimeoutMs() * 2);
  test.describe.configure({ mode: 'serial' });

  const skip = llmSkipReason();
  test.skip(skip !== null, skip ?? '');

  test('AiSettingsDialog shows the env-backed config and never exposes the raw key', async ({
    adminPage,
    e2eServer,
  }) => {
    const manual = await createAiManual(e2eServer);

    // The API surface the dialog reads: masked key, `env` as the source, no raw secret anywhere.
    const rawKey = process.env.DEEPSEEK_API_KEY?.trim() ?? '';
    const config = await e2eServer.api.get<AiPublicConfigView>('/api/ai/config', {
      user: E2E_USERS.admin,
      manualId: manual.id,
      branch: manual.currentBranch,
    });
    expect(config.configured, 'the .env-backed key must make the assistant configured').toBe(true);
    expect(config.apiKeySource).toBe('env');
    expect(config.hasApiKey).toBe(true);
    expect(config.maskedApiKey, 'the API must return a masked key').toBeTruthy();
    expect(JSON.stringify(config)).not.toContain(rawKey);

    const editor = new EditorPage(adminPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: AI_TOPIC_PATH });
    await editor.waitForReady();

    await adminPage.getByTestId('ai-model-pill').click();
    const dialog = adminPage.getByRole('dialog', { name: 'AI assistant settings' });
    await expect(dialog).toBeVisible();

    // Base URL + model are populated from the environment, so the dialog is not an empty form.
    await expect(dialog.locator('input').nth(0)).toHaveValue(config.baseUrl);
    await expect(dialog.locator('input').nth(1)).toHaveValue(config.model);
    // The key line renders the mask, and the password field is never pre-filled with the secret.
    await expect(dialog.locator('p.font-mono').first()).toHaveText(config.maskedApiKey ?? '');
    const keyInput = dialog.locator('input[type="password"]').first();
    await expect(keyInput).toHaveValue('');

    expect(await adminPage.content(), 'the raw API key must never reach the DOM').not.toContain(rawKey);
    expect(await dialog.innerText()).not.toContain(rawKey);
  });

  test('the panel is read-only when another writer holds the lock', async ({
    writerLinPage,
    e2eServer,
  }) => {
    const manual = await createAiManual(e2eServer);
    // Chen owns the lock; Lin may read the topic but must not be able to generate changes.
    await checkoutFile(e2eServer, manual, AI_TOPIC_PATH, E2E_USERS.writerChen);

    const editor = new EditorPage(writerLinPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: AI_TOPIC_PATH });
    await editor.waitForReady();

    const panel = writerLinPage.getByTestId('ai-assistant-panel');
    await expect(panel).toBeVisible();
    await expect(panel.getByText('Read-only: you can ask questions but not generate changes')).toBeVisible();

    // `ask` stays available (it never writes), every mutating task is blocked by the send button.
    await expect(panel.getByTestId('ai-send')).toBeEnabled();
    for (const task of ['authoring', 'optimize_tags', 'fix_error'] as const) {
      await panel.getByTestId(`ai-task-${task}`).click();
      await expect(panel.getByTestId('ai-send'), `${task} must be blocked in read-only mode`).toBeDisabled();
    }
    // Nothing was sent, so no proposal can exist.
    await expect(panel.getByTestId('ai-preview-diff')).toHaveCount(0);
  });

  test('rewrites a topic through the real provider, keeps prolog/DOCTYPE/comment and undoes in one step', async ({
    adminPage,
    e2eServer,
  }) => {
    test.info().annotations.push({ type: 'llm', description: llmTargetLabel() });
    const manual = await createAiManual(e2eServer);
    await e2eServer.api.post('/api/locks/checkout', { path: AI_TOPIC_PATH }, {
      user: E2E_USERS.admin,
      manualId: manual.id,
      branch: manual.currentBranch,
    });

    const editor = new EditorPage(adminPage);
    await editor.open(manual.id, { branch: manual.currentBranch, topic: AI_TOPIC_PATH });
    await editor.waitForReady();

    const usageBefore = await e2eServer.api.get<AiUsageSummaryView>('/api/ai/usage?days=1', {
      user: E2E_USERS.admin,
    });

    await editor.setMode('source');
    const before = await editor.readSourceXml();
    expect(before).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(before).toContain('<!DOCTYPE topic PUBLIC');
    expect(before).toContain('Stage 3 fixture: this comment lives before the root element');
    await editor.setMode('visual');

    const outcome = await sendAiPromptUntilChanged(adminPage, {
      task: 'authoring',
      scope: 'document',
      prompt:
        'Rewrite this DITA topic so the shortdesc and both body paragraphs read more clearly for a new user. Keep every element, attribute, DOCTYPE and comment exactly as it is and return the complete topic XML.',
    });
    expect(outcome.error, `the real LLM call must not fail: ${outcome.error ?? ''}`).toBeNull();
    expect(outcome.proposal, 'the stream must produce a proposal').toBe(true);
    expect(outcome.applyEnabled, 'the proposal must be applicable (well-formed and changed)').toBe(true);

    // The diff dialog must show a real change, not an echo of the input.
    const panel = adminPage.getByTestId('ai-assistant-panel');
    await panel.getByTestId('ai-preview-diff').click();
    const diffDialog = adminPage.getByRole('dialog', { name: 'Confirm the AI change' });
    await expect(diffDialog).toBeVisible();
    await expect(diffDialog.getByText('XML well-formed')).toBeVisible();
    await expect(diffDialog.getByText('DOCTYPE preserved')).toBeVisible();
    await expect(diffDialog.locator('.cm-changedLine, .cm-deletedLine').first()).toBeVisible();
    await diffDialog.getByTestId('ai-diff-apply').click();
    await expect(diffDialog).toBeHidden();

    await expect(panel.getByTestId('ai-apply-outcome')).toBeVisible();
    await expect(panel.getByTestId('ai-apply-saved')).toBeVisible();

    // Read the change from the saved draft, not from the editor buffer: switching to source mode
    // rebuilds the visual editor state, which would throw away the undo history we assert on below.
    const savedDraft = await readManualFile(e2eServer, manual, AI_TOPIC_PATH, E2E_USERS.admin);
    const after = savedDraft.content;
    expect(after, 'the applied patch must actually change the document').not.toBe(before);
    expect(after).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(after, 'the DOCTYPE must survive the patch').toContain('<!DOCTYPE topic PUBLIC');
    expect(
      after,
      'the comment before the root element must survive the patch',
    ).toContain('Stage 3 fixture: this comment lives before the root element');
    expect(after).toContain('<topic id="ai_rewrite_topic" xml:lang="en-US">');
    expect(after, 'inline elements must survive the patch').toContain('<uicontrol>Settings</uicontrol>');
    const wellFormed = checkXmlWellFormed(after);
    // never stringify the result: the ok branch carries a parsed slimdom Document (cyclic)
    expect(
      wellFormed.ok,
      `patched XML must stay well-formed: ${wellFormed.ok ? '' : wellFormed.error.message}`,
    ).toBe(true);

    // Undo is a single ProseMirror transaction, so one keystroke restores the pre-AI buffer exactly.
    // Stay in visual mode while pressing it: a mode switch recreates the editor view (and its
    // history) from the XML. Click real editable text and wait for the view to own the focus — a
    // stray click on the paper while the draft save re-renders would leave the keystroke unhandled.
    await editor.visualEditor.locator('p').first().click();
    await expect(editor.visualEditor).toBeFocused();
    await adminPage.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    await editor.setMode('source');
    await expect
      .poll(async () => editor.readSourceXml(), { timeout: 15_000 })
      .toBe(before);

    // The usage ledger is the cost side of the same call: tokens must have been recorded.
    const usageAfter = await e2eServer.api.get<AiUsageSummaryView>('/api/ai/usage?days=1', {
      user: E2E_USERS.admin,
    });
    expect(usageAfter.totals.calls).toBeGreaterThan(usageBefore.totals.calls);
    expect(usageAfter.totals.totalTokens).toBeGreaterThan(usageBefore.totals.totalTokens);
  });
});
