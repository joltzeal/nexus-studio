# Raccoon 桌面宿主壳层（Tauri / Rust）

本目录保留 Raccoon 的 Tauri 2 宿主配置与 `src-tauri/` Rust 业务核心；旧 `0.1` React 前端源码（原 `apps/desktop/src`）已退役，桌面 UI 统一由 [`apps/desktop-v2`](../desktop-v2/README.md) 提供。

## 结构

- `package.json`：Tauri CLI 执行入口（供根工作区与 `apps/desktop-v2` 调用 `tauri dev` / `tauri build`）。
- `src-tauri/tauri.v2.conf.json`：Raccoon `0.2` 桌面应用配置（`com.raccoon.desktop`、前端构建目录 `../../desktop-v2/dist`、开发服务 `127.0.0.1:1422`）。
- `src-tauri/tauri.conf.json`：保留历史 `0.1` 应用标识、MSI `upgradeCode` 与更新源常量以校验版本隔离。
- `src-tauri/src/core/window_service.rs`：Profile 编排、批量观察、工作区轮询（`browser_workspace_poll`）、锁、代理、操作意图与恢复。
- `src-tauri/src/core/browser`：提供方 trait、五个适配器、连接与会话观察存储。
- `src-tauri/src/core/window_store.rs`：Profile 持久化、顶层元数据与不可变绑定。

## 开发与检查

从仓库根目录运行 `rtk proxy pnpm run desktop:dev` 启动 `0.2` 桌面开发模式，或运行 `rtk proxy pnpm run dev` 启动网页预览。
开发工具链版本和桌面前置条件见[开发规范](../../docs/03-development-standards.md)，直接工具检查和未验证项见[质量记录](../../docs/09-quality-and-testing.md)，模块入口见[文档索引](../../docs/README.md)。
