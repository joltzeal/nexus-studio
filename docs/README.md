# Raccoon 文档索引

> **0.2 当前基线**：旧版 `0.1` 前端（`apps/desktop/src`，React + shadcn/ui）已退役；
> `apps/desktop-v2`（基于 ShardX UI Kit、多 Workspace `connectionId` 隔离、Profile / Folder 统一术语与 `React.lazy` 按需拆包）已成为唯一桌面前端，
> 配合 `apps/desktop/src-tauri` 原生宿主（`tauri.v2.conf.json`、`com.raccoon.desktop`、`v2/raccoon.sqlite` WAL 模式）运行。
> 当前已完成源码接入、前端单元/组件测试、静态样式门禁与受控 IPC 验证；
> Rust 编译与测试、真实厂商环境/受管内核运行、代理链路、跨重启恢复、双平台实机与签名安装包验收仍待独立完成。
> 下文及部分历史模块文档中涉及 `0.1` 页面（`apps/desktop/src`）和旧契约的段落仅作历史记录，最新边界以 `AGENTS.md`、[02 · 系统架构](02-architecture.md)和对应模块最新章节为准。

Raccoon 是面向 macOS / Windows 的多浏览器环境与电商插件工作台。在 `0.2` 架构下，
一个 **Workspace** 对应一个已配置的浏览器接入实例（`connectionId`），界面统一使用 **Profile** 与 **Folder**，不再使用 `0.1` 的“窗口 / 跨连接全局分组”。
`ProviderRegistry` 当前接入 6 类浏览器提供方：默认优先接入 **AdsPower** 与 **比特浏览器**（本机 loopback Local API）；
「设置 → 实验室」可显式启用受管内核接入 **ShardBrowser**、**CloakBrowser**、**AliasMode**（Chromium / Firefox）与 **Camoufox**（受管 C++ 反检测 Firefox 内核；与 AliasMode Firefox 一样不提供 Chromium CDP 自动化能力，当前已完成源码接入，待 Rust 编译与真机验收），见[浏览器接入](05-browser-integration.md)。
工作台侧栏沿用 ShardX UI Kit 的命令搜索（`Mod+K`）、全部配置、全局代理库、内部自动化和插件中心入口。ShardBrowser 专属指纹入口、受管 Chromium Workspace 的扩展与书签入口按接入能力显示。
中部的「全部」汇集置顶 Profile、当前连接的文件夹与视图、可见插件。「文件夹」和「插件」可分别打开完整列表并筛选。底部固定 AI 助手、回收站、设置与 Workspace 切换器。
Workspace 状态通过 `browser_workspace_poll` 周期同步并监听 `raccoon://workspace-changed` 原生推送；`v2/raccoon.sqlite`（schema 4，WAL 模式）由 Rust 唯一持有，正常启动拒绝读取 `0.1` 旧库且不删除旧用户数据。
`WindowStore` 在顶层维护跨 Provider 的 `color`、`pinned`、`tag_ids` 及受管 Chromium 的 `extension_ids`，ShardBrowser Workspace 另支持可选 `ProfileVault`（`profile_secrets` + `profile_secret_refs`）密码密封；
插件保有各自私有业务存储，关联始终使用 Raccoon Profile UUID，`PluginHost` 在跨 Workspace 范围内拦截仍被 Profile 引用的代理池删除请求。
发布构建默认不预装任何插件，插件以加密包从用户配置的商店安装，见[插件商店与在线更新](25-plugin-market.md)。
视觉与交互统一遵循 ShardX UI Kit（`tokens.css` / `app.css`、`data-theme` 明暗同步及静态类名/对比度门禁），见[主题规范](04-theme.md)。

## 分模块文档

