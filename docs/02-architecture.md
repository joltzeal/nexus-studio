# 系统架构与进程边界

## 当前架构（0.2 基线）

`0.2` 桌面端采用 **`apps/desktop-v2`（唯一桌面前端） → Raccoon TypeScript 适配与校验层（`src/raccoon/`） → Tauri 2 IPC / 事件总线 → Rust 核心服务（`apps/desktop/src-tauri`）** 的分层架构；旧版 `0.1` 前端 `apps/desktop/src` 已退役。
应用通过 `tauri.v2.conf.json` 使用独立标识 `com.raccoon.desktop`，主数据库位于对应应用数据目录下的 `v2/raccoon.sqlite`（启动开启 `PRAGMA journal_mode=WAL` 与 `foreign_keys=ON`，固定 `DATABASE_VERSION = 4`），与 `0.1` 旧数据目录完全隔离。
在普通浏览器中访问开发地址时，`src/main.ts` 仅加载隔离的 `src/raccoon-preview` 与 `src/dev/mock` 样例，不调用原生命令，也不将预览状态冒充为 SQLite 或厂商执行结果。

前端壳层（`src/app/App.tsx` 与 `src/pages/plugins/PluginPage.tsx`）仅首屏同步加载主框架与 `ProfilesPage`，其余模块（全局代理、指纹、扩展、书签、自动化、回收站、设置、插件中心及 10 个专用插件业务页）均使用 `React.lazy` 代码分割并在空闲时按序预加载。
当前 Workspace 的 Profile、Folder 与运行态通过 `browser_workspace_poll`（Profiles 页激活时 5 秒、其余页面 15 秒、窗口隐藏时暂停）同步，并监听 Rust 在状态变更或 HTTP API 写入后广播的 `raccoon://workspace-changed` 事件即时刷新；结构未变的快照保留原引用避免冗余重绘。

Rust 侧的核心职责划分如下：

- **`WindowService` 与 `WindowStore`**：统一管理各 `connectionId` 下的 Profile（内部结构 `WindowRecord` v2）、连接作用域下的 Folder（`GroupStore`）、标签关联（`workbench_tags`）、操作意图与崩溃恢复（`OperationStore`）、会话观察（`SessionStore`）及加密迁移互斥。`WindowRecord` 顶层持久化跨 Provider 通用的 `color`、`pinned` 与 `tag_ids`，并通过 SQLite 触发器保证 Folder、标签与 Profile 的 `connection_id` 一致性。
- **`ProviderRegistry`（5 类已接入 Provider + 1 个占位）**：
  - **BitBrowser**、**AdsPower**：默认外部接入，独立直连经 loopback 校验的本机管理 API，不使用内置 Node 运行时，也不接管厂商磁盘目录。
  - **ShardBrowser**：实验室显式启用的受管内核接入，结合 `packages/shardx-sdk`、受管内核清单、指纹/扩展/书签库、Profile 模板与附加启动参数白名单启动本地 Chromium 环境。
  - **CloakBrowser**：实验室显式启用的受管内核接入，持有激活码、内核缓存与启动回执，通过受管 Node 与 `packages/browser-runtime` 启动持久上下文。
  - **AliasMode**：实验室显式启用的受管 Chromium / Firefox 内核接入（Firefox 无 CDP 与自动化能力）。
  - **Camoufox**：枚举与能力声明占位，未开放真实环境创建。
- **`ProfileVault`（`core/profile_vault.rs`）**：为启用密码保护的 ShardBrowser Profile 将敏感配置（指纹、代理绑定、扩展、备注、起始页及随机数据密钥）密封进 `profile_secrets` 表的 AES-256-GCM 密文，并将浏览器数据目录加密打包至 `protected/<id>.data`；同时在 `profile_secret_refs` 维护 `proxy` / `extension` 引用索引，使 SQLite 引用完整性触发器在 Profile 密封状态下仍能阻止误删在用代理或扩展。
- **`AutomationService` 与 `AutomationHttpServer`（`core/automation/`）**：托管流程图步骤执行器（CDP、Wasmtime、HTTP、存储步骤），并可按设置在本机 loopback 端口启停带 HS256 鉴权的 Axum `AutomationHttpServer`（`core/automation/http.rs`），与导出的 `packages/automation-mcp` 共享同一内部服务边界。
- **`AgentService`（`core/agent/`）**：管理 Ecom Agent 批次、单窗口租约与 fencing token、LangGraph 检查点存储、模型配额与发布结果 outbox。
- **`PluginHost` 与 `plugin_service`（`core/plugin_host/`、`core/plugin_service.rs`、`core/plugin_ui.rs`）**：每个已安装插件托管为独立 Node.js 子进程，执行 manifest 校验、第一方卡密租约门禁、有界 `plugin_ui_*` Profile 面板网关，以及**跨 Workspace 代理池删除守卫**（`guard_proxy_pool_delete`：在转发 `studio.proxy-pool` 的单条/批量删除或服务商账号/订阅删除前，调用 `WindowService::plugin_proxy_usage` 核查全部连接的 Profile 与未结操作，被引用时直接阻断删除）。

