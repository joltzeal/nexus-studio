# Raccoon 双门禁验证码本地签发 TUI (`@raccoon/gate-issuer-tui`)

基于 Node.js 24 原生 TypeScript 的本机运维终端界面（无构建产物、零外部 npm 运行时依赖），用于手动发行与吊销两套物理隔离的门禁验证码：

1. **实验室门禁 (`raccoon-lab-license`)**：签发 `RLAB-...` 通行验证码（支持 `7 天体验`、`月卡`、`季卡`、`年卡` 以及 `1–3650` 天任意自定义有效期）。
2. **插件门禁 (`raccoon-plugin-license`)**：签发 `RAC-...` 插件激活码（覆盖全部 13 个付费第一方 `studio.*` 插件——含 `studio.account-pool` 账号池与 `studio.virtual-cards` 虚拟卡，支持单插件签发或 `all-year` 全套年卡一键签发，并自动合并远端 `/v1/admin/products` 与本地仓库新插件清单，后续新增插件无需手改 TUI 代码）。

## 启动方式

在仓库根目录本地终端执行：

```bash
pnpm run gate:tui
```

（即使外层套了 `rtk proxy pnpm run gate:tui` 导致 `stdout` 被管道捕获，程序在 macOS/Linux 下也会自动挂载控制终端 `/dev/tty` 正常启动交互界面。）

执行非交互式线上连通性与密钥就绪自检：

```bash
pnpm run gate:tui -- --check
```

## 本机目录与安全边界

- 实验室门禁凭据目录：`~/.config/raccoon/lab-license-worker/{ORIGIN, ADMIN_TOKEN, PROXY}`
- 插件门禁凭据目录：`~/.config/raccoon/license-worker/{ORIGIN, ADMIN_TOKEN, PROXY}`
- 已签发验证码安全落盘目录：`~/.config/raccoon/issued-cards/{lab,plugin}/`（目录 `0700`、批次文件 `0600`，`ledger.jsonl` 仅存脱敏摘要与文件路径；`Authorization` 头通过 `curl --config -` stdin 传入，不暴露于进程参数）。
