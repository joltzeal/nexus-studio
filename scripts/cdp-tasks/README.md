# Raccoon CDP Form Task Framework

基于 Raccoon 本机自动化 HTTP API 与标准 `playwright-core`（`connectOverCDP`）的声明式表单任务框架。

设计目标：

- **测试期硬编码 → 运行期 Agent 动态派发无缝切换**：核心函数 `runCdpFormTask(taskDef, input)` 只认统一 JSON 契约，不关心参数来自本地 JSON 文件、Raccoon 插件（`bindings`）还是 Agent Tool 调用。
- **默认 `dryRun: true`（不点击提交）**：填完字段后执行回读校验（验证 React/受控输入确实生效）与错误扫描，输出脱敏后的结构化 `TaskResult` 与可选截图。
- **遇到非预期跳转或拦截页立即快速失败（Fail-Fast）**：直接返回 `status: "blocked"`（不轮询等待、不尝试绕过），若启用 `stopProfileOnBlocked: true` 则通过 Raccoon 本机 API `POST /profiles/:id/stop` 自动回收 Profile。

## 目录结构

- `SCRIPT_PACK_SPEC.md`：Raccoon 桌面端「插件 → 脚本任务」脚本包开发规范（`raccoon.script.json` 清单与 `run(fields, ctx)` 完整契约）。
- `stdio-worker.mjs`：由 Rust 宿主内嵌并按需拉起的短生命周期脚本执行 Worker。
- `shard-motion.mjs`：ShardBrowser 专属零暴露原生客户端（不加载 `playwright-core`、不启用 `Runtime.enable` / `DOM.resolveNode`，协议级拦截敏感调试域，完整封装 C++ 隐藏域 `Motion.*`、`Script.run`、`Traffic.*` 与 `>>>` Shadow DOM 穿透）。
- `sample-pack/`：标准示例脚本包（含状态巡检、多页预热、受控表单预演）。
- `contract.mjs`：`TaskDefinition`、`TaskRunInput`、状态枚举与敏感字段脱敏校验。
- `data-resolver.mjs`：字段合并（`defaultValue` < 插件 `bindings` < 显式 `fields`）与浏览器启动前的本地预校验。
- `cdp-connector.mjs`：复用工作区已有 `playwright-core` 通过 `connectOverCDP` 接管运行中的 Raccoon Profile，退出时仅断开 CDP 客户端，不破坏浏览器现场。
- `runner.mjs`：核心执行器 `runCdpFormTask(taskDef, input, deps)`。
- `cli.mjs`：本地调试与管道调用的 CLI 入口。
- `examples/sample-form.task.mjs`：示例声明式表单任务 + 零依赖本机 loopback 测试表单服务（`/sample-form`、`/blocked`）。
- `examples/sample-form.input.example.json`：本地硬编码测试参数示例。
- `examples/sample-form.plugin-binding.example.json`：从 `studio.email` 插件动态取数的 `bindings` 示例。

## 快速上手（本地示例表单 + Raccoon Profile）

1. 在 Raccoon `设置 → 自动化 API` 启动本机接口，拿到监听地址和 Bearer Token，写入环境变量（不要写进源码或 JSON 文件）：

```bash
export RACCOON_AUTOMATION_API="http://127.0.0.1:<端口>"
export RACCOON_AUTOMATION_TOKEN="<桌面端生成的 Token>"
```

2. 复制一份示例输入文件并填好你的 `connectionId` 和 `profileId`（可用 `packages/automation-mcp` 的 `list_connections` / `list_profiles` 查看），然后运行示例任务（自动起一个临时本机测试页并执行 `dryRun` 填表校验）：

```bash
node scripts/cdp-tasks/cli.mjs \
  --task sample-form \
  --input /tmp/my-sample-input.json \
  --serve-example \
  --screenshot /tmp/sample-form-dryrun.png
```

3. VS Code 断点调试：

```bash
node --inspect-brk scripts/cdp-tasks/cli.mjs \
  --task sample-form \
  --input /tmp/my-sample-input.json \
  --serve-example
```

由于底层使用 `ensureProfileCdp`，Profile 保持开启时再次运行会直接复用现有浏览器和 CDP 连接，方便反复单步调试。

## 从硬编码切换到插件动态取数

只需在 `TaskRunInput` 中增加 `bindings`（例如从 `studio.email` 取邮箱）：

```json
{
  "connectionId": "conn-1",
  "profileId": "prof-uuid",
  "dryRun": true,
  "bindings": {
    "email": {
      "pluginId": "studio.email",
      "method": "email.accounts.list",
      "payload": {},
      "path": "items.0.email"
    }
  },
  "fields": {
    "fullName": "Alex Example",
    "username": "alex_demo_2026",
    "password": "DemoPass2026",
    "postalCode": "10001",
    "agreeTerms": true
  }
}
```

优先级为 `input.fields > input.bindings > field.defaultValue`，本地临时硬编码某个字段时可直接覆盖插件绑定。

## 后续暴露给 Agent 当 Tool

不需要重写业务流程，只需在 MCP Server（例如独立业务 MCP 或扩展 `packages/automation-mcp`）里包一层薄封装：

1. 将 Agent 传入的 JSON 参数直接交给 `runCdpFormTask(yourTaskDef, args)`；
2. 把返回的 `TaskResult` JSON 直接返回给 Agent；
3. Agent 按 `result.status` 做外层决策：
   - `dry_run_ok` / `completed`：流程通过（密码字段已在 `fieldReport` 中自动脱敏为 `[redacted:N]`）；
   - `validation_error`：读取 `validationErrors` / `inlineErrors` 调整输入；
   - `blocked`：立即中止并上报人工（若配置 `stopProfileOnBlocked: true`，Profile 已由框架自动停止）；
   - `profile_error` / `timeout`：按 Raccoon Profile 状态核对后再决定是否重试。