```mermaid
flowchart TD
  UI["apps/desktop-v2<br/>ShardX UI Kit + React.lazy 页面"] --> Adapter["Raccoon 前端适配层<br/>src/raccoon/* + contracts"]
  Adapter -->|"Tauri invoke / browser_workspace_poll"| Commands["Tauri Commands & Events<br/>(含 raccoon://workspace-changed)"]
  Commands -->|"事件推送"| Adapter
  MCP["packages/automation-mcp<br/>外部本地客户端"] -.->|"Loopback + JWT"| HttpApi["AutomationHttpServer<br/>core/automation/http.rs"]
  HttpApi --> AutoSvc["AutomationService<br/>CDP / Wasmtime Runner"]
  Commands --> AutoSvc
  AutoSvc --> Windows["WindowService"]
  Commands --> Windows
  Commands --> Agent["AgentService<br/>core/agent"]
  Agent --> Windows
  Agent --> PluginSvc["plugin_service + PluginHost<br/>含跨 Workspace 代理删除守卫"]
  Commands --> PluginSvc
  Windows --> Store["WindowStore + ProfileVault<br/>v2/raccoon.sqlite (WAL, Schema 4)"]
  Windows --> Registry["ProviderRegistry"]
  Registry --> External["BitBrowser / AdsPower<br/>厂商桌面 Local API (Loopback)"]
  Registry --> Shard["ShardBrowser Provider<br/>shardx-sdk + 受管内核"]
  Registry --> Cloak["CloakBrowser Provider<br/>browser-runtime + 受管内核"]
  Registry --> Alias["AliasMode Provider<br/>受管 Chromium / Firefox (Camoufox 占位)"]
  PluginSvc --> NodePlugins["受管 Node.js 插件子进程"]
```

## 目录职责

| 目录 / 模块                                         | 当前职责                                                                                            |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `apps/desktop-v2/src`                               | `0.2` 唯一桌面前端：页面、`React.lazy` 路由、`src/raccoon/` 原生适配层（`apps/desktop/src` 已退役） |
| `apps/desktop-v2/ui-kit`                            | `@proxyshard/shardx-ui-kit` 组件库、`tokens.css` 语义设计变量与色彩/对比度校验脚本                  |
| `apps/desktop/src-tauri/src/core/window_service.rs` | Profile 编排、`browser_workspace_poll`、`raccoon://workspace-changed` 广播、操作恢复与互斥          |
| `apps/desktop/src-tauri/src/core/window_store.rs`   | `WindowRecord` v2（含顶层 `color`/`pinned`/`tag_ids`）校验、作用域约束与持久化                      |
| `apps/desktop/src-tauri/src/core/profile_vault.rs`  | ShardBrowser Profile AES-256-GCM 配置与目录密封（`profile_secrets` + `profile_secret_refs`）        |
| `apps/desktop/src-tauri/src/core/browser`           | `ProviderRegistry`、5 类 Provider 适配、连接存储、loopback Local API、全局代理库与会话观察          |
| `apps/desktop/src-tauri/src/core/automation`        | 内部自动化引擎、辅助窗口与可选本机 `AutomationHttpServer`（Axum + JWT）                             |
| `apps/desktop/src-tauri/src/core/agent`             | Ecom Agent 任务协调器、租约、检查点存储、模型历史与发布同步收据                                     |
| `apps/desktop/src-tauri/src/core/plugin_host`       | 插件发现、`.nexuspkg` 安装、卡密门禁、Node 进程监督、代理解析与 `plugin_service` 删除守卫           |
| `apps/desktop/src-tauri/src/core/database.rs`       | `v2/raccoon.sqlite`（WAL，schema 4）初始化、权限收敛（0600）与跨表作用域/引用触发器                 |
| `packages/contracts` / `packages/plugin-contracts`  | 前后端共享 DTO 校验与跨插件公开业务契约（商品、账号池、代理池、地址辅助等）                         |
| `packages/plugin-sdk`                               | 插件 manifest、能力接口、配置迁移、Agent 协议与通用 Profile 面板 UI 协议（`ui.ts`）                 |
| `packages/browser-runtime`                          | 仅供 CloakBrowser 使用的受管 Node 运行时、代理中继与便携站点状态处理                                |
| `packages/shardx-sdk` / `packages/automation-mcp`   | ShardBrowser Rust 启动/指纹 SDK 与编译期内嵌导出的本地 stdio MCP 桥接包                             |
| `apps/sync-server` / `packages/sync-{wire,model}`   | 自托管多端同步与团队服务端、零证书 `raccoon-tls/1` 通道与六层 RBAC 模型（客户端接线待分步完成）     |
| `extensions/raccoon-virtual-camera`                 | macOS 虚拟摄像头系统扩展工程源码（按需独立构建与安装，不随普通前端脚本自动编译）                    |

