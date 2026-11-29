# Release 版本号展示、发版自动同步与桌面端更新提醒方案

> 状态：✅ 已实现（v1.9.x）  
> 适用范围：`scripts/`、`packages/dita-core/`、`apps/api/`、`apps/site/`、`apps/desktop/`、`apps/web/`、`Dockerfile`、`.github/workflows/`

---

## 1. 背景与目标

1. **Web 工作台与桌面端统一展示 Release 版本号**：在 `@dita/web`（Hub、编辑器侧栏/顶栏、设置菜单、帮助中心）、`@dita/site`（顶栏、页脚、桌面下载区、JSON-LD）、`@dita/desktop`（关于面板、设置弹窗）及 `@dita/api`（`GET /health`）统一显示当前版本 `vX.Y.Z`。
2. **每次 Release 自动同步版本号**：
   - 本地提供 `pnpm release:bump <version>` / `pnpm release:check` 脚本，原子同步全部 6 个 `package.json` 与 `packages/dita-core/src/index.ts` 中的 `DITA_CORE_VERSION`。
   - GitHub Actions（`release-desktop.yml`、`deploy-site.yml`、`deploy-cloudrun.yml`）全部监听 `release: types: [published]`，自动将 Release Tag 注入构建环境，覆盖默认值，消除人工漏改。
3. **桌面端非侵入式更新提醒与一键下载**：
   - Electron 主进程检查 GitHub Releases 最新稳定版（兼容未签名安装包，无 `electron-updater` 签名依赖），含 GitHub API 403/429 重定向降级与离线静默容错。
   - 自动匹配当前 OS / Arch 安装包（macOS arm64 `.dmg`/`.zip`、Windows x64 `.exe`/`.zip`），无直链时安全回退至 Release 页面。
   - 在 Hub 横幅、编辑器紧凑提示条、顶栏按钮徽标、原生菜单「Check for Updates…」与设置弹窗「版本与更新」标签页完整闭环，支持「下载更新」「查看更新日志」「跳过此版本」与「启动自动检查开关」。

---

## 2. 跨包接口契约（单一真相源）

以下契约在 `apps/desktop/src/preload.ts`、`apps/desktop/src/main.ts`、`apps/desktop/src/updater.ts` 与 `apps/web/src/services/desktop-bridge.ts`、`apps/web/src/store/desktop-store.ts` 中必须保持严格一致：

### 2.1 类型定义

```ts
export type DesktopSettingsTab = 'storage' | 'plugins' | 'updates';

export type DesktopUpdateStatus =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'error';

export interface DesktopUpdateState {
  status: DesktopUpdateStatus;
  currentVersion: string;
  latestVersion: string | null;
  latestTag: string | null;
  releaseName: string | null;
  releaseUrl: string | null;
  downloadUrl: string | null;
  assetName: string | null;
  assetSize: number | null;
  publishedAt: string | null;
  releaseNotes: string | null;
  checkedAt: string | null;
  dismissedVersion: string | null;
  error: string | null;
}
```

### 2.2 `DesktopRuntimeStatus` 与 `DesktopPreferencesPatch` 扩展

```ts
export interface DesktopRuntimeStatus {
  appVersion: string;
  dataDir: string;
  defaultDataDir: string;
  isCustomDataDir: boolean;
  isEnvOverridden: boolean;
  ditaHome: string | null;
  notoFontDir: string | null;
  pluginGuideDismissed: boolean;
  autoCheckUpdates: boolean;
  platform: NodeJS.Platform; // apps/web 中为 string
  paths: {
    workspaceDir: string;
    importsRootDir: string;
    dbPath: string;
    publishRootDir: string;
  };
}

export interface DesktopPreferencesPatch {
  ditaHome?: string | null;
  notoFontDir?: string | null;
  pluginGuideDismissed?: boolean;
  autoCheckUpdates?: boolean;
}
```

### 2.3 `DitaDesktopBridge` 与 IPC 通道

| Bridge 方法 / 属性 | IPC 通道 | 说明 |
| :--- | :--- | :--- |
| `readonly appVersion: string` | `additionalArguments` (`--dita-app-version=<ver>`) | 沙箱安全同步读取真实 Electron 应用版本号 |
| `getUpdateState()` | `ipcRenderer.invoke('dita:get-update-state')` | 获取当前缓存的 `DesktopUpdateState` |
| `checkForUpdates()` | `ipcRenderer.invoke('dita:check-for-updates')` | 触发一次非静默更新检查并广播 |
| `dismissUpdate(version: string \| null)` | `ipcRenderer.invoke('dita:dismiss-update', version)` | 持久化或清除 `dismissedUpdateVersion` 并广播 |
| `openExternal(url: string)` | `ipcRenderer.invoke('dita:open-external', url)` | 校验 `http:` / `https:` 后由 `shell.openExternal` 打开 |
| `onUpdateStateChanged(listener)` | `ipcRenderer.on('dita:update-state', ...)` | 主进程广播更新状态变化，返回取消订阅函数 |
| `onOpenDesktopSettings(listener)` | `ipcRenderer.on('dita:open-desktop-settings', ...)` | 接收可选参数 `tab?: DesktopSettingsTab`，向后兼容无参回调 |

