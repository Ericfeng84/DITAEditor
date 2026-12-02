/**
 * Real-LLM helpers shared by `08` and `11`.
 *
 * Two rules keep these specs honest *and* stable:
 * 1. They never fake a provider. Without `DEEPSEEK_API_KEY` the spec is skipped with an explicit
 *    message (`llmSkipReason`) instead of quietly passing.
 * 2. They never assert verbatim model output. A prompt is "done" when the SSE stream closed and a
 *    *structurally valid* proposal arrived (well-formed XML, DOCTYPE/prolog intact, non-empty diff).
 */
import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { readLlmConfig, readLlmTimeoutMs } from './env';

/**
 * `null` when a real key is configured, otherwise the message to hand to `test.skip`.
 *
 * A fork PR without secrets must show "skipped: DEEPSEEK_API_KEY is not configured" in the report —
 * a green run that never called the provider would be a lie.
 */
export function llmSkipReason(): string | null {
  const config = readLlmConfig();
  if (config.hasApiKey) return null;
  return `DEEPSEEK_API_KEY is not configured, so this real-LLM spec was skipped (set it in .env, or run with the repo-root .env present). Model would have been "${config.model}" at ${config.baseUrl}.`;
}

/** Human-readable model target for the skip/annotation output (never the key itself). */
export function llmTargetLabel(): string {
  const config = readLlmConfig();
  return `${config.model} @ ${config.baseUrl}`;
}

export type AiPanelTask = 'ask' | 'authoring' | 'optimize_tags' | 'fix_error';
export type AiPanelScope = 'fragment' | 'document';

export interface AiPanelSendOptions {
  task: AiPanelTask;
  scope?: AiPanelScope;
  prompt: string;
  /** Defaults to `readLlmTimeoutMs()` — DeepSeek through a local proxy is fast but not instant. */
  timeoutMs?: number;
}

export interface AiPanelOutcome {
  /** A proposal card appeared (the stream finished and verification produced a patch). */
  proposal: boolean;
  /** The proposal is applicable (well-formed, changed, and the caller may write). */
  applyEnabled: boolean;
  /** Panel-level error text, when the stream or the verification failed. */
  error: string | null;
}

/**
 * Types a prompt into `AiAssistantPanel`, sends it, and waits for the SSE stream to settle.
 *
 * The panel replaces the send button with a stop button while streaming, so "finished" means either
 * the proposal card or an error box appeared — never a fixed timeout.
 */
export async function sendAiPrompt(page: Page, options: AiPanelSendOptions): Promise<AiPanelOutcome> {
  const panel = page.getByTestId('ai-assistant-panel');
  await expect(panel, 'the AI inspector tab must be open before prompting').toBeVisible();

  await panel.getByTestId(`ai-task-${options.task}`).click();
  if (options.scope !== undefined) {
    const label = options.scope === 'document' ? 'Full Topic' : 'Fragment';
    const scopeButton = panel
      .getByRole('group', { name: 'AI target scope' })
      .getByRole('button', { name: label, exact: true });
    await scopeButton.click();
    await expect(scopeButton).toHaveAttribute('aria-pressed', 'true');
  }

  const composer = panel.getByTestId('ai-composer');
  await composer.fill(options.prompt);
  await panel.getByTestId('ai-send').click();

  const applyButton = panel.getByTestId('ai-apply-button');
  const previewDiff = panel.getByTestId('ai-preview-diff');
  const errorBox = panel.locator('.text-rose-800');
  const deadline = Date.now() + (options.timeoutMs ?? readLlmTimeoutMs());

  while (Date.now() < deadline) {
    if (await previewDiff.isVisible().catch(() => false)) {
      return {
        proposal: true,
        applyEnabled: await applyButton.isEnabled().catch(() => false),
        error: null,
      };
    }
    if (await errorBox.isVisible().catch(() => false)) {
      const text = (await errorBox.innerText().catch(() => '')).trim();
      // A retry notice under a fresh attempt is not a terminal error state.
      if (!(await panel.getByTestId('ai-send').isVisible().catch(() => false))) {
        await page.waitForTimeout(500);
        continue;
      }
      return { proposal: false, applyEnabled: false, error: text || 'unknown AI error' };
    }
    await page.waitForTimeout(500);
  }
  throw new Error(
    `[e2e] the AI stream did not settle within ${options.timeoutMs ?? readLlmTimeoutMs()}ms (model: ${llmTargetLabel()})`,
  );
}

/**
 * Sends a prompt and retries once when the model returned "no actual change".
 *
 * A rewrite prompt occasionally comes back semantically identical; that is model variance, not an
 * application defect, so the spec re-asks instead of asserting on a coin flip. A verification
 * failure (malformed XML, DOCTYPE changed) is *not* retried here — that is a defect worth failing on.
 */
export async function sendAiPromptUntilChanged(
  page: Page,
  options: AiPanelSendOptions,
): Promise<AiPanelOutcome> {
  const attempts = 2;
  let last: AiPanelOutcome | null = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    last = await sendAiPrompt(page, options);
    if (last.error !== null) return last;
    if (last.applyEnabled) return last;
    // "No actual change" leaves the apply button disabled; nudge the model harder and re-ask.
    await page.waitForTimeout(1_000);
    options = {
      ...options,
      prompt: `${options.prompt}\n\nMake the wording visibly different from the original: rewrite the sentences, do not return the input unchanged.`,
    };
  }
  return last as AiPanelOutcome;
}
