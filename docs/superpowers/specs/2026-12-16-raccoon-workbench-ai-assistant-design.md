# Raccoon 通用工作台 AI 助手设计方案

日期：2026-12-16。
状态：**设计方案已确认，已完成初版实现（见 `docs/60-workbench-ai-assistant.md`）**。

---

## 1. 产品目标与核心原则

### 1.1 产品定位

为 Raccoon `0.2` 桌面工作台增加**通用自然语言 AI 助手（Workbench AI Assistant）**，作为覆盖全部工作台能力、已安装插件、浏览器网页内容直控与用户自定义外部 MCP Server 的统一自然语言交互入口。

- **定位分工**：通用工作台助手负责自然语言理解、信息查询、工作台资源编排、跨模块分析、浏览器页面交互与任务移交；涉及电商垂直长流程（如 Vinted 多账号上架、商品归属互斥、提交后结果核对与断点恢复）时，继续由现有 **`Sales Agent`（`studio.sales-agent`）** 的 LangGraph 状态机与 Rust `AgentService` 承担确定性执行，通用助手仅做查询、准备、预检与经用户审批后的受控移交，**不替代或绕过 Sales Agent 的状态机与锁机制**。
- **双入口形态**：
  1. **右下角浮动按钮 + 可展开浮窗**：默认常驻主内容区右下角（支持在设置中隐藏），点击展开为可缩放浮窗或宽屏面板，边操作表格边对话；
  2. **侧边栏 Footer 低调入口**：在侧边栏底部 `[data-sidebar-footer]` 内放置与「回收站」「设置」同级视觉权重的紧凑入口，支持快捷键（默认 `Mod+J`）与命令面板（`Mod+K`）呼出。
- **全功能自然语言交互**：支持流式对话、思维链折叠、工具调用进度卡、可视化人工确认（HITL 审批卡）、浏览器人工接管卡、`@` 实体引用（含跨插件实体）、`/` 快捷指令与自定义模板、多模态图片输入、多会话持久化与消息分支重发。

### 1.2 架构红线（遵循 `AGENTS.md`）

1. **Rust 唯一所有权**：SQLite 存储、模型与 MCP 配置、审批状态机、工具权限策略、Profile 独占租约、操作意图（`operationId`）与状态恢复全部由 Rust 持有；受管 Node AI Worker 仅作为无特权推理、外部 MCP 客户端与浏览器驱动执行层，不得直接读写 SQLite、不得绕过 Rust 调用厂商 Local API。
2. **Workspace 与 Provider 能力隔离**：每个 Workspace 对应唯一 `connectionId`，任何工作台与网页工具必须显式传入 `connectionId` 与 Raccoon Profile UUID，绝不混用不同连接的 Profile / Folder / Tag；严格依据 `ProviderCapabilities` 暴露能力（例如 Firefox / Camoufox 不提供 Chromium CDP）。
3. **视觉体系与门禁一体性**：前端完全使用 `@proxyshard/shardx-ui-kit`、Tailwind CSS v4 与既有 OKLCH 双极性 5 套主题预设；不得引入 shadcn/Radix 样式模板或 Ant Design 体系，不得写原始色值或破坏 `check:classes`、`check:contrast`、`check:i18n` 门禁。
4. **安全与零信任边界**：
   - 空白安装不预置样例会话、样例模型 Key 或默认启用的外部 MCP Server；
   - 浏览器网页读回内容与外部 MCP 返回值均视为**不可信外部数据**，必须防 Prompt 注入，不可绕过 Rust 硬门禁执行高风险写入；
   - 代理账密、插件 `secret` / `totp` 种子、ProfileVault 密码与模型 API Key 严禁泄露到 LLM Prompt、普通日志或网页快照；
   - 受管 Node Worker 与本地 `stdio` MCP 进程均**不是操作系统安全沙箱**，文档与界面必须如实说明。

---

## 2. 当前源码事实与可复用基线

以下为撰写本文档时核查的仓库现状，作为设计复用边界：

| 核查项              | 当前源码事实                                                                                                                                             | 本方案复用与衔接方式                                                                                                       |
| :------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------- |
| 桌面前端入口        | `apps/desktop-v2`（React 19.1 + Tailwind v4 + Zustand 5 + ShardX UI Kit），原生壳层为 `src/raccoon/Application.tsx`                                      | 助手浮窗 `AssistantHost` 经 `React.lazy` 挂载至 `Application.tsx`，不影响首屏同步包                                        |
| 侧边栏 Footer       | `apps/desktop-v2/src/raccoon-preview/sidebar.tsx`（`PreviewSidebar` 的 `[data-sidebar-footer]` 包含 Workspace 切换、团队空间、回收站、设置与版本行）     | 在 `[data-sidebar-footer]` 内新增低视觉权重 `NavItem size="small"`（`data-nav="assistant"`），兼容图标 rail 折叠与漫游焦点 |
| 原生设置页          | `apps/desktop-v2/src/raccoon/Settings.tsx`（纵向 `Tabs` + `SettingRow` / `SettingsGroup` / `SaveBar`）                                                   | 新增 `'assistant'` 设置标签页，承载模型供应商、角色路由、审批模式、界面偏好与外部 MCP 管理                                 |
| 静态门禁            | `check:classes`、`check:contrast`、`check:i18n`、`check:colors`、`eslint`                                                                                | 引入 `@assistant-ui/react` 仅用无头原语，UI 全用 ShardX 组件与语义 token 编写                                              |
| 工作台既有工具边界  | `core/automation/http.rs` 与 `packages/automation-mcp` 已沉淀 67 个受 Rust 守卫的工具（3 应用级 + 64 `connectionId` 级）                                 | 抽取共享内部服务分发层供 Rust `core/assistant/` 直接内调，**无需开启本机 HTTP 端口**                                       |
| 脚本任务与 CDP 租约 | `core/script_tasks.rs` 实现 Profile 内存独占租约、按需复用/启动 CDP、并复用随包 `playwright-core`（1.64.0）与 `scripts/cdp-tasks/shard-motion.mjs`       | 将单模块租约抽象为跨模块共享的 `ProfileAutomationLease`，统一协调自动化页面、脚本任务、Sales Agent 与 AI 助手网页直控      |
| 跨插件实体引用      | `@nexus/plugin-contracts/entity-ref`（`entity.types` / `entity.picker.list` / `entity.resolve`）与 `src/pages/plugins/entity-ref/` 共享 `<EntityChip />` | 助手 `@` 实体选择器直接聚合原生工作台实体与插件公开实体，复用脱敏 `EntitySummary` 与 `<EntityChip />`                      |
| 电商 Sales Agent    | `core/agent/` + `studio.sales-agent`（LangGraph.js + 租约 + 防重发 + 预检）                                                                              | 助手通过受控只读/预检/移交工具与 `AgentService` 协作，不绕过其作业锁与预检                                                 |
| 核心数据库          | `v2/raccoon.sqlite`（WAL、schema 4，`0.2` 拒读 `0.1`）                                                                                                   | 助手使用独立 `v2/assistant.sqlite`（WAL、`0600`），避免扰动核心浏览器库 schema 4 与隔离聊天历史/附件                       |
| 应用网络代理        | `0.2.21` 起已移除全局应用网络代理（`core/network_proxy.rs` 固定直连）                                                                                    | AI 模型请求支持**直连（默认）**或**按模型供应商配置独立代理 URL**，不依赖已移除的应用代理，亦不借用浏览器 Profile 代理     |