| 文档                                                                | 当前事实与规划                                                            |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| [01 · 产品范围](01-product-scope.md)                                | `0.2` Profile / Workspace 工作台范围、插件矩阵与工程验证边界              |
| [02 · 系统架构](02-architecture.md)                                 | `desktop-v2`、Tauri `v2` 原生核心、6 类 Provider、SQLite WAL 与宿主       |
| [03 · 开发规范](03-development-standards.md)                        | CLI、工具链、严格类型、ShardX UI Kit 与原生设置规范                       |
| [04 · 主题与交互](04-theme.md)                                      | ShardX UI Kit 设计 token、原生标题栏、`check-classes/contrast` 门禁       |
| [05 · 浏览器接入](05-browser-integration.md)                        | 当前窗口配置、提供方能力、连接与窗口代理契约                              |
| [06 · 插件系统](06-plugin-system.md)                                | 当前宿主能力、页面状态与长期信任边界                                      |
| [07 · 本地数据](07-data-storage.md)                                 | localStorage、SQLite 窗口与接入存储、数据边界与错误                       |
| [08 · 应用分发](08-distribution.md)                                 | 当前开发构件与长期运行时、授权和双平台发布                                |
| [09 · 质量与验证](09-quality-and-testing.md)                        | 已执行的工程与页面检查、后续发布验证边界                                  |
| [10 · 初始化记录](10-initialization.md)                             | CLI 来源、历史 SQLite 方案与当前范围调整                                  |
| [11 · 页面交互（0.1 历史参考）](11-demo-pages.md)                   | 已退役 `0.1`（`apps/desktop/src`）页面记录；`0.2` 见 `desktop-v2`         |
| [12 · 核心后端](12-core-backend.md)                                 | Rust 调度器、插件端口与不可变内核绑定                                     |
| [13 · 原生 Profile](13-native-profiles.md)                          | 磁盘绑定、桌面试用步骤与分发边界                                          |
| [14 · 插件对接规范](14-plugin-integration-guide.md)                 | 插件 manifest、能力、宿主协议、安全边界与验收要求                         |
| [15 · 代理池插件](15-proxy-plugin.md)                               | 仓库内 `studio.proxy-pool` 的实际范围、方法与限制                         |
| [16 · CloakBrowser 授权](16-cloakbrowser-license.md)                | 应用内激活码、SQLite 存储、最新内核与并发边界                             |
| [17 · 插件宿主](17-plugin-host.md)                                  | 发现、安装、进程托管、权限检查与窗口启动阻断                              |
| [18 · 插件发布与 CI/CD](18-plugin-release-and-cicd.md)              | 完整方案：加密打包已落地，服务端与收费部分暂缓                            |
| [19 · VInted helper 插件](19-address-generator-plugin.md)           | v2 地图资料、地址持久化与账号关联、矢量 A6 面单提取                       |
| [20 · 桌面发行与更新](20-desktop-release-and-updates.md)            | Node sidecar、发行工作流、签名与更新源边界                                |
| [21 · 共享货源插件](21-shared-supply-plugin.md)                     | 仓库内 `studio.shared-supply` 的目录协议、收藏与限制                      |
| [22 · AI 生图插件](22-ai-image-plugin.md)                           | 生图改图、模型配置、队列与完整批次检索                                    |
| [23 · Vinted 监控插件](23-vinted-monitor-plugin.md)                 | 独立采集代理、监控与商品表格、卖家资料及 AI 生图关联                      |
| [24 · Vinted 账号池插件](24-vinted-accounts-plugin.md)              | 账号导入、窗口关联、独立地址与邮箱关系                                    |
| [25 · 插件商店与在线更新](25-plugin-market.md)                      | 商店地址、签名 v2 目录、`.nexuspkg` 加密包与定时更新                      |
| [26 · 应用代理](26-application-network-proxy.md)                    | 设置项、后台请求、系统代理与插件网络边界                                  |
| [27 · 浏览器内核](27-browser-kernels.md)                            | 官方版本静默检查、后台下载、本地清单与窗口固定绑定                        |
| [28 · 窗口加密迁移](28-window-transfer.md)                          | 加密导入导出、浏览器站点状态、插件附件与导入恢复                          |
| [29 · 窗口同步插件](29-window-sync-plugin.md)                       | 设备配对、直连传输、完整性校验与手动快照同步                              |
| [30 · SIM8 接码插件](30-sim8-plugin.md)                             | 买号、取码、筛选、账号联动与窗口页每日到期提醒                            |
| [31 · 智能场景规划](31-ai-scene-planning.md)                        | AI 识图、场景推荐、可编辑多视角方案与部分失败重试                         |
| [32 · 批量创建窗口](32-batch-window-creation.md)                    | 窗口与账号池批量入口、统一代理、独立种子及部分失败重试                    |
| [33 · 生图测试与旧流程核对](33-ai-provider-testing.md)              | 实际文生图/图生图测试、通道诊断与参考项目对照                             |
| [34 · 验证码等待](34-sms-waiting.md)                                | 窗口行 SMS/Email 五秒轮询、五分钟截止、可复制通知与数字语音               |
| [35 · 生图流式与等待时间](35-ai-streaming-and-timeouts.md)          | 服务商请求配置、SSE 解析、统一截止时间与兼容边界                          |
| [36 · 英文文案与手机实拍](36-ai-english-phone-photos.md)            | 英文提示词与商品文案、原文转化和生活化摄影约束                            |
| [37 · 配置导入导出](37-configuration-transfer.md)                   | 设置与插件配置的明文迁移、预校验、逐项结果和业务数据边界                  |
| [38 · 账号订单查询与 Bark](38-vinted-account-order-watch.md)        | 账号主页自动扫描、严格已售核查、Bark 提醒和失败恢复                       |
| [41 · 邮箱插件](41-email-plugin.md)                                 | 微软邮箱、已读同步、定时收信、token 轮换与账号联动                        |
| [42 · Ecom Agent 交互原型](42-sales-agent-demo.md)                  | 独立开发预览、运行前批量编辑、窗口分配与模拟执行                          |
| [43 · 商品管理插件](43-products-plugin.md)                          | 独立商品库、生图整组导入、发布状态与使用窗口历史                          |
| [44 · Ecom Agent 架构与执行](44-sales-agent-architecture.md)        | v2 工作台、LangGraph、Rust 任务协调、分配、结果核对与插件协作             |
| [45 · Ecom Agent 实施审计](45-sales-agent-implementation-audit.md)  | 实施计划逐项核对、独立审查问题、修复进度与验收边界                        |
| [46 · Ecom Agent 操作与恢复](46-sales-agent-operations.md)          | 草稿模板、运行前检查、人工接管、审查、用量、通知与历史保留                |
| [47 · Vinted 业务流程方案](47-vinted-business-workflows.md)         | 执行前审核、页面分类优先、账号资料与确定性上架工具                        |
| [48 · Vinted 分类数据](48-vinted-catalog-data.md)                   | 美国目录清洗已完成；本地兜底、字段、版本与重建方法                        |
| [49 · Vinted 账号读取工具](49-vinted-account-read-tools.md)         | 主页、商品分页、余额、收款信息、窗口网络与受控回填                        |
| [50 · 插件本地开发](50-local-plugin-development.md)                 | 源码与发布目录、公开契约、开发监听、对象存储和独立应用 CI                 |
| [51 · 场景重建与做旧](51-ai-reconstruction-and-photo-aging.md)      | 独立做旧档位、商品风格重建、自然卖家英文与任务持久化                      |
| [52 · 插件返回与关联确认](52-plugin-navigation-and-safe-actions.md) | 页面状态保留、返回历史、隐藏轮询与账号关系操作确认                        |
| [53 · 第一方插件卡密授权](53-plugin-card-licensing.md)              | 12 个付费第一方插件的 Worker SKU、设备租约与宿主门禁                      |
| [54 · AI 生图 EXIF 模板](54-ai-image-exif-template.md)              | 可选相机字段、JPEG 后置处理与 IMG 文件名                                  |
| [55 · 插件与插件仓库规范](55-plugin-and-marketplace-standard.md)    | 插件 manifest、签名目录、市场授权和发布步骤                               |
| [56 · 账号池与实体引用](56-generic-account-pool-plugin.md)          | 零硬编码动态平台/字段引擎、跨插件统一实体暴露与 ShardX 共享引用组件       |
| [57 · 虚拟卡插件](57-virtual-cards-plugin.md)                       | 全明文虚拟卡与账单地址管理、卡 BIN 筛选、无侧栏单字段直拷与智能导入       |
| [58 · 同步与协作服务端](58-sync-server.md)                          | 自托管零证书 TLS 1.3 双空间同步服务端、多工作区/插件通用存储与 CAS        |
| [59 · 脚本任务中心](59-script-tasks.md)                             | 插件中心独立脚本任务 Tab、受控 CDP 独占租约、跨插件取数与脱敏运行台       |
| [60 · 通用工作台 AI 助手](60-workbench-ai-assistant.md)             | 独立 SQLite、受管 Node AI Worker、三级审批、浏览器网页直控与外部 MCP 挂载 |
| [61 · Vinted API 协议规范](61-vinted-api-protocol.md)               | US 站实测域名、Session Cookie/JWT 生命周期、直连协议与待抓包未知项        |

