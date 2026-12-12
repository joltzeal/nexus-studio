# Raccoon 脚本包开发规范（v1）

本文档定义 Raccoon 工作台 **「插件 → 脚本任务」** 所支持的本地脚本包目录结构、`raccoon.script.json` 清单字段、入口函数 `run(fields, ctx)` 运行时 API 与安全约束。该文档可直接作为人工编写或交给 AI Agent 生成脚本包的唯一契约参考。

---

## 1. 核心定位与运行模型

- **独立于插件能力**：脚本包不是 Raccoon 常驻插件（不声明 `PluginCapability`、不在后台常驻进程、不进入左侧插件栏），仅在点击运行或触发任务时由 Rust 宿主按需拉起短生命周期 Node Worker 执行。
- **零依赖打包**：脚本包只需包含 `raccoon.script.json` 与 `.mjs` / `.js` 源码文件，**无需自带 `node_modules` 或安装 `playwright-core`**——宿主会自动注入随应用打包的 Node 运行时与 `playwright-core`。
- **Workspace 与单 Profile 独占锁**：每次执行严格绑定当前 Workspace（`connectionId`）下的单个 `profileId`；执行期间宿主对该 Profile 持有独占租约，已运行的 Chromium 系 Profile 直接复用实时 CDP 连接，未启动的按宿主规则启动（遵守代理阻断与无代理直连确认）。

---

## 2. 目录结构与文件限制

推荐标准目录结构如下：

```text
my-script-pack/
├── raccoon.script.json       # 必填：脚本包清单（schemaVersion: 1）
├── shared/                   # 可选：包内公共辅助模块
│   └── helpers.mjs
└── tasks/                    # 任务入口文件（推荐统一使用 .mjs）
    ├── status-check.mjs
    ├── warmup.mjs
    └── form-dryrun.mjs
```

宿主在导入与加载时会强制执行以下校验：