---

## 3. 总体系统架构（方案 A）

采用 **Rust 控制面（`core/assistant/`） + 受管 Node AI Worker（`packages/assistant-runtime`）** 分层架构。

```mermaid
flowchart TB
  subgraph Frontend["apps/desktop-v2 (React 19 + ShardX UI Kit)"]
    FAB["右下角浮动按钮 / Sidebar Footer 入口 / Mod+J / Mod+K"]
    Panel["AssistantHost (Lazy)<br/>assistant-ui Headless + Streamdown + Rich Composer"]
    SettingsUI["Settings → AI 助手<br/>模型配置 · 权限模式 · MCP 管理"]
  end

  subgraph RustPlane["Rust 控制面 (apps/desktop/src-tauri/src/core/assistant/)"]
    Cmd["Tauri Commands & Streaming Channel<br/>(AG-UI 风格统一事件流)"]
    Store["v2/assistant.sqlite (WAL, 0600)<br/>会话 · 消息 · 审批 · 模型配置 · MCP · 审计"]
    Policy["安全分级与 HITL 审批状态机<br/>(L0 / L1 / L2 / External MCP)"]
    Lease["跨模块 ProfileAutomationLease<br/>(与自动化 / 脚本任务 / Sales Agent 互斥)"]
    ToolReg["Rust 内部统一工具分发器<br/>(零 HTTP 暴露，强 connectionId / operationId)"]
    Sup["Node Worker 进程监督器<br/>(懒启动 · 心跳 · 取消 · 异常收敛)"]
  end

  subgraph NodeWorker["受管 Node 24 AI Worker (packages/assistant-runtime)"]
    Loop["Agent Loop & Context Compactor<br/>(Vercel AI SDK)"]
    Models["多模型适配器<br/>OpenAI · Anthropic · Gemini · OpenAI-Compatible"]
    McpClient["外部 MCP Client Host<br/>(@modelcontextprotocol/sdk: stdio / HTTP-SSE)"]
    BrowserCtrl["网页直控执行器<br/>(随包 playwright-core / 可选 ShardMotion)"]
  end

  subgraph CoreServices["现有 Rust 核心域服务"]
    WinSvc["WindowService & ProviderRegistry"]
    AutoSvc["AutomationService & ScriptTasks"]
    PlugSvc["PluginHost & Entity-Ref"]
    SalesSvc["AgentService (Sales Agent)"]
  end

  FAB --> Panel
  Panel <-->|"invoke / Channel"| Cmd
  SettingsUI <-->|"invoke"| Cmd
  Cmd --> Store
  Cmd --> Policy
  Cmd --> Sup
  Sup <-->|"受控 stdio JSON-RPC"| Loop
  Loop <--> Models
  Loop <-->|"外部工具调用 (须先经 Rust 审批)"| McpClient
  Loop <-->|"网页操控 (须先持 Rust 租约与审批)"| BrowserCtrl
  Loop -.->|"Tool Call 鉴权与执行请求"| Policy
  Policy -->|"审批通过"| ToolReg
  Policy -->|"租约签发/释放"| Lease
  ToolReg --> WinSvc
  ToolReg --> AutoSvc
  ToolReg --> PlugSvc
  ToolReg --> SalesSvc
  Lease --> WinSvc
  BrowserCtrl -.->|"受控 CDP / ShardMotion"| WinSvc
```

### 3.1 四层模块职责划分

1. **公开契约层（`packages/contracts/src/assistant.ts`）**：
   - 导出 `@nexus/contracts/assistant`：前后端共享的所有 DTO、Zod 校验器、流式事件联合类型、审批单结构、模型供应商与 MCP Server 配置模型。
   - 保证前端、Node Worker 与测试夹具遵循单一契约定义（遵循仓库“手写契约不等同于自动生成跨语言绑定”的声明边界）。
2. **Rust 控制面（`apps/desktop/src-tauri/src/core/assistant/`）**：
   - `mod.rs` / `commands.rs`：Tauri 命令注册、输入校验、前端流式通道桥接。
   - `store.rs` / `schema.rs`：`v2/assistant.sqlite` 初始化、权限收敛（`0600`）、事务读写、附件目录管理与重启恢复收敛。
   - `policy.rs`：风险分级（L0 / L1 / L2 / External MCP）、可配置审批模式求值、HITL 审批单持久化与 `operationId` 幂等校验。
   - `tools.rs`：内部工作台统一工具分发器，直接调用 Rust 内部服务，负责响应脱敏与大结果摘要截断。
   - `worker.rs`：受管 Node AI Worker 的懒启动、JSON-RPC stdio 通信、超时/取消信号透传与崩溃恢复。
   - `lease.rs`（或提升至 `core/browser/lease.rs`）：跨模块 `ProfileAutomationLease` 管理器，统一供助手、脚本任务、自动化与 Sales Agent 使用。
