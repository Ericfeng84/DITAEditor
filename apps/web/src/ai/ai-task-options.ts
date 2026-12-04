import type { MessageKey } from '../i18n/index.js';
import type { AiTaskType } from './ai-types';

/** The four authoring tasks the composer can run, with their label/hint catalogue keys. */
export const AI_TASK_OPTIONS: Array<{
  id: AiTaskType;
  labelKey: MessageKey;
  hintKey: MessageKey;
}> = [
  { id: 'ask', labelKey: 'ai.task.ask', hintKey: 'ai.task.askHint' },
  { id: 'authoring', labelKey: 'ai.task.authoring', hintKey: 'ai.task.authoringHint' },
  { id: 'optimize_tags', labelKey: 'ai.task.optimize', hintKey: 'ai.task.optimizeHint' },
  { id: 'fix_error', labelKey: 'ai.task.fix', hintKey: 'ai.task.fixHint' },
];