## 多浏览器重构

- 命名 Profile 模板（2026-11-25，源码接入，**仅 ShardBrowser Workspace**）：
  按 Workspace 隔离保存可复用设置、Folder、标签、指纹来源和额外启动参数；默认
  模板用于新建 Profile，新建表单可逐次选择任一模板并“另存为模板”。其他接入不显示
  模板组，后端拒绝跨 Provider 使用模板。HTTP/MCP 已提供模板管理、从模板创建、
  按 OS 回退和标签失败重试补偿；真实运行验收仍待完成，
  详见[浏览器接入](05-browser-integration.md)。
- 跨 Workspace Profile 复制（源码接入）：支持 **CloakBrowser ↔ ShardBrowser** 双向及同引擎复制，
  代理、Folder 与标签跟随；目标按各自能力转换指纹或生成新种子，可选离线复制便携 Cookie，扩展和站点存储延后。
  详见[浏览器接入](05-browser-integration.md)的对应章节。源码接入不等于真实联调已通过。
- 内置支付连通性验证（源码接入）：支持在代理库批量选择代理执行快速隧道探测（Stripe / PayPal 关键域名 `HTTP CONNECT`、`SOCKS5` 与代理认证/403 诊断），以及在全 Workspace（AdsPower、BitBrowser、CloakBrowser、AliasMode、ShardBrowser、Camoufox）对任意未加锁 Profile 执行快速路径验证与可选 Chromium CDP 实时 Stripe Payment Element 表单实测；结果剥离代理认证凭据。源码接入，尚未完成全部真实商户结账与远程真机回归。
- Raccoon 窗口助手内置诊断与支付检测（v0.3.0，源码接入）：`extensions/raccoon-companion/` 在保留零指纹 MV3 约束与 `connect-src 'none'` 策略下，完整迁移 `who-are-you`（136 项探测、15 项伪装一致性检查与 `A+`–`F` 评分、4 项协议检查、自然语言画像、目标地区清单、7 环指纹稳定性/历史趋势、OpenRTB 预览及全部交互式测试）并整合支付连通性验证（Stripe / PayPal 快速隧道与 CDP 表单实测），所有出网探测统一经 Native Messaging 由 Rust 宿主按 Profile 精确代理执行。详见[浏览器接入](05-browser-integration.md)。源码接入，待 Rust 编译与实机浏览器联调验收。
- [Raccoon 内部自动化与多 Browser Provider 实现方案](superpowers/specs/2026-11-18-raccoon-internal-automation-design.md)：
  已确认并完成本轮源码接入，沿用 ShardBrowser 自动化界面、Rust runner、CDP 和 WASM 机制。
  Provider 能力适配、Workspace 隔离及恢复逻辑的交付状态见
  [实施记录](superpowers/plans/2026-11-18-raccoon-internal-automation.md)。
  Rust 编译、真实 Provider、重启及双平台验收仍待完成。