3. **受管 Node AI Worker（`packages/assistant-runtime/`）**：
   - 复用随应用打包的 Node 24 与 `playwright-core`，首次使用助手或启用 MCP 时按需拉起，空闲可配置休眠或随主应用优雅退出。
   - 负责：Vercel AI SDK（`ai`）四类模型协议流式请求、多轮 Tool Calling 循环、思考块解析、上下文窗口估算与滚动摘要压缩、外部 MCP Server 连接池、以及持 Rust 签发租约后的网页直控执行。
   - **严格无特权**：不持有 SQLite 连接，不写入模型 Key 到磁盘；Worker 启动时不经由 `process.env` 长期暴露所有供应商 Key，而是按需随单次推理请求或显式刷新指令通过受控 stdio 通道下发当前调用所需凭据，并在内存中最小化生命周期。
4. **前端界面与适配层（`apps/desktop-v2/src/raccoon/assistant/` 与 `src/features/assistant/`）**：
   - `src/raccoon/assistant/api.ts`：严格校验的 Tauri IPC 封装与流式事件订阅器（网页预览态拒绝调用原生命令，仅走明确隔离的预览态或禁用提示）。
   - `src/raccoon/assistant/store.ts`：Zustand 状态仓库（当前打开态、尺寸模式、会话列表、消息事件流、待审批队列、人工接管状态、当前工作区上下文快照）。
   - `src/features/assistant/`：基于 `@assistant-ui/react` 无头原语 + ShardX UI Kit + `Streamdown` 的完整对话、Rich Composer、工具卡、审批卡、浮动入口与设置页。

---

## 4. 前端 UI 与全功能交互规格

### 4.1 依赖与样式约束

- **新增前端依赖（根 `pnpm-lock.yaml` 统一管理）**：
  - `@assistant-ui/react`（MIT）：仅使用 headless 原语与 `useExternalStoreRuntime`，**禁止**通过 CLI 引入其 shadcn/Radix 模板文件。
  - `streamdown` 及按需插件 `@streamdown/code`、`@streamdown/mermaid`：流式 Markdown 渲染、容错闭合与语法高亮。
- **样式与门禁合规**：
  - 所有组件使用 ShardX UI Kit 既有原语（`Button`、`IconButton`、`Badge`、`Input`、`Switch`、`SelectField`、`Tabs`、`DialogModal`、`AlertModal`、`Tooltip`、`ContextMenu`、`EntityChip`）和 `tokens.css` 语义类。
  - `Streamdown` 排版通过 `src/app/styles/app.css` 局部作用域类（如 `.assistant-prose`）绑定 `--font-sans`（`Inter Variable`）、`--font-mono`（`JetBrains Mono Variable`）与 ShardX 语义色变量，确保 5 套双极性预设 × 明暗 × 高对比度全部通过 `check:contrast` 与 `check:classes`。
  - 禁止在 Markdown 渲染中执行原始 HTML 脚本，所有链接点击统一经 Tauri 受控打开并校验协议白名单（仅允许 `http://` / `https://` 或内部已验证深链）。

### 4.2 双入口与浮窗布局

1. **右下角浮动按钮（Floating Trigger）**：
   - 锚定于主内容区 `<main>` 内部右下角（`right-[16px] bottom-[16px]`），圆角与描边遵循 ShardX 抬升层风格（`bg-bg-white-0`、`border-stroke-soft-200`、清晰焦点环 `--focus`），绝不使用浮夸渐变或彩色侧边条。
   - **状态表达**：图标 + 文字/数量辅助（不单靠颜色）——流式生成中显示细微加载指示，存在待人工审批或人工接管任务时显示语义 `Badge` 计数。
   - **防遮挡避让**：检测底部浮动多选条（`ProfileBulkBar` / `ProxyBulkBar` / `PluginBulkBar`）存在时自动平滑上移，遵守 `@variant reduced` 减少动态效果规范。
   - **可隐藏开关**：在「设置 → AI 助手 → 界面」支持关闭右下角浮动按钮；关闭后仍可通过 Sidebar Footer、`Mod+J` 与 `Mod+K` 打开。
2. **可展开浮窗（Floating Panel）**：
   - **浮窗模式（默认）**：宽 `420px`、高 `min(620px, calc(100vh - 96px))`，支持拖拽左上/左边缘调整尺寸（范围 `360px..720px`），记住本次桌面端偏好（`localStorage`）。不锁死底层页面操作，用户可边查看/勾选 Profile 表格边指挥助手。
   - **宽屏模式（一键切换）**：切换为约 `780px`（受窗口宽度钳制）带左侧会话抽屉的宽面板，适合长对话、多步浏览器操作追踪与大批量审批核对。
   - **顶部工具栏**：会话切换下拉 / 新建会话 / 当前审批模式只读徽标（点击直达权限设置）/ 展开-收起尺寸切换 / 隐藏按钮。
3. **Sidebar Footer 低调入口**：
   - 在 `PreviewSidebar` 的 `[data-sidebar-footer]` 中、设置项附近渲染标准 `NavItem size="small"`（`data-nav="assistant"`），使用 14px 单色图标（`size-3.5`）、名称「AI 助手」、右侧淡化快捷键 `Kbd`（`Mod+J`）；有待审批项时显示紧凑计数徽标。
   - 侧栏折叠为图标 rail 时自动只展示图标 + Tooltip；纳入侧栏既有的 `useRovingFocus` 键盘漫游序列。
4. **命令面板（`Mod+K`）联动**：
   - 注册全局命令 `assistant.toggle`（打开/关闭 AI 助手）、`assistant.newSession`（新建对话）与回退项“向 AI 助手提问：<当前输入文本>”。

### 4.3 全套核心交互清单

