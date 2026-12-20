# 60 · 通用工作台 AI 助手（Workbench AI Assistant）

> **当前状态（2026-12-16，M1–M5 源码与本地单测已完成）**：
> 已完成契约层（`@nexus/contracts/assistant`）、受管 Node 24 AI Worker（`@nexus/assistant-runtime`）、Rust 控制面（`apps/desktop/src-tauri/src/core/assistant/` 与共享租约 `core/browser/lease.rs`）、前端 `apps/desktop-v2` 双入口/浮窗/富交互/审批与人工接管/外部 MCP 设置页全量源码接入与本地测试验证。
> 按仓库本地约束，**Rust 编译/测试/Clippy、桌面端构建打包、真实 LLM 供应商 API、真实 AdsPower / BitBrowser / ShardBrowser Chromium CDP 实机操控及真实外部 MCP Server 联调尚未执行**，留交 CI 与双平台实机验收。

---

## 1. 产品定位与边界

- **通用 Raccoon 0.2 工作台助手**：以自然语言统一协助用户完成 Workspace 连接探测、Profile（含内联代理/扩展/标签/颜色/Cookie 摘要与导入）与回收站管理、Folder / Tag / Profile 模板管理、全局代理库 CRUD/批量导入/换 IP/支付网关探测、受管 Chromium 扩展库（Chrome Web Store URL/ID 或本地目录/`.crx`/`.zip` 导入、自动添加、Folder 规则、检查更新与删除）、书签库管理、自动化与脚本任务调度、跨插件只读/受控 RPC 查询、Chromium Profile 网页内容直控、用户自定义外部 MCP 工具调用，以及 **P0–P2 通用调研与效率工具箱**（免浏览器轻量联网搜索 `web_search` 与 SSRF 防护网页正文读取 `web_fetch`、安全递归下降数学/利润计算 `calculate` 与多时区时间 `get_current_time`、多格式附件解析 `parse_attachment` [CSV/TSV/XLSX/JSON/MD/TXT/PDF]、确定性表格查询引擎 `query_table`、受控报告导出 `export_artifact` [Markdown/UTF-8 BOM CSV/JSON/XLSX]、可视化任务清单 `plan_steps`、跨会话业务记忆 `memory_*`、只读并行子代理调研 `spawn_subagents`、多平台消息通知 `notify_webhook` 及应用运行期后台定时巡检 `schedule_*`）。
- **与 `Sales Agent` 的分工**：不替代 `studio.sales-agent`（LangGraph.js + Rust `AgentService`）的多账号确定性电商上架状态机；通用助手通过只读与 L2 审批控制工具查询批次进度、解释前置条件、发送暂停/继续/停止指令或通过 `ui_intent` 跳转对应页面，绝不绕过 `Sales Agent` 的业务锁与确定性编排。
- **Workspace 隔离原则**：所有 Profile、Folder、标签与浏览器控制工具均显式校验 `connectionId` 归属并使用 Raccoon Profile UUID，不跨 Workspace 混用数据。
- **网页预览隔离**：在非 Tauri 的普通浏览器预览模式下，助手显式提示本地存储与模型接口不可用，绝不伪造 SQLite 持久化或真实执行结果。

---

## 2. 架构与进程职责

### 2.1 Rust 控制面（唯一数据与安全边界所有者）

位于 `apps/desktop/src-tauri/src/core/assistant/` 与 `apps/desktop/src-tauri/src/core/browser/lease.rs`：