- [desktop-v2 前端与原生接入说明](../apps/desktop-v2/README.md)：
  `0.2` 唯一桌面前端目录、ShardX UI Kit 基线、各 Provider / 自动化 / 插件面板源码接线与验证边界。
- [Raccoon 0.2 浏览器接入重构方案](superpowers/specs/2026-11-17-raccoon-02-provider-architecture-design.md)：
  新分支重写工作台领域核心和页面；AdsPower / 比特浏览器为默认接入，两个
  受管内核由实验室维护。0.2 不读取 0.1 数据，旧数据以后由独立脚本迁移。
- [`chrome://raccoon` 内置启动页规格](superpowers/specs/2026-11-24-raccoon-webui-start-page-design.md)：
  当前内核只注册 `chrome://shardx`；新 host、资源包、签名和双平台验收属于
  内核供应方的未实施工作，不能用本地 HTTP 页面替代。
- [Raccoon 0.2 跨平台界面重构方案](superpowers/specs/2026-11-17-raccoon-02-native-interface-design.md)：
  参考用户提供的 AliasMode 页面结构，定义窗口、设置、插件与 macOS/Windows
  系统交互的设计方向；尚未实施。
- [Provider 工作台重构草案](superpowers/specs/2026-11-17-provider-workbench-design.md)：
  历史草案，0.1 数据兼容与旧 AliasMode Local API 保留建议已被 0.2 方案取代。
