/**
 * 全局 AI 设置的唯一挂载点：由 `apps/web/src/main.tsx` 渲染一次，
 * 使编辑器、手册中心、翻译中心、双语审校与术语库共享同一个弹窗实例。
 *
 * Mount point for the single global AI settings dialog. Rendered once in
 * `apps/web/src/main.tsx` next to `AppShell` and `HelpCenterHost`, so every route
 * (editor, hub, translation center, review workbench, glossary manager) opens the
 * same instance instead of mounting its own copy.
 */

import { useAiStore } from './ai-store';
import { AiSettingsDialog } from './AiSettingsDialog';

export function AiSettingsHost() {
  const open = useAiStore((state) => state.settingsOpen);
  const tab = useAiStore((state) => state.settingsTab);
  const close = useAiStore((state) => state.closeSettings);
  return <AiSettingsDialog open={open} initialTab={tab} onClose={close} />;
}