- **独立持久化**：在当前空间目录维护独立的 `<space_root>/assistant.sqlite`（WAL 模式、`foreign_keys = ON`、Unix `0600` 权限、`schema_version = 1`，自动升级维护 `assistant_meta`、`assistant_providers`、`assistant_settings`、`assistant_sessions` [含 `plan_json`]、`assistant_messages`、`assistant_attachments`、`assistant_approvals`、`assistant_mcp_servers`、`assistant_audit_logs`、`assistant_memories`、`assistant_webhooks`、`assistant_schedules`、`assistant_schedule_runs`）、`<space_root>/assistant-attachments/` 附件目录与 `<space_root>/assistant-exports/` 受控报告导出目录。
  - 凭据诚实声明：模型 API Key、自定义 Header、代理认证凭据、联网搜索 API Key、Webhook 地址与签名密钥以及 MCP 环境变量当前由 Rust **明文**存入本地 SQLite（受文件系统权限保护，**不描述为加密或系统凭据库保管**）；向前端回显时统一脱敏（仅返回掩码与 `hasApiKey` / `hasProxyAuth` / `hasUrl` / `hasSecret` / `hasValue`）。
- **审批策略机（`policy.rs`）与凭据脱敏**：
  - `L0`（只读查询、导航意图、轻量联网搜索 `web_search` 与 SSRF 防护网页正文读取 `web_fetch`、精确计算 `calculate`、多时区时间 `get_current_time`、附件解析 `parse_attachment`、表格查询 `query_table`、任务清单 `plan_steps`、记忆检索 `memory_search`、只读并行子代理 `spawn_subagents`、Webhook/定时任务只读列表、代理/支付快速探测、扩展列表与更新检查、书签/模板读取、Cookie 域名摘要 `inspect_profile_cookies`、人工接管触发、释放租约）：自动放行；
  - `L1`（单目标常规变更：报告导出 `export_artifact`、保存业务记忆 `memory_save`、向已保存通道发通知 `notify_webhook(webhookId)`、启停定时任务 `toggle_schedule`、新增/更新单条代理 `save_proxy`、批量导入 `< 3` 条代理、换 IP 链接配置、创建/编辑 Profile、`set_profile_color`、从 URL/ID 或本机路径导入扩展、扩展自动添加/单 Folder 规则/常规更新、书签/标签/Folder/模板保存、支付表单实测 `live` 与普通浏览器交互）：`strict`（默认）弹审批卡且支持单会话同类放行；`auto_routine` 自动执行；
  - `L2`（批量 ≥3 项 [含批量导入 ≥3 条代理、将扩展应用到 ≥3 个 Folder]、删除记忆/Webhook/定时任务、创建/修改定时任务 `save_schedule`、立即运行定时任务 `run_schedule_now`、向临时 HTTPS 地址发送 `notify_webhook(url)`、移入回收站/永久删除、删除代理/扩展/书签/标签/Folder/模板、扩展权限扩容更新 `confirmed=true`、Cookie 导入 `import_profile_cookies`、清理 Profile 本地数据 `clear_profile_local_data`、无代理直连启动 `confirmDirect`、`riskySubmit` 表单提交/发布/支付点击、`browser_evaluate`、`browser_restart_for_cdp`、自动化/脚本任务、插件写入 RPC、Sales Agent 控制）：**无论处于何种模式均强制人工审批**；
  - **子代理与后台定时巡检硬边界**：`spawn_subagents` 仅允许 `is_subagent_allowed_tool` 只读白名单（禁止递归、禁止写入与浏览器直控）；后台定时巡检运行在无头非交互模式，仅放行 `is_headless_schedule_allowed_tool`（只读查询、导出与已保存 Webhook 推送），遇到其他写入/浏览器工具直接拒绝而绝不挂起等待弹窗；应用关闭期间不执行定时任务，重启时自动收敛中断的 `running` 定时记录。
  - **凭据脱敏**：除敏感字段名外，`redact_sensitive_json` 会自动清理 `displayArgs` 与审计日志中的代理 URL 认证段（`scheme://user:pass@host`）、`host:port:user:pass` 四段格式以及换 IP 链接中的敏感查询参数（`token`/`key`/`secret`/`password` 等）；代理库返回始终剥离 `username`/`password`，`inspect_profile_cookies` 仅返回域名计数与 Cookie 名称，绝不回传 Cookie 值；
  - **外部 MCP**：默认强制审批；仅在 `auto_routine` 模式 + 用户为该 Server 显式开启「信任只读声明」+ 工具同时声明 `readOnlyHint: true && destructiveHint: false` + 工具覆盖非 `ask`/`disabled` 时才自动放行。