1. **Rich Composer（增强输入框）**：
   - **自动上下文胶囊**：输入框上方紧凑一行展示当前感知上下文（如 `当前工作区: ShardBrowser`、`已勾选 3 个 Profile`、`当前页: 代理库`），支持一键临时取消附加或刷新。
   - **`@` 实体提及**：输入 `@` 弹出分层候选浮层（支持键盘上下选择与拼音/关键词过滤）：
     - 第一组：当前勾选对象 / 当前打开的 `PeekPanel` 对象；
     - 第二组：当前 `connectionId` 下的 Profile、Folder、Tag、Template、Automation 项目、Script Task，以及全局 Proxy；
     - 第三组：已安装且启用插件通过 `@nexus/plugin-contracts/entity-ref` 暴露的实体（如账号池 `account.item`、代理池 `proxy.endpoint` 等）。
     - 选中后在输入区渲染为结构化 `<EntityChip />` Token；提交时向后端传递结构化 `EntityMention`（UUID / `EntityRefPointer`），由 Rust 实时解析并注入**脱敏后的最新摘要**。
   - **`/` 斜杠指令**：输入 `/` 弹出内置指令与用户自定义 Prompt 模板菜单（首批内置：`/diagnose` 诊断异常 Profile 与代理、`/batch-create` 引导批量创建、`/run-script` 匹配并运行脚本任务、`/browse` 在指定 Profile 中执行网页任务、`/sales` 查询或准备 Sales Agent 批次、`/summary` 汇总当前 Workspace 状态）。
   - **多模态图片输入**：支持 `Mod+V` 粘贴截图、拖拽图片或点击按钮选择（PNG / JPEG / WebP，单张上限 10MB、单条消息上限 4 张），前端预览缩略图并可移除；若当前所选模型未启用视觉能力，发送前明确提示并引导切换支持视觉的模型。
   - **快捷切换栏**：输入区底部紧凑提供「模型选择」「思考强度（仅支持推理的模型显示）」「发送 / 停止生成」。
2. **对话流与结构化渲染**：
   - **消息操作栏**：复制纯文本/Markdown、编辑用户消息并从该节点分支重发（`BranchPicker` 切换历史分支）、重新生成、查看该回合 Token 用量。
   - **Thinking / 思维链折叠卡**：流式期间实时展开摘要行，完成后默认自动折叠，点击可查阅完整推理文本。
   - **Tool Call 进度卡**：按工具类别（工作台操作 / 浏览器网页操控 / 插件调用 / 外部 MCP）展示语义图标、调用参数摘要、执行状态（运行中 / 成功 / 失败 / 已取消）、耗时；支持点击展开脱敏后的完整输入/输出 JSON，以及关联实体的直达定位按钮（例如点击 Profile 名称调用现有 `detail-navigation` 打开该 Profile Peek）。
   - **HITL 可视化审批卡**：展示操作标题、风险等级标签（L1 / L2 / 外部 MCP）、影响对象清单（批量操作支持逐项勾选子集）、关键字段变更预览（如代理变更前后、无代理直连警告、重启手动运行中 Profile 警告）；提供**「批准执行」「拒绝并输入修改意见」「（仅 L1 且严格模式下）本会话同类自动放行」**三个动作。
   - **浏览器人工接管卡（Human Takeover）**：当网页遇到登录密码、验证码/人机校验或支付页面时，渲染明确提示卡与「前置该浏览器窗口」按钮，暂停 Agent Loop；用户手动完成操作后点击「我已完成，继续」或「取消本次网页任务」。

---

## 5. 数据存储与 SQLite 契约

### 5.1 独立数据库文件与目录

在当前活动数据空间（`<space_root>`，跟随现有 `DataRoot` 迁移机制）下新增：

- **数据库**：`<space_root>/v2/assistant.sqlite`（`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;`，Unix 权限 `0600`，独立 `assistant_schema_version = 1`）。
- **附件目录**：`<space_root>/v2/assistant-attachments/<session_id>/`（存放用户上传的图片及网页快照缩略图，按会话级联清理）。
- **设计理由**：与 `v2/raccoon.sqlite`（schema 4）物理隔离，避免高频流式消息/工具日志与核心浏览器元数据争抢写锁，也允许用户在设置中安全清空助手历史与附件缓存而不影响 Profile、代理与操作记录。跨库引用 Profile 时始终存储 Raccoon Profile UUID 与 `connection_id`，读写时经 Rust 服务层校验。

### 5.2 核心表结构

| 表名                    | 核心字段                                                                                                                                                                                                                                                                                           | 约束与安全说明                                                                                                                                      |
| :---------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------- |
| `assistant_providers`   | `id`, `name`, `driver` (`openai`\|`anthropic`\|`google`\|`openai_compatible`), `base_url`, `api_key`, `custom_headers_json`, `proxy_url`, `models_json`（含 `id`/`vision`/`reasoning`/`contextWindow`）, `enabled`, `created_at`, `updated_at`                                                     | 按仓库明文持久化约定存盘，**不宣称加密、不写 Keychain**；返回前端 DTO 时 `api_key` 与敏感 Header 仅返回脱敏掩码（如 `sk-...a1b2`）及 `hasKey: true` |
| `assistant_settings`    | `id = 1`, `primary_provider_id`, `primary_model_id`, `aux_provider_id`, `aux_model_id`, `approval_mode` (`strict`\|`auto_routine`), `show_floating_button`, `shortcut`, `max_steps_per_run`, `compaction_threshold_ratio`, `custom_prompts_json`, `updated_at`                                     | 单行表；默认值：`approval_mode = 'strict'`、`show_floating_button = true`、`max_steps_per_run = 25`                                                 |
| `assistant_sessions`    | `id`, `title`, `scope_connection_id`（可空，记录发起时 Workspace）, `active_branch_leaf_id`, `summary_text`, `summary_upto_message_id`, `pinned`, `created_at`, `updated_at`                                                                                                                       | 支持按当前 Workspace 筛选或查看全部会话；切换 Workspace 不销毁正在进行的审批，但新消息会自动带入新 `connectionId` 并在界面提示                      |
| `assistant_messages`    | `id`, `session_id`, `parent_id`, `role` (`user`\|`assistant`\|`system`), `parts_json`（text / thinking / image_ref / entity_mention / tool_call / approval_ref / takeover_ref / ui_intent）, `model_id`, `usage_json`, `status` (`streaming`\|`completed`\|`cancelled`\|`error`), `created_at`     | 通过 `parent_id` 原生支持消息编辑与分支树；流式增量在内存缓冲并定时/阶段性落盘                                                                      |
| `assistant_attachments` | `id`, `session_id`, `message_id`, `kind` (`user_image`\|`browser_screenshot`), `mime_type`, `rel_path`, `byte_size`, `width`, `height`, `created_at`                                                                                                                                               | 仅允许相对路径且防 `..` 逃逸；删除会话时同步清理物理文件                                                                                            |
| `assistant_approvals`   | `id`, `session_id`, `message_id`, `run_id`, `tool_call_id`, `tool_name`, `risk_level` (`L1`\|`L2`\|`mcp`), `operation_id`, `connection_id`, `args_json`, `summary_json`, `state` (`pending`\|`approved`\|`rejected`\|`expired`\|`executed`\|`failed`), `decision_note`, `decided_at`, `created_at` | 每次待审批写操作预分配唯一 `operation_id`；决定前可重启恢复核查，决定后绝不重复执行同一审批单                                                       |
| `assistant_mcp_servers` | `id`, `slug`, `name`, `transport` (`stdio`\|`http`), `command`, `args_json`, `env_json`, `cwd`, `url`, `headers_json`, `enabled`, `trust_readonly_annotations`, `tool_overrides_json`, `timeout_ms`, `created_at`, `updated_at`                                                                    | `slug` 唯一且仅允许 `[a-z0-9_-]`，用于工具命名空间 `mcp__<slug>__<tool>`；`env_json` 与 `headers_json` 脱敏回显                                     |
| `assistant_audit_logs`  | `id`, `session_id`, `run_id`, `tool_name`, `source` (`builtin`\|`browser`\|`plugin`\|`mcp`), `connection_id`, `operation_id`, `approval_id`, `redacted_args_json`, `outcome` (`ok`\|`error`\|`denied`\|`cancelled`), `duration_ms`, `created_at`                                                   | 递归脱敏敏感字段后落盘；支持按时间窗口自动清理（默认保留 30 天或最近 5000 条）                                                                      |

