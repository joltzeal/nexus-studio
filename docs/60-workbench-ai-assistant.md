# 60 · 通用工作台 AI 助手（Workbench AI Assistant）

> **当前状态（2026-12-16，M1–M5 源码与本地单测已完成）**：
> 已完成契约层（`@nexus/contracts/assistant`）、受管 Node 24 AI Worker（`@nexus/assistant-runtime`）、Rust 控制面（`apps/desktop/src-tauri/src/core/assistant/` 与共享租约 `core/browser/lease.rs`）、前端 `apps/desktop-v2` 双入口/浮窗/富交互/审批与人工接管/外部 MCP 设置页全量源码接入与本地测试验证。
> 按仓库本地约束，**Rust 编译/测试/Clippy、桌面端构建打包、真实 LLM 供应商 API、真实 AdsPower / BitBrowser / ShardBrowser Chromium CDP 实机操控及真实外部 MCP Server 联调尚未执行**，留交 CI 与双平台实机验收。

---

## 1. 产品定位与边界

- **通用 Raccoon 0.2 工作台助手**：以自然语言统一协助用户完成 Workspace 连接探测、Profile / Folder / Tag / 回收站管理、全局代理诊断、自动化与脚本任务调度、跨插件只读/受控 RPC 查询、Chromium Profile 网页内容直控以及用户自定义外部 MCP 工具调用。
- **与 `Sales Agent` 的分工**：不替代 `studio.sales-agent`（LangGraph.js + Rust `AgentService`）的多账号确定性电商上架状态机；通用助手通过只读与 L2 审批控制工具查询批次进度、解释前置条件、发送暂停/继续/停止指令或通过 `ui_intent` 跳转对应页面，绝不绕过 `Sales Agent` 的业务锁与确定性编排。
- **Workspace 隔离原则**：所有 Profile、Folder、标签与浏览器控制工具均显式校验 `connectionId` 归属并使用 Raccoon Profile UUID，不跨 Workspace 混用数据。
- **网页预览隔离**：在非 Tauri 的普通浏览器预览模式下，助手显式提示本地存储与模型接口不可用，绝不伪造 SQLite 持久化或真实执行结果。

---

## 2. 架构与进程职责

### 2.1 Rust 控制面（唯一数据与安全边界所有者）

位于 `apps/desktop/src-tauri/src/core/assistant/` 与 `apps/desktop/src-tauri/src/core/browser/lease.rs`：

- **独立持久化**：在当前空间目录维护独立的 `<space_root>/assistant.sqlite`（WAL 模式、`foreign_keys = ON`、Unix `0600` 权限、`schema_version = 1`，含 8 张表：`assistant_meta`、`assistant_providers`、`assistant_settings`、`assistant_sessions`、`assistant_messages`、`assistant_attachments`、`assistant_approvals`、`assistant_mcp_servers`、`assistant_audit_logs`）与 `<space_root>/assistant-attachments/` 附件目录。
  - 凭据诚实声明：模型 API Key、自定义 Header、代理认证凭据与 MCP 环境变量当前由 Rust **明文**存入本地 SQLite（受文件系统权限保护，**不描述为加密或系统凭据库保管**）；向前端回显时统一脱敏（仅返回掩码与 `hasApiKey` / `hasProxyAuth` / `hasValue`）。
- **审批策略机（`policy.rs`）**：
  - `L0`（只读查询、导航意图、人工接管触发、释放租约）：自动放行；
  - `L1`（单目标常规变更与普通浏览器交互）：`strict`（默认）弹审批卡且支持单会话同类放行；`auto_routine` 自动执行；
  - `L2`（批量 ≥3 项、移入回收站/永久删除、无代理直连启动 `confirmDirect`、`riskySubmit` 表单提交/发布/支付点击、`browser_evaluate`、`browser_restart_for_cdp`、自动化/脚本任务、插件写入 RPC、Sales Agent 控制）：**无论处于何种模式均强制人工审批**；
  - **外部 MCP**：默认强制审批；仅在 `auto_routine` 模式 + 用户为该 Server 显式开启「信任只读声明」+ 工具同时声明 `readOnlyHint: true && destructiveHint: false` + 工具覆盖非 `ask`/`disabled` 时才自动放行。
- **跨模块共享租约（`core/browser/lease.rs`）**：
  - 与 `core/script_tasks.rs` 共享 `ProfileAutomationLeaseRegistry`，防止脚本任务与 AI 助手并发抢占同一 Profile 的 CDP 连接；
  - 助手租约空闲 5 分钟自动回收，并在会话删除、运行取消与应用退出时主动释放与断开 Playwright。
- **启动收敛与清理（`store.rs`）**：
  - 每次打开数据库自动执行 `recover_interrupted_state()`（将遗留 `streaming` 消息、`running`/`awaiting_approval` 工具卡、`pending` 审批与 `pending` 人工接管收敛为 `cancelled`/`expired`）与 `prune_retention()`（审计日志保留最近 90 天 / 2,000 条，自动清扫磁盘孤儿附件文件）。

### 2.2 受管 Node 24 AI Worker（`@nexus/assistant-runtime`）

由 Rust `AssistantWorkerSupervisor` 经 `RuntimePaths` 按需懒启动，通过 `stdio` 换行分隔 JSON-RPC 通信，退出时统一回收子进程：