- **跨模块共享租约（`core/browser/lease.rs`）**：
  - 与 `core/script_tasks.rs` 共享 `ProfileAutomationLeaseRegistry`，防止脚本任务与 AI 助手并发抢占同一 Profile 的 CDP 连接；
  - 助手租约空闲 5 分钟自动回收，并在会话删除、运行取消与应用退出时主动释放与断开 Playwright。
- **启动收敛与清理（`store.rs`）**：
  - 每次打开数据库自动执行 `recover_interrupted_state()`（将遗留 `streaming` 消息、`running`/`awaiting_approval` 工具卡、`pending` 审批与 `pending` 人工接管收敛为 `cancelled`/`expired`）与 `prune_retention()`（审计日志保留最近 90 天 / 2,000 条，自动清扫磁盘孤儿附件文件）。

### 2.2 受管 Node 24 AI Worker（`@nexus/assistant-runtime`）

由 Rust `AssistantWorkerSupervisor` 经 `RuntimePaths` 按需懒启动，通过 `stdio` 换行分隔 JSON-RPC 通信，退出时统一回收子进程：

- **模型驱动与语音转写（`providers.ts`）**：基于 Vercel AI SDK（`ai` + `@ai-sdk/openai` / `anthropic` / `google` / `openai-compatible`）；支持按模型供应商独立配置 `proxyUrl`（经 `RACCOON_RUNTIME_PACKAGE_JSON` 复用 `@nexus/browser-runtime` 的 `undici` / `socks`，代理失败绝不静默回退直连，且不影响 Profile 代理或本机厂商 loopback API）。同时通过 `audio.transcribe` RPC 支持复用 OpenAI / OpenAI 兼容供应商的 `/audio/transcriptions` 接口（如 OpenAI Whisper、Groq `whisper-large-v3-turbo`、硅基流动 `FunAudioLLM/SenseVoiceSmall`）进行语音转文字，完整继承该供应商的独立代理与自定义请求头。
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

- **双形态入口与快捷键**：
  - **独立全屏 AI Agent 工作台页面**（`section === 'assistant'`，`apps/desktop-v2/src/pages/assistant/`）：侧边栏 Footer 既有入口（`data-nav="assistant"`，位置保持不变）及自动化域入口点击直达该页面，提供 5 个工作视图：
    1. **对话工作台**：三栏布局——左侧支持搜索、全部/置顶/定时筛选、时间分组与单会话导出 Markdown 的会话轨；中间宽屏对话流与富文本输入区；右侧可折叠检查器（`AssistantInspector.tsx`，含执行计划与并行子任务树、当前会话附件与产出文件、受控浏览器租约实时查看/一键释放、单会话 L1 自动放行工具撤销、Token 统计与会话归档）；
    2. **场景模板（Playbooks）**：内置 5 个表单化高频工作流（跨境选品深调、竞品差评 VOC 提炼、表格分析与利润测算、工作台巡检与环境排查、Sales Agent 批次联调）并聚合用户自定义 `/` 快捷指令，一键新建会话执行或填入输入框；
    3. **定时巡检中心**：复用定时任务与 Webhook 通道管理，支持从定时任务或历史运行记录一键跳转至对应执行会话；
    4. **产出物库（Artifacts）**：集中浏览 `<space_root>/assistant-exports/` 下的报告与表格，支持按格式筛选与关键词搜索、应用内直接预览（Markdown 渲染 / CSV 与 XLSX 表格预览 / JSON 代码视图）、系统打开/定位目录/删除以及「基于此报告开启新对话」；
    5. **记忆、能力与审计**：跨会话业务记忆与 Webhook 管理、内置工具套件与外部 MCP Server 状态看板（含实时连通探测与启停开关），以及可检索、按结果筛选、展开脱敏参数的执行审计日志查看器。
  - **跨页快捷浮窗保留**：在非 AI Agent 页面保留右下角浮动触发按钮（`AssistantHost.tsx`，监听 `[data-bulk-bar]` 自动上移避让，可在设置页隐藏）与 `Mod+J` 快捷浮窗；浮窗顶部新增「在 AI Agent 页面打开」无缝升级按钮（共享同一 `useAssistant` 状态、流式输出不断链）；进入 AI Agent 页面时自动隐藏浮窗避免双聊冲突。
  - **命令面板**：支持 `Mod+K` 跳转「前往 AI Agent 工作台」（`nav.assistant`）、新建会话及快捷指令。
