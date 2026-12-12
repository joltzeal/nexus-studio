# 59 · 脚本任务中心（CDP / WebDriver 边界）

## 1. 产品定位与四条路径分工

为防止自动化能力碎片化，Raccoon `0.2` 将浏览器自动化明确划分为四条互不耦合的路径：

1. **内置「自动化页面」**（`apps/desktop-v2/src/pages/automation` + `core/automation/engine`）：面向非代码用户的低代码 JSON 积木工作流，不在其中混入任意 Node/Playwright 脚本运行时。
2. **本机 HTTP API 与 MCP**（`core/automation/http.rs` + `packages/automation-mcp`）：面向外部开发者与外部 AI Agent 的本机控制面。
3. **付费垂直业务插件**（如 `studio.sales-agent`）：自包含专用 UI、内置流程与 AI 决策，经由 `PluginHost` 长期驻留与 `core/agent/gateway.rs` 网关受控执行。
4. **插件中心「脚本任务」Tab**（本文档范围）：面向高阶用户在桌面端统一导入、管理并按需运行本地浏览器脚本（状态巡检、常规预热、表单预演等）。**脚本任务不是 `PluginCapability`**，不在 `PluginHost` 常驻后台进程，不进入侧栏「插件」导航列表，也不另建第二个在线商店。

## 2. 公开契约与包格式

公开类型与校验 Schema 位于 `@nexus/contracts/script-tasks`（`packages/contracts/src/script-tasks.ts`）：

- **清单文件**：每个脚本包根目录包含 `raccoon.script.json`（`schemaVersion: 1`），声明包 `id`、`name`、`version`、`description` 与 `tasks` 数组（`1..50` 项）。
- **任务描述（`ScriptTaskDescriptor`）**：
  - `category`：`check` | `warmup` | `form` | `workflow` | `custom`
  - `driver`：`cdp` | `webdriver`（当前仅 `cdp` 已在宿主启用；`webdriver` 在契约中显式建模并在执行入口返回结构化 `unsupported_driver`，不伪造实现）
  - `entry`：包内安全的相对 `.mjs` / `.js` 路径（禁止 `..`、绝对路径与符号链接逃逸）
  - `dryRunDefault`：默认预演开关（默认 `true`）
  - `fields`：声明式参数表单定义（支持 `text`、`password`、`number`、`boolean`、`select` 及可选 `pluginHint` 插件取数提示；`password` 字段强制标记 `secret: true`）
- **脚本入口约定**：ESM 模块导出 `export async function run(fields, ctx)`，`ctx` 提供：
  - `connectCdp()`：通用 Chromium `playwright-core` 连接器（覆盖 ShardBrowser、CloakBrowser、AliasMode Chromium、比特与 AdsPower）；
  - `connectShardMotion()`：**ShardBrowser 专属零暴露原生通道**（基于内置 Node 24 原生 `WebSocket`，仅启用 `Page.enable` + `DOM.enable`，绝不加载 `playwright-core`、绝不发送 `Runtime.enable` / `DOM.resolveNode` / `Input.dispatch*`，并在协议层硬拦截敏感调试域；直接调用引擎隐藏 C++ 域 `Motion.*`、`Script.run`、`Traffic.*`，且与 `connectCdp()` 双向互斥）；
  - `callPlugin(pluginId, method, payload, options)`、`log(message)`、`dryRun` 与取消 `signal`。

## 3. Rust 宿主边界与安全约束

Rust 服务位于 `apps/desktop/src-tauri/src/core/script_tasks.rs`，是脚本存储、Profile 租约和跨插件调用的唯一所有者：

- **存储与发现**：
  - 用户导入的脚本包经清单校验、符号链接拒绝与 `10 MB` 体积上限检查后，原子复制到当前数据空间 `<space_root>/script-packs/<pack_id>/`。
  - 开发构建（`debug_assertions`）额外发现仓库内 `scripts/cdp-tasks/sample-pack`（标记为 `source: "workspace"`）；正式发布包空白安装不预置任何样例脚本或样例 Profile。
  - 最近运行记录（最多 100 条）脱敏后保存在 `<space_root>/script-runs.json`，重启时未完成的 `running` 记录自动收敛为 `failed (interrupted)`。
- **Workspace 隔离与 Profile 独占租约**：
  - `script_task_run` 强制通过 `WindowService::get_summary(connection_id, profile_id)` 核验 Profile 归属当前 Workspace；`script_task_runs` 按 `connection_id` 过滤返回。
  - 执行期间对 `profile_id` 持有内存独占租约（RAII 守卫释放），同一 Profile 不允许并发运行多个脚本任务；`operationId` 支持幂等读回，避免超时盲目重发。
  - 已运行的 Chromium 系 Profile（ShardBrowser、CloakBrowser、AliasMode Chromium、比特浏览器、AdsPower）优先直接复用实时 CDP 地址（`reusedCdp: true`）；未运行时走 `start_window_with_automation_options` 启动，完整遵守必需代理阻断与 `confirmDirect` 直连确认规则。Camoufox 与 Firefox 内核明确返回 `cdp_unsupported`。
- **按需短生命周期进程与跨插件守卫**：
  - 宿主仅在点击执行时拉起单次自带 Node 进程运行内嵌 Worker（`scripts/cdp-tasks/stdio-worker.mjs` 与同目录释放的 `scripts/cdp-tasks/shard-motion.mjs`），通过 `RACCOON_RUNTIME_PACKAGE_JSON` 共享随应用打包的 `playwright-core`，脚本包无需自带 `node_modules`。独立进程不是操作系统安全沙箱。
  - 声明式 `bindings` 与运行期 `ctx.callPlugin` 均经由宿主 stdio 通道转发至 `PluginHost`，复用 `automation_http_method_capability` 与 `guard_proxy_pool_delete` 拦截配置导入导出、内部 UI/同步钩子与使用中代理删除。
  - 所有 `secret` / `password` 输入值在写入 `logs`、`output`、`error` 与磁盘历史前递归替换为 `[REDACTED]`。

## 4. 前端交互与当前验证边界

- **插件中心入口**：`apps/desktop-v2/src/pages/plugins/index.tsx` 的顶部 `SegmentControl` 提供 `已安装`、`插件商店`、`脚本任务` 三个标签页；切换标签页或切换底部 Workspace 时自动清空临时选中态与弹窗。
- **通用运行台**：`src/pages/plugins/script-tasks/ScriptTasksView.tsx` 复用 ShardX UI Kit（`DataList`、`Modal`、`Select`、`Input`、`Checkbox`、`AlertModal`、`PeekPanel`），自动按 `task.fields` 渲染配置表单、插件动态绑定开关、`dryRun` 与异常/完成停机策略，并在右侧 `PeekPanel` 展示清单属性与当前连接下的脱敏日志/输出。
- **验证状态说明**：当前已完成 `@nexus/contracts/script-tasks` Schema 单测、`stdio-worker` 与 `sample-pack` 单测、`PluginsPage` 脚本任务 Tab 组件测试（jsdom）、静态类名/对比度/i18n/ESLint/Prettier 检查及 `rustfmt` 语法格式检查；Rust 原生编译测试与双平台实机浏览器联调待 CI 及桌面构建单独验收。
