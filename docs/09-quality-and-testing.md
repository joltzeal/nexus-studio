# 质量门禁与验证记录

## 2026-12-17 Raccoon `0.2.32` 公开边界审计、全量门禁与 macOS arm64 本地打包验收

- **边界审计与工程收口**：
  - 彻底解耦 `apps/desktop/src-tauri/src/core/agent/warmup.rs`：移除所有硬编码私有脚本包名、开发目录路径与业务字段，改为基于 `<space_root>/script-packs/*/raccoon.script.json` 通用清单发现 `category: "warmup"` + `driver: "cdp"` 任务并执行路径规范化遍历防护与不可变作用域保护（新增 2 项原生单元测试）。
  - 清理文档、运维 TUI（`tools/gate-issuer-tui/`）与样例/测试中的个人邮箱、本机路径与真实形态样例邮箱，统一替换为占位符；修复 `companion_bridge.rs` 未用导入、7 处 Rust Clippy `-D warnings` 告警、`extensions/raccoon-companion/` ESLint 配置与 15 处告警及 4 处测试导入扩展名。
  - 更新 `0.2.32` 全套版本清单、`.github/workflows/release.yml`（补充 `assistant-runtime/dist/worker.js` 校验与 `0.2.32` 发行说明）与 `docs/20-desktop-release-and-updates.md`。
- **实际执行检查结果（经用户明确授权执行本地编译、全量测试与 macOS arm64 DMG 打包）**：
  - 边界与隐私复查：`node scripts/check-public-boundary.mjs` 通过，私有脚本包名 / 个人邮箱 / 本机路径 / 密钥正则复扫 **0 命中**。
  - 前端静态门禁与格式：`pnpm run lint`（根 ESLint `--max-warnings 0`、`check-classes` 326 类 0 豁免、`check-errors`、`check-allowlist` 0 豁免、`check-i18n` 5,217 词条全调用全翻译、`check-contrast` 12,080 组）与 `pnpm run format:check` **全部通过**。
  - 构建、类型检查与前端单测：`pnpm run build:v2`、`pnpm -r typecheck`、`tsc -p tsconfig.tests.json`、`node packages/browser-runtime/dist/healthcheck.js` 与 `pnpm exec vitest run`（**159 文件通过、3 跳过，1,385 项测试通过**）**全部通过**。
  - Rust 门禁与原生测试：`pnpm run rust:lint`（`cargo fmt --check` + `cargo clippy --locked --all-targets -- -D warnings`）**0 警告通过**；`pnpm run rust:test` **745 通过 / 0 失败 / 5 忽略**。
  - macOS arm64 本地打包与运行时校验：`pnpm run runtime:stage` 装配 Node `24.18.0` + `@nexus/browser-runtime` + `@nexus/assistant-runtime`；Tauri Release 构建产出 `Raccoon.app`（`229.02 MiB`）与 `Raccoon_0.2.32_aarch64.dmg`（`76.93 MiB`，SHA-256 `4d01d417724abea6f9aee959650fe36d2ba5bdacdefa28b655068fb7e15d5b65`）；`pnpm run runtime:verify-packaged`、`codesign --verify --deep --strict` 与 `hdiutil verify` **全部通过**。
  - 未执行项：本地打包为 macOS arm64（ad-hoc 签名、未公证），未在本地执行 macOS x64 / Windows x64 构建或真实公证签名；三平台正式安装包与 `raccoon-v2` 自动更新清单由 `v0.2.32` 标签触发的 GitHub Actions 统一构建并发布。

## 2026-12-16 通用工作台 AI 助手（M1–M5 源码接入、浏览器网页直控与外部 MCP 挂载）

- **全链路落地范围（详见 `docs/60-workbench-ai-assistant.md`）**：
  - **公开契约与受管 Node 24 AI Worker（`packages/contracts/src/assistant.ts`、`packages/assistant-runtime/`、`scripts/stage-desktop-runtime.mjs`）**：定义供应商、设置、会话/分支消息树、审批、人工接管、附件、外部 MCP 与流式事件 Zod v4 契约；基于 Vercel AI SDK 接入 OpenAI / Anthropic / Google / OpenAI-Compatible 四类驱动与按供应商独立代理（代理失败不静默回退直连）、流式 Thinking/Text、长对话滚动摘要压缩、`16 KB` 工具输出截断；实现随包 `playwright-core` 网页直控（ARIA `[eN]` 快照、密码页内脱敏、`http://`/`https://` 导航与 loopback CDP 校验、`<untrusted_web_content>` 防注入隔离及 ShardBrowser `ShardMotion` 可选探测）与 `@modelcontextprotocol/sdk` 外部 MCP（`stdio` + Streamable HTTP / SSE 自动回退、`mcp__<slug>__<tool>` 命名空间隔离与退避重连）。
  - **Rust 控制面与跨模块共享租约（`apps/desktop/src-tauri/src/core/assistant/`、`core/browser/lease.rs`、`core/script_tasks.rs`、`lib.rs`）**：建立独立 `<space_root>/assistant.sqlite`（WAL、`0600`、8 表）与 `<space_root>/assistant-attachments/`；抽象共享 `ProfileAutomationLeaseRegistry` 并与 `ScriptTaskService` 统一 Profile 独占锁与 5 分钟空闲回收；落地 36 项工作台/插件/Sales Agent 工具与 18 项 `browser_*` 工具、L0/L1/L2 + 外部 MCP 保守审批状态机（批量子集勾选、L1 单会话放行、拒绝备注回流模型）、人工接管挂起/恢复、`assistant_mcp_*` 6 项命令及启动崩溃收敛（含僵尸工具/接管状态收敛、审计日志 90 天/2,000 条裁剪与磁盘孤儿附件清理）。
  - **前端 `desktop-v2` 浮窗、双入口与设置页（`apps/desktop-v2/src/raccoon/assistant/`、`src/features/assistant/`、三语词典）**：基于 `@assistant-ui/react` 无头原语 + ShardX UI Kit + `Streamdown` 实现右下角浮动按钮（避让 `[data-bulk-bar]`、可隐藏）、宽/窄可缩放浮窗、侧栏 Footer 低调入口、`Mod+J` / `Mod+K` 快捷键、时间线 `ToolCallCard` / `ApprovalCard` / `TakeoverCard`、`RichComposer`（上下文芯片、`@` 实体提及、`/` 内置与自定义快捷指令、多模态图片粘贴/拖拽）与「设置 → AI 助手」供应商/角色/策略/自定义指令/外部 MCP 管理页，并显式隔离网页预览态。
- **实际执行检查结果（按本地约束，仅执行单测、无产物 TS、静态门禁、ESLint 与格式检查）**：
  - Vitest `workspace-node`：`packages/contracts/src/assistant.test.ts`、`packages/assistant-runtime/src/`（含 `providers`、`compactor`、`agent-loop`、`browser/tools`、`mcp/manager`、`worker`）与 `scripts/lib/packaged-runtime.test.mjs` **8/8 文件（26/26 项）通过**。
  - Vitest `desktop-v2-jsdom`：`apps/desktop-v2/src/raccoon/assistant/store.test.ts` 与 `apps/desktop-v2/src/features/assistant/{AssistantHost,AssistantPanel,AssistantSettingsTab,ApprovalCard,RichComposer,TakeoverCard,McpSettingsSection}.test.tsx` **8/8 文件（21/21 项）通过**。
  - 无产物 TypeScript 检查：`packages/contracts`、`packages/assistant-runtime` 与 `apps/desktop-v2`（`--customConditions development`）**全部 0 错误**。
  - 静态边界与设计门禁：`check-public-boundary.mjs`、`check-classes.mjs`（`326` 类，0 豁免）、`check-contrast.mjs`（`12,080` 组）、`check-i18n.mjs`（`5,212` 词条全调用全翻译）、`check-errors.mjs`、`check-allowlist.mjs`（0 原始控件 / 0 `title=`）**全部通过**。
  - ESLint、Prettier 与 Rust 格式：根 `eslint --max-warnings 0`、`apps/desktop-v2` `eslint --max-warnings 0`、`prettier --check` 与 `cargo fmt --check` **全部通过**。
  - 未执行项：按仓库本地约束（`AGENTS.md`），本次未执行 Rust 编译 / `cargo test` / Clippy、`pnpm build` 或桌面端打包，亦未执行真实 LLM API、真实 Chromium Profile CDP 网页操控、真实外部 MCP Server 及 macOS / Windows 双平台实机联调，以上留交 CI 与桌面实机验收。

## 2026-12-13 全 Workspace 代理出口 IP（GeoIP）与 SOCKS5 远端 DNS 根治修复

- **跨 Workspace 根因定位与统一加固**：
  - **共享 `packages/shardx-sdk`（`geo.rs`、`browser.rs`、`runtime.rs`、`lib.rs`）**：为 `geo_check_one` 补齐 `User-Agent: Raccoon/0.2` 与 `Accept: application/json` 请求头、64 KiB 有界响应读取及环回/未指定出口 IP 拒绝；将内置并发备源从 3 个扩展为 5 个 HTTP+HTTPS 源（`ip-api.com` / `ipapi.co` / `ipwho.is` / `get.geojs.io` / `api.ip.sb`）；前序源提前失败时立即递补下一个备源并支持 150 ms 轮询取消；新增 `geo_check_via_with_requirements` 区分 `require_timezone`（手动固定时区或自定义纯 IP 接口不再被误拒，自动时区模式跳过缺时区响应继续等待完整备源），并在 `summarize_reqwest_error` 中剥离代理凭据、对明确鉴权失败（HTTP 407 / SOCKS5 auth）快速失败；`runtime.rs::set_download_proxy` 同步将 `socks5://` 归一化为 `socks5h://`。
  - **AliasMode（Chromium / Firefox）与 Camoufox（新增 `core/browser/proxy_geo.rs`，更新 `providers/{aliasmode,aliasmode_identity,aliasmode_proxy,camoufox,camoufox_identity,shardbrowser}.rs` 与 `window_service.rs`）**：移除 `aliasmode.rs` / `camoufox.rs` 各自手写的单次串行 `reqwest::Proxy::all(raw)` GeoIP 实现（彻底根治 `socks5://` 触发本机 DNS 解析而非 `socks5h://` 远端解析、缺少 `User-Agent`、无重试、忽略全局 `geo_custom_url`、不支持取消及吞掉真实错误原因的问题）；统一接入 `proxy_geo::{resolve_proxy_geo, verify_upstream_tcp}`（支持 IPv6 方括号剥离与默认 HTTP/HTTPS 端口，不泄露凭据且按鉴权失败 / 代理不可达 / 超时 / 缺时区 / 在线服务不可用给出明确错误）；为 `AliasModeProvider`、`CamoufoxProvider` 与 `CloakBrowserProvider` 注入 `with_database`，统一所有受管 Workspace 手动时区覆盖优先级与 `AliasMode` Chromium `webrtcIp: "auto"` 出口探测；修复 `aliasmode_proxy.rs` 默认端口与 IPv6 目标地址解析。
  - **CloakBrowser（`providers/cloakbrowser.rs`、`packages/browser-runtime/src/online-proxy-geo.{ts,test.ts}`）**：启动 Runner 时透传全局 `workbench_settings.geo_custom_url` 为 `NEXUS_GEO_CUSTOM_URL`（未配置时清理旧环境变量）；扩展 `online-proxy-geo.ts` 支持自定义 GeoIP 地址、`data` 嵌套结构、纯文本 IP、`ip-api.com` / `get.geojs.io` / `ipapi.co` 备源、8 s 默认超时及对 407 / `ECONNREFUSED` 等明确代理错误快速失败。
  - **BitBrowser / AdsPower 与代理库（`core/browser/local_api.rs`、`core/browser/proxy_library.rs`）**：`local_api::parse_proxy` 与 `proxy_library::parse_line` 放行 `socks5h://` 并归一化协议为厂商 API 期望的 `socks5`，修复代理插件返回 `socks5h://` 时阻断 BitBrowser / AdsPower / 批量导入的问题。
- **实际执行检查结果（按本地约束，仅执行格式、无产物 TS、ESLint 与 Vitest）**：
  - Rust 格式检查：`rustfmt --edition 2024 --check`（全部 12 个改动 `apps/desktop/src-tauri` 文件）与 `rustfmt --edition 2021 --check`（全部 4 个改动 `packages/shardx-sdk` 文件）**全部通过**。
  - 无产物 TypeScript 检查：`pnpm --dir packages/browser-runtime exec tsc --noEmit` **0 错误**。
  - ESLint：`eslint --max-warnings 0 packages/browser-runtime/src/online-proxy-geo.{ts,test.ts}` **0 错误 0 警告**。
  - Vitest：`packages/browser-runtime/src/{online-proxy-geo.test.ts,browser-proxy.test.ts,online-proxy-geo.integration.test.ts}` **3/3 文件（23/23 项）通过**；`git diff --check` 通过。
  - 未执行项：按仓库本地约束（`AGENTS.md`），本次未执行 Rust 编译 / `cargo test` / Clippy、应用构建或 DMG 打包，亦未在真实代理节点上执行双平台实机启停联调。

## 2026-12-04 AliasMode（Chromium + Firefox）双引擎完整接入与按需跨系统字体包

- **共享契约、Rust 双引擎核心、按需字体包与命令接通**：
  - `packages/contracts/src/browser.ts` 与 `apps/desktop/src-tauri/src/core/window_store.rs` 新增 `AliasModeFingerprintSchema` / `AliasModeFingerprintConfig`（`settings.aliasmode`）与 6 个官方硬件 GPU 锚点枚举，按 `aliasEngine` 严格隔离 Chromium 与 Firefox 专属字段及 `extraLaunchArgs`，并阻止 `nativeFingerprint` 与其他伪装项冲突。
  - 升级 `apps/desktop/src-tauri/src/core/aliasmode_kernels.rs`（新增 `macos-x64` / `mac.x86_64`、数字/SemVer 版本排序、`SHA256SUMS` + `asset.digest` 双重校验、`(len, mtime)` 摘要缓存、后台/前台队列、`aliasmode_kernel_ensure` / `aliasmode_kernel_cancel`，并修复旧命令 `State<'_, FirefoxKernelService>` 类型不匹配隐患）；新增 `apps/desktop/src-tauri/src/core/aliasmode_fonts.rs` 管理固定版本 `aliasmode-fonts-{windows,macos,linux}-1.zip` 的按需下载、SHA-256 与文件数校验及取消/删除命令。
  - 新增 `apps/desktop/src-tauri/src/core/browser/providers/aliasmode_identity.rs` 并重写 `providers/aliasmode.rs`：落地双引擎 `frozen-identity.json` 确定性冻结、Chromium Apostate v159 启动参数/按需 CDP/无头模式与 `showWindow`/`copyCdp`、Firefox `properties.json`（含 `engine/159-port` 内置回退）校验、按需跨系统字体包加载及内容进程沙箱白名单、`socks5h` 认证代理中继与多源 GeoIP 探测；Firefox `automation_session` 与 `start_profile_headless` 显式返回 `unsupported` 占位；`connection_store.rs` 将内置连接显示名统一为 `AliasMode`；`launch_args.rs` / `launch-args.ts` 禁止用户覆盖 `--aliasmode-` 前缀。
- **前端 `desktop-v2` 实验室、顶部显眼引擎单选创建表单、详情/批量与三语文案**：
  - 重构 `apps/desktop-v2/src/raccoon/AliasModeLab.tsx` 并接入 `KernelAutoUpdater`（`aliasmode:chromium` / `aliasmode:firefox`，未安装引擎不强制后台拉取），Firefox 页签新增「Firefox 跨系统字体包」管理区；更新 `api.ts`、`controller.ts` 与 `Settings.tsx`。
  - 新增 `apps/desktop-v2/src/raccoon/aliasmode-form-adapter.ts` 与 `apps/desktop-v2/src/features/profile-form/ui/AliasModeTabs.tsx`：在 `ProfileFormDialog.tsx` 最顶部新增基于 ShardX UI Kit `<Radio>` 的双引擎单选卡片（默认 `Chrome (Chromium)`，编辑态只读锁定），支持未装内核时选择「最新稳定版」并在保存时前台自动准备；同步补齐 `ProfileDetails.tsx`、`profile-adapter.ts`（直连确认）、`command-policy.ts`（Chromium 放行无头/CDP/显示窗口，Firefox 明确禁用提示）、`profile-batch/` 批量创建及 `en` / `zh` / `ru` 三语词典（共 `4,853` 词条）。
- **实际执行检查结果（经用户明确授权执行本地编译、Rust 测试/Clippy 与 macOS arm64 DMG 打包）**：
  - 全量静态门禁：`node scripts/check-public-boundary.mjs`、`pnpm run lint`（全仓 `eslint --max-warnings 0` 0 错误 0 警告、`check-classes` 312 类 0 豁免、`check-errors`、`check-allowlist` 0 豁免、`check-i18n` **4,853 keys, all called, all translated**、`check-contrast` 2,416 组）与 `git diff --check` **全部通过**。
  - 前端与工作区构建：`pnpm run build:v2`（`build:packages` + `build:ui-kit` + `tsc` + `vite build`）**全部通过**；同步修复 `copy-profile-proxy-url.vitest.ts` 缺失的 `mobile` 字段。
  - 单元测试：`apps/desktop-v2` `pnpm run test:unit` **370/370 通过**；Vitest（`packages/contracts/src/browser.test.ts`、`aliasmode-form-adapter.vitest.ts`、`cloak-form-adapter.vitest.ts`、`copy-profile-proxy-url.vitest.ts`、`EmailPage.test.tsx`）**全部通过**。
  - Rust 编译、测试与 Lint：`pnpm run rust:test` **711/711 通过**（含新增 9 项 AliasMode 内核/字体包/身份单测）；`pnpm run rust:lint`（`cargo fmt --check` + `cargo clippy --locked --all-targets -- -D warnings`）**0 警告通过**。
  - macOS arm64 本地打包与校验：`pnpm run runtime:stage` 装配受管 Node `24.18.0` 与 `@nexus/browser-runtime`，以 `tauri.v2.conf.json` + `tauri.release.v2.conf.json` + `tauri.release.macos.conf.json`（本地关闭 updater 签名产物生成）打包产出 `apps/desktop/src-tauri/target/release/bundle/macos/Raccoon.app`（`182.94 MiB`）与 `dmg/Raccoon_0.2.26_aarch64.dmg`（`64.50 MiB`，SHA-256 `e71d23bf836ded817903051c52df2d0459756f35f87da297da2b46f035cd5995`）；`pnpm run runtime:verify-packaged`、`codesign --verify --deep --strict` 与 `hdiutil verify` **全部通过**。
  - 未执行项：本次本地打包仅覆盖 macOS arm64（ad-hoc 签名、未公证），未在本地验证 macOS x64 / Windows x64 构建、官方 GitHub AliasMode 内核与跨系统字体包真实下载、真实代理出口流量隔离与实机启停；三平台正式安装包与 `raccoon-v2` 更新清单由 `v0.2.26` 标签触发的 GitHub Actions 统一构建和发布。

## 2026-11-29 全 Workspace 侧边栏拖拽归档、三选一删除撤销、表格行内重命名与通用交互对齐

- **全部 5 类 Workspace（`BitBrowser` / `AdsPower` / `ShardBrowser` / `CloakBrowser` / `AliasMode`）通用交互补齐**：
  - **侧边栏拖拽归档与全量交互对齐（`apps/desktop-v2/src/raccoon-preview/sidebar.tsx`、`widgets/Sidebar/prefs.ts`、`raccoon/Application.tsx`）**：为所有 Folder 项及 `All Profiles`（`__all__`）接入 `useDropTarget` + `readDragIds`（展开态与 56px 折叠 Rail 态均可单行或多选拖拽入夹、拖回「全部配置」移出文件夹，且不引入 `widgets/Sidebar/Sidebar.tsx` 死模块）；补齐按 `connectionId` 隔离持久化的 `useSidebarPrefs`（含 `plugins` / `pinned` / `folders` / `views` 折叠态、`foldersOpen` 与 `rail`）及 `< 1280px` 窄窗打开 Peek 自动收起侧边栏（`byPeek` / `overPeek`）；补齐 Folder 超 8 项折叠展开（`Show N more` / `Show fewer`）、Rail 默认文件夹色点（`defaultFolderColor`）、注册表驱动 Folder 右键/键盘菜单、`useAllViews` + `useViewCounts` 自定义视图计数徽章与右键菜单、`leaveList` 未保存视图筛选守卫、`All Profiles` 实时 `运行中/总数` 滚动计数徽章、扩展更新数徽章、支持外部点击/`Esc`/键盘导航的 Workspace 切换菜单及 `useRovingFocus` 方向键游走焦点。
  - **移动文件夹提示、幂等检测与 `Mod+Z` 撤销（`raccoon/profile-adapter.ts`、`features/manage-profiles/ui/FolderCellMenu.tsx`）**：`setProfileFolder`、`moveMany` 与 `restoreFolders` 统一支持同目录幂等提示（`alreadyInFolder` / `notInAnyFolder`）与 `toast.undo`（一键恢复原所属文件夹及可见选中态），消除原生环境下 `FolderCellMenu` 重复 Toast。
  - **非空 Folder 三选一删除确认 + 整包撤销（`raccoon/profile-adapter.ts`、`raccoon/trash-adapter.ts`）**：删除含配置的 Folder 时提供 `取消` / `仅删除文件夹（保留配置至全部配置）` / `将配置一并移入回收站` 三选一确认，选择连同移入回收站时支持一键撤销重建原颜色/图标 Folder 并将配置从回收站还原归位。
  - **全 Workspace 表格行内原地重命名、批量启停进度与按能力控制单元格入口（`command-policy.ts`、`profile-actions.ts`、`ProfileRow.tsx`）**：放行未加密锁定的 Profile 执行 `profile.rename` 时直接进入表格 `<InlineText />` 行内改名（仅加密锁定环境跳转解锁弹窗，且同步 `ShardBrowser` 内部配置名称）；多选启停接入 `toast.progress` 进度与失败后一键 `Select failed`；批量分配代理补齐完成提示；克隆补齐 `createBlockReason` 门禁、多语言命名、`arrived` 入场动画与 `Show in list` 定位；`ProfileRow.tsx` 在全部 5 类 Workspace 保持 `Folder` / `Tags` 单元格常驻可编辑，并按各 Provider 更新能力及运行态精准门控 `Proxy` / `Notes` 行内编辑与运行态窗口聚焦。
  - **公开包 Lint 与格式清理**：将 `packages/browser-runtime/src/{profile-runtime.ts,runtime-window.ts}` 控制字符正则改为显式字符码判断以通过全仓 `no-control-regex` 门禁，并对 `apps/desktop/src-tauri` 执行 `cargo fmt`。
- **实际执行检查结果（低并发串行、无 `dist/` 状态）**：
  - 全量静态门禁（`pnpm run lint`）：`eslint --max-warnings 0` **0 错误 0 警告**；`check-classes.mjs`（`305` 类，0 豁免）、`check-errors.mjs`、`check-allowlist.mjs`（0 豁免）、`check-i18n.mjs`（**`i18n OK — 4364 keys, all called, all translated`**）、`check-contrast.mjs`（`2,416` 组）全部通过。
  - 无产物 TypeScript 检查：`@raccoon/desktop-v2`、`ui-kit/tsconfig.app.json`、根 `tsconfig.tests.json` 与 `@nexus/browser-runtime` **全部 0 错误**。
  - 单测：`run-desktop-v2-node-tests.mjs` **354/354 通过**（含 `main.strip.test.ts` 生产图谱零死模块断言）；Vitest `desktop-v2-node` + `desktop-v2-jsdom` **69/69 文件（462/462 项）通过**（含 `acceptance-chain.vitest.ts` 新增跨 `BitBrowser` / `AdsPower` / `ShardBrowser` 拖拽移动、撤销、行内改名、克隆与侧边栏偏好隔离回归测试）。
  - 格式与边界：`apps/desktop/src-tauri` 与 `packages/shardx-sdk` 的 `cargo fmt --check`、`pnpm run format:check`、`check-public-boundary.mjs` 与 `git diff --check` 全部通过。
  - 未执行项：按仓库本地约束，未执行应用构建/打包、Cargo 编译/测试/Clippy、Windows 宿主验证与真实浏览器实机联调。

## 2026-11-29 ShardBrowser 官方 v2.1.6 核心/反检测同步与三项工作台特性对齐

- **P0-1 / P0-2 / P1 官方 `ProxyShard/ShardBrowser`（至 `v2.1.6`）核心与反检测修复同步**：
  - **P0-1（`12b704364e` macOS Cookie `v11` 只读解密）**：`apps/desktop/src-tauri/src/core/shardbrowser_profiles.rs` 补齐 `v11_key()`（macOS `PBKDF2_HMAC_SHA1(b"mock_password", b"pepper", 1003)`、Linux 复用 `v10_key()`、Windows 返回 `None`），`decrypt` 与 `export_profile_cookies` 兼容解密 Core `158 b1` 写入的 `v11` Cookie，导入写出保持 `v10`。
  - **P0-2（`b07f818f66` `shardx-sdk` 与前端反检测/移动端修复）**：`packages/shardx-sdk/src/{runtime.rs,profile.rs,randomize.rs,screen.rs,browser.rs,lib.rs}`（保留 Raccoon Widevine 扩展）与 `apps/desktop/src-tauri/src/core/shardbrowser_fingerprints.rs` 同步各桌面 OS 独立 `desktop_chromium_versions` / `claimed_chromium_version`、退役指纹 `"linux-unknown-amdcedardr" -> "linux-navi21"` 自动映射与过滤、桌面最低 4 核（`adopt_desktop_min_cores` / `x86_cores_for`）、MacBook/Air15 电池与屏幕参数校准、Linux GLX/Vulkan WebGL 与扩展同步、Android ANGLE WebGL 与 `ANDROID_MAJORS = 10..=17` `platform_version` 守卫及移动端屏幕策略保护；前端新增 `apps/desktop-v2/src/entities/profile/lib/phone.{ts,test.ts}` 并同步 `useProfile.tsx`、`useFingerprintPick.tsx`、`useProfileForm.ts` 与 `profile-actions.ts`。
  - **P1（`35e26aab34` `client_rects` 反检测告警）**：`apps/desktop-v2/src/shared/ui/Pair.tsx` 支持 `note` / `warn` 告警行，`NoiseFields.tsx` 为 `client_rects` 噪声展示反检测风险提示。
- **三项 ShardBrowser / 全局代理工作台特性对齐**：
  - **全局代理 Peek `Change IP` 与 SOCKS5 UDP 徽章（`#162`）**：`proxy_library.rs` 新增 `browser_proxy_change_ip` 命令（扩展 `ChangeIpResult.city` 并在换 IP 探测后写回快照且保留原 SOCKS5 UDP 测速记录）并注册至 `lib.rs`；`@nexus/contracts` 新增 `BrowserProxyChangeIpResultSchema`；前端接入 `entities/proxy/lib/rotation.ts`、`EditProxyDialog.tsx` 换 IP 链接格式校验及 `ProxyPeek.tsx` `<ChangeIp />` 按钮与原生 SOCKS5 UDP 状态徽章。
  - **Profile“另存为模板”（`#145`）**：新增 `apps/desktop-v2/src/raccoon/SaveTemplateDialog.tsx` 并挂载于 `Application.tsx`，打通行菜单、Peek 菜单、命令面板（`profile.saveAsTemplate`，仅 `ShardBrowser` Workspace 显示，放行 `stopped | running` 非加密 Profile）及 `ProfileFormDialog.tsx` 顶栏入口，支持指纹来源二选一（基于指定指纹库 ID 或按操作系统随机抽取）与重名拦截；`profile-form-adapter.ts` 支持 `sourceOs` 默认模板与切换模板时的指纹重抽及硬件/平台版本富化；`ProfileTemplates.tsx` 支持行内重命名与双向默认开关。
  - **自定义代理探测端点（`#157`）**：`packages/shardx-sdk`、`workbench_settings.rs`、`proxy_library.rs`、`providers/shardbrowser.rs` 与前端 `Settings.tsx` / `SettingsSections.tsx`（`NativeProxyProbes`）/ `probe-endpoints.ts` 接入 `geoCustomUrl`（自定义地理位置探测 URL，优先于内置备用源）与 `stunServer`（自定义 SOCKS5 UDP STUN 服务器）读写及双向格式门禁。
- **实际执行检查结果（全程低并发串行、无 `dist/` 状态）**：
  - 全量静态门禁（`pnpm run lint`）：`eslint --max-warnings 0` **0 错误 0 警告**；`check-classes.mjs`（`305` 类，0 豁免）、`check-errors.mjs`、`check-allowlist.mjs`（0 豁免）、`check-i18n.mjs`（**`i18n OK — 4366 keys, all called, all translated`**）、`check-contrast.mjs`（`2,416` 组）全部通过。
  - 无产物 TypeScript 检查：`@raccoon/desktop-v2`、`ui-kit/tsconfig.app.json`、根 `tsconfig.tests.json` 与 `@nexus/contracts` **全部 0 错误**。
  - 单测：`run-desktop-v2-node-tests.mjs` **354/354 通过**（含新增 `phone.test.ts` 与探测端点/换 IP Schema 校验）；Vitest `desktop-v2-node` + `desktop-v2-jsdom` **69/69 文件（461/461 项）通过**（含 `acceptance-chain.vitest.ts` 新增 `profile.saveAsTemplate` 门禁与 `proxyChangeIp` 用例）；`test:scripts` **80/80 通过**。
  - 格式与边界：`apps/desktop/src-tauri` 与 `packages/shardx-sdk` 的 `cargo fmt --check`、`check-public-boundary.mjs` 与 `git diff --check` 全部通过。
  - 未执行项：按仓库本地约束，未执行应用构建/打包、Cargo 编译/测试/Clippy、Windows 宿主验证、签名及真实代理/内核实机联调。

## 2026-11-29 ShardBrowser 运行态 Profile 编辑放行、密码保护环境重密封保护与官方仓库差异核查

- **修复 `ShardBrowser` Workspace 浏览器启动后无法编辑 Profile 的全链路阻断**：
  - 前端层：更新 `apps/desktop-v2/src/raccoon/command-policy.ts`、`controller.ts`、`profile-actions.ts`、`profile-form-adapter.ts`、`features/profile-form/model/useProfileForm.ts` 与 `pages/plugins/proxy-pool/AssignDialog.tsx`，对齐官方 `ProxyShard/ShardBrowser` 行为——在 `ShardBrowser` Workspace 下允许对 `running` 态 Profile 执行编辑弹窗（`profile.edit`）、行内重命名（`profile.rename`）、代理修改/分配（`profile.proxy`）、克隆（`profile.clone`）与重新生成指纹（`profile.regenerate`），同时继续对 `trash`、`importCookies` 及密码增改删保持 `stopped` 门禁（表单内若为运行中环境选择了 Cookie 文件则按官方语义提示先关闭浏览器而不回滚其他已保存修改）。
  - 后端与密码密封层：更新 `apps/desktop/src-tauri/src/core/window_service.rs`（`update_window_held`、`seal_profile`、`reconcile_operation`）、`core/browser/providers/shardbrowser.rs`（`update_profile`）与 `core/shardbrowser_fingerprints.rs`（`shardbrowser_profile_config`）——对 `ShardBrowser` 允许 `Stopped | Running` 态持久化更新（当前运行实例保持不可变启动快照，新配置下次启动生效；`Starting` / `Stopping` / `Unknown` 及外部 Provider 运行态仍阻断）；修复密码保护 Profile 运行中关闭编辑弹窗误触发 `seal_profile` 报错及 `shardbrowser_profile_config` 未读取已解锁配置覆盖层两处隐患。
  - 回归用例：在 `controller.test.ts`、`acceptance-chain.vitest.ts` 与 `window_service_tests.rs` 补充运行态普通/密码保护 `ShardBrowser` Profile 编辑、重命名、停窗重密封及外部 Provider 运行态拒绝回归测试。
- **实际执行检查结果（低并发串行、无 `dist/` 状态）**：
  - 无产物 TypeScript 检查：`pnpm --filter @raccoon/desktop-v2 run typecheck`、`tsconfig.tests.json` **0 错误**。
  - 全量静态门禁（`pnpm run lint`）：`eslint --max-warnings 0` **0 错误 0 警告**；`check-classes.mjs`（`305` 类，0 豁免）、`check-errors.mjs`、`check-allowlist.mjs`（0 豁免）、`check-i18n.mjs`（**`i18n OK — 4340 keys, all called, all translated`**）、`check-contrast.mjs`（`2,416` 组）全部通过。
  - 单测：`run-desktop-v2-node-tests.mjs` **349/349 通过**；`acceptance-chain.vitest.ts` **3/3 通过**；`AttachProfileDialog.test.tsx` 与 `ProfileCopyDialog.test.tsx` **4/4 通过**。
  - 格式与边界：`apps/desktop/src-tauri` 的 `cargo fmt --check`、`check-public-boundary.mjs` 与 `git diff --check` 通过。
  - 未执行项：按仓库本地约束，未执行应用构建/打包、Cargo 编译/测试/Clippy、Windows 宿主验证及真实内核/外部厂商实机操作。

## 2026-11-29 全仓可达链路审查、ShardBrowser 扩展停窗更新修复、上游侧边栏剥离与三语门禁加固

- **原生 `ShardBrowser` 扩展“停止占用环境并更新”IPC 断点与落盘修复**：
  - 修复 `apps/desktop-v2/src/features/manage-extensions/lib/stopAndUpdate.ts` 在原生 Raccoon 环境下两处缺陷：（1）`waiting_on` 中未被当前快照跟踪的 Profile 回退调用上游未注册命令 `process_kill`（被 `shared/api/invoke.ts` 拦截报错）；（2）停止窗口后未调用 `useExtensionUpdates.getState().update(e)`（`shardbrowser_extension_update`），导致已下载扩展更新包停留在暂存态而未写盘生效。
  - 现对已知 Profile 走 `profiles.stopMany(known)`（兼容密码保护环境重密封提示），对未跟踪 ID 走 `nativeApi.call("browser_window_stop", { id })` 并刷新当前 Workspace，全部占用窗口停止后显式触发 `update(e)`（若仍有未关闭窗口则调用 `load()` 刷新剩余占用列表）；新增 `stopAndUpdate.vitest.ts` 并接入 `desktop-v2-jsdom`。
- **剥离 1,565 行上游死代码 `widgets/Sidebar/Sidebar.tsx` 并修复非插件导航 `activePluginId` 残留**：
  - 将 `PinnedGroup` 与 `SidebarGroup` 独立拆出至 `apps/desktop-v2/src/widgets/Sidebar/PinnedGroup.tsx`，使生产壳层侧边栏（`src/raccoon-preview/sidebar.tsx`）不再传递引入 `widgets/Sidebar/Sidebar.tsx`、`launcher_update_check`、`api_info`（`ApiStatus`）、`JoinTeamHost` 与 `CreateTeamHost`；升级 `apps/desktop-v2/src/main.strip.test.ts` 递归解析 `@/` 与 `@proxyshard/shardx-ui-kit` 别名（遍历 400+ 生产模块）并断言上述死模块与未注册 IPC 零可达。
  - 修复 `apps/desktop-v2/src/raccoon/Application.tsx` 中 `useNav.subscribe`：当通过快捷键（`G + 键`）、命令面板或侧边栏置顶 Profile 从 `plugins` 切往其他一级模块时，同步执行 `cancelDetailNavigation()` 与 `usePluginCatalog.setState({ activeId: null })`，消除返回或高亮状态残留。
- **Rust 静态契约交叉复核、全适配器三语收口与 `check-i18n.mjs` 门禁加固**：
  - 静态交叉复核 `apps/desktop/src-tauri/src/lib.rs` 全部 227 个注册命令、`connection_store.rs` JSON 字符串 `provider` 列与 `profile_templates.rs` 查询、`shardx-sdk`（`LaunchOptions.env`、`probe_udp_detailed`、`host_can_send_stun_udp`）、`shardbrowser_obs_camera.rs` 条件编译、`build.rs` 含空格路径参数、`profile_copy.rs` 与 `workbench_trash.rs`，无未注册可达 IPC 或字段/可见性失配。
  - 将 `profile-adapter.ts`（`confirmNativeDirect` 弹窗、插件代理标签、缺失 Profile/Folder 错误）、全部 4 套表单适配器（`bit-form-adapter.ts`、`cloak-form-adapter.ts`、`other-provider-form-adapter.ts`、`profile-form-adapter.ts`）及 `raccoon-preview/sidebar.tsx` 中剩余硬编码文案接入 `en` / `zh` / `ru` 三语词典（增至 `4,340` 个词条且 0 术语违规）；加固 `check-i18n.mjs` 纳入生产使用的 `src/raccoon-preview/sidebar.tsx` 并新增三元表达式 `toast.*(cond ? 'a' : 'b')` 硬编码扫描；移除 `apps/desktop-v2/tsconfig.json` 已弃用的 `"baseUrl": "."`。
- **实际执行检查结果（全程低并发串行、无 `dist/` 状态）**：
  - 全量静态门禁（`pnpm run lint`）：`eslint --max-warnings 0` **0 错误 0 警告**；`check-classes.mjs`（`305` 个 Token 类编译通过，0 豁免）、`check-errors.mjs`、`check-allowlist.mjs`（0 豁免）、`check-i18n.mjs`（**`i18n OK — 4340 keys, all called, all translated`**）、`check-contrast.mjs`（`2,416` 组对比度）全部通过。
  - 无产物 TypeScript 检查：`pnpm --filter @raccoon/desktop-v2 run typecheck`、`apps/desktop-v2/ui-kit/tsconfig.app.json` 与 `tsconfig.tests.json` **全部 0 错误**。
  - 单测：`desktop-v2-node` **49/49 文件（360/360 项）通过**；`desktop-v2-jsdom` **20/20 文件（101/101 项，含新增 `stopAndUpdate.vitest.ts`）通过**；`run-desktop-v2-node-tests.mjs` **348/348 通过（含全图谱 `main.strip.test.ts`）**；`test:scripts` **80/80 通过**。
  - 格式与边界：`apps/desktop/src-tauri` 与 `packages/shardx-sdk` 的 `cargo fmt --check` 通过；`check-public-boundary.mjs` 与 `git diff --check` 通过。
  - 未执行项：按仓库本地约束，未执行应用构建/打包、Cargo 编译/测试/Clippy、Windows 宿主验证及外部厂商真实环境写操作。

## 2026-11-28 目录迁移恢复、无构建态源码解析、原生命令策略修复与全量门禁复核

- **工作区跨盘移动后依赖恢复与无 `dist/` 源码直连解析**：
  - 在含空格路径的新工作区目录按 `pnpm-lock.yaml` 低并发（`--network-concurrency=2 --child-concurrency=2`）完整恢复全部 21 个工作区包依赖，锁文件零改动。
  - 修复清理 `dist/` 后暴露的无构建态解析断点：`apps/desktop-v2/ui-kit/package.json` 将 `./tokens.css` 指向 `src/styles/tokens.css`，`apps/desktop-v2/src/app/styles/index.css` 改为 `@source "../../../ui-kit/src"`，`apps/desktop-v2/tsconfig.json` 与 `src/vite-env.d.ts` 补齐 `@proxyshard/shardx-ui-kit`、`@/*` 源码路径映射及 `*.svg?react` 类型声明；`packages/{contracts,plugin-sdk,browser-runtime}/package.json` 与 `tsconfig.tests.json` 补齐 `development` 条件导出，`scripts/run-desktop-v2-node-tests.mjs` 注入 `--conditions=development`。
- **原生命令策略阻断修复、空列表接入入口与残余提示词本地化**：
  - 修复 `apps/desktop-v2/src/raccoon/command-policy.ts` 未将 `profile.attachExisting` 列入 `SUPPORTED`（导致原生环境菜单禁用）以及 `profile.copyToWorkspace` 仍只放行 `CloakBrowser`（拦截非密码保护 `ShardBrowser -> ShardBrowser` 复制且漏检 `provider` 代理）两处阻断问题。
  - 更新 `ImportProfilesButton.tsx`：在原生环境下对具备 `capabilities.attach` 的 Workspace（比特浏览器 / AdsPower）直接展示“接入已有环境”空状态按钮，对 `ShardBrowser` 开放配置剪贴板导入按钮，并补充 `AttachProfileDialog.test.tsx` 与 `ProfileCopyDialog.test.tsx` 原生策略回归用例。
  - 将 `command-policy.ts`、`profile-actions.ts`、`profile-form-adapter.ts`、`agent-deep-links.ts` 中剩余硬编码中文提示词与 Toast 接入 `en` / `zh` / `ru` 三语词典（增至 `4,311` 个词条），在 `check-i18n.mjs` 新增对 `toast.(ok|saved|undo|info|err)` 硬编码文本的门禁扫描，并修复 `ui-runtime.vitest.ts` 与 `sales-agent/deep-links.test.ts` 的语言初始化。
- **实际执行检查结果（全程单进程串行、无 `dist/` 状态）**：
  - 全量静态门禁（`pnpm run lint`）：`eslint --max-warnings 0` **0 错误 0 警告**；`check-classes.mjs`（`305` 个 Token 类编译通过，0 豁免）、`check-errors.mjs`、`check-allowlist.mjs`（0 豁免）、`check-i18n.mjs`（**`i18n OK — 4311 keys, all called, all translated`**）、`check-contrast.mjs`（`2,416` 组对比度）全部通过。
  - 无产物 TypeScript 检查：`apps/desktop-v2`、`apps/desktop-v2/ui-kit`、`tsconfig.tests.json`、`packages/contracts`、`packages/plugin-contracts`、`packages/plugin-sdk`、`packages/browser-runtime` 共 7 套配置 **全部 0 错误**。
  - 单测：Vitest 三项目串行（`maxWorkers: 2`）——`workspace-node` 全部活跃文件通过（排除本地沙箱禁止监听 `127.0.0.1` 的 `profile-lifecycle.test.ts`）、`desktop-v2-node` **49/49 文件（360/360 项）通过**、`desktop-v2-jsdom` **19/19 文件（99/99 项）通过**；`run-desktop-v2-node-tests.mjs` **348/348 通过**；`desktop-v2` 与 `ui-kit` 脚本单测 **80/80 通过**；`packages/automation-mcp` **10/10 通过**。
  - 格式与边界：`apps/desktop/src-tauri` 与 `packages/shardx-sdk` 的 `cargo fmt --check` 通过；`check-public-boundary.mjs` 与 `git diff --check` 通过。
  - 未执行项：按仓库本地约束，未执行应用构建/打包、Cargo 编译/测试/Clippy、真实浏览器内核启停与外部厂商真实环境写操作。

## 2026-11-28 外部环境接入、离线 Cookie 复制、回收站目录体积、STUN/X11 与全量中文 i18n 收口

- **外部浏览器已有环境接入 UI 与命令闭环（`BitBrowser` / `AdsPower`）**：
  - `apps/desktop-v2/src/raccoon/api.ts` 与 `controller.ts` 接入 `browser_profile_discover`（`RemoteProfileSchema.array()`）与 `browser_window_attach`（`RaccoonWindowSchema.array()`），补充 `attachBlockReason()`、`discover()`、`attach()` 及 Workspace 切换世代校验。
  - 新增 `apps/desktop-v2/src/raccoon/attach/{store.ts,AttachProfileDialog.tsx,AttachProfileDialog.test.tsx}`，注册 `profile.attachExisting` 至页面更多菜单与命令面板（仅 `capabilities.attach` 连接展示，已绑定 `providerProfileId` 行自动置灰防重，切换 Workspace 自动关闭弹窗）。
- **`ProfileCopy` 离线 Cookie 迁移与非加密 `ShardBrowser` 源支持**：
  - `apps/desktop/src-tauri/src/core/profile_copy.rs` 扩展 `PortableSourceFlavor::{Cloak, Shard}`，支持 `CloakBrowser -> ShardBrowser` 与非密码保护 `ShardBrowser -> ShardBrowser` 复制。
  - 实现 `include_cookies: true` 离线提取与导入：`CloakBrowser` 在创建目标资源前执行 `<node> <browser_script> snapshot <user_data>`（Windows `CREATE_NO_WINDOW`、`ProxyMode::Direct`、120 秒超时）解析 Playwright `storageState.cookies`；`ShardBrowser` 复用 `export_profile_cookies` 并重置目标 `_meta` 身份字段与 `noise.*.seed = 0`；写入目标后调用 `import_profile_cookies`，失败则回滚新建 Profile；前端 `ProfileCopyDialog.tsx` 开放 `includeCookies` 勾选项。
- **受管内核回收站有界目录体积统计与 ShardX STUN UDP / Linux X11 守护**：
  - `apps/desktop/src-tauri/src/core/workbench_trash.rs` 对受管内核（`ShardBrowser` / `CloakBrowser` / `AliasMode`）已归档目录在 SQLite 事务外执行有界非符号链接体积扫描（`MAX_SCAN_DEPTH = 16`、`MAX_SCAN_ENTRIES = 25_000`），外部厂商条目保持 `size_bytes: None`。
  - `packages/shardx-sdk/src/{proxy.rs,browser.rs}` 新增 `host_can_send_stun_udp` 宿主直连 STUN UDP 自检，区分代理不支持 UDP 与本机防火墙阻断 UDP，避免误关 QUIC 或将 WebRTC 误降级为 `TcpOnly`；Linux 有头模式在 `DISPLAY` 非空且未显式指定 `--ozone-platform*` 时自动注入 `--ozone-platform=x11`。
- **纯中文/西里尔硬编码门禁升级、全量三语收口与测试并发限流**：
  - `apps/desktop-v2/scripts/check-i18n.mjs` 新增对 `human()`、JSX 文本、`t(...)` 与文案属性的 `[\u4e00-\u9fff\u0400-\u04ff]` 检测；清理 `src/raccoon/**`、`src/features/**`、`src/widgets/**`、`src/pages/{automation,settings,plugins}/**` 全部残留纯中文硬编码并补齐 `en` / `zh` / `ru` 三语词典（共 `4,287` 个词条），同步更新 `docs/ShardBrowser-Raccoon-差异清单-2026-11-25.md`。
  - 在 `vitest.config.ts` 设置 `maxWorkers: 2`、在 `scripts/run-desktop-v2-node-tests.mjs` 设置默认 `--test-concurrency=2`，防止多项目 Fork 池与 `node --test` 并发派生过多子进程耗尽 macOS 进程表。
- **实际执行检查结果**：
  - 多语言门禁：`node apps/desktop-v2/scripts/check-i18n.mjs` 通过（**`i18n OK — 4287 keys, all called, all translated`**，含 `copy-rules` 术语校验 0 违规）。
  - Rust 格式检查：`profile_copy.rs`、`workbench_trash.rs`（`--edition 2024`）与 `packages/shardx-sdk/src/{proxy.rs,browser.rs}`（`--edition 2021`）`rustfmt --check` 全部通过。
  - 单测：`apps/desktop-v2/src/raccoon/controller.test.ts` **28/28 通过**（含新增 `discover` / `attach` / `attachBlockReason` 用例）；`run-desktop-v2-node-tests.mjs` **319/323 通过**（其余 4 个插件测试依赖未构建的 `packages/*/dist` 产物）。
  - 未执行项：当前工作区 `apps/desktop-v2/ui-kit/dist` 与 `packages/*/dist` 处于未构建状态，按本地不执行构建约束以及避免高并发 Node 子进程再次触发本机资源耗尽，暂停全仓 `vitest` / `tsc` / `check-classes` 重跑，且未执行 Cargo 编译/测试/Clippy、Vite/Tauri 打包与宿主真实厂商环境写操作。

## 2026-11-28 生产包死代码剥离、豁免清零、三语门禁全绿、五类 Provider 全链路验收测试与文档收口

- **生产构建剥离开发期 Mock / 预览分支与首屏语言预加载**：
  - `apps/desktop-v2/src/main.ts` 将 `./raccoon-preview/main` 严格限定在 `import.meta.env.DEV || import.meta.env.VITE_MOCK === '1'` 条件内，使正式构建静态消除 `./raccoon-preview/main` 与 `./dev/mock/*`（`__shardxMock`、`shardx-mock-state`、`__shardxToast`），并新增 `apps/desktop-v2/src/main.strip.test.ts` 对从 `src/raccoon/main.tsx` 可达的 800+ 生产模块做传递引用与开发符号零泄漏校验。
  - `apps/desktop-v2/src/raccoon/main.tsx` 首屏挂载前并行等待 `loadLang(savedLang())`，并以 `lang` 作为 `KitLabels` 根键，消除中文/俄语首帧闪现英文并保证切换语言即时重绘全树。
- **工具链尾债与样式/ESLint 豁免白名单全部清零**：
  - 修复 `apps/desktop-v2/eslint.config.js` 在 pnpm TS 5.8.3 存储下的 `@typescript-eslint/parser` 解析与 `check-allowlist.mjs` 跨平台路径归一化；移除 `sim8` 与 `vinted-monitor` 下冗余的临时 `vitest.config.ts`。
  - 修复 `BlockPicker.tsx` 与 `BlockCanvas.tsx` 剩余非角色圆角/字号类，将 `check-classes.allow.json` 与 `eslint.allowlist.json` **全部豁免数组清零**。
- **多语言与文案门禁（`check-i18n.mjs`）从 476 项告警收口至 0 项**：
  - 修复 `check-i18n.mjs` 单引号 `t('...')` / 属性扫描、测试文件排除与 TS 泛型误报，清除插件页新增的 7 处中圆点（`·`），将核心工作台壳层、设置、实验室、五类表单、弹窗及适配器全部接入 `en` / `zh` / `ru` 三语词典（共 `3,847` 个词条全部被调用且完成三语翻译），清理 4 个真实死键，并将 `check-allowlist.mjs`、`check-i18n.mjs`、`check-contrast.mjs` 全部并入根 `pnpm lint` 门禁。
- **五类 Provider 全链路受控验收测试与架构文档同步**：
  - 新增前端 `apps/desktop-v2/src/raccoon/acceptance-chain.vitest.ts` 与后端 `window_service_tests.rs::acceptance_chain_isolates_workspaces_and_persists_across_service_restart`，在受控 Mock 下覆盖 `bitbrowser`、`adspower`、`shardbrowser`、`cloakbrowser`、`aliasmode` 的创建、跨重启持久化、跨 Workspace Folder 隔离、增量 `poll()` 引用保持、ShardBrowser 密码密封/重密封与代理不可用阻断启动（Fail-closed）。
  - 同步更新 `docs/README.md`、`01`、`02`、`04`、`11`、`14`、`22`、`24`、`30`、`34`、`38`、`42`、`44` 共 13 份文档至 `0.2` 当前架构事实，并复核公开仓库边界（`plugins/` 与 `market/` 0 跟踪文件）。
- **实际执行检查结果**：
  - 无产物 TypeScript 检查：`apps/desktop-v2`、`apps/desktop`、`packages/contracts`、`packages/plugin-contracts`、`packages/plugin-sdk`、`packages/browser-runtime`、`tsconfig.tests.json` **全部 0 错误**。
  - 全量静态门禁（`pnpm lint`）：全仓 `eslint` **0 错误 0 警告**；`check-classes.mjs`（**0 处豁免残留**）、`check-errors.mjs`、`check-allowlist.mjs`（**0 处豁免残留**）、`check-i18n.mjs`（**`i18n OK — 3847 keys, all called, all translated`**）、`check-contrast.mjs`（`2,416` 组对比度）、`gen-colors.mjs --check`、`git ls-files -- plugins market`（空）与 `git diff --check` **全部通过**。
  - Rust 格式检查：`apps/desktop/src-tauri` 全部改动 `.rs` 文件 `rustfmt --check --edition 2024` 通过。
  - 单测：全仓 Vitest **110/110 活跃测试文件通过**（含新增 `acceptance-chain.vitest.ts` 与并行完成的 `products/content.test.tsx`，排除本地沙箱禁止监听 `127.0.0.1` 的 `profile-lifecycle.test.ts`）；`desktop-v2` Node 测试 **346/346 通过**（含 `main.strip.test.ts`）；`desktop-v2` 脚本与文案规则测试 **17/17 通过**；`packages/automation-mcp` **10/10 通过**。
  - 未执行项：按仓库本地约束，未执行 Cargo 编译/测试/Clippy、Vite/Tauri 生产构建打包及宿主本机真实厂商 Profile 增删改实测（本机真实厂商环境保持零改动，可按验收清单在运行中的 `desktop:dev` 手动点验）。

## 2026-11-28 0.2 性能批处理、事件推送、按需分包与 0.1 前端退役

- **SQLite WAL 与 `WindowService::list` 批量查询（消除 `5 × N` 连接开销与锁内 I/O）**：
  - `database.rs` 在一次性初始化阶段启用 `PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;`（Unix 下同步保护 `-wal` / `-shm` `0600` 权限），并将 `profile_activity` 建表收口至 `ensure_profile_protection`。
  - `window_store.rs` 新增按 `connection_id` 过滤并携带 `group_id` 的单查询 `list_with_groups` 与单主键 `get_optional_with_group`，并对无变化的外部浏览器元数据跳过写事务；`session_store.rs`、`profile_activity.rs`、`workbench_tags.rs` 新增批量读取与增量写回接口（静止态轮询 **0 次写事务**），`WindowService::list` 在 `state.lock()` 内仅执行内存调度器状态演进，不再持锁访问 SQLite。
- **单连接轮询合并 IPC（`browser_workspace_poll`）与进程状态事件推送**：
  - 新增 `browser_workspace_poll` 命令一次返回 `{ profiles, operations, probe }`，并在创建、更新、删除、Folder 移动、启停及后台 `watch_sessions` 观察到进程变化时推送 `raccoon://workspace-changed` 事件。
  - 前端 `NativeWorkspace.poll()` 改为单 IPC 增量轮询且不重复拉取静态 `folders`；`reconcileProfiles` 在数据未变时复用行引用与数组引用，使空闲轮询 `O(1)` 跳过表格重投影；监听 `raccoon://workspace-changed` 即时刷新并按页面/活跃态自适应放宽后台轮询间隔（5s / 10s / 20s）。
- **受管内核 `O(1)` 进程表快照与配置哈希缓存**：
  - `shardbrowser.rs` 对 `profile.json` 增加基于规范路径与 `(len, modified)` 的 SHA-256 缓存并在写入/删除时主动失效；`shardbrowser.rs` 与 `aliasmode.rs` 的 `observe_profiles` 改为按批惰性拉取单次系统进程表快照（无运行回执时 **0 次子进程派生**），并补齐 `aliasmode.rs` Windows 下 `CREATE_NO_WINDOW` 与 PowerShell UTF-8 输出编码。
- **前端路由/弹窗 `React.lazy` 按需分包与旧版 `0.1` `apps/desktop/src` 退役**：
  - `Application.tsx` 保持 `ProfilesPage` 与侧边栏首屏直出，其余二级页面、`RetainedAgentPage`（首次访问前不挂载）及重型弹窗全部改为 `React.lazy` + `Suspense`，并在 `apps/desktop-v2/vite.config.ts` 配置 `vendor-react`、`vendor-icons`、`vendor-core` 分包。
  - 彻底移除已废弃的 `0.1` 前端源码（`apps/desktop/src`、`public`、`components.json`、`index.html`、`vite.config.ts`、`tsconfig.node.json`），保留 `apps/desktop/src-tauri` 宿主与 CLI 包装，清理 `vitest.config.ts` 与 `eslint.config.mjs` 残留配置。
- **实际执行检查结果**：
  - 无产物 TypeScript 检查：`apps/desktop`、`packages/contracts`、`packages/plugin-contracts`、`packages/plugin-sdk`、`packages/browser-runtime`、`tsconfig.tests.json` **全部 0 错误**；`apps/desktop-v2` 本轮及核心壳层/适配器文件 **0 错误**（并行改动中的 `pages/plugins/products/{ProductPeek.tsx,content.test.tsx}` 存在 9 处待对齐 `packages/plugin-contracts/src/products.ts` 字段的进行中诊断，按并行分工未覆盖）。
  - 静态与样式门禁：全仓 `eslint` **0 错误 0 警告**；`check-classes.mjs`、`check-errors.mjs`、`check-contrast.mjs`、`ui-kit/scripts/gen-colors.mjs --check` 与 `git diff --check` **全部通过**。
  - Rust 格式检查：`apps/desktop/src-tauri` 全部改动文件 `rustfmt --check --edition 2024` 通过。
  - 单测：全仓 Vitest（`workspace-node` + `desktop-v2-node` + `desktop-v2-jsdom`）**108/108 非并行进行中测试文件通过**（`1,121` 项通过；排除本地沙箱禁止监听 `127.0.0.1` 的 `profile-lifecycle.test.ts` 与他人并行改动中的 `pages/plugins/products/content.test.tsx`）；`desktop-v2` Node 测试（含新增 `controller.test.ts` 增量轮询用例 `26/26`）全部通过；`packages/automation-mcp` `10/10` 通过。
  - 未执行项：按仓库本地约束，未执行 Cargo 编译/测试/Clippy、Vite/Tauri 生产打包构建及真机浏览器/安装包实测。

## 2026-11-28 0.2 分支全量审查与架构收敛修复

- **结构性元数据提级与代理池跨连接引用门禁**：
  - `WindowRecord`、`CreateWindowInput`、`UpdateWindowInput`、`BrowserWindow` 及 `@nexus/contracts/browser` / `automation-mcp` 将 `color`、`pinned`、`tag_ids`（`tagIds`）提级为顶层一等公民字段（保留旧 `settings.shardbrowser._meta` 只读回退），彻底清除 CloakBrowser / BitBrowser / AdsPower / AliasMode 写入伪造 `settings.shardbrowser` 载体的历史包袱；`browser_window_set_pin` 与 `browser_tag_assign` 现原生支持全部 5 种 Provider，且移除未使用的 0.1 `group_*` Tauri 命令。
  - `WindowService::plugin_proxy_usage`（`browser_plugin_proxy_usage`）与 `plugin_service.rs::guard_proxy_pool_delete` 拦截 `studio.proxy-pool` 单条、批量及服务商账号/订阅级联删除，跨全部 Workspace 校验 `profile_records`、密封引用 `profile_secret_refs` 与未完成 `browser_operations`；前端代理池详情 Peek 展示关联 Profile 并支持跨 Workspace 跳转。
- **Rust 核心存储、安全、性能与多 Workspace 收口（`apps/desktop/src-tauri` & `packages/shardx-sdk`）**：
  - 修复 `shardbrowser_fingerprints.rs` 默认指纹抽取写成 `min_by_key` 的问题，改用 `SystemRandom` 均匀随机采样并消除重复 `installed()` 调用。
  - 在 `shardbrowser_kernels.rs` 增加基于规范路径与 `(len, modified)` 的内核二进制 SHA-256 缓存，避免列表观察与 10 秒轮询按 Profile 重复计算 ~300MB 二进制哈希；在 `database.rs` 增加数据库初始化缓存并将 16 个同步 `#[tauri::command]` 改为 `async` + `spawn_blocking`，启动期临时 Profile / 过期回收站清扫移至后台线程。
  - 修复 `ProfileVault`（`profile_vault.rs` / `window_service.rs` / `window_store.rs` / `shardbrowser_profiles.rs`）：单条密封记录不再导致整连接 `observe_profiles` 退化为 `Unknown`；`stub_of` 直接保留顶层 `color`、`pinned`、`tag_ids` 并清空 `settings.shardbrowser`；新增 `profile_secret_refs` 保护密封期间全局代理、插件代理与扩展引用，并在解锁/取消密封时清理已删标签外键；`lib.rs` 退出时统一关闭 `ShardBrowser` / `AliasMode` / `CloakBrowser` 并重密封已停止的解锁 Profile，清理 Chromium `Singleton*` 残留符号链接。
  - 修复 `data_root.rs` 目录迁移：修正外部浏览器 `binding.profile_id` 状态核对键；校验无活跃自动化/Agent 任务后先停写 `PluginHost` 与 `AutomationHttpServer`，保留包内合法相对符号链接，最后执行 `VACUUM INTO` 并重基址 SQLite 与创建回执中的受管内核路径。
  - 修复删除含书签 Folder 的外键错误（`group_store.rs`）；补齐 `browser/sync.rs` / `automation/helper.rs`、WASM 模块运行快照授权（`automation/host.rs`）与 `core/agent`（草稿、列表、并发门禁）的 `connectionId` 隔离；HTTP 新增 `GET /connections`、校验 `scope.connection_id` 存在性、模板代理缺失严格返回 `proxy_missing`（不再回退直连）；补齐 Windows `CREATE_NO_WINDOW`、PowerShell UTF-8 输出与无托盘关闭顺序；收紧 `launch_args.rs` / `shardx-sdk` 危险命令与单横杠参数校验，并将 `widevine.rs` 改为遵循应用网络代理、5 秒有界等待、失败写回检查时间且移除未验签跨 Profile 二进制收割。
- **前端 `desktop-v2` 多 Workspace 隔离、表单、样式规范与多语言收敛**：
  - 挂载 `<PasswordHost />`、放开 ShardBrowser 专属密码菜单、保留解锁编辑 `provider` 身份以确保可保存且关闭即重密封、禁止缓存解密表单；修复 `main.tsx` 挂载独立 `<NativeSyncPanelHost />` 悬浮控制条；修复 `useProfileForm.ts` 中 `bitProblems` 早退死代码与备注长度门禁。
  - 补齐 `adspower` 与 `aliasmode` 的 v2 新建/编辑表单适配与能力门禁；统一 `plugin:studio.proxy-pool:*` 可打印代理编码；修复 `launch_cancel`、`vinted-monitor` / `ai-image` 外链打开、`LiveView` 启停同步、自动化失败 `operationId` 清理及 `KernelAutoUpdater` 6 小时高频轮询死循环。
  - 按 `connectionId` 隔离 `shardx.signals.hidden`、`shardx.overview.room`、`shardx.palette.recent` 并在切换 Workspace 时重置弹窗、表单缓存与临时运行态；防止实验室/设置保存意外切换当前激活 Workspace；兼容 `raccoon://`、`raccoon-preview://` 与 `nexus://` Deep Link。
  - 修复全部失效选择器、43 处非网格数值尺寸与 Token 违规，清除全部 UI 中圆点（`·`），并补齐主壳层与侧边栏 `en` / `zh` / `ru` 多语言词条。
- **根入口切换至 0.2、Windows 发行矩阵恢复与 CI 门禁**：
  - 根 `package.json`（`dev` / `desktop:dev` / `build` / `desktop:build`）与 `scripts/package-desktop.mjs` 全面切换至 `@raccoon/desktop-v2` + `tauri.v2.conf.json`；版本统一为 `0.2.13`。
  - `.github/workflows/release.yml` 恢复 `windows-latest`（`x86_64-pc-windows-msvc`）构建矩阵，连同 macOS arm64 / x64 一并验签发布并同步 `raccoon-v2` 更新源（`windows.v2.nsi` 独立注册表键、`raccoon://` 协议、无 `'unsafe-eval'` CSP）。
  - `packages/automation-mcp` 新增 `list_connections` 工具（共 64 个工具），对齐 `color`、`pinned`、`tagIds`、`proxyId`、`extraLaunchArgs`、`shardbrowserCamera` 与数值范围。
  - 根 `vitest.config.ts` 拆分为 `workspace-node`、`desktop-v2-node`、`desktop-v2-jsdom` 三项目；根 `lint` 集成 `desktop-v2` 原生控件/安全规则、`check-classes.mjs` 与 `check-errors.mjs`。
- **实际执行检查结果**：
  - 无产物 TypeScript 检查：`apps/desktop-v2`、`apps/desktop`、`packages/contracts`、`packages/plugin-sdk`、`packages/plugin-contracts`、`packages/browser-runtime`、`tsconfig.tests.json` **全部 0 错误**。
  - 静态与样式门禁：全仓 `eslint` **0 错误 0 警告**；`check-classes.mjs` **0 违规**（314 个 Token 类编译通过）；`check-errors.mjs` 通过；`check-contrast.mjs`（2,416 组对比度）与 `gen-colors.mjs --check` 通过；`git diff --check` 通过。
  - Rust 格式检查：`apps/desktop/src-tauri`（edition 2024）与 `packages/shardx-sdk`（edition 2021）全部改动文件 `rustfmt --check` 通过。
  - 单测：`desktop-v2` Vitest `65/65` 文件（454 项）通过；`desktop-v2` Node 测试 `340/340` 通过；`desktop-v2` 脚本与 UI Kit 测试 `80/80` 通过；`packages/automation-mcp` `10/10` 通过；`workspace-node`（`contracts`、发行/安装包工作流、`apps/desktop/src`）`182` 个文件 / `2,214` 项通过（仅 `packages/browser-runtime/src/profile-lifecycle.test.ts` 1 项受本地沙箱禁止 `127.0.0.1` 监听限制）。
  - 未执行项：按仓库本地约束，未执行 Cargo 编译/测试/Clippy、Vite/Tauri 应用构建打包、真实内核下载启动、真实代理网络及 macOS/Windows 安装包实机验收。

## 2026-11-25 内核静默更新约束

- 旧桌面入口新增应用级 `KernelAutoUpdater`，从已启用连接读取 CloakBrowser /
  ShardBrowser，6 小时节流检查并在本机版本低于最新版本时后台下载；本机任一版本
  等于或高于最新版本只报告“已是最新版本”，不调用下载命令。连接禁用会清除快照，
  迟到的检查结果不能回写状态。
- 旧实验室的 CloakBrowser 内核页移除“检查更新”“下载最新内核”“下载指定版本”
  和“刷新本机列表”；ShardBrowser 页移除手动下载和刷新入口。两页只显示自动更新
  状态、下载进度和已安装版本，保留删除确认。CloakBrowser 未保存并验证激活码时
  只读本地清单，不查询最新版本也不下载。
- v2 内核更新器增加相同语义的禁用连接时代次隔离；相等版本判定、6 小时缓存、
  CloakBrowser 激活门禁和失败不伪装“已是最新”继续由共享测试覆盖。
- 旧桌面 5 个定向 Vitest 文件、87 项通过；v2 内核、启动参数与模板 3 个 Node
  测试文件、18 项通过。
  v2 `tsc --noEmit`、本次修改源码的 ESLint、Prettier 检查和 `git diff --check`
  通过。旧桌面 `tsc --noEmit` 仍被仓库既有的账户检查、销售代理夹具和
  `Array.prototype.at` lib 配置诊断阻断，过滤输出未发现本次修改文件的新增诊断。
- 未执行 Tauri/应用/Rust 构建、Cargo 测试、`desktop:dev`、真实内核检查/下载或
  Windows/macOS 实机验收；静默网络与真实安装结果仍未验证。

## 2026-11-25 五项功能源码补齐

- ShardBrowser Widevine 增加中央缓存、跨 Profile 按版本收割、Google 组件更新和
  CRX3 大小/SHA-256/签名/组件 ID 校验；只有 ShardBrowser Provider 启动路径会调用，
  首次最多等待 45 秒，已有缓存后台刷新最多 180 秒，5 小时重检，失败不阻断启动。
- 摄像头只接入 ShardBrowser：全局 `camera_enabled` 加逐 Profile `host` / `virtual`
  来源；`host` 不注入 `--shardx-camera`，页面可枚举 OBS Virtual Camera；`virtual`
  强制注入。该设置只在 ShardBrowser Workspace 显示。官方视频文件、静态图片、屏幕
  区域和设备名仍由运行中内核工具栏选择；其他接入不读取此开关。
- 直连确认是 ShardBrowser 启动规则：Tauri、HTTP、自动化 Run、Agent Job 和前端
  在缺省 `confirmDirect=false` 时对无代理 ShardBrowser Profile 返回
  `direct_confirmation_required`；AdsPower、比特、CloakBrowser、AliasMode 不借用
  此规则。
- 7 天回收站策略是 ShardBrowser 专属：列表读取和应用启动只清扫
  `provider_id='shardbrowser'` 的过期条目，移入时只清除 ShardBrowser 可重建缓存，
  保留 Cookie、登录数据、LocalStorage、IndexedDB、`profile.json` 和
  `fingerprint.json`；其他 Workspace 返回 `expires_at=null`，需手动永久删除。
  过期删除走完整 Provider/插件/本地记录删除链路。
- 新建 ShardBrowser Profile 可逐次选择模板并在表单内“另存为模板”；全局和逐
  Profile 额外启动参数按受管参数之后追加，受管开关继续拒绝覆盖。模板组和
  ShardBrowser 内核设置组只在 ShardBrowser Workspace 显示；非 ShardBrowser
  Profile 表单不会被回退到 ShardBrowser 指纹/模板适配器。
- 已执行 `rustfmt --edition 2024 --check`（相关 Rust 文件）、desktop-v2 无产物
  TypeScript 检查、5 份 Markdown/三份语言 JSON/Raccoon 设置与 Peek 文件的
  Prettier 检查和 `git diff --check`，均通过。`pnpm --filter ... exec tsc` 当前
  被 pnpm 自身 SQLite store 错误阻断，改用仓库已安装的本地 `tsc` 直接执行。
- 14 项启动参数、Profile 模板与表单脏状态 Node 测试已重新运行并通过；9 项 MCP
  Node 测试仍为上一轮结果。本轮新增 Rust 源码断言覆盖回收站期限与 AdsPower
  直连启动，但因禁止 Cargo test 未执行。进程表只读核对未发现
  Raccoon/Cargo/Tauri/`desktop:dev` 构建进程；无关项目的 `kyc-face` Vite
  进程未终止。
- `check-i18n` 与 `check-errors` 仍因仓库既有的大批未本地化字符串、文案规则和
  两处 raw error toast 失败；本轮修改的回收站文案已去掉新增直引号与“您”，但
  没有把全仓基线失败计作本功能通过。
- 未执行 Cargo 编译/测试/Clippy、Tauri/应用构建、打包、`desktop:dev`、真实内核、
  真实 Google 网络、真实 CDM 播放、真实回收站删除或模板启动验收。

## 2026-11-25 P0 官方调用对齐

- ShardBrowser Change IP 改为在请求前后观察代理出口，HTTP 返回
  `before`、`ip`、`country` 和 `changed`。服务商接受请求但出口未变化时返回成功且
  `changed:false`；Helper bus 只在该结果下要求浏览器重连。真实服务商和浏览器
  重连仍未验证。
- 启动取消已从 Tauri 命令贯通到 SDK 最终 `spawn()` 前：启动开始和最终调用前各
  检查一次，取消且观察为停止时持久化 `cancelled`、释放启动快照并返回
  `launch_cancelled`。HTTP 与 MCP 已提供入口。浏览器已经启动后不能取消，需停止
  Profile；真实慢启动和代理检测路径未实机验收。
- 命名模板增加规范化 `sourceOS`。模板来源指纹不存在时按 OS 回退，再回退全库；
  普通创建和临时 Profile 的显式 `fingerprintId` 仍严格失败，不静默改抽其它指纹。
  模板标签在创建前写入持久化创建意图，同一 `operationId` 重试可补偿标签分配失败。
- HTTP 支持官方 ShardBrowser 平铺 Profile 创建/编辑字段：`fingerprint`、`name`、
  `notes`、`proxy_id`、`proxy`、`folder`、`color`、`extensions`、`refresh_rate`，
  编辑另支持 `tags`。未知扩展、非法颜色/刷新率和跨 Workspace Folder/标签会被拒绝；
  `password` 与 `rev` 明确返回 `unsupported`。
- MCP 新增 `create_profile_from_payload` 和 `update_profile_payload`，工具数从
  61 增至 63；两者只接受官方平铺字段，不建立通用 `invoke` 别名。`save_template`
  已接受 `sourceOs`。
- 已执行 `node --test packages/automation-mcp/test/client.test.js
packages/automation-mcp/test/server.test.js`，9 项通过；
  `node --test apps/desktop-v2/src/raccoon/profile-template-preset.test.ts
apps/desktop-v2/src/raccoon/launch-args.test.ts`，10 项通过。
  `@nexus/contracts` 与 `@raccoon/desktop-v2` 无产物 TypeScript 检查通过；
  相关 Rust 文件 rustfmt 和 `git diff --check` 通过。
- 未执行 Cargo 编译/测试/Clippy、Tauri 或应用构建，也未启动真实 ShardBrowser
  内核、真实代理、headless、启动取消、模板创建或官方平铺 API 实机调用。

## 2026-11-25 临时 Profile、模板创建与 MCP 对齐

- ShardBrowser Profile 记录新增 `temporary`，临时记录禁止同时设置密码；
  普通 `/profiles` 列表不返回临时记录，停止后永久删除，浏览器自然关闭后由观察循环
  清理，应用启动时清扫崩溃遗留。
- `POST /profiles/temporary` 和 `POST /templates/:id/profiles` 使用稳定
  `operationId` 持久化创建意图，重试复用原输入，避免重复抽取指纹或生成不同名称。
  模板创建复用模板指纹来源、设置、Folder、标签、代理、扩展和颜色校验，移除已不存在的引用。
- MCP 新增 `create_temporary_profile` 与 `create_profile_from_template`，工具数从
  58 增至 60；路由客户端允许模板创建路径。README 不再声明这两项未开放。
- 新增 Rust 源码测试覆盖临时记录禁止密码、模板设置映射、自动编号名称和临时噪声
  布尔/对象形式及未知向量拒绝。
- `node --test packages/automation-mcp/test/*.test.js` 9 项通过。
  `@nexus/contracts` 与 `@raccoon/desktop-v2` 无产物 TypeScript 检查通过；
  `@nexus/desktop` 检查仍受既有
  `packages/plugin-sdk/src/agent.ts` 的 `Array.prototype.at` lib 配置错误阻塞，
  本轮改动文件没有新增诊断。
- 改动 Rust 文件 `rustfmt --edition 2024` 通过；未执行 Cargo 编译/测试、Tauri
  或应用构建、打包，也未启动真实 ShardBrowser 内核或验证崩溃/关闭清理。

## 2026-11-24 AI 生图创建与编辑弹窗

- 创建和测试生图弹窗改为约 1080px 的双栏布局，按“模型与输出、参考图片、
  提示词与场景、图片增强”分组；相机模板完整字段移入独立嵌套弹窗。
- 参考图片选择区支持拖放和本机选择，只接受 JPEG/PNG/WebP；本地图片立即预览，
  Vinted 受控图片在下载后预览，其他远程来源在上传完成后使用插件文件回显。
- 模型选择在插件未返回最近组合时回退到独立 localStorage 记录；打开弹窗默认恢复
  上次可用组合，失效组合不会被静默替换。
- 生图页面定向 Vitest 3 个文件、13 项通过；AI 生图领域 Vitest 12 个文件、
  119 项通过。desktop-v2 无产物 TypeScript、定向 ESLint 与本次源码/文档 Prettier 检查通过。
- 本轮未执行应用或插件构建、截图/图像验证、真实模型计费调用及 Windows 验收。

## 2026-11-24 代理池本地删除、Peek 基线与 1.2.2

- 代理池 `proxy.delete` 不再拒绝服务商来源端点。单条和批量删除都只软删除本地库存、
  释放本地密码引用，不调用服务商接口，也不移除远端账户或订阅；历史 `origin` 不再阻断删除。
- Peek 属性行改用 CSS 基线对齐。受控无头 Chromium 以 824×704 视口核对普通值和
  “出口与风险”的可换行值，标签与值文字底边一致。
- 代理表格不增加邮编和时区列；两项只在 Peek 的“出口检测”和“出口与风险”中展示。
- `proxycheck.io` v3 真实匿名响应对照确认 `location.postal_code` 为 `60185`、
  `location.timezone` 为 `America/Chicago`，插件映射、持久化与 Peek 展示链路保留。
- 插件删除与信誉映射定向 Vitest 38 项通过；desktop-v2 代理池 Vitest 11 项通过；
  相关 ESLint 与插件 TypeScript 检查通过。desktop-v2 全量 TypeScript 仅剩
  `realFingerprints.ts` 既有的 `Uint8Array`/`BlobPart` 错误。
- `studio.proxy-pool` 源码、构建产物和签名目录升级到 `1.2.2`，包通过 43 方法握手验证；
  已发布至官方 R2 市场，公开目录回读版本为 `1.2.2`，SHA-256 为
  `76fa26d4439885527f5e3a69119c87b9ab75c41eb33c337b4efab540596c2eb1`。
- 本机安装目录仍为 `1.1.0`；未运行应用、Tauri 或 Rust，也未在安装版中复测更新后的插件。

## 2026-11-24 代理池高级筛选与队列检测

- 用户要求密码可直接复制后，插件公开行新增明文 `password`；`proxy.exportUrls` 改为
  含认证信息的完整 URL，表单、表格与 Peek 不再以“已配置”代替密码。
  代理池插件源码版本为 `1.2.1`，信誉缓存命名空间提升为 `v2`，避免旧属地缓存隐藏邮编与时区。
- `proxycheck.io` v3 实际匿名响应已核对：包含 `detections.risk`、代理/VPN/Tor/数据中心、
  `network.asn`、城市与 `location.postal_code`，因此沿用该免费服务，不增加第二套 API。
- desktop-v2 代理池页面 Vitest 10 项通过，覆盖全列默认展示、列头升降序、高级筛选面板、
  出口评分与属性 Badge、邮编、明文密码列、共享 Peek 和批量检测；有界队列单测验证并发上限与完成即补位。
- 代理池边界解析 Node 测试 6 项通过，包含明文密码保留与旧插件缺字段兼容。
- 插件定向 Vitest 88 项通过，覆盖明文密码公开行与 URL、邮编/时区信誉映射、历史观测、`proxy.facets` 聚合、
  按城市、ISP、网络类型和出口评分筛选，以及缺少新字段的旧迁移快照。排除回环传输文件后，
  插件全量 Vitest 144 项通过；`proxy-transport.test.ts` 的 7 项因沙箱禁止
  `127.0.0.1` `listen` 而超时，不是业务断言失败。
- `plugins/proxy-pool` 构建与 `packages/plugin-contracts` 无产物 TypeScript 检查通过；
  desktop-v2 无产物 TypeScript 仅剩 `realFingerprints.ts` 既有的
  `Uint8Array`/`BlobPart` 类型错误，代理池相关文件无错误。
- 已生成并发布 `market/plugins/studio.proxy-pool/1.2.1.nexuspkg` 到官方 R2 市场；
  公开目录回读为 1.2.1，SHA-256 与本地包一致。真实 Node 进程握手确认声明
  `proxy.facets` 与 `proxy.exportUrls`，真实 RPC 调用确认 `password` 明文行和含密码导出 URL。
  未替换本机已安装插件，未运行应用、Tauri 或 Rust，也未验收真实代理连接；
  上述测试使用受控传输和回环夹具。

## 2026-11-24 跨 Workspace Profile 复制第一阶段

- `@nexus/contracts` 无产物 TypeScript 检查通过；浏览器边界 Vitest 12 项通过，
  新增用例覆盖完整复制方案往返、未知字段和非法处理类型的拒绝。
- 新增 `profile-copy` 前端文件、命令策略和 `Application` 的定向 ESLint 通过；
  相关 TypeScript/Markdown 文件 Prettier 通过；全部改动 Rust 文件 rustfmt 通过。
- desktop-v2 全量无产物 TypeScript 仍有 4 个既有插件契约错误：缺少
  `@nexus/plugin-contracts/mail-style`，以及 `previousProxyIpObservations`、
  `ProxyIpObservation`、`ProxyIpHistorySchema` 未导出。本轮新增文件没有出现在这些错误中。
- `check:classes` 仍因既有页面失败：4 个类名无法编译、43 个数字尺寸、1 个侧边条和
  9 个 token 规则命中；输出中没有 `raccoon/profile-copy` 文件。
- 仓库规则禁止本机 Rust 编译、Rust 测试和 Clippy，因此本轮没有运行这些门禁。
  未启动真实 CloakBrowser/ShardBrowser 内核，也未验证真实代理、Cookie、扩展、
  站点存储或 Windows/macOS 双平台目标创建。

## 2026-11-24 desktop-v2 0.2.13 发行候选

- 代理池页面 Vitest 6 项通过，覆盖共享 Peek 布局、当前行、单条和批量检测、检测结果与 IP 历史回读。
- 邮件阅读器 9 项、Vinted 账号池 17 项、批量 Profile 和激活码 Node 回归 26 项通过。
- 插件、公开契约、updater 和发行工作流 Vitest 共 34 个文件、420 项通过。HTTP 与 SOCKS5 传输使用本机回环夹具。
- desktop-v2 无产物 TypeScript、ESLint、allowlist、发行工作流 actionlint 及公开源码边界检查通过。
- `v0.2.12` 两个 macOS 任务均在构建后创建 Release 时收到 GitHub 403。新流程在打包前用已推送的标签创建草稿，
  以同一个 Release ID 接收两架构产物，并核对更新清单。最后复跑发行配置、工作流及 updater 回归 15 项通过。
- GitHub Actions 负责双架构 macOS 打包、原生回归和发布。0.2 完整 Release 会成为 Latest，
  同一更新清单同步到已安装的早期 0.2 客户端使用的地址。

未在本机编译应用或插件，也未验收真实代理、邮箱、原生 WebView 或安装包。代理池完整 IP 历史
和原始邮件样式解析需要独立插件包，当前记录覆盖源码检查和受控回归。

## 2026-11-22 desktop-v2 安装版响应优化

- `NativeWorkspace` 对原生快照做结构比较，相同响应不再广播；Profile 表投影只在 Profile、Folder、代理或加载/错误状态变化时更新。插件目录内容相同则保留原数组引用。
- 工作台可见时，Profile 页每 5 秒轮询，其他页面每 15 秒轮询；窗口隐藏时暂停，重新显示后立即刷新。
- 控制器定向 Node 测试 20 项通过；desktop-v2 全目录 ESLint 与 allowlist 检查通过；无产物 TypeScript 检查和 `git diff --check` 通过。
- `pnpm run build:v2` 通过，仅构建 workspace packages、desktop-v2 UI Kit 和前端；Vite 提示 `UnsavedGuard` chunk 为 576 KB。未构建 Tauri/Rust 安装包。
- desktop-v2 `test:unit` 全量入口未通过，原生 Node runner 无法解析多处无扩展名模块导入，另有测试引用不存在的 `apps/desktop-v2/src-tauri` 路径。未将其记作通过。
- 安装版取样中 WebContent 主线程主要等待系统事件，Tauri 主进程样本集中于 `tauri://localhost` 资源请求与 mutex 等待；这与 `tauri dev` 的 HTTP 资源路径不同，但尚未定位到单一原生锁或 WebKit 根因。本轮按减少轮询和无效 UI 更新处理，未重建或重装发行包，安装版性能改善待复测。

## 2026-11-22 插件构建与 R2 发布

- 本地 `pnpm run plugins:build` 编译 11 个插件成功，随后 `market:pack` 生成 11 个 `.nexuspkg`，`market:catalog` 生成包含 11 项的完整索引。
- 11 个最终包均通过 `market:verify` 启动握手验证；地址生成器的内置分类资源和 Ecom Agent 的离线分类资源检查均通过。
- `pnpm run market:publish` 已使用 Wrangler 4 的 `--remote` 上传到 Cloudflare R2 `nexus-studio-market`，先上传 11 个包，最后上传 `catalog.json`。
- 上传后从远端回读 `catalog.json` 和全部 11 个包，内容与本地文件逐字节一致，catalog 中的版本、大小和 SHA-256 均对应本次构建。
- 本次发布的最高版本为 `studio.address-generator` 1.3.0、`studio.ai-image` 1.6.5、`studio.email` 1.2.1、`studio.products` 1.1.1、`studio.proxy-pool` 1.1.0、`studio.sales-agent` 1.1.2、`studio.shared-supply` 1.0.3、`studio.sim8` 1.0.6、`studio.vinted-accounts` 1.6.0、`studio.vinted-monitor` 1.1.5、`studio.window-sync` 1.0.2。
- R2 bucket 已确认可写，Public Development URL 为 `https://pub-7a28fdded53a4aa1874d914af7aa06ad.r2.dev`，公开 `catalog.json` 和 AI 生图包均已通过 HTTP 回读校验。应用设置中填该根地址即可。

## 2026-11-21 0.2.3 GitHub 发版结果

- 标签 `v0.2.3` 对应提交 `c8d69f3436e78165ac579f1e7810c40680644350`，发行工作流 `44916855079` 完成成功。
  macOS arm64 与 Intel 均通过 `pnpm build:v2`、602 项 Rust 回归测试（0 失败、5 忽略）、Rustfmt、Clippy、Tauri 打包和包内 runtime 校验。
- 公开 Release [Raccoon v0.2.3](https://github.com/joltzeal/nexus-studio/releases/tag/v0.2.3)
  包含 arm64/Intel DMG、`.app.tar.gz`、签名文件和 `latest.json`。版本发行不是 GitHub Latest。
- `raccoon-v2` 预发布更新通道已同步 0.2.3 的 `latest.json`。v1 仍使用 GitHub Latest 的 `v0.1.43` 更新清单；v1 与 v2 的应用标识分别为 `com.nexusstudio.desktop` 和 `com.raccoon.desktop`，数据目录独立。两个 macOS 应用包都叫 `Raccoon.app`，安装时需放在不同目录。
- 独立 Foundation CI 的 Windows 原生 job 为 583 项通过、7 项失败、5 项忽略，失败包括 6 个 CloakBrowser 生命周期测试和 1 个 workspace plugin handshake 测试，未进入本次发行矩阵。全仓 `format:check` 仍受约 861 个已跟踪上游/历史文件格式差异影响。
- 当前发行矩阵只包含 macOS，采用 ad-hoc 签名，未完成 Developer ID 公证；Windows 0.2 安装包未构建。

## 2026-11-21 0.2.2 GitHub 发版结果

- 标签 `v0.2.2` 对应提交 `316d2d3a1033509fb6c068ef1b3f2afc778fab5d`，发行工作流 `44902613774` 完成成功。
  macOS arm64 与 Intel 均通过 602 项 Rust 回归、Rustfmt、Clippy、Tauri 打包和包内 runtime 校验。
- 公开 Release [Raccoon v0.2.2](https://github.com/joltzeal/nexus-studio/releases/tag/v0.2.2)
  包含 arm64/Intel DMG、`.app.tar.gz`、签名文件和 `latest.json`。版本发行不是 GitHub Latest。
- `raccoon-v2` 预发布更新通道已写入同一版本的 `latest.json`，其中包含 `darwin-aarch64` 与 `darwin-x86_64`。
  已安装 v1 客户端继续使用 GitHub Latest 的 `v0.1.43` 清单。
- 独立 Foundation CI 的 macOS 原生 job 通过。Windows 原生 job 为 584 项通过、6 项失败、5 项忽略，
  失败集中在 CloakBrowser 子进程 fixture 的 Windows 行为和源码插件 `NotInstalled`，未进入 Windows 发行包。
  全仓 `format:check` 仍受 916 个已跟踪上游/历史文件格式差异影响，发行 job 的 Rust 门禁不受此影响。
- 当前发布使用 macOS ad-hoc 签名，未完成 Developer ID 公证；Windows 0.2 安装包未构建。

## 2026-11-21 0.2.2 Clippy 修复候选

- `0.2.1` 的 macOS 原生回归为 602 项通过、0 项失败、5 项忽略，随后被 68 处 Clippy 诊断拦截，未发布。
- 按日志合并嵌套条件，保留锁和短路求值顺序；简化迭代、错误处理及测试断言，缩小数据库句柄枚举。
  插件 Node 启动选项、UI 调用作用域和扩展更新包元数据分别组合传参，未加入 lint 豁免。
- `0.2.2` 的 `pnpm run build:v2`、全部 Rustfmt、发行配置/工作流 Vitest 12 项通过。
  desktop-v2 的 11 份模块 Vitest 配置共 51 个文件、383 项通过，涵盖 Profile 代理选择与各插件页面。
- Rust 编译、回归测试、Clippy 和最终发行产物仍以新标签的 CI 结果为准。

## 2026-11-21 0.2.1 发行候选

- 保留失败的 `v0.2.0` 标签，新候选版本为 `0.2.1`。应用配置、Rust host、包版本和预览版本已同步。
- `pnpm run build:v2` 再次通过，共享包、UI Kit、TypeScript 和 Vite 均完成；最大 chunk 约 576 kB。
- 发行配置/工作流 Vitest 12 项通过。原版 `test:unit` 为 294 项通过、54 项失败，失败日志包含
  未导入的上游 Rust/team-server 文件、Node 不支持无扩展名模块解析以及测试运行器不匹配。
  此脚本未作为全量通过证据；各模块独立 Vitest 的既有结果与此入口不同。
- 修复分支的公开源码 ESLint 在 GitHub Actions 通过，全仓 Prettier 步骤失败。
  新标签仍需完成发行工作流中的 Rust 测试、Clippy、双架构打包和最终运行时校验。

## 2026-11-21 首轮发行 CI 回归修复

- `v0.2.0` 首轮 macOS arm64 原生测试为 595 项通过、7 项失败、5 项忽略，尚未进入打包与发布。
  失败包括过时的载荷/脱敏断言、比特连接夹具、源码插件依赖恢复，以及分组删除后的导入恢复。
- 修正断言与夹具，统一源码插件测试的规范化路径；runtime 生产部署后先恢复开发依赖再运行 Rust 测试。
  导入提交和原生回滚在同一 IMMEDIATE 写事务中重新核对分组，已删除分组保存为 NULL。
- 本地公开源码 ESLint（排除未提交的私有插件）、全部 Rustfmt、actionlint、发行回归 12 项和
  desktop-v2 的 Vitest 11 项通过。Rust 回归、Clippy 和原生打包仍待修复后的 CI 验证。
- 全仓 Prettier 检查发现 860 个已跟踪文件存在格式差异，主要包含导入的 desktop-v2 上游源码。
  本轮保留源码格式，仅检查发行改动文件；全仓格式检查未通过。

## 2026-11-21 0.2 GitHub 发版准备

- desktop-v2 全量 lint 与 `pnpm run build:v2` 通过，Vite 保留超过 500 kB 的 chunk 提示。
- contracts、plugin-sdk、plugin-contracts、browser-runtime 与发行配置回归共 647 项通过，78 项跳过。
  browser-runtime 子进程夹具补齐页面事件接口后，原 3 项失败通过。
- Rustfmt、Actions workflow 的 actionlint、发行改动格式与 Git 空白检查通过。
- Rust host 版本对齐 0.2.0。v2 使用独立 `raccoon-v2` updater Release，版本化发行不设为
  GitHub Latest，保留已安装 v1 客户端的旧更新通道。
- 发行目标为 macOS arm64 与 x64，采用 ad-hoc 签名。Rust 测试、Clippy、原生打包及最终
  运行时验证由 tag 触发的 GitHub Actions 执行，完成状态以实际运行结果为准。

## 2026-11-21 desktop-v2 lint 与前端构建

- `pnpm --dir apps/desktop-v2 run lint` 通过，ESLint 无错误，allowlist 检查为 0 项。
- 根 `pnpm run build:v2` 通过，包含 workspace packages、UI Kit、v2 TypeScript 与 Vite 生产构建；未调用 v1 桌面构建或 Rust/Tauri 构建。
- Vite 提示部分压缩 chunk 超过 500 kB，最大约 576 kB；不影响本次构建结果。
- 单独运行 v2 包 build 时，因 workspace contracts 包尚未生成 `dist` 失败；按仓库 v2 build 入口先构建 workspace packages 后完成。

## 2026-11-21 比特浏览器完整指纹表单

新建与编辑共用 `/browser/add` 的 `browserFingerPrint` 字段集，覆盖内核类型/版本、
UA、WebRTC、地理位置、显示语言、分辨率限制、噪声、端口保护、设备信息、
TLS 特性和插件指纹。表单的“默认”不发送字段；经纬度、端口白名单、Host IP
和数值区间在前后端分别校验，编辑仍只提交变化键。

- 比特浏览器适配器 37 项 Rust 回归通过，其中创建用例核对全部新增字段到请求体。
- 指纹边界及设置 JSON 键往返 Rust 用例 2 项、desktop-v2 表单规则 8 项通过。
- `cargo check --release`、desktop-v2 无产物 TypeScript、改动文件 ESLint、
  Prettier、Rustfmt 和 Vite 构建通过。

未运行真实比特浏览器 API，未修改真实厂商环境；表单布局只做代码与构建检查，
未做原生 WebView 截图验收。

## 2026-11-21 desktop-v2 两级代理选择器

新建、编辑、快捷换绑、批量分配和批量创建使用同一套选择器。
主程序代理保留在顶级，代理池从顶级进入二级，列表不提供直连选项。

- 选择器 DOM 回归 5 项通过，覆盖按需分页、返回保留搜索、混合多选、失败重试和能力门禁。
- CloakBrowser 表单 4 项、批量/Profile 代理池契约 Node 回归 25 项通过，覆盖端点回显、提交与原生代理引用。
- desktop-v2 无产物 TypeScript 和改动范围 ESLint 通过；未执行构建、图像检查或真实代理启动。

## 2026-11-21 Graph 邮件本机已读

desktop-v2 的 Graph 阅读器按邮箱和目录保存本机已读标记，并应用于列表筛选和未读计数。
设备授权源码请求 `Mail.Read`。正文载入后的自动标记和批量标记只更新本机记录。

- 阅读器 DOM 回归 7 项通过，覆盖重新打开、批量标记、本机筛选、目录隔离和 IMAP 写入确认。
- 邮箱领域 Node 回归 18 项及插件 Vitest 237 项通过。
- desktop-v2 和邮箱插件无产物 TypeScript、定向 ESLint 检查通过。

验证使用受控夹具，已安装包的设备授权与真实 Microsoft 邮箱尚待验收。

## 2026-11-21 CloakBrowser Profile 启动与表单修复

Rust 的持久化 Profile 包含 `proxy_id`。启动时直接发送整条记录，导致 Node 严格解析拒绝，
原生层将配置格式错误误报为内核绑定不一致。启动和离线快照现在使用统一的运行载荷编码，
保留固定内核绑定，代理库 ID 只在 Rust 侧使用。CloakBrowser 新建与编辑只准备自己的表单草稿，
不调用 ShardBrowser 指纹库，编辑直接读取已绑定的内核版本。

- 只读检查两条本机 CloakBrowser Profile，旧载荷均被现有 Node 运行组件拒绝，移除 `proxy_id` 后通过记录解析、受管缓存路径与二进制 `--version` 校验。
- 定向 Vitest 5 个文件、158 项通过，含 2 项 CloakBrowser 表单回归。表单规则与内核响应解析 Node 测试 13 项通过。
- desktop-v2 无产物 TypeScript、改动文件 ESLint、Prettier 和 Rustfmt 检查通过。

本轮未编译、运行 dev 或启动实际浏览器会话。新增 Rust 边界回归待运行。

## 2026-11-21 desktop-v2 关闭主窗口后保留 Dock 图标

macOS 点击关闭只隐藏主窗口并保留 Dock 图标。系统发出 Tauri `Reopen` 事件时，
隐藏的主窗口重新显示并获得焦点。菜单栏图标也可重新打开窗口。
窗口配置与权限检查 3 项通过，desktop-v2 无产物 TypeScript、设置页定向 ESLint 和 Rustfmt 检查通过。
本轮未编译或运行 dev，Dock 图标显示和点击恢复待原生验收。

## 2026-11-21 desktop-v2 邮件正文与自动已读

邮箱管理与 Vinted 账号池共用的阅读器在页面内按应用主题渲染 HTML 正文。
打开邮件后按详情和服务端写入结果同步已读状态。写入失败时保留正文，并提示检查邮箱授权。

- 阅读器 DOM 回归 6 项通过，覆盖正文结构、纯文本回退、安全过滤、确认后更新、权限失败和关闭后的迟到响应。
- 邮箱适配器及领域 Node 回归 18 项通过，邮箱插件 Vitest 237 项通过。
- desktop-v2 无产物 TypeScript、改动源码定向 ESLint 检查通过。

本轮使用受控夹具验证，真实 Microsoft 邮箱与原生 WebView 尚待验收。

## 2026-11-21 desktop-v2 主窗口关闭到系统托盘

Windows 和 macOS 的 v2 主窗口在 Tauri `CloseRequested` 事件中拦截关闭并隐藏。
Windows 通知区域与 macOS 菜单栏中的 Raccoon 图标可恢复主窗口。「设置 → 通用」提供主动退出入口，并在退出前检查未保存的编辑。

macOS arm64 和 Windows x64 的 Cargo 锁定依赖解析均包含 Tauri `tray-icon` 特性。
窗口 chrome 与权限的 Node 检查 3 项通过，desktop-v2 无产物 TypeScript、设置页定向 ESLint 和
修改的 Rust 文件 rustfmt 检查通过。本轮未执行编译或启动 dev，托盘图标显示、窗口隐藏及恢复待原生验收。

## 2026-11-20 Vinted 账号池完整关系表格

账号池 desktop-v2 表格改为账号、登录方式、邮箱、手机、地址、状态、余额、收款账户、关联配置、
创建时间和操作 11 列。账号列提供密码遮挡与眼睛显隐，创建时间提供绝对时间和相对时间。
邮箱列接入邮箱管理关联与读信，手机列接入 SIM8 选号、验证码读取和解除，地址列接入 VInted helper
已保存地址选择、替换和解除，关联配置列显示当前与其他 Workspace 的 Profile 名称并限制写操作范围。
表格采用弹性列宽和内部横向滚动，操作统一使用带 Tooltip 的图标按钮。

- 账号池页面 Vitest：5 个文件、17 项通过，覆盖完整列顺序、密码显隐及失焦遮挡、绝对/相对创建时间、
  Profile 关系投影、邮箱/SIM8/地址操作路由、地址来源变化拒绝和分页。
- 账号池插件地址/邮箱能力 Vitest：2 个文件、81 项通过。
- vinted-accounts 领域 Node 回归：20 项通过，覆盖筛选、分页、关系查重、财务观察和 Workspace 生命周期。
- desktop-v2 无产物 TypeScript、账号池页面及领域定向 ESLint、改动源码 Prettier 检查通过。

没有执行应用或插件 build、打包发布、Rust 编译/测试、截图、图像验证或真实邮箱/SIM8/Vinted 请求。
收款账户、余额和 Profile 登录状态仍展示插件已保存的观察数据，页面不会把观察记录描述为实时状态。

## 2026-11-20 VInted helper 目录改名与源码引擎加载

插件源码目录由 `plugins/address-generator` 改为 `plugins/vinted-helper`，安装 ID、包名、
权限和地址存储身份保留；更新 workspace 锁文件、跨插件测试和 Rust 安装夹具的目录引用。
debug 源码模式直接运行 TypeScript Worker，并从已安装依赖解析 PDFium WASM；编译入口和安装包
仍读取生成的 Worker 与六段 WASM，由客户端显式传入资源绝对路径。
加密包 bootstrap 原本已设置包目录环境变量，未因此修改宿主运行代码。

- 直接 Vitest：15 个文件、92 项通过，包含新增的 3 项真实 Node 子进程运行检查。
  修复前，源码 Worker 加载和安装资源路径检查均失败；修复后确认无 `dist` 资源的源码加载、
  非工作区 cwd、真实 PDF → A6，以及安装资源缺一段时拒绝而不回退工作区依赖。
- helper 页面 DOM 交互：2 个文件、9 项通过。
- 实际源码 manifest 扫描：仅发现一个 `studio.address-generator`，入口位于新目录，
  显示名称为 VInted helper、版本为 1.3.0。
- 插件和 desktop-v2 无产物 TypeScript、定向 ESLint、Rust 安装夹具 rustfmt（edition 2024）通过。
- 独立只读复核未发现本轮确定性重要问题。

安装资源检查使用源码桥接 Worker 夹具，没有构建最终加密包；不能替代实际发布包、
Tauri 重启、原生另存为或打印验收。未执行插件/应用构建、打包、发布、Rust 编译/测试或图像验证。
本地 debug 需完整重启 `tauri dev` 重新扫描改名目录；正式应用仍需安装携带完整资源的新插件包。

## 2026-11-20 VInted helper 工具布局与上传即提取

修复原上传入口只创建“待处理”记录、未实际调用提取的问题。helper 调整为左侧地址/面单两类工具，
地图和地址库归在地址分类内；面单选择或拖入后直接处理，移除手动开始、任务状态表格、统计和大段说明，
边距与裁剪收进选项。成功后读取并校验 PDF 缓存，再关闭插件会话；分类切换保留下载结果。

- 新增 DOM 交互回归：2 个文件、9 项通过。覆盖选择与拖入即提取、原生保存参数、批量失败隔离、
  当前参数重试、取消/卸载与迟到会话清理、重复上传阻断、损坏结果拒绝、分类切换保留及文件数上限。
  自动提取用例已在旧实现上失败，确认旧入口没有发起提取调用。
- 插件、面单公开契约、传输/下载适配器与配置迁移直接 Vitest：14 个文件、89 项通过。
- 原地址目录/地图/资料/关联 Node 回归：16 项通过。
- desktop-v2 无产物 TypeScript、改动页面/测试的定向 ESLint、改动源码和模块文档的 Prettier 检查通过，
  定向 diff 空白检查无错误。
- 独立只读复核未发现本轮确定性重要问题。

本轮仅修改前端源码、交互测试与相关文档；未执行插件或应用 build、打包、发布、Rust 检查、
截图、图像验证、原生 WebView 或真实面单打印验收。

## 2026-11-20 VInted helper 本地面单提取

地址生成器显示名称改为 VInted helper，保留 `studio.address-generator` 身份与原地址数据。
新增本地 PDF → A6 提取器、独立 Worker 任务、分块传输、逐页报告、批量页面与原生另存为源码。
提取器参考 nexus-cart 的 Form 识别和墨迹测量算法；未引入 Python 服务、OCR 或面单第三方上传。

- 插件、公共面单契约、前端传输与保存适配器、通用配置迁移直接 Vitest：14 个文件、89 项通过。
  合成 PDF 覆盖 A6 尺寸、原始文字、独立 Form 隔离、整页回退、旋转/CropBox、毫米裁剪、
  多候选拒绝、空白/损坏/超大页面/超页数；任务覆盖顺序、取消、过期、迟到响应和下载完整性。
  另用真实合成 PDF 验证上传至结果读取的严格参数投影，并启动独立 Worker 夹具验证诊断不混入协议 stdout。
- 原地图、资料与账号关联 Node 回归：16 项通过。
- desktop-v2 与插件无产物 TypeScript、定向 ESLint、改动文件 Prettier、`git diff --check` 通过。
- 新增原生保存模块通过 rustfmt；已编写哈希/文件名验证与文件保存测试，但按仓库约定未运行 Rust 测试或编译。

未执行插件/应用构建、资源打包、发布、截图、图像验证、真实面单打印、原生另存为交互、
Windows 或 macOS 安装验收。Worker 打包资源和原生命令的实际运行仍需后续安装验证；
直接提取器测试不等于这些检查已经通过。

## 2026-11-20 Vinted 账号池紧凑表格与分页

账号池主表默认缩减为账号、验证码、状态、Profile 绑定和余额五列；低频邮箱、手机号、地址关系操作移入行菜单，观察、编辑、复制密码和删除继续使用 UI Kit 图标操作。表格数据列使用 `minmax(0, fr)` 弹性轨道，无固定像素列宽。页脚改用单行账号分页器，加载时保留结构并禁用选择与翻页。

- 账号列表 Node 测试：5 项通过，覆盖紧凑列筛选、组合筛选、排序、分页边界与跨页选择。
- 账号分页组件 Vitest：2 项通过，覆盖单行结构、页码文本、图标操作、空结果与加载禁用状态。
- desktop-v2 无产物 TypeScript、账号页定向 ESLint、改动文件 Prettier 和 `git diff --check` 通过。

未执行应用或插件构建、Rust 检查、截图、图像验证或真实账号/邮箱请求。

## 2026-11-20 商品分页与插件操作栏

商品管理页的列表页脚改为稳定的单行结构：总数与当前页在左侧，每页条数和上一页/下一页图标按钮在右侧。请求加载或失败时保留页脚、隐藏旧总数并禁用分页；删除末页最后一件商品后，以服务端返回的有效页码为准。AI 导入和发布历史弹窗复用同一分页组件。
商品管理、AI 生图、Vinted 监控和插件中心的行内操作改用带 Tooltip 与无障碍名称的语义图标按钮；确认、授权、禁用和菜单逻辑保持不变。

- 商品页面/适配器直接 Vitest：3 个文件，23 项通过。
- 共享货源适配器直接 Vitest：4 个文件，13 项通过。
- AI 生图页面直接 Vitest：3 个文件，11 项通过；Vinted 监控 `node:test` 合约：7 项通过。
- 插件页面与共享图标定向 ESLint、desktop-v2 无产物 TypeScript、改动文件 Prettier 检查通过。

未执行应用或插件构建、打包发布、Rust 检查、截图、图像验证、原生 WebView 联调或真实上游请求。

## 2026-11-20 desktop-v2 插件 Card 与单行筛选

插件中心和九个专用业务页共用 ShardX Card。筛选保持单行，窄窗口只在筛选栏内横向滚动；
独立与嵌入式 AI 生图历史共用全宽筛选，搜索占剩余宽度。未修改插件 RPC、存储或提示词源码。

- 直接 Vitest：商品管理 21 项、AI 生图页面 11 项与领域 116 项、共享货源 11 项通过。
- 直接 Node 测试：商品监控、代理池、SIM8、邮箱、地址和账号池共 110 项通过。
- desktop-v2 无产物 TypeScript、插件页面目录 ESLint、改动文件格式检查通过。
- Tailwind 静态检查确认共享 Card、单行布局和定宽控件的关键类可生成 CSS；全量主题检查仍有既有的 `from-image`、尺寸及 token 规则问题。
- AI 生图四个提示词源码的 SHA-256 与此前迁移记录一致。

未执行应用或插件构建、打包和发布、Rust 检查、原生 WebView 联调或图像验证。

## 2026-11-20 商品管理 desktop-v2 迁移

商品页新增独立 v2 路由，沿用公开商品协议和宿主 RPC。覆盖分层筛选、商品列表、修订号写入、
图片分块、CSV/JSON 导入、AI 草稿入库和只读发布历史。未修改商品插件协议或存储格式。

- 商品 v2 页面/适配器与公共契约：直接 Vitest 3 个文件、21 项通过。
- 商品插件后端：直接 Vitest 7 个文件、150 项通过。
- AI v2 适配器与入库回归：直接 Vitest 11 个文件、116 项通过。
- desktop-v2 与商品插件无产物 TypeScript、定向 ESLint 和源码格式检查通过。

未执行插件或应用构建、安装联调、Rust 检查、截图及图像验证，也未打包或发布。

## 2026-11-19 插件控件、邮箱批量操作、AI 生图与筛选分层

按用户本轮最新指示，后续不执行插件 build 或图像验证。本轮只做源码、协议、文本呈现、
状态生命周期和静态检查；没有启动浏览器、截图、付费模型或真实邮箱/SIM8 请求，
没有执行应用构建、Rust 编译/测试/Clippy、打包或发布。

源码变更包括 SIM8 局部主题边框、邮箱 TXT 导入/含凭据导出、多邮箱向 Vinted 本地建档、
三类重复检查和事务内确认，以及 AI 生图的完整 v2 页面、严格 API、分块传输、后台商品入库。
账号、代理、SIM8、邮箱、地址和 AI 筛选区均检查并按搜索 Input / 枚举 Select / 操作分层；
插件中心的搜索已受 PageHeader 限宽，已安装/商店是业务 Tabs，未改成筛选控件。
图标仅形成插件自主声明方案，尚未更改公共契约或侧栏渲染。

| 实际检查                                           | 结果                                                           |
| -------------------------------------------------- | -------------------------------------------------------------- |
| AI v2 领域/API/状态/入库/参考图直接 Vitest         | 11 个文件，115 项通过                                          |
| AI 编辑器完整文本、EXIF 字段及共享图片资源生命周期 | 2 个文件，7 项通过；仅服务端文本标记与资源计数，不渲染图片     |
| AI 原有场景、手机实拍、自动场景纯字符串测试        | 3 个文件，24 项通过；包含 100 个场景和超长原文保留             |
| 地址插件及配置迁移直接 Vitest                      | 8 个文件，71 项通过                                            |
| v2 地址/SIM8/邮箱/账号 API 与邮箱关系直接 Node     | 74 项通过；包含当前并行账号改动的新增检查                      |
| 邮箱插件完整直接 Vitest                            | 13 个文件，237 项通过                                          |
| 账号池插件完整直接 Vitest                          | 22 个文件，530 项通过                                          |
| 邮箱插件和账号池测试工程无产物 TypeScript          | 通过                                                           |
| SIM8 控件静态检查                                  | 17 处 Input/Textarea/Select 框体均有局部主题边框，TSX 解析通过 |
| AI 四个提示词源码 SHA-256                          | 与迁移前记录全部一致，未删减或改写                             |

AI 的测试通过独立 Vitest 配置直接运行，邮箱/账号/地址插件通过根 Vitest 直接指定目录运行，
不调用根 test/typecheck/check 脚本。pnpm 工具调用使用
`pnpm_config_verify_deps_before_run=false`，避免执行前隐式安装或构建。
本轮 AI、邮箱、SIM8、地址、代理及账号筛选组件的定向 ESLint 通过，不将此结果扩展为全仓 lint。
最后两次 TS 检查使用 `pnpm --dir apps/desktop-v2 exec tsc --noEmit --types node,vite/client`，
其中一次另带 `--customConditions development`，均无诊断。早期根工具链及并行改动期间曾出现
指纹 mock 的 BlobPart、更新模块依赖和未完成的账号测试文件诊断；不将这些早期快照与最终
desktop-v2 自身工具链的检查混为一谈，也未为本任务重写相应业务模块。

只读审查发现本地多图串行上传在弹窗关闭或排队项被移除后仍可能继续启动下一张；
现已把本地和来源图传输统一为每次启动前核对页面存活与选择成员的队列。
另增加 3 项受控异步检查，覆盖队列开始前已关闭、首张等待中关闭，以及移除尚未开始的图片；
最终 AI 页面检查为 3 个文件、10 项通过。后续定向 ESLint 与同一 desktop-v2 无产物 TS 再次通过。
本轮修改源码与相关文档的 Prettier 检查通过，文档范围 `git diff --check` 无空白错误。

TXT 导出入口只表示发起下载，原生 WebView 的下载落盘尚未验证。地图使用构建注入的浏览器 Key，
真实授权/计费请求未验收；AI 的原生运行、真实服务商、系统下载目录与 Windows 也未验收。
SIM8 边框及筛选的最终视觉效果按用户要求未做图像验证。

## 2026-11-19 地址生成器地图选点与构建 Key

地址插件源码升级至 1.2.0，移除 Overpass/OSM 生成路径及网络域名，v2 使用 Google Maps
直接选点并生成 firstname、lastname、username 和地址资料。逐字段复制、保存、CSV、
账号关系和重复保存使用规范身份均已接入源码。已保存历史地址不删除。
`VITE_GOOGLE_MAPS_API_KEY` 由主程序前端构建注入，不提供用户 Key 表单、不经 RPC 传给 Node 插件。

上述 71 项插件测试和 16 项地址前端 Node 测试通过；插件无产物 TypeScript 和定向 lint 通过。
在用户追加“后续不再 build 和图像验证”之前，已执行一次地址插件单独编译，
并使用受控 Google SDK/IPC 检查亮暗主题、逐字段复制、保存失败保留、去重、分页、
CSV、账号关联及 960px 列表布局；之后未重复执行 build 或图像验证。
测试专用 1443 端口服务已停止。受控 SDK 结果不证明真实 Google Maps 或原生 WebView 连通；
应用构建、Rust、真实地图服务和双平台验收仍未执行。

## 2026-11-19 desktop-v2 标题栏与重复顶部留白

用户截图仍显示白色系统标题栏和前端额外的 38px 顶部留白。排查正在运行的进程与
Cargo 构建指纹，确认父 Tauri CLI 启动于 14:29，窗口 Overlay 配置在 14:42 修改；
15:44 启动的 Rust 子进程所用 `TAURI_CONFIG` 仍只有 v2 入口等旧覆盖项，缺少
`app.windows`。此前浏览器受控 IPC 检查没有覆盖这条原生配置缓存路径。

Rust 现在在窗口创建前将编译时嵌入的 v2 主窗口 chrome 应用到生成的 context，
限定 v2 标识与主窗口，保留尺寸、可见性及其他窗口。前端继续使用上游 38px
红绿灯区域，不额外叠加布局补丁。

实际检查：新增启动接线检查先失败、修复后与配置/拖动检查合计 8/8 通过；
改动测试文件的 ESLint、改动 Rust 文件的 Rustfmt 通过。新增 3 项 Rust 行为测试
覆盖旧 v2 配置恢复、窗口状态/其他窗口保留及旧版/Preview 入口隔离，尚未运行。
本轮未执行应用构建、Rust 编译/测试、原生重启或 macOS/Windows 外观验收。
配置变化应完整退出并重启父 `tauri dev`，前端 HMR 或单独重启 Rust 子进程不足以
保证加载新配置。

## 2026-11-19 desktop-v2 desktop:dev 数据库初始化修复

启动日志显示 v2 Vite 服务与 Tauri 命令均已启动，原生 setup 随后在 SQLite
schema 检查中退出。v2 Tauri 配置此前继承旧桌面端的应用标识，使两者解析到同一
应用数据目录；旧数据因此被 v2 的独立 schema 校验拒绝。为 `tauri.v2.conf.json`
设置独立的 `com.raccoon.desktop` 标识后，v2 使用自己的 `v2/raccoon.sqlite`，
既有目录保留原样，Preview 保持自己的标识。

按本地工具链约定，未重新启动 Tauri 或运行 Rust 构建。配置解析、Rust 重启、
macOS/Windows 启动及已有 v2 数据目录行为尚未重新验证。

随后直接复跑指定命令，确认新的启动失败原因是 Vite 无法绑定 `127.0.0.1:1420`，
该端口已被旧开发服务占用。v2 Vite 与 Tauri `devUrl`/开发 CSP 现已同步改用
`127.0.0.1:1422`，与旧桌面开发服务分离。端口配置静态核对完成，Tauri 原生启动
仍需运行命令验证。

再次运行时发现 `1422` 已有 desktop-v2 Vite 服务，Tauri 又尝试启动第二份 Vite，
因此仍因端口占用退出。before-dev 命令现在先检查现有页面的模块入口是否为 v2，
验证成功后复用该服务；空闲端口则启动新的 Vite；其他应用占用时给出明确错误。
新增 Node 用例验证 v2 与旧版页面入口识别。

## 2026-11-19 BitBrowser 默认接入与启动引导

比特浏览器改为常开默认 Provider：`ConnectionStore` 在初始化时建立
`builtin-bitbrowser` 并恢复启用，其他实验接入仍在实验室手动开启。工作区默认优先选择比特，
本机 API 不可达时探测返回可操作的不可达状态，配置页显示启动/重试引导，
`browser_bitbrowser_launch` 调用本机官方应用并在超时后给出明确错误。

创建改走文档的 `/browser/add`；缺失默认分组时依次使用已有 `Raccoon` 分组、第一个分组或
新建 `Raccoon` 分组。表单新增 BitBrowser 自己的 Fingerprint 标签，映射平台、GPU、
硬件、屏幕、噪声、启动参数和随机指纹，空值不下发；契约与 Rust 均做边界校验。

实际执行并通过：

- `packages/contracts` BitBrowser 指纹契约 Vitest（10 项）。
- desktop-v2 定向 TypeScript 检查，除既有 `src/raccoon/plugins/**` 缺文件和隐式 `any`
  诊断外无新增错误；定向 ESLint 与 Prettier 通过。
- desktop-v2 `controller.test.ts`（17 项），含默认选择比特与历史偏好优先。
- desktop-v2 `profile-form-model.test.ts`（8 项），含 Bit 内核/屏幕成对校验与标签归属。
- Rust 改动文件 `rustfmt --check` 通过。
- 新增 Rust 单元用例：离线探测返回可操作的不可连接状态、`coreVersion` 与自定义时区
  `timeZoneOffset` 只进入变更字段；尚未执行 `cargo test`。

未执行 Rust 编译/测试/Clippy、真实 BitBrowser 登录与本地 API、真实环境创建/启停/删除、
macOS 应用启动实测或 Windows 验收。因此“可调用”仍不等于已完成真实厂商联调。

## 2026-11-19 desktop-v2 代理池页面重构

新增 `apps/desktop-v2` 专用代理池页面与 Raccoon 插件 RPC adapter，页面沿用 ShardX UI Kit，
通过 `plugin_call` 调用 `studio.proxy-pool` 的 `proxy.provider` 能力。网页预览库存明确标注为
示例数据。页面在读取库存前校验所有实际使用的方法；接口不完整时引导更新插件。插件服务端
协议保持当前公开 `proxy.provider` 契约，不保留旧版桌面页面或 0.1 IPC 适配。

实际执行并通过：

- `plugins/proxy-pool` TypeScript `--noEmit` 与插件独立构建。
- 代理池插件 Vitest：12 个文件、139 项通过。
- 插件进程 RPC transfer 与 proxy resolution 专项：2 个文件、25 项通过，覆盖真实 Node 子进程、
  插件私有目录重启后的传输回执/代理读取及代理连接解析。
- desktop-v2 代理池边界解析与页面方法门禁：2 个文件、4 项通过。
- 代理池页面、adapter、插件入口相关 ESLint 与 Prettier 检查，以及模块文档 `git diff --check`。

desktop-v2 全项目 `tsc --noEmit` 未通过：现有 `realFingerprints.ts` 有 `Uint8Array<ArrayBufferLike>`
与 `BlobPart` 类型不兼容；多个既有测试文件缺少 Node 类型声明并有严格空值诊断。本次没有为此修改
无关配置或测试。未执行 UI 浏览器/E2E、应用构建、Rust 编译/测试/Clippy、真实代理网络、Windows
或桌面包验收；插件 RPC 测试不等于真实浏览器代理联调。

## 2026-11-19 desktop-v2 CloakBrowser Fingerprint 标签与基础元数据

CloakBrowser 表单补齐 ShardBrowser 的 Fingerprint 标签页结构与基础资料字段：
Basics 增加标签和颜色，代理出口匹配、时区、语言、种子和尺寸移入
Fingerprint，不再以属性行混放。Fingerprint 复用 ShardBrowser 的分组标题、两列字段网格、
开关和帮助文案节奏，但不读取指纹库。指纹字段变更归属 Fingerprint，标签归属 Basics，
标签页错误标记按字段归属显示。

颜色和标签关系写入可选 `settings.shardbrowser._meta`；Rust 草稿校验相应允许
CloakBrowser 携带该字段。该字段只含 `navigator.platform` 与元数据，不进入 Cloak 启动参数。

实际执行并通过：

- desktop-v2 无产物 TypeScript 检查。
- desktop-v2 全量 ESLint、`check:errors`。
- desktop-v2 `check:classes` 新增文件 0 无效类名、0 未声明属性、0 离刻度间距。
- desktop-v2 `check:kit`（390 项测试）与 4 项定向 Node 测试（标签页与字段归属）。
- mock 预览中临时挂载 CloakBrowser 表单，截图核对 Basics 与 Fingerprint 的分组、
  两列网格、开关和 Footer 节奏。
- 改动文件 Prettier 与 `git diff --check`。

未执行 Rust 编译/测试/Clippy、真实 Tauri 创建、标签 SQLite 触发器联调或真实界面截图验收。

## 2026-11-19 desktop-v2 CloakBrowser 共享 Profile 表单

CloakBrowser 的创建与编辑改为复用 ShardBrowser 的 `ProfileFormDialog` 大型弹窗、
固定标签栏、属性行、提示位和保存栏，只保留 Basics / Proxy；Provider 属性替换
ShardBrowser 的指纹字段，不再挂载第二套独立网格弹窗。内核、种子和 Provider 绑定的
只读边界，以及代理、激活阻断和创建结果待核对规则保持不变。

实际执行并通过：

- desktop-v2 无产物 TypeScript 检查。
- desktop-v2 全量 ESLint 检查。
- desktop-v2 `check:errors`（错误对象未直接进入 toast）。
- desktop-v2 `check:classes`：0 个无效类名、0 个未声明自定义属性、0 个离刻度间距；
  仍有 10 个既有数字尺寸提示和 5 个既有 token 提示，均不在本轮新增文件。
- desktop-v2 `check:kit`：UI Kit TypeScript 检查通过，43 个测试文件、390 项测试通过。
- 直接 Node 测试 23 项全部通过，覆盖 Provider 标签、Cloak 字段校验、变更归属、
  CloakBrowser 内核/授权响应解析、Provider 选择、授权阻断、免预装内核创建条件、
  Workspace 切换和既有 controller 行为。
- 改动文件的 Prettier 检查与 `git diff --check`。

未执行应用或 Rust 构建、Rust 测试、Clippy、真实激活码/内核下载、真实启动与代理、
应用重启恢复、Windows 和打包验收；也没有在真实 Tauri WebView 中做截图级视觉验收。
不能把上述检查记为真实联调通过。

## 2026-11-18 desktop-v2 CloakBrowser 接入

实验室新增 CloakBrowser 启用、明文激活码回显、内核检查/下载/删除和 Profile 全生命周期
前端适配；CloakBrowser 使用独立 Provider 表单，隐藏仅属于 ShardBrowser 的指纹、
书签和扩展入口。授权状态接口增加明文 `key`，SQLite 存储格式不变。

实际执行并通过：

- desktop-v2 无产物 TypeScript 检查。
- desktop-v2 全量 ESLint 检查。
- desktop-v2 `check:errors`（错误对象未直接进入 toast）。
- 直接 Node 测试 20 项，覆盖 CloakBrowser 内核/授权响应解析、Provider 选择、
  授权阻断、免预装内核创建条件、启用后 Workspace 切换及既有 controller 行为。
- desktop-v2 全量 Node 测试 135 项中 122 项通过、13 项失败。失败与上一轮相同，
  均来自上游测试读取尚未迁入 `apps/desktop-v2` 的 `src-tauri` / `team-server`
  源文件；新增的 CloakBrowser 与 controller 测试全部通过。
- `license_store.rs` 与 `license_store_tests.rs` 的 rustfmt。

未执行应用或 Rust 构建、Rust 测试、Clippy、真实激活码/内核下载、真实启动与代理、
应用重启恢复、Windows 和打包验收。CloakBrowser 当前运行会话只保存在内存，
重启后运行窗口可能被观察为 `stopped`；不能把上述检查记为真实联调通过。

## 2026-11-18 内部自动化源码接入

本轮新增 Rust 内部自动化服务，沿用 ShardBrowser 固定源码的 runner、CDP、
WASM、HTTP 与数据库步骤，接入 Raccoon v2 SQLite、Provider 会话、资源租约、
操作意图与中断核对。原生前端挂载上游自动化页面，增加连接隔离、事件过滤、
辅助窗口与 API 设置。HTTP/MCP 入口调用同一内部服务。

用户停止测试指令到达前，直接 Node 组合检查 33 项通过，涵盖原生客户端、
作用域、现有 Workspace controller 与 MCP 路由。browser-runtime 的启动参数、
runner 和生命周期三个文件 85 项 Vitest 检查通过。desktop-v2 与 browser-runtime
无产物 TypeScript 检查通过，自动化范围 ESLint 通过，MCP 包和锁文件格式检查
通过。Cargo 依赖解析、下载与 locked metadata 成功，静态命令清单核对包含
42 个命令，上游 68 个步骤均有分派，MIT 许可证与上游一致。

叫停前的受控 IPC 页面记录覆盖项目创建、编辑、画布拖动、保存、运行日志、
失败反馈、Workspace 迟到响应隔离、Helper 自动挂钩、运行核对确认及 API 设置。
1280×800、DPR 1、相同数据下，列表与编辑器各自 1026×786 的主内容区与导入的
上游预览截图均为 0 差异像素，比较不含侧栏。此结果只覆盖上述页面、数据和尺寸。
原生受控入口控制台无错误或警告，普通网页预览仍有缺少
`workbench_settings_get` mock handler 的警告。临时交互与像素记录位于
`/tmp/raccoon-automation-*-evidence.json`，这些受控响应不能替代真实 Provider 证据。

用户随后明确要求停止运行测试。收到指令后停止新增测试执行和浏览器验证。
最后的生产代码整合包含 owner-aware 操作核对与已知恢复问题修复，这部分
未重新运行检查。Rust 单元测试仅保留源码，未执行。Rust 编译、Clippy、构建、
打包、真实 Provider、Windows 和实际重启恢复均未验证。

最终恢复修复覆盖 update/delete/start/stop 在自身自动化租约内的结果核对，
以及运行快照串行持久化、已结束运行注册表回收和恢复后权威终态回读。

Wasmtime 41.0.4、wreq 0.15.3 和 wreq-util 0.1.0 用于保持 Rust 1.93 工具链，
相对上游依赖的区别记录在引擎来源说明。标准 CDP 输入的轨迹、触摸和流量行为
需要各 Provider 的实际证据，Firefox 和 Camoufox 仍有真实执行能力缺口。

## 2026-11-18 全局代理库与 Raccoon Preview 桌面构件

用户要求先完成业务，并明确授权构建 Preview。代理页沿用 ShardBrowser 列表、导入、
编辑与详情组件，通过 Raccoon 命令读写全局 SQLite 代理库。ShardBrowser Profile
通过 proxyId 选择、编辑和批量分配，使用量从全部连接读取。缺失代理阻断启动，
被 Profile 或待核对操作引用的代理拒绝删除。原生剪贴板支持导入、导出及复制。

实际执行 desktop-v2 TypeScript 检查、Vite 生产构建及 Rust release 编译，通过。
Preview 使用 `com.raccoon.preview` 独立应用标识，版本 `0.2.0-preview.1`，
包含 Node helper 与 browser-runtime。采用 macOS ad-hoc 签名，未做公证。
首轮 Tauri DMG 制作因临时卷繁忙失败，随后使用同一 .app 创建压缩 DMG。
包内运行时检查通过。应用直接启动保持运行并建立独立 v2 数据目录。

本轮按用户要求未新增或运行专项测试。真实第三方代理、出口一致性、浏览器登录态、
Windows 及系统签名/公证仍未验收。代理检测支持经代理的 HTTPS 请求与出口 IP，
UDP 尚未检测。Rust 编译保留 ShardBrowser 未使用导入和 AliasMode relay 字段警告。

## 2026-11-18 desktop-v2 ShardBrowser 原生命令接入

新增真实 Tauri 入口、Raccoon 数据 adapter、连接范围 Workspace、Profile 生命周期、
Folder 与实验室内核操作。创建未知结果保留操作 ID，重启读取待处理操作；已提交但
响应丢失的创建读回原 Profile。Folder 数据库改为 schema 4，以 connectionId
校验成员关系，保留旧数据库文件并拒绝自动升级。受管 Provider 补充启动字段映射、
跨进程锁、持久创建意图及状态核对。默认旧发行入口保留，v2 使用独立 Tauri 配置。

本地实际检查包括下列内容。

- 新增 domain controller 的 Node 测试 11 项通过，覆盖连接切换竞态、未知状态、
  已提交响应丢失、创建重放阻断及写失败。
- desktop-v2 完整 Node 测试 111 项中 98 项通过、13 项失败。失败均来自上游测试
  读取未引入的 `src-tauri` / `team-server` 源文件，涉及 `extUpdates`、密码与自动化
  拒绝文案、后端警告、epoch 写命令以及团队/同步协议。详细输出保留在本机
  `/tmp/raccoon-unit-tests.log`，这些测试不能计为通过。
- 公开 browser 契约与旧前端连接 adapter 的直接 Vitest 检查，2 文件、12 项通过。
- 旧前端 `tsc --noEmit` 通过。本次接入文件及相关 UI 文件 ESLint 通过。
- Playwright 使用已安装的 Chromium headless shell，1440×1000，验证真实前端入口下的
  受控 Raccoon IPC。创建、启动、停止、编辑、删除 Profile，创建/移动/改名 Folder，
  实验室启停保存、内核删除/下载，以及未保存设置离开确认均通过，未见应用控制台错误。
- 1100×800 的错误场景验证创建结果未知后禁止再次提交、刷新页面恢复操作和核对入口。
  测试 IPC 为受控响应，未访问厂商环境或真实内核。
- 提取实际 SQL 初始化语句，在临时内存 SQLite 验证同厂商跨连接 Folder 关系拒绝及
  删除 Folder 后保留 Profile。
- 13 个相关 Rust 文件通过 rustfmt 解析。全文件 rustfmt 格式检查仍报告导入源码及
  既有修改的格式差异，未批量重排。`git diff --check` 通过。

本次遵循仓库约定，未执行应用构建、打包、Rust 编译、Rust 测试或 Clippy。
真实 ShardBrowser 下载、启动、代理、应用重启、Windows、签名与发行安装验收仍待完成。

## 2026-11-16 v0.1.42 自动场景多样性

普通参考图任务不再将铁皮画、帆布画固定为靠墙摆放；新任务按商品类型和任务 ID 选取合理的家庭摆放与机位，批次多图请求包含逐张不同的场景要求。手动预设与重试快照保持原逻辑。AI 插件专项 21 文件、421 项通过；插件 `tsc --noEmit`、全仓 ESLint、涉及文件 Prettier、公开源码边界与 `git diff --check` 通过。全仓 Vitest 最终复跑 329 文件、4968 项通过，85 项跳过；首轮一项浏览器运行时 SOCKS5 测试遇到 `EPIPE`，单独复跑 31 项通过，最终全仓复跑亦通过。未调用真实生图服务商验证成片多样性，未执行应用或 Rust 本地构建。插件 `1.6.5` 单独编译、打包并从最终包启动握手，R2 包和完整索引均回读校验；详细 SHA-256 见[插件商店](25-plugin-market.md)。

## 2026-11-16 v0.1.41 验证码语音与衣柜快照

先新增发行版 CSP 同源资源和失败后重试用例，确认两项按预期失败，再修复并复跑
3 个定向文件、28 项通过。全量直接 Vitest 329 个文件、4966 项通过，
另有 6 个文件、85 项跳过；桌面和账号池 `tsc --noEmit`、全仓 ESLint、
涉及文件 Prettier、公开仓库边界及 `git diff --check` 通过。
修正先前 Foundation quality 报告的 `external-link.test.ts` 格式问题。
账号池 `1.5.3` 独立编译、打包、启动握手并确认 32 个方法包含
`vinted.accounts.orders.items`。R2 新包回读 SHA-256
`e2872f6f27619c8781fce4194ab9c87aa057a3fa2bdcda95f86521689834ee1c`；
线上完整索引仅升级账号池一项，其他 10 项保持不变，发布回读 SHA-256
`22d5e5984cc3374e3d4f2bdc7c0203d095db016d7f29fe204b2c7a557375c0d4`。
本地不构建应用或运行 Rust 编译/测试/Clippy；真实扬声器播放、Windows 安装
及三平台发行状态仍需以设备与 GitHub Actions 验证。

## 2026-11-16 v0.1.40 窗口表格修复

窗口表格、编辑回填和代理选择相关 Vitest 3 个文件、138 项通过；桌面
TypeScript `--noEmit`、涉及文件 ESLint 与 Prettier、公开仓库边界检查通过。
上轮全量 Vitest 4952 项通过、85 项跳过。本次不执行本地应用构建或真实
代理联网测试；三平台发行结果以 GitHub Actions 为准。

## 2026-11-16 v0.1.39 发布前检查

桌面 TypeScript `--noEmit`、桌面 ESLint、涉及文件 Prettier、`git diff --check`
及公开仓库边界检查通过。全量 Vitest 首次运行 4948 项通过、1 项超时、
85 项跳过；超时用例为本地账号池插件的 2000 地址分页压力测试，单独复跑
23/23 通过，负载下降后全量复跑 4949 项通过、85 项跳过。按用户要求，
本次不执行本地应用构建；三平台安装包与 Release 状态以 GitHub Actions
实际结果为准。

## 2026-11-16 AI 生图 EXIF 后置模板（本地开发）

新增可编辑相机模板，启用时上传参考图和生成结果转为 JPEG，并写入 EXIF；
新图片内部存储与下载目录副本沿用随机 IMG_#### 名称，旧 UUID 平铺文件可读。
AI 生图前后端专项 Vitest 43 个文件、768 项通过；全量 Vitest 327 个文件、
4944 项通过，另有 6 个文件、85 项跳过。桌面与插件 TypeScript noEmit、
涉及文件 ESLint 通过。插件本地编译、打包与启动握手成功；最终安装包中四个
WASM 文件均通过完整性验证，并从解包运行的插件实际上传 PNG、输出带模板的 JPEG。
未构建桌面应用，未调用真实生图服务商或验证 Windows、桌面 UI 与平台识别行为。

## 2026-11-16 验证码轮询解析修复（本地开发）

用用户提供的接码响应仅核对结构（未保存链接、token 或实际验证码）：
`data.code` 是带文字的四位验证码短信，另有 `code_time` 日期字段。
账号池与 SIM8 解析器现在允许明确标注的四位年份形数字，且不会把
`code_time` 当作候选；未标注年份仍排除。Email 等待可匹配点击前五分钟内
已到达的严格发件人/标题邮件。账号池、SIM8 与桌面账号相关 Vitest
45 个文件、901 项通过；全量 Vitest 325 个文件、4932 项通过，另有
6 个文件、85 项跳过。桌面与两个插件 `tsc --noEmit`、涉及代码 ESLint、
涉及文件 Prettier 均通过。未在真实桌面 WebView 中验证扬声器输出。

## 2026-11-16 AI 自动场景与商品入库（本地开发）

普通参考图生图改为结构化识图事实、本地自动摆放规则与精简手机随拍约束；成功记录通过应用级持久待办幂等导入商品库草稿。模型不再生成原图场景 prompt。入库失败保留记录，用户可重试复制，不重复调用生图模型。定向 Vitest 42 个文件、764 项通过；桌面和插件各自 `tsc --noEmit`、涉及文件 ESLint 与 Prettier 通过。插件 `1.6.3` 最终包已完成启动握手、方法校验和 R2 包/索引回读；未调用真实付费服务商验收视觉效果，未做应用或 Rust 本地构建。应用 `v0.1.38` 的三平台发行结果以 GitHub Actions 为准。

## 2026-11-16 AI 生图手机随拍提示词调整

私有 `studio.ai-image` 的做旧提示词加入个人卖家手机随拍基底。
识图已知商品时替换 `[PRODUCT]` 为商品名称；未识别时使用通用商品描述。
原有档位、视角优先级及商品成色保真约束保留。
定向 Vitest 5 个文件、101 项通过；AI 插件 TypeScript noEmit、
涉及文件 ESLint 与 Prettier 通过。未执行真实服务商生图、应用构建或发布插件。

## 2026-11-16 0.1.37 邮箱导入与双通道验证码

Vinted 账号池从邮箱管理分页读取全部邮箱，按邮箱地址预览重复并跳过，
新建记录保存空密码与原邮箱关联；窗口行新增 SMS / Email 独立等待，
Email 匹配 Vinted 发件人、标题、收信时间和六位验证码。
声音资源移至桌面静态音频目录，按渠道前缀及每位数字分段播放。

最终直接 Vitest 专项 12 个文件、214 项通过，涵盖跨登录方式重复判断、
窗口等待、语音和发行工作流。
桌面和账号池 TypeScript noEmit、涉及文件 ESLint/Prettier、
`git diff --check`、公开仓库边界检查通过。
账号池插件本地单独编译、加密打包，最终包启动握手含新增 RPC；
R2 新包回读 SHA-256
`df1d3ab0bae079950b301b5d91b1f91459d1b30adb87c3b12ba38511b4d39bbe`，
完整目录 11 项回读 SHA-256
`3b1e656e55fe695edc327e85902f7a63d2051751e965a5d6f7d42bca5ce37074`。
本机未执行应用构建、Rust 编译/测试、原生 WebView 音频、
真实邮箱收信、Windows 安装或签名验证；这些由发行 CI 与实际设备验收。

## 2026-11-16 0.1.35 原生测试失败与 0.1.36 修复

`v0.1.35` 已推送并触发发行任务 `43738481677`。Foundation quality 的 macOS
原生测试 465 通过、8 失败、5 忽略：失败均在 Ecom Agent 或窗口同步测试夹具
安装第一方插件时返回 `License(NotActivated)`，生产门禁本身未放宽。
新增仅在 `cfg(test)` 编译的测试签名租约生成器，以测试密钥签出绑定插件 ID
和设备公钥的租约；两个夹具在安装前显式准备租约，并保留未授权拒绝用例。
另新增跨插件测试租约拒绝测试。主程序版本改为 `0.1.36`；Rust 编译/测试/Clippy
仍由后续 CI 验证。本机只执行 Rust 格式检查。旧 `v0.1.35` 标签不改写。

11 个私有插件包已上传 R2 并逐包回读 SHA-256；目录在前后两次 guard 均未改变旧版
内容后才替换，发布后回读 11 项目录摘要为
`d32858f81e0936e5e98d2e0bbbb0bebc19d7c9da3873d1edcb6578dfe7238ee4`。
全部插件包最低应用版本 `0.1.35`，可在修复版 `0.1.36` 使用；
旧版本对象保留，插件源码没有提交。

## 2026-11-16 Raccoon 0.1.35 发行准备

主程序五处版本统一到 `0.1.35`；发行说明改为全量第一方插件激活与
插件中心页签。11 个私有插件的本地版本各递增补丁号，最低主程序为 `0.1.35`。
插件源码仍在 `plugins/` 忽略目录；本地构建 11 个插件，并在临时目录打包，
从最终加密包启动验证各自握手和方法列表。Ecom Agent 还通过最终包
离线读取 Vinted 分类资源。R2 原目录有 11 项；逐个检查新版本对象均不存在，
未覆盖旧对象。

本轮直接执行全量 Vitest：321 个文件、4,928 项通过；6 个文件、85 项按既有
环境门禁跳过，零失败。首次有 3 项失败，分别为插件最低核心版本断言和
发行工作流测试的旧 action 输入/说明断言；修订后全量重跑通过。
公开边界检查、桌面/Worker/测试 TypeScript noEmit 和全仓 ESLint 通过；
涉及发行的公开源码 Prettier 通过。Rust 编译、测试与 Clippy 交由桌面 CI，
本轮未在本机执行应用构建或打包。R2 上传和 GitHub Release 的实际结果在
完成远端回读/CI 后补记，不用预期结果替代证据。

## 2026-11-16 第一方插件全量授权与插件中心

把独立卡密租约从 SIM8 试点扩展到 11 个第一方插件：Rust 固定清单覆盖安装、包安装、
商店安装、启动、监督重试、插件 RPC 与 Agent gateway；第三方插件不因 `studio.` 前缀
被误判为付费。插件中心切换为“已安装 / 插件商店”视图，逐插件展示状态与激活入口；
未激活时阻断安装、更新和重装，卸载仍可用；批量更新跳过并报告未激活的已安装插件。
Worker D1 迁移为其余九个插件补齐月/季/年 SKU，保留原 SIM8 与 Ecom Agent SKU。

验证结果：Worker Vitest 12 项通过；插件中心专项 Vitest 9 项通过；Worker 与桌面
TypeScript noEmit 检查通过；涉及文件 ESLint 和 Prettier、`git diff --check` 通过，
`cargo fmt --check` 通过。远程应用 D1 迁移并部署 Worker；`/health` 返回正常，D1 查询
确认 11 个插件共 33 个套餐、每个插件 3 个套餐。未签发真实卡密。操作员发卡说明在
仓库外 `~/.config/raccoon/license-worker/ISSUE-CARDS.md`，权限 `0600`。

本轮按工程约定未执行 Rust 编译/测试/Clippy、应用构建或 DMG；未进行桌面 UI 浏览器 QA、
Windows、真实激活、卡网回调/续费、换机或包密钥保护验证。Worker 通过不代表桌面已发行版本
已启用此授权门禁，必须由后续应用发行承载 Rust 改动。

## 2026-11-15 SIM8 插件授权试点与远端 Worker

Cloudflare `raccoon-license` Worker 与独立 D1 已部署，迁移写入 SIM8 和 Ecom Agent
月/季/年 SKU。四项密钥只上传 Worker Secret，桌面内置公钥；
远端通过代理验证健康检查、SIM8 测试卡发放、签名兑换、租约验签、
刷新、撤销及撤销后的拒绝。测试卡对应的许可证已撤销。
本地 Worker 11 项测试与 SIM8、插件中心相关测试共 137 项通过。
SIM8 源码本地构建、`1.0.4.nexuspkg` 打包和最终包 27 方法握手校验通过；
未上传插件包，也未发行新的桌面应用。
桌面 Rust 宿主增加试点门禁与激活入口。`pnpm run desktop:build` 本机完成
macOS arm64 Release 编译，产出 `Raccoon_0.1.34_aarch64.dmg`（16.33 MiB）
和 `Raccoon.app`（21.19 MiB）。另运行 Worker 11 项测试、插件相关 71 项
Vitest、桌面与 Worker TypeScript noEmit、涉及文件 ESLint/Prettier、
`git diff --check`、`cargo fmt --check`，均通过；两项 Rust 授权专项测试通过。
`cargo clippy --lib -- -D warnings` 亦通过；远端 `/health` 经本机 SOCKS5
代理回读为 `{"ok":true}`。
本地构建未安装验证，未在真实桌面 UI 中兑换，也未验证 Windows、签名或公证；
Worker API 测试不能代替这些端到端验证。

## 2026-11-15 插件核验 Worker 本地联调

官方 C3 TypeScript Worker 模板生成于 `apps/license-worker`，接入根 pnpm 锁文件。
本地 D1 迁移成功，三个 Ecom Agent 套餐已写入；Wrangler 本地启动后，
使用临时生成的测试密钥完成发卡、设备签名兑换、刷新与同设备恢复，
三次有效请求返回 200，无效请求返回 403。
独立密码学测试 4 项、Miniflare D1 协议测试 6 项通过；
覆盖单次兑换、并发竞争、nonce 重放、异设备拒绝、撤销后刷新、
签名密钥损坏不消耗卡密和数据库故障返回 503。
Worker `tsc --noEmit`、ESLint、Prettier 通过；根 Vitest 配置已收录 Worker 测试。
冻结锁文件的离线解析通过；完整离线安装因本机缺少已有依赖
`@dotenvx/dotenvx` 的 tarball 未完成，不能据此声称全新机器安装已验证。
此节是部署前的本地联调记录；远端部署和 Desktop 试点门禁见本文首节。
卡网回调、续费和设备换绑仍未接入。
本地测试密钥和卡密只在忽略目录及 `/tmp` 中使用，未加入源码。

## 2026-11-15 插件中心批量更新

商店卡片增加“全部更新”，选择逻辑仅包含已安装且可更新的插件，
刷新商店目录后按顺序安装并分别报告失败。该阶段卡网售卡和未激活阻断仅完成
方案文档；后续增加了远端 Worker 和 SIM8 宿主试点门禁，见本文首节。
本轮不执行本地应用构建或 Rust 编译、测试、Clippy。
本地直接 Vitest 两个文件 7 项通过，桌面 `tsc --noEmit`、涉及文件 ESLint、
涉及文件 Prettier 与 `git diff --check` 均通过；未在真实商店下载/更新插件。

## 2026-11-15 0.1.33 发行失败复核

Desktop release `43678329736` 三平台原生测试和 Clippy 通过（macOS 两架构
均为 470 项通过、零失败），打包 action 均报 `pnpm exec tauri: Command "tauri" not found`。
追踪到 `pnpm runtime:stage` 中的 `pnpm deploy --legacy --prod`：CI 日志显示
暂存后运行 `pnpm rust:test` 会重装工作区并移除根开发依赖，桌面 Tauri CLI
亦不可用。发行流程在原生检查后、打包前显式用锁文件恢复全部依赖，
紧接着验证 CLI 可执行。本地未运行应用打包或 Rust 编译；三平台打包结果
仍需下一轮 CI 确认。

## 2026-11-15 0.1.32 发行失败复核

Foundation quality `43675816793` 的 JS、macOS 与 Windows 三项通过。
Desktop release `43675816786` 的 arm64/Windows 原生测试和 Clippy 通过，
随后 `tauri-action@v0` 误调用 npm，报 `tauri: command not found`；
工作流中的 `uploadUpdaterJson` 不是该 action 支持的输入。
x64 测试 469 项通过、1 项失败：加密归档在插件屏障前解密，
`replace_keeps_a_group_deleted_after_journaling_absent_on_commit_and_rollback`
等待 10 秒后断言失败。修复使用 pnpm CLI、正确的 action 输入，并只延长
该测试的屏障前等待；未在本地运行 Rust 编译、测试或应用构建。
新标签的安装包与正式 Release 仍需远端验证。

## 2026-11-15 窗口代理交互与 CI 失败定位

窗口编辑保留已选代理并提供未占用筛选，SIM8 号码池增加未占用筛选；
直连窗口启动前要求二次确认，窗口代理列读取出口和上次检测状态。
桌面相关 4 个 Vitest 文件 145 项通过，桌面 noEmit、涉及文件 ESLint 与
`cargo fmt --check` 通过。未执行本地应用构建、Rust 编译、Clippy 或真实代理启动。

提交 `01b6f29` 的 Foundation quality 运行 `43671961196` 失败：
Prettier 报 4 个公开文件格式问题，macOS/Windows Clippy 在
`core/agent/observations.rs` 的六字段元组报 `type_complexity`。
Desktop release 运行 `43671961182` 的三个平台包任务同样失败于该 Clippy
检查，发布任务跳过。已格式化这 4 个文件并将元组改为具名结构；
对 Git 跟踪文件执行 Prettier 检查通过，Rust 格式检查通过。
本地未执行 Rust 编译或 Clippy，远程结果需下一次 CI 验证。

## 2026-11-15 邮箱写权限、危险确认与插件返回

邮箱插件 `1.2.0` 增加设备代码授权、同邮箱校验和令牌持久化恢复；
窗口与账号联系方式、邮箱关联、导入覆盖新增确认，插件间返回保留会话内
筛选、分页和滚动。浏览器内容审核与工具上架沿用本版业务实现。

| 检查               | 实际结果                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------- |
| 全仓直接 Vitest    | 323 个文件、4,981 项通过、9 项集成环境跳过、零失败                                                            |
| 受控浏览器         | 已有 Chromium 夹具验证隐藏与恢复页面；未操作真实平台账号                                                      |
| TypeScript         | 桌面、邮箱及跨源码映射 noEmit 通过                                                                            |
| ESLint / Rust 格式 | 公开源码 ESLint 与 `cargo fmt --check` 通过；未运行 Rust 编译、测试或 Clippy                                  |
| 插件包             | AI 生图 `1.6.1`、Ecom Agent `1.1.1`、邮箱 `1.2.0` 的最终加密包实际启动握手通过                                |
| R2                 | 三包、完整 11 项目录的 R2 和公开入口字节摘要回读一致，其余八项未改                                            |
| 清理               | 删除未跟踪的旧 Rust target、桌面 dist 和运行时 staging，共释放 2,239,848,448 字节；另清理两处生成的 Vite 缓存 |

发布回执和测试 JSON 位于 `.superpowers/sdd/2026-11-14-vinted-listing-tools/`，
精确版本及摘要见[插件商店](25-plugin-market.md)。没有本地构建应用、
真实微软租户授权、Windows 安装、真实代理或系统签名验收。
桌面安装包仍以 Release 矩阵与后续下载验证为准。

## 2026-11-14 工具上架、插件源码分离与生图重建

本轮实现独立内容准备、固定上架工具、页面分类优先和手动本地兜底，
账号主页、逐窗口登录和财务观察回填，以及独立账号检查入口。
图片和英文文案审核使用真实素材内容，发布窗口阶段不调用模型。
没有使用真实账号测试发布、发送消息或读取财务资料。
Jev 逐层分类推荐库已完成受控测试，用户确认入口尚未接入；
不将其描述成运行中自动选类的能力。

插件运行实现与提示词保留本机，`plugins/` 取消 Git 跟踪，`market/` 继续忽略。
公开契约提取到 `packages/plugin-contracts/`，主应用保留页面适配；
旧提交历史没有重写。独立公开源码副本不含插件源码或共享包构建产物。
两项子进程测试改为通过现有 source loader 读取 TypeScript，
验证不再依赖开发机已有的 `dist`。

| 检查            | 实际结果                                                                                                  |
| --------------- | --------------------------------------------------------------------------------------------------------- |
| 全仓直接 Vitest | 315 个测试文件，4,876 项通过、9 项既有集成跳过，退出码 0                                                  |
| 受控浏览器      | 使用已有 Chromium 执行自动化夹具；没有操作真实平台、代理或厂商窗口                                        |
| 无插件公开副本  | 冻结锁安装成功；2,555 项通过、78 项既有环境门禁跳过，零失败                                               |
| TypeScript      | 主工作区源码映射严格 noEmit 通过；公开副本七组 noEmit 通过，桌面源码映射检查使用 ES2022 库以读取 SDK 实现 |
| ESLint / 格式   | 主工作区全仓 ESLint、公开文件 Prettier 通过；公开副本全仓 ESLint 通过                                     |
| Git 边界        | `public:check` 通过，索引不跟踪 `plugins/` 或 `market/`                                                   |
| 最终插件包      | 四个包的内部摘要和独立启动通过；Ecom Agent 从最终包读取 2,916 节点分类资源                                |
| R2 / 公开入口   | 四个新包及完整 11 项索引回读摘要一致，其他七项与历史包保留                                                |

AI 生图独立场景做旧、参考图重建和卖家英文约束通过 738 项专项回归，
覆盖规划、队列、历史、重试与完整模型请求。复核修复了旧的“仅替换背景”限制，
以及明显做旧与局部特写的冲突。未调用付费模型，照片观感和真实卖家文案仍需实际生成验收。

升级恢复先保存原定稿、提交前基线与动作回执，再删除不兼容图状态；
未知提交先核对，不能获得新的发送或发布权限。
原生回归覆盖迁移、持久化失败、恢复优先级与观察强停止边界，
执行交给新增的桌面 Release 原生测试和 Clippy 门禁。
本地仅执行 Rust 格式检查，不以格式结果声称原生编译或测试通过。

四个插件于 18:16（Asia/Shanghai）完成对象存储发布，版本和摘要见
[插件商店](25-plugin-market.md)。主程序版本为 `0.1.31`；
应用安装包与签名由 GitHub Actions 产生，不能用插件发布或标签推送代替发行证据。
没有本地应用构建、打包或 Rust 编译、测试、Clippy。
也没有 Windows 安装、真实 CORS、真实模型计费或系统签名验收。
原始报告保存在 `.superpowers/sdd/2026-11-14-vinted-listing-tools/`。

## 2026-11-14 Vinted 业务补充与账号读取设计

继续完善业务方案，明确页面有效分类优先、本地分类仅兜底；
图片、文案审核和改写在无浏览器准备任务中完成，发布窗口阶段模型调用为零。
增加 current 主页回填、wardrobe 商品证据、钱包与收款账户的字段、网络及写入设计。
详细边界见[账号读取工具](49-vinted-account-read-tools.md)。

本轮实际检查：

| 检查           | 实际结果                                                                                    |
| -------------- | ------------------------------------------------------------------------------------------- |
| 本地商品 JSON  | 成功解析 2 项、pagination 与 code；未将真实商品、用户或银行样例复制到仓库                   |
| 商品状态       | 样例 status 为成色；未提供已售 closing action 证据，不声称已验证售出映射                    |
| 代码边界核对   | 现有浏览器请求限同源，账号观察 DTO 不接受主页/银行字段，审核目前发生在窗口启动后            |
| 文档链接       | 7 份文档的 91 处相对文件链接均存在                                                          |
| 分类产物完整性 | 原始与清洗后目录 SHA-256 均与前次一致，本轮未更改数据或清洗器                               |
| 浏览器机制资料 | MDN Using Fetch 返回 HTTP 200，核对 include、同源默认及跨域凭据规则；不构成 Vinted 集成验证 |

更新后的业务、分类、读取工具及技术设计已完成独立只读审阅，
没有发现实施前必须补充的重大问题。

这轮修改的是设计文档，没有实现新接口、修改运行契约、启动用户窗口、
读取真实财务资料或进行上架。没有构建、打包、执行 Rust 编译/测试/Clippy，
也没有因文档修改重复执行前次已通过的清洗器测试。
附件检查、文档链接与来源获取记录位于
`/tmp/raccoon-vinted-tools-design-20261114/`。

## 2026-11-14 Vinted 本地目录清洗与业务方案

用户提供本地 `catalogs.json`，本轮以此为唯一分类来源；原文件没有改动。
新增维护脚本 `scripts/clean-vinted-catalogs.mjs` 和规范资源
`plugins/sales-agent/resources/vinted/us-catalogs.json`。
保留分类 ID、名称、原有 `full_title`、非空限制与父子关系，
删除图标、空字段和可从祖先重建的路径。

| 检查           | 实际结果                                                                         |
| -------------- | -------------------------------------------------------------------------------- |
| 清洗产物       | 1,031,097 → 145,861 字节，减少 85.85%；2,916 节点、2,499 末级、最多 5 层         |
| 独立逐节点对照 | 全部 ID、顺序、父子关系、名称、`full_title` 与限制值一致；2,908 个非空路径可重建 |
| 摘要           | 原文件未变，来源摘要、分类内容版本与产物摘要均匹配                               |
| 直接 Vitest    | `scripts/clean-vinted-catalogs.test.mjs` 的 12 项通过                            |
| ESLint         | 清洗器和测试两文件检查通过，零告警                                               |
| Prettier       | 清洗器、测试与本轮业务文档检查通过；紧凑 JSON 按精确路径排除                     |
| 方案审阅       | 独立只读 builder check 未发现实施前必须补充的重大问题                            |

测试覆盖字段和树结构保留、同名分类、非空限制、禁止覆盖源文件、
错误输入保留旧产物和重复运行字节一致性；实现前先观察到缺少清洗器的失败。
本轮没有调用登录态 current、执行真实上架、发送真实模型请求，
也没有构建、打包、执行 Rust 编译、测试或 Clippy。

[业务流程](47-vinted-business-workflows.md)与
[技术设计](superpowers/specs/2026-11-14-vinted-listing-tools-design.md)属于待实施方案：
逐窗口掉登状态、Jev 分类、本地资源打包读取及固定上架工具尚未接入运行时。
不能将资源已生成或清洗测试通过描述为发行插件已具备这些功能。
清洗格式、完整摘要和重新生成命令见[分类数据](48-vinted-catalog-data.md)；
独立对照记录位于 `/tmp/raccoon-vinted-tools-design-20261114/catalog-audit.json`。

## 2026-11-14 Raccoon 0.1.30 与 Ecom Agent 修复

应用统一使用 Raccoon 名称与用户提供的浣熊图标。Ecom Agent `1.0.1`
修复模型设置保存异常，配套页面增加保存并测试、商品相对添加时间与上架次数、
执行窗口账号状态筛选及机器人图标。

真实页面复现了根因：模型地址为空或格式无效时，URL 格式校验仍继续执行
`new URL()`，使 `safeParse()` 抛出原生异常，保存处理器不能显示校验结果。
新增四项格式负例先失败，再加入安全解析检查后通过。
当前保存失败保留输入，测试先确认配置已保存，未保存凭据不会被用于测试。
生产插件入口的回归还验证了无效请求不覆盖旧配置，新 store 实例仍能读回原值。

| 检查                 | 实际结果                                                                                               |
| -------------------- | ------------------------------------------------------------------------------------------------------ |
| 最终全仓直接 Vitest  | 288 文件通过、2 文件跳过；4,752 项通过、9 项跳过；退出码 0                                             |
| 受控 Chromium 自动化 | 使用已有 headless shell 执行 12 项受控浏览器测试；不连接真实厂商或账号                                 |
| TypeScript           | desktop、SDK、browser-runtime、products、accounts、agent、email、window-sync、tests 九组无产物检查通过 |
| ESLint / Prettier    | 全仓检查通过；排除用户已有的未跟踪 `output/` 和本地 `.superpowers/` 临时目录                           |
| Rust 格式            | `cargo fmt --all --check` 通过，没有执行 Rust 编译、测试或 Clippy                                      |
| 品牌页面             | 1440×1000、960×760 下标题、侧栏图片、favicon、关于页版本、主题切换通过；无页面异常或横向溢出           |
| Agent 页面           | 同样两种尺寸、100 个受控窗口：内滚动、状态筛选、封禁禁用、筛选保留已选、跨页商品勾选、右侧元数据均通过 |
| 设置弹窗             | 实际 React/Radix：空地址错误、保存后测试两个模型、关闭后重新读回、输入保留均通过；接口响应受控         |
| Windows 安装身份     | 固定 WiX 原始升级码；NSIS 模板与固定 CLI 的官方源码逐字节核对，仅改两个技术注册表键；21 项静态回归通过 |

此前提交 `401fe87` 的 Foundation quality 运行 `43444108511`、`43444108316`
在原生任务控制测试中失败：空闲任务控制丢弃浏览器隔离错误，错误地返回成功。
本次同步控制仅结算所请求的批次或窗口，返回首次隔离失败并保留其他目标的结算；
后台仍按有界退避核对，持久化释放前不清除窗口占用。
新增持久化失败、重启恢复和作用域回归源码，由后续原生 CI 执行。
上一个 Desktop release `43441763834` 已全部成功并发布；不能将该结果当成本次原生验证。

源提交 `7882dcf0c5114b0fa70b263b66ac48dbd47d3d8d` 已推送到工作分支与 `main`，
`v0.1.30` 的 Desktop release `43458994527` 全部任务成功：
配套插件、macOS Apple Silicon、Intel Mac、Windows 安装包及最终公开任务均通过。
Release 于 2026-11-14 00:26:54（Asia/Shanghai）公开，包含三平台安装包、
更新归档与签名及 `latest.json`，不再是草稿。

同源 Foundation quality `43458994293` 的 JavaScript 检查通过；
Windows 的 `rust:check` 与 `rust:test` 通过，`rust:lint` 因四处 Clippy 检查失败。
失败为模型字段判断的布尔表达式、两处嵌套条件及插件启动函数的八个参数；
macOS 原生任务在执行前取消，不能记为通过。
后续源码简化等价条件，并用 `HostGateway` 集中安装代次和反向宿主处理器，
同步调整实际调用与既有协议测试，不关闭任何 lint。
后续修正本地仅执行 Rust 格式检查，编译、原生测试和 Clippy 仍交由新一轮 CI 复核。
已发布标签和插件包不覆盖、不重新加密。

全部 11 个 CI 加密插件包及完整商店目录已于 2026-11-14 00:26
完成 R2 发布，并从 R2 与公开入口读取逐字节核对。
最终 Ecom Agent 包的实际 RPC 验证配置保存、进程重启读回、错误请求不覆盖旧值，
没有发送真实模型请求。构件摘要、包摘要和完整目录摘要见[插件商店](25-plugin-market.md)，
原始回执为 `/tmp/raccoon-branding-20261113/publication.json`。

页面测试使用受控 native/plugin 响应，不代表真实模型计费、Bark 投递、
平台发布、外部浏览器或 Windows 安装升级已验证。
本次没有本地构建或打包，原生编译及正式发行交由 CI。
检查日志和截图位于 `/tmp/raccoon-branding-20261113/`。

## 2026-11-13 v0.1.29 原生 CI 编译修复

`v0.1.29`、`main` 和开发分支的 Foundation quality 在 macOS / Windows 的
`rust:test` 阶段失败；JavaScript 检查通过。失败运行包括
`43441763962`、`43441765375` 和 `43441765545`。
两处连接保护测试使用 `Result::unwrap_err()`，要求成功类型 `ConnectionView`
实现 `Debug`，导致测试编译报 `E0277`。现将成功值映射为 `()` 再明确断言失败，
保留 `scope_mismatch`、`profile_busy` 及后续状态检查，不修改生产 DTO。
`AgentStore` 的 `queued`、`claim` 和 `batch_control` 仅供测试使用，
增加 `#[cfg(test)]`，移除生产编译的未使用方法告警，不降低 Clippy 检查等级。

本地 `cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml --all --check`
通过；本次未在本地执行构建、Rust 编译、测试或 Clippy。
修复提交的原生测试与 lint 交由后续远端运行验证，不能据格式检查宣称编译通过。
独立的 Desktop release 运行 `43441763834` 已通过插件、macOS Apple Silicon
和 Windows 打包任务；记录时 Intel Mac 打包仍在执行。

## 2026-11-13 ecom agent 命名、应用构建与插件发布

本次由用户明确要求本地构建应用并发布插件，按该授权执行 macOS Apple Silicon
构建。插件展示名统一为 `ecom agent`，稳定标识仍为 `studio.sales-agent`。
主程序版本 `0.1.29`，配套插件为 ecom agent `1.0.0`、商品管理 `1.0.0`
和 Vinted 账号池 `1.4.0`，最低主程序均为 `0.1.29`。

| 检查                      | 实际结果                                                                                |
| ------------------------- | --------------------------------------------------------------------------------------- |
| JavaScript 与桌面前端构建 | 固定 Node 24.18.0、pnpm 11.17.0，根构建退出码 0                                         |
| 最终全仓直接 Vitest       | 284 文件通过、2 文件跳过；4,659 项通过、9 项跳过；退出码 0                              |
| TypeScript                | desktop、SDK、browser-runtime、products、accounts、agent、tests 七组无产物检查通过      |
| ESLint、Prettier          | 全仓通过；Prettier 排除忽略的本地 `.superpowers` 临时目录                               |
| Rust 格式与 diff          | `cargo fmt --all --check`、`git diff --check` 通过                                      |
| 实际 Tauri release 构建   | `aarch64-apple-darwin` 的 Rust 编译、`.app` 与 DMG 生成全部成功                         |
| 包内运行时                | `verify-packaged-runtime.mjs` 通过，受管 Node 及 browser-runtime 可用                   |
| 应用与磁盘镜像            | `codesign --verify --deep --strict`、arm64 架构检查、`hdiutil verify` 均通过            |
| 三个最终插件包            | 清单、内部文件摘要、外部大小及 SHA-256 一致；分别提供 8、15、29 个 RPC                  |
| 实际包内 Node 启动插件    | 使用 `.app/Contents/Helpers/node` 启动三个加密包，全部握手成功且 `storageDurable: true` |
| 实际 R2 发布              | 21:52（Asia/Shanghai）完成三个包及完整目录的远端与公开入口逐字节回读                    |

实际构建发现 Agent 模块使用不受当前 rusqlite 支持的 `u64` SQL 读写。
已在统一 SQL 边界作受检 `i64` 转换：写入超范围时返回结构化错误，
读取拒绝负值，空 token 数保留为空；公开 JSON 字段继续使用 `u64`。
修复后实际 release 编译通过。新增四个 Rust 边界测试源码，本次未执行 Rust 测试或 Clippy。

实际加密包握手还发现 ecom agent 没有报告持久存储状态，导致页面拒绝使用。
已由真实文件存储声明持久能力，未知自定义存储不冒充持久存储；
两项回归先失败再通过。发布工作流额外检查三个配套插件的持久状态，
九项负例先失败再通过，工作流共 210 项已纳入最终全量回归。

DMG 为
`apps/desktop/src-tauri/target/release/bundle/dmg/Nexus_0.1.29_aarch64.dmg`，
57,068,120 字节，SHA-256：
`de6aa5f12c4a31354fe5b9db4f6a780fb30830e553f692ad39a6e6b004fbf31b`。
使用临时配置关闭本地 updater 归档生成，保留生产更新端点及公钥。
应用采用 ad-hoc 签名，未经 Apple 公证；本次没有生成正式更新签名或更新清单。
没有构建 Windows / Intel Mac，也没有执行原生任务、真实平台上架或消息、
真实厂商操作、模型计费和 Bark 投递；没有创建提交、推送标签或 GitHub Release。

R2 完整目录为 11 项，其他八项和所有既有版本对象保留。
目录 SHA-256：
`5f42865edd8476afac2db8f09471865a825448c990ee674f0010ee52e66b8f94`。
插件包摘要见[插件商店](25-plugin-market.md)。
构建日志、`artifact-validation.json`、`plugin-validation-final.json`
与 `publication.json` 位于
`/var/folders/xq/78x2bsq94x5__k5mc4vz02600000gn/T/nexus-ecom-agent-release-20261113-5fx64fvw/`。
以下同日条目属于之前的实现与审计阶段，其未构建边界不代表本次构建结果。

## 2026-11-13 ecom agent 完整能力补齐

范围为用户确认全部实施的十四项能力，依据
[补齐设计](superpowers/specs/2026-11-13-sales-agent-completion-design.md)与
[实施审计](45-sales-agent-implementation-audit.md)。
本节是本次新增能力的检查记录，下面同日记录属于此前阶段。

| 检查                   | 实际结果                                                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 全仓库直接 Vitest      | 最终直接运行 `--maxWorkers=2`，283 个文件通过、2 个跳过；4,648 项通过、9 项跳过；退出码 0                                      |
| 受控 Chromium          | 上述全量回归实际运行 12 个场景，包括结果页丢失后的主页、空白页、限定根路径初始化及候选不唯一；不经过真实平台                   |
| 全仓库 ESLint          | `eslint . --max-warnings 0` 退出码 0                                                                                           |
| 全仓库 Prettier        | 排除当前 `.superpowers` 临时工作目录后检查通过                                                                                 |
| 生产配置无产物类型检查 | desktop 保留 ES2020 + DOM；SDK、browser-runtime、products、vinted-accounts、sales-agent 分别使用自身生产配置与源码别名，均通过 |
| 测试源码类型检查       | 包、插件测试与 Vitest 配置的源码别名 `tsc --noEmit` 通过                                                                       |
| 主线专项集成           | SDK、设置、通知、导航、商品、账号与窗口九个文件 130 项通过；随后新增用例已包含在最终全量回归                                   |
| 复审后插件与契约       | 插件十四文件 297 项、Agent UI 十文件 133 项通过；审批循环、请求分页、累积控制和未分配草稿回归已包含在最终全量回归              |
| 发布流程回归           | `release-workflow.test.mjs` 全部 201 项通过；不是实际发行结果                                                                  |
| 实际渲染导航           | 1440×1000 与 960×760，七项通过；无控制台错误、框架覆盖层或业务写请求                                                           |
| Agent 页面实际渲染     | 1440×1000 与 720×1000，十九项通过；另补未分配草稿七项通过，无页面错误或警告                                                    |
| 原生生产 SQL           | 主线独立复跑十七项 SQLite 场景，执行五十九条生产语句，SQLite prepare 199 条静态语句；没有执行 Rust                             |
| 模型请求生产 SQL       | 从实际 Rust 源码提取查询与 ledger DDL；四项 SQLite 检查通过；没有执行 Rust                                                     |
| Rust 格式              | `cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml --all --check` 通过，不执行编译                                   |

首次全量回归之后，独立复审发现消息清理防重、空白页原生路由、
审查后派发、百条以上队列与累积控制大小等跨层问题，并补充请求分页明细和审批循环修复。
逐项状态见[实施审计](45-sales-agent-implementation-audit.md)；
本节最终全量回归在上述 JS/TS 修复和未分配草稿支持落地后执行。
其后仅修改三份 Rust 源码和文档，补上运行中接受商品决定、旧审查随后停止的续跑竞态；
未修改已检查的 JS/TS 源码。主线再次执行生产 SQL 与完整 Rust 格式检查。
原生回归源码不作为已执行的 Rust 证据，独立复审另行按源码核对。
最终定向复审为七项集成问题全部关闭，未分配草稿支持也已核对；
在该修复范围内未发现新增 P1/P2，仍不代表原生或真实平台验收通过。

SDK 新增草稿总消息数与 UTF-8 大小边界，以及累积控制与请求明细契约，
均实际观察了失败后修复通过。SDK 生产配置补充其实际使用的 URL、
TextEncoder 浏览器通用类型，避免仅靠测试配置的 DOM 类型掩盖生产检查问题。
设置持久化验证保存失败保留旧配置，通知测试验证禁用无流量、严格回执、
取消、截止时间和错误中不包含设备密钥。

主线页面检查保留在
`/private/tmp/nexus-sales-agent-completion-qa-20261113/navigation-results.json`，
截图位于同目录。检查覆盖首次挂载前的窗口链接、延迟账号读取、商品详情、
来源筛选的执行历史、窄窗口及只读操作边界。
实际检查发现并修复首次挂载重复执行导致异步账号目标被丢弃的问题。
浏览器插件未提供，使用仓库现有 Playwright 与已安装 Chromium；
原生命令由受控响应提供，不是原生应用运行证明。

Agent 完整页面报告为
`/private/tmp/nexus-sales-agent-completion-ui-20261113/report.md`，
覆盖一百个窗口、固定高度分配区、草稿冲突、运行前检查、单窗口与批次接管、
原文候选审查、五十五条模型请求分页、关联历史和清理保护。
未分配草稿补充报告为
`/private/tmp/nexus-sales-agent-draft-overrides-20261113/report.md`，
覆盖未选窗口保存、保存回执丢失、来源读取失败后恢复、混合分配与清空窗口后再保存。
主线检查了桌面和窄窗口截图；临时 Vite、浏览器和自建素材夹具已清理。

原生 SQL 报告位于
`/var/folders/xq/78x2bsq94x5__k5mc4vz02600000gn/T/nexus-native-completion-7qm3cbbi/production_sql_fixture.json`。
场景覆盖清理后相同/冲突创建请求及重开数据库后的防重、审批续跑门禁、
一百二十个较早受阻任务后的健康任务、累积 UTF-8 控制体超限事务回滚、
模型许可、通知收据、关系检索和清理保护。
补充场景验证运行中决定不会提前触发隔离、旧审查停止后才可续跑、
已观测修订不会唤醒后续审查，以及新修订和显式停止的门禁。
5,900 节点累计 pending writes 60,414,410 字节时保留 164,384 字节及最近八组检查点；
SQLite 页数前后保持 114。这只证明生产 SQL 及夹具事务行为，不能代替 Rust 类型、
原生并发和进程恢复检查。新增三十一个 completion 回归函数为未执行的 Rust 测试源码。

最终命令日志与源码摘要位于忽略的本地工作目录
`.superpowers/sdd/2026-11-13-sales-agent-completion/`。
两份跳过文件仍为真实代理集成六项与迁移状态集成三项，
缺少对应运行环境，不能算作通过。第一次完整格式检查只报告三份本轮文档；
完成文档归档及格式修正后，全仓格式与 diff 检查再次通过。

本次通过官方 Tauri CLI 添加 deep-link 与 single-instance，并核对 lockfile、
协议 scheme、权限和进程聚焦回调。执行了无编译的 Cargo metadata/锁文件解析，
没有执行本地构建、打包、Rust 编译、Rust 测试或 Clippy。
没有真实厂商窗口修改、真实上架或消息、模型计费或 Bark 投递，
也没有执行 Windows、安装、签名、提交、推送或发布。

## 2026-11-13 ecom agent 执行链路

本轮按[已批准架构](44-sales-agent-architecture.md)接入 LangGraph.js、
Rust 持久任务协调器、Playwright actor、Vinted 工具、账号观察回写与真实任务页面。
商品来源为独立商品库；商品与窗口分配、账号身份及模型设置在创建时固定。
主程序开发版本为 `0.1.29`，ecom agent 插件为 `1.0.0`；没有提交、tag 或发布。

固定 Node 24.18.0 执行的最终主线检查：

| 检查                            | 实际结果                                                                                    |
| ------------------------------- | ------------------------------------------------------------------------------------------- |
| 全仓直接 Vitest，`maxWorkers=2` | 270 文件通过、2 文件跳过；4,514 项通过、9 项跳过；退出码 0                                  |
| 受控 Chromium 集成              | 显式设置已有浏览器路径；8 个场景均实际执行，已包含在上述总数中                              |
| 全仓 ESLint                     | 零错误、零警告                                                                              |
| 桌面源码类型                    | source-alias `tsc --noEmit --incremental false` 通过；保留正式配置的 ES2020、DOM 与类型选项 |
| Agent 与 SDK 源码类型           | source-alias 无产物类型检查通过                                                             |
| 包及插件测试源码类型            | source-alias 无产物类型检查通过                                                             |
| 本轮 Rust 源码格式              | 23 个修改或新建 Rust 文件的 `rustfmt --check` 通过，未编译                                  |

全仓 Prettier 排除忽略的本地 `.superpowers` 审计工件后通过，
最后修改的两份报告另行复查通过；`git diff --check` 通过。

两份跳过文件分别为真实代理集成 6 项、迁移状态集成 3 项，
缺少相应受控运行环境，不能算作通过。
全仓测试含配套发布流程 200 项受控测试，核对ecom agent 的构建依赖、测试目录、
打包清单与启动方法；命令替身不执行真实构建和打包。
完整主线日志保留在 `.superpowers/sdd/2026-11-13-sales-agent-implementation/`，
该目录为忽略的本地审计工件，不属于正式发行内容。

专项工作流 18 项通过，覆盖封禁停止、身份不符、图片不确定、
表单/币种/消息正文不符、原始商品事实在多轮文案评估中保持不变、
提交意图重放、确认后检查点失败、原基线恢复、多商品独立发布回执、
未知消息结果在重建流程后核对，以及发布后只重试登记、不重复外部提交。
主线实际观察新增回归失败后再修复。
运行时另核对全部 60 个支持的最终按钮标签，阻断普通点击绕过提交记录；
实际 Chromium 覆盖隐藏文件输入、可见上传按钮、文件选择器恢复、
提交阻断和 6,000 字描述完整读回。

页面使用真实商品服务与临时存储、受控原生命令，19 个渲染场景通过；
主线检查桌面和窄窗口截图。覆盖 100 窗口分页、拖拽与按钮分配、商品首图、
批量覆盖、设置、创建回执丢失后的同操作 ID 重试、事件游标恢复和混合任务状态。
报告为 `/private/tmp/nexus-sales-agent-qa-20261113/report.md`，
零控制台错误、警告和意外原生调用；临时服务和测试浏览器已关闭。
补充混合批次暂停判断后，六文件 97 项回归通过，未再次执行整套渲染检查。

Rust 侧增加持久占用、进程恢复、迟到回执、租约、快照、检查点、
动作日志和 outbox 的测试源码，并检查保留资源对手动窗口操作的阻断。
检查点压缩用 7 个受控 SQLite 夹具执行生产 SQL；
5,900 节点累计约 61 MB 写入后，保留约 169 KB、8 个检查点和 8 组 pending writes。
这些结果仅证明相应 SQL 和夹具行为，不能代替 Rust 编译或原生并发验证。

审计发现的七项执行缺陷已修复；[实施审计](45-sales-agent-implementation-audit.md)
仍登记四项未完成的获批能力：提交前有界退避/冷却、完整容量协调与独立模型池、
明确人工接管、结果页丢失后的刊登发现。
独立复审按源码关闭七项修复，在该修复范围内未发现新增 P1/P2；
这不代表上述四项能力或原生/平台验收已经完成。
模型连接探测只验证协议或基本 JSON 输出，不证明视觉能力。
因此本节不能作为全部功能验收完成的结论。

浏览器插件在本会话未提供，页面验证使用已安装的 Playwright 与现有 Chromium。
受控页面只能证明工具调用和交互行为；没有用户提供的测试账号，
不执行真实 Vinted 上架或发信，也不修改 AdsPower/比特浏览器的真实环境。
按照协作约定，没有执行本地构建、打包、Rust 编译/测试/Clippy、
原生应用启动、真实厂商/代理/模型集成、Windows 或签名验证。

## 2026-11-13 商品首图、发布使用记录与 Agent 方案

Agent 关系原型增加随原型提供的本地商品首图，右侧已分配项展示 32px 缩略图。
真实商品插件增加独立发布记录、操作收据、已发布/未发布筛选与只读历史；
商品准备状态不变，原型分配与模拟执行不会写入发布记录。
另提供[Agent 架构方案](44-sales-agent-architecture.md)，未安装框架或接入真实 Agent。

固定 Node 24.18.0 实际执行：

| 检查                                  | 实际结果                                                                                    |
| ------------------------------------- | ------------------------------------------------------------------------------------------- |
| 商品插件、商品页面、原型状态及共享 UI | 直接 Vitest：18 文件、249 项全部通过                                                        |
| 桌面完整源码类型                      | 使用 `/tmp/nexus-products-full-tsconfig.json` 执行 `tsc --noEmit --incremental false`，通过 |
| 商品插件类型                          | 直接 `tsc -p plugins/products/tsconfig.json --noEmit --incremental false`，通过             |
| 后端及 SDK 测试类型                   | 直接 `tsc -p tsconfig.tests.json --noEmit --incremental false`，通过                        |
| 上述三个功能目录 ESLint               | 零错误、零警告                                                                              |
| 相关源码、配置与文档格式              | 本轮相关文件 Prettier 检查通过；`git diff --check` 通过                                     |
| 原型浏览器交互                        | 1600×1000、390×844：48 项检查通过                                                           |
| 商品浏览器交互与真实文件存储          | 1600×1000、768×720：42 项检查通过                                                           |

原型检查验证首图已解码、左右商品身份一致，拖拽、批量分配、改派和取消后图片仍对应。
100 个窗口时两侧保持 460px 高并内部滚动；窄屏布局、键盘分配、模拟运行和深色主题回归通过。
实际渲染截图位于 `/tmp/nexus-agent-covers-*.png`，报告为
`/tmp/nexus-agent-covers-qa.json`。

商品检查使用真实插件服务和独立临时目录，Tauri IPC、AI 来源与发布成功事实由受控调用方提供。
验证两个窗口的发布历史、列表最近窗口与次数、重试幂等、后端发布筛选和分页重置，
历史读取失败后重试、普通编辑保留历史与原快照修订、服务重启后发布记录与图片仍存在。
55 条历史通过三页完整访问，切换每页 50 条会回到首页，页间没有重复或遗漏；
从商品编辑器打开历史再关闭后，原编辑器和未保存内容保留。
历史链接验证调用 `external_url_open`，并未真正打开设备的默认浏览器。
手动创建、CSV 逐行错误、AI 整组图片导入、来源删除后图片保留、105 件分页与删除继续通过。
桌面和窄窗口无页面级横向溢出，历史弹窗限制在视口内，控制台无相关错误。
脚本 `/tmp/nexus-products-publication-paged-qa.mjs`、报告
`/tmp/nexus-products-publication-qa.json` 和截图均位于仓库外，临时检查服务已关闭。

记录 `Browser plugin not available`，复用已有 Playwright 和缓存 Chromium，没有新增依赖。
一次商品脚本因精确文本定位同时包含屏幕阅读器辅助文本而超时；
改用已有窗口名称 title 定位后重新执行并补充分页场景，最终完整 42 项通过，没有跳过断言。
专项审查发现的两项问题已修复：摘要和历史共用完整时间精度与 UUID 排序；
商品详情与写入回执使用有界投影，完整发布历史单独分页，避免超过 1 MiB 后出现“已提交却返回失败”。
新增排序用例在修复前实际失败，修复后通过。真实 JSON 行协议覆盖第 370 条登记、
幂等重放、编辑、重启和 8 页历史读回；最大字段下，50 条控制字符摘要为 849,417 字节，
50 条控制字符历史为 468,681 字节，均含协议封装和换行，低于 1,048,576 字节。
手动与 AI 商品的登记、读取和来源重放回执均不携带完整历史。
修复复查未发现新的 P1/P2 问题。
真实平台刊登、原生宿主、厂商自动化端口、模型判断、Windows 和发行包没有在本轮验证。
未执行本地构建、打包、Rust 编译/测试/Clippy、提交、推送或发布。

## 2026-11-13 商品与窗口关系交互演示

继续独立 Agent 原型，完成左商品、右窗口的分配面板。商品选择使用商品库语义；
演示资料只保留在内存，没有连接真实商品插件、账号池、模型或浏览器。
本轮不修改主程序或插件版本，不提交、推送或发布。

使用固定 Node 24.18.0 实际执行：

| 检查                   | 实际结果                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------- |
| 原型状态与共享 UI 回归 | 直接 Vitest：3 文件、35 项全部通过，其中分配状态 11 项                                      |
| 原型 TS/TSX ESLint     | 通过，零错误、零警告                                                                        |
| 桌面完整源码类型       | 使用 `/tmp/nexus-products-full-tsconfig.json` 执行 `tsc --noEmit --incremental false`，通过 |
| 浏览器交互             | 已有 Playwright + Chromium：1600×1000、390×844，45 项检查通过                               |

浏览器实际执行单件拖拽、勾选批量分配、整批拖拽、窗口间改派、拖回左侧、
逐件取消和键盘分配，验证关系与下方商品表格一致，一件商品只有一个目标窗口。
100 个窗口时双栏容器仍各高 460px，右侧独立滚动；第 100 个窗口可通过搜索选中并接收商品。
移除窗口后只清除该窗口的商品归属；100 窗口选择与执行预览弹窗均在视口内滚动。
商品搜索、分配状态筛选、仅看已分配窗口、商品库去重、保留的批量编辑与运行前检查均通过。
模拟运行锁住拖拽和分配控件，封禁账号停止、其他账号继续及图片跳过行为保持有效。
窄屏上下排列，点击分配可用；两个视口无页面级横向溢出。
页面身份、非空内容、框架遮罩与控制台检查通过；没有外部插件/模型请求或持久化浏览器存储写入。

记录 `Browser plugin not available`，使用已安装的 Playwright 与缓存 Chromium，
未新增依赖。脚本 `/tmp/nexus-agent-assignment-qa.mjs`、报告
`/tmp/nexus-agent-assignment-qa.json` 和 `/tmp/nexus-agent-assignment-*.png`
均在仓库之外。检查源码映射只用于无产物类型验证，不改变正式包导出。
完整 45 项检查通过后，补拍窄屏截图的复跑在 Chromium 启动前因主机磁盘空间不足
（`ENOSPC`，无法创建 Playwright 临时目录）退出，未得到新一轮页面结果；保留此前通过的报告。
本轮没有本地构建、打包、Rust 编译/测试/Clippy、原生 WebView 或 Windows 检查。

## 2026-11-13 独立商品插件与生图导入

新增真实业务插件 `studio.products` / `product.catalog`、商品管理页面和 AI 生成详情导入入口。
商品与整组图片独立保存，分类选填，后续 Agent 使用商品 UUID。
保留此前独立 Agent 原型，本轮不实现真实 Agent、窗口拖拽分配或平台上架。
主程序版本仍为 `0.1.28`，新插件最低核心版本为 `0.1.29`；尚未构建或发行。

使用固定 Node 24.18.0 实际执行：

| 检查                                                    | 结果                                                                                              |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 商品插件、页面、SDK、生图、插件导航、原型与发行编排回归 | 直接 Vitest：36 文件、681 用例全部通过                                                            |
| 桌面源码类型                                            | 使用 `/tmp/nexus-products-full-tsconfig.json` 源映射执行 `tsc --noEmit --incremental false`，通过 |
| 后端及 SDK 测试类型                                     | `tsc -p tsconfig.tests.json --noEmit --incremental false`，通过                                   |
| 相关插件、页面、SDK 与测试配置 ESLint                   | 零错误、零警告                                                                                    |
| Rust 能力枚举格式                                       | 单文件 `rustfmt --check` 通过；没有执行 Rust 编译或测试                                           |
| 工作区依赖与锁文件                                      | `pnpm install --offline --frozen-lockfile --ignore-scripts` 通过，不执行安装脚本                  |
| 页面与持久化联动                                        | 已有 Playwright + Chromium，23 项检查通过，控制台无相关错误                                       |

商品插件生产代码的 `tsc -p plugins/products/tsconfig.json --noEmit --incremental false` 通过。
Prettier 对本次及保留原型的 71 个修改文件检查通过。

Vitest 覆盖临时目录重启、写入失败、坏文件、修订冲突、创建与来源幂等、
相同 SKU 的不同商品、图片引用一致性、分块边界、超限和乱序、
截止时间、上传终止、完成响应丢失后恢复、提交后终止不得删图。
客户端另外验证导入失败清理、插件进程更换、完整图片组、长标题与内部名称分别限长、
无进度读取阻断，以及新建已提交后不把不同表单误报为已保存。
发行工作流回归使用受控打包报告与命令桩，不生成真实插件包。
专项代码审查发现的 SKU 误去重、上传完成响应丢失后的清理和长标题导入三个问题均已修复，
对应回归与复查通过；未发现剩余 P1/P2 问题。

Browser 插件未提供，使用本机已有 Playwright，无新增浏览器依赖。
页面检查路径为 `http://127.0.0.1:1432/__qa-products`，这是 `/tmp` 中的临时检查入口，
检查结束已关闭服务，不加入产品路由。桌面 1600×1000、窄窗口 768×720：

- 空安装无预置商品；手动创建、图片上传、刷新保留和修订编辑正常。
- 待上架校验允许空分类；状态筛选有效；取消编辑清理本次新增图片。
- CSV 合法行写入，错误行显示原因；跳过数包含错误行，不重复计算总数。
- 一条 AI 记录的两张图片成为一件商品；AI 详情入口保留当前页面并返回已有商品。
- 清除受控 AI 来源后图片仍可读；真实商品服务重启后商品、备注、修订号及图片仍保留。
- 105 件测试商品只显示当前 20 条，翻页与搜索有效；确认删除只移除目标商品。
- 表格在区域内滚动，页面没有横向溢出，未随数据量撑高；窄窗口保持局部横向滚动。

插件服务使用真实文件存储，Tauri IPC 和 AI 生成来源为受控适配器。
因此这些结果不代表真实 Rust 宿主、真实模型服务商、Windows 文件系统或安装包已通过验证。
临时脚本、测试数据、报告和截图均位于 `/tmp`，不写入产品初始化数据。
本轮没有本地构建、打包、Rust 编译/测试/Clippy、提交、推送、R2 上传或发布。

## 2026-11-13 ecom agent 独立交互原型

本轮只实现用户明确要求的 demo：运行前批量编辑资料、窗口选择与商品分配、
模拟检查与按窗口执行。未接入真实模型、浏览器自动化、账号池写回或平台发布，
未修改版本、创建提交、推送或发布插件。

| 检查                                               | 实际结果                                     |
| -------------------------------------------------- | -------------------------------------------- |
| 直接 Vitest：`sales-agent-demo/demo-state.test.ts` | 1 文件、7 项全部通过                         |
| 本轮 TS/TSX 的 ESLint                              | 通过，零警告                                 |
| 原型范围 `tsc --noEmit`                            | 通过，使用临时配置                           |
| 桌面完整源码 `tsc --noEmit`                        | 使用公开导出的临时源码映射后通过，不生成产物 |
| 已有 Playwright 与缓存 Chromium                    | 1600×1000、390×844，27 项页面与交互检查通过  |

覆盖商品去重、移除窗口后的分配清理、只补全空值、批量修改后回显、
当前属性与英文改写一致、未完成资料阻断、图片跳过、封禁账号单独停止、
同一窗口串行、窗口并行数、不可变运行快照、手动停止、预设切换、
深浅主题、窄屏弹窗与 Escape 关闭。两个视口均无页面级横向溢出。
最后一轮页面检查无框架遮罩、控制台错误或警告，无插件/模型外部请求，
localStorage 与 sessionStorage 均未写入。

记录 `Browser plugin not available`，使用已经安装的 Playwright，
没有下载浏览器或新增依赖。脚本、检查清单及截图位于
`/tmp/nexus-sales-agent-demo-qa.mjs`、`/tmp/nexus-sales-agent-demo-qa.json`
与 `/tmp/nexus-agent-*.png`。

当前工作区缺少邮箱插件的本地 `dist/nexus.plugin` 导出，
直接按默认桌面配置检查会报该模块未找到；因此无产物检查使用临时源码映射。
直接 Vite 首次预扫描也会报告该未构建导出，原型通过延迟载入正式应用壳
隔离插件目录，实际演示页面和交互已完成验证。
切换 Vite 配置后的首轮曾出现依赖缓存 504，依赖刷新完成后重新执行全部页面检查通过。
未执行本地构建、打包、Rust 编译/测试/Clippy、原生 WebView 或 Windows 验证。

## 2026-11-12 邮箱 1.1.0、账号池 1.3.0 与主程序 0.1.28 发布

按发布请求将主程序五处版本统一为 `0.1.28`，邮箱升为 `1.1.0`、
账号池升为 `1.3.0`，两个插件的最低主程序均为 `0.1.28`。
更新发布说明、配套插件变更记录与邮箱清单版本断言，不修改其他插件版本。

发布前重新执行限定范围验证：

| 检查                                   | 实际结果                                               |
| -------------------------------------- | ------------------------------------------------------ |
| 邮箱、账号池、两组页面及发行工作流回归 | 47 文件、1158 项全部通过，零跳过、零失败               |
| 邮箱、桌面、测试的 `tsc --noEmit`      | 三组通过，使用源码别名，不生成产物                     |
| 全仓 ESLint                            | 通过，零警告                                           |
| 修改文件 Prettier、版本一致性与 diff   | 通过；主程序五处与两个插件的 package/manifest 版本一致 |
| R2 及公开目录预检                      | 九个现有条目一致，两个新版本对象均确认不存在           |

提交 `58638c205d48ea57d36d0c54a37a78a36801be5a` 已推送至工作分支与 `main`，
`v0.1.28` 标签触发 Desktop release 运行 `43230203537`。
插件任务的锁文件安装、构建、回归、加密打包与启动检查均成功。
下载构件 `13950235952` 后，ZIP 摘要与 GitHub 元数据一致；
两个目标包的清单、逐文件摘要、大小和独立启动检查均通过，
邮箱提供 16 个 RPC、账号池提供 27 个 RPC，与本次协议一致。

2026-11-12 21:51（Asia/Shanghai）已完成两个新包与目录的 R2 上传，
R2 及公开入口回读均一致；完整目录仍有九项，其余七项与历史包保持原值。
目录摘要为 `0f13f4a584fd230c68cbb1b3daa43a538448b736bcfe2345e5b0cb6086863169`，
包摘要及构件详情见[插件商店](25-plugin-market.md)。
桌面安装包仍由 CI 构建，本次不等待原生矩阵，不将标签推送描述为安装包已经公开。
本地没有执行构建、打包、Rust 编译/测试/Clippy 或真实邮箱请求。
发布检查记录位于 `/tmp/nexus-email-1.1-release-20261112/`。

## 2026-11-12 邮件阅读、定时收信与账号联动（开发阶段验证）

本轮在主程序 `0.1.27`、邮箱 `1.0.0`、账号池 `1.2.0` 的源码基线上实现后续增量，
未修改发行版本，未创建提交、推送、tag 或 R2 包。已发布基线仍不包含这些新增功能。

实现紧凑邮件主从阅读、收件箱/垃圾箱及已读筛选、确认后的单封/批量已读未读、
安全格式化正文与纯文本复制。邮箱表格将收信信息压缩到三行，
未知计数、收信失败、token 失败与暂停状态分别显示。
收信调度与 token 刷新独立，默认每分钟检查两目录，配置、手动意图与失败退避持久保存。
账号池保存独立邮箱关系，双向选择、条件替换、解绑及账号行读信不覆盖其他业务字段。

实际检查使用 Node 24.18.0、pnpm 11.17.0，直接执行工具，未调用会构建依赖的根脚本：

| 检查                                              | 实际结果                                                     |
| ------------------------------------------------- | ------------------------------------------------------------ |
| 直接完整 Vitest，`--maxWorkers=2 --reporter=json` | 231 文件通过、2 文件跳过；3689 项通过、9 项跳过，零失败      |
| 邮箱、桌面与测试的 `tsc --noEmit`                 | 三组通过；临时配置将工作区公开导出映射到源码                 |
| ESLint 全仓检查                                   | 通过，零警告                                                 |
| 修改文件 Prettier 与 `git diff --check`           | 通过                                                         |
| 隔离 Playwright 页面验证                          | 1440×1000、390×844；13 组交互通过，另验证窄窗口列表/正文返回 |

回归覆盖 Graph/IMAP 筛选和目录计数、游标作用域、UIDVALIDITY、确认后的读状态写入、
部分失败、只读令牌继续收信、调度并发/单飞、真实文件重启、退避、写入失败、
暂停/删除/凭据变更/停止后的迟到结果，以及邮箱身份与插件进程变化。
账号关系覆盖原子条件写入、并发资料保存、旧列表结果、重载失败、关联删除、
无凭据目标投影和迁移副本清空设备本地邮箱 ID。

独立评审及页面检查发现的问题已经补充针对性回归：

- 邮件页和目录计数来自不同请求，正常并发变化不能被判为格式错误。
  保留结构、计数范围、筛选标记和 ID 校验，接受两份合法快照之间的数量变化。
- 固定版本 ImapFlow 会将 STATUS/STORE 拒绝转成 `false`。
  适配器只在当前命令范围保留已识别的授权类别，真实 NOPERM 反馈权限错误；
  普通失败、前置条件失败及嵌套 LIST 的错误不被误判。
  实际库命令处理器回归验证收信永久拒绝停止重试、
  已读写入拒绝不影响读信，并确认原始错误和合成凭据不进入状态。
  空 LIST 产生的派生 `NotFound` 保留已确认的主命令授权类别，
  取消、超时、一般错误和真正目录缺失仍按其自身类别处理。
- Chromium 不支持的 CSP `navigate-to` 指令产生控制台错误，已移除。
  正文仍由无属性标签投影、空权限 sandbox、无外部资源 CSP 共同约束。

账号联动与 IMAP 错误分支均完成限定范围独立复审，无剩余阻断项。
最后一次复审以实际库处理器复现原错误，并验证 10 项错误优先级控制及 84 项 IMAP 用例通过；
主线完整工作区检查为 3689 项通过、9 项跳过。

页面验证记录 `Browser plugin not available`，使用已有 Playwright 和缓存 Chromium，
通过直接 Vite 服务 `http://127.0.0.1:1424/` 注入隔离 Tauri 响应，
以序列化副本模拟 IPC，未读写真实 SQLite、邮箱或插件文档。
验证邮箱分页、手动收信与独立设置、格式化/纯文本、已读/未读、
筛选后正文保留、部分失败选择保留、写入 403、邮件分页/垃圾箱、
双向邮箱关联/解绑、改名后阻止读信、插件进程替换后关闭阅读器。
两个视口没有页面级横向溢出，弹窗可操作；无框架错误、控制台错误/警告或外部请求。
脚本、截图、最终 Vitest JSON 及评审报告保存在 `/tmp/nexus-email-enhancements-20261112/`。

另将桌面现有 CSP 施加到临时文档验证 sandbox `srcdoc`；
Chromium 内联正文正常显示，无 CSP 错误，因此未放宽 `csp/devCsp`。
本机没有已缓存的 WebKit 执行程序，此项不替代原生 WebView 验证。

新增 `sanitize-html 2.18.1` 与对应类型声明，通过 pnpm 更新唯一锁文件；
没有放宽依赖发布等待策略，没有保留工作区策略修改。
发布工作流现要求邮箱 16 个、账号池 27 个 RPC，缺少新方法的构件应拒绝发布；
工作流验证仅在受控测试内执行，没有触发真实发布或本地打包。

本轮未执行本地构建、打包、Rust 编译/测试/Clippy、真实微软/代理请求、
原生 WebView、Windows、签名或安装验证。应用退出后不提供系统收信服务；
Graph 已读写入仍需要真实令牌已有 `Mail.ReadWrite` 权限。
后续上线需要同步发布主程序与两个插件，本记录不代表线上已具备这些功能。

## 2026-11-12 微软邮箱插件

新增 `studio.email` `1.0.0`，开发验证时主程序源码版本为 `0.1.26`，当时尚未提交或发布。
后续发布准备将主程序统一升至 `0.1.27`，插件最低版本要求同步为 `0.1.27`；
实际推送、CI 和 R2 上线结果须由下述独立发布记录确认。
实现四段式批量导入、邮箱管理、Graph/OAuth IMAP 只读收信、后台刷新和轮换持久化，
使用抽象工厂创建匹配的令牌刷新器与邮箱客户端。新增独立 `email.provider` 能力，
同步 SDK、Rust 清单、动态侧栏页面及发行工作流。新能力及页面需要随主程序一同发布，
不能把本次源码接入描述为旧版应用已可安装使用。

实际检查：

| 检查                                                | 实际结果                                             |
| --------------------------------------------------- | ---------------------------------------------------- |
| 直接完整 `vitest run --maxWorkers=2 --reporter=dot` | 223 文件通过、2 文件跳过；3419 项通过、9 项跳过      |
| 插件、桌面与测试入口的 `tsc --noEmit`               | 三组通过；临时配置使用源码别名，未生成产物           |
| ESLint 全仓检查                                     | 通过，零警告                                         |
| 修改的 Rust 文件 `rustfmt --check`                  | 通过                                                 |
| 修改文件 Prettier 与 `git diff --check`             | 通过                                                 |
| 隔离 Playwright 页面验证                            | 1440×900、390×844；12 组交互通过，无控制台错误或警告 |

测试覆盖四段解析、批量与大小边界、重复导入保留轮换后的凭据、原子写入、
损坏文件失败关闭、并发读取与串行写入、刷新前置持久化、单飞与两个并发任务、
提前刷新、退避、应用重启、关闭自动刷新后的持久排队和凭据编辑/删除竞态。
轮换后写入失败保留本进程待保存结果，先重试落盘，不再次用旧凭据请求轮换。
另验证 HTTP/IMAP 代理传递及失败不回退、取消与截止时间、响应上限、
Graph 下一页与 OData 目录选择器、IMAP UIDVALIDITY 和邮件纯文本边界。

独立评审发现并修复三项问题：永久权限错误仍会排队、ImapFlow 错误字段与实际不符、
页面丢弃授权和权限错误分类。新增用例先确认失败，再验证 `lastErrorCode` 持久化、
清除手动意图、暂停恢复/重启不再重复请求、更新凭据恢复，以及实际
`serverResponseCode` 的 `NOPERM`/`AUTHORIZATIONFAILED` 识别。
Tauri `plugin_call` 现在保留结构化错误，前端只按受控类别显示固定文案；
带有合成凭据的上游错误不会进入页面、日志或错误 cause。
修复后限定范围复审没有新增阻断项；原生桥新增结构序列化回归交 CI，未在本地执行。

页面检查记录 `Browser plugin not available`，使用既有 Playwright 和本机已缓存的 Chromium。
通过直接 Vite 预览 `http://127.0.0.1:1424/` 和隔离的 Tauri 响应，
验证插件动态入口、搜索、筛选、分页、单选刷新、新增/编辑/删除、导入结果、
保存失败保留草稿、空凭据不覆盖、设置保存、收件箱/垃圾箱、邮件分页、
纯文本内容、不同授权错误提示，以及读取失败保留旧列表和恢复。
桌面与窄屏的编辑及邮件弹窗均可操作，表格保留局部横向滚动，
没有页面级横向溢出或框架错误层。脚本、截图与结果位于
`/tmp/nexus-email-check-20261112/`，未写入用户 SQLite 或真实插件数据。

本地未执行构建、打包、Rust 编译/测试/Clippy、原生 WebView、Windows 安装或签名验证，
未请求真实微软邮箱或真实代理；受控协议及页面验证不能替代这些检查。
凭据明文保存到插件私有 `email.json`，不写入 Keychain、localStorage 或主程序 SQLite；
设置迁移只包含刷新配置，不携带邮箱账号、token 或邮件。
参考项目用于行为核对，未复制其源码或引入 Python/Web 服务依赖。

### 邮箱插件发布验证

2026-11-12 发布前再次直接运行完整 Vitest：223 文件通过、2 文件跳过，
3419 项通过、9 项跳过。插件、桌面和测试的无产物类型检查、全仓 ESLint、
修改文件 Prettier、Rust 格式和 diff 检查全部通过。
五处主程序版本和邮箱最低主程序要求统一为 `0.1.27`，
提交 `9fee03668198ec6fb649192f194b70da36ff2b65` 已推送工作分支、`main` 和 `v0.1.27`。

Desktop release 运行 `43184381077` 的插件构建、测试、打包及启动检查成功。
下载构件 `13927857858`（`plugin-market-v0.1.27`，3141832 字节）后，
ZIP SHA-256 为 `960e9e40b14581d96146247e6f1d3c835dfd1d43bb4cf76581f72b530e361c87`，
与 GitHub 元数据完全一致。仅验证和上传其中的邮箱新包，未重建或覆盖其他插件包。

邮箱 `1.0.0` 为 1290756 字节，SHA-256 为
`83d0d91f8e90fc311387bae7dc2d70127290e8912ab29dff285b03f258468cc6`。
包内清单、四个文件及逐文件摘要一致，下载的加密包实际启动成功，
握手精确包含 12 个邮箱/配置 RPC，报告 `storageDurable: true`，使用独立临时存储。

2026-11-12 16:42（Asia/Shanghai）完成 R2 发布。
新版本路径上传前确认不存在，包使用一年 immutable 缓存，R2 与公开下载字节一致。
写目录前重新读取并确认线上目录未被并发修改，只增加邮箱条目，其他八项保持原值。
目录使用 60 秒缓存，R2 与公开入口回读字节相同，九项完整目录 SHA-256 为
`b07a742f1b3efc5270edb5f02c0bb2e91c434b7104ca6de02aa018af6bb28200`。
回执、构件、日志与回读文件位于 `/tmp/nexus-email-release-20261112/`。

Foundation quality 主线运行 `43184380100` 的 JavaScript 完整任务成功，
macOS 与 Windows 的 Rust check 已成功；记录时 Rust 测试及 lint 仍在 CI 执行。
本轮未等待桌面安装包，主程序 `v0.1.27` 由现有发行任务成功后自动公开。
这不替代真实微软账号、代理和系统安装验证；主程序 `0.1.26` 仍不支持邮箱能力。

## 2026-11-12 地址保存、账号关联与 AI 批次

实现地址生成器 `1.1.0`、账号池 `1.2.0` 与 AI 生图 `1.5.0`，
配套主程序为 `0.1.26`。本机使用仓库固定 Node 24.18.0 和 pnpm 11.17.0。

新增回归先复现地址保存方法缺失、美国城市缺口、队列并发和批次筛选缺口，
再验证完整资料重启回读、地址去重、写入失败、初始化并发、
账号快照原子替换/解绑和传输，以及 AI FIFO、重试和重启恢复。
交叉评审另发现完整账号列表超出消息上限、活动筛选为空时停止跟踪队列两处问题：
账号列表改为带 revision 的服务端分页，公共适配器按同一快照聚合；
AI 历史结合插件活动计数维持轮询。保存地址单页也增加最大合法转义字段的字节检查。

| 检查                                             | 实际结果                                        |
| ------------------------------------------------ | ----------------------------------------------- |
| 直接全量 Vitest                                  | 207 个文件通过、2 个跳过；3224 项通过、9 项跳过 |
| 桌面、地址、账号、AI 与测试配置的 `tsc --noEmit` | 五组通过                                        |
| 地址插件与前端直接 Vitest                        | 10 文件、96 项通过                              |
| Playwright 受控页面交互                          | 1440×900、390×844 通过；无页面异常或横向溢出    |
| ESLint 全仓检查                                  | 修复加载状态写法后通过                          |
| `git diff --check`                               | 通过                                            |

全仓 Prettier 检查仅报告 `.superpowers/sdd/2026-11-10-multi-browser-refactor/`
中两份既有评审文件格式问题；这些文件不属于本次改动，未修改。
本次变更文件的 Prettier 检查全部通过；最终全量 Vitest 复查为 3224 项通过、9 项跳过。

浏览器验证使用普通 Playwright，因为本会话未提供 Browser 插件技能。
本地地址为 `http://127.0.0.1:1424/`，仅允许该本地服务请求；
使用合成资料和隔离的宿主响应，未读写用户的真实 SQLite、账号或插件数据。
窄屏继承桌面已打开的插件页验证布局；原有窄屏隐藏插件二级导航的行为未改。

验证链路包括生成、保存失败后重试、保存列表重载、账号搜索与分页、
替换提示、账号写入失败、删除确认、账号快照保留和解绑。
AI 验证包括完整父记录分页、搜索回到第一页、逐视角摘要、类型筛选和排队筛选。
截图、交互结果与命令日志位于 `/tmp/nexus-address-linking-20261112/`。

本轮不执行本地构建、打包、Rust 编译、测试或 Clippy。
没有调用真实 Google、Overpass、Vinted、Bark 或付费模型；
受控页面与协议测试不替代 Windows 安装、真实地图、账号及模型验证。
代码提交 `51acfcae092b9e25a451a1ad591d951440791f2e` 已推送到 main、
工作分支和 `v0.1.26` 标签。远端 Desktop release 运行 `43073279276` 的插件任务成功，
取得构件 `13878154166`，ZIP 摘要为
`1462b3d6fba262db52565470cee4b733137ec5d529e47ec8428abd83684ac505`，
与 GitHub 提供的摘要一致。

三个新版本包已核对身份、清单、内部文件及包摘要，并实际启动检查 13 / 25 / 24 个 RPC。
通过 Wrangler `--remote` 上传包、回读验证后再写入完整目录；
R2 与公开 HTTP 入口的包和目录均与构件一致，其余五个插件条目保持不变。
详细包摘要见[插件商店](25-plugin-market.md)，回执位于
`/tmp/nexus-address-linking-20261112/publication.json`。
三平台 JavaScript 构建和运行时 staging 已通过，记录时仍在原生打包阶段。
按用户约定不等待三平台完整打包结束，不能把标签推送或插件上传描述为桌面发行已完成。

## 2026-11-11 Windows 目录链接测试修复

继续读取 `v0.1.25` 主线 Foundation quality 运行 `43040338506`：
JavaScript 与 macOS 原生任务全部成功；Windows 原生编译通过，
测试为 315 项通过、3 项失败。三项失败均来自上一轮新增的安装回归：
间接依赖复制、依赖环与复制深度限制，全部在 `link_directory` 调用
`cmd /C mklink /J` 创建夹具时退出，尚未执行安装断言。
原失败日志保存为 `/tmp/nexus-ci-fix-20261111/v0125-quality.log`。

Windows 夹具改用现有 Node 运行时的 `fs.symlinkSync(..., 'junction')`，
通过进程参数传递路径，不再让命令解释器解析目录名；失败保留退出诊断。
创建后核对链接与目标的真实路径，并将依赖复制用例放入含空格和 `&` 的目录，
保留完整的间接依赖、作用域、不同版本及脱离工作区运行断言。
另两项用例纳入已有 Node 进程并发限制。

修复提交 `7812e44789e708a0ada76c123718326284cd7163` 已推送到远端 main 和工作分支。
主线 Foundation quality 运行 `43043866709` 三个任务全部成功：

| CI 任务           | 实际结果                                                |
| ----------------- | ------------------------------------------------------- |
| JavaScript        | lint、格式、类型、完整测试、构建与运行时检查全部通过    |
| macOS 原生        | 构建、Rust 编译、完整测试、rustfmt 与 Clippy 全部通过   |
| Windows 原生      | 构建、受管运行时、Rust 编译、rustfmt 与 Clippy 全部通过 |
| Windows Rust 测试 | 318 项通过、0 失败；上述三项安装回归均明确记录为 `ok`   |

Windows 完整日志为 `/tmp/nexus-ci-fix-20261111/windows-junction-success.log`。
本地只执行修改文件的 `rustfmt --check`、Prettier 与 `git diff --check`，均通过；
没有执行本地构建、打包或 Rust 编译/测试/Clippy。

同时确认 `v0.1.25` Desktop release 运行 `43040337443` 全部成功：
插件、Windows、macOS arm64、macOS x64 及 publish 均通过。
Release 已于 `2026-11-11T15:03:52Z` 公开发布，非草稿、非预发布，
包含三平台安装包、更新归档、签名与 `latest.json`。
本次仅修改测试夹具和验证记录，应用版本保持 `0.1.25`，
不改写已存在的发行标签；旧提交的失败记录保留，新提交的成功记录单独核对。

## 2026-11-11 0.1.25 CI 失败链路修复

读取 `v0.1.24` Desktop release 运行 `43035357639`、对应主线与分支的
Foundation quality，以及前一次主线 `43022401770` 的失败日志。
桌面发行的三个平台打包均成功，配套插件任务失败，`publish` 被跳过，
`v0.1.24` 因此仍为包含安装包的草稿，不能描述为已公开发行。
主线质量检查 JavaScript 通过，macOS / Windows 均有相同三项 Rust 失败。
原日志保存在 `/tmp/nexus-ci-fix-20261111/`。

定位到三处：

- 插件启动用例用 100 次 `setImmediate` 代替实际截止时间，慢 I/O 下过早抛出
  `Expected background operation did not start`，失败清理还可能等待未释放的请求。
- 本地目录安装仅解引用直接依赖，遗漏 pnpm 存在相邻虚拟目录中的间接依赖。
  不执行构建，仅复制本机既有 `htmlparser2` 与 `tough-cookie` 后使用 Node 导入，
  分别稳定得到缺少 `entities`、`tldts` 的 `ERR_MODULE_NOT_FOUND`；
  这与账号插件握手退出及账号代理迁移用例的失败一致。
- 账号池新增公开页面查询和 Bark 域名后，Rust 清单测试仍断言网络域名为空。

订单启动测试加入受控的慢启动，先复现原等待方式失败，再改用 3 秒截止、
10ms 间隔的条件轮询，并在 `finally` 中停止插件、等待任务释放及关闭流。
没有增加全局测试超时，也没有将失败用例设为跳过。
目录安装现在按真实源路径补齐各包自己的运行依赖，保留不同版本与作用域；
新增四项原生回归覆盖间接依赖脱离工作区运行、非法/缺失依赖、复制环、
重装失败保留旧版本及深度限制。清单断言核对完整域名列表，并保留无密钥槽和无浏览器访问检查。
相关原生用例交 CI，不能用本机格式检查代替执行结果。

实际本地执行：

| 检查                                                | 结果                                        |
| --------------------------------------------------- | ------------------------------------------- |
| 慢启动复现，原条件轮询                              | 原用例失败，确认同一报错                    |
| 订单查询及 RPC 直接 Vitest                          | 2 文件、23 项通过                           |
| 全量直接 `vitest run --maxWorkers=2 --reporter=dot` | 196 文件通过、2 跳过；3025 项通过、9 项跳过 |
| 账号插件 `tsc --noEmit`                             | 通过                                        |
| 测试入口 `tsc -p tsconfig.tests.json --noEmit`      | 通过                                        |
| 全仓 ESLint，零警告                                 | 通过                                        |

桌面 `tsc -p apps/desktop/tsconfig.json --noEmit`、修改的 Rust 文件
`rustfmt --check`、修改文件的 Prettier 和 `git diff --check` 均通过。

本次不修改插件业务代码、RPC 或独立版本；线上账号池仍为已发布的 `1.1.0`，
不重新覆盖其 R2 包。主程序修复版为 `0.1.25`，保留已存在的 `v0.1.24` 标签历史。
本地未构建、打包或运行 Rust 编译/测试/Clippy；原生与发行验证由新提交的 CI 执行。

## 2026-11-11 0.1.24 滚动末尾留白

修复前复现直属页签负责滚动、外层主内容区仍保留底部 padding：
1440 × 900 下滚动视口距应用底部始终为 20px，表格滚动途中固定显示空白条。
底部 padding 现放到页签滚动内容内，外层仅保留顶部及左右内边距。
修复后滚动视口一直延伸至应用底部，长表格滚到底才露出 20px / 16px 留白。

实际执行：

| 检查                                              | 结果                   |
| ------------------------------------------------- | ---------------------- |
| 直接相关 Vitest，`--maxWorkers=2 --reporter=dot`  | 9 文件、353 项通过     |
| 桌面 `tsc -p apps/desktop/tsconfig.json --noEmit` | 通过                   |
| 全仓 ESLint，零警告                               | 通过                   |
| 隔离 Playwright 布局检查                          | 4 个尺寸、7 组页面通过 |

Vitest 覆盖应用壳、窗口页、账号表格及账号页、订单查询弹窗和桌面/账号插件发行配置。
页面记录 `Browser plugin not available`，使用现有 Playwright 与本机 Chromium，
以隔离 IPC 提供 43 个窗口和 43 个账号，阻断外部网络，不修改用户 SQLite。
窗口页检查 1440 × 900、2560 × 1440、960 × 700、390 × 844，
账号池检查前三个尺寸；分别测量顶部、中部和底部的视口位置、内容尾部与滚动范围。
1440px 窗口页中途视口底部间距从 20px 变为 0，滚到底内容与底部相隔约 19.8px；
390px 页面滚到底约 16px。短页面允许自然剩余空间，不强行撑出滚动。
页面及主容器无额外滚动，表格局部横向滚动保留，无控制台错误、警告或 Vite 错误层。
桌面尺寸另验证订单查询弹窗可打开并由 Escape 关闭。
脚本、前后对比截图与几何数据位于 `/tmp/nexus-bottom-spacing-20261111/`。

本次同步交付已有的账号池订单查询与 Bark 设置入口，需要已在 R2 发布的插件 `1.1.0`。
插件源码、版本和线上包不变，不重复上传同版本包。
主程序版本为 `0.1.24`，发行标签使用 `v0.1.24`。
本地未执行构建、打包、Rust 编译/测试/Clippy、原生 WebView 或 Windows 安装验收；
桌面构建交由既有三平台 CI，按约定推送后仅确认触发，不等待远端编译。

## 2026-11-11 Vinted 账号自动订单查询与 Bark

账号池插件源码版本为 `1.1.0`。已核对 `nexus-cart` 的 `vinted-orders/watch-*`
页面及后端 `watch_service.py`、`watch_scan.py`、`bark_settings.py`：
采用完整衣柜基线、消失商品候选和严格页面已售证据，不调用登录后的交易订单接口。
加入已有主页账号自动调度、暂停、手动查询、持久化去重、Bark 有界推送和配置迁移。
主应用版本保持 `0.1.23`。实现验收时没有执行提交、推送、打标签或发布；
后续独立插件发布单独记录，不将源码测试当作远端产物或 R2 上线证据。

实际执行：

| 检查                                                             | 结果                                            |
| ---------------------------------------------------------------- | ----------------------------------------------- |
| 直接完整 `vitest run --maxWorkers=2 --reporter=dot`              | 195 文件通过、2 文件跳过；2984 项通过、9 项跳过 |
| 桌面 `tsc -p apps/desktop/tsconfig.json --noEmit`                | 通过                                            |
| 账号插件 `tsc -p plugins/vinted-accounts/tsconfig.json --noEmit` | 通过                                            |
| 测试 `tsc -p tsconfig.tests.json --noEmit`                       | 通过                                            |
| 全仓 ESLint，零警告                                              | 通过                                            |
| 修改文件 Prettier 与 `git diff --check`                          | 通过                                            |
| 隔离 Playwright 页面交互                                         | 1440 × 1000、1024 × 768、390 × 844 通过         |

新增用例先确认缺少 RPC 和调度时失败，再验证基线、商品消失但未确认时不推送、
明确确认、重启去重、推送业务拒绝与恢复、扫描失败保留基线、扫描失败后仍重试已确认通知、
导入自动纳入查询、主页变化与账号删除的迟到结果隔离、暂停后立即恢复、
并发上限和后续账号执行、2000 账号摘要小于宿主消息限制。
另验证真实文件写入失败与取消排队保存保留原设置、宿主 EOF 停止任务、
配置迁移不携带账号和查询记录、Bark 总截止时间和不响应取消的读取。
独立审查补充复现并修复启动读取与首次写入的缓存覆盖、取消后的排队配置导入、
候选满容量后不再核查，以及测试推送未跟随取消/超时/EOF 停止四类问题。
新增用例先看到失败，再验证共享初始化、失败后重新读取、满容量继续处理和 RPC 请求取消；
另以真实插件组装与逐行协议串起受控的主页扫描、详情页已售确认和 Bark POST，
确认账号密码、接码链接不进入这些请求。

数据源用受控 `fetch` 检查完整分页、重复与截断页、卖家与商品 URL 身份、
匿名 Cookie、站点拒绝、请求超时和取消、响应体大小、英文页面、
明确可见的已售标记，以及脚本、模板、隐藏区域和普通文字不误报。
原有真实 Node RPC 迁移用例改为注入受控订单数据源，避免 CI 重启夹具账号时访问真实站点。
本地该组仍读取既有 `dist`，新发布入口的构建与加密包启动校验交 CI；
源码自动启动、停止与 EOF 行为有独立用例，不能把既有产物测试当作新包验收。

页面检查记录 `Browser plugin not available`，使用现有 Playwright 与本机 Chromium。
隔离 Tauri IPC 数据，阻断外部网络，不修改用户 SQLite。
验证账号页入口、设置加载、遮蔽 Key、保存失败保留草稿、重试保存、已保存配置测试通知、
立即查询入队、暂停恢复、候选结果以及关闭面板停止界面轮询。
三个尺寸均无对话框横向溢出，表格保留局部横向滚动；无框架错误层、控制台错误或警告。
脚本、截图与几何数据位于 `/tmp/nexus-order-watch-20261111/`。

未执行本地构建、打包、Rust 编译/测试/Clippy、原生 WebView 或 Windows 安装验收，
也没有请求真实 Vinted 账号或发送真实 Bark 通知。
UI 使用受控数据，不能替代 Vinted 当前响应格式、所选代理和真实设备推送的整机验证。

### 独立插件发布准备

用户要求上传账号池插件到 R2。新增只响应 `plugin-vinted-accounts@<版本>` 的
独立 CI：仅构建账号插件与依赖，核对标签、包与清单版本、包内清单、大小和摘要，
再实际启动加密包，要求全部 23 个 RPC 方法与编译导出完全一致。
构件只包含该插件与局部目录，CI 不保存 R2 凭据，线上目录合并由发布端执行。

本地直接运行账号插件、账号页面及两组发行流程回归：19 文件、553 项通过。
账号插件、桌面和测试入口的 `tsc --noEmit` 通过；相关 ESLint 零警告，
新增流程及发布文档的 Prettier 检查通过。此步骤没有本地构建或打包。
主程序仍为 `0.1.23`，独立插件更新会自动查询已有主页账号，
新的查询与 Bark 设置面板需随后续主程序发行才会出现在已安装应用中。
提交、CI 构件与实际 R2 回读证据在完成后追加。

### 1.1.0 远端构件与 R2 发布

实现提交 `571d60127fc59b60c5aee29d9304e53f98c82f0a` 已原子推送至
`main`、`codex/fix-macos-node-runtime` 和 `plugin-vinted-accounts@1.1.0`。
独立 Accounts plugin release 运行 `43021164096` 成功，
取得 artifact `13855715222`：`plugin-market-plugin-vinted-accounts@1.1.0`。
ZIP 大小 347536 字节、SHA-256 为
`0388c7578a97f74e26e2795ecfdf5572c215b7ccc6fdcca07157c20399df875e`，
与 GitHub artifact 元数据一致，压缩内容与下载展开文件逐字节相同。

插件包 `plugins/studio.vinted-accounts/1.1.0.nexuspkg` 大小 348936 字节、
SHA-256 为 `3a26b616ce469306ea1e920e7130842165a296859528d1ed322933c69afdd4c1`。
包内四个文件摘要、包与目录清单一致性通过；本机实际执行下载包，
取得全部 23 个 RPC 方法与 `storageDurable: true`。本机没有重新构建或打包。

2026-11-11 20:39（Asia/Shanghai）完成 R2 `nexus-studio-market` 发布：

- 先确认新版本对象不存在，再上传新包；R2 与公开下载字节均与 CI 包一致。
- 合并前确认线上目录未被并行修改，仅替换账号池 `1.0.2` 为 `1.1.0`。
- 目录保留八项，其他七个条目完全一致，保留历史对象。
- 包使用一年 immutable 缓存，目录使用 60 秒缓存；R2 与公开目录回读均与合并文件一致。

记录位于 `/tmp/nexus-accounts-1.1.0-43021164096/` 的
`artifact-transport-verification.json`、`package-verification.json`、
`publication.json` 及合并前后目录和远端回读文件。
本轮没有桌面发行标签，新面板尚未随主程序发布；
公开页面查询与真实 Bark 推送的验证边界仍按前文说明。

## 2026-11-11 0.1.23 页面留白、工具栏与批量分组

修复前在 2560 × 1440 页面复现：号码到期检查与统计区间距为 0，
长表格滚到底仅剩约 0.5px 留白。原因是直属页签被 flex 压缩，
子页溢出后滚动范围越过父容器底部 padding；现由直属页签在内容内边距内处理溢出。
修复后提醒与统计区相隔 12px，桌面底部约 20px、窄屏约 16px，
长页没有再撑开主容器，AI 与 Vinted 的独立滚动布局仍填满可用高度。

筛选和操作改为两行左对齐：搜索、分组、账号状态与数量集中排列，
已选数量、清除、移动分组和迁移操作另成一行。2560px 宽度实测组内与行间均为 8px，
不再使用 `space-between` 分散控件；窄屏依序换行。

批量移动通过专用原生命令只更新 SQLite 分组关系，整批事务提交；
前端固定选择快照、校验完整回执，并保护重复提交、失败重试、跨接入迟到响应与旧列表读取。
运行中窗口可整理分组，导出仍要求所选窗口全部关闭。

实际执行：

| 检查                                                    | 结果                                                |
| ------------------------------------------------------- | --------------------------------------------------- |
| 直接全量 `vitest run --maxWorkers=2`                    | 189 个文件通过、2 个跳过；2769 项通过、9 项跳过     |
| 桌面 `tsc -p apps/desktop/tsconfig.json --noEmit`       | 通过                                                |
| 契约 `tsc -p packages/contracts/tsconfig.json --noEmit` | 通过                                                |
| 全仓 ESLint，零警告                                     | 通过                                                |
| 修改文件 Prettier 与 Rust 文件 rustfmt                  | 通过                                                |
| 隔离浏览器页面验证                                      | 窗口页、账号池、代理池、AI、Vinted 监控和 SIM8 通过 |

新增行为用例先确认缺少批量命令和入口时失败，再验证成功、失败保留、跨页选择、
运行中窗口、同页全选与启动保护、迟到保存、旧读取不能覆盖新分组等行为。
Rust 另补四项事务持久化、整批回滚、离线本地操作、接入范围和互斥保护测试，
本地未运行 Rust 测试，交 CI 执行。

页面验证使用 Vite 与临时 Playwright 脚本，记录 `Browser plugin not available`，
通过隔离 IPC 夹具提供 66 个窗口及插件数据，不连接真实厂商或修改用户 SQLite。
窗口页检查 2560 × 1440、1440 × 900、1024 × 768、390 × 844；
五个插件页面各检查 1440 × 900 与 390 × 844。检查页面内容、框架错误层、
控制台、截图、表格局部横向滚动与可达的底部，未发现页面横向溢出或控制台错误。
实际执行跨页选择含运行中窗口、移动到已有分组、刷新保持、失败保留后重试、
移至未分组及原筛选行消失；运行中选择仍禁用导出。
截图、脚本和几何数据位于 `/tmp/nexus-layout-groups-20261111/`。

主程序五处版本统一为 `0.1.23`，发行说明、页面、主题、数据与后端文档同步更新。
插件代码与版本未变化，不重复上传同版本商店包。
本地未执行构建、打包、Rust 编译/测试/Clippy、原生 WebView 或 Windows 安装验收；
标签触发既有三平台发行，按约定只确认工作流触发，不等待远端构建。

## 2026-11-11 0.1.22 窗口宽度与分页

复现主内容区的 `max-width: 1600px` 和 `margin-inline: auto`：
在 2560 × 1440 视口下，主内容区从 x=578 开始、右缘停在 x=2178，
因此大屏产生左右留白，纵向滚动条也落在应用内部。移除两项限制后，
主内容区从侧栏右侧 x=196 开始，宽 2364px，右缘为 x=2560。
表格容器保留局部横向滚动，页面无横向溢出。

新增 11 项窗口分页交互用例，先确认旧实现仍展示 66 条而非 20 条的失败，
再运行窗口页全部 80 项用例通过。覆盖倒序分页、首尾页和部分末页、
搜索/分组/账号状态重置、每页条数、仅勾选本页可用行、跨页保留、
删除末页最后一条后回退、单个/批量创建回首页、接入切换和空结果。

完整直接 Vitest `--maxWorkers=2 --reporter=dot`：189 文件通过、2 文件跳过，
2758 项通过、9 项跳过。首轮无 TTY 的完整测试与前端预览进程均以 143 退出，
未形成测试结论；改为独立 TTY 重跑完整测试后通过，不将首轮计为成功。
桌面 TypeScript `--noEmit`（包含桌面测试）与全仓 ESLint 均通过。
11 个可格式化修改文件的 Prettier、五处版本一致性与 `git diff --check` 均通过。

页面使用临时 Playwright 脚本和隔离的 66 条窗口 / 5 条账号 IPC 数据，
在 `http://127.0.0.1:1420/` 验证 2560 × 1440、1440 × 900、
1024 × 768 和 390 × 844 视口。Browser plugin not available，
使用本机已安装的 Chromium，不新增浏览器或项目依赖。
确认页面身份、非空内容、无 Vite 错误覆盖层、无控制台错误或警告，
实测翻页、跨页勾选、20/50 条切换、搜索、分组、账号筛选、空结果、
键盘 Enter 翻页和刷新后页码收敛；窄屏横向滚动仅影响表格。
截图、脚本与几何数据位于本机 `/tmp/nexus-window-qa-20261111/`，
未写入用户数据库、未操作真实浏览器环境或厂商账户。

主程序五处版本为 `0.1.22`，Release 说明、页面和主题文档同步更新。
插件源码和版本无变化，不重复上传同版本商店包。
未执行本地构建、打包、Rust 编译/测试/Clippy、原生 WebView 或 Windows 安装验收；
桌面发行由标签触发的 CI 执行，推送后只确认触发，不等待远端构建结果。

## 2026-11-11 0.1.21 本地构建与启动

本次按用户明确要求执行 macOS arm64 本地构建。工作区与前端 `pnpm run build`、
官方 Node 运行时准备、Tauri release 编译及 App / DMG 打包均通过。
本机未提供更新签名私钥，通过命令行覆盖 `createUpdaterArtifacts: false`，
保留仓库正式发行配置，使用 ad-hoc 签名且未公证。

产物位于 `apps/desktop/src-tauri/target/release/bundle/`。
`macos/Nexus.app` 为 149.45 MiB，`dmg/Nexus_0.1.21_aarch64.dmg`
为 53,370,102 字节，SHA-256 为
`9f2fd8709c1068aeda933bdbea79b6c1702bf57536a4670d41a95bd6d4f55378`。
包内版本为 `0.1.21`，主程序确认为 arm64。
`runtime:verify-packaged` 通过，覆盖包内 Node 加载、SDK 依赖、
App 深度签名及 Node 独立 JIT 权限检查。

确认 `/Applications/Nexus.app` 正在运行，主程序摘要与本次生成的 App 完全一致。
原生界面验证窗口首页、简化后的连接表单、配置迁移页面，以及文件选择框打开和取消。
此时安装的插件仍为商店旧版，配置迁移正确显示对应插件暂不支持。
真实厂商连接、配置文件写入及实际配置导入尚未在原生界面执行。

完整 Vitest `--maxWorkers=2` 为 189 文件通过、2 文件跳过，
2747 项通过、9 项跳过。修正了发布方法夹具和旧版号硬编码断言后完整重跑通过。
工作区与测试 TypeScript 检查、全仓 ESLint、64 个修改文件 Prettier、
Rust 格式和差异空白检查均通过。
全目录 Prettier 另发现两个被 Git 忽略的既有 `.superpowers` 审查文件格式问题，
检查本次提交文件时通过。

直接执行发行工作流的配套插件打包与校验步骤，六个加密包均实际启动成功，
五个配置插件均声明三个配置迁移方法。主程序五处版本统一为 `0.1.21`，
五个配置插件 manifest / package 版本与最低主程序版本一致。
未执行 Windows 构建、Rust 单元测试或 Clippy。

发布提交 `2616fc6e6ea89c160362f7d1b56d925dd1be474f` 与 `v0.1.21`
已原子推送至远端 main、当前分支及标签。Desktop release 运行 `42942714598`
已触发，最后核对为进行中，后续安装包状态以该运行为准。

2026-11-11 09:59（Asia/Shanghai）完成 R2 六包发布及公开下载摘要校验，
包含 AI `1.4.4`、Vinted 监控 `1.1.3`、SIM8 `1.0.3`、代理池 `1.0.3`、
地址生成器 `1.0.1`，以及补发的账号池 `1.0.2`。
全部包校验完成后合并线上清单，公开 `catalog.json` 回读与合并结果一致，
清单共八个插件。过程记录位于本机 `/tmp/nexus-release-v0.1.21-xvq9j6nz/`，
包括六包启动报告、公开下载包、合并前后清单及 `publication.json`。

## 2026-11-11 接入简化与配置迁移

首页不再展示 SIM8 插件升级或不可用提示，保留实际号码到期提醒。
浏览器接入使用默认本机地址并合并保存、探测、确认和启用；
新增设置配置文件、插件通用配置协议及五个插件的配置迁移。

本地直接 Vitest 完整运行 `--maxWorkers=2`：189 文件通过、2 文件跳过，
2698 项通过、9 项跳过。新增检查包括窗口提示隐藏、接入失败重试保留身份、
未修改连接的恢复、整批预校验、插件明确成功回执、各插件空存储与配置往返、
业务数据保持、密钥写入失败恢复，以及在另一临时目录重新打开文件存储后读取凭据。
此前并行执行完整测试与类型检查时，既有 `network-preload.test.ts` 的超时用例
出现一次服务端 `EPIPE`；未修改网络实现或该测试，完整限并行重跑通过。

SDK、contracts、五个配置插件、桌面及测试配置均通过 TypeScript 无产出检查；
为尚未本地构建的 SDK `configuration` / `lifecycle` 子路径使用源码解析映射，
不写入 `dist`。全仓 ESLint 和 Rust 格式检查通过。
47 个修改文件的 Prettier 检查与差异空白检查通过。

未运行本地构建、打包、Rust 编译/测试/Clippy，也未操作真实厂商账户、代理或用户数据库。
新增 Rust 文件读写与通用 RPC 边界测试尚未运行；
原生文件对话框、双平台文件替换和实际浏览器接入仍需桌面/CI 验证。

## 2026-11-10 0.1.20 发布准备

发布基线为 `3f48e70c851d21b1bd21a50ab6b122bbb141d0bc`，
Foundation quality 运行 `42799690037` 三任务全部成功：
JavaScript 184 文件通过、2 文件跳过，2628 项通过、9 项跳过；
macOS Rust 320 项通过，Windows Rust 308 项通过，两平台编译、格式和 Clippy 均通过，
Windows 内置运行组件检查通过。此证据来自远端，不是本地构建。

主程序五处版本统一为 `0.1.20`，账号池与 SIM8 package / manifest 为 `1.0.2`，
最低主程序 `0.1.20`。发布任务补齐两插件的构建、打包和方法握手验证，
保留既有 AI 与 Vinted 监控产物及自动取消草稿门禁。
新增发布编排回归先复现遗漏两个插件的失败，再验证修复。
本地直接 Vitest 为 184 文件通过、2 文件跳过，2666 项通过、9 项跳过；
修改的脚本和插件 manifest 通过 ESLint，14 个可格式化修改文件通过 Prettier，
五处应用版本、两插件 package / manifest 及最低主程序版本一致性检查通过，
`git diff --check` 通过。编排测试用替代命令记录调用，不执行真实构建或打包。
不运行本地构建、打包或 Rust 编译，推送标签后不等待桌面矩阵；
标签、Release、商店上传与安装验收分开记录。

## 2026-11-10 Rust CI 编译修复

提交 `8950d61` 的 Foundation quality 运行 `42791774663` 中，JavaScript 的 lint、
格式、类型、测试、构建和运行时检查通过；macOS / Windows 均在 `rust:check` 失败。
两处连接修订号以 `u64` 绑定 SQL 参数，但当前 rusqlite 不实现该类型的 `ToSql`；
数据库升级函数的尾部表达式还返回了 `Result<(), &str>`，与声明的 `String` 不符。

修复在 SQL 参数边界使用可失败的 `i64::try_from`，越界报错，不截断修订号；
升级提交错误显式返回 `String`，比特浏览器的测试专用导入移入测试模块。
补充 SQLite 最大有符号修订号、过期修订号及越界不修改记录的 Rust 回归，
并修正已有确认测试在保存新配置后仍传旧修订号的问题。

本地仅执行三文件 rustfmt、差异检查和直接提取生产语句的内存 SQLite 冒烟。
SQL 冒烟覆盖最大修订号 CAS、过期 CAS / 失效请求不修改记录、当前修订失效保留配置；
未打开用户数据库，未运行本地构建或 Rust 编译、测试、Clippy。
修复后的编译和 Rust 回归结果以新提交的 GitHub Actions 为准。

修复提交 `4f5d7a6` 的运行 `42793895601` 已通过两平台 Rust 编译，随后 macOS 测试
暴露 Local API mock 夹具的 socket 模式问题：非阻塞监听器接受的连接没有显式切回阻塞，
读取尚未到达的请求字节触发 `WouldBlock`，测试断言与析构同时 panic 又使进程中止。
夹具现显式使用阻塞读取并保留超时；析构在已有 panic 时不再制造第二次 panic，
正常路径仍报告服务线程失败。新增接受连接后延迟发送 HTTP 字节的回归。
本地仅用底层 socket 描述符复现模式继承和显式切换后的成功读取，未编译或运行 Rust。
同轮 Windows 测试也异常退出，未输出足够的 panic 上下文；
质量工作流为原生测试开启回溯和即时输出，保留后续失败的原始诊断。

提交 `e922c5f` 的运行 `42795473674` 中，JavaScript 检查与两平台 Rust 编译通过，
完整测试不再异常中止。macOS 为 317 项通过、2 项失败；Windows 为 305 项通过、3 项失败。
共同失败为安装后 Vinted 账号插件无法握手：SDK 的 `./lifecycle` 导出 TypeScript 源码，
复制到真实 `node_modules` 后被 Node 24 拒绝，最小物理依赖复制已复现
`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`。运行导出现改为编译后的 JavaScript /
声明文件，Vitest 单独解析源码，不把测试加载能力当作安装后的执行能力。

Windows 额外失败为测试夹具用 `fs.closeSync(1)` 模拟关闭输出；Node 在 Windows
对标准文件描述符关闭不执行实际操作，测试因此一直等到 120 秒启动截止时间。
故障退出夹具现主动退出，覆盖两平台；保持进程存活但关闭 stdout 的独立用例只在 Unix
执行，仍验证失败清理和同环境重试，没有放宽生产启动判定或超时。
两处修复后的原生测试与 Clippy 以随后 GitHub Actions 的实际结果为准。

本地直接执行 SDK / Vinted 账号插件的 Vitest，8 文件 / 110 项通过；
SDK `tsc --noEmit`、Vitest 配置 ESLint、修改文件 Prettier、Rust 测试文件
`rustfmt --check` 与差异空白检查通过。提取夹具的 Node 冒烟确认正常握手、
故障退出和 Unix 关闭输出但进程存活，未构建本地包或编译 Rust。

提交 `89d1484` 的运行 `42797933332` 已通过 JavaScript 全部门禁及 macOS 320 项
Rust 测试，包括真实安装的账号插件握手和加密迁移。随后 macOS `rust:lint`
报告 8 处 Clippy 错误：3 处可合并的条件、3 处多余返回变量和 2 处布尔表达式。
逐项按等价表达式简化，保留短路顺序和原有检查，未关闭 lint 或改变门禁。
修复后的双平台结果继续以新提交 CI 为准。

## 2026-11-10 多浏览器统一窗口重构

统一 `BrowserProvider` / `WindowService` 接入内置浏览器、AdsPower 和比特浏览器。
前端改用严格的新窗口、连接和操作 DTO，首页保留紧凑表格并增加提供方 Tabs。
移除旧窗口 IPC、`NativeProfile`、旧 Rust service/store、运行时 schema 1、channel 绑定、
历史目录扫描和旧快照导入；仅在启动时事务升级现有 SQLite。正常读写为窗口 schema 2，
加密迁移仅接受 manifest 3。此前 SIM8 到期提醒改动保留。

当前直接检查（Node.js 24.18.0 / pnpm 11.17.0，均通过 `rtk proxy`）：

- 全仓直接 Vitest（单 worker）：184 文件通过、2 文件跳过；2628 项通过、9 项跳过。
- 桌面、contracts、plugin-sdk、browser-runtime、Vinted 账号插件和测试入口
  共六个 `tsc --noEmit` 项目全部退出 0。
- 桌面、contracts、browser-runtime（含 fixtures）、plugin-sdk 和 Vinted 账号源代码
  ESLint `--max-warnings=0` 退出 0。
- 26 个新增或修改的 Rust 文件通过 Rust 1.93.0 `rustfmt --check`；
  这仅验证解析与格式，不代表编译或测试通过。
- 121 个新增或修改的可格式化文件通过 Prettier 检查，`git diff --check` 退出 0。
- 批量重试调整后，窗口批量逻辑与批量 Dialog 的 2 文件 / 16 项直接测试通过。
- SQLite 冒烟直接提取生产 SQL，在临时数据库验证新表、绑定唯一索引、分组删除后的提交、
  级联解除分组和未完成操作排序上界。未打开或修改用户应用数据库。
- 新增生产 SQL 冒烟确认迁移提交/回滚都将已删除分组解析为空；
  连接失效处理只修改当前修订的确认标志，不覆盖后来保存的字段；
  人工结束的 `cancelled` 记录退出待处理列表但保留在库中。

回归包含严格 DTO 拒绝旧载荷、跨 Tab 迟到响应、全局关联、启动提示、备注失焦、
外部能力门禁、迁移整批拒绝、操作 UUID 与冻结请求重试、账号绑定单独重试，
以及 `account.pool` 标准 `window.detach` 的持久化与幂等性。
Rust 侧为数据升级、不可变绑定、排序、代理、子进程、厂商 API mock、超时恢复和删除清理
编写回归；按约定未在本地编译或执行这些 Rust 测试。

独立审查后补充了运行预留恢复、迟到停止观察、先取得迁移/安装互锁再读取状态、
删除分组后的回滚、连接 CAS、创建绑定占用和原操作重试回归。
修改恢复使用实际提交字段的散列证据，不再解析变化后的插件代理。
前端增加人工关联与人工结束的严格契约和交互测试；Rust 增加人工确认、保留 UUID、
取消后不重放以及相同代理来源重命名不触发额外解析的回归。
另修正原生 SOCKS5H 误拒绝，并在通用插件调用入口拒绝内部 `window.detach`。
以上 Rust 回归仍交 CI 执行，不能视为本地通过。

最后一轮集成修正了探测与确认的修订绑定、旧连接快照与新状态观察之间的竞态，
并允许尚无本地窗口的外部创建操作在明确确认后离线结束，避免坏连接阻塞修复。
外部状态观察复用同一批已验证的环境元数据，刷新官方名称和已报告的内核；
保留本地 UUID、分组、备注、代理来源与排序，待处理修改期间不覆盖。
停用接入可先探测和读取分组，写操作仍要求已启用且已确认。
前端补齐带认证的 HTTP/HTTPS/SOCKS5 代理、合法的新建默认值、普通创建原操作重试、
生成名称和种子冻结，以及关闭弹窗或切换 Tab 后丢弃迟到关联界面更新的回归。
已删除没有调用方的旧演示存储目录及其两个测试文件，最终全量数量以上述新一轮结果为准。

未执行本地构建、打包、Rust check/test/Clippy、真实厂商写操作、付费浏览器会话、
Windows 安装、签名或更新包验收；格式和 SQL 冒烟不代替 Rust 编译或集成证据。
没有创建提交、标签或发布。后续需在 CI 编译检查，并在已安装官方应用的测试环境验收
接入、指纹持续性、真实代理出口与厂商权限。Vinted 账号插件需随支持新生命周期接口的主程序同步更新。

## 2026-10-30 SIM8 号码到期每日提醒

窗口页接入 SIM8 到期提醒；插件从号码接码链接的 `expire` / `data.expire`
读取日期，分批检查并持久化，未来 7 天内按本机日历日期提醒。
“今天不再提醒”写入成功后才隐藏，重启保留，次日重新判断。
相关接口、缓存间隔、日期语义和版本协作边界见 [SIM8 插件文档](30-sim8-plugin.md#窗口页到期提醒)。

实际检查（Node.js 24.18.0，所有命令均通过 `rtk proxy` 执行）：

- 直接 Vitest：`plugins/sim8`、`apps/desktop/src/features/sim8`
  和 `apps/desktop/src/features/spaces/spaces-page.test.ts`，18 文件 / 214 项通过。
- 插件 `tsc -p plugins/sim8/tsconfig.json --noEmit`、桌面
  `tsc -p apps/desktop/tsconfig.json --noEmit` 和测试
  `tsc -p tsconfig.tests.json --noEmit` 均通过。
- 插件、SIM8 前端及窗口页 ESLint（`--max-warnings 0`）通过。
- 本轮修改文件的 Prettier 检查及 `git diff --check` 通过。

用例覆盖 7 天边界、无时区/ISO/Unix 时间、无短信时的有效期、
无效字段与网络失败不清空日期、批次并发和重试间隔、旧存储加载、
真实临时文件持久化后的重建读取、关闭写入失败、跨日恢复、
续费更新、号码删除和链接替换后的迟到响应、读码与续费并行、
同号多账号/窗口合并展示、解绑更新、插件停用和旧插件方法门禁。
到期检查只读接码链接，不修改验证码等待任务。

未请求真实 SIM8 接码链接，未购买或续费号码；页面用例验证组件事件、状态和服务端渲染，
不冒充真实 WebView 或 Windows 安装验收。按用户约定，未执行本地构建、插件打包、
Rust 编译/测试/Clippy、签名或安装测试。本轮未创建提交、标签或上传商店；
功能同时改动主程序页面与 SIM8 插件，发布时需同步更新两端。

## 2026-10-28 Vinted 原页生图与 0.1.19 发布准备

根因是商品 handoff 在 `AppShell` 中无条件导航到 AI 插件页。现由商品入口指定
`presentation: 'dialog'`，宿主在原页挂载共用生图弹窗，商品表格保持挂载；
提交和取消只消费 handoff，失败保留编辑内容，生成结果仍从商品生图历史读取。
弹窗模式不读取全局生成历史，复用现有模型配置、参考图传输与任务提交实现。

实际检查：

- 修改前回归复现导航错误：预期 `plugin:studio.vinted-monitor`，
  实际为 `plugin:studio.ai-image`，并复现弹窗模式缺失。
- 全量直接 Vitest：168 文件通过、2 文件跳过；2346 项通过、9 项跳过。
- 最后调整异步配置回调后，相关 41 文件 / 588 项全部通过，
  覆盖原页打开、关闭与重复打开、共享货源原入口、模型配置读取失败恢复、
  生成失败后显式重试、商品来源与参考图保留。
- 桌面、Vinted 插件、测试 TypeScript 无产物检查通过；
  相关 ESLint、Prettier 和差异空白检查通过。

日志在 `/var/folders/xq/78x2bsq94x5__k5mc4vz02600000gn/T/nexus-release-0.1.19-ZPVm3p/`。
未在本地构建、打包或执行 Rust 编译/测试/Clippy；未请求付费模型，
组件回归验证事件与状态，不冒充真实 WebView 焦点、Windows 或安装包验收。
主程序为 `0.1.19`，Vinted package/manifest 为 `1.1.2`，
最低主程序 `0.1.19`；AI 插件继续使用已发布的 `1.4.3`。

### 0.1.19 标签与 Vinted 1.1.2 商店发布

2026-10-28 已将提交 `a58b0f9bc1b95ba06caf8d12b0aadc2bdeb0a65c` 推送到
`main`、`codex/fix-macos-node-runtime` 和 `v0.1.19`。
Desktop release 运行 `40680748383` 的 `plugins` 任务成功，
取得 `plugin-market-v0.1.19`（artifact `12813105417`）并核对提交与 ZIP 摘要：
`d4ea864622da57674acd519747597efc5ef01c2b3b9f452524d33280960bd6c3`。

下载的 Vinted 包清单、4 个内部文件与摘要校验通过，实际启动加密包完成 20 方法握手。
2026-10-28 19:42（Asia/Shanghai）完成 R2 发布：

- 对象 `plugins/studio.vinted-monitor/1.1.2.nexuspkg`，大小 835026 字节。
- SHA-256：`68e39bd2bf6119b4628b304957422bc4c98d3843cb6795743e692d81b4d65435`。
- 上传包后回读验证，再确认线上目录没有并行更新后合并 Vinted 条目。
- 远端和公开目录、包全部回读一致；目录仍有八项，其他七项原值不变，
  AI `1.4.3` 原包及全部历史包保留。

本轮终端残留代理端口不可用，Cloudflare 刷新认证时直连解析失败；
仅发布命令改用已配置且可连通的系统代理后完成，没有修改应用代理或系统设置。
证据保存在上述目录的 `artifact-metadata.json`、`package-verification.json`、
`publication.json` 与 `catalog.public.json`。没有等待桌面三平台编译结束，
不将插件任务成功描述为安装包发布完成；用户需先更新主程序至 `0.1.19`，
再通过插件中心检查更新安装 `1.1.2`。

## 2026-10-28 AI 1.4.3 导出到系统下载文件夹

修正上一版把导出位置设为插件私有目录的产品行为。生产入口现在把导出目标接到
系统 Downloads 下的 `Nexus AI/`；macOS 查询系统下载目录，Windows 查询当前用户
登记的 Downloads 位置并支持重定向、中文和网络路径。目录查询最多等待三秒，
不可用时使用用户主目录的 Downloads；实际写入失败不转存私有目录。
历史记录补导出忽略旧的私有副本路径，向新目标写出文件并保留旧副本。

回归先在旧实现上观察到实际返回 `private-plugin-data/exports/product.png`，
而期望为临时用户的 `Downloads/Nexus AI/product.png`。修复后：

- AI 插件、AI 页面与独立发布流程：33 文件、719 项测试通过。
- 插件和测试入口 `tsc --noEmit`、插件与所改页面 ESLint 全部通过。
- 修改文件 Prettier 与 `git diff --check` 通过。
- 回归实际写入临时 Downloads，覆盖系统路径解析、查询失败、目录不可写时不回退私有目录、
  历史记录补导出、文件复用和不重复调用模型。
- 本机 macOS 的系统查询返回 `/Users/<user>/Downloads/`。
- 未在真实 Windows 环境执行系统目录查询；Windows 路径分支用受控查询结果验证。

日志在 `/var/folders/xq/78x2bsq94x5__k5mc4vz02600000gn/T/nexus-ai-1.4.3-5gMyFV/`。
本地未构建、打包或运行 Rust 编译、测试、Clippy；主程序版本保持 `0.1.18`。
旧主程序中的“插件私有目录”说明已在源码改为中性文案，本次插件发布不会替换已安装主程序的界面。

### 1.4.3 构件、真实 Downloads 与商店发布

代码提交 `1eb126b1f9983a6fc6ff374fd39139f51b19feaf` 已推送主线和工作分支，
标签 `plugin-ai-image@1.4.3` 的 CI 运行 `40664427008` 成功。
取得 artifact `12805850493`，核对其提交、183840 字节 ZIP 和 SHA-256：
`e9f27307adcd95e2b52b163d3953bca8e5d142707c07c967404be08f21c8f74d`。

下载的插件包大小 184297 字节，SHA-256 为
`a27b64fe7edb3dac62371bdafb0c03c9c4b6e14393aa8976f57dcb4b36c7e7e3`。
清单、四个内部文件摘要、21 方法启动握手全部通过。
直接执行该构件，以四次本地 HTTP 请求验证 SSE/JSON 与导出：

- 三张合成响应图片实际写入 `/Users/<user>/Downloads/Nexus AI/`，文件字节与响应一致。
- 未创建插件私有 `exports/`。
- 手动导出复用已有下载副本；移除本次验证创建的一个文件后，补导出恢复相同路径，
  没有新增模型请求。
- 清理仅删除本次验证新建且内容仍匹配的三张测试图片，保留既有下载文件与目录。

2026-10-28 17:31（Asia/Shanghai）完成 R2 `--remote` 上传。
公开与远端包摘要一致，线上目录指向 `1.4.3`；写目录前核对没有并行更新，
其他七个插件条目和历史包保持原值。目录和包均完成公开下载回读。
证据位于本节目录中的 `artifact-metadata.json`、`package-verification.json`、
`artifact-downloads-verification.json` 与 `publication.json`。
没有本地重新构建、调用付费模型或执行 Windows 原生验证。

## 2026-10-28 AI 1.4.2 自动导出修复

定位到普通生成与多视角生成只保存 `images/`，没有调用已有 `exports/` 导出流程。
另外，先检查文件存在再写入会使并行同名导出互相覆盖。新增回归分别观察到
导出目录不存在、导出状态缺失和并行路径相同的预期失败。

生成现在先保存成片再自动导出，多视角逐张处理；导出文件独占创建，
补导出比对字节后复用副本，不覆盖其他内容。导出失败保留已收费生成的图片，
记录可恢复的错误；手动补导出或重试导出不会请求模型。
旧记录通过现有“导出图片”入口补导出，RPC 方法仍为 21 个。
目标仍是宿主提供的 AI 插件数据目录下 `exports/`，没有增加文件夹选择器。

本地使用 Node.js 24.18.0 直接调用工具：

- AI 插件、AI 页面与独立发布工作流：31 文件、706 项测试通过。
- 插件和测试入口 `tsc --noEmit` 通过；插件 ESLint 通过，零警告。
- 修改文件 Prettier 与 `git diff --check` 通过。
- 八项新增回归覆盖普通生成、历史补导出、重启、目录不可写、禁止重复收费、
  部分视角失败与恢复、并发文件保护和相同文件复用。
- 文件验证实际写入并回读临时目录；模型仅使用合成响应，没有付费请求。

发布工作流的旧 changelog 文案断言首次失败，调整本次发布文案后完整定向检查通过。
日志在 `/var/folders/xq/78x2bsq94x5__k5mc4vz02600000gn/T/nexus-ai-1.4.2-7obq7Q/`，
以 `tests-final.json` 和 `tests-final.log` 为最终测试结果。
本地未构建、打包或运行 Rust 编译、测试、Clippy。

### 1.4.2 构件与商店发布

发布代码提交 `d0c805230a073338c25c96bc3f38ec625c3c5f45` 已原子推送至
`main`、工作分支与 `plugin-ai-image@1.4.2`。AI plugin release
运行 `40637901188` 成功，取得 artifact `12794191697`
（`plugin-market-plugin-ai-image@1.4.2`）。
182526 字节 ZIP 的 SHA-256 为
`b777d1cb89949498fde9c31d80de2e1268b09a655c6072f7c2151d40dfa0ba44`。

下载的 AI 包为 182991 字节，SHA-256 为
`6bb48a24b4769e43cc3813a0d275bf8e532f8df75ce883d84cf3797524c70122`。
清单、四个内部文件摘要与 21 方法实际启动握手通过。
执行下载的包，用五次本地 HTTP 请求验证 SSE/JSON、自动导出原始字节、
补导出复用和恢复文件，以及目录不可写时保留成片、修复后只导出不重新请求模型。
没有在本机重新编译，也没有付费请求。

2026-10-28 13:28（Asia/Shanghai）完成 R2 上传：

- 只新增 `plugins/studio.ai-image/1.4.2.nexuspkg`，远端与公开包摘要一致。
- 写目录前重新读取完整目录并确认没有并行变动；只替换 AI 条目。
- 远端与公开 `catalog.json` 回读一致，其他七个插件及历史包保留。
- 最低主程序仍为 `0.1.18`，通过“插件中心 → 检查更新”安装。

证据为本节日志目录中的 `artifact-metadata.json`、`package-verification.json`、
`artifact-export-verification.json`、`catalog.public.json` 与 `publication.json`。

## 2026-10-28 AI 1.4.1 英文与手机实拍更新

识图、智能场景规划与成片识图改为英文商品文案和提示词，
场景目录使用英文指令，最终改图请求不再拼回中文商品要求。
自由提示词、预设、测试和多视角共用自然手机实拍约束。
原始输入与旧记录保留；直接图片请求的非拉丁提示词在收费请求前阻止。
规则与语言检测边界见[英文文案与手机实拍](36-ai-english-phone-photos.md)。

新增回归在实现前观察到 14 项预期失败，覆盖中文输出被接受、原文混入最终请求、
自由场景缺少手机风格等问题。实现后在 Node.js 24.18.0 下直接调用工具：

- AI 插件、AI 页面及独立/配套发布流程：31 文件、755 项测试通过。
- 插件与测试入口 `tsc --noEmit` 通过。
- 插件、发布测试 ESLint 通过，零警告。
- 修改文件 Prettier 与 `git diff --check` 通过。
- 测试使用合成模型响应；未调用付费服务商或执行真实图片视觉验收。

独立复核发现原推荐场景可能通过用户要求字段覆盖后续编辑；
新增独立英文译文字段修复，回归先复现失败，再验证空要求与中文要求两种场景编辑。

本地未构建、打包或运行 Rust 编译、测试、Clippy。
检查日志在 `/var/folders/xq/78x2bsq94x5__k5mc4vz02600000gn/T/nexus-ai-1.4.1-sbBAcD/`。
独立 AI 插件工作流使用 `plugin-ai-image@1.4.1` 标签，主程序版本保持 `0.1.18`。

### 1.4.1 远端构件与商店发布

发布代码提交 `e5da2a793cf7e08e2b191d303e945c629a0e8a89` 已原子推送至
`main`、`codex/fix-macos-node-runtime` 和 `plugin-ai-image@1.4.1`。
独立 AI plugin release 运行 `40633444186` 成功，取得
`plugin-market-plugin-ai-image@1.4.1`（artifact `12792920390`）。
核对提交与 180805 字节 ZIP，SHA-256 为
`8566fe865ab991c774dd86384e0e0b064ebce59c102380b399c08fb87d24f4d2`。

下载包 `plugins/studio.ai-image/1.4.1.nexuspkg` 要求主程序 `0.1.18`，
大小 181290 字节，SHA-256 为
`eb5078af95e2bf1ae4029bbbf7329e20dd6d00a633d48e95ff7956c1d9ffee91`。
清单、四个内部文件摘要、21 方法实际启动握手和持久化存储标记均通过。
直接执行下载的包，使用九次本地 HTTP 请求验证：

- SSE 最终图片、同次流式 POST 返回普通 JSON、拒绝 stream 不重复提交。
- 普通模式与等待时间持久化，英文系统指令和手机实拍约束。
- 原中文要求保留在资料中，但不重新拼入图片请求；英文标题和描述正常保存。
- 中文模型响应阻止后续图片请求；场景使用独立英文译文。
- 未翻译的直接生图测试在发起上游请求前被拒绝。

2026-10-28 12:41（Asia/Shanghai）完成 R2 `--remote` 上传与公开回读：

- 只新增 AI `1.4.1` 包，远端与公开包摘要均与 CI 包一致。
- 写目录前再次读取并比较线上完整目录，确认没有并行更新。
- 只替换 AI 条目，保留其他七个插件条目和历史包；目录仍为八项。
- 远端与公开 `catalog.json` 均与合并目录一致。
- 包使用一年 immutable 缓存，目录使用 60 秒缓存。

证据存于本节日志目录中的 `artifact-metadata.json`、`package-verification.json`、
`artifact-transport-verification.json`、`artifact-language-verification.json` 和
`publication.json`。构建和打包仅在 CI 执行，本机只验证下载构件；
未调用付费模型或将合成响应测试描述为真实图片质量验收。

## 2026-10-28 GitHub Actions 网络测试连接重置修复

Foundation quality 运行 `40552125699` 的 JavaScript 作业 `122358371753`
在 `pnpm test` 失败：162 个测试文件、2229 项用例通过，但 Vitest 捕获一个
未处理的 `read ECONNRESET`。日志定位到 `network-preload.test.ts` 的流式截止测试。
同提交的 `main` 和 `v0.1.18` 质量检查成功，失败原因是测试服务器未处理
客户端主动取消引发的 TCP reset，不是桌面编译或 AI 服务商调用失败。

补充真实 TCP 连接的 `resetAndDestroy()` 回归，修复前稳定复现相同未捕获异常，
Vitest 退出码为 1。测试服务器现在跟踪入站与代理上游连接，接受取消造成的
`ECONNRESET`，其他套接字错误收集后仍使测试失败；清理等待所有连接真正关闭，
避免异步错误泄漏到下一用例。生产代理、超时与生图实现不变。

在 macOS、Node.js 24.18.0 下直接调用工具，网络测试 31 项通过；
随后连续复跑三次，每次 31 项通过且没有未捕获异常。
测试入口 `tsc --noEmit`、修改文件 ESLint、Prettier 和 `git diff --check` 通过。
检查日志与退出码存于
`/var/folders/xq/78x2bsq94x5__k5mc4vz02600000gn/T/nexus-ci-reset-7zxxlc/`。
本地没有构建、打包或执行 Rust 编译、测试、Clippy。

2026-10-28 本轮查询 `v0.1.18` 的 Desktop release
运行 `40552125746`：插件、macOS arm64 与 Windows 打包成功，
macOS Intel 作业仍在运行，Release 仍为草稿。此记录不将正在运行的作业写为成功。
本次是测试修复，不需要更改已推送的发行标签或重复上传 AI 插件。

## 2026-10-28 生图慢请求与 0.1.18 发布准备

生图默认等待由 180 秒改为 15 分钟，每服务商可保存 60–3600 秒与
自动/流式/普通响应。普通生成、测试和逐视角生成共用该配置；识图独立等待 5 分钟。
新增 SSE 完成事件解析、JSON 兼容、共享下载截止时间与响应体释放，
主程序网络预加载修复默认五分钟传输限制。详细契约见[生图请求](35-ai-streaming-and-timeouts.md)。

在 macOS、Node.js 24.18.0 下直接调用工具，无构建前置步骤：

| 检查                                                         | 实际结果                         |
| ------------------------------------------------------------ | -------------------------------- |
| AI 插件、AI/Vinted 页面、图片联动、应用网络及发布流程 Vitest | 41 文件、811 用例通过            |
| 桌面、AI 插件、browser-runtime 与测试入口 `tsc --noEmit`     | 全部通过                         |
| 本轮 TS/TSX/MJS ESLint                                       | 通过，零警告                     |
| 本轮可格式化文件 Prettier 与 `git diff --check`              | 通过                             |
| 独立复核的临时缺陷复现                                       | 修复前 3 项失败，修复后 4 项通过 |

回归覆盖旧配置读取、秒数范围和模式校验、编辑时保留值、未保存配置禁止测试、
旧插件请求设置门禁、测试/生成/视角传参、五分钟识图、分块 UTF-8、心跳、
中间图丢弃、JSON 回应流式请求、超时与断流、重复完成事件、有界内存及错误脱敏。
HTTP 错误响应体断连仍保留状态与请求标识；实际超时不被改报为无效 JSON。
兼容数组事件需等 DONE/EOF，避免随后错误被提前成功掩盖。

应用网络 30 项用例属于上述总数，运行源文件预加载与本地 HTTP/SOCKS5 服务器，
检查实际请求的头部/响应体超时选项、排队到期、持续流截止、调用方提前取消、
不可用代理不回退直连以及 POST 次数。时间用加速预算验证，
未宣称执行真实一小时外部请求。首次测试类型检查发现 CONNECT fixture 的
Duplex/Socket 不匹配，修正后四个类型入口全部复查通过。

检查命令、退出码和完整日志位于
`/var/folders/xq/78x2bsq94x5__k5mc4vz02600000gn/T/nexus-release-0.1.18-bgj5cix6/checks.json`。
五处主程序版本为 `0.1.18`，AI package/manifest 为 `1.4.0`，
最低主程序 `0.1.18`，AI 方法保持 21 个。依赖仅将已有锁定的
`eventsource-parser@3.1.1` 增加为 AI 插件直接依赖，没有升级其他库。
发行插件任务增加 AI 和网络定向回归，再进行打包与启动验证。

### 页面与真实 HTTP 链路

2026-10-28 01:31–01:32（Asia/Shanghai）运行实际 React 页面、AI 插件源码、
临时私有存储与本地 HTTP 上游，20 项服务检查、11 项页面检查全部通过。
Browser 插件不可用，使用现有 Playwright 1.62.1 / Chromium 151.0.7922.34。
页面为 `http://127.0.0.1:1438/__qa-provider-test`，合成上游端口 50689。

验证保存/重新打开 15 分钟默认值、1–60 分钟边界和三种模式，未保存修改禁止测试，
旧插件设置门禁，27 段延迟 SSE 读取后显示真实解码的 256×256 预览与持久化历史。
普通 JSON 回应同一次流式 POST 时成功；显式拒绝 stream 只发一次 POST。
兼容数组的 DONE/EOF、后续错误、重复事件、HTTP 错误体断开均经过实际套接字检查。
五种挂起响应场景采用 350 毫秒测试预算，约 352–354 毫秒报 TIMEOUT 并释放连接，
没有等待真实 15 分钟或调用收费服务商。

1440×1000 与 390×844 视口均验证非空页面、无框架错误覆盖、可见控件交互，
控制台零警告/错误；主线查看了桌面成片和窄屏配置截图。所有 24 次上游请求
（23 POST、1 GET）仅访问本机，连接全部关闭，QA 服务于 01:33 停止并核实端口关闭。
最终服务源码 SHA-256 为
`b03046902a8c5a805611cd9441ee969bd7a4d9e2b9ef4eaba137fe86af42ccc2`，
与执行检查时相同。

完整记录、调用次数、源码摘要、截图与 trace 位于 `/tmp/nexus-ai-stream-final-hVLpWj/`：
`evidence-index.json`、`service-results.json`、`result.json` 与 `trace.zip`。
未执行本地构建、打包、Rust 编译/测试/Clippy、真实付费模型、Windows、
原生 WebView、签名或安装验证。远端发布证据另行记录。

### 0.1.18 标签与 AI 1.4.0 商店发布

发布提交 `0ca675f042c32a13afccdd17e7af3c3d090c133f` 已原子推送至
`main`、`codex/fix-macos-node-runtime` 和 `v0.1.18`。
Desktop release 运行 `40552125746` 已触发；插件任务 `122358369894` 成功，
包括新增的 AI 请求/应用网络定向测试、打包和启动检查。
取得 `plugin-market-v0.1.18`（artifact `12754314995`），核对其提交、
1006498 字节 ZIP 和 SHA-256：
`356789aa7c1dc75de2ed38d110dafa2338aa52e2b769ace39e85f21e158586cc`。

下载的 AI `1.4.0` 包要求主程序 `0.1.18`，大小 178513 字节，
SHA-256 为 `f8c7e58166f932a0d0140f57b6c3047ed27984fb119daae1d8feb1f958db379f`。
清单、四个内部文件摘要和 21 方法实际启动握手均通过。
进一步运行该 CI 包，使用四次本地 HTTP 请求验证请求设置能力标记和默认值、
流式最终 PNG、同次 POST 返回 JSON、拒绝 stream 不重复提交、普通模式与秒数持久化。
这是远端构件的本机执行验证，没有在本机重新构建或调用付费服务商。

2026-10-28 01:39（Asia/Shanghai）完成 R2 `--remote` 上传与公开回读：

- 新包写入 `plugins/studio.ai-image/1.4.0.nexuspkg`，回读摘要与 CI 包一致。
- 写目录前重新读取并比较线上目录，确认没有并行更新；只替换 AI 条目。
- 保留八个插件中的其他七项及历史对象，未上传同版本 Vinted 重打包文件。
- 远端和公开 `catalog.json` 均与合并目录相同；公开 AI 包摘要再次验证通过。
- 包使用一年 immutable 缓存，目录使用 60 秒缓存。

发布证据在上述 `nexus-release-0.1.18-bgj5cix6` 目录中的
`artifact-metadata.json`、`package-verification.json`、
`artifact-transport-verification.json`、`catalog.latest.json`、
`catalog.recheck.json`、`catalog.remote.json`、`catalog.public.json` 与 `publication.json`。
本次仅取得配套插件 artifact，不等待桌面矩阵，不将标签推送或插件验证描述为
桌面安装包编译、签名或跨系统安装验收完成。

## 2026-10-27 短信等待与 0.1.17 发布准备

窗口行手机号旁增加显式开始/停止的等待入口。立即查询后每 5 秒调度，
5 分钟截止，按账号防重叠；接收后停止，显示可复制的常驻通知并调度一次双音。
等待跨页面保留，插件生命周期、联系人变化和发起窗口关联变化会取消任务，
迟到结果不会再次通知。同账号其他窗口的关联操作不取消发起窗口的任务。
常驻通知超过三个可见位置时排队，防止多个验证码相互挤掉。
行为和取消边界详见[短信等待](34-sms-waiting.md)。

最终本地检查使用 Node.js 24.18.0，直接调用工具，没有构建前置步骤：

| 检查                                                     | 实际结果                   |
| -------------------------------------------------------- | -------------------------- |
| AI、窗口、账号、SIM8、通知与发布流程定向 Vitest          | 60 文件、946 用例通过      |
| 桌面、AI 插件与测试入口 `tsc --noEmit`                   | 全部通过                   |
| 所有本轮修改的 TS/TSX/MJS ESLint                         | 通过，零警告               |
| 本轮可格式化文件 Prettier 与 `git diff --check`          | 全部通过                   |
| Playwright、实际 AppShell/窗口页面/等待运行时/提示音模块 | 9 组流程通过，控制台无错误 |

新增调度、音频、原生调用边界、按钮和通知队列用例先观察失败再实现。
额外回归覆盖同账号停止后立即重开仍不重叠、取消后不继续发起下一步 IPC、
系统暂停后过期结果丢弃、重绘前重复点击、共享账号的非发起窗口解绑、
常驻通知去重/排队/关闭/清空，以及音频恢复失败和释放竞态。
首次桌面类型检查发现用例中 `Array.at` 超出目标库，改用下标后复查通过。

页面验证仅在原生 IPC 边界注入合成窗口、账号和短信结果，不读取用户账号，
不访问真实接码链接。使用实际 React、插件目录观察器、Clipboard 和 AudioContext，
检查立即读取、五秒时点、最多 60 次读取、五分钟后不再重启，以及切换页面后
验证码通知、复制和一次双音调度。取消、手机号解绑、插件 PID 变化后的迟到结果
均被忽略；四个账号同时完成时，关闭前三个提示可以继续查看第四个验证码。
1440×960 和 850×780 视口均已截图检查，按钮状态切换不增加表格行高。

最初 QA 在加载页面后才安装虚拟时钟，未接管应用壳已注册的目录定时器。
改为加载前安装时钟后，包含目录轮询与全部新增场景的最终整轮通过，
没有为通过检查放宽产品截止时间或取消条件。

证据位于 `/tmp/nexus-release-0.1.17-hclddz1z/checks.json`，
页面脚本、结果和截图位于
`/private/var/folders/xq/78x2bsq94x5__k5mc4vz02600000gn/T/nexus-sms-wait-qa-k8uaii4d/`。
临时浏览器与 QA 服务已关闭。音频验证证明节点成功调度，
未验证原生 WebView、操作系统扬声器、Windows 或真实接码供应商。

五处主程序版本统一为 `0.1.17`，AI package/manifest 为 `1.3.0`，
最低主程序为 `0.1.17`，CI 启动校验要求 21 个 AI RPC。
本次包含下一节已验收的实际生图测试；账号池与 SIM8 不升版。
未执行本地构建、打包、Rust 编译/测试/Clippy、签名或安装验证。
标签推送、远端插件 artifact 和 R2 上传结果见下节。

### 2026-10-28 标签与插件发布

发布提交 `ce82b29673aa3e2750601ebb3affa5715d10c07a` 已原子推送至
`main`、`codex/fix-macos-node-runtime` 和 `v0.1.17`。
Desktop release 运行 `40536850469` 已触发；插件任务 `122304297183` 成功，
生成 `plugin-market-v0.1.17`（artifact `12747708061`）。
实际下载的 artifact 已核对对应提交和 ZIP SHA-256：
`14e0a1c66ae7f8d187efea41c76fd6c36f0ee838dd5eee26c4161b4b77294cff`。

AI `1.3.0` 包大小为 170819 字节，最低主程序 `0.1.17`，
包 SHA-256 为 `7f31bfba37decfe302688bf57dcdda04a5650743cd8a772eae87fa27583b540a`。
包清单、四个包内文件摘要和实际启动握手均通过；下载包提供全部 21 个 AI RPC，
包括 `image.providers.testImage`。本机只执行 CI 产物的启动检查，没有重新构建。

2026-10-28 00:07（Asia/Shanghai）完成 R2 `--remote` 上传与回读：

- 新包写入 `plugins/studio.ai-image/1.3.0.nexuspkg`，远端回读摘要与 CI 包一致。
- 上传目录前重新读取并比较线上目录，确认没有并行修改；仅替换 AI 条目。
- 目录保留全部八项，其他七项逐项一致，历史包保留；未上传重打包的 Vinted `1.1.1`。
- 远端及公开 `catalog.json` 均与合并目录一致，公开 AI 包的摘要再次验证通过。
- 插件包使用一年 immutable 缓存，目录使用 60 秒缓存。

发布证据位于 `/tmp/nexus-release-0.1.17-hclddz1z/`：
`artifact-metadata.json`、`plugin-job.json`、`package-verification.json`、
`catalog.latest.json`、`catalog.recheck.json`、`catalog.remote.json`、
`catalog.public.json` 与 `publication.json`。
本次只等待配套插件 artifact，没有等待桌面矩阵或宣称安装包已编译、签名或安装验证。

## 2026-10-27 服务商实际生图测试与通道诊断

新增 `image.providers.testImage`，复用正式生图的请求、文件保存与异步记录流程；
页面将“测试连接”和“测试生图”分开，后者支持纯文字和单张参考图，
固定一张输出，不调用识图、不修改常用模型选择、不自动更换模型或重发请求。
本节记录实现验收阶段，当时尚未升版、提交或发布；现已纳入上节的新版范围。协议与旧项目完整对照见
[服务商生图测试](33-ai-provider-testing.md)。

在 macOS arm64、Node.js 24.18.0 下直接调用工具：

| 检查                                                                   | 实际结果                         |
| ---------------------------------------------------------------------- | -------------------------------- |
| AI 插件、AI 页面、Vinted 页面与图片联动、page-handoff、发布流程 Vitest | 38 文件、669 用例通过            |
| 桌面、AI 插件和测试入口 `tsc --noEmit`                                 | 全部通过                         |
| AI 插件、AI 页面和修改的发布流程用例 ESLint                            | 通过，零警告                     |
| Playwright、真实 React 页面和实际插件实现                              | 9 组流程通过，页面和控制台无错误 |

本轮改动文件的 Prettier 与 `git diff --check` 复查均通过。

最终测试命令：

```bash
rtk proxy env PATH="/Users/<user>/.nvm/versions/node/v24.18.0/bin:$PATH" pnpm_config_verify_deps_before_run=false pnpm exec vitest run plugins/ai-image/src apps/desktop/src/features/ai-image apps/desktop/src/features/vinted-monitor apps/desktop/src/lib/page-handoff.test.ts scripts/lib/release-workflow.test.mjs scripts/lib/release-config.test.mjs --maxWorkers=2 --reporter=dot
```

新增用例先观察失败再实现，覆盖准确模型匹配、测试参数限制、异步接受、
同一服务商的重复提交、测试记录与重启恢复、原模型手动重试、不改变最近选择、
通道错误与请求标识、敏感响应内容过滤、无效 JSON/Base64/图片签名。
界面覆盖未保存的同一服务商配置阻止测试、其他配置草稿保留、上传替换与取消、
关闭后的迟到响应、读取失败只刷新结果、旧插件方法和进程生命周期门禁。
更换生图模型占位提示后，首次复查有一条仍绑定旧示例模型的断言失败；
改为校验服务商模型填写提示后，最终整组测试通过。

浏览器检查使用临时目录中的 Vite 入口，地址为
`http://127.0.0.1:1428/__qa-provider-test`，标题为 `Nexus Provider Image Test QA`。
当前会话没有 Browser 插件，使用已有 Playwright；视口为 1440×1000 和 390×844。
实际加载 React 页面、AI 插件源码和临时磁盘存储，
仅替换 Tauri IPC 传输与 `qa-gateway.invalid` 的上游响应，
使用合成凭据和图片，不读取用户配置。

- 打开、关闭测试弹窗不发起生图；新增服务商草稿保留，只有识图模型的配置禁止生图测试。
- 修改已保存服务商但尚未保存时，连接测试与生图测试均禁用；恢复原值后可操作。
- 文生图只发送一次所选模型的请求，输出图片能够解码，最近模型选择不变。
- WebP、PNG 参考图经真实浏览器转换为 JPEG、分块上传和实际文件存储，
  后端发送 `image[]`、`n=1`，文件 MIME 为 JPEG、签名为 `ffd8ff`，未请求识图。
- `/models` 成功后仍能复现 503 通道不可用；显示中文原因、HTTP 状态与请求标识，
  刷新结果没有再次生成，长错误在窄窗口中可滚动查看。
- 首次记录读取失败后，点击刷新可恢复结果，不重复调用付费接口。
- 在 React 重绘前连续点击两次只提交一次；接受响应返回前关闭弹窗，
  后台继续完成，主历史列表仍刷新。
- 缺少新方法的旧插件禁用生图测试并显示更新提示，历史仍可读取。
- 最终一轮共发出 6 个受控生图请求，含一条预期的通道失败；
  无识图请求、框架错误覆盖层或控制台错误，两个视口的弹窗均在窗口内。

初次 QA 的虚拟入口自引用解析失败，随后因同一入口执行两次而出现重复
`createRoot` 告警；修正临时入口解析与根节点复用、重启 QA 服务后消除。
另一次在视口变化尚未稳定时测得旧高度，改为等待原布局断言满足后再截图，
没有放宽尺寸断言或修改产品请求协议。

本轮临时证据：

- `/tmp/nexus-provider-image-test-qa-8pui_so_/result.json`：最终流程、请求与记录。
- 同目录 `check.mjs`、`server.mjs`、`entry.jsx`：隔离 QA 入口与检查脚本。
- 同目录 `text-success-desktop.png`、`edit-webp-success-desktop.png`、
  `edit-png-success-desktop.png`、`channel-failure-desktop.png`、
  `channel-failure-narrow.png`：生成、改图和错误状态截图。

未调用真实付费服务商，不能据此确认用户当前模型分组已有可用通道。
图片响应验证覆盖结构、Base64 与格式签名，未引入完整图片解码器。
未执行本地构建、打包、Rust、Windows、原生 WebView、签名或安装验证。

## 2026-10-27 AI 识图与生图双模型

移除当前配置和执行路径中的独立文案模型；每个服务商至少配置识图、生图之一。
识图一次返回标题、描述和生图提示词，直接改图按识图、生成顺序执行，
智能场景方案直接复用标题、描述与视角提示词。新任务显式提交服务商和模型，
接受任务时持久化最近选择；配置变化使旧选择失效，历史重试保持原模型。
旧数据可读取，缺少新模型协议的插件只开放历史查看，不退回三模型执行路径。

在 macOS arm64、Node.js 24.18.0 下直接执行工具，未使用带构建前置步骤的根脚本：

| 检查                                                         | 实际结果                    |
| ------------------------------------------------------------ | --------------------------- |
| AI 插件、AI 页面、Vinted 页面与图片联动、page-handoff Vitest | 33 文件、483 用例通过       |
| 桌面、AI 插件与测试入口 `tsc --noEmit`                       | 全部通过                    |
| AI 插件与 AI 页面 ESLint，零警告                             | 通过                        |
| AI 代码与相关文档 Prettier、`git diff --check`               | 通过                        |
| Playwright、真实 React 页面与实际 AI 插件服务                | 8 个流程与 3 个异步场景通过 |

定向测试命令：

```bash
rtk proxy env PATH="/Users/<user>/.nvm/versions/node/v24.18.0/bin:$PATH" pnpm_config_verify_deps_before_run=false pnpm exec vitest run plugins/ai-image apps/desktop/src/features/ai-image apps/desktop/src/features/vinted-monitor apps/desktop/src/lib/page-handoff.test.ts --maxWorkers=4
```

测试包含模型身份匹配、旧文案专用配置不推断为识图、保存失败、
原凭据保留、记录与最近选择原子写入、重启恢复、结构化响应校验、
无额外文案请求、原模型重试、过时选择拒绝提交和来源关联。
追加覆盖首次读取与主动刷新乱序、插件生命周期与卸载后的迟到回调、
配置已保存但刷新失败后的同 ID 重试、确认删除与刷新失败的区分，
以及关闭规划/成片详情后仍刷新已接受任务的模型选择。
初次类型检查发现旧测试缺少显式模型字段及参数化用例数组展开问题，
修正对应夹具后，桌面与测试入口复查通过。

当前会话无 Browser 插件，使用仓库已有 Playwright 与 Vite，未运行构建。
浏览器 QA 采用临时文件存储、合成图片和受控上游响应：

- 模型表单只有两项；各自单填与同时填写可保存，两项空白被阻止。
- 首次不默认选第一个服务商；纯文字任务只请求所选生图模型。
- 直接改图只发一次识图、一次改图；保存标题、描述和自动提示词，
  WebP 经真实浏览器编码为 JPEG 再写入实际 AI 文件存储。
- 成片识图使用最近的识图组合，详情显示标题、描述与建议提示词。
- 重新创建插件实例并重载页面后，两组准确选择仍保留。
- 在生成弹窗内编辑服务商模型后，旧选择失效，重新选择才可提交。
- Vinted 交接通过受控图片 IPC 返回 WebP，前端真实转换 JPEG，保留来源；
  两视角方案只发一次识图、两次独立改图，未追加文案请求。
- 旧插件协议阻止新配置和识图，但历史仍可读；1440px、390px 截图已检查，
  窄窗口弹窗在视口内，最终完整执行无页面或控制台错误。

异步补充 QA 使用实际保存与生成接口，并控制 IPC 返回时机：
保存成功后让列表刷新失败，重试仍更新同一 ID 且省略 Key；
规划和成片识图在后台接受后、返回前关闭弹窗，再打开生成弹窗仍恢复最新选择。
三项均通过，未增加页面运行错误。

初次 QA 脚本遇到同名“新建生成”按钮定位歧义，以及窗口缩放后的布局尚未稳定。
改为明确定位顶部按钮、等待视口布局完成后截图，使用新的临时数据目录完整重跑通过；
未因此修改产品布局或放宽模型断言。记录：

- `/tmp/nexus-two-model-vitest.json`
- `/var/folders/xq/78x2bsq94x5__k5mc4vz02600000gn/T/nexus-two-model-qa-jldyz48p/result.json`
- 同目录 `async-result.json` 为三个异步交互验证结果。
- 同目录的配置、生成、详情及窄窗口截图与脚本。

未调用真实付费模型、读取用户业务资料或运行本地构建、打包、Rust、
Windows、原生 WebView、签名验证。以上为实现验收阶段记录；
后续版本准备和实际发布证据单独记录。

### 1.2.0 插件与 0.1.16 主程序发布准备

按用户“发新插件”的要求，将 AI package/manifest 统一为 `1.2.0`，
最低主程序设为 `0.1.16`。新表单编译在主程序中，旧版调用参数不兼容，
因此五处主程序版本同步为 `0.1.16` 并复用桌面配套插件 CI。
源码核对确认旧主程序在目录读取及安装时检查最低版本，
不会自动安装不兼容的 AI 新包；已安装旧版保持原状。

补充发布检查：发行工作流与配置 Vitest **2 文件、60 用例通过**，
覆盖全部 20 个 AI 方法缺失、摘要/大小/清单不一致、陈旧包混入与进程验证失败。
发布改动的 ESLint、Prettier、五处版本一致性与 `git diff --check` 均通过。
未重复执行已通过的功能用例，未执行本地构建或打包。
R2 公开入口已通过远端桶配置核对；实际上传与回读结果见下节。

### 1.2.0 插件发布与公开回读

提交 `f80f9d533f6cab761646db62f75b3fb9fecf56ae` 已推送到 `main` 和工作分支，
`v0.1.16` 标签指向同一提交。发行运行 `40482623817` 的插件任务 `122116465305`
已完成构建、加密打包、逐包启动验证与 artifact 上传。
下载的 `plugin-market-v0.1.16`（artifact `12722954133`）已核对运行 SHA、
清单、版本、包大小、包摘要与包内逐文件摘要。

下载后的 AI 包实际启动并提供 20 个 RPC，使用独立临时存储验证：
`modelConfigVersion: 2`、识图单填/生图单填/两者同填、拒绝两项为空、
拒绝旧三模型参数、缺少显式生图模型时拒绝任务、配置跨进程重启恢复。
拒绝的任务没有生成记录，未发起付费上游请求；本机只执行远端构件，没有重新构建。

2026-10-27 17:46（Asia/Shanghai）完成 R2 与公开入口回读：

| 项目       | 核对结果                                                           |
| ---------- | ------------------------------------------------------------------ |
| 对象       | `plugins/studio.ai-image/1.2.0.nexuspkg`                           |
| 最低主程序 | `0.1.16`                                                           |
| 文件大小   | `166433` 字节                                                      |
| SHA-256    | `ccb2651dbdc9d19c046589c4a3899c151ed78321ca6697d300b3cb07b03b9cc6` |
| 商店目录   | 共 8 项，只更新 AI；其他 7 项与发布前完全一致                      |
| 公开下载   | 目录和包均 HTTP 200，与上传的字节、摘要一致                        |
| 缓存头     | 包为一年 immutable，目录为 60 秒                                   |

上传前确认 `1.2.0` 对象不存在；先上传新包并经 R2/公开入口核对，
确认目录未被并行修改后更新完整目录。Vinted `1.1.1` 原条目与原包摘要保留，
没有上传 artifact 中重新打包的同版本包。
回执、远端产物、协议检查脚本及回读文件位于
`/tmp/nexus-ai-image-1.2.0-release-hoxabb4z/`，最终回执为 `receipt.json`。
按用户要求未等待桌面矩阵构建，不将插件完成视为主程序安装包已发布。

## 2026-10-26 0.1.15 启动高亮、Vinted 改图联动与默认浏览器外链

窗口启动从代理检测至确认运行期间高亮整行，停止操作不高亮。
Vinted 图库选中的原图由监控插件下载，在本机解码、按比例缩小到最长边 1536、
白底合成并转为 JPEG，经分块上传写入 AI 插件图片目录，再进入改图请求。
商品标题、品牌、尺码、成色、文字描述作为可编辑提示词，来源与选图顺序保持。
转换失败禁用生成并支持重试，不回退直连或自动调用模型。
商品、卖家及 AI 来源链接经 `external_url_open` 打开系统默认浏览器。

在 macOS arm64、Node.js 24.18.0 下直接执行工具：

| 检查                                            | 实际结果              |
| ----------------------------------------------- | --------------------- |
| 窗口、账号、AI、Vinted、SIM8、适配与发行 Vitest | 45 文件、631 用例通过 |
| 桌面、AI 插件、测试入口三组 `tsc --noEmit`      | 全部通过              |
| 全仓 `eslint . --max-warnings 0`                | 通过                  |
| 改动文件 Prettier 与 `git diff --check`         | 通过                  |
| 新原生模块及注册文件 Rust 1.93.0 格式检查       | 通过                  |
| Playwright、真实页面与实际插件服务              | 6 个交互流程通过      |

定向测试覆盖启动/停止区分、代理检测失败、延迟启动确认、转码取消与释放、
解码/编码失败、尺寸限制、MIME 与真实格式不符时拒绝落盘、JPEG 文件写入与
multipart 改图请求、来源历史、外链参数校验和调用失败反馈。
同时回归前序账号表格筛选、分页、解绑、乱序响应与批量创建行为。
新增的两个 Rust URL 校验用例未运行，不计入通过数量。

初次类型与 lint 检查发现新转码测试依赖全局 `Buffer` 和未使用参数；
已改用浏览器 API 与显式 mock 类型，桌面类型及全仓 lint 复查通过，
转码测试 11 项再次通过。没有新增依赖或修改工具链。

当前会话无 Browser 插件，使用仓库已有 Playwright 和直接启动的 Vite。
QA 地址为 `http://127.0.0.1:1428/__qa-release?view=monitor`，
采用合成商品和真实浏览器生成的 WebP，不读取用户数据或调用付费服务：

- 原商品、卖家主页和来源商品链接传给正确的原生命令；失败显示 toast，
  不在 WebView 内导航。
- 两张选中 WebP 经真实浏览器解码和 JPEG 编码；实际 Vinted 图片服务按归属读取，
  实际 AI 上传服务将 `.jpg` 写入临时目录，再构造真实 `/images/edits` multipart；
  两个输入的 MIME、扩展名和 `ffd8ff` 文件签名一致，保留商品来源。
- 损坏 WebP 阻止生成，重试恢复两张选择；无页面直连 CDN、无远程上传回退。
- 透明像素转换后为白色，小图尺寸和比例保持。
- 启动行在浅色和深色主题中可辨，行高不变；成功、失败后清除，停止不误标启动。
- 1440px 与 390px 截图已检查，无整页横向溢出、框架错误、运行错误或控制台警告。

QA 使用真实 React 组件、Vinted 图片服务、AI 图片持久化与请求构造，
仅替换 Tauri IPC、CDN 响应和模型响应；不代表真实代理、模型或原生浏览器验收。
临时脚本最初对重试按钮使用会随 DOM 移动的索引，改为逐一定位后完整重跑通过，
未为此放宽产品断言。截图中的失败 toast 来自显式测试原生命令失败。
脚本、图片与临时插件数据位于
`/var/folders/xq/78x2bsq94x5__k5mc4vz02600000gn/T/nexus-0.1.15-qa-0d2tvom0/`，
Vitest 报告为 `/tmp/nexus-0.1.15-vitest.json`。

本地未执行构建、打包、Rust 编译/测试/Clippy、原生 WebView 或 Windows 验收，
未声称已在真实 macOS/Windows 默认浏览器中验证打开。主程序版本为 `0.1.15`，
AI 插件为 `1.1.1`；Vinted 监控后端继续保留已发布的 `1.1.1`。
发布流程见[桌面发行](20-desktop-release-and-updates.md)和[插件商店](25-plugin-market.md)。

### 0.1.15 推送与插件发布证据

提交 `90aba602cb24ce78020af81e08441ec25ff9b2e2` 已推送到 `main` 与工作分支，
`v0.1.15` 标签指向同一提交。GitHub 发行运行 `40353462585` 已触发；
插件任务 `121679492700` 完成构建、打包、解包后启动验证与 artifact 上传。
下载的 `plugin-market-v0.1.15` 两个包均核对 ID、版本、文件大小、SHA-256、
包内清单与逐文件摘要；AI 新包在本机实际启动并完成 20 个 RPC 方法握手。
本机只执行远端构件，没有重新编译或打包。

2026-10-26 23:57（Asia/Shanghai）完成 AI `1.1.1` 的 R2 上传及公开入口回读：

| 项目     | 核对结果                                                           |
| -------- | ------------------------------------------------------------------ |
| 对象     | `plugins/studio.ai-image/1.1.1.nexuspkg`                           |
| 文件大小 | `166133` 字节                                                      |
| SHA-256  | `3efbc7c2267be63a4a68439823c0d83366187f7cd103aec51568795158fd23b4` |
| 商店目录 | 共 8 项，只更新 AI；其他 7 项与发布前完全一致                      |
| 公开下载 | 包与目录均 HTTP 200，字节摘要与上传产物一致                        |
| 缓存头   | 包为一年 immutable，目录为 60 秒                                   |

上传前确认新包对象不存在。先写包并回读，再确认远端目录未并行修改后写合并目录；
没有上传 artifact 中重新打包的同版本 Vinted 包。Vinted 线上 `1.1.1` 摘要仍为
`167ece76cfb4379014ae672a5347c1310b28f3909bb744f50e23fecfd02a3140`。
完整回执与回读文件保存在
`/tmp/nexus-0.1.15-release-readiness.KsLF0y/publication/receipt.json` 同目录。
临时 QA 服务已关闭。按用户约定没有等待桌面矩阵构建或安装包验收，
上述插件发布结果不代表 macOS/Windows 安装包已完成。

## 2026-10-26 账号标色、筛选、分页与手机号解绑

窗口表格新增账号状态筛选，与原搜索及分组条件取交集；窗口和账号池均将封禁账号
名称及状态标红。账号池新增创建时间列、状态/登录方式/手机号/窗口关联筛选和
20 / 50 / 100 条客户端分页。表头全选仅影响当前页，跨页和跨筛选保留选择，
删除或刷新后清理失效选择并收敛页码。两个表格的手机号均可直接解绑，
同时清空短信接码链接，保留账号其他资料、窗口关联及 SIM8 号码池。

在 macOS arm64、Node.js 24.18.0 下直接执行工具：

| 检查                                             | 实际结果              |
| ------------------------------------------------ | --------------------- |
| 窗口、账号池、SIM8、批量及原生适配定向 Vitest    | 12 文件、178 用例通过 |
| 桌面与测试入口两组 `tsc --noEmit`                | 全部通过              |
| 全仓 `eslint . --max-warnings 0`                 | 通过                  |
| 改动文件 Prettier 与 `git diff --check`          | 通过                  |
| Playwright、真实 React 页面与隔离 Tauri IPC 替身 | 10 个交互流程通过     |

定向测试分两组执行：账号池及周边 11 个文件、146 个用例，窗口页 1 个文件、32 个用例。
除表格行为外，还覆盖多个联系人保存乱序完成、过期读取失败后恢复、
插件重启隔离旧响应，以及资料不可用时已打开的编辑/关联/确认入口禁用。

浏览器检查使用 55 条合成账号和内存 IPC，没有读取或改写用户的账号、手机号及插件数据。
当前会话无 Browser 插件，使用仓库已有 Playwright 和直接启动的 Vite：

- 账号按创建时间倒序展示，显示本地完整日期时间；分页条数、上一页/下一页、
  组合筛选、无结果和重置筛选均生效。
- 当前页全选不影响其他页；跨页及筛选后的选择进入同一批量创建表单，
  刷新减少记录后，页码和已选数量随实际数据更新。
- 手机号复制、解绑成功、失败重试和防重复操作通过；解绑清理旧短信结果，
  迟到的短信响应不恢复旧弹窗，邮箱验证码继续保留。
- 另一个账号删除后等待列表读取时，当前账号解绑仍保留删除和解绑两项结果；
  窗口刷新期间保存的状态和手机号不会被旧响应恢复。
- 账号读取失败不显示可用的“添加账号”操作，不覆盖未知关联；
  插件停止时禁用状态筛选，失效绑定不归为未关联。
- 1440px、390px 和深色主题截图已检查：控件紧凑、窄屏表格局部滚动，
  分页可操作，无整页横向溢出、浏览器运行错误或控制台警告。

初次临时 QA 未重新载入更新后的外部夹具，导致短信完成计数断言超时；
重启临时 Vite 后恢复，未为脚本放宽产品行为。最终 `report.json` 的 10 项检查均通过。
临时脚本、报告及截图位于
`/var/folders/xq/78x2bsq94x5__k5mc4vz02600000gn/T/nexus-account-tables-qa-clfuo2rp/`，
`report.json` 保存交互结果，`validation.json` 保存最终桌面类型、lint、格式与差异检查；
`/tmp/nexus-account-tables-qa-current` 记录该目录。

本轮复用现有账号插件接口，未修改插件 RPC、持久化格式或独立版本。
按用户约定未执行本地构建、打包、Rust 编译/测试/Clippy、Windows 或原生 WebView
验收；上述页面检查使用 IPC 替身，不代表原生插件存储集成验收。
应用版本保持 `0.1.14`，本轮没有提交、推送、打标签或发布插件。

## 2026-10-26 0.1.14 指定内核版本与手机号解绑

设置支持指定完整包版本下载，创建窗口及两处批量入口支持选择已安装版本，
默认最新批次会固定首个成功结果的完整包版本；已有窗口的路径、版本和种子不可变。
窗口表格新增账号手机号快速解绑，同时清空短信接码链接，更新所有关联行，
保留账号其他字段、窗口关联和 SIM8 号码池。

在 macOS arm64、Node.js 24.18.0 下直接执行工具：

| 检查                                                  | 实际结果                                  |
| ----------------------------------------------------- | ----------------------------------------- |
| 运行时、窗口、账号、设置、SIM8、原生适配与发行 Vitest | 45 文件、561 用例通过；2 文件、9 用例跳过 |
| 升版后的发行配置与工作流回归                          | 2 文件、42 用例通过，属于上行用例的复跑   |
| 桌面、运行时、测试入口三组 `tsc --noEmit`             | 全部通过                                  |
| 全仓 `eslint . --max-warnings 0`                      | 通过                                      |
| 两个改动 Rust 文件的 1.93.0 `rustfmt --check`         | 通过                                      |
| Playwright、真实 React 页面与隔离 Tauri IPC 替身      | 10 个交互流程通过                         |

测试覆盖完整版本校验、精确下载不查询或回退最新、包修订及二进制显示版本不符时拒绝、
下载目标经 Node 子进程传递、失败与页面重开后的精确重试、清单读取恢复、
批量固定版本与独立种子、账号联系人写入排序和解绑失败恢复。
9 个真实浏览器集成用例没有配置独立二进制、缓存及测试激活码，按既有门禁跳过。
新增 Rust 用例覆盖缓存复用、精确下载、失败目标保留和编辑/重启后的固定绑定，
本轮未编译或运行这些用例，不计入通过数量。另做了 Rust 调用点、字段初始化与
借用关系的静态复核，未发现具体问题，不能代替编译结论。

UI 使用直接启动的 Vite、真实页面组件及合成账号/内存 IPC，没有读取或修改用户数据。
当前会话无 Browser 插件，使用仓库已有 Playwright：

- 设置：无效版本不发请求；下载中防重复；修改输入后仍重试原版本；
  页面重新挂载后从原生任务恢复目标；无激活码时两个下载入口均禁用。
- 单窗口：选择完整包版本后传入创建命令；编辑不展示版本选择器、不读取版本清单，
  保存保留内核与种子。清单失败不阻止默认创建，刷新也不清空显式版本选择。
- 批量：窗口与账号池入口均传递所选完整版本；部分失败重试保留原版本和种子；
  模拟上游更新后，同批后续窗口仍使用首个成功窗口的包版本。
- 手机号：保留复制入口；解绑期间所有同账号行禁用重复操作；
  成功后手机号与短信接码链接同时清空，其他账号字段和关联不变；
  失败保留显示数据，随后可成功重试。
- 1280px 与 390px 截图已检查，无整页横向溢出或弹窗越界，
  最终交互运行无浏览器运行错误、框架覆盖层或控制台警告。

初次临时 QA 入口未处理 React Refresh 的自引用路径，修正临时 Vite 解析后恢复；
批量代理脚本最初填写 SOCKS5 地址但未切换协议，按实际表单选择 SOCKS5 后通过。
这两次失败均属于验收夹具，没有为脚本放宽产品校验。
临时脚本、报告及截图位于
`/var/folders/xq/78x2bsq94x5__k5mc4vz02600000gn/T/nexus-0.1.14-qa-lfq4_1rm/`，
`report.json` 保存 10 项交互结果，`validation.json` 保存类型、lint 与 Rust 格式检查；
`/tmp/nexus-0.1.14-qa-current` 记录目录。

按用户要求未执行本地构建、打包、Rust 编译/测试/Clippy、真实付费内核下载与启动、
Windows 或原生 WebView 验收。前端替身与运行时 SDK 替身不代表实际付费计划或安装验证。
插件源码、版本和 RPC 未变化，不重新上传 R2。发布采用 `v0.1.14` 标签，
推送后只确认发行流程触发，不等待编译；安装包和更新清单以远端结果为准。

## 2026-10-26 0.1.13 代理、账号编辑与内核更新

窗口代理选择器新增用户名与已保存窗口占用，包含跟随默认代理的窗口，
编辑时区分当前窗口和其他窗口；占用失败不误报空闲，不限制共用。
窗口页复用账号池完整编辑表单，保存后刷新所有关联行并保留绑定。
内核设置新增官方最新稳定版本查询，显式下载刷新 SDK 版本查询缓存，
并核对完整包版本，拒绝把下载失败后返回的旧缓存当成升级成功。
插件源码、版本和 RPC 没有改动，无需重新上传 R2。

在 macOS arm64、Node.js 24.18.0 下直接执行工具：

| 检查                                                        | 实际结果                                  |
| ----------------------------------------------------------- | ----------------------------------------- |
| 浏览器运行时、代理、窗口、账号、设置、原生适配与发行 Vitest | 44 文件、500 用例通过；2 文件、9 用例跳过 |
| 升版后的发行配置与工作流回归                                | 2 文件、42 用例通过，属于上行用例的复跑   |
| 桌面、运行时、测试入口三组 `tsc --noEmit`                   | 全部通过                                  |
| 全仓 `eslint . --max-warnings 0`                            | 通过                                      |
| 三个改动 Rust 文件的 1.93.0 `rustfmt --check`               | 通过                                      |
| Playwright、真实 React 页面与隔离 Tauri IPC 替身            | 代理、账号和内核设置交互通过              |
| 最新版本查询源码直接连接官方元数据接口                      | 成功返回 macOS arm64 稳定版本             |

Vitest 覆盖代理分页完整读取与无效总数、默认代理引用、当前窗口排除、未知占用、
账号保存失败恢复与字段/绑定保留，以及官方版本响应校验、响应体大小限制、
缓存精确清理、完整数字修订比较和旧包返回拒绝。9 个真实浏览器集成用例未配置独立
二进制、缓存和测试激活码，按既有门禁跳过。新增 Rust 命令和回归用例尚未运行，
不计入上述通过数量。

UI 检查只使用合成账号、代理与内存命令替身，没有读取或修改用户数据：

- 创建和编辑代理：显示用户名、占用数量与窗口名称，默认跟随者计入；
  用户名搜索生效，已占用项仍可选择；当前窗口不重复计数；
  占用读取失败显示未知，刷新后恢复。代理池可打开完整用户名详情。
- 账号编辑：状态与备注保存后立即同步两条关联窗口行；密码、手机号、
  两类接码链接和绑定不丢失；失败保留草稿，重试成功后重新打开可读取保存值。
- 内核设置：进入时只检查版本，本地刷新不查询上游；检查失败明确标注旧结果，
  再次检查可取得完整新修订号；下载完成后更新清单并复查版本；
  没有激活码仍可查询，但不可下载。
- 1280px 与 390px 视口检查通过，无页面横向溢出、React 控制台错误或运行错误。
  弹层动画结束后重新截图并检查，窄屏表格横向滚动后用户名详情保持在视口内。
  首次代理脚本对窗口顺序的假设错误，改为匹配原生适配层实际创建时间倒序后通过，
  未为脚本调整产品排序。

直接执行 `kernel-release.ts` 的只读查询成功，返回当前 `darwin-arm64` 稳定包
`155.0.8059.39.1`；该值只是本次查询证据，没有写入实现。
请求没有读取或发送激活码，没有下载或启动浏览器。
真实下载、签名校验与用户网络代理仍需原生集成验证，不能由元数据请求或 UI 替身推断。

临时验收脚本、报告及截图位于
`/var/folders/xq/78x2bsq94x5__k5mc4vz02600000gn/T/nexus-0.1.13-qa-zy96bllj/`；
`report.json` 与 `proxy-report.json` 保存交互结果，
`/tmp/nexus-0.1.13-qa-current` 记录该目录。

主程序五处版本统一为 `0.1.13`，标签采用 `v0.1.13`。
改动文件 Prettier、五处版本一致性和 `git diff --check` 均通过。
按用户要求不执行本地构建、打包、Rust 编译/测试/Clippy、Windows 或原生 WebView
验收；标签推送后只确认发行工作流触发，不等待远端编译。
最终安装包、更新清单和正式 Release 状态以远端工作流结果为准。

## 2026-10-25 0.1.12 发行准备

根包、桌面包、Tauri 配置、Cargo 包与 Cargo 锁文件中的主程序版本统一为 `0.1.12`。
本次发布下节单一最新内核重构，停止支持旧基础内核窗口和旧迁移 manifest。
插件代码、独立版本及传输协议不变，不重复上传同版本插件包。

版本修改后追加执行发行配置与工作流回归：2 个文件、42 个用例全部通过。
发行元数据和文档 Prettier、五处版本一致性及 `git diff --check` 均通过。
下节 267 个用例及页面交互检查仍对应本次功能代码；本次只修改发行版本与文档，
没有重复运行完整功能和 UI 验收。

发行使用 `v0.1.12` 标签触发现有三平台构建、插件包校验和自动发布工作流。
按用户约定未运行本地构建、打包、Rust 编译/测试/Clippy，
推送后只确认发行工作流已触发，不等待编译结果。
安装产物、更新清单及正式发布状态以远端工作流结果为准。

## 2026-10-25 单一最新内核重构

移除基础内核的类型、下载与选择分支，以及新建窗口的手动版本输入。
单窗口、窗口批量和账号池批量创建统一由后台使用 SQLite 中的激活码解析最新稳定内核。
仅识别 SDK 的 `chromium-<完整版本>-pro` 安装目录；无激活码时在调用 SDK 前阻断，
不回退到公开内核。启动、快照和导入同样要求激活码。

已有受支持窗口继续使用原二进制、显示版本和指纹种子，不随下载更新重新绑定；
精确包版本准备只用于导入恢复，完整修订号和实际 Chrome 显示版本分别核对。
旧公开内核窗口不再支持启动、导出或迁移，需要重新创建；没有迁移或删除用户目录。
迁移 manifest 升级为版本 2 并删除内核类型字段，旧格式直接拒绝；
受支持窗口需用新版主程序重新导出，设备同步要求两端均升级主程序。

在 macOS arm64、Node.js 24.18.0 下直接执行工具：

| 检查                                                 | 实际结果                                  |
| ---------------------------------------------------- | ----------------------------------------- |
| 运行时、窗口、账号与原生适配器定向 `vitest run`      | 30 文件、267 用例通过；2 文件、9 用例跳过 |
| 桌面 `tsc --noEmit -p apps/desktop/tsconfig.json`    | 通过                                      |
| 浏览器运行时 `tsc --noEmit`                          | 通过                                      |
| 测试入口 `tsc --noEmit -p tsconfig.tests.json`       | 通过                                      |
| 全仓 `eslint . --max-warnings 0`                     | 通过                                      |
| 本轮 TS / TSX / Markdown 文件 Prettier               | 通过                                      |
| 本轮 Rust 文件 Rust 1.93.0 格式检查                  | 通过                                      |
| `git diff --check`                                   | 通过                                      |
| Playwright + 真实 React 页面 + 隔离的 Tauri IPC 替身 | 单窗口、两处批量入口和设置页交互通过      |

新增内核准备测试覆盖激活码缺失、最新 stable 调用、精确修订绑定、
SDK 返回其他包或公开内核时拒绝，以及失败后不进行无激活码重试。
运行时子进程测试直接执行 TypeScript 源码，不依赖重新构建的 `dist`。
9 个真实浏览器集成用例要求独立测试二进制、受管缓存和测试激活码，本轮未配置，因此跳过。
Rust 同步更新了接口及测试，并补充旧迁移格式拒绝、缓存命中仍需激活码的测试，
这些 Rust 用例尚未执行，不计入上述通过数量。

页面检查使用合成资料和内存 IPC，不读取或改写用户的窗口、代理、账号和激活码：

- 单窗口未填激活码不可创建；保存后刷新可恢复创建入口；创建不再查询内核清单，
  也不传内核类型或指定版本。
- 两处批量入口保留统一代理、完整配置、独立种子、停止恢复、部分失败重试、
  仅账号绑定重试，以及同一秒内实际创建顺序倒序展示。
- 设置页只保留一个下载入口，无激活码时禁用，完成后刷新清单；清单没有内核类型列。
- 1280px 与 390px 页面无整页横向溢出，截图已人工检查，无浏览器运行或 React 控制台错误。

临时验收脚本、报告与截图位于
`/var/folders/xq/78x2bsq94x5__k5mc4vz02600000gn/T/nexus-kernel-qa-cneigtbg/`，
`validation.json` 保存工具退出码与输出，`report.json` 保存页面检查结果；
`/tmp/nexus-kernel-qa-current` 记录该目录。
代码目录与发行脚本中的基础内核版本、类型、选择器和专用 macOS 语言补丁残留检查通过；
文档中的历史发行与验证记录保留，不代表当前支持范围。

按用户要求未执行本地构建、打包、Rust 编译/测试/Clippy、真实最新内核启动、
Windows、原生 WebView 或双机安装验收；上述页面替身不作为原生集成验证证据。
本节重构验证时应用版本仍为 `0.1.11`，尚未提交、推送、打标签或发布；
后续 `0.1.12` 发行准备见上节。

## 2026-10-25 0.1.11 发行准备

根包、桌面包、Tauri 配置、Cargo 包与 Cargo 锁文件中的主程序版本统一为 `0.1.11`。
本次交付窗口管理与 Vinted 账号池的批量创建功能；账号池复用现有插件协议，
插件版本保持独立，不因主应用界面变更重新发布同版本插件包。

版本修改后的检查全部通过：窗口、账号、原生 Profile 适配器与发行配置/工作流
共 13 个文件、122 个用例；桌面 TypeScript 无产物检查、改动文件 ESLint、
Prettier、`git diff --check` 及五处应用版本一致性检查通过。
页面交互证据见下节，本次没有重复运行 UI 验收。

此次发行使用 `v0.1.11` 标签触发现有远端构建，全部平台及校验作业通过后自动发布。
按用户约定不执行本地构建、打包、Rust 编译/测试/Clippy，
推送后只确认工作流已触发，不等待编译结果；安装产物与发布状态以远端结果为准。

## 2026-10-25 窗口与 Vinted 账号池批量创建

窗口管理新增按数量批量创建；Vinted 账号池增加多选、筛选范围全选和批量创建关联。
两处复用完整窗口配置表单，代理统一应用，每个窗口生成独立且在重试时保持的种子。
复用现有原生创建与账号插件关联命令，没有修改 Rust、SQLite schema 或插件 RPC。

在 macOS arm64、Node 24.18.0 下直接执行工具：

| 检查                                                 | 实际结果                   |
| ---------------------------------------------------- | -------------------------- |
| `tsc --noEmit -p apps/desktop/tsconfig.json`         | 通过                       |
| 本轮 8 个 TS / TSX 文件 `eslint --max-warnings 0`    | 通过                       |
| 窗口、账号与原生 Profile 适配器 `vitest run`         | 11 文件、80 用例通过       |
| Playwright + 真实 React 页面 + 隔离的 Tauri IPC 替身 | 两个批量入口的交互场景通过 |

新增 17 个批量规划与执行用例，覆盖数量/账号校验、长名称与随机碰撞、
统一代理、配置快照、串行执行、重复点击、创建部分失败、仅关联重试、
创建响应失败后的已保存结果核对、核对失败阻止重复写入、重复账号确认、停止恢复
及同一秒内早期失败条目重试成功后的严格新建倒序。
页面门禁检查同时覆盖网页预览不可创建真实窗口。

浏览器检查使用合成账号和内存 IPC 数据，没有读取或修改用户的窗口、账号或代理库：

- 窗口入口：手动代理无效时不发起创建；同批 3 个窗口使用同一代理、分组和配置，
  种子互异；Esc 不打断当前任务；停止后继续不会重复创建；返回表格后最新项在最上面，
  包括同一秒内原批次第一项失败后重试成功的情况。
- 账号入口：跨搜索保留选择、筛选范围全选/取消与清空选择；重复关联必须确认；
  当前默认代理固定为同一条目；部分关联失败后只重试绑定，成功项取消勾选。
- 共用表单的单窗口种子仍可编辑；390px 窄视口无页面横向溢出，
  1280px 与 390px 截图已人工检查；浏览器无运行错误或 React 控制台错误。

临时浏览器检查脚本、报告与截图位于
`/var/folders/xq/78x2bsq94x5__k5mc4vz02600000gn/T/nexus-batch-qa-q993_af3/`，
`/tmp/nexus-batch-qa-current` 记录该目录。
这是 UI 和调用流程证据，不是实际浏览器内核创建或插件持久化集成验收。
按用户要求未执行本地构建、打包、Rust 编译/测试/Clippy、Windows 或原生 WebView 验收；
本轮没有提交、推送或发布。

## 2026-10-25 Vinted 监控 1.1.1 插件发布

按用户要求单独发布 Vinted 修复。插件 package 与 manifest 同步为 `1.1.1`，
主程序保持 `0.1.10`。增加 `plugin-vinted-monitor@<版本>` 独立远程构建入口，
产物验证通过后上传 R2；线上目录回读基线为 8 个插件，Vinted 当前 `1.1.0`。
发布只替换该条目，其他 7 个插件和历史包保持原样。

版本调整后的本地检查全部通过：21 个文件、246 个用例；
插件 ESLint、插件及全仓测试 TypeScript 无产物检查、改动文件 Prettier 与
`git diff --check` 均通过。检查包含 Vinted 插件、对应前端、已有发行工作流、
发行配置和插件包完整性行为。没有本地构建或打包。

发布完成证据：

- 源码提交 `1b943be58cbedb1e959d3fdc3998f5b5deb24e44`，
  标签 `plugin-vinted-monitor@1.1.1` 已推送至远端，主程序未发布新标签。
- GitHub Actions `40160740399` 的插件构建、检查、打包、
  包摘要及实际启动检查全部成功；20 个 RPC 方法完整。
- 下载 artifact 的 ZIP 摘要与 GitHub 记录一致。另启动下载后的加密包，
  经真实逐行 RPC、独立临时存储和本机 `http://127.0.0.1:7890` 代理采集同一公开会员：
  success、1 页、12 件入库、failed=0、userFailed=0、truncated=false。
- R2 `nexus-studio-market` 已上传
  `plugins/studio.vinted-monitor/1.1.1.nexuspkg`，大小 834988 字节，
  SHA-256 为 `167ece76cfb4379014ae672a5347c1310b28f3909bb744f50e23fecfd02a3140`；
  远端回读与 CI 产物一致。
- 上传目录前再次回读原目录确认没有并发修改；只替换 Vinted 条目后上传，
  再回读逐项核对：目录仍为 8 个插件，其他 7 项内容完全不变，旧包保留。
- 公开 R2 商店域名经本机代理回读目录显示 `1.1.1`，下载新包摘要一致；
  本机直连该公开域名返回 HTTP 403，公开下载验收采用代理路由，
  不将此结果表述为任意出口直连可用。

## 2026-10-25 Vinted 采集会话修复与公开衣柜实测

用户指定公开会员 `https://www.vinted.com/member/3192040080`。
对照 `nexus-cart` 的前端监控入口以及后端 `urls.py`、`adapter.py`、
`wardrobe.py`、`transport.py` 和已安装 `vinted-api-kit` 的 `HttpSession`，
确认本插件缺少匿名会话初始化，并将归档用去 `www.` 站点误用为 HTTP 请求主机。

实测证据：

- 旧衣柜请求主机 `vinted.com` 返回 HTTP 302，Location 指向同路径 `www.vinted.com`。
  旧代码设置 `redirect: error`，在发出实际衣柜请求前就将该跳转变为网络错误，
  再显示笼统的“Vinted 接口暂时不可用”。
- 本机直连 `www.vinted.com` 首页初始化与衣柜请求返回 HTTP 403。
  已有 `http://127.0.0.1:7890` 代理下，首页 HEAD 返回 HTTP 200 和匿名 Cookie；
  带会话、站点请求头的衣柜 GET 返回 HTTP 200，含 12 件商品。
- 修复后用 Vite 源码加载方式执行实际 `VintedMonitor`，通过插件代理保存、
  监控保存、运行、运行记录查询、商品列表和详情路径完成实网采集。
  使用独立临时文件存储，无模拟上游响应，没有读取或修改用户现有插件数据。
  结果为 success、pages=1、discovered=12、inserted=12、failed=0、
  userFailed=0、truncated=false；1 位卖家资料获取成功。
- 新建存储实例重新读文件仍有 12 件商品，商品详情含原始列表对象和图片集合。
  示例商品 ID 为 `10497674856`，价格 `6.31 USD`。
  请求 Cookies 仅保留在内存，没有进入运行记录、商品归档或实测报告。

修复使用 `www.<host>` 首页、衣柜及卖家接口，`api.<host>` 目录接口保持不变；
已有去 `www.` 的商品身份与关联不迁移。`tough-cookie@6.0.2` 管理临时匿名会话，
401/403 最多刷新一次，429 不重试，所有阶段保持该轮所选代理和同一截止时间。
异常重定向阻断，记录安全的 HTTP 状态、失败阶段与分类；不输出原始异常或凭据。

先运行新增的会话回归用例，确认旧实现 9 项失败，再完成修复。在 macOS arm64、
Node 24.18.0 下直接调用工具，最终结果：

| 检查                                                      | 实际结果              |
| --------------------------------------------------------- | --------------------- |
| Vinted 插件与桌面 Vinted 页面 `vitest run --maxWorkers=4` | 18 文件、201 用例通过 |
| Vinted 插件 `eslint --max-warnings 0`                     | 通过                  |
| Vinted 插件 `tsc --noEmit`                                | 通过                  |
| 全仓测试入口 `tsc --noEmit -p tsconfig.tests.json`        | 通过                  |

回归覆盖 Cookie 跨页更新、过期与路径规则、不同站点/轮次隔离、目录同站点共享、
代理不切换、匿名会话失败、401/403 一次重试、429 不重试、重定向阻断、
初始化及刷新共用截止时间、状态和阶段诊断、异常脱敏，以及已有归档与代理协议测试。

未执行本地构建、打包、Rust 编译/测试/Clippy、Windows 或原生 WebView 验收。
本节修复验证时尚未改版本、提交或上传；后续独立 `1.1.1` 发布结果见上节。
已安装旧插件需要从商店更新，源码修复不会直接改变其本机包。
代理下的实测成功不代表其他网络出口能通过 Vinted 的访问限制。

## 2026-10-25 智能场景与 0.1.10 发行准备

主程序五处版本统一为 `0.1.10`，AI 生图与 Vinted 监控的 package/manifest
均为 `1.1.0`。本次合并下节已完成的 Vinted 代理、监控与商品表格、卖家资料、
图片转运和来源历史功能，并加入智能识图选场景与逐视角生成。

识图规划、生成和重试使用实际插件源码，模型响应由本地受控 HTTP 服务提供。
覆盖单图识别、100 个场景范围、JSON/数量/重复视角校验、用户约束、
独立识图模型和所选图片、逐视角 `n=1`、部分成功、原模型/提示词重试、
重启恢复、共享图片引用、活动任务回收保护和旧记录兼容。
最终状态写入短暂失败时，依据已经持久化的成功视角恢复状态，不重发图片或文案请求；
恢复本身无法写入时明确失败，不伪报完成。

列表采用逐层白名单摘要，测试以 100 条中文极值记录通过真实 RPC 编解码，
确认响应低于 1 MiB，详情和存储中的完整方案、提示词与来源保持不变。
另覆盖 Unicode 截取边界和超大旧数据的明确错误，不丢弃分页记录或截断标识。

在 macOS arm64、Node 24.18.0 下直接调用工具，最终检查全部通过：

| 检查                                             | 实际结果                                                        |
| ------------------------------------------------ | --------------------------------------------------------------- |
| 全量 `vitest run --maxWorkers=4`                 | 132 文件、1452 用例通过；2 文件、9 个真实浏览器用例按原配置跳过 |
| 全量 `eslint . --max-warnings 0`                 | 通过                                                            |
| 全量 `prettier --check .`                        | 通过                                                            |
| 桌面、测试、AI 生图和 Vinted 监控 `tsc --noEmit` | 四项通过                                                        |
| `git diff --check`                               | 通过                                                            |
| 应用五处版本与两插件 package/manifest 版本       | 一致                                                            |

仓库外的 Vite 验收页使用实际 React 页面、实际 AI 插件和独立临时文件存储，
以 HTTP 适配模拟宿主 IPC，模型服务仅监听本机。1280 × 800 与 760 × 720 下
共 12 项流程检查通过，控制台无错误：

- 一张参考图先调用一次所选识图模型，推荐客厅场景与三视角，确认前没有生图请求。
- 编辑公共提示词、视角名称和要求，切换 Tabs 后仍保留；实际三次改图均为 `n=1`，
  使用原始参考图，附加要求完整进入每个视角。
- 第二个视角返回 503 时，第一、第三张仍保存；手动重试只新增一次请求，
  保留原成功文件 ID，并按视角顺序恢复输出，不再次识图。
- 改变张数阻止提交旧方案；无效预设响应明确失败且不生成、不自动重试。
- 打开并关闭模型配置后保留参考图、已编辑方案与自由场景；自由场景允许附加要求为空，
  实际请求仍包含商品保真约束。
- 识图请求中途手动选场景，以及返回手动模式后复用方案，都保留用户明确的选择。
- 旧插件缺少规划方法时在请求模型前提示更新；窄视口无整页横向溢出，生成按钮可达。

修复后的详情读取使用顺序轮询和操作版本标识；定向测试验证旧响应不能覆盖新的重试，
切换记录或关闭弹层后旧回调失效。最终摘要实现接入后，主流程再次通过页面与真实插件验收。

本地未执行构建、打包、Rust 编译/测试/Clippy、真实付费模型、Windows、
原生 WebView 或覆盖安装。远程发行流程只为两个改动插件生成独立 artifact，
验证包摘要、清单、实际启动与方法握手后提供上传；桌面仍由三平台 CI 构建。
发布前已回读 R2 的八项目录，线上旧版为 AI `1.0.1`、Vinted 监控 `1.0.0`。
上传应下载本次 CI 产物，合并两项、保留其他六项和旧包，先上传包再上传目录并回读校验。
本节记录源码和发行准备检查，不将尚未完成的远端构建或上传描述为已完成。

## 2026-10-25 Vinted 独立代理、商品表格与 AI 生图联动

本轮实现参考 `nexus-cart` 的 `vinted-monitors`、`vinted-items` 页面及其后端业务行为，
沿用本项目的独立 Node 插件与 RPC。未修改 Rust 核心、版本号或发行流程，
未提交、推送、打标签、上传商店包或执行本地构建。

- Vinted 插件独立管理 HTTP、HTTPS、SOCKS5、SOCKS5H 代理与默认选择；
  监控可单独指定代理，商品列表、后续页和卖家请求固定同一轮代理快照。
  指定代理失效时阻断请求；旧前端编辑时省略 proxyId 保留已有选择，
  明确 null 才切换继承。停用监控可以保留仍存在的停用代理。
- 商品采用站点与来源 ID 的全局身份，保留首次快照和多监控关联。
  支持星标、复核、卖家监控、永久删除标记、过滤排序后分页。
  列表只返回摘要，get/star/availability 返回完整快照；测试的 100 条大快照列表
  不包含原始详情且响应低于宿主 1 MiB 行上限，存储数据未被裁剪。
- 旧 schema1 确定性迁移到 schema2，保留未知字段、冲突原记录与关联时间。
  删除监控保留商品归档，删除商品后旧请求和新采集都不能复活该商品；
  只有两次完整且可比的成功扫描可标记待核查，不自动判为已售出。
- 商品图与卖家头像由监控插件下载，限制来源、跳转、大小、MIME 与读取时长，
  分块传给 WebView 显示 Blob。图库和 AI 转运共用 4 并发队列；
  已取消但尚未返回的原生请求保留名额，避免切页时争抢后端下载额度。
- AI 保存公开商品来源与选图，按来源过滤后分页查询历史；旧插件缺少支持时明确提示更新。
  进入模型配置再返回保留原生成弹窗和草稿。成片识图的中断恢复由列表、详情共用，
  写入队列内复核活动任务，恢复本身不触发模型调用。

在 macOS arm64、Node 24.18.0 下直接执行工具，未调用会先构建的根脚本：

| 检查                                                     | 实际结果                                                        |
| -------------------------------------------------------- | --------------------------------------------------------------- |
| 全量 Vitest，`vitest run --maxWorkers=4`                 | 124 文件、1284 用例通过；2 文件、9 个真实浏览器用例按原配置跳过 |
| 全量 ESLint，`eslint . --max-warnings 0`                 | 通过                                                            |
| 桌面、测试、Vinted 监控和 AI 生图 TypeScript，`--noEmit` | 四项均通过                                                      |
| `git diff --check`                                       | 通过                                                            |

后端用例使用临时文件、合成上游与本机代理，实际验证 HTTP CONNECT/Basic、
HTTPS 代理证书、SOCKS 用户名密码和 DNS 解析位置、目标 HTTPS 证书与默认 443 端口，
以及代理不可用时可达目标也收不到直连请求。还覆盖认证保留、运行中修改配置、
分页/卖家共用 dispatcher、卡住的 SOCKS 握手取消、并发调度、存储失败恢复、
图片传输上限和来源校验。测试证书仅用于本机夹具。

临时 Vite 验收页使用真实组件与合成 IPC，在 1280 × 720 与 760 × 720 下通过：

- 代理新增、编辑保留原密码、插件默认切换、监控明确选择代理；
  URL 输入失焦后直接点击 20 × 96 推荐值，保存参数正确。
  验收曾复现异步校验提示挤动按钮导致点击失效，固定提示区高度后通过。
- 表格滚动与分页、点赞升降序、零赞/空值筛选、星标、详情核查与备注；
  读取错误与空结果区分，重试恢复；删除失败保留确认框，重试后正确移除。
- 图库选择第 1、3 张后向 AI 传递对应两张图片，经过监控插件分块下载和原始字节上传，
  没有调用 AI 的远程 URL 下载接口；手动提交的生成请求保留商品来源与两个文件 ID。
- 生成后从商品页读取对应历史，其他商品保持独立；
  无模型时从三张商品图进入配置，保存后返回保留来源、选图、提示词和张数，无重复上传。
- 窄视口不横向撑开整页，宽表格在自身区域滚动；操作结束的控制台无错误或警告。

夹具、脚本和截图均在仓库外，合成生成记录不代表真实模型产出。
未执行真实 Vinted、用户代理线路、账号操作、付费模型、原生 WebView、Windows、
Rust 编译/测试/Clippy、安装包、签名或发布。前端与两份插件源码需配套发布后，
已安装应用才能使用这些新方法；本节不作为线上版本已经更新的证明。

## 2026-10-24 0.1.9 发行准备

主程序五处版本统一为 `0.1.9`，包含下一节记录的窗口快捷备注失焦保存、
账号与接码弹层、代理检测自动关闭、AI 场景与独立识图、共享货源图片链路修复。
AI 生图与共享货源插件的包清单和 manifest 均升为 `1.0.1`，依赖版本不变。
功能验证沿用下一节的 1103 个通过用例及页面验收；升版后另执行发行配置和插件相关检查，
不重复运行已经通过且源码未再变动的全量检查。

升版后的发行配置、插件包格式、共享货源 manifest、AI 场景预设四个测试文件共 22 项通过。
五处主程序版本、两个插件的 package/manifest 版本一致性及工作区依赖选择均已核对；
发布工作流和本轮发行文档通过 Prettier 检查。
发布前回读 R2：商店共八个插件，本次两项线上旧版本均为 `1.0.0`，可升至 `1.0.1`。

按用户要求不执行本地构建、插件打包、Rust 编译或安装包生成。
`v0.1.9` 标签触发三平台发行工作流及独立 Linux 插件任务，全部任务成功后自动公开 Release。
插件任务仅构建 AI 生图、共享货源及其工作区依赖，打包后实际启动并验证宿主握手，
再保存 `plugin-market-v0.1.9` artifact。
推送后只等待插件产物，不等待桌面安装包编译；取回远端产物后，按最新 R2 目录合并两个插件条目，
先上传新包再更新目录，并回读校验摘要与版本。其他插件及旧版本包保持不变。
本节记录发行准备，标签推送、远端构建和 R2 上传的完成状态以对应服务实际结果为准。

## 2026-10-24 窗口交互、账号接码、场景识图与货源图片

本节记录 `v0.1.8` 之后的工作区源码改动。本轮没有修改版本、提交、推送、打标签或上传插件。

- 快捷备注离开编辑区域后自动保存，Enter 和保存按钮继续可用；重复提交被合并，
  Esc 和取消按钮不保存。展示与输入均为 22 px，写入失败保留草稿并提示，表格行不增高。
- Vinted 账号添加弹层分为选择已有与新建账号两个页签；手机号弹层分为验证码、
  号码池和编辑链接三个页签，限制可视高度并在内部滚动。
  号码与链接写入 Vinted 账号，窗口只显示关联账号信息；已有号码高亮并可复制，
  取码调用带账号 ID。号码池区分当前账号、其他账号占用与未使用，目录读取失败显示未知。
- 窗口确认运行后自动关闭代理检测弹窗；失败或状态未确认时保留反馈。
  移除了编辑窗口时重复解释固定内核和下次生效的文案。
- AI 生图提供 100 个原创欧美生活场景、10 类各 10 个，支持分类与搜索。
  自定义约束完整保留，旧预设 ID 兼容。独立识图模型可读取第一张或明确指定的参考图，
  详情也可选择单张成片识图；保存模型与选图快照，失败重试保持原选择。
- 货源图片不再由 WebView 直接请求 CDN，改为插件下载、分块传输、Blob 显示，
  继承应用代理并避免原 CSP 对远程图片的限制；失败明确提示且可重试。
  送入 AI 生图的远程参考图上传完成后同样使用 Blob 预览。
  验收还复现并修复了重复点击当前分类或商户后列表一直加载的问题。

在 macOS arm64 使用固定 Node 工具链直接执行，未调用会先构建的根脚本：

| 检查                                                 | 实际结果                                                        |
| ---------------------------------------------------- | --------------------------------------------------------------- |
| 完整 Vitest，`vitest run --maxWorkers=4`             | 109 文件、1103 用例通过；2 文件、9 个真实浏览器用例按原配置跳过 |
| 完整 ESLint，`--max-warnings 0`                      | 通过                                                            |
| 桌面、测试、AI 生图与共享货源 TypeScript，`--noEmit` | 四项均通过                                                      |
| 完整 Prettier 与 `git diff --check`                  | 通过                                                            |

临时 Vite 页面使用真实组件与合成 IPC，在 1280 × 720 浏览器视口中验证：

- 修复前备注失焦不保存、行高从约 56.14 px 增至 62.14 px；修复后展示、编辑和写入失败
  均保持约 56.14 px。失焦保存、刷新保留、显式保存只写一次、Esc/按钮取消与失败恢复均通过。
- 启动成功自动关弹窗、启动失败保留错误、未确认状态保留弹窗，以及稍后读取到运行状态后关闭均通过。
- 账号页签切换、账号 ID 取码、验证码显示、手机号复制、选号后立即更新账号、
  仅修改接码链接保留号码、其他账号占用提醒与目录失败时不误报“未使用”均通过。
- 100 场景列表、10 类筛选、中英文关键词、自定义要求和独立识图配置保存均通过。
  组图选择第二张参考图时，请求带第二张的文件 ID 与独立服务商 ID，改图仍带两张输入；
  详情默认第一张和指定第二张成片识图均带对应文件 ID。
- 货源头像、商品缩略图、详情主图、缩略条和 AI 远程参考图都解码为 Blob 图片；
  模拟下载失败后显示原因，恢复后刷新成功。重复选择当前分类和商户不再清空列表。
  最终页面控制台未记录错误或警告。

合成页面不调用真实账号、验证码、浏览器 Profile 或付费模型；夹具与截图均在仓库外。
图片服务另用本次 TypeScript 源码下载了三张真实公开 CDN 图片，并验证大图分块不超过宿主
1 MiB RPC 行上限，细节见[共享货源插件](21-shared-supply-plugin.md)。
这证明当前代码的公开图片兼容性，不能据此断定用户故障电脑的具体网络原因。

未执行本地构建、Rust 编译/测试、安装包生成、原生 WebView、Windows、真实代理或付费模型调用。
本次新增插件方法需要随主程序配套发布 AI 生图与共享货源插件；源码检查不等于已安装版本已经更新。

## 2026-10-24 0.1.8 窗口排序、快捷备注与动态插件导航

主程序五处版本统一为 `0.1.8`，包含此前尚未发布的动态插件导航、
SIM8 页面和账号联动改动，以及本次窗口排序和行内备注编辑。
SIM8 插件源码采用工作区已有的独立版本 `1.0.1`；本轮不重新打包或上传商店。

- 窗口清单原先按随机 ID 排列，创建后又在前端追加到末尾。现改为创建时间倒序，
  同秒记录使用 SQLite 插入顺序倒序；前端保持同一规则，新创建的窗口立即置顶。
  编辑备注、打开窗口、刷新列表均不按名称或最近打开时间重新排列。
- 备注通过独立原生命令仅修改 SQLite JSON 中的 `settings.note`，不使用过时的页面
  快照覆盖其他配置。运行中的窗口可修改备注，迁移、恢复与安装互斥仍生效。
  行内输入支持 Enter 保存、Esc 取消，失败保留输入；成功反馈以原生返回值为准。
- 插件二级菜单由已安装且启用的目录生成，安装、卸载、聚焦及定时读取都会刷新。
  读取失败保留已有入口并提供重试；当前插件被移除时返回插件中心。
  SIM8 使用随主程序发布的专用页面，没有页面适配器的新插件显示通用详情。

本轮在 macOS arm64 直接执行检查，未使用会先构建的根 `test`、`typecheck` 或 `check` 脚本：

| 检查                                     | 实际结果                                                                 |
| ---------------------------------------- | ------------------------------------------------------------------------ |
| 完整 Vitest，`--maxWorkers=4`            | 104 文件、1019 用例通过；2 文件、9 个真实浏览器用例跳过                  |
| ESLint，`--max-warnings 0`               | 通过                                                                     |
| 桌面、测试与 SIM8 TypeScript，`--noEmit` | 三项均通过                                                               |
| 完整 Prettier 与 `git diff --check`      | 通过                                                                     |
| Rust `cargo fmt --check`                 | 通过；只检查格式，未编译                                                 |
| 排序回归                                 | 先观察到旧实现返回随机 ID 顺序的失败；修复后原生适配层 11 项用例全部通过 |

五处主程序版本及 SIM8 包/manifest 版本一致性检查通过；
本次 79 个变更和新增文件未发现真实激活码、GitHub 令牌或私钥格式的字面量。

临时 Vite 验收页使用真实页面组件与合成 IPC，检查了故意打乱的记录仍按新旧排列、
连续创建的同秒记录置顶、刷新后顺序保持、运行中编辑备注、Enter 保存、Esc 取消、
失败保留草稿及重试成功。动态菜单检查覆盖安装 SIM8、进入专用页面、
目录失败后保留入口和重试、卸载当前插件返回中心及未知插件通用详情。
窗口页面本轮浏览器控制台没有错误或警告。验收夹具与截图保留在仓库外，
未写入真实窗口、账号、插件或用户数据库。

新增 Rust 用例覆盖持久排序、备注重开后保留且不影响其他字段、
运行状态保持及迁移/恢复/安装互斥；按用户要求未编译或执行这些用例。
最终 Rust 编译、测试、Clippy、三平台打包和安装包验证由 CI 执行。
本轮未执行本地构建或安装包生成，也未验证 Windows、新机器安装或真实原生 UI 保存链路。
`v0.1.8` 标签触发现有发行流程，推送后不等待远程编译，不将标签推送描述为安装包已可下载。

## 2026-10-24 0.1.6 发行准备

根包、桌面包、Tauri 配置、Rust 包和 Cargo 锁文件中的主程序版本统一为 `0.1.6`，
包含后台下载及“立即更新”提示、原生安装互斥锁、迁移运行痕迹排除、
实时激活校验和 SOCKS5 默认目标端口修复。依赖与插件版本保持不变。

按用户要求，本轮不执行本地构建、Rust 编译或安装包生成，也不等待远程构建结果。
发版前五处版本一致性、Rust fmt、发行配置与相关文档 Prettier、`git diff --check`
均通过；变更文件未发现真实激活码格式的字面量。功能测试的实际结果及未验证范围见下一节，
不得将此前部分通过的测试记录视为最终 Rust 代码已通过。
`v0.1.6` 标签触发现有 GitHub Actions 三平台发行流程，全部构建和包内运行时检查
成功后自动公开 Release。更新源地址与签名公钥保持不变，本次无需发布插件包。

## 2026-10-24 后台下载、迁移运行痕迹与激活校验

本节记录 `0.1.5` 发布后的工作区改动，不代表已发布安装包包含这些修复。

- 更新由应用级控制器持有，后台下载并等待签名校验成功，再显示常驻“立即更新”提示；
  页面切换和关闭提示保留当前进程内的下载结果。原生安装锁覆盖待启动、运行、关闭中的窗口
  与迁移操作；安装前刷新已离开弹窗的同步任务，避免完成任务一直占用安装条件。
- 浏览器快照只新增排除 `user-data` 根目录的 `RunningChromeVersion`、`Last Browser`；
  继续拒绝未知链接和特殊文件，保留站点持久数据。文件导出与设备同步共用此修复。
- 激活码保存改为独立空缓存下的在线 SDK 校验，最多等待 20 秒，失败不覆盖 SQLite；
  不再把接口拒绝直接解释成过期。SOCKS5 请求修复了默认目标端口被转换为 0 的错误。

实际执行结果：

| 检查                                      | 结果与边界                                                                                                                                                     |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ESLint、Prettier、工作区与测试 TypeScript | 本轮聚合检查的这些阶段通过                                                                                                                                     |
| 默认并发 Vitest                           | 883 通过、1 失败、9 跳过；版本探测子进程触及原有 2 秒超时                                                                                                      |
| 限制并发后完整 Vitest                     | 直接执行 `vitest run --maxWorkers=4`，92 文件、884 用例通过，2 文件、9 个真实浏览器用例跳过；未放宽断言或超时                                                  |
| SOCKS5 回归                               | 先观察到 3 个预期失败，修复后 5 项通过；用本地代理检查实际握手中的 HTTP 80、HTTPS 443 和自定义 8443 端口                                                       |
| 激活缓存回归                              | 先观察到 3 个预期失败，修复后 5 项 Rust 用例通过；使用固定 SDK、合成密钥、替代 fetch 和临时 SQLite。之后将离线缓存夹具改为明确过期，最终版本未重新编译         |
| 迁移运行痕迹回归                          | 先观察到 4 个预期失败；修复后 42 项 `transfer_` Rust 用例通过，fmt、check 与 Clippy 通过。这些结果早于后续安装互斥锁及同步状态刷新改动                         |
| 更新 UI                                   | 临时浏览器验收页以模拟原生调用验证下载、验签等待、切页、常驻按钮、运行窗口阻断与重试、模拟安装和重启；控制台无错误，不是实际安装验证，且早于新增原生安装锁入口 |

聚合 `pnpm run check` 在默认并发 Vitest 超时处以 1 退出，未执行其后续构建和 Rust 阶段，
不能记录为整体通过。后续单独的桌面生产构建与 Rust 测试编译已按用户要求终止，
之后不再运行本地构建；已确认这两次构建的进程均已退出。
最终新增的安装互斥锁、任务状态刷新及 Rust 错误分类测试尚未编译运行，
由 CI 验证；新增的“关闭同步弹窗后仍可安装”回归只完成源码，未获得红灯或绿灯结果。

按用户要求，2026-10-24 01:22 与 01:24（UTC+8）分别对两条激活码请求官方校验接口；
直连与修复后的系统 SOCKS5 代理结果一致，一条返回 `valid: true`，另一条返回 `valid: false`。
两条响应均为 HTTP 200、`plan: free`、`expires: null`，没有拒绝原因字段。
因此不能认定被拒绝的激活码过期，也不能靠本地修复使其通过上游校验。
没有覆盖用户 SQLite 中的激活码，记录、夹具和源码均不保存完整真实激活码。
另一次临时最新内核启动返回会话限制 76，不是许可拒绝 77，不作为最新内核可并发的证据。

尚未验证：最终 Rust 编译/测试、真实安装覆盖与重启、Windows、双机 LAN 同步和
用户原始失败 Profile。本节检查时尚未创建提交、标签、Release 或新安装包；
后续 `0.1.6` 发行准备见上一节。

## 2026-10-24 0.1.5 发布前检查

主程序五处版本统一为 `0.1.5`，Cargo 锁文件仅调整应用版本，依赖及插件版本不变。
版本调整后的完整 `pnpm run check` 已执行并以 0 退出：

- ESLint 零警告、Prettier、工作区与测试 TypeScript 检查通过。
- 根 Vitest：90 文件、849 用例通过；2 文件、9 个真实浏览器用例默认跳过。
- 共享包、插件及桌面前端生产构建通过；保留既有主 chunk 超过 500 kB 的体积提醒。
- Rust check、fmt 与 all-targets Clippy `-D warnings` 通过。
- Rust 全量测试：146 通过、0 失败、1 个原有可见浏览器冒烟忽略。

本机高负载使前端生产构建耗时约 8 分 33 秒，但命令最终正常完成。
macOS 145 双窗口并发的独立实测范围见下一节。
本次由 `v0.1.5` 标签触发远程三平台发行构建，按用户要求不等待远端编译结果；
仅在全部发行作业成功后自动公开 Release。未重新生成本地安装包，也未重新上传插件商店。
本机检查不替代 Windows、新机器安装或最新内核免费计划的并发验证。

## 2026-10-24 创建窗口时选择内核

原实现只要 SQLite 中存在激活码，就自动为新窗口准备最新内核。
创建表单现在明确传入基础/最新类型，始终默认基础内核；基础通道可以填写完整包版本，
不受新版通道的免费计划版本固定限制。已有窗口的二进制、版本和指纹绑定保持不变。

本机 macOS arm64 实际检查：

- 工作区与测试 TypeScript、共享包和插件构建、桌面前端生产构建通过。
- ESLint 零警告；Rust fmt 与 all-targets Clippy `-D warnings` 通过。
- 根 Vitest：90 文件、849 用例通过；2 文件、9 个真实浏览器用例默认跳过。
- Rust 全量测试：146 通过、0 失败、1 个原有可见浏览器冒烟忽略。
- 新增 Rust 用例覆盖已存免费激活码仍创建基础窗口、基础精确版本、
  新版所需激活码及版本固定限制、非法版本拒绝、重启后旧窗口绑定不变。
  准备进程使用合成激活码和临时 SQLite，不访问真实用户凭据。
- 浏览器中通过临时组件验收页验证基础/最新切换、完整版本输入、
  切换后旧版本清空、未激活时禁用新版及 Pro 的新版版本输入；
  控制台无错误或警告。页面使用合成状态，不代表原生保存链路已完成 UI 验收。
- 单独通过真实 `profile-runner` 同时启动两个独立临时 Profile。
  macOS arm64 基础包 `145.0.7632.109.2`（二进制报告 `145.0.7632.109`）
  的两个可见窗口均返回 `NEXUS_READY`，同时保持运行后正常关闭，适配进程均以 0 退出。
  启动环境包含合成激活码，以覆盖应用已有激活码时的 SDK 启动路径；
  未使用真实账号、用户 Profile、代理或最新内核。

前端构建保留既有主 chunk 超过 500 kB 的体积提醒。
Windows、真实免费激活码下最新内核的席位行为，以及安装包内 UI 保存流程未在本轮实测。
该功能验证阶段未修改应用版本或发布；后续 `0.1.5` 发行准备见上一节。

## 2026-10-23 Windows CI 启动通道测试修复

`0f11f43` 对应的主分支与 `v0.1.4` 质量工作流中，Windows 在
`closed_startup_output_terminates_the_runner_and_releases_the_window` 失败；
主分支运行编号为 `39964998990`。该作业 Rust 编译成功，测试结果为
136 通过、1 失败、1 忽略；JavaScript 与 macOS 质量作业均成功。

原因是测试脚本使用 `fs.closeSync(1)` 关闭 stdout，而固定 Node 24.18.0 的
Windows 实现对标准文件描述符只返回成功，不真正关闭句柄。
脚本因此直到 7 秒定时退出才关闭启动通道，违反测试原有的 3 秒断言。
修复将夹具改为由项目 Rust 工具链编译的独立进程，直接关闭 Unix 文件描述符或
Windows 系统管道句柄，保持 stderr 打开以验证宿主确实终止了进程。
保留原时限，并检查配置已送达、会话、调度占用和迁移锁均已释放。

本机 macOS arm64 实际检查：定向测试通过；完整 Rust 测试 140 通过、
0 失败、1 个原有浏览器冒烟忽略；Rust fmt 与 all-targets Clippy
`-D warnings` 通过。Windows 修复结果需由新提交触发的 CI 确认，
不将本机结果描述为 Windows 已通过。
改动仅影响测试与文档，不修改应用运行逻辑、依赖、版本或已有发布标签。

## 2026-10-23 0.1.4 发布前检查

主程序五处版本统一为 `0.1.4`，代理池为 `1.0.2`，Vinted 账号池为 `1.0.1`，
新增窗口同步插件以 `1.0.0` 发布。源码保留原有 SQLite/迁移字段，
全部浏览器启动入口显式关闭 SDK 数据库查询；可选数据库相关依赖从生产部署中排除。

当前源码实际检查：

- 工作区与测试 TypeScript、包/插件构建、桌面前端生产构建通过。
- ESLint 零警告、Prettier、Rust fmt 与 all-targets Clippy `-D warnings` 通过。
- 根 Vitest：88 文件、839 用例通过；2 文件、9 个真实浏览器用例默认跳过。
- Rust 全量测试：140 通过、0 失败、1 个原有可见浏览器冒烟忽略。
- 单独部署生产运行时到仓库外临时目录，使用随附 Node 加载 SDK 成功；
  从 SDK 自身位置解析 `mmdb-lib`、`socks-proxy-agent` 均为不存在。
- 该生产运行时的 6 个真实 macOS 145 代理启动场景全部通过。
  用例清除 `NODE_PATH` / `NODE_OPTIONS`，从空缓存开始并禁止数据库下载，
  检查认证代理、在线 API 备用接口、页面时区/语言与 WebRTC IP 参数。
- 自动更新提醒覆盖启动延迟、周期检查、同版本去重、失败静默重试、
  网页/开发构建禁用、不重叠请求，以及退出后迟到结果的资源释放。
  toast 的 12 秒显示时长有回归测试。
- 三个待发布插件包均实际解包、启动并握手成功；代理池 31 个方法、
  账号池 13 个方法、窗口同步 4 个方法。其余四个包与原 R2 清单摘要一致。
- 三个新包及包含七个插件的清单已上传到 `nexus-studio-market`。
  上传后通过 Wrangler `--remote` 回读清单与全部七个包，
  清单字节与本地一致，包大小及 SHA-256 全部一致。

前端构建仍有主 chunk 超过 500 kB 的既有体积提醒。
这些检查不代表 Windows、新机器安装、真实外部代理或跨设备同步已验证。
本次标签由 GitHub Actions 构建发行文件，按用户要求不等待远端编译结果。
此前生成的本地 `0.1.3` 修复 DMG 不改名为 `0.1.4`。

## 2026-10-23 在线出口匹配与空缓存启动

本轮将出口匹配改为 ipwho.is 与 IP.SB 在线接口，不使用 SDK GeoIP 数据库路径。
原来的真实代理测试预填了开发机的 GeoLite2 数据库；移除预填、禁止数据库下载后，
旧代码在 `authentication=geoip` 场景以“GeoIP database is unavailable”失败。
这是已复现的新机器空缓存问题，不能据此认定所有远端失败只有同一个原因。

修复后的实际检查：

- 工作区及测试 TypeScript、包与插件构建通过；ESLint 零警告，Prettier 通过。
- 根 Vitest：87 文件、831 用例通过；2 文件、9 个真实浏览器用例默认跳过。
- 其中 5 个独立进程测试使用本地 HTTP/HTTPS 认证代理，覆盖正常查询、主接口 429
  后切换备用接口、代理 407 阻断；确认特殊字符密码完整传递，失败不改走直连。
- 单独执行真实 macOS 145 浏览器测试，6 项全部通过：无认证、简单认证、特殊字符
  密码、在线匹配、手工时区/语言优先、主接口限流后成功切换备用接口。
- `runtime:stage` 完成官方 Node 校验下载、生产依赖部署和实际依赖加载检查。
  随后使用 staged Node 与 staged runner 再执行上述 6 个真实场景，全部通过。
- Rust 全量测试：140 通过、0 失败、1 个原有可见浏览器冒烟忽略；
  修正格式后，fmt 与 all-targets Clippy `-D warnings` 通过。

两次真实浏览器测试都使用独立空缓存和临时 Profile，禁止全局 fetch 下载数据库；
生产运行时复测还清除子进程 `NODE_PATH` / `NODE_OPTIONS`。在线 API 与页面请求穿过本地认证
SOCKS5 fixture；实际核对页面时区/语言、Chromium WebRTC IP 参数与数据库不存在。
测试证书只由测试子进程信任。另实际请求两个公开 API，确认主接口的 `timezone.id`
与备用接口的 `timezone` 字段可读取，不将本地 fixture 结果冒充真实第三方代理测试。

随后按用户要求生成包含在线查询修复的本地 macOS arm64 安装包：
`apps/desktop/src-tauri/target/release/bundle/dmg/Nexus_0.1.3_aarch64.dmg`，
52,968,683 字节（50.51 MiB），SHA-256 为
`65e98740062287256112d1e7d5ba296c6891fa72338a9cd8a6f76b65ca63943b`。
`desktop:package`、DMG 校验和、只读挂载后的整包签名与 Node JIT/依赖检查均通过；
镜像内 18 个运行时 JavaScript 文件与本次构建逐一摘要相同，包含在线查询模块。
同时生成 `.app`、更新压缩包与更新签名。此包采用 ad-hoc 签名，未进行 Apple 公证。
本次未提交或推送新标签；本地修复包沿用 `0.1.3`，与不含此修复的远程
`v0.1.3` 构件应区分。未执行 Windows、新机器安装、真实第三方代理或新版激活内核验证。

## 2026-10-23 0.1.3 推送前检查

根包、桌面包、Tauri 配置、Rust 包和 Cargo 锁文件中的主程序版本统一为 `0.1.3`。
窗口同步插件最低主程序版本同步为 `0.1.3`；插件版本继续独立管理。
以下检查在版本调整后的源码上重新执行，全部以 0 退出：

- 工作区和测试 TypeScript、共享包与插件构建通过。
- ESLint 零警告，Prettier 检查通过。
- 根 Vitest 为 85 文件、820 用例通过；2 文件、8 用例因未提供真实浏览器入口跳过。
- Rust 全量测试为 140 通过、0 失败、1 忽略；忽略项为原有可见浏览器冒烟。
- Rust fmt 与 all-targets Clippy `-D warnings` 通过。
- 五处主程序版本一致，远程 `main` 是当前分支祖先，目标标签 `v0.1.3` 尚未使用。

本次通过 `v0.1.3` 标签触发远程三平台 Release 构建，
构建及正式发布结果以 GitHub Actions 为准；本机检查不替代 Windows 安装验证。
此前本地 `0.1.2` DMG 保留原版本和路径，不改名为 `0.1.3`；
本次没有重新执行本地桌面安装包构建，也没有上传插件商店。

## 2026-10-23 代理启动、加密迁移与设备同步

本轮源码包含默认 GeoIP、代理启动修复、窗口加密导入导出、关联账号/代理迁移、
窗口同步插件和更新源/应用代理接入。应用与插件均未在本轮发布，
本机检查不改变已发布的 `v0.1.2` 安装包。
验证使用 macOS arm64、Node.js `24.18.0`、pnpm `11.17.0` 和 Rust `1.93.0`。

当前最终源码上的实际检查：

ESLint 零警告、工作区与测试 TypeScript、Prettier、共享包/全部插件/桌面前端生产构建、
Rust check、Rust fmt 与 all-targets Clippy `-D warnings` 均通过。
最终 Rust 全量为 **140 通过、0 失败、1 忽略**；
忽略项为原有可见真实浏览器冒烟，不能与下方独立运行的 8 项浏览器检查混淆。
生产构建保留主 chunk 大于 500 kB 的体积告警。

| 检查           | 结果                                                                                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 根 Vitest      | 85 文件、820 用例通过；2 文件、8 用例因未设置真实浏览器测试入口跳过                                                                                           |
| 浏览器运行时   | 传入本机真实内核与 GeoIP 数据库，18 文件、133 用例通过，无跳过；包含根套件已有用例，不与根用例数相加                                                          |
| 原生迁移       | 19 项定向 Rust 测试通过，覆盖完整内核包身份、实际显示版本、失败回滚、插件收据、恢复检查点和双向同步                                                           |
| 生产运行时准备 | `runtime:stage` 完成官方 Node 校验与生产依赖部署，SDK 从自身位置加载 GeoIP/SOCKS 依赖通过；清除 `NODE_PATH`/`NODE_OPTIONS` 后，随包 Node 实际探测内核版本通过 |
| 同步插件包     | 本地 `.nexuspkg` 实际解包、启动与握手通过，返回 `sync.offer/receive/status/cancel` 四个方法；未上传商店                                                       |

`pnpm run check` 的最终一轮在最后 Clippy 步骤发现不必要的路径分配与 `.err().expect()`，
因此该次聚合命令以非零退出。按提示修正后重新执行完整 `rust:test` 和 `rust:lint`，
均以 0 退出，得到上述最终的 140 项原生测试及静态检查结果；JS 与前端源码未再修改。

真实浏览器的 8 个场景使用临时 Profile 和本地 HTTP/HTTPS/SOCKS5 fixture，
没有使用或修改当前应用中的窗口、外部代理和平台账号。覆盖无认证 SOCKS5、简单认证、
特殊字符密码、自动 GeoIP、手动时区/语言配合 GeoIP、恢复到空目录、恢复到目录副本，
以及恢复前阻断旧 Cookie 请求。测试实际检查页面时区、语言、代理转发、
Chromium 的 WebRTC 出口 IP 参数，以及 Cookie/localStorage/IndexedDB/OPFS。
使用缓存包 `145.0.7632.109.2`，其实际 `--version` 为 `145.0.7632.109`。

迁移回归先复现了仅凭 Chrome 显示号误接受另一内核包修订的问题，再验证修复：
快照独立保存完整包版本和类型，缓存命中、准备后的清单及已有窗口覆盖均严格匹配。
导入还实际核对目标二进制显示号；伪造的五段绑定配四段实际输出会在任何插件写入或
目录替换前失败。缓存与准备两条分支均有回归，19 项原生迁移检查全部通过。
归档另覆盖错误密码、篡改、截断、追加内容、路径/链接攻击、压缩与解压边界、
GNU/PAX 元数据上限，以及导入中断后的恢复。

两个原生宿主通过真实插件进程在 localhost 完成加密窗口 **A → B → A**；
首次同步保留窗口 UUID，两端持有独立目录，回传更新要求明确覆盖已关闭的同标识窗口。
普通文件副本导入使用新 UUID。同步插件另有 36 项网络、进程及 RPC 用例，
包括背压、落盘回执、取消、超时、源文件变化和清理失败。

浏览器预览已检查紧凑窗口表格及导入/导出/同步工具栏，
原生专属操作在普通网页中禁用，未注入模拟成功；该页面无控制台错误或警告。
未完成真实 Tauri 文件选择与整套迁移 UI 手工操作、Windows 安装、
真实双机 LAN/防火墙/NAT/VPN、跨机器 OSCrypt 故障、外部平台登录和实际 STUN/TURN 流量检查。
跨操作系统只保证已支持的便携站点状态恢复，不承诺系统指纹或平台登录结果完全相同。
同步需要可直达的网络，当前为手动完整快照；更新源修复仍需用户手动换装一次新构建。
本轮已生成包含上述修改的 macOS arm64 本地 `0.1.2` 测试构件：
`apps/desktop/src-tauri/target/release/bundle/dmg/Nexus_0.1.2_aarch64.dmg`，
53,018,104 字节（50.56 MiB），SHA-256 为
`86384386b18d6634cbc189113345aa82b767162cc6f9514389fb4a6ac303014d`。
Tauri 发行构建以 0 退出，同时生成 `.app`、更新压缩包与更新签名。
`hdiutil verify` 通过；只读挂载该 DMG 后，`runtime:verify-packaged` 检查整包签名、
Node Helper 的 JIT 权限、主程序权限边界及实际 SDK/代理依赖导入通过。
包内运行时 JavaScript 与当前构建逐文件摘要一致，随包 Node 的 `version` 命令实际探测
本机内核成功。应用采用 ad-hoc 签名，未进行 Apple 公证或覆盖安装。
该本地构件沿用版本号，不代表已发布 `v0.1.2` 资产有变化；
上述本机打包验证阶段尚未创建提交、标签或发布记录。

迁移格式与恢复契约见[窗口加密迁移](28-window-transfer.md)，
插件协议与网络边界见[窗口同步插件](29-window-sync-plugin.md)，
更新源和验签的独立证据见[桌面发行与更新](20-desktop-release-and-updates.md)。

## 2026-10-23 0.1.2 发布前门禁

根包、桌面包、Tauri 配置与 Rust 包版本统一为 `0.1.2`，Cargo 锁文件同步。
侧栏和关于页共用桌面包版本，代理池插件独立保持 `1.0.1`。

在待提交源码上重新执行 `pnpm run check`，退出码为 0：ESLint、Prettier、
工作区 TypeScript、Vitest 64 文件 606 用例、包与前端生产构建、
Rust check、Rust 测试 92 通过 1 忽略、Rust 格式与 Clippy 均通过。
生产构建保留主 chunk 大于 500 kB 的告警，真实可见浏览器冒烟仍为忽略项。
另以离线、冻结锁文件、仅检查锁文件的安装方式确认依赖清单匹配，
未更改依赖版本或重装当前 `node_modules`。

这些记录是推送前的本机检查，不代表 GitHub Actions 构建、Windows 安装或插件商店发布通过。
本轮沿用 `v*` 标签触发的草稿 Release 工作流，按用户要求不等待远端构建结果。
下方 `0.1.1` DMG 为此前生成的本地测试包，不应改名作为 `0.1.2` 安装包使用。

## 2026-10-23 内核下载管理与窗口代理启动修复

本轮新增「应用设置 → 浏览器内核」，窗口创建与手动下载共用准备服务和缓存。
同时修复代理宿主发送额外 `windowId` 导致严格 RPC 输入不匹配、插件只返回代理引用而
浏览器没有收到实际代理连接配置的问题。窗口指定具体代理时不要求默认项，
旧插件缺少启动连接配置时明确阻断并提示升级，不允许自动直连。

本轮在本机 macOS arm64 实际执行：

| 检查          | 入口或方式                                                       | 结果                                                               |
| ------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------ |
| TypeScript    | 工作区 `typecheck`                                               | 通过，共享包、插件、桌面前端与测试配置                             |
| ESLint        | `lint`，零警告门禁                                               | 通过                                                               |
| Prettier      | `format:check`                                                   | 通过                                                               |
| Vitest        | `vitest run`                                                     | 64 文件、606 用例通过                                              |
| Rust 测试     | `cargo test --locked`                                            | 92 通过、1 忽略；忽略项为可见真实浏览器冒烟                        |
| Rust 静态检查 | `cargo fmt --check`、Clippy all-targets `-D warnings`            | 通过                                                               |
| 包与前端构建  | `build`                                                          | 通过，保留主 chunk 大于 500 kB 的体积告警                          |
| 代理插件包    | `market:verify`，`studio.proxy-pool` 1.0.1                       | 实际解包、启动与握手通过，27 个方法                                |
| 本地 DMG      | Tauri release 配置、arm64、ad-hoc 签名                           | 生成 `Nexus_0.1.1_aarch64.dmg`，50.24 MiB                          |
| DMG 完整性    | `hdiutil verify`                                                 | 校验通过                                                           |
| 包内运行时    | 只读挂载 DMG 后对实际 `Nexus.app` 执行 `runtime:verify-packaged` | 整包签名结构、Helper 的 JIT 权限、主程序权限边界和实际 JS 导入通过 |
| 包内内核清单  | DMG 中的 Helper 执行 `profile-runner.js inventory`               | 离线识别已下载的 `155.0.8059.39.1`，运行时 JS 与本地构建逐文件一致 |

代理回归使用临时安装目录启动实际构建插件，覆盖未设置默认项时指定代理、认证字符编码、
指定项停用或删除、密码引用缺失、旧插件缺少启动连接信息，以及一次 RPC 产生同一快照的
引用和连接地址。Rust 测试确认完整连接地址仅进入临时启动记录，不改写窗口数据库记录；
Node 适配器在插件代理缺失时拒绝启动。未使用或修改当前应用的真实代理和窗口数据。

新版内核使用空临时缓存完成一次真实下载：162 MB 的 `155.0.8059.39.1`，
Ed25519 签名、SHA-256、解压和二进制 `--version` 均通过。
故障探针把代理指向本机未监听端口，确认最多三次尝试后返回结构化网络错误及
`ECONNREFUSED`，没有直连回退。首次安装本来就支持自动下载，因此不能把用户新机器的
错误直接归因为“未提前下载”；本轮修复了原先吞掉具体下载原因的错误映射，并提供独立下载入口。

浏览器预览已检查设置页中的内核入口，网页环境明确显示桌面专属提示，没有模拟下载状态。
尚未在新版原生页面手工点击下载，也未验证用户实际代理的出口、用户新机器的网络或 Windows。
本地 DMG 未做 Developer ID 签名或公证，关闭了需要更新签名密钥的 updater 构件；
它是本地测试构件，不是新发布的 Release。代理插件 1.0.1 包已在本地生成并验证，
本轮没有发布到远程商店，也没有替换用户已安装插件或创建、推送新 tag。

以下为历次验证记录；其中“尚未接入”等描述只代表对应历史阶段。

## 2026-10-22 插件商店、加密打包与在线更新

本轮把插件从「随安装包分发」改成「从商店按需安装」：新增 `.nexuspkg` 容器、加密打包脚本、
商店拉取与定时检查、安装与升级流程，发布构建默认不再列出任何插件。

- 新增 `core/plugin_host/package.rs`：容器切片、路径白名单、逐文件 SHA-256 与密钥推导。
- 新增 `core/plugin_host/market.rs`：商店地址归一化、catalog 解析与逐条容错、HTTP/文件拉取、SemVer 比较。
- `install.rs` 增加 `write_version`，`mod.rs` 增加 `install_from_package` / `install_from_market` /
  `set_store_url` / `refresh_market` / `watch_market`，`catalog()` 在发布构建只返回已安装插件。
- `process.rs` 注入 `NEXUS_PLUGIN_KEY`；`runtime_paths.rs` 不再要求 `runtime/plugins` 存在。
- 新增 `scripts/pack-plugin.mjs`、`build-market.mjs`、`verify-package.mjs` 与 `scripts/lib/market-package.mjs`。

本轮在本机 macOS 实际执行：

| 检查         | 命令                                                         | 结果                                          |
| ------------ | ------------------------------------------------------------ | --------------------------------------------- |
| ESLint       | `eslint apps` / `eslint scripts` / `eslint packages plugins` | 通过，无输出                                  |
| Prettier     | `prettier --check .`                                         | 通过                                          |
| 桌面类型检查 | `tsc -p apps/desktop/tsconfig.json --noEmit`                 | 通过                                          |
| 测试类型检查 | `tsc -p tsconfig.tests.json --noEmit`                        | 通过                                          |
| 前端测试     | `vitest run`                                                 | 52 文件、487 用例通过                         |
| Rust 测试    | `cargo test --locked`                                        | 73 通过、1 忽略（真实浏览器冒烟），共 74 用例 |
| Rust 静态    | `cargo fmt --check` + `clippy -D warnings`                   | 通过                                          |
| 前端构建     | `tsc && vite build`                                          | 通过（主 chunk 722.96 kB，既有体积告警）      |
| 加密包自检   | `node scripts/verify-package.mjs market/…/1.0.0.nexuspkg`    | 真实解密、握手、`ready`，8 个方法             |

新增用例：

- `package_rejects_paths_that_escape_the_install_directory`：`..`、绝对路径、反斜杠、空路径一律拒绝。
- `package_rejects_a_corrupted_body`：改一个字节即 `FileDigestMismatch`；非容器报 `BadMagic`。
- `package_key_matches_the_packer`：与 Node 侧 `deriveKey` 的已知向量对齐，任一侧漂移立即失败。
- `store_url_normalisation_accepts_a_bucket_root`：桶根、完整 catalog 地址、无协议、`file://`、`ftp://`、空白。
- `catalog_drops_rows_it_cannot_trust`：未知能力行与短摘要行被丢弃，合法行保留。
- `a_package_installs_from_the_store_and_starts`：`file://` 商店 → 校验 → 安装 → 真进程握手 → 调用 → 状态转 `current`。
- `the_store_refuses_a_package_whose_checksum_does_not_match`：摘要不符时拒绝且不写入登记表。
- `a_package_installs_from_an_http_store`：本地 `TcpListener` 起一个最小商店，走真实 HTTP 分支安装并握手。
- `a_newer_package_replaces_the_installed_version`：升级后只剩一个版本目录，降级被拒绝。
- `a_released_build_lists_no_plugins_until_one_is_installed`：关闭候选扫描后列表为空。
- `scripts/lib/market-package.test.mjs`：加密往返、错密钥必须抛错、容器往返与篡改检测。

会起 Node 子进程的用例加了一个 4 槽信号量：并行跑满时 15 秒握手预算会随机器负载波动，
同一批用例曾出现 5 个随机失败，加槽后连跑三次稳定通过。

页面验证：用 1440×900 的 Playwright 截图检查了「有商店 + 有更新」「未配置商店」「首次运行空列表」
三种状态，`documentElement.scrollHeight` 与视口同为 900。

## 2026-10-22 AI 生图插件接入与共享货源布局调整

两件事在同一轮完成：

- 共享货源页改为“Card 内滚动”：`.app-shell` 锁 `100svh` 且 `overflow: hidden`，
  `.app-main` 是唯一的滚动容器，页面最外层是一个 Card，标题、分区与操作行固定在卡内顶部，
  内容区在剩余高度里滚动。窗口本身不再出现滚动条。
- 新增第四个完整插件 `plugins/ai-image`（`studio.ai-image`，能力 `image.provider`）
  与桌面页面 `apps/desktop/src/features/ai-image`，导航增加第八个入口。

AI 生图只做 OpenAI 官方与 OpenAI 兼容两类服务商，参考实现里的 `website_tasks`
（网站异步生图）通道与 `mhoo_images` / `chat_completions` 生图分支都没有迁移。
生图模型与文案模型都配在插件里，API Key 明文存在插件私有目录的 `ai-image.json`（0600），
回显只给末四位提示。每次生成是一条记录，主页即记录列表；详情用滑动对比看前后，
不做左右并排。场景提示词从参考实现的三级级联下拉改成 10 个一键预设。
差异与未迁移部分记在 [AI 生图插件](22-ai-image-plugin.md)。

图片二进制经分块 RPC 传输（插件侧 192 KiB、页面侧 256 KiB），避开宿主 1 MiB 行上限；
生成走“先落记录、再后台执行”，慢任务不受 120 s 请求超时约束。

本轮在本机 macOS 实际执行：

| 检查         | 命令                                             | 结果                                             |
| ------------ | ------------------------------------------------ | ------------------------------------------------ |
| ESLint       | `eslint . --max-warnings 0`                      | 通过，无输出                                     |
| Prettier     | `prettier --check .`                             | 首次报 18 个文件，格式化后通过                   |
| 桌面类型检查 | `tsc --noEmit -p apps/desktop/tsconfig.json`     | 通过                                             |
| 插件类型检查 | `tsc -p plugins/ai-image/tsconfig.json --noEmit` | 通过                                             |
| 测试类型检查 | `tsc -p tsconfig.tests.json --noEmit`            | 通过                                             |
| 前端测试     | `vitest run`                                     | 43 文件、412 用例通过（本轮新增 33）             |
| 包与插件构建 | `pnpm build:packages`                            | 7 个项目全部完成，含 `dist/nexus.plugin.json`    |
| 前端构建     | `vite build`（在 `apps/desktop` 下执行）         | 通过，主 chunk 685.39 kB，仍有大于 500 kB 的警告 |

本轮新增用例 33 个，全部在插件侧：预设组合与截断 5、地址归一化与凭据拒绝 3、
私有存储持久化与损坏拒绝 5、图片分块读写与导出不覆盖 5、能力层 15
（服务商保存与密钥保留、文生图落盘、改图走 multipart 且带 `image[]`、
文案读取成片、鉴权失败映射、文案失败不影响图片、空提示词与缺参考图拒绝、
记录筛选与删除清理文件、上传未完成拒绝、内存存储拒绝导出）。
能力层用例替换了全局 `fetch`，不发真实请求。

布局用 Playwright 量过：1440×900 下 `documentElement` 的 `scrollHeight` 与 `clientHeight`
都是 900，`app-main` 与卡片内容区同样相等，即整页无溢出、滚动只发生在内容区。
四个页面（记录列表、新建生成、生成详情、模型配置）用注入 `window.__TAURI_INTERNALS__`
的宿主桩渲染过，确认滑动对比的分割线、预设网格、状态徽标与配置表单都按预期显示。

未验证：真实 OpenAI 与兼容接口的生成质量、限流与计费表现；明文 Key 在真实安装目录里的
文件权限表现；`dall-e-3` 尺寸别名的真实接受度；Windows 行为。

### 本地 release 构建（macOS arm64）

`pnpm runtime:stage` → `pnpm --filter @nexus/desktop build` →
`tauri build --config src-tauri/tauri.release.conf.json`。暂存目录里的四个插件
（proxy-pool / address-generator / shared-supply / ai-image）与 Node sidecar 都进了包。
（本轮之后 `runtime:stage` 与 `release.yml` 已把 `vinted-monitor` 加进同一份清单，
下一次构建会是五个插件。）

| 产物     | 路径                                                                       | 大小   |
| -------- | -------------------------------------------------------------------------- | ------ |
| 应用包   | `apps/desktop/src-tauri/target/release/bundle/macos/Nexus.app`             | 174 MB |
| 磁盘映像 | `apps/desktop/src-tauri/target/release/bundle/dmg/Nexus_0.1.0_aarch64.dmg` | 53 MB  |

验证方式：`hdiutil verify` 校验通过；挂载后确认 `Applications` 软链、
`Contents/Resources/runtime/plugins/` 下四个插件、`Contents/MacOS/node` 都在；
用包内的 node 直接 `import` 打包后的 `plugins/ai-image/dist/src/index.js` 成功，
说明 `pnpm deploy` 出来的依赖在包内可解析。签名是 ad-hoc（`flags=0x20002(adhoc,linker-signed)`），
没有 Developer ID，因此下载分发仍需先签名，见[插件发布与 CI/CD](18-plugin-release-and-cicd.md)。

`createUpdaterArtifacts` 需要 `TAURI_SIGNING_PRIVATE_KEY`，本地没有该密钥，
所以这次用 `--config '{"bundle":{"createUpdaterArtifacts":false}}'` 关掉了更新包；
`.app.tar.gz` 与 `latest.json` 由 tag 触发的 `release.yml` 在 CI 上产出。

环境坑（不是代码问题）：本机 shell 通过 `BASH_ENV` 给所有非交互 bash 前置了一层
toybox `grep`，Tauri 的 `bundle_dmg.sh` 在 `find_mount_dir` 里用 `grep -E` 找挂载点，
于是报 `bad regex ... brackets ([ ]) not balanced`，DMG 打包失败并留下一个挂载中的
`rw.*.dmg`。用 `env -u BASH_ENV` 运行 `tauri build` 即可通过；失败后需要
`hdiutil detach` 那个卷再重试。

## 2026-10-22 全局 toast 与共享货源插件接入

两件事在同一轮完成：

- 新增全局提示组件 `apps/desktop/src/components/ui/toast.tsx`，在 `App.tsx` 里挂载一次，
  任何模块直接调用 `toast.success/error/info`，不再往页面里追加"已复制"之类的行内文字。
- 新增第三个完整插件 `plugins/shared-supply`（`studio.shared-supply`，能力 `supply.catalog`）
  与桌面页面 `apps/desktop/src/features/supply`，导航增加第七个入口。

共享货源插件把分类商户、商品列表、关键词搜索、以图搜图和本地收藏放在自己的进程里；
收藏写入插件私有目录的 `shared-supply.json`（0600，上限 500 条），宿主不保存商品数据。
页面只经 `plugin_call` 调用 `supply.*`，不新增宿主侧业务命令。上游报文用固定常量做
AES-128-ECB 加密，该常量不是凭据，所以 manifest 的 `secrets` 为空数组。
参考实现是 `nexus-cart` 的 `packages/platform/src/pages/shared-supply` 与对应的 FastAPI 后端，
差异与未迁移部分（`useSceneReferences`）记在[共享货源插件](21-shared-supply-plugin.md)。

本轮在本机 macOS 实际执行：

| 检查          | 命令                                                       | 结果                                             |
| ------------- | ---------------------------------------------------------- | ------------------------------------------------ |
| ESLint        | `eslint . --max-warnings 0`                                | 通过，无输出                                     |
| Prettier      | `prettier --check .`                                       | 首次报 17 个新文件，格式化后通过                 |
| 桌面类型检查  | `tsc --noEmit -p apps/desktop/tsconfig.json`               | 通过                                             |
| 插件类型检查  | `tsc -p plugins/shared-supply/tsconfig.json --noEmit`      | 通过                                             |
| 前端测试      | `vitest run`                                               | 38 文件、379 用例通过（本轮新增 62）             |
| Rust 测试     | `cargo test --lib --locked`                                | 59 通过、1 忽略（真实浏览器冒烟），共 60 用例    |
| Rust 静态检查 | `cargo clippy --all-targets -- -D warnings`、`fmt --check` | 通过                                             |
| 前端构建      | `vite build`（在 `apps/desktop` 下执行）                   | 通过，主 chunk 647.34 kB，仍有大于 500 kB 的警告 |

本轮新增用例 62 个：插件 43（manifest 9、domain 9、上游协议 9、能力 11、私有存储 5）、
共享货源页面 13（SSR 7、图片预处理 6）、toast 6。
新增 Rust 用例 `workspace_supply_plugin_installs_enables_and_lists_favourites`：
从 `dist` 安装、以 `supply.catalog` 启用、`supply.catalog` 返回 10 个分类、
`supply.favorites.list` 总数为 0，再用 `address.generator` 调用同一插件被 `PERMISSION_DENIED` 拒绝。

环境限制（不是代码问题）：`vite build` 必须在 `apps/desktop` 目录下执行，
从仓库根用 `--config apps/desktop/vite.config.ts` 会报 `UNRESOLVED_ENTRY: index.html`；
沙箱拦截批量删除，构建前需要先把 `apps/desktop/dist` 移走。
`eslint` 在把输出接给 `tail` 时曾报 `EPIPE` 崩溃，改为重定向到文件后退出码为 0。

未验证：真实上游账号下的分类、搜索与以图搜图质量与限流表现、收藏在真实安装目录里的
跨重启持久化、Windows 行为。

## 2026-10-22 地址生成器插件接入

新增第二个完整插件 `plugins/address-generator`（`studio.address-generator`，能力
`address.generator`）与桌面页面 `apps/desktop/src/features/addresses`，导航增加第六个入口。
插件把 Overpass 公开地址查询、资料生成、CSV 与地图 Key 保存放在自己的进程里；
页面只经 `plugin_call` 调用 `address.*`，不新增宿主侧业务命令。

本轮在本机 macOS 实际执行：

| 检查          | 命令                                                               | 结果                                             |
| ------------- | ------------------------------------------------------------------ | ------------------------------------------------ |
| ESLint        | `eslint . --max-warnings 0`                                        | 通过，无输出                                     |
| Prettier      | `prettier --check .`                                               | 通过                                             |
| 桌面类型检查  | `tsc --noEmit -p apps/desktop/tsconfig.json`                       | 通过                                             |
| 插件类型检查  | `tsc -p plugins/address-generator/tsconfig.json --noEmit`          | 通过                                             |
| 前端测试      | `vitest run`                                                       | 29 文件、315 用例通过（插件 57、地址页面 14）    |
| Rust 测试     | `cargo test --lib --locked`                                        | 58 通过、1 忽略（真实浏览器冒烟），共 59 用例    |
| Rust 静态检查 | `cargo clippy --all-targets -- -D warnings` 与 `cargo fmt --check` | 通过                                             |
| 前端构建      | `vite build`                                                       | 通过，主 chunk 625.54 kB，仍有大于 500 kB 的警告 |

新增 Rust 用例 `workspace_address_plugin_installs_enables_and_serves_its_catalog`：
把插件从 `dist` 安装进临时宿主、以 `address.generator` 启用、调用 `address.catalog`
断言 10 个国家，并验证同一插件用 `proxy.provider` 调用会被 `PERMISSION_DENIED` 拒绝。
同一轮里修掉 `core/profile_service.rs::list` 的 `needless_question_mark`（既有代码，
clippy 报错，改为直接返回 `collect` 结果，行为不变，测试仍全过）。

环境限制（不是代码问题）：本机沙箱拦截批量删除，`vite build` 需要先把
`apps/desktop/dist` 移走，`vitest` 启动时需要把 `node_modules/.vitest-cache` 移走，
否则报 `SAFE_DELETE_BULK_CONFIRM_REQUIRED`。`pnpm install` 在本沙箱会因符号链接
`EEXIST` 失败，故本轮直接用 `node_modules/.bin/*` 调用工具，未重跑 `pnpm` 聚合命令。

未验证：真实 Google Maps Key 下的地图选点与 Geocoding 配额、Overpass 上游地址质量与
限流表现、地址能否真实收件、Windows 行为。

## 2026-10-22 SQLite 授权接入与文档对齐

设置页在桌面端提供密钥校验保存、状态读取和删除；Rust 将校验后的密钥以明文写入
`app_data_dir/nexus.sqlite`，只返回计划与有效期等元数据。创建新窗口时可按授权计划
选择精确内核版本，Rust 从 SQLite 读取密钥并通过子进程环境变量传入 CloakBrowser 适配器。
窗口管理当前直接操作原生 Profile，不再显示旧 localStorage 演示窗口；分组仍未接入原生窗口。

本轮验证：`rtk proxy pnpm run lint` 通过；`rtk proxy pnpm run typecheck` 通过；
`rtk proxy pnpm run test` 为 21 文件、229 用例通过；`rtk proxy pnpm run build` 通过，
但报告一个大于 500 kB 的前端 chunk 警告；`rtk proxy pnpm run rust:check` 通过；
`rtk proxy pnpm run rust:test` 为 51 项通过、1 项真实浏览器用例忽略；
格式化后 `rtk proxy pnpm run rust:lint` 通过。授权相关 Rust 局部测试 8 项通过，
桌面与 browser-runtime 的局部 TypeScript 检查通过。文档及触及的源码文件经 Prettier
检查通过，`git diff --check` 通过。`rtk proxy pnpm run runtime:check` 返回
`status=ok`、`browser=not-connected`，不代表浏览器已启动。上述检查均在本机 macOS 开发环境执行。

全仓 `rtk proxy pnpm run check` 在 Prettier 阶段退出：`.workbuddy-ai/memory/2026-10-22.md`
未符合格式规范；该本地记忆文件未修改，未将聚合命令记为通过。
未使用真实用户密钥验证在线校验、内核下载、许可席位与授权会话；Windows ACL、
正式安装包、无开发工具运行和真实代理出口均未验证。

下方是按实施时间保留的历史阶段记录；其中“尚未接入”仅描述该阶段，
不代表当前代码状态。当前能力边界以本节和各模块文档为准。

## 2026-10-22 移除系统钥匙串，密码改由插件明文保存

代理密码与 proxycheck 密钥不再经过宿主：删除 `core/plugin_host/credentials.rs`、
`secret`/`secret-result` 控制消息、`plugin_secret_set`/`plugin_secret_clear` 两个命令，
以及插件侧的 `secret-bridge`。插件把密码明文写入私有目录的 `secrets.json`（权限 0600），
与 `proxy-pool.json` 同级；宿主既不接收也不托管，界面不再展示凭据库或系统钥匙串。

代理池页面删除默认代理 / 窗口启动 / 凭据库状态面板，未选择默认代理时改为库存页一行说明；
配置页新增 proxycheck 密钥输入，由插件自己保存。插件入口改用 realpath 比较，
修掉安装目录位于 `/var`、`/tmp` 等符号链接路径时进程静默退出、握手超时的问题。

本轮 `cargo test --lib --locked` 为 50 项通过、1 项忽略；前端 19 文件 228 用例；
`cargo clippy --all-targets -- -D warnings`、`cargo fmt`、`typecheck`、`lint` 通过。
新增用例：`install_keeps_a_manifest_that_lives_in_dist`、
`workspace_plugin_installs_from_its_built_dist_and_runs`（真实包安装后启用并调用）、
插件侧 `secret-vault.test.ts`（明文落盘、0600、重启后仍可解析）。

尚未验证：密码文件的加密与访问控制只依赖文件权限，不做额外保护；Windows 未验证。

## 2026-10-22 插件宿主与代理池页面

新增 `core::plugin_host`：manifest 严格校验、发现、安装与卸载、`registry.json` 原子写入、
受管 Node.js 子进程与逐行 JSON 协议、能力检查点，
并把 `proxy_plugin` 接到窗口启动前的代理解析，解析失败时槽位不被占用。
插件中心改为按真实状态显示，新增代理池页面调用 `proxy.*` 方法。

本轮 `cargo test --lib --locked` 为 49 项通过、1 项真实浏览器用例忽略，
其中 13 项为宿主用例，包含对 `plugins/proxy-pool` 的真实握手与 `proxy.list`、
`proxy.get` 调用；`cargo clippy --all-targets -- -D warnings` 与 `cargo fmt` 通过。
前端 `typecheck`、`test`（20 文件 229 用例）、`lint --max-warnings 0` 与构建通过。

尚未验证：真实代理出口流量、Windows 下的进程回收、插件代码被篡改后的启动行为、
操作系统级隔离。宿主对出站网络不做拦截，声明的域名无法在运行时强制。
细节与限制见[插件宿主](17-plugin-host.md)。

## 2026-10-22 原生 Profile 接入

新增 Rust 磁盘绑定记录、Tauri 创建/列表/启动/停止命令及 CloakBrowser JS 适配进程。
独立于既有 localStorage 演示窗口。本机通过 `profile-runner.js prepare` 取得已缓存
内核版本 `145.0.7632.109`，以临时目录执行真实 `launchPersistentContext`，
启动信号与正常关闭均通过；Rust 的忽略式端到端测试也完成了创建、启动、停止、
重新实例化读取版本的流程。临时 Profile 未写入用户正式列表。
根 `check` 已通过：前端 7 文件 112 用例、Rust 19 项常规用例、Clippy、
类型检查和构建；真实内核用例在根检查之外单独执行通过。

尚未验证 Windows、发行包内置 Node、账号许可配额、代理真实流量与异常退出清理。
初次启动 `desktop:dev` 时发现已有 Vite 服务占用 1420 端口；加入复用已有
Nexus 服务的开发入口后，再次启动桌面命令通过，Tauri 进程运行中。
浏览器预览已检查新区域明确要求桌面应用使用。

## 2026-10-22 profile 版本绑定修正

在纯内存调度器增加 profile 到通道 ID 与精确版本的绑定检查。
未登记的 profile 拒绝启动；停止后尝试切换通道或重启后加载不同版本的内核均被拒绝。
新增三个 Rust 用例。绑定记录的实际写盘与浏览器 profile 目录创建尚未实现，
不能把内存测试当作跨进程持久性证据。

## 2026-10-22 Rust 核心调度

新增纯内存的引擎通道和容量预留、窗口/profile 独占、启动与停止的代次回调检查，
以及插件能力登记和代理引用解析端口。已按 CloakBrowser 官方 README 与
二进制许可核对双版本使用边界；此处没有下载安装或启动浏览器。

本轮 `rtk proxy pnpm run check` 完整通过：ESLint、Prettier、TypeScript、
前端 6 文件 109 用例、前端构建、Rust check、Rust 12 用例与 Clippy。
初次运行格式门禁发现两份文档格式不符，格式化后重新运行完整门禁通过。
Rust 测试只验证内存中的调度和插件契约；未接入真实二进制、授权席位、
受管 sidecar、SQLite 或 Tauri 业务 command，也未在 Windows 执行。

## 2026-10-22 多窗口并行启动

移除 Nexus 对真实 Profile 的单会话硬限制；调度器按 Profile 独占，生产引擎通道
将席位裁决交给 CloakBrowser。浏览器启动和停止等待在 Rust 状态锁外进行，窗口页按窗口
隔离操作状态并显示运行数量。新增调度回归测试，确认两个独立 Profile 可同时预留，
重复使用同一个 Profile 仍会被拒绝。CloakBrowser 许可拒绝的原生端到端验证尚未执行。

本轮 `rust:test` 为 23 项通过、1 项真实浏览器用例忽略；`rust:check`、`rust:lint`、
ESLint、Vitest 17 文件 213 项、构建及本次触及的 Prettier 文件检查通过。
全仓 `typecheck` 仍被 `plugins/proxy-pool` 两项既有测试类型错误阻断；全仓格式检查
仍发现 3 个未修改文件不符合格式。未执行 CloakBrowser 授权席位实测或 Windows 验证。

## 2026-10-22 窗口管理更新

本轮将页面术语统一为“窗口”，加入代理、地域、尺寸、指纹种子和起始地址等配置，
并提供本地增删改查。窗口详情显示“未连接”，未验证 CloakBrowser 实际启动或代理生效。
默认状态不再创建样例记录；旧版数据读取时补充配置并清理旧的样例措辞。

本轮 `typecheck`、`lint`、`test`、`build`、`format:check` 已通过；
Vitest 为 6 文件、109 用例。`lint` 初次发现测试夹具的未使用变量，修正后通过。
浏览器预览已检查代理凭据输入被拒绝、有效配置创建及刷新恢复、详情配置、
删除确认的取消分支和 390 × 844 创建表单；删除提交分支由仓库测试覆盖。
此前的页面检查数据记录在下方，为上轮结果，不应当作本轮重复验证。

## 本轮验收对象

本轮交付前端演示页面、独立模块文档和 Tauri 桌面壳。
下面记录本次 macOS 本地初始化工作区的实际结果；当前尚无 Git 提交。
Rust 业务、SQLite、真实浏览器、代理和插件执行均后续接入，不在本轮验收范围。
CI 配置已建立，但未在远程运行，不将配置存在写成双平台通过。

## 工程检查

| 项目               | 入口                               | 本次结果                                            |
| ------------------ | ---------------------------------- | --------------------------------------------------- |
| TypeScript         | `rtk proxy pnpm run typecheck`     | 通过：共享包、桌面前端和测试配置                    |
| ESLint             | `rtk proxy pnpm run lint`          | 通过，无警告                                        |
| Prettier           | `rtk proxy pnpm run format:check`  | 通过                                                |
| Vitest             | `rtk proxy pnpm run test`          | 6 文件、123 用例通过                                |
| JS 构建            | `rtk proxy pnpm run build`         | 通过，设置页按需加载，无 chunk 大小警告             |
| 独立健康协议       | `rtk proxy pnpm run runtime:check` | 返回 status=ok，browser=not-connected               |
| macOS Rust 壳编译  | `rtk proxy pnpm run rust:check`    | 通过，使用锁文件                                    |
| Rust 测试          | `rtk proxy pnpm run rust:test`     | 命令通过，实际 0 用例；仅保留壳，没有 Rust 业务测试 |
| Rust 格式与 Clippy | `rtk proxy pnpm run rust:lint`     | 通过，Clippy 按警告失败                             |
| 聚合检查           | `rtk proxy pnpm run check`         | 通过，覆盖表中 JS 与 Rust 检查；协议单独执行        |
| Tauri 演示启动     | `rtk proxy pnpm run desktop:dev`   | 本次未运行原生窗口；不能用壳编译代替启动证明        |

Vitest 覆盖偏好校验与顺序写入、演示数据持久化、损坏数据保留、拒写、分组引用、插件 manifest、JSON-lines 分帧与协议错误。
前端演示新增 33 项仓库及数据边界用例；不为间距和简单样式增加镜像测试。
检查原始日志保存在本机 `/tmp/nexus-foundation-qa/check.log`，不进入产品源代码。
该临时路径仅用于本次核对，不是发行产物，也不保证长期保留。

## 浏览器交互检查

使用 Codex 内置浏览器访问 `http://localhost:1420/`，保留原有开发服务。
页面身份、实际内容、框架覆盖层和控制台均已检查。
开发中移除旧 ThemePreview 文件曾产生一条历史 HMR 错误；最终刷新后无新增应用错误或警告。

| 页面或行为 | 实际操作与结果                                                     |
| ---------- | ------------------------------------------------------------------ |
| 窗口创建   | 空名称被拒绝；填写名称、备注、分组后新增列表行；刷新恢复           |
| 窗口编辑   | 修改备注保存后列表同步，并保持本地资料                             |
| 搜索与筛选 | 名称搜索命中、无结果 Empty、按分组仅显示所属空间                   |
| 窗口详情   | 仅显示本地说明与未接入状态，关闭后焦点回到原操作按钮               |
| 分组       | 重命名后显示更新；关联数量与窗口列表一致，刷新后可读回             |
| 插件       | 示例开关切换并在刷新后恢复；详情明确没有执行宿主                   |
| 外观       | 浅色/深色与标准/紧凑实际改变根状态，紧凑控件为 28px                |
| 工作区     | 空名称校验、合法保存反馈、侧栏同步；测试后恢复原名称               |
| 关于       | 版本 0.1.0、前端演示与浏览器未连接说明正确                         |
| 键盘       | 侧栏上下键切换、Escape 关闭表单、受控 Dialog 焦点恢复              |
| 存储错误   | 拒写、损坏数据、错误版本由单元测试覆盖；未在浏览器 UI 注入存储故障 |

跟随系统主题和系统减少动态效果已实现，尚未通过修改操作系统设置进行人工回归。
外观恢复确认入口存在，未通过本轮浏览器操作执行重置。
分组新建、无分组和空分组分支由实现提供，本轮人工重点验证重命名和关联关系，未逐项穷举。

## 密度与响应式

当前采用现代、克制的后台风格，统一以 shadcn Nova 紧凑尺度为基准。
实际桌面测量：顶栏 52px，主按钮 32px，列表数据行约 50px。
卡片 padding/gap 为 16px，表格单元格上下 8px、左右 12px，Dialog p-4/gap-4。

| 视口           | 实际结果                                                   |
| -------------- | ---------------------------------------------------------- |
| 1536 × 1024    | 桌面侧栏、工具栏与列表无整页横向溢出；设置分类水平排列     |
| 960 × 700      | 插件页在桌面最小窗口宽度下无整页横向溢出                   |
| 390 × 844      | 顶部导航、窗口页、设置页无整页横向溢出；表格在容器内部滚动 |
| 390 × 844 弹窗 | 创建表单宽 358px、高约 570px；可见控件和关闭操作正常       |

修复了嵌套 Tabs 继承外层方向样式导致设置分类竖排的问题，方向样式现在由最近的 Tabs 提供。
修复了多个行操作共用受控 Dialog 时，关闭后焦点落到 body 的问题。
截图保存在本机 `/tmp/nexus-foundation-qa/`，最终交付使用实际渲染截图，概念图不作为通过证据。
临时视口覆盖在完成检查后恢复，不改变用户长期窗口偏好。

## 2026-10-22 共享货源布局调整与 Vinted 监控插件

两件事在同一轮完成：

- 共享货源页去掉两段说明文案（卡片标题栏的说明与页脚“窗口的浏览器环境保存在本机”），
  左栏商户列固定在原位、不再自带 `max-height`，只有右栏商品区滚动；
  右栏与搜索结果的翻页按钮换成触底加载（IntersectionObserver 哨兵），追加时按商品 id 去重。
- 新增第五个插件 `plugins/vinted-monitor`（`studio.vinted-monitor`，能力 `monitor.collector`）
  与桌面页面 `apps/desktop/src/features/vinted-monitor`，导航增加第九个入口。
- 修复右上角操作组：`.section-actions` 这个类名在三个页面里都在用，但 CSS 里从来没有定义过，
  于是视图切换与刷新按钮按块级流排列、错位。现在补上统一的右对齐 flex 规则。

插件侧按[Vinted 监控插件](23-vinted-monitor-plugin.md)的规则实现：URL 归一化与筛选白名单、
逐页采集与去重入库、运行记录、进程内调度器、私有 JSON 文档。采集调用立即返回，
页面轮询记录；`monitor.collector` 已加进 plugin-sdk 的能力枚举与 Rust 的 `Capability`。

本轮在本机 macOS 实际执行：

| 检查         | 命令                                                   | 结果                                          |
| ------------ | ------------------------------------------------------ | --------------------------------------------- |
| ESLint       | `eslint . --max-warnings 0`                            | 通过，无输出                                  |
| Prettier     | `prettier --check .`                                   | 首次报 12 个新文件，格式化后通过              |
| 桌面类型检查 | `tsc -p apps/desktop/tsconfig.json --noEmit`           | 通过                                          |
| 插件类型检查 | `tsc -p plugins/vinted-monitor/tsconfig.json --noEmit` | 通过                                          |
| 测试类型检查 | `tsc -p tsconfig.tests.json --noEmit`                  | 通过                                          |
| 前端测试     | `vitest run`                                           | 48 文件、459 用例通过（本轮新增 48）          |
| Rust 测试    | `cargo test --locked`                                  | 59 通过、1 忽略（真实浏览器冒烟），共 60 用例 |

本轮新增用例 48 个：插件 43（URL 归一化与接口拼装 11、列表解析 6、HTTP 状态映射与超时 12、
能力层 14）、页面 5（宿主不可用 / 插件缺失 / 未启用 / 进程失败 / 首屏骨架）。
共享货源页面测试改为断言标题栏只剩标题与操作组，不再断言已删除的说明文案。

未验证：真实 Vinted 接口的返回结构与限流表现（所有用例都替换了 `fetch` 或注入假客户端）；
直连 IP 被拒时的真实错误文本；长时间定时采集的内存与文件增长；Windows 行为。

## 2026-10-22 插件安装即启用、进程自愈与插件中心改版

按“装上就跑、坏了自己重启”重做插件生命周期：

- `install()` 直接写入 `enabled: true` 与 manifest 声明的全部能力、域名，随后立刻 `ensure_started()`；
  `enable()` / `disable()` / `restart()` 与对应命令 `plugin_enable` / `plugin_disable` / `plugin_restart` 一并删除。
- 新增监督线程：应用启动 600 ms 后开始，每 3 秒扫一遍已安装插件，
  进程缺失、退出或握手失败就重新拉起；失败按 500 ms 起、逐次翻倍、上限 30 秒退避，
  进程存活超过 30 秒后失败计数归零。`shutdown()` 先停线程再停子进程。
- 状态收敛为 `available` / `running` / `starting` / `retrying`，不再有“进程失败”这种需要用户处理的状态；
  `lastError` 只在清单详情里出现。
- `open()` 会把旧登记表里 `enabled: false` 或授权不全的记录补齐为“已启用 + 全量声明能力”，
  避免升级后插件停在不可用状态。
- 插件中心从三列卡片网格改成一张紧凑表格（插件 / 能力 / 版本 / 状态 / 操作），
  删除“演示占位”整段、页脚说明、分组说明与页面描述；清单按钮换成一个 `i` 图标，
  卸载加了 AlertDialog 确认。
- 五个功能页（共享货源、地址生成器、AI 生图、代理池、Vinted 监控）改用统一的 `PluginGate`，
  去掉“插件进程启动失败 / 重新启动插件进程”按钮与 `onEnable` 管道，
  并在插件未就绪时每 2 秒重读一次目录，进程起来后自动放行。

本轮在本机 macOS 实际执行：

| 检查         | 命令                                         | 结果                                          |
| ------------ | -------------------------------------------- | --------------------------------------------- |
| ESLint       | `eslint . --max-warnings 0`                  | 通过，无输出                                  |
| Prettier     | `prettier --check .`                         | 首次报 `plugin-gate.tsx`，格式化后通过        |
| 桌面类型检查 | `tsc -p apps/desktop/tsconfig.json --noEmit` | 通过                                          |
| 测试类型检查 | `tsc -p tsconfig.tests.json --noEmit`        | 通过                                          |
| 前端测试     | `vitest run`                                 | 48 文件、459 用例通过                         |
| Rust 测试    | `cargo test --locked`                        | 60 通过、1 忽略（真实浏览器冒烟），共 61 用例 |
| Rust 静态    | `cargo fmt --check` + `clippy -D warnings`   | 通过                                          |

新增 Rust 用例：`installing_a_plugin_grants_and_starts_it`（安装即授权并启动、未声明能力仍被拒）、
`supervisor_restarts_a_plugin_that_exits`（`test.crash` 打断进程后由 `supervise_once()` 拉起）、
`a_disabled_registry_entry_is_adopted_on_open`（旧登记表补齐并写回）；
删除 `disabling_a_plugin_stops_its_process`。页面用例改为断言“正在启动 / 后台会自动重试”，
不再断言已删除的“插件进程启动失败”与重启按钮。

Playwright 1440×900 实测：插件中心六行表格、页面无滚动条（900/900）；
`i` 图标弹出清单详情；点“安装”后该行从“未安装”变为“启动中”；
共享货源在插件 `starting` 时显示“共享货源插件正在启动 / 进程就绪后自动加载。”

未验证：真实应用里五个插件同时启动的耗时与内存；进程被系统杀死（而非自杀）时的重启时延；
Windows 上 `node` 子进程的回收；插件进程反复崩溃时退避上限（30 秒）是否符合体感。

## 2026-10-22 Vinted 账号池插件与窗口关联

本轮新增第六个插件 `plugins/vinted-accounts`（`studio.vinted-accounts`，能力 `account.pool`），
主导航增加「Vinted 账号」，窗口管理表格增加账号列与行内关联菜单，并让打包构建屏蔽右键菜单。

- 插件自带 CSV/XLSX 读写（zip + 工作表 XML），不引第三方表格库；模板同时提供 CSV 与 XLSX。
- 导入按行报告新增 / 更新 / 跳过与出错行号；同一 `(登录方式, 账号小写)` 视为同一条记录。
- 绑定按 `windowId` 去重，同一账号绑到第二个窗口时先返回 `duplicates`、不写入，
  页面弹 AlertDialog 确认后才落盘。
- `account.pool` 已加进 plugin-sdk 的能力枚举、契约与 Rust 的 `Capability`（`ALL` 改为 9 项）。

本轮在本机 macOS 实际执行：

| 检查         | 命令                                         | 结果                                          |
| ------------ | -------------------------------------------- | --------------------------------------------- |
| ESLint       | `eslint . --max-warnings 0`                  | 通过，无输出                                  |
| Prettier     | `prettier --check .`                         | 通过                                          |
| 桌面类型检查 | `tsc -p apps/desktop/tsconfig.json --noEmit` | 通过                                          |
| 测试类型检查 | `tsc -p tsconfig.tests.json --noEmit`        | 通过                                          |
| 前端测试     | `vitest run`                                 | 51 文件、484 用例通过                         |
| Rust 测试    | `cargo test --locked`                        | 63 通过、1 忽略（真实浏览器冒烟），共 64 用例 |
| Rust 静态    | `cargo fmt --check` + `clippy -D warnings`   | 通过                                          |
| 前端构建     | `tsc && vite build`                          | 通过（主 chunk 718.29 kB，既有体积告警）      |

新增用例：

- `plugins/vinted-accounts/src/domain/table.test.ts`：CSV 引号/BOM/分号/空行往返，
  XLSX 自写自读往返，共享字符串与 stored 条目（用手写的 zip 夹具，不依赖生产写出器），
  非 zip 输入报错。
- `plugins/vinted-accounts/src/capabilities/accounts.test.ts`：必填校验、重复账号拒绝、
  编辑保留 id 与创建时间、删除连带解绑、CSV 导入逐行报告、重复导入转更新、无表头按模板列序、
  XLSX 导入、模板列名、一窗一账号、重复账号冲突与确认、解绑幂等。
- `apps/desktop/src/features/accounts/accounts-page.test.ts`：无宿主 / 未安装 / 启动中 / 空账号池。
- Rust：`every_capability_round_trips_through_its_wire_name`（能力枚举与线名一一对应）、
  `workspace_vinted_accounts_manifest_declares_the_account_pool`（真实清单解析）、
  `workspace_account_plugin_installs_and_binds_a_window`（安装即启动 → 保存 → 绑定 →
  重复账号冲突 → 生成模板 → 未声明能力被拒）。

Playwright 1440×900（mock IPC）实测：窗口表格出现「Vinted 账号」列并显示 `main@shop.com / 正常`，
未关联窗口显示「未关联」；行内 `…` 菜单为「更换账号 / 解除关联」；把同一账号关联到第二个窗口时
弹出「同一个账号已经关联了其他窗口」并写明已关联的窗口名；账号页三行数据与「1 个窗口 / 未关联」
计数正确；导入弹窗含文件选择与两个模板按钮；页面无滚动条（900/900）。

未验证：真实打包应用里的右键屏蔽（只在 `vite build` 产物上验证了代码路径）；
真实 Excel / Numbers 导出的 xlsx（只验证了自写文件与手写 zip 夹具）；
超过 512 KB 的导入文件；Windows 下的路径与进程行为。

## 2026-10-24 SIM8 接码插件与账号池联动

新增插件包 `plugins/sim8`（`studio.sim8`，能力 `verification.provider`）与页面
`apps/desktop/src/features/sim8`，主导航在「Vinted 账号」之后增加「SIM8 接码」。

- 覆盖上游 OpenAPI 的全部 15 个端点，落在 21 个 RPC 方法上：个人信息、项目分类、
  项目列表、号码前缀、购买、后分配、订单列表、订单号码、单条号码、更换接码链接、
  按文本续费、按 ID 续费、筛选项目、创建筛选、筛选详情，另有配置读写、本机号码池与取码。
- `filter/create` 是 multipart（`app_id` + `code` + `file`），其余是 JSON POST 或 query GET；
  服务端信封 `{ code, msg, time, data }` 恒 200，成功看 `code === 1`。
- 凭据只存在插件私有 `secrets.json`（0600），`sim8.json` 里留 `tokenRef`；
  `config.set` 先调 `profile/info` 验一次 Token 才落盘，验证失败不覆盖已存值。
- 号码池 2000 条上限，去重键是去掉 `+` 的号码；合并保留 `addedAt` 与最近取码结果，
  上游空字段不覆盖已有值。
- 取码只读接码链接，不带账号 Token；响应体最多读 256 KB、回传 64 KB，
  4/6 位纯数字、排除 1899–2101 年份、关键字锚定优先，**唯一匹配才返回**。
- 与账号池联动不新增方法：调用 `vinted.accounts.list` 取全量记录，只替换 `phone` 与
  `smsOtpUrl` 再 `save`，其余字段（含 `createdAt`）原样回传。
- 联动入口有三个：账号表单手机号右侧的「号码池」、窗口页 Vinted 账号列的手机图标
  （可以选号，也可以只贴链接）、SIM8 号码池每行的「写入账号」。只贴链接的路径不覆盖
  已有手机号；字段没有变化时不发起 `save`。

本轮在本机 macOS 实际执行：

| 检查         | 命令                                               | 结果                                            |
| ------------ | -------------------------------------------------- | ----------------------------------------------- |
| ESLint       | `eslint . --max-warnings 0`                        | 通过，无输出                                    |
| Prettier     | `prettier --check .`                               | 首次报 1 个新文档，格式化后通过                 |
| 桌面类型检查 | `tsc -p apps/desktop/tsconfig.json --noEmit`       | 通过                                            |
| 插件类型检查 | `tsc -p plugins/sim8/tsconfig.json --noEmit`       | 通过                                            |
| 测试类型检查 | `tsc -p tsconfig.tests.json --noEmit`              | 首次报 2 处 mock 调用索引类型，修复后通过       |
| 前端测试     | `vitest run`                                       | 102 文件、993 用例（961 通过、9 跳过、23 失败） |
| 前端构建     | `tsc && vite build`                                | 通过（主 chunk 829.87 kB，既有体积告警）        |
| 打包校验     | `node scripts/verify-package.mjs …/1.0.0.nexuspkg` | 通过，握手回 21 个方法、`storage: file`         |
| 商店发布     | `node scripts/publish-market.mjs`                  | 通过，回读线上 catalog 与包 SHA-256 一致        |

上面 23 个失败全部落在 4 个既有的重进程测试文件：`browser-runtime` 的
`profile-lifecycle` / `profile-runner`，以及 `proxy-pool`、`vinted-accounts` 的
`rpc/transfer`。它们在 102 个 worker 并行时超出 10 秒单测超时，单独运行 33 个用例
全部通过；本轮改动不涉及这些文件。

新增用例 100 个：插件 91（验证码提取 10、响应归一化 13、号码池合并 7、
HTTP 客户端 14、能力方法表 38、manifest 9）、页面 9（账号联动字段 5、页面门禁 4）。
`sim8-page.test.ts` 与账号页测试同构：无宿主 / 未安装 / 启动中 / 首屏读配置。

未验证：真实账号买号与真实接码（所有用例都替换了 `fetch` 或注入假客户端）；
上游限流与并发分配的实际表现；后分配订单的真实排队时长；筛选结果文件的内容；
Windows 下的进程与文件权限；页面在真实桌面窗口里的交互（本轮没有跑 Playwright，
只做了服务端渲染门禁与构建验证）。

### 同日补充：表单与窗口页的联动入口

- 账号表单的手机号右侧加了号码池选择器，选中一个已购号码会同时填好手机号与
  手机接码地址；SIM8 不可用时按钮照常显示，点开只给一行说明。
- 窗口页「Vinted 账号」列在已关联账号的行上加了接码链接快捷入口，弹层里既可以从
  号码池选号（号码与链接一起写入），也可以只粘贴链接（只改 `smsOtpUrl`）。
- 写入统一走 `updateContact(accountId, patch)`：只改调用方给出的字段，未给出的保持
  原值，字段全等时直接返回；`attachNumber` 复用它。

本轮按用户要求没有跑编译与 dev，只做了静态检查与联动用例：

| 检查     | 命令                                                                                   | 结果      |
| -------- | -------------------------------------------------------------------------------------- | --------- |
| ESLint   | `eslint apps/desktop/src/features/{sim8,accounts,spaces} --max-warnings 0`             | 通过      |
| Prettier | `prettier --check` 本轮改动的 tsx / ts / css / md                                      | 通过      |
| 联动用例 | `vitest run …/accounts-bridge.test.ts …/number-picker.test.ts …/accounts-page.test.ts` | 17 个通过 |

新增用例 8 个：账号联动写入 5（只改链接、保留原号码、无变化不写、账号不存在、
整条写入）、号码池选择器 3（带文案按钮、纯图标按钮、首屏加载态）。
未跑 `tsc`、`vite build` 与 `vitest run` 全量，类型与整页构建状态待下一次门禁确认。

### 同日补充：项目选择可筛选

SIM8 的项目列表有上百条，普通 `Select` 翻不动。新增通用组件
`apps/desktop/src/components/ui/search-select.tsx`：关闭时按钮显示选中项全名，
打开后是一个搜索框加滚动列表，按 `label`（含价格、库存）匹配，支持 ↑↓ 与回车。

- 买号面板与筛选检测面板的「项目」都换成了它；分类、卡类型、有效期仍用 `LabeledSelect`。
- 选中项在筛选结果里不存在时不会丢失，`value` 仍由父组件持有。
- 新增 4 个用例（选中项回显、空值占位、combobox 语义、禁用态）。

`eslint` 与 `prettier` 通过；`vitest run apps/desktop/src/features/sim8
apps/desktop/src/components/ui` 32 个用例全过。仍未跑 `tsc` 与 `vite build`。

### 同日补充：sim8 升到 1.0.1

`plugins/sim8` 的 `package.json` 与 `nexus.plugin.ts` 同步改为 `1.0.1`，重新构建、
打包并发布。RPC 方法与接口覆盖没有变化，这次升版只为让市场给已安装的用户一个
可点的新版本。

- `verify-package.mjs` 对 `1.0.1.nexuspkg` 握手回 21 个方法，`storage: file`。
- R2 回读的 catalog 指向 `plugins/studio.sim8/1.0.1.nexuspkg`，
  下载包的 SHA-256 与 catalog 记录一致（`48f2b1b1…d975`）。
- `vitest run plugins/sim8 apps/desktop/src/features/plugins apps/desktop/src/features/sim8`
  10 个文件 112 个用例全过。

## 早期演示阶段的验证边界（历史记录）

以下保留早期演示阶段的检查边界，当前实现与最新结果以本文首节为准。

| 后续事项             | 当前状态                                       |
| -------------------- | ---------------------------------------------- |
| Rust SQLite 业务     | 未实现；后续验证命令、事务、迁移与错误恢复     |
| 真实 CloakBrowser    | 未接入；不提供本地启动、锁或崩溃恢复证明       |
| 必需代理失败阻断     | 已实现并有 Rust 用例；未在真实浏览器启动中验证 |
| 真实插件执行         | 已实现受管子进程与真实握手用例；不是安全沙箱   |
| 凭据保护             | 不适用；插件密码是私有目录内的明文文件         |
| Windows 构建与安装   | 未在 Windows 执行；已有 CI 检查配置            |
| macOS/Windows 安装包 | 本轮未构建、安装、签名或公证                   |
| 无开发工具运行       | 尚无完整产品证据，待运行时和浏览器打包后验证   |

用户已在 Manager 验证隔离和持久化，保留这一外部参考，不作为本项目已接入的证明。
SDK 与 Manager 的代理责任待接入时核实，见[浏览器接入](05-browser-integration.md)。
当前开发演示通过不等于正式可分发，发布门禁见[应用分发](08-distribution.md)。

## 2026-11-18 官方 ShardBrowser 表单恢复

- 对照官方提交 99e780e2e685e5b3b5357c5baee8796e10b3ce1e，复用原有表单、指纹页和编辑字段组件。
- 本轮主线仅执行无产物 TypeScript、修改范围 ESLint、Rustfmt 与源码核对。
- 用户已下载内核，本轮未触发内核下载、浏览器启动或重新打包。Rust 编译和真实运行仍由后续用户构建核对。
- 下载进度子任务额外执行了既有 controller 和实验室检查。controller 11 项通过，内核设置的 Node 检查有 13 项因缺少 window 失败，未作为原生集成通过证据。

## 2026-11-18 原版工作台交互接线

本轮继续补齐 Folder 外观、Workspace 标签、原版 Overview/ProfilePeek、
Cookie/克隆/置顶菜单、回收站和原生设置。编译命令交给用户执行。
检查范围为无产物 TypeScript、修改范围 ESLint、Rustfmt 与源码核对。
未执行本轮应用构建、Rust 编译或真实浏览器 Cookie/代理/重启联调。

用户随后明确要求停止测试。本轮此后停止测试、类型检查、lint 与格式检查，
继续业务源码修改，后续原生编译及运行由用户自行执行。

上述检查在用户停止检查指示之前执行。停止之后的业务改动尚未运行检查。

## 2026-11-19 Profile 插件列与插件自有面板

本次按用户确认的首版范围，增加可选 manifest UI 声明、Rust 通用面板会话、
共享插件列及结构化 ShardX 渲染器。本地 Vinted 示例将面板字段、文案和操作
保存在插件源码。安装和商店目录继续由宿主提供事实。

本轮实际检查结果如下。

| 检查                                        | 结果                                                                   |
| ------------------------------------------- | ---------------------------------------------------------------------- |
| 直接 Vitest，SDK 与 Vinted 账号池目录       | 25 个文件、544 项通过                                                  |
| 原生 Node UI 会话检查，development 条件     | 2 项通过，覆盖迟到打开响应、关闭后的响应及非法视图                     |
| SDK、Vinted 插件、desktop-v2 无产物类型检查 | 通过，后两者使用 development 条件，v2 添加 node 类型                   |
| 修改范围 ESLint                             | 通过                                                                   |
| 新 UI Rust 模块及 manifest 的 Rustfmt 检查  | 通过                                                                   |
| 公开仓库边界                                | 通过，主应用不依赖本地插件源码                                         |
| 受控 Playwright，1440×960 与 1100×800       | 通过，浏览器控制台无错误                                               |
| desktop-v2 全量 i18n 检查                   | 267 个问题，未作为通过记录                                             |
| 全量 Vitest，在允许本机端口的环境重跑       | 327 个文件通过、5 个失败、6 个跳过，4870 项通过、125 项失败、85 项跳过 |

受控 UI 使用实际 AccountPool 源码、内存存储及受控 IPC。已验证图标来自插件声明、
创建并绑定、编辑保存、联系方式变更确认、退出时保存遇到中间确认仍留在原面板、
返回编辑保留草稿、方向键退出保护、确认解绑保留账号、Profile/插件面板切换、
Workspace 切换关闭面板，以及声明移除后自动隐藏列和显示菜单项。
宽窗口面板实测 420px，窄窗口实测 360px。

独立源码审查发现的并发重复绑定、保存与中间确认混淆、方向键丢失草稿、
确认返回丢失草稿、长衣柜标题及原生 open 会话 ID 覆盖问题已在本轮修复。
前述并发与长标题回归通过测试验证，原生会话改动完成源码审查和 Rustfmt。

全量 Vitest 的失败集中在以下文件，保留真实失败结果。

- `apps/desktop/src/features/spaces/spaces-page.test.ts`，106 项失败。
- `apps/desktop/src/features/settings/kernel-settings-page.test.ts`，13 项失败。
- `apps/desktop/src/components/app-shell-handoff.test.ts`，4 项失败。
- `apps/desktop/src/features/proxy/proxy-pool-page.test.ts`，1 项失败。
- `scripts/lib/release-config.test.mjs`，1 项失败。

初次全量运行另受沙箱端口限制影响，随后在允许本机端口的环境重跑得到上表结果。
本轮未执行应用构建、Rust 编译/测试、真实厂商浏览器操作或插件发布。
Tauri 命令注册、安装包行为及 macOS/Windows 原生验收仍需更新后的宿主完成。
SIM8/邮箱跨插件后台协作、验证码等待任务和完整账号池页面另行迁移。

## 2026-11-19 desktop-v2 开发启动与插件源码加载

修复 Vite 热更新脚本参数导致的开发服务器误判；开发宿主现在直接读取 `/plugins/*` 的
TypeScript manifest 和入口，使用工作区 SDK 源码运行，源码插件不进入安装登记表或第一方卡密检查。
内核缓存仍使用稳定的 `com.raccoon.desktop/v2` 应用数据目录。

本轮检查记录如下。

| 检查                                | 结果                                                                                                  |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Node.js Vite 守卫与源码 loader 测试 | 6 项通过                                                                                              |
| `/plugins` TypeScript manifest 扫描 | 11 个插件有效，0 个错误                                                                               |
| desktop-v2 无产物 TypeScript 检查   | 通过                                                                                                  |
| desktop-v2 插件页 ESLint            | 通过                                                                                                  |
| 修改的 Rust 文件 rustfmt            | 通过                                                                                                  |
| `desktop:dev`                       | 用户要求停止后不再运行；本次尝试因磁盘空间不足，创建 `libnexus_desktop_lib.rlib` 失败，未完成应用启动 |

当前 macOS 应用数据目录中存在 CloakBrowser 缓存和 ShardBrowser `157.0.8103.50` 完整内核目录。
未执行清理或迁移。源码插件宿主的 Rust 编译、端到端 Tauri 调用、进程重启后重新加载和双平台验证
仍未完成；不得以本次静态检查替代运行验收。

## 2026-11-19 Profile Peek 插件入口与 Vinted 面板布局

Profile Peek 标题栏与表格共用插件声明入口，插件面板增加受未保存确认保护的
返回详情操作。通用渲染器支持分区标题操作与固定底栏，Vinted 插件自行声明
资料、联系方式、关联操作及三组表单字段。

本次实际检查结果如下。

| 检查                                      | 结果                     |
| ----------------------------------------- | ------------------------ |
| 直接 Vitest，SDK 与 Vinted 账号池目录     | 25 个文件、546 项通过    |
| 原生 Node UI 会话检查，development 条件   | 2 项通过                 |
| SDK、Vinted、desktop-v2 无产物 TypeScript | 通过                     |
| 本次修改的 SDK、插件及 v2 文件 ESLint     | 通过                     |
| 本次修改源码 Prettier 检查                | 通过                     |
| 受控 Playwright，1440×960 与 1100×800     | 通过，控制台无错误或警告 |

界面检查使用本地真实 AccountPool 源码、内存存储与受控 IPC。
覆盖 Profile 标题栏图标进入插件、返回详情、表格入口、创建关联、编辑保存、
联系方式确认、返回编辑保留草稿、方向键和返回详情的未保存保护、确认解绑保留账号、
Workspace 切换及声明移除后隐藏入口。面板实测宽度为 420px 与 360px，
表单滚动前后底栏位置一致。另用五个受控插件声明验证标题栏无水平溢出，
超出图标可随键盘聚焦横向滚动。

首次界面运行因既有开发服务器已关闭而连接失败，启动 Vite 开发服务器后完成检查。
检查中修正了多插件图标组挤压标题的问题。全量仓库测试未在本次重复运行。
本次未执行桌面应用构建、Rust 编译/测试、插件安装包验收或发布，
以上结果不作为安装后原生运行或真实厂商集成证据。

## 2026-11-19 Vinted Peek 完整账号与验证码交互

本轮按用户要求未启动 dev。代码接入覆盖衣柜快照内联分页、账号分配、
SIM8 号码与接码链接事务保存、单独编辑链接、确认解除手机号、邮箱选择/更换/解除、
手机单次取码、手机与邮箱后台等待、常驻复制通知、数字语音及账号状态图标。
业务规则和状态到语义 tone 的映射保留在本地 Vinted 插件。

宿主增加声明式服务续传、独立后台任务/批量 Profile 状态入口和固定进程调用。
状态查询每批最多 200 个 Profile，服务转发核对声明、能力、方法及双方安装/进程身份。
应用级任务控制器处理重叠、截止、取消、迟到结果和跨 Profile 的首次 scope 保留。

| 检查                                                   | 实际结果                                   |
| ------------------------------------------------------ | ------------------------------------------ |
| SDK 与 Vinted 直接 Vitest                              | 27 个文件、593 项通过                      |
| v2 会话、任务与状态控制器直接 Node                     | 21 项通过                                  |
| v2 通知与音频受控 Vitest 集成                          | 7 项通过                                   |
| SDK、Vinted、desktop-v2 无产物 TypeScript              | 通过，v2 指定 node 类型和 development 条件 |
| 本次 SDK、插件及 v2 修改范围 ESLint                    | 通过                                       |
| 本次 SDK、插件及通用面板源码 Prettier                  | 通过                                       |
| 12 个 OTP 音频素材与 v1 字节核对                       | 全部一致                                   |
| 原生网关、manifest、插件宿主、命令分发、lib 的 Rustfmt | 通过，仅格式检查                           |

单元检查覆盖服务续传翻页不重复推进、失败后页面状态回滚、号码未占用筛选保留、
来源记录和确认后的绑定集合变化、号码及链接同步提交、仅编辑链接、解绑保留号码池、
邮箱选择到验证码结果、四种账号状态投影，以及重复停止不会重新开始等待。
验证码模块另覆盖取消重开、来源插件替换、绑定修订、5 分钟后结果、共享账号、
Vinted 邮件发件人/标题/时间筛选、前导零及大邮件的有界分批读取。

通用运行时使用受控时钟、IPC、音频和真实 toast store，验证关闭面板继续等待、
跨 Profile 取消沿用首次 scope、取消后不超时/播报、语音失败保留代码提示、复制结果反馈，
以及六条常驻通知超过一分钟仍保留。音频素材复用 v1 的 12 个 MP3。

本轮未运行浏览器渲染检查、应用构建/打包、Rust 编译/测试/Clippy、真实 SIM8/邮箱请求，
也未发布插件。新增 Rust 测试仅写入源码，未执行。macOS/Windows 原生安装、
实际网络接码及系统可听语音仍待真实环境验收。局部类型和测试通过不替代这些证据。

## 2026-11-21 插件导航图标与 Ecom Agent desktop-v2

本轮交付 11 个本地插件的不同导航路径、SDK 与 Rust manifest 对应校验、侧栏/插件中心通用渲染，
以及完整 Ecom Agent v2 工作台源码。原 Node 工作流、平台工具、提示词和分类资源未在本轮改写。
页面保留商品与 Profile 分配、草稿模板、预检、模型和执行设置、运行与审查、用量及清理功能。
实现与逐模块保留清单见[实施记录](superpowers/plans/2026-11-21-plugin-icons-ecom-agent-v2.md)。

| 检查                                                        | 实际结果                                                                                 |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Ecom Agent v2 定向 Vitest                                   | 20 个文件、166 项通过                                                                    |
| Agent 插件、SDK UI/manifest/agent 与 11 插件图标定向 Vitest | 26 个文件、519 项通过，另 2 个真实环境集成文件共 6 项跳过                                |
| Profile 状态控制器直接 Node 测试                            | 6 项通过，包含仅导航声明不发起 Profile 状态调用                                          |
| desktop-v2、plugin-sdk、sales-agent 无产物 TypeScript       | 通过；直接调用 tsc --noEmit，未调用根 typecheck                                          |
| v2 本次修改范围 ESLint                                      | 通过                                                                                     |
| 本轮源码范围 Prettier                                       | 通过，包含被 Git 忽略的 11 个插件清单和图标回归文件                                      |
| Rust manifest、plugin_ui、Agent commands 的 rustfmt         | 通过，仅语法格式检查                                                                     |
| 源码只读审查与修复                                          | 已修复商品首次挂载详情、Profile 定位、失败意图、管理入口和页面保留；限定复核无剩余阻断项 |

回归包括原创建标识在重试中的保留、批次与单 Profile 控制、未知提交和补登记区分、
事件游标、预算未知值、模型先保存再测试、密钥错误反馈、草稿修订、冻结素材审查、
Workspace 列表越界、跨页原请求保留、隐藏期间请求收敛、可见对话框关闭，以及 StrictMode 隐藏后返回时原请求 token 的保留。

未执行插件 build、应用 build、打包、发布、图像验证、Rust 编译/测试/Clippy、真实平台写入、
真实模型计费或 Bark 投递；系统深链注册及 macOS/Windows 原生安装也未验收。
Rust 新增和改动的校验/测试源码未作为已运行的 Rust 验证。
现有已安装插件包不会因本轮源码修改自动具备新图标，需要后续获授权的构建和安装。
同版本源码修改不代表已有宿主发行包支持新 manifest 字段；发布时仍须核对实际宿主版本。

## 2026-11-21 desktop-v2 插件配置导入导出

插件中心右上角新增「插件配置」，使用现有 ShardX Modal、选择控件与原生文件命令，
只迁移插件设置，不导入应用偏好、应用代理、业务库存或浏览器环境。
原生文件格式对齐当前公共 `raccoon-configuration` / schemaVersion 2；配置 RPC 通过
`expectedIdentity` 调用现有 `call_generation`，不向替代安装/进程代次执行已预检操作。

实际检查结果：

- v2 适配器与实际 UI Kit DOM 的直接 Vitest：2 个文件、24 项通过。
- 现有配置平台、v1 配置页面与 SDK 配置契约直接 Vitest：3 个文件、12 项通过。
- desktop-v2 无产物 TypeScript 与本次源码范围 ESLint：通过。
- 新增源码/实施计划 Prettier 与原生配置服务、插件调用分派 rustfmt：通过。
- 独立只读审查：修正紧凑归档被漂亮打印放大后误判 8 MiB 超限的问题；
  回归用例先失败，再修复并通过全部新增测试。其余审查范围没有阻断问题。

回归覆盖导出所选、不提前读取密钥、缺失插件禁选、完整预校验后写入、失败重试不重复成功项、
文件对话框取消、处理中重复点击/关闭、安装/进程代次变化以及页面卸载后的迟到结果隔离。
未运行应用/插件构建、打包、发布、图像验证、Rust 编译/测试/Clippy，
真实原生文件对话框及 macOS/Windows 发行行为仍待原生环境验收。

## 2026-11-21 desktop-v2 Decodo TXT 手动订阅

代理池新增服务商接入管理页与 Decodo 手动订阅管理。可配置 Decodo 接入、保存和同步 API 套餐，
为数据中心及 ISP 上传 UTF-8 TXT 并指定到期时间；已有订阅支持原 ID 续期、修改或替换成员。
配置和订阅都通过代理池原生插件 RPC 保存；Profile 代理选择器显示订阅来源。
手动与 API 来源分别显示。普通库存不能独立编辑或删除 Provider 端点，续期/撤订经订阅操作管理。

| 检查                                    | 实际结果                                           |
| --------------------------------------- | -------------------------------------------------- |
| `plugins/proxy-pool` Vitest             | 14 个文件、147 项通过                              |
| desktop-v2 手动订阅 Dialog DOM 测试     | 4 项通过，含上传、UTC 期限、续期、UTF-8 及数量校验 |
| Profile 代理选择器 DOM 测试             | 6 项通过，含 Decodo 手动订阅端点展示               |
| desktop-v2 代理来源和页面方法 Node 测试 | 6 项通过                                           |
| 代理池插件 `tsc --noEmit`               | 通过                                               |
| desktop-v2 改动文件 ESLint              | 通过                                               |
| desktop-v2 全项目 `tsc --noEmit`        | 未通过：既有 `src/dev/mock/realFingerprints.ts` 中 |
|                                         | `Uint8Array<ArrayBufferLike>` 不能赋给 `BlobPart`  |

单独删除端点的服务端保护测试先失败，修改删除实现后通过。TXT 行数与 UTF-8 校验、到期时间转换、续期不重传保持成员均由表单测试覆盖；手动订阅导入、无效行原子拒绝、续期端点 ID 保持及到期解析阻断由现有插件服务用例覆盖。

未执行插件 build、应用 build、Rust 编译/测试/Clippy、真实 Decodo API、代理连通性、应用安装或 Windows 验收。测试只使用合成响应和代理地址。

## 2026-11-24 ShardX 启动参数与官方 Launcher 对照

对照官方 `src-tauri/src/launch.rs::command_line`、`profile_icon.rs`、
`settings.rs` 与 `sync_bus.rs`，检查 Raccoon 的 `shardx-sdk` 和
`ShardBrowserProvider` 当前源码。完整参数表与逐项差异见
[浏览器接入](05-browser-integration.md#2026-11-24-shardx-启动参数与官方启动器对照)。

本轮源码补入 `--shardx-profile-icon`、`--shardx-camera`、
`--hide-crash-restore-bubble`、独立 `real_screen` 开关、启动前 Widevine 预热，
并从引擎 `fingerprint.json` 删除 `_meta` 和非 opt-in 的 `ui_language`。
启动前把 Raccoon Profile 名称写回引擎配置，避免旧 Profile 缺少顶层 `name`。
换 IP 链路补入独立 `browser_proxy_rotation` 存储、三个 Tauri 命令、代理编辑入口、
工作台快捷键、Provider 注入与 bus 应答；同步组补入组校验、批量启动、
Provider 注入、与 Helper 共用的输入中继、暂停/排列/排除/关闭命令和前端 SyncPanel。
同组 Helper fill 现在向所有未排除成员发送各自的 fill，非同步 Profile 仍只填充自身；
面板 dismiss 按排序后的字段种类集合判重，页面滚动改变坐标不会重新弹出同一组字段。
两者均为源码接通，尚未用真实服务商链接或 158 内核做端到端验收。
换 IP 的成功判定已收紧为“请求前读取当前出口 IP，请求后观察到地址确实变化”；
没有历史检测记录时也不会再把首次读取误判为变化。
`chrome://raccoon` 仍不是可选启动页：本地 158 Framework 只注册
`chrome://shardx`，没有该 WebUI 主机名或可配置别名。Raccoon 侧已补
`raccoon-capabilities.json` 能力契约：只有具体内核版本的浏览器归档顶层
声明 `webuiHosts: ["raccoon"]` 时，SDK 才为空起始网址传入
`chrome://raccoon`；157/158 当前缺少声明，继续回退内核默认页。该检测不按
版本号推测，也不接受启动参数或用户数据目录里的声明。

| 检查                                                                     | 实际结果                                                                                                                          |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| SDK `browser.rs`、`runtime.rs` rustfmt（edition 2021）                   | 通过，仅格式/语法检查                                                                                                             |
| Provider、helper、sync、代理库、WindowService、设置、lib rustfmt（2024） | 通过，仅格式/语法检查                                                                                                             |
| desktop-v2 `tsc --noEmit`                                                | 通过                                                                                                                              |
| 本次改动文件 ESLint、Prettier                                            | 通过                                                                                                                              |
| `git diff --check`                                                       | 通过                                                                                                                              |
| 已安装 `/Applications/Raccoon.app` 字符串核对                            | 无 `shardx-profile-icon`/`shardx-camera`/`shardx-change-ip`/`shardx-sync-group`；有 `restore-last-session`、`shardx-real-screen`  |
| 官方 `/Applications/ShardBrowser Launcher.app` 字符串核对                | 有 `shardx-profile-icon`；`runtime/profile-icons` 已存在生成 PNG                                                                  |
| 158 Framework 字符串                                                     | 含 `shardx-profile-icon`、`shardx-camera`、`shardx-real-screen`、`shardx-sync-group`、`shardx-change-ip`；只含 `chrome://shardx/` |
| 157 Framework 字符串                                                     | 含图标、摄像头、真实屏幕、同步组和 Helper；不含 `shardx-change-ip`；只含 `chrome://shardx/`                                       |

未执行 Cargo 编译/测试/Clippy、Tauri/应用构建、安装包替换、真实 ShardX 内核启动、
图标视觉检查、真实代理换 IP 或同步输入联调。源码中的参数存在不等于已安装包已包含，
也不等于闭源内核接受并完成对应动作。当前安装包的浏览器窗口仍会显示内核默认图标；
必须重新构建并替换安装包后才可能通过 `--shardx-profile-icon` 改变。
`chrome://raccoon` 仍需修改闭源内核 WebUI，不能用启动参数或本地 HTTP 页面替代。
新增的能力解析与起始页选择测试已写入源码，但按“不执行构建”约束没有运行
`cargo test`，不能记作通过。

品牌收口同步修正了 v2 原生侧栏：移除 ShardLogo/ShardMini 标记与 ProxyShard
商店入口，命令面板不再提供官网和商店命令；Provider `ShardBrowser` 名称、
Workspace 连接名和 About 页 MIT 归属保留。Settings 的 Helper/同步说明改为
“Helper 与同步组已接入本机 bus，团队服务器/云同步仍未接入”，不再声称 Helper
尚未实现。原生入口不挂载 `PsTrialModal`，`proxyshard`/`team` 深链落到设置页；
ProxyShard 页面和试用弹窗只存在于旧 App 壳，不在原生可达路径上。

原生 ShardBrowser Profile 表单新增“启动时打开（可选）”，复用
`WindowSettings.startUrl`。编辑时只改该字段也会进入 dirty、`canSave`、保存和
未保存提示；保存成功后清除该字段的脏状态。新增
`src/raccoon/native-form-state.test.ts` 2 项，覆盖空白归一化、脏状态与保存后清除。

改动后再次运行 `tsc --noEmit`、新增 Node 单测、改动文件 ESLint/Prettier、相关
rustfmt 检查和 `git diff --check`，均通过；Raccoon 的 1420/1422 开发端口已停止监听。

## 2026-11-26 摄像头设备名、指纹整库发布与内核前台准备

本轮范围限定在 ShardBrowser Workspace：逐 Profile 摄像头设备名称、官方指纹库
ETag 条件同步与整库原子发布、创建/导入 Profile 的前台内核准备、本地启动参数
允许清单。逐 Profile 视频文件、静态图片和屏幕区域仍没有闭源内核的持久化协议，
没有把路径写进未使用字段冒充已实现。

| 检查                                                  | 实际结果                                                                      |
| ----------------------------------------------------- | ----------------------------------------------------------------------------- |
| desktop-v2 `tsc --noEmit`                             | 通过                                                                          |
| 本轮改动文件 ESLint                                   | 通过                                                                          |
| 本轮改动文件 Prettier                                 | 通过                                                                          |
| `launch-args`、原生表单、内核更新、模板预设 Node 测试 | 26 项通过                                                                     |
| Rust 改动文件 rustfmt（SDK 2021，桌面 2024）          | 通过，仅格式/语法检查                                                         |
| `git diff --check`                                    | 通过                                                                          |
| 运行时进程核对                                        | 已停止遗留的 `@raccoon/desktop-v2 desktop:dev`、Tauri CLI、Vite、esbuild 进程 |

未执行 Cargo 编译/测试/Clippy、Tauri/应用构建、真实内核启动、真实 CDN 下载、
Widevine 更新或摄像头画面验收。新增的指纹库原子发布与无效模板回滚 Rust 测试已写入
源码，但按“不执行构建”约束没有运行 `cargo test`，不能记作通过。