- **组件与视觉约束**：
  - `@assistant-ui/react` 无头原语 + `@proxyshard/shardx-ui-kit` 外壳 + `Streamdown`（`@streamdown/code` / `@streamdown/mermaid`）+ `.assistant-prose` 语义令牌样式，零原始 HTML 控件、零原生 `title=`，全量接入 `zh` / `en` / `ru` 三语词典；
  - 时间线消息卡片：`ToolCallCard`（含 `browser_screenshot` 内联缩略图与 `ui_intent` 直达按钮）、`ApprovalCard`（批量条目子集勾选、L1 单会话允许与拒绝备注）、`TakeoverCard`（人工接管引导与恢复/取消）；
  - `RichComposer`（工作区上下文开关芯片、`@` 实时跨实体提及、`/` 内置与自定义快捷指令、图片粘贴/拖拽/选图与非视觉模型提醒、基于 Web Audio 16kHz 单声道 WAV 的跨平台语音输入录音条与实时音量波纹）；
  - 设置页「AI 助手」（`AssistantSettingsTab.tsx` + `McpSettingsSection.tsx`）：供应商 CRUD/探测/拉取模型、主/辅模型角色与推理档位、语音输入（STT 供应商/转写模型 ID/语言/自动发送）、两档审批策略、自定义 `/` 指令管理、外部 MCP 服务器挂载与按工具权限覆盖、本地存储统计与历史清理。

---

## 3. 内置工作台工具与 Tauri 命令清单

### 3.1 内置工作台工具分组（`core/assistant/tools.rs`）

- **Workspace 与 Profile**：`list_connections`、`probe_connection`、`list_profiles`、`get_profile`、`create_profile`（支持 `proxyId` / 内联 `proxy` / `tagIds` / `extensionIds` / 启动项）、`update_profile`、`update_profile_note`、`pin_profile`、`set_profile_color`、`start_profile`、`stop_profile`、`move_profiles_to_folder`、`trash_profiles`、`list_trash`、`restore_trash_profile`、`purge_trash_profile`、`inspect_profile_cookies`（仅域名与名称，剥离值）、`import_profile_cookies`（L2）、`clear_profile_local_data`（L2）
- **Folder、标签与模板**：`list_folders`、`create_folder`、`update_folder`、`delete_folder`、`list_tags`、`save_tag`、`delete_tag`、`assign_tags`、`list_profile_templates`、`save_profile_template`、`delete_profile_template`
- **全局代理库与支付连通性**：`list_proxies`、`save_proxy`（支持结构化字段或单行 URL/四段文本、可选换 IP 链接与保存后即测）、`bulk_import_proxies`、`delete_proxy`、`set_proxy_rotation_url`、`proxy_usage`、`test_proxy`、`proxy_test_history`、`change_proxy_ip`、`verify_payment_proxies`、`verify_payment_profile`
- **受管扩展库与书签库（ShardBrowser / CloakBrowser / AliasMode）**：`list_extensions`、`import_extension_from_url`（支持 Chrome Web Store URL / 32 位扩展 ID / 直链 `.crx`/`.zip`）、`import_extension_from_path`、`set_extension_auto_add`、`set_extension_folders`、`check_extension_updates`、`update_extension`、`delete_extension`、`list_bookmarks`、`save_bookmark`、`delete_bookmark`
- **自动化、脚本、插件与 Sales Agent**：`list_automation_projects`、`get_automation_status`、`run_automation_project`、`stop_automation_project`、`list_script_packs`、`list_script_runs`、`run_script_task`、`list_plugins`、`call_plugin`、`sales_agent_list_batches`、`sales_agent_get_batch`、`sales_agent_events`、`sales_agent_control`、`workbench_navigate`
- **浏览器网页直控（Chromium CDP + 独占租约）**：`browser_tabs_list`、`browser_snapshot`、`browser_screenshot`、`browser_extract_text`、`browser_navigate`、`browser_tab_open`、`browser_tab_switch`、`browser_tab_close`、`browser_click`、`browser_hover`、`browser_type`、`browser_select`、`browser_scroll`、`browser_wait`、`browser_press_key`、`browser_evaluate`、`browser_restart_for_cdp`、`browser_request_human_takeover`、`browser_close_lease`
- **P0–P2 通用调研、数据处理、记忆、并行与定时工具**：`web_search`、`web_fetch`、`calculate`、`get_current_time`、`parse_attachment`、`query_table`、`export_artifact`、`plan_steps`、`memory_search`、`memory_save`、`memory_delete`、`spawn_subagents`、`list_webhooks`、`notify_webhook`、`list_schedules`、`save_schedule`、`toggle_schedule`、`delete_schedule`、`run_schedule_now`