- **模型驱动（`providers.ts`）**：基于 Vercel AI SDK（`ai` + `@ai-sdk/openai` / `anthropic` / `google` / `openai-compatible`）；支持按模型供应商独立配置 `proxyUrl`（经 `RACCOON_RUNTIME_PACKAGE_JSON` 复用 `@nexus/browser-runtime` 的 `undici` / `socks`，代理失败绝不静默回退直连，且不影响 Profile 代理或本机厂商 loopback API）。
- **推理与上下文压缩（`agent-loop.ts`、`compactor.ts`）**：流式推送 `thinking_delta` / `text_delta` / `usage`，支持首轮自动标题生成、超阈值滚动摘要压缩及 `16 KB` 工具输出截断。
- **浏览器网页直控（`browser/{snapshot,session,tools}.ts`）**：
  - 复用随包 `playwright-core` 连接 Rust 校验后的 loopback CDP 端点（Camoufox 与 AliasMode Firefox 由 Rust 提前返回 `cdp_unsupported`；手动运行无 CDP 的 Profile 引导通过 L2 审批执行 `browser_restart_for_cdp`）；
  - 为 ShardBrowser Profile 可选探测 `shard-motion.mjs`；
  - `browser_snapshot` 输出紧凑 ARIA 语义树与 `[eN]` 元素短引用（严格校验 `^e\d{1,5}$`）、页内脱敏 `input[type="password"]`、仅允许 `http://`/`https://` 导航，并用 `<untrusted_web_content origin="...">`（含闭合标签转义）包裹网页内容以防 Prompt 注入；
  - 遇到登录、二步验证、人机校验或支付页时调用 `browser_request_human_takeover` 暂停等待人工在浏览器内操作，不尝试绕过验证码或代付。
- **外部 MCP 宿主（`mcp/manager.ts`）**：
  - 基于 `@modelcontextprotocol/sdk` 支持本地 `stdio` 与远端 Streamable HTTP（自动回退 SSE）；
  - 统一命名空间 `mcp__<slug>__<tool>`（不可遮蔽内置工具）、配置变更自动重连、失败指数退避、超时（5–120s）与 `16 KB` 截断；
  - 安全声明：本地 `stdio` MCP 与 Node Worker 均以当前用户权限运行，**不属于操作系统级安全沙箱**。

### 2.3 前端界面（`apps/desktop-v2`）

- **双入口与快捷键**：
  - 右下角浮动触发按钮（`AssistantHost.tsx`，监听 `[data-bulk-bar]` 自动上移避让，可在设置页隐藏）点击展开可缩放浮窗（`360–720px`）或宽屏会话抽屉（`780px`）；
  - 侧边栏 Footer 低调入口（`sidebar.tsx`，`data-nav="assistant"`）、`Mod+J` 全局快捷键、`Mod+K` 命令面板回退直问。
- **组件与视觉约束**：
  - `@assistant-ui/react` 无头原语 + `@proxyshard/shardx-ui-kit` 外壳 + `Streamdown`（`@streamdown/code` / `@streamdown/mermaid`）+ `.assistant-prose` 语义令牌样式，零原始 HTML 控件、零原生 `title=`，全量接入 `zh` / `en` / `ru` 三语词典；
  - 时间线消息卡片：`ToolCallCard`（含 `browser_screenshot` 内联缩略图与 `ui_intent` 直达按钮）、`ApprovalCard`（批量条目子集勾选、L1 单会话允许与拒绝备注）、`TakeoverCard`（人工接管引导与恢复/取消）；
  - `RichComposer`（工作区上下文开关芯片、`@` 实时跨实体提及、`/` 内置与自定义快捷指令、图片粘贴/拖拽/选图与非视觉模型提醒）；
  - 设置页「AI 助手」（`AssistantSettingsTab.tsx` + `McpSettingsSection.tsx`）：供应商 CRUD/探测/拉取模型、主/辅模型角色与推理档位、两档审批策略、自定义 `/` 指令管理、外部 MCP 服务器挂载与按工具权限覆盖、本地存储统计与历史清理。

---

## 3. Tauri 命令清单

- 供应商与设置：`assistant_provider_list`、`assistant_provider_save`、`assistant_provider_delete`、`assistant_provider_test`、`assistant_provider_models_fetch`、`assistant_settings_get`、`assistant_settings_save`、`assistant_storage_stats`、`assistant_history_clear`
- 会话与流式运行：`assistant_session_list`、`assistant_session_create`、`assistant_session_rename`、`assistant_session_pin`、`assistant_session_delete`、`assistant_session_messages_get`、`assistant_run_start`、`assistant_run_regenerate`、`assistant_run_cancel`
- 审批、接管、提及与附件：`assistant_approval_decide`、`assistant_takeover_resume`、`assistant_mention_search`、`assistant_attachment_save`、`assistant_attachment_read`
- 外部 MCP：`assistant_mcp_list`、`assistant_mcp_save`、`assistant_mcp_delete`、`assistant_mcp_toggle`、`assistant_mcp_probe`、`assistant_mcp_tools_list`

---

## 4. 验收边界（待 CI 与实机完成）

1. Rust 编译、`cargo test`（含 `lease.rs`、`policy.rs`、`store.rs` 单元测试）与 `cargo clippy -- -D warnings`；
2. `pnpm run runtime:stage` 与 macOS / Windows 桌面安装包构建及打包态 Worker 烟测；
3. 真实 LLM 供应商（含独立 SOCKS5/HTTP 代理与代理故障阻断）、真实 Chromium Profile CDP 网页操控 + 人工接管、跨重启恢复，以及真实本地 `stdio` / 远端 HTTP MCP Server 联调验收。