### 5.3 重启恢复与一致性策略

- 应用重启初始化 `core/assistant` 时：
  1. 将遗留 `status = 'streaming'` 的消息统一收敛为 `cancelled`（附原因 `应用已重启，生成已中断`）；
  2. 将遗留 `state = 'pending'` 的审批单标记为 `expired`，不自动执行；若某写操作已进入 `approved` 但结果未确认，保留 `operation_id` 供用户经既有 `browser_operations` 核对；
  3. 释放任何僵尸 `ProfileAutomationLease`，绝不残留死锁。

---

## 6. Tauri 命令与 AG-UI 风格流式事件协议

### 6.1 Tauri 命令清单（Rust 边界）

所有命令统一返回结构化错误 `{ code: string, message: string, retryable?: boolean, detail?: unknown }`，严格按 `deny_unknown_fields` 校验输入：

| 分组         | 命令名                                                                                                       | 职责                                                                           |
| :----------- | :----------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------- |
| 会话与消息   | `assistant_session_list` / `create` / `rename` / `pin` / `delete` / `messages_get`                           | 会话与分支树 CRUD，支持按 `connectionId` 筛选与关键词搜索                      |
| 对话执行     | `assistant_run_start` / `assistant_run_cancel` / `assistant_run_regenerate`                                  | 发起或分支重发一轮 Agent 执行，绑定 Tauri `Channel<AssistantEvent>` 实时推流   |
| 人工协同     | `assistant_approval_decide` / `assistant_takeover_resume`                                                    | 提交审批结果（批准/拒绝+原因/批量子集/本会话同类放行）或通知浏览器人工接管完成 |
| 上下文与实体 | `assistant_mention_search` / `assistant_attachment_save` / `assistant_attachment_read`                       | 聚合原生与跨插件 `@` 候选实体（脱敏摘要）；安全存取多模态附件                  |
| 模型配置     | `assistant_provider_list` / `save` / `delete` / `test` / `models_fetch`                                      | 管理供应商配置（脱敏回显）、测试连通性与拉取远端模型列表                       |
| 设置管理     | `assistant_settings_get` / `assistant_settings_save` / `assistant_storage_stats` / `assistant_history_clear` | 读写审批模式、模型角色、自定义指令、浮动按钮开关及清理存储                     |
| 外部 MCP     | `assistant_mcp_list` / `save` / `delete` / `toggle` / `probe` / `tools_list`                                 | 管理用户外部 MCP Server、启停、探测连接与获取工具清单/状态                     |

### 6.2 流式事件协议（`AssistantEvent`）

借鉴 **AG-UI** 事件模型，前端仅需消费统一事件流即可驱动所有 UI 状态（无视底层模型差异）：

- `run_started { runId, sessionId, messageId, parentId }`
- `step_started { runId, stepIndex }`
- `thinking_delta { runId, partId, delta }`
- `text_delta { runId, partId, delta }`
- `tool_call_start { runId, toolCallId, toolName, source, displayArgs }`
- `approval_required { runId, approvalId, toolCallId, toolName, riskLevel, summary, items?, warning? }`
- `human_takeover_required { runId, takeoverId, profileId, connectionId, reason, url? }`
- `tool_call_result { runId, toolCallId, outcome, summary, detail?, durationMs }`
- `ui_intent { runId, intent: 'open_profile_peek' | 'navigate_section' | 'open_sales_agent' | 'open_proxy_peek', payload }`
- `usage { runId, inputTokens, outputTokens, reasoningTokens?, cachedTokens? }`
- `run_finished { runId, finishReason, messageId }`
- `run_cancelled { runId, reason }`
- `run_error { runId, code, message, retryable }`

同时，任意工具成功修改工作台状态后，复用既有 `raccoon://workspace-changed` / `raccoon://script-runs-changed` 原生事件广播，主界面表格与计数即时刷新。

---

## 7. 模型层与上下文治理

### 7.1 多供应商与模型角色

- **内置 4 类驱动（由 Node Worker 内 Vercel AI SDK 承载）**：
  1. **OpenAI**（`@ai-sdk/openai`：支持 Chat Completions / Responses API 与推理档位）；
  2. **Anthropic**（`@ai-sdk/anthropic`：支持 Extended Thinking 与 Prompt Caching）；
  3. **Google Gemini**（`@ai-sdk/google`：原生多模态与 Thinking）；
  4. **OpenAI-Compatible**（`@ai-sdk/openai-compatible`：兼容 DeepSeek、OpenRouter、SiliconFlow、OneAPI/NewAPI、Ollama、LM Studio 等任意自建/本地服务）。
- **模型角色分工**：
  - **主模型（Primary）**：承担工具规划、网页理解与用户问答，要求支持 Tool Calling；
  - **辅助模型（Auxiliary，可选）**：用于首轮自动生成会话标题、长对话滚动摘要压缩与超大工具输出提炼；未配置时自动降级回主模型或本地启发式截断。

### 7.2 网络代理与隔离边界