### 3.2 Tauri 命令清单

- 供应商、语音与设置：`assistant_provider_list`、`assistant_provider_save`、`assistant_provider_delete`、`assistant_provider_test`、`assistant_provider_models_fetch`、`assistant_audio_transcribe`、`assistant_settings_get`、`assistant_settings_save`、`assistant_storage_stats`、`assistant_history_clear`
- 会话与流式运行：`assistant_session_list`、`assistant_session_create`、`assistant_session_rename`、`assistant_session_pin`、`assistant_session_delete`、`assistant_session_messages_get`、`assistant_session_export_markdown`、`assistant_session_l1_allows_list`、`assistant_session_l1_allows_revoke`、`assistant_session_leases_list`、`assistant_session_lease_release`、`assistant_run_start`、`assistant_run_regenerate`、`assistant_run_cancel`
- 审批、接管、提及、附件、产出物与审计：`assistant_approval_decide`、`assistant_takeover_resume`、`assistant_mention_search`、`assistant_attachment_save`、`assistant_attachment_read`、`assistant_export_open`、`assistant_export_reveal`、`assistant_export_list`、`assistant_export_preview`、`assistant_export_delete`、`assistant_export_attach_to_session`、`assistant_audit_list`
- 业务记忆、Webhook 与定时巡检：`assistant_memory_list`、`assistant_memory_save`、`assistant_memory_delete`、`assistant_webhook_list`、`assistant_webhook_save`、`assistant_webhook_delete`、`assistant_webhook_test`、`assistant_schedule_list`、`assistant_schedule_save`、`assistant_schedule_toggle`、`assistant_schedule_delete`、`assistant_schedule_run_now`、`assistant_schedule_runs_list`
- 外部 MCP：`assistant_mcp_list`、`assistant_mcp_save`、`assistant_mcp_delete`、`assistant_mcp_toggle`、`assistant_mcp_probe`、`assistant_mcp_tools_list`

---

## 4. 验收边界（待 CI 与实机完成）

1. Rust 编译、`cargo test`（含 `lease.rs`、`policy.rs`、`store.rs` 单元测试）与 `cargo clippy -- -D warnings`；
2. `pnpm run runtime:stage` 与 macOS / Windows 桌面安装包构建及打包态 Worker 烟测；
3. 真实 LLM 供应商（含独立 SOCKS5/HTTP 代理与代理故障阻断）、真实 Chromium Profile CDP 网页操控 + 人工接管、跨重启恢复，以及真实本地 `stdio` / 远端 HTTP MCP Server 联调验收。