- [AliasMode Chromium 直管内核技术细节](superpowers/specs/2026-11-17-aliasmode-managed-chromium-design.md)：
  下载、启动与版本固定的技术参考；产品定位以 Raccoon 0.2 方案为准。
- [多指纹浏览器接入重构](superpowers/specs/2026-11-10-multi-browser-provider-design.md)：
  统一接口、窗口 Tabs、作用域、持久化操作和验收边界；已获批准并实施。
- [实施计划](superpowers/plans/2026-11-10-multi-browser-refactor.md)：任务清单、删除旧兼容路径的补充约束和真实验证记录。

## 界面规范

- [Raccoon 插件中心设计规范](superpowers/specs/2026-11-18-raccoon-plugin-center-design.md)：
  定义 desktop-v2 插件目录、商店、授权、表格、弹窗和状态语言，并给出旧版
  `plugins-page.tsx` 对齐 ShardBrowser 设计语言的迁移规则。
- [插件自主声明导航图标方案](superpowers/specs/2026-11-19-plugin-navigation-icons-design.md)：
  插件内部维护静态路径，宿主统一校验和侧栏渲染；当前为待确认方案，尚未更改图标契约。
- [插件侧栏暴露项与快捷操作规范](superpowers/specs/2026-12-20-plugin-sidebar-quick-items-design.md)：
  定义 `ui.sidebarPanel` 声明式契约（`toggle` / `metric` / `action` / `link` 四类受控原语）、13 个第一方插件暴露项规划与按需轮询/权限边界；公共契约、Rust 清单校验源码、通用渲染器与 3 个标杆适配已落地源码，Rust 编译与实机验收待完成。

## Vinted 业务工具重构方案

- [业务流程](47-vinted-business-workflows.md)：当前工具执行、无浏览器内容准备及未接入能力。
- [技术设计](superpowers/specs/2026-11-14-vinted-listing-tools-design.md)：
  已批准的无浏览器内容准备、页面分类优先与本地兜底、账号回填、固定工具及提交恢复约束。
- [账号读取工具](49-vinted-account-read-tools.md)：用户补充的四个接口、字段投影与财务跨域边界。

## 工作台 AI 助手

- [60 · 通用工作台 AI 助手](60-workbench-ai-assistant.md)：
  M1–M5 源码与本地单测已完成落地（`v2/assistant.sqlite`、跨模块共享租约、36 项工作台与 18 项浏览器网页工具、三级审批与人工接管、外部 MCP Server 挂载及 `desktop-v2` 双入口/浮窗/设置页）；Rust 编译/测试、桌面打包与真实 LLM/CDP/MCP 实机联调待 CI 与实机验收。
- [Raccoon 通用工作台 AI 助手设计方案](superpowers/specs/2026-12-16-raccoon-workbench-ai-assistant-design.md)：
  完整架构设计规格与验收矩阵参考。

## 阅读与维护

开发先读产品范围、系统架构、开发规范与 `apps/desktop-v2/README.md`，再读所改模块（`11-demo-pages.md` 保留为 `0.1` 历史页面对照）。
当前源码状态、单元测试/受控 IPC 检查与真实厂商/实机验收必须分别表达，不能以源码接线或规划代替实机验证。
`contracts`、`plugin-contracts`、`plugin-sdk`、`browser-runtime`、`shardx-sdk` 与 `automation-mcp` 按公开边界使用；`browser-runtime` 健康协议未直接接入页面。
Manager 只作参考，不成为依赖；既有上游证据不等于本产品测试结果。
窗口导入导出和设备同步共用加密快照，导出前必须关闭选中的窗口；
同机副本、跨设备首次同步与显式覆盖的标识规则见[窗口加密迁移](28-window-transfer.md)。
质量矩阵由主线填写真实检查，不虚构通过状态。
根开发入口见[项目说明](../README.md)，`0.2` 桌面前端入口见[desktop-v2 说明](../apps/desktop-v2/README.md)。