---

## 3. 模块实施清单

### 模块 A：版本单一来源、发版脚本、API、CI 与官网站点
- `scripts/bump-version.mjs` & 根 `package.json`（`release:bump`、`release:check`）
- `packages/dita-core/src/index.ts`（同步 `DITA_CORE_VERSION = '1.9.0'`）
- `apps/api/src/index.ts`（`resolveAppVersion()`、`CreateServerOptions.appVersion`、`GET /health` 返回 `version`）
- `Dockerfile`（`ARG APP_VERSION=` 传入 `VITE_APP_VERSION` 与 `ENV DITA_APP_VERSION`）
- `.github/workflows/release-desktop.yml`（构建 workbench 时传入 `VITE_APP_VERSION` & `RELEASE_VERSION`）
- `.github/workflows/deploy-site.yml`（新增 `release: types: [published]`、paths 补充 `package.json`、注入 `RELEASE_VERSION` 与 `VITE_APP_VERSION`）
- `.github/workflows/deploy-cloudrun.yml`（新增 `release: types: [published]`、传入 `APP_VERSION` build-arg）
- `apps/site/astro.config.ts`、`apps/site/vitest.config.ts`、`apps/site/src/env.d.ts`、`apps/site/src/lib/site.ts`（动态读取 `RELEASE_VERSION` / 根 `package.json`，移除硬编码 `v1.9.0`）
- `apps/site/src/components/Header.astro`、`Footer.astro`、`HomePage.astro`（顶栏与页脚展示版本徽章，JSON-LD 补充 `softwareVersion`）
- 测试：`apps/api/test/` 健康检查版本断言、`apps/site/test/` 版本导出验证、`scripts/bump-version.mjs --check`

### 模块 B：桌面端主进程版本暴露与 GitHub Releases 更新检查
- `apps/desktop/src/updater.ts`（纯逻辑模块：`normalizeVersion`、`parseSemver`、`compareSemver`、`selectPlatformAsset`、`checkForDesktopUpdate`，含 GitHub API 403/429 重定向降级、`DITA_UPDATE_CHECK_URL` 覆盖、`10s` 超时、忽略 draft/prerelease）
- `apps/desktop/src/settings.ts`（持久化 `dismissedUpdateVersion` 与 `autoCheckUpdates`）
- `apps/desktop/src/preload.ts`（按第 2 节契约暴露 `appVersion` 与更新 IPC）
- `apps/desktop/src/main.ts`（传入 `appVersion` 到 `createServer` 与 `additionalArguments`、配置 About 面板、菜单新增 `Check for Updates…`、注册 IPC、启动 4s 延迟静默检查 + 12h 周期检查、支持 `DITA_DISABLE_UPDATE_CHECK=1`）
- 测试：`apps/desktop/test/updater.test.ts` 与更新 `apps/desktop/test/settings-and-migration.test.ts`

### 模块 C：Web 工作台版本展示与桌面端更新提醒 UI
- `apps/web/vite.config.ts`、`apps/web/src/vite-env.d.ts`、`apps/web/src/lib/app-version.ts`
- `apps/web/src/services/desktop-bridge.ts`、`apps/web/src/store/desktop-store.ts`（同步第 2 节契约、`hasPendingDesktopUpdate`）
- `apps/web/src/desktop/DesktopUpdateBanner.tsx`（完整横幅 + `compact` 紧凑提示条）
- `apps/web/src/desktop/DesktopUpdatesTab.tsx`（设置弹窗第 3 个标签页「版本与更新」）
- `apps/web/src/desktop/DesktopSettingsDialog.tsx`（标题版本徽章、第 3 个标签页、`DesktopSettingsButton` 待更新提示点与智能跳转）
- `apps/web/src/AppShell.tsx`、`WorkbenchHubPage.tsx`、`HubHeader.tsx`、`LeftSidebar.tsx`、`WorkbenchHeader.tsx`、`SessionSettingsMenu.tsx`、`HelpCenterDialog.tsx`、`App.tsx`（全页面版本展示、统一订阅桌面端更新事件与菜单跳转、非 Hub 页面紧凑提示条与兜底弹窗挂载）
- `apps/web/src/i18n/messages/{zh-CN,en}/{desktop,common}.ts`（完整双语词条）
- 测试：更新 `apps/web/test/desktop-settings-ui.test.tsx`，新增 `apps/web/test/version-and-updates.test.tsx`

---

## 4. 验证标准

- `pnpm release:check` 退出码 `0`
- `pnpm -r build && pnpm -r typecheck && pnpm -r test` 全部通过
- `RELEASE_VERSION=v2.0.0 pnpm --filter @dita/site build` 产物中顶栏、页脚、下载区版本号与链接自动变为 `v2.0.0`
- 桌面端单元测试完整覆盖 semver 比较、平台资产筛选、API 限流重定向降级、离线容错与跳过版本持久化
- 更新 `graphify update .` 保持知识图谱最新