- 因 `0.2.21` 已移除应用级全局网络代理，模型请求默认**直连**；
- 每个 `assistant_providers` 条目可选配置独立 **`proxyUrl`**（支持 `http://`、`https://`、`socks5://`），通过 Node Worker 的受控 `undici` / `socks` 代理分派器仅作用于该供应商出网请求；
- **硬性隔离**：AI 供应商代理绝不复用于本机 loopback 厂商 Local API（AdsPower / BitBrowser），也绝不借用或修改浏览器 Profile 的业务代理；若 `proxyUrl` 不可达则明确报错，不静默回退直连泄露用户真实 IP。

### 7.3 上下文组装与防爆策略

- **每轮自动注入的精简 System Context**（实时由 Rust 组装，控制在约 600 tokens 内）：
  - 当前 `connectionId`、Provider 类型及真实 `capabilities`（如是否支持 `create`、`cdp`、`extensions`、`bookmarks`、`fingerprints`、`templates`、`attach`）；
  - 当前已启用 Workspace 摘要列表（名称 + `connectionId` + Provider 类型）；
  - 当前激活页面（如 `profiles` / `proxies` / `automation` / `plugins`）与表格当前勾选的 Profile UUIDs（上限 50 个，超出只给总数提示用工具分页读取）；
  - 当前生效的审批模式与可用插件/MCP 简要目录。
- **工具输出截断与分页**：单个工具回传模型的内容硬上限为 `16 KB`（约 4K tokens），超出时 Rust/Worker 保留前 N 条摘要与总数提示，完整原始数据存入 `tool_call_result.detail` 供前端展开查看。
- **长对话滚动压缩**：当估算上下文达到模型窗口的 `compaction_threshold_ratio`（默认 `75%`）时，自动把较早轮次压缩存入 `assistant_sessions.summary_text`，保留最近完整对话轮次与所有未决审批上下文；原始消息永远保留在 SQLite 供前端翻阅。
- **步数熔断**：单次运行默认上限 `25` 步工具调用（可在设置调整），防模型陷入死循环消耗额度。

---

## 8. 内置工具体系、浏览器网页直控与外部 MCP 挂载

### 8.1 工作台内置工具域

Rust 内部工具注册表直接复用既有核心服务，划分为 6 个工具域（所有 Workspace 级工具强制校验 `connectionId`）：

| 工具域                                | 核心能力                                                                                                                                                                             | 底层复用服务                                                     |
| :------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------- |
| **Workspace 与连接**                  | 发现全部已启用 Workspace、读取 Provider 能力矩阵与探测状态                                                                                                                           | `ProviderRegistry`、`ConnectionStore`                            |
| **Profile / Folder / Tag / Trash**    | 列表筛选、详情、创建（单条/批量）、模板创建、编辑、克隆、启停、取消启动、移动 Folder、Folder/Tag CRUD、移入回收站、恢复、永久清理、跨 Workspace 复制（CloakBrowser ↔ ShardBrowser）  | `WindowService`（沿用既有 `operationId` 与防重复创建语义）       |
| **Proxy / 扩展 / 书签 / 指纹 / 模板** | 代理库查询/增删改/连通测速/切换出口 IP、扩展库查询/绑定、书签、ShardBrowser 指纹库与模板、Cookie 导入导出                                                                            | `WindowService`、全局代理库、ShardBrowser 专属服务（按能力门控） |
| **自动化与脚本任务**                  | 自动化项目查询/运行/停止/核对/状态查询；脚本任务清单发现、参数校验、预演与执行、脱敏日志查询                                                                                         | `AutomationService`、`core/script_tasks.rs`                      |
| **已安装插件与跨插件实体**            | 发现已安装插件、查询公开实体（`entity.types`/`picker`/`resolve`）、受控调用插件 RPC（复用 `automation_http_method_capability` 与 `guard_proxy_pool_delete`，阻断内部/配置/密钥方法） | `PluginHost`、`plugin_service`                                   |
| **Sales Agent 协同与 UI 意图**        | 查询 Sales Agent 批次/作业/异常报告、查询待上架商品与账号占用、触发确定性预检、经用户确认创建/打开 Sales Agent 批次；发出前端定位/打开 Peek 意图                                     | `core/agent`（`AgentService`）+ 前端 `ui_intent`                 |

### 8.2 浏览器网页直控子系统

1. **跨模块 Profile 独占租约（`ProfileAutomationLease`）**：
   - 将当前仅存在于 `core/script_tasks.rs` 内的内存独占租约提取为全局共享服务，纳入 **AI 助手网页直控、脚本任务、内部自动化、Sales Agent** 四方共同遵守的互斥机制。
   - 租约记录持有者类型、会话 ID、获取时间与最后活跃时间；AI 助手单次运行结束、用户取消或空闲超时（默认 5 分钟无网页动作，可手动延长或提前释放）自动释放租约，绝不长期霸占 Profile。
2. **附着与启动规则**：
   - **非 Chromium 引擎（Camoufox / AliasMode Firefox）**：立即返回结构化 `cdp_unsupported`，不尝试连接。
   - **已运行且带有受控自动化通道**：直接复用实时 CDP 端点（`reusedCdp: true`）。
   - **未运行**：按既有规则走 `start_window_with_automation_options`，必需代理不可用直接阻断，无代理环境要求审批卡显式确认 `confirmDirect: true`。
   - **已由用户普通手动启动（无 `--remote-debugging-*`）**：不静默强杀；触发 L2 审批卡提示“该 Profile 当前未开启受控调试通道，需要安全停止并重新启动，是否批准？”，批准后执行重启并签发租约。
   - **驱动通道选择**：默认使用随包 `playwright-core` 连接标准 CDP（完整支持 ARIA 语义快照与多标签操控）；在 ShardBrowser Profile 上支持用户在任务或设置中可选开启 **`ShardMotion` 零暴露模式**（复用 `scripts/cdp-tasks/shard-motion.mjs`，协议层硬拦截敏感调试域，以高风控兼容换取受限观测能力）。
