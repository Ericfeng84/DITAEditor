/**
 * zh-CN is the source catalogue: `MessageKey` is derived from it, so adding a
 * string here immediately forces the matching `en` entry (compile error + parity test).
 * Placeholders use `{name}` and must be identical in both catalogues.
 *
 * Entries are grouped by domain in ./zh-CN/*.ts and re-assembled here; keep the spread
 * order stable so the catalogue reads in the same order as before the split.
 */
import { zhCNCommon } from './zh-CN/common.js';
import { zhCNEditor } from './zh-CN/editor.js';
import { zhCNStructure } from './zh-CN/structure.js';
import { zhCNCollab } from './zh-CN/collab.js';
import { zhCNAi } from './zh-CN/ai.js';
import { zhCNGuide } from './zh-CN/guide.js';
import { zhCNWorkbench } from './zh-CN/workbench.js';
import { zhCNAssignments } from './zh-CN/assignments.js';
import { zhCNIngest } from './zh-CN/ingest.js';
import { zhCNDesktop } from './zh-CN/desktop.js';
import { zhCNHelp } from './zh-CN/help.js';
import { zhCNTranslation } from './zh-CN/translation.js';
import { zhCNSearchRefactor } from './zh-CN/search-refactor.js';
import { zhCNReview } from './zh-CN/review.js';
import { zhCNSmartPaste } from './zh-CN/smart-paste.js';

export const zhCN = {
  ...zhCNCommon,
  ...zhCNEditor,
  ...zhCNStructure,
  ...zhCNCollab,
  ...zhCNAi,
  ...zhCNGuide,
  ...zhCNWorkbench,
  ...zhCNAssignments,
  ...zhCNIngest,
  ...zhCNDesktop,
  ...zhCNHelp,
  ...zhCNTranslation,
  ...zhCNSearchRefactor,
  ...zhCNReview,
  ...zhCNSmartPaste,
} as const;

export type MessageKey = keyof typeof zhCN;
export type MessageParams = Readonly<Record<string, string | number>>;