共享包均通过公开导出访问，不反向依赖桌面页面源码。手写契约与静态类型检查不等同于自动生成的跨语言绑定或真实厂商运行验证。

## Profile 身份与 Workspace 连接范围

所有 Provider 共用 `WindowRecord.schema_version = 2`。Raccoon UUID 是全局唯一的 Profile 主键，也是账号池、Ecom Agent 与通用 UI 面板使用的业务标识。
`BrowserBinding` 保存 `{ provider_id, connection_id, profile_id }`，创建后不可变；`profile_id` 仅在该 `connection_id` 范围内解释，绝不用厂商环境 ID 替代 Raccoon UUID。

一个已启用的 `BrowserConnection` 对应界面中的一个 Workspace：

- 内置受管连接使用确定性的连接标识（如 `builtin-shardbrowser`、`builtin-cloakbrowser`、`builtin-aliasmode`），在「设置 → 实验室」显式启停。
- 外部连接（`AdsPower`、`BitBrowser`）保存经验证的本机 loopback API 地址、可选 API Key、默认厂商分组及用户确认的工作区范围说明；连接修改、重启或探测异常后须重新确认范围才能执行外部写操作。
- Folder（`groups` 表）、标签（`browser_tags` 表）和 Profile（`profile_records` 表）在 SQLite 层通过触发器强制核对 `connection_id` 与 `provider_id`，防止跨 Workspace 串入目录或标签。

## 能力分派、安全守卫与生命周期

前端（`command-policy.ts`、各 Provider 表单适配器）与 Rust 后端均按 `ProviderCapabilities` 开放创建、编辑、克隆、Cookie/配置导入导出、CDP 地址、指纹重生成与代理模式，不将 ShardBrowser 专属配置直接序列化给其他 Provider。

Profile 运行态区分 `stopped`、`starting`、`running`、`stopping`、`unknown`、`missing`：

- 外部 API 超时、断线或环境暂不可见分别映射为 `unknown` 或 `missing`，不显示为已停止，也不清空账号或代理关联。
- 受管内核在启动前冻结配置快照并持有独占锁；必需代理（全局代理库 `proxy_id`、手动代理或 `proxy.provider` 插件代理解析）失败时立即阻断启动，禁止回退直连。
- 创建、更新、删除等写操作先在 `browser_operations` 落盘操作 ID 与意图，超时或崩溃重启后先核对远端/本机状态再收敛，不盲目重放造成重复环境。
- 全局代理库（`browser_proxy_library`）、ShardBrowser 扩展库（`shardbrowser_extensions`）通过 SQLite 触发器同时检查明文 `profile_records`、`profile_secret_refs`（密封 Profile 引用）与未结 `browser_operations`；插件代理池（`studio.proxy-pool`）则由 `plugin_service::guard_proxy_pool_delete` 跨全部 Workspace 校验引用，杜绝在另一 Workspace 仍绑定某代理时将其误删。

## 数据隔离与迁移边界

`v2/raccoon.sqlite` 仅接受 `browser_schema` 版本 `4`；若检测到非 `0.2` 表结构，启动立即报错拒绝打开，保留原文件供未来独立运行的 `0.1 → 0.2` 迁移工具处理，不在运行时混读旧库。
加密窗口快照导入导出与设备同步使用 `window_transfer_*` / `window_sync_*`（仅接受 `manifest 3` 且限受支持的内置受管窗口，外部 Provider 窗口整批预检拒绝）。

## 证据与后续边界

本文描述当前仓库源码已落地的 `0.2` 架构与协议边界。
按仓库协作约定，本地未执行应用打包或 Rust `cargo` 编译/测试；受信任 Node 插件进程与 manifest 权限检查不构成操作系统级沙箱。
真实厂商环境（AdsPower / BitBrowser）、受管内核下载与启停、代理出口流量、跨应用重启恢复、Windows 实机及代码签名安装包的验收进展，统一以[质量与验证](09-quality-and-testing.md)为准。