1. **清单文件名**：根目录必须存在 `raccoon.script.json`。
2. **体积上限**：整个脚本包目录总大小不得超过 **10 MB**（导入时自动忽略 `node_modules`、`.git`、`.DS_Store`）。
3. **禁止符号链接**：包内任何文件或子目录均不得为 symlink。
4. **安全相对入口**：每个任务的 `entry` 必须是包内相对路径（如 `"tasks/status-check.mjs"`），必须以 `.mjs` 或 `.js` 结尾，禁止 `/` 开头、`\` 分隔符或 `..` 上级跳转。若包内无 `package.json`，请统一使用 **`.mjs`** 后缀以确保按 ES Module 加载。
5. **严格字段检查**：宿主使用严格反序列化（`deny_unknown_fields`），**请勿在 `raccoon.script.json` 中添加本文档未声明的自定义字段**。

---

## 3. 清单规范（`raccoon.script.json`）

### 3.1 完整示例

```json
{
  "schemaVersion": 1,
  "id": "team.ops-scripts",
  "name": "日常巡检与预热脚本包",
  "version": "0.1.0",
  "description": "账号登录态巡检、常规页面浏览预热与受控表单回读验证",
  "tasks": [
    {
      "id": "account-status-check",
      "name": "登录态与环境巡检",
      "description": "访问目标页并检查标题、UA、时区及指定选择器是否可见（纯只读）。",
      "category": "check",
      "driver": "cdp",
      "entry": "tasks/status-check.mjs",
      "dryRunDefault": true,
      "fields": [
        {
          "name": "targetUrl",
          "label": "目标网址",
          "type": "text",
          "required": true,
          "defaultValue": "https://example.com/",
          "placeholder": "https://..."
        },
        {
          "name": "email",
          "label": "关联邮箱",
          "type": "text",
          "required": false,
          "pluginHint": {
            "pluginId": "studio.email",
            "method": "email.accounts.list",
            "path": "items.0.email"
          }
        },
        {
          "name": "accountPassword",
          "label": "测试密码",
          "type": "password",
          "required": false,
          "minLength": 7
        },
        {
          "name": "mode",
          "label": "检查深度",
          "type": "select",
          "required": true,
          "defaultValue": "fast",
          "options": [
            { "value": "fast", "label": "快速检查" },
            { "value": "full", "label": "完整检查" }
          ]
        }
      ]
    }
  ]
}
```

### 3.2 顶层字段（`ScriptPackManifest`）

| 字段            | 类型     | 必填 | 约束与说明                                                                 |
| --------------- | -------- | ---- | -------------------------------------------------------------------------- |
| `schemaVersion` | `number` | 是   | 固定填 `1`                                                                 |
| `id`            | `string` | 是   | `2–64` 字符，正则 `^[a-z0-9][a-z0-9._-]*$`；同 `id` 重复导入会原子覆盖更新 |
| `name`          | `string` | 是   | `1–200` 字符，脚本包显示名称                                               |
| `version`       | `string` | 是   | 合法 SemVer 版本号，如 `"0.1.0"`、`"1.2.0-beta.1"`                         |
| `description`   | `string` | 否   | `≤ 1000` 字符，默认 `""`                                                   |
| `tasks`         | `array`  | 是   | `1–50` 个任务定义，同一包内 `task.id` 不可重复                             |

### 3.3 任务字段（`ScriptTaskDescriptor`）

| 字段            | 类型      | 必填 | 约束与说明                                                                                                                  |
| --------------- | --------- | ---- | --------------------------------------------------------------------------------------------------------------------------- |
| `id`            | `string`  | 是   | `2–64` 字符，正则 `^[a-z0-9][a-z0-9._-]*$`                                                                                  |
| `name`          | `string`  | 是   | `1–200` 字符，界面列表展示的任务名                                                                                          |
| `description`   | `string`  | 否   | `≤ 1000` 字符，说明任务用途与边界                                                                                           |
| `category`      | `string`  | 否   | 枚举：`"check"`（状态巡检）\| `"warmup"`（浏览预热）\| `"form"`（表单预演）\| `"workflow"`（业务流程）\| `"custom"`（默认） |
| `driver`        | `string`  | 否   | 枚举：`"cdp"`（默认，已启用）\| `"webdriver"`（预留契约，当前宿主未启用，调用返回 `unsupported_driver`）                    |
| `entry`         | `string`  | 是   | 包内相对 `.mjs` / `.js` 文件路径，如 `"tasks/status-check.mjs"`                                                             |
| `dryRunDefault` | `boolean` | 否   | 默认 `true`；决定运行弹窗中「仅预演模式（dryRun）」初始是否勾选                                                             |
| `fields`        | `array`   | 否   | `0–50` 个动态表单字段定义，同一任务内 `field.name` 不可重复                                                                 |

### 3.4 参数表单字段（`ScriptFieldDefinition`）

| 字段                      | 类型                          | 必填     | 约束与说明                                                                                                                           |
| ------------------------- | ----------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `name`                    | `string`                      | 是       | `1–64` 字符，正则 `^[A-Za-z][A-Za-z0-9_]*$`，作为传入 `run(fields, ctx)` 的键名                                                      |
| `label`                   | `string`                      | 是       | `1–200` 字符，运行弹窗显示的控件标题                                                                                                 |
| `type`                    | `string`                      | 否       | `"text"`（默认）\| `"password"` \| `"number"` \| `"boolean"` \| `"select"`                                                           |
| `required`                | `boolean`                     | 否       | 默认 `false`；若 `type: "boolean"` 且 `required: true`，则必须勾选为 `true`                                                          |
| `secret`                  | `boolean`                     | 否       | 默认 `false`（`type: "password"` 时自动强制为 `true`）；长度 ≥ 3 的敏感值会在日志、输出、错误信息和磁盘记录中递归脱敏为 `[REDACTED]` |
| `placeholder`             | `string`                      | 否       | 输入框占位提示（`≤ 240` 字符）                                                                                                       |
| `description`             | `string`                      | 否       | 字段补充说明（`≤ 500` 字符）                                                                                                         |
| `defaultValue`            | `string \| number \| boolean` | 否       | 弹窗初始默认值                                                                                                                       |
| `options`                 | `array`                       | 条件必填 | 当 `type: "select"` 时必填（`1–50` 项），每项格式为 `{ "value": "...", "label": "..." }`                                             |
| `minLength` / `maxLength` | `number`                      | 否       | 字符串最小/最大字符数，启动浏览器前由宿主预校验                                                                                      |
| `pattern`                 | `string`                      | 否       | 正则表达式字符串，启动浏览器前由宿主预校验                                                                                           |
| `pluginHint`              | `object`                      | 否       | `{ "pluginId": "...", "method": "...", "path": "...", "capability"?: "..." }`；配置后运行弹窗自动出现「运行时从插件动态读取」勾选项  |

---

## 4. 入口脚本编写规范（`run(fields, ctx)`）

每个 `entry` 模块必须导出异步函数 `run(fields, ctx)`（或默认导出 `export default async function (fields, ctx)`）。

### 4.1 最小模板

```js
export async function run(fields, ctx) {
  const targetUrl = String(fields.targetUrl || 'https://example.com/').trim()
  ctx.log(`准备访问 ${targetUrl}`)

  // 1. 连接当前 Profile 的受控 CDP（退出时 Worker 会自动断开客户端，请勿手动关闭整个浏览器）
  const { page } = await ctx.connectCdp()

  const response = await page.goto(targetUrl, {
    waitUntil: 'domcontentloaded',
    timeout: 20_000,
  })

  // 2. 遇到非预期拦截页时快速失败（Fail-Fast），交由外层策略决定是否自动停止 Profile
  if (/\/(?:blocked|challenge)(?:[/?#]|$)/i.test(page.url())) {
    return {
      status: 'blocked',
      currentUrl: page.url(),
      error: {
        code: 'blocked_url',
        message: `页面跳转到拦截路径：${page.url()}`,
      },
    }
  }

  // 3. 在浏览器上下文读取信息（建议使用 globalThis 访问浏览器全局对象）
  const pageTitle = await page.evaluate(() => globalThis.document.title)

  // 4. 按需调用已安装的 Raccoon 插件（如 studio.email / studio.sim8）
  // const mailList = await ctx.callPlugin('studio.email', 'email.accounts.list', {})

  // 5. 遵守 ctx.dryRun 语义：预演模式下不点击最终提交按钮
  if (!ctx.dryRun) {
    ctx.log('正式执行模式：可执行提交动作')
  }

  return {
    status: ctx.dryRun ? 'dry_run_ok' : 'completed',
    currentUrl: page.url(),
    output: {
      httpStatus: response?.status() ?? null,
      title: pageTitle,
    },
  }
}
```

### 4.2 `ctx` 上下文对象参考

| 属性 / 方法                                   | 类型                                              | 说明                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ctx.taskId`                                  | `string`                                          | 当前执行的任务 ID                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `ctx.connectionId`                            | `string`                                          | 当前所在的 Workspace 连接 ID                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `ctx.profileId`                               | `string`                                          | 目标 Raccoon Profile UUID                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `ctx.cdpWsUrl`                                | `string`                                          | 宿主已就绪的本机 CDP WebSocket 地址                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `ctx.dryRun`                                  | `boolean`                                         | 用户在运行弹窗勾选的预演开关（`true` 时不应触发最终外部提交）                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `ctx.fields`                                  | `object`                                          | 与第一个参数 `fields` 相同（优先级：`显式填写 > 插件绑定 > defaultValue`）                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `ctx.signal`                                  | `AbortSignal`                                     | 用户点击「取消」时触发中止；自定义循环或等待请检查 `ctx.signal.aborted`                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `ctx.log(msg)`                                | `(msg: unknown) => void`                          | 记录结构化执行日志（`console.log/warn/error` 也会自动转为日志帧，不会破坏协议）                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `ctx.connectCdp(opts?)`                       | `Promise<{ browser, context, page, disconnect }>` | 使用内置 `playwright-core` 连接 `ctx.cdpWsUrl`（通用多内核）；默认复用已有可见标签页（`reuseExistingPage: true`），任务结束时自动断开 CDP 会话                                                                                                                                                                                                                                                                                                                                                       |
| `ctx.connectShardMotion(opts?)`               | `Promise<ShardMotionSession>`                     | **ShardBrowser 专属零暴露通道**：使用内置 Node 24 原生 `WebSocket` 直连（仅开 `Page` + `DOM`，不加载 `playwright-core`、不发 `Runtime.enable` / `DOM.resolveNode` / `Input.*`，协议层自动拦截易暴露命令，并与 `connectCdp` 双向互斥），提供 `goto`、`waitForSelector`（支持 `>>>` 穿透 Shadow DOM）、物理滚轮 `scrollIntoView`、`motion.*`（`click` / `fill` / `moveTo` / `glideTo` / `tap` / `enterText` / `pressKey` / `wheel` / `touch*`）、隔离世界 `scriptRun`、`readInputValue` 与 `traffic.*` |
| `ctx.callPlugin(id, method, payload?, opts?)` | `Promise<any>`                                    | 经由宿主权限、卡密授权与防误删守卫调用已安装插件 RPC（如读取邮箱列表、收邮件、读接码短信）                                                                                                                                                                                                                                                                                                                                                                                                           |

### 4.3 标准返回状态（`status`）

脚本返回对象中的 `status` 支持以下枚举值（若直接返回不含 `status` 的普通对象，Worker 会自动按 `ctx.dryRun` 归类为 `dry_run_ok` 或 `completed`）：

- `'dry_run_ok'`：预演校验通过（未触发最终提交）
- `'completed'`：正式任务执行完成
- `'validation_error'`：页面字段回读不匹配或业务参数校验未通过
- `'blocked'`：遇到非预期重定向或拦截页面立即中止（若用户在运行弹窗勾选了「命中非预期拦截页时立即停止该 Profile」，宿主会自动调用停止）
- `'timeout'`：步骤等待超时
- `'failed'`：一般执行异常（也可直接 `throw new Error(...)`，Worker 会自动捕获为 `failed` 或 `timeout`）

---

## 5. 支持的浏览器内核与插件调用边界

1. **支持的浏览器 Provider（Chromium CDP）**：
   - 支持：`ShardBrowser`、`CloakBrowser`、`AliasMode（Chromium）`、`比特浏览器`、`AdsPower`。
   - 不支持：`Camoufox` 与 `AliasMode（Firefox）`（不具备 Chromium CDP 协议，运行弹窗会自动过滤，后端也会拒绝并返回 `cdp_unsupported`）。
2. **跨插件调用安全白名单**：
   - 允许调用常规业务查询与操作方法（如 `studio.email` 的账号/收信查询、`studio.sim8` 的号码/短信读取等）。
   - 宿主强制拦截：`configuration.*`（防导出明文密钥配置）、`ui.*`、`sync.*`、`transfer.*`、`window.detach`、`proxy.resolve`、内部 Agent 方法，以及正在被任意 Profile 使用的代理池删除请求。
3. **凭据与隐私规范**：
   - 严禁在脚本源码或 `raccoon.script.json` 的 `defaultValue` 中硬编码真实账号密码、代理密钥或第三方 Token；敏感输入一律声明为 `type: "password"` 或 `"secret": true`。

---

## 6. 导入与本地调试流程

1. **在桌面端导入与运行**：
   - 打开 Raccoon → 左侧 **「插件」** → 顶部切换到 **「脚本任务」**；
   - 点击右上角 **「导入脚本包」**，选择包含 `raccoon.script.json` 的文件夹；
   - 修改脚本源码后，再次点击「导入脚本包」选择同一目录即可原子覆盖更新（同 `id` 自动替换）；
   - 点击任务右侧运行图标 → 选择当前 Workspace 下的目标 Profile → 配置参数与 `dryRun` → 开始预演/执行；点击任务行可在右侧详情面板查看输出 JSON 与脱敏日志。
2. **参考样例**：
   - 仓库内完整可运行样例见 `scripts/cdp-tasks/sample-pack/`（包含状态巡检、多页预热、本地受控表单回读预演 3 个标准任务）。
