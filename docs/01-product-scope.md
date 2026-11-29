# 产品定位与范围

## 当前产品（0.2 基线）

Raccoon 面向使用多账户运营二手电商的 macOS / Windows 用户，提供统一的浏览器环境工作台与插件协作桌面端。
在 `0.2` 阶段，旧版 `0.1` 前端（`apps/desktop/src`，基于 shadcn/ui 的四页面壳层）已正式退役；
**`apps/desktop-v2`**（基于 ShardX UI Kit）是唯一桌面前端，配合 `apps/desktop/src-tauri` 原生宿主（`tauri.v2.conf.json`、应用标识 `com.raccoon.desktop`、独立数据目录 `v2/raccoon.sqlite` WAL 模式）运行。

产品界面统一使用 **Profile**（持久化浏览器环境）与 **Folder**（单连接内的组织目录），不再使用 `0.1` 的“窗口 / 跨连接全局分组”。
一个 **Workspace** 对应一个已配置的浏览器接入实例（`connectionId`）。不同 Workspace 的 Profile、Folder、标签、回收站筛选、临时勾选与视图偏好严格按 `connectionId` 隔离；切换 Workspace 时清空临时多选与未提交弹窗。

浏览器接入通过 Rust `ProviderRegistry` 分派：

- **默认外部接入**：**AdsPower**、**比特浏览器（BitBrowser）**，经各自桌面应用本机 loopback Local API 探测、确认作用域并管理环境。
- **实验室受管内核接入**：**ShardBrowser**、**CloakBrowser**、**AliasMode**（Chromium / Firefox，其中 Firefox 不支持 CDP 与自动化），在「设置 → 实验室」显式启用并维护各自内核、版本与必要授权。
- **占位提供方**：**Camoufox** 当前仅保留能力枚举占位，未开放真实创建。

创建 Profile 先持久化操作意图，再调用目标 Provider；`providerId + connectionId + providerProfileId` 绑定创建后不可变。
启动、停止、编辑、克隆、密码密封（仅 ShardBrowser）、移入回收站与永久删除均为显式原生操作；断线、`unknown` 或 `missing` 状态绝不当作已停止或自动清理插件业务关系。

## 工作台导航与页面矩阵

`apps/desktop-v2/src/app/App.tsx` 首屏仅加载应用壳层与 `ProfilesPage`，其余主页面与插件专用页均通过 `React.lazy` 按需拆包并在空闲时预热：

| 模块                     | 当前职责                                                                                                     |
| ------------------------ | ------------------------------------------------------------------------------------------------------------ |
| 全部配置（Profiles）     | 当前 `connectionId` 下的 Profile 列表、Folder 与自定义视图筛选、新建/批量创建/跨连接复制、启停与右侧 Peek    |
| 搜索（Command Palette）  | `Mod+K` 与侧栏快捷入口，按当前 Workspace 能力过滤导航、动作与设置直达                                        |
| 全局代理（Proxies）      | Rust 持有的跨 Workspace 全局 SQLite 代理库（`browser_proxy_*`），支持批量导入、连通性与出口检测及历史记录    |
| 指纹 / 扩展 / 书签       | **仅 ShardBrowser Workspace** 挂载：官方与自定义指纹模板（含 WebGL/WebGPU 兼容性）、扩展库与书签组           |
| 内部自动化（Automation） | 流程图编辑器、实时预览、流量面板、模块与定时执行（`browser_automation_*`），以及可选本机 HTTP API / MCP 导出 |
| 插件中心与插件专用页     | 已安装/插件商店管理、第一方卡密激活，以及已启用插件在侧栏 `Plugins` 组下的懒加载专用页                       |
| 回收站（Trash）          | 当前 Workspace 已移入回收站的 Profile 恢复与显式永久删除                                                     |
| 应用设置（Settings）     | 常规、外观、Profile 默认值/模板/附加启动参数/密码保护、标签、视图、存储（含数据根目录迁移）、代理、实验室等  |

随 `apps/desktop-v2/src/pages/plugins/PluginPage.tsx` 按需加载的专用插件业务页包括：
代理池（`studio.proxy-pool`）、VInted helper / 地址与面单（`studio.address-generator`）、共享货源（`studio.shared-supply`）、AI 生图（`studio.ai-image`）、Vinted 账号池（`studio.vinted-accounts`）、Vinted 监控（`studio.vinted-monitor`）、SIM8 接码（`studio.sim8`）、邮箱管理（`studio.email`）、商品管理（`studio.products`）与 Ecom Agent（`studio.sales-agent`）。
同时，声明了 `@nexus/plugin-sdk/ui` `ui.profileTable` 的插件可在 Profile 表格与右侧 `PluginPanel` Peek 中提供有界会话面板（如账号关联、SIM8 选号、SMS/Email 验证码等待与衣柜快照分页）。
具体交互与边界见 [`apps/desktop-v2/README.md`](../apps/desktop-v2/README.md)（`0.1` 历史页面存档见 [11 · 页面交互](11-demo-pages.md)）。

## 工程与数据边界

- 前端使用 React 19、strict TypeScript、Vite、Tailwind CSS 4 与内部 `@proxyshard/shardx-ui-kit`；桌面能力由 Tauri 2 提供。
- Rust 是主数据库 `v2/raccoon.sqlite`（WAL 模式，schema 4）的唯一所有者。正常启动拒绝 `0.1` 旧库结构，也不读取或删除 `0.1` 目录下的用户数据；未来 `0.1 → 0.2` 迁移由独立显式工具负责。
- Profile、Folder、接入、激活码和应用代理默认明文存入 SQLite，不宣称使用系统 Keychain；仅当用户在 ShardBrowser Workspace 显式为单个 Profile 启用 `ProfileVault` 密码保护时，敏感字段与数据目录才以 AES-256-GCM 密封存入 `profile_secrets` 与 `protected/` 归档。
- Workspace 运行态通过 `browser_workspace_poll` 周期轮询并结合 `raccoon://workspace-changed` 事件推送更新；普通浏览器打开 `desktop-v2` 时仅进入隔离的 `raccoon-preview` 预览，不模拟原生 SQLite 或厂商执行成功。
- 受信任插件由 `PluginHost` 以独立 Node.js 子进程托管，权限声明与门禁不是操作系统安全沙箱；插件与 Agent 关联始终使用 Raccoon Profile UUID，且 `PluginHost` / `plugin_service` 在删除代理池条目或订阅前跨全部 Workspace 检查 Profile 引用。
- Manager 仅作参考，不成为运行时或数据库依赖；不引入 Python、FastAPI 或 Docker，也不要求最终用户配置 `.env`。

## 验证与交付边界

空白安装不预置样例 Profile；写入失败保留草稿并展示真实错误，不以空列表或模拟成功掩盖异常。
当前仓库已完成 `0.2` 源码接线、单元/契约测试、静态样式与对比度检查及受控 IPC 前端验证。
按仓库开发约束，本地不执行应用打包或 Rust 编译/测试；真实厂商桌面端联调、受管内核实机启停、代理出口验证、跨重启恢复、Windows 实机与代码签名安装包验收均须独立取证，实际检查记录以[质量与验证](09-quality-and-testing.md)为准。