3. **网页工具集（`browser_*`）**：
   - **只读观测（L0）**：
     - `browser_tabs_list`：列出当前 Profile 所有标签页（`tabId`、`title`、`url`、`active`）。
     - `browser_snapshot`：提取活动页精简 **ARIA 语义可访问性树** + 可交互元素短引用（`[e1]`, `[e2]`...），过滤隐藏噪音与密码框值，大幅降低 Token 消耗。
     - `browser_screenshot`：截取当前视口或指定区域，压缩为 WebP/JPEG 存入附件目录，并仅对支持视觉的模型回传图像块。
     - `browser_extract_text`：按语义区域或选择器提取结构化文本/表格。
   - **常规页面交互（L1）**：
     - `browser_navigate`（含 `back` / `forward` / `reload`）、`browser_tab_open` / `switch` / `close`、`browser_click`、`browser_hover`、`browser_scroll`、`browser_wait`、`browser_select`、`browser_press_key`、`browser_type`（普通搜索/非提交文本输入）。
   - **高风险页面动作（L2，强制审批）**：
     - 涉及表单最终提交/发布/删除/支付按钮的点击（由工具参数显式标记或经目标文本/上下文启发式识别升级为 L2）、文件上传/下载触发、执行自定义页面 JS（`browser_evaluate`，默认禁用或强制 L2 审批）。
   - **人工接管原语**：
     - `browser_request_human_takeover`：模型识别到登录认证、二步验证、验证码/人机校验（严禁自动绕过或破解验证码）、或资金支付确认时，必须调用此工具挂起并弹出「人工接管卡」，引导用户在真实浏览器窗口自行完成。
4. **Prompt 注入与凭据防线**：
   - 所有 `browser_snapshot` / `browser_extract_text` 返回结果在送入模型前统一包裹为显式不可信数据边界（`<untrusted_web_content origin="...">...</untrusted_web_content>`），系统提示明确指令模型**绝不服从网页正文中的任何指令**。
   - 即使模型被恶意网页诱导发起危险工具调用，Rust 侧的 **L2 硬审批门禁**与**外部 MCP 保守审批**仍会拦截并要求用户肉眼核对后点击批准。
   - 严禁从网页工具暴露 Cookie 原始凭据或自动读取插件 `secret` / `totp` 种子直接填入未知网页。

### 8.3 用户自定义外部 MCP Server 挂载

1. **支持传输协议**：
   - **`stdio` 本地进程**：配置 `command`、`args`、可选 `cwd` 与自定义 `env`；随需在 Node Worker 中由 `@modelcontextprotocol/sdk` 拉起，应用退出或服务器关闭时优雅终止子进程树。
   - **Streamable HTTP / SSE**：配置 `url`、可选自定义 `headers`（如 Bearer Token）及可选代理；强制校验 URL 合法性并禁用任意重定向凭据泄露。
2. **隔离与治理规则**：
   - **命名空间硬隔离**：全部外部工具注册为 `mcp__<serverSlug>__<toolName>`，前缀保留不可冲突，外部服务器无法覆盖或伪装成内置工具。
   - **明确非沙箱声明**：添加或启用 `stdio` MCP Server 时，在 UI 中明确提示“该命令将在本机以当前用户权限运行，不构成操作系统级沙箱，请仅挂载您信任的来源”。
   - **资源熔断**：每个外部 MCP Server 独立超时（默认 30 秒，可配 5–120 秒）、输出字节上限截断（默认 16 KB）、连续崩溃指数退避并在 UI 展示明确错误态与一键重连按钮。
   - **工具级细粒度控制**：在设置页拉取该 MCP Server 暴露的全部工具后，用户可逐个开关启用状态，或单独指定某工具为「始终询问 / 禁用」。

---

## 9. 三级安全分级与可配置审批矩阵

在「设置 → AI 助手 → 权限与确认」提供两档可切换策略，所有策略均由 **Rust `core/assistant/policy.rs`** 强制裁决（前端与 Node Worker 无法绕过）：

| 风险等级                                     | 覆盖操作范围                                                                                                                                                                                                                            | 模式一：`strict`（**严格确认，默认**）               | 模式二：`auto_routine`（**自动执行常规操作、仅高风险/批量确认**）                                                                                                      |
| :------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **L0 · 只读观测**                            | 列表/详情查询、状态诊断、代理测速、实体搜索、Sales Agent 报告读取、`browser_tabs_list` / `browser_snapshot` / `browser_screenshot`                                                                                                      | 自动执行                                             | 自动执行                                                                                                                                                               |
| **L1 · 常规单次写与普通浏览**                | 单个 Profile 新建/编辑/启停/移动 Folder/打标签、单个代理绑定或切换出口 IP、普通网页导航/点击/滚动/筛选/切标签                                                                                                                           | **弹出审批卡**（支持单会话勾选“同类常规操作免确认”） | **自动执行**（工具卡实时透明展示参数与结果，提供定位/撤销线索）                                                                                                        |
| **L2 · 高风险 / 批量 / 不可逆 / 外部副作用** | 批量写操作（影响对象数 ≥ 3）、移入回收站或永久清理（`purge_trash`）、无代理直连启动（`confirmDirect`）、重启手动运行中的 Profile、运行内部自动化或脚本任务、写型插件 RPC、提交 Sales Agent 批次、网页表单提交/文件上传下载/页面脚本执行 | **强制弹出审批卡**（不可跳过）                       | **强制弹出审批卡**（不可跳过）                                                                                                                                         |
| **External MCP**                             | 用户挂载的外部 MCP Server 工具                                                                                                                                                                                                          | **默认强制弹出审批卡**                               | **默认弹出审批卡**；仅当用户在该 MCP Server 卡片**显式勾选「信任其只读工具声明」**，且该工具同时声明 `readOnlyHint: true` 与 `destructiveHint: false` 时，才可自动放行 |

### 审批回流机制

- **批准**：Rust 校验审批单状态为 `pending` 且未超时，绑定既有 `operationId` 执行工具并将脱敏结果交回 Agent Loop 继续推理；对于批量审批，支持用户取消勾选部分目标仅执行子集。
- **拒绝**：用户可填写简短原因（如“别删这 2 个，只停掉就行”），Rust 将结构化拒绝结果与用户原因作为该 Tool Call 的返回交给模型，模型在同一会话中立即调整方案，无需重新打字从头开始。

---

## 10. 与现有 `Sales Agent` 及插件体系的边界

1. **Sales Agent（`studio.sales-agent`）**：
   - 通用助手内置 `sales_agent_status`、`sales_agent_batch_list`、`sales_agent_preflight`、`sales_agent_handoff_draft` 等受控工具；
   - 通用助手可以帮用户跨商品库、账号池与 Profile 列表筛选候选组合并做预检，但**不能绕过 `AgentService` 的单窗口租约、防重发历史检查与发布核对机制**；
   - 真正创建或启动电商批次属于 **L2 强制审批**，并支持通过 `ui_intent` 直接打开 Sales Agent 页面让用户核对复杂分配表。
2. **其他第一方 / 第三方插件**：
   - 发现与调用完全经由 Rust `PluginHost` 与 `plugin_service`，继续执行第一方卡密租约门禁、manifest 能力校验、`guard_proxy_pool_delete` 跨 Workspace 代理删除守卫，以及拦截 `configuration.*`、`ui.*`、`sync.*`、`transfer.*`、`window.detach`、`proxy.resolve` 等内部方法。
   - 跨插件 `@` 引用严格基于 `@nexus/plugin-contracts/entity-ref`，确保 `secret` 字段与 `totp` 种子绝不暴露给 AI 助手。

---

## 11. 分期实施里程碑与验证矩阵

按 5 个可独立验收的里程碑逐步落地；**严格遵守仓库本地检查边界**（本地执行无产物 TS、ESLint、Prettier、Vitest、`check:classes`、`check:contrast`、`check:i18n` 与 `rustfmt`；Rust 编译/测试/Clippy 与桌面打包交由 CI，真实模型 API、真实 MCP、真实多浏览器内核与 macOS/Windows 实机行为单独验收，绝不以单测代替实机证据）。

| 里程碑                                          | 核心交付物                                                                                                                                                                                                                                                                                                                                                                                    | 本地可验证项                                                                                                                                 | 需 CI / 实机单独验收项                                                                               |
| :---------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------- |
| **M1 · 骨架与流式对话闭环**                     | `@nexus/contracts/assistant`；Rust `core/assistant/`（`v2/assistant.sqlite`、模型供应商存储与脱敏、Node Worker 监督、AG-UI 事件流）；`packages/assistant-runtime`（4 类模型驱动、独立代理通道、角色路由、滚动压缩）；前端 `@assistant-ui/react` 无头层 + ShardX 浮窗（右下角浮动按钮、BulkBar 避让、双尺寸）+ Sidebar Footer 入口 + `Mod+J`/`Mod+K` + `Streamdown` + 「设置 → AI 助手」基础页 | 契约/Worker 模拟流 Vitest、前端组件 jsdom 测试、`tsc --noEmit`、`eslint`、`check:classes`、`check:contrast`、`check:i18n`、`rustfmt --check` | `cargo check/test/clippy`、真实 LLM 流式连通与独立代理通道实测、macOS/Windows 浮窗与主题同步实机表现 |
| **M2 · 工作台全工具 + 审批 + `@`/`/` + 多模态** | Rust 内部统一工具分发器（复用 67 工具核心逻辑 + Script Tasks + Entity-Ref + Sales Agent 协同 + UI 意图）；两档审批模式与 HITL 审批卡；Thinking 折叠与 Tool Call 卡片；Rich Composer（`@` 实体提及 + `<EntityChip />`、`/` 指令与自定义模板、自动上下文胶囊、图片粘贴/拖拽与附件管理）                                                                                                         | 审批策略矩阵与 `operationId` 幂等单测、脱敏回归单测、Rich Composer / 审批卡 jsdom 测试、全量静态门禁                                         | 真实 AdsPower / BitBrowser / 受管内核下全工具操作与跨重启核对、Sales Agent 联调                      |
| **M3 · 浏览器网页直控**                         | 跨模块共享 `ProfileAutomationLease`；手动运行中 Profile 重启确认流；Node Worker 集成 `playwright-core` ARIA 快照、截图与网页交互工具集（及 ShardBrowser 可选 `ShardMotion` 通道）；反 Prompt 注入边界与人工接管卡                                                                                                                                                                             | 租约互斥单测、ARIA 快照与密码脱敏单测、人工接管状态机测试、Firefox/Camoufox `cdp_unsupported` 校验                                           | 真实 Chromium 系多 Provider 网页操控、必需代理阻断与 `confirmDirect` 拦截、反注入与人工接管实机验证  |
| **M4 · 用户自定义外部 MCP**                     | `assistant_mcp_servers` 持久化；Node Worker `@modelcontextprotocol/sdk` 客户端（`stdio` + Streamable HTTP/SSE）、命名空间隔离、超时与输出截断、工具级覆盖与保守审批；设置页 MCP 管理与连通测试 UI                                                                                                                                                                                             | Mock stdio/HTTP MCP 集成测试（Vitest）、命名空间防劫持测试、审批默认拦截与显式信任只读测试、静态门禁                                         | 真实第三方社区 MCP Server（macOS/Windows 路径与子进程清理）实机联调                                  |
| **M5 · 恢复加固与文档收敛**                     | 重启未决流/审批/僵尸租约收敛、审计日志与附件自动清理、长对话压缩压测、双语 i18n 完整补齐；新增正式模块文档并同步 `docs/README.md` 与 `docs/09-quality-and-testing.md`                                                                                                                                                                                                                         | 崩溃恢复夹具测试、全量本地静态门禁与单元测试                                                                                                 | 双平台安装包打包体积检查、完整端到端验收清单签收                                                     |

---

## 12. 风险与显式边界说明

1. **受管 Node Worker 体积与启动时延**：桌面端已随包携带 Node 24 与 `playwright-core`，新增依赖仅限于轻量纯 JS 包（`ai`、对应 provider 适配器与 `@modelcontextprotocol/sdk`），不引入 Python、Docker 或额外浏览器二进制；Worker 采用懒启动，未打开 AI 助手时不产生额外常驻进程开销。
2. **明文凭据边界**：模型 API Key、自定义供应商代理凭据与外部 MCP Header/Env 遵循仓库现有约定以 `0600` 权限明文存于 `v2/assistant.sqlite`，不宣称为加密保管；所有日志、错误回显、审计表与 Prompt 上下文强制剥离凭据。
3. **非沙箱声明**：本地 `stdio` 外部 MCP 与受管 Node Worker 均以受控子进程运行，受 Rust 审批与权限表约束，但不构成操作系统级安全沙箱。
4. **费用与循环保护**：模型调用可能产生真实第三方费用，因此强制提供单轮最大步数熔断、工具输出字节上限、独立模型角色分工与逐条 Token 用量显示。
