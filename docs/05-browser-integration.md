# 浏览器接入契约

## Raccoon 内部自动化源码接入（2026-11-18）

自动化复用固定上游 ShardBrowser `99e780e2` 的项目页面、步骤库、画布、
实时浏览器、模块管理和 Fleet。原生路径通过 `raccoon/automation` adapter
调用 `browser_automation_*`，所有请求显式携带 `connectionId`。Rust 的
`core/automation` 持有项目、运行快照、步骤意图、资源租约和恢复记录，执行器
采用上游 Rust runner、CDP、Wasmtime、HTTP 指纹客户端和数据库步骤实现。

Provider 通过 `automation_cdp` 提供经校验的运行实例。ShardBrowser 使用其
Motion、Traffic、Script 原生扩展，其他 Chromium 在协议能力核验后映射标准
Input、Runtime、Network/Fetch。标准输入的轨迹与节奏按其实际行为呈现。
AliasMode Firefox 与 Camoufox 基于 Firefox 引擎，不暴露 Chromium CDP，`automation_session`
明确返回 `unsupported`；缺少代理热切换
或商业代理服务的步骤返回明确错误。必需代理解析失败阻断操作。

自动化与现有生命周期服务共用 Profile 控制租约，后台运行按连接和运行 ID
隔离。结果未知时保留原步骤与操作身份，暂停核对，确认后再解释分支。工作台
切换清理预览控制与临时界面状态，后台运行继续由 Rust 持有。

本地 HTTP 服务使用 Axum 和 Bearer JWT，默认关闭，用户在 API 设置中显式
启用，仅绑定 `127.0.0.1`。MCP 导出包通过同一服务管理自动化项目和模块。
源码接入、受控前端检查与真实 Provider 验收分别记录，当前验证边界见
[质量记录](09-quality-and-testing.md)。完整设计见
[内部自动化方案](superpowers/specs/2026-11-18-raccoon-internal-automation-design.md)。

## desktop-v2 ShardBrowser 接入（2026-11-18）

v2 原生入口通过 Raccoon adapter 调用 `browser_connection_*`、
`browser_window_*`、`browser_folder_*` 和 `browser_operation_*`。
实验室的 ShardBrowser 启用开关采用草稿与保存栏，内核清单、静默更新及删除直接
调用 Rust 内核服务。Profile 的创建、编辑、详情、启停与删除复用原版表格和
UI Kit 弹窗框架；Workspace 由已配置连接读取，以 connectionId 隔离。
创建操作 ID 在一次提交期间固定，结果未知时核对持久操作，应用重启后仍可恢复。
`browser_operation_get` 可读回明确失败或已提交的单条操作。
Folder 使用 UUID 及连接范围，新数据库 schema 为 4。

原生开发入口使用 `apps/desktop/src-tauri/tauri.v2.conf.json`，0.1 默认发行
脚本仍使用旧前端。普通浏览器在原根地址进入明确标注的样例预览。
受控 Raccoon IPC 的前端生命周期测试已执行；Rust 编译、真实内核、代理、
原生重启及 Windows 验收尚待完成。实际检查见质量记录。

## ShardBrowser 直接内核接入（0.2 开发中）

实验室中的 ShardBrowser 由 Raccoon 管理，不安装或调用 ShardBrowser Launcher。
Rust `ShardBrowserProvider` 通过本地适配的 MIT `shardx` SDK 创建持久身份并
启动 Chromium：工作台普通人工点击启动走纯人工路径（`cdp = false`，不传
`--remote-debugging-*` 与 `--shardx-automation`，通过进程命令行身份 +
`SingletonLock` 锁文件探活，运行收据 `port = 0`）；仅在自动化任务、无头启动、
同步组或自动化 HTTP 接口显式需要时按需开启 loopback CDP 与 `--shardx-automation`。
每个窗口的独立 profile 位于 Raccoon
受管目录，SDK 下载的版本位于独立内核目录。新建窗口从已安装版本选择，
绑定之后固定版本和 profile；普通启动不查询或安装新内核。
SDK 源码位于 `packages/shardx-sdk/`，保留上游 MIT 许可，添加了本机固定
内核入口和严格代理出口查询。下载二进制不包含在源码仓库中；用户已确认
取得内核集成许可，但发行时仍须独立留存许可范围及对应产物的授权证据。

创建、启停、删除和 Agent CDP 走统一 `BrowserProvider`。创建收据在窗口目录，
并绑定原始 profile 文件摘要；
运行收据保存 PID、可执行路径及按需启用的 CDP 调试端点（纯人工模式 `port = 0`）；
跨应用启动后须核对进程命令行与 `SingletonLock`（人工模式）或调试端点（自动化模式），
无法确认时报告 `unknown` 并阻止重复启动；纯人工模式运行期间若请求自动化会话或
CDP 地址将明确返回 `unavailable`。
代理出口查询失败时阻断启动，不允许通过直连查询填充身份数据。
不支持接管 Launcher 里已有的环境、加密导出和跨设备同步。
当前源码尚未运行 Rust 编译、安装、代理实测或 Windows/macOS 真机启动；
SDK 内核下载现读取 Raccoon 应用代理设置，手动/系统代理无法解析时不回退直连。
该下载链路仍须使用真实网络进行验证。
ShardBrowser 与 CloakBrowser 的实验室页面共用静默版本判定：本机已安装版本达到
最新版本时只显示“已是最新版本”，不显示下载入口；低于最新版本时才自动后台下载，
不要求用户检查或指定版本。旧桌面入口和 v2 都在应用壳中启动更新器，页面只消费
状态；检查失败、未激活和下载失败分别保留真实状态。完整规则见
[浏览器内核](27-browser-kernels.md)。

受管 Chromium 扩展库（ShardBrowser、CloakBrowser 与 AliasMode Chromium 共用，扩展包文件统一落盘在 `v2/extensions/` 与全局表 `browser_extensions` / `browser_extension_updates`，各 Workspace 的 `auto_add` 与 `folder_ids` 规则保存在 `browser_extension_workspace_rules` 并从旧 `v2/shardbrowser-extensions/builtin-shardbrowser/` 与旧表幂等迁移；书签继续按 `connection_id` 存储在 `shardbrowser_bookmarks`，在启动前写入对应 Chromium Profile 的 `Default/Bookmarks`；AliasMode Firefox、Camoufox、比特浏览器与 AdsPower 均不启用）内置 `raccoon-companion`（`extensions/raccoon-companion`）MV3 扩展：
启动或读取扩展库时自动写入受管目录并标记 `source: builtin`（扩展库页面带「内置」标识且禁止移除，新建与存量 Profile 均不默认勾选，须按 Profile 显式开启）。勾选该扩展的受管 Chromium Profile 启动时，Rust `companion_bridge` 生成单次会话 256 位鉴权令牌并写入 `<user-data-dir>/NativeMessagingHosts/com.raccoon.companion.json`，通过 `chrome.runtime.connectNative` 管道读写当前窗口资料、代理配置（全局代理库 / `studio.proxy-pool` / 手动代理 / 直连及换 IP）与所有声明 `ui.profileTable` 的插件面板（账号池、虚拟卡、Vinted 账号池等）。扩展不含 `content_scripts`、`host_permissions`、`web_accessible_resources`、固定公钥或 `chrome_url_overrides`，CSP 固定 `connect-src 'none'`，人工启动仍保持 `enable_cdp = false` 与 `--proxy-bypass-list=<-loopback>`；输入 `chrome://raccoon` 由扩展捕获跳转至全屏页，工具栏按钮打开 `chrome.sidePanel` 侧边栏。Rust 编译与双平台实机浏览器联调仍待独立验收。

> 0.2 重写分支现状：新工作区会自动建立常开的 `builtin-bitbrowser` 接入；
> 比特浏览器是默认 Provider，实验室只管理其他实验接入。实验室中的
> CloakBrowser 开关通过原生命令持久化连接启用状态，激活码与内核维护移入实验室；
> 关闭前须确认该接入所有窗口均已停止；无法观察或仍在运行时拒绝关闭，
> 关闭不会删除已有窗口资料。普通连接表单和列表仅显示 AdsPower / 比特浏览器。
> 普通连接激活命令不能启用实验接入；实验接入由实验室专用命令控制。
> 设置页的实验室标签默认隐藏；在侧边栏连续点击版本号六次后才显示标签（移除程序化跳转自动解锁旁路），解锁状态仅控制标签显隐。
> 实验室受管接入（`CloakBrowser`、`AliasMode`、`ShardBrowser`、`Camoufox`）统一受独立于插件商店的实验室门禁服务
> （`apps/lab-license-worker` / Rust `core/laboratory_gate.rs`，`RLAB-` 验证码在线签名租约，详见[卡密与实验室门禁](53-plugin-card-licensing.md)）约束：未激活或到期时，Rust 阻断启用受管接入、
> 检查/下载内核、创建/编辑/启动 Profile 与获取自动化会话，连接探测返回不可达原因，但保留已有数据并允许停止、删除及关闭已启用接入；
> `CloakBrowser` 在实验室门禁之外仍须单独保存其官方激活码。
> 发行资源缺少浏览器 runner 不阻断外部接入及插件宿主启动，
> 激活码验证、内核维护、受管浏览器执行与外部 CDP 自动化在调用时各自报告该资源缺失。
> 旧 AliasMode 桌面 Local API 实现已移除；受管 AliasMode Chromium / Firefox 采用独立
> 内核目录与 Provider，从官方发行包检查、下载并校验 SHA256。下文“内置接入自动建立”“AliasMode
> Local API 可连接”等描述仅适用于 0.1 历史行为，不能作为 0.2 功能承诺。
>
> `apps/desktop-v2` 的实验室已经接入 CloakBrowser 的启用开关、明文激活码回显与校验、
> 内核自动更新状态/删除、Profile 创建/编辑/启停/删除、Folder、标签、备注和代理。
> CloakBrowser Workspace 复用 ShardBrowser 的大型 Profile 表单、标签栏、属性行和保存栏，
> Basics 保留名称、Folder、标签、颜色和备注，再接固定内核与起始地址；
> Fingerprint 沿用 ShardBrowser 指纹标签的分组标题、字段网格和帮助文案，
> 容纳指纹种子、尺寸、时区、语言和代理出口匹配（含 WebRTC IP）；
> CloakBrowser 新建和编辑独立准备表单，不调用 ShardBrowser 配置或指纹库，
> 新建弹窗不显示指纹库空状态；编辑直接读取该 Profile 的固定内核版本；
> 侧边栏仅隐藏属于 ShardBrowser 的指纹入口，开放书签与全局扩展库（表单含 Extensions 标签页，Profile 扩展选择写入顶层 `extension_ids` 并在启动时与手动 `extensionPaths` 合并，同时应用本 Workspace 书签），Profile Peek 仍不显示 ShardBrowser 指纹区。
> Profile 绑定内核与种子后不变，
> 克隆会生成新的 Raccoon UUID 和种子。CloakBrowser 普通人工点击启动通过
> `openManualProfile` 直接拉起固定内核二进制（不挂载 Playwright，不传
> `--remote-debugging-*` 与 `--enable-automation`，以 `PID + SingletonLock` 探活），
> 仅在自动化任务、无头启动或自动化接口请求时按需建立 Playwright 调试上下文；
> 启动前写入本地会话收据，
> 重启后可核对浏览器与运行组件的归属，并从 Profile 行结束残留会话。双平台实机验收仍待执行。

## 比特浏览器默认接入（0.2 开发中）

比特浏览器是 0.2 的默认 Provider。空白数据库在 `ConnectionStore` 初始化时
写入固定的 `builtin-bitbrowser` 连接，默认指向 `http://127.0.0.1:54345`，
保持启用和已确认；重新打开应用会恢复其启用状态，但保留用户改过的本机地址、
名称和默认分组。它不出现在实验室的启停开关里，实验室仍只显式启用
CloakBrowser、AliasMode、ShardBrowser、Camoufox 等实验接入。当前接入不要求
`x-api-key` 鉴权。

- **本机端口可改与自动探测**：设置页「常规 → 默认浏览器」与离线引导均支持直接输入
  端口号（如 `54346`）或 loopback 地址保存，也支持 `browser_bitbrowser_detect_endpoint`
  自动探测（读取比特浏览器本机 `config.json` 配置端口并扫描 `54345–54348`、`54442`
  候选回环端口，通过 TCP 快速连通与 `/health` + `/browser/list` 双重核验后自动更新）。
  本机 API 不可达时探测返回 `connected: false` 的普通状态，不把已保存的 Workspace
  当成损坏；`browser_bitbrowser_launch` 启动官方客户端期间亦会轮询候选端口。
- **比特分组与左侧边栏文件夹双向同步**：`groups` 表通过可选 `provider_group_id`
  绑定比特浏览器 `/group/list` 分组，仍以 Raccoon UUID 作为主键并保留本地颜色与图标；
  比特离线时保留本地已同步文件夹。`browser_folder_list` 与 `browser_workspace_poll`
  自动拉取分组变更并按远端 `groupId` 同步已接入 Profile 的所属文件夹（用户在 Raccoon
  显式移回「全部配置」时记录 `ungroupedRemoteGroupId`，避免轮询回弹，直到用户在比特内
  改到其他分组）。在 Raccoon 新建、改名、删除文件夹或拖拽/编辑移动 Profile 文件夹时，
  同步调用 `/group/add`、`/group/edit`、`/group/delete`（删除前将组内剩余远端环境移至
  回退分组）与 `/browser/group/update`；在指定文件夹内新建 Profile 时直传对应远端 `groupId`。
- **已有环境按分组筛选与一键全量同步**：接入弹窗展示远端分组标签与按分组筛选，并支持
  `browser_window_sync_all` 一键拉取全部未接入环境及其分组归属。
- **指纹、Cookie、CDP、无头与窗口编排**：创建使用 `/browser/add`，未指定文件夹时按
  默认分组、已有 `Raccoon` 分组、首个可见分组或新建 `Raccoon` 分组落位。指纹表单覆盖
  平台身份、内核类型/版本、UA、系统、语言、WebRTC、地理位置、HTTPS 错误、GPU、CPU、
  内存、分辨率与窗口限制、缩放、噪声、端口保护、设备信息、TLS、插件指纹、启动参数和
  每次启动随机指纹；编辑经 `/browser/update/partial` 仅提交变化项。现已接通：
  - Cookie JSON 导入/导出与清理（运行中经 `/browser/cookies/get`、`/browser/cookies/set`，
    已停止经 `/browser/detail` `cookie` 字段与 `/browser/update/partial`，清理经
    `/browser/cookies/clear`）；
  - 运行中 CDP 调试地址读取/复制与显示窗口（经 `/browser/ports` + `CdpEndpoint`）；
  - 无头启动（`/browser/open` 传 `args: ["--headless"]` 与 `ignoreDefaultUrls: true`）；
  - 多窗口宫格/对角线自动排列（`/windowbounds` `box` / `diagonal`）；
  - 异常关闭状态重置（`/browser/closing/reset` 并收敛本地待确认启停操作）与缓存清理
    （`/cache/clear`）。
    比特浏览器仍不使用 Raccoon 指纹库或数字种子，侧边栏不显示 ShardBrowser 专属的指纹、
    书签和扩展入口。源码与受控 mock 单元测试已完成，Rust 编译与真实比特客户端双平台联调待验收。

## AliasMode Chromium / Firefox（0.2 源码已接入）

实验室使用 CloakBrowser、AliasMode、ShardBrowser、Camoufox 标签页；AliasMode 保持单一
Workspace（`builtin-aliasmode-chromium`，显示名 `AliasMode`），在实验室与创建 Profile
表单内统一管理 **Chromium** 与 **Firefox** 双引擎。新建 Profile 表单顶部提供显眼的
双引擎单选卡片（默认 **Chrome（Chromium）**），创建后引擎与内核版本固定不可更改；
两个引擎的已安装版本均可从实验室删除，存在窗口绑定或待确认操作时由后端阻止删除。
页面不显示本机缓存目录。AliasMode Chromium 官方仓库明确说明发行版基于 Apostate 并对
Chromium 打补丁，不是原版 Chromium。

- **双引擎内核与按需跨系统字体包**：
  - `aliasmode_kernels.rs` 通过 `NetworkProxyStore`（代理不可用时严格阻断，不回退直连）
    分别查询 `aliasmode/aliasmode-chromium` 与 `aliasmode/aliasmode-firefox` 官方
    GitHub Releases，支持 **macOS arm64 / macOS x64 / Windows x64**，按数字/SemVer
    比较版本并校验 `SHA256SUMS(.txt)` 或 GitHub `asset.digest`，解压至
    `v2/aliasmode-kernels/` 与 `v2/aliasmode-firefox-kernels/` 并维护可执行文件及
    Firefox `properties.json` 摘要缓存（`OnceLock` `(len, mtime)` 缓存）。支持后台静默
    更新（仅对本机已安装引擎自动拉取更新）、前台抢占准备（`aliasmode_kernel_ensure`）、
    取消下载（`aliasmode_kernel_cancel`）及无绑定校验后的版本删除。
  - `aliasmode_fonts.rs` 管理 Firefox 跨系统伪装所需的按需字体包，固定官方发布
    `aliasmode-runtime-156.0.1-beta.36-r4` 下的 `windows` / `macos` / `linux` 字体包
    SHA-256 与文件数校验，解压至 `v2/aliasmode-firefox-fonts/`。同系统伪装无需下载；
    跨系统伪装可在实验室提前下载，也可在首次启动时由 `AliasModeProvider` 前台自动下载
    并通过 Firefox 沙箱白名单偏好注入给内容进程。
- **确定性身份冻结与双引擎参数隔离**：
  - `packages/contracts` 与 `window_store.rs` 新增 `settings.aliasmode` 结构化配置，
    按引擎严格区分字段：Chromium 支持本机真实指纹（`--fingerprint=host`，与其他伪装项
    互斥）、GPU 模式（`auto / host / anchor` 及 6 个官方硬件锚点）、自定义 GPU Vendor /
    Renderer、设备内存、画布/WebGL/音频噪声、WebRTC IP / UDP 策略、屏蔽回环端口、本地
    解压 Chrome 扩展目录与额外启动参数（屏蔽 `--aliasmode-` 受管前缀）；Firefox 支持
    WebGL Vendor/Renderer、设备像素比、WebRTC 策略、DNT 与拦截多媒体（拒绝
    `extraLaunchArgs` 与 Chromium 专属字段）。
  - `aliasmode_identity.rs` 在创建 Profile 时冻结 `frozen-identity.json`（含主机 GPU
    家族适配、Intel Mac 规则、Windows 上拒绝 Chromium 伪装 macOS、1–5 km 确定性地理
    偏移与 1024 px 最小窗口下限），Firefox 路径在创建与启动前对照该版本 `properties.json`
    （附带 `engine/159-port` 内置回退 schema）完成键名与类型校验，过滤已移除与已弃用键。
- **启动、代理防泄漏、CDP 与自动化边界**：
  - Chromium 启动按官方 Apostate v159 约定注入 `GOOGLE_API_KEY` /
    `GOOGLE_DEFAULT_CLIENT_ID` / `GOOGLE_DEFAULT_CLIENT_SECRET=no`、`TZ`、合并 DBSC /
    Dice `--disable-features`、窗口标题标签（`--aliasmode-window-label`）与缓存上限；
    普通人工启动不传 `--remote-debugging-*`（收据 `port = 0`，以 `PID + SingletonLock`
    探活），仅在无头启动（`--headless=new`）、自动化任务或按需调用 `copyCdp` /
    `showWindow` 时开放 loopback CDP。
  - Firefox 启动写入受管 `user.js` 与纯 ASCII `\uXXXX` 转义并按 2047 字节切分的
    `CAMOU_CONFIG_n` / `CAMOU_PREFS_n`（含官方 `firefoxStartupPrefs`、`personaOsPrefs`
    与跨系统字体包沙箱白名单）；Chromium 与 Firefox 均支持 `socks5` / `socks5h` 及带认证
    HTTP 代理经本地 loopback HTTP 中继转发，并统一接入共享 `core/browser/proxy_geo.rs`
    （经 `shardx::geo_check_via_with_requirements` 强制 `socks5h://` 远端 DNS、优先读取全局
    `geo_custom_url`、并发竞速 `ip-api.com` / `ipapi.co` / `ipwho.is` / `get.geojs.io` /
    `api.ip.sb` 且支持取消与按需校验时区）；代理缺失、HTTPS 上游认证代理或出口验证失败时均阻断启动。
    应用退出时中继停止，仍存活的浏览器重开 Raccoon 后可停止但需重启以恢复中继联网。
  - **Firefox 自动化预留占位**：AliasMode Firefox 当前仅用于人工启停与浏览，不暴露 CDP；
    `automation_session`、`start_profile_headless`、`cdp_info`、`profile.copyCdp` 与
    `profile.showWindow` 均明确返回不支持，后续视需要再单独扩展非 CDP 自动化方案。
  - **书签与全局扩展库（仅 Chromium）**：AliasMode Workspace 开放书签（按 `connection_id` 独立管理）与全局 Chrome 扩展库（共享 `v2/extensions/` 包文件，独立维护本 Workspace 的自动添加与 Folder 规则）；Chromium Profile 表单提供 Extensions 标签页，启动前自动写入 `Default/Bookmarks` 并把已选扩展目录与手动 `extensionPaths` 合并传入 `--load-extension`（选中 `raccoon-companion` 时同步准备 Native Messaging 桥接）。AliasMode Firefox Profile 明确排除在外：表单隐藏 Extensions 标签页、后端及 SQLite 触发器拒绝为 Firefox 写入 `extension_ids`，启动 Firefox 也不应用 Chromium 书签。
  - **当前验证边界**：源码接入、契约 Schema、前后端表单/命令策略/批量模板单测、三语与样式静态检查及
    Rust `rustfmt` 已在本地通过；Rust 编译 / `cargo test` / Clippy、官方 GitHub 发行包与
    跨系统字体包真实下载、macOS / Windows 双平台实机启停、书签/扩展在实机 CloakBrowser 与
    AliasMode Chromium 中的加载验收、真实代理流量隔离与重启恢复仍待
    独立验收，不能将源码接入等同于双平台实机验收通过。

## Camoufox 受管 Firefox 内核接入（0.2 源码已接入）

实验室中的 Camoufox 标签页启用 SQLite 中的 `builtin-camoufox` 接入，由 Rust
原生管理内核下载、指纹身份冻结、代理中继与进程生命周期，不引入 Python、FastAPI、
BrowserForge 或激活码。

- **内核与校验**：`camoufox_kernels.rs` 通过 `NetworkProxyStore`（代理不可用时
  严格阻断，不回退直连）查询官方 `daijro/camoufox` GitHub Releases，按 SemVer
  与预发布号（如 `135.0.1-beta.24`、`146.0-beta.25`）比较版本，校验 `SHA256SUMS`
  或 GitHub `asset.digest`，解压至 `v2/camoufox-kernels/<version>/`，并记录可执行
  文件与内置 `properties.json` 摘要（`raccoon-kernel.json`）。支持静默自动更新、
  前台抢占下载（`camoufox_kernel_ensure`）、取消下载及无绑定检查后的版本删除。
- **确定性身份与 `properties.json` 校验**：创建 Profile 时先在
  `profiles/camoufox/.operations/<operationId>.json` 写入持久创建见证，支持超时后
  `reconcile_create` 恢复。`camoufox_identity.rs` 按固定种子与所选操作系统
  （`host / windows / macos / linux`）生成一致的 Firefox UA、`navigator.platform`、
  `oscpu`、WebGL Vendor/Renderer、系统字体子集、音频指标和屏幕参数，写入不可变的
  `frozen-identity.json`，并在创建与每次启动前对照该版本 `properties.json` 做键名
  与类型校验。操作系统、CPU 核数、GPU、内核版本和种子创建后固定；WebRTC 策略、
  Canvas 反指纹、字体间距种子、DNT/GPC、代理、GeoIP、时区、语言、起始页及内置
  uBlock 可继续编辑。
- **代理中继、防泄漏与运行观察**：HTTP 认证代理与 SOCKS5 代理统一经仅监听
  `127.0.0.1` 的本机 HTTP 中继转发（HTTPS 上游认证代理在启动前阻断；必需代理或
  GeoIP 探测失败均阻断启动）；出口 GeoIP 探测复用共享 `core/browser/proxy_geo.rs`
  （强制 `socks5h://` 远端 DNS、读取全局 `geo_custom_url`、多源并发竞速、重试与可取消）。
  启动时维护受管 `user.js` 区段（封堵 WebRTC 本地网卡
  泄漏与 DoH 绕过），并将配置与偏好转义为纯 ASCII JSON 后按 2047 字节切分为
  `CAMOU_CONFIG_1..N` 与 `CAMOU_PREFS_1..N` 环境变量。进程观察同时核对会话收据
  PID 与进程命令行用户目录，仅在确认进程已退出后清理残留 `.parentlock` /
  `parent.lock` / `lock` 锁文件；支持回收站体积统计与数据根目录迁移路径重绑。
- **能力与验证边界**：Camoufox 基于 Firefox，不暴露 Chromium CDP，
  `automation_session` 返回 `unsupported`，复制 CDP 等 ShardBrowser 专属动作保持
  禁用。当前已完成源码接入、前端类型/样式/多语言门禁与模型单元测试；Rust 编译、
  官方包实机下载、双平台启动、代理流量隔离与重启恢复仍待独立验收。

## 0.1 历史实现（以下至“外部连接与能力”均非 0.2 承诺）

桌面窗口统一通过 `WindowService` 管理，按
`BrowserBinding { provider_id, connection_id, profile_id }` 分派到内置 CloakBrowser、
AdsPower、比特浏览器或实验性 AliasMode。Raccoon UUID 是业务窗口和插件关联的 `windowId`，
厂商环境 ID 仅保存在绑定中。`origin: created | attached` 区分创建与接管，
接管不会复制厂商目录，也不会自动启动环境。

内置 Provider 通过受管 Node.js 适配器调用官方 JS 包装层；
外部 Provider 只调用厂商桌面应用的 Local API，不经过内置 SDK、激活码或内核缓存。
`browser_window_create`、`browser_window_update`、`browser_window_start` 等命令
共用统一 DTO，不保留旧 `profile_*` 命令别名。

## 外部连接与能力

0.2 普通浏览器接入仅提供 AdsPower 和比特浏览器，其中比特浏览器是常开默认接入，
空白安装也会建立固定连接；CloakBrowser 只在实验室
显式启用，启停不删除已保存的窗口。AliasMode Chromium 在实验室启用、
下载内核后可创建独立窗口；旧 AliasMode Local API 不再使用。外部接入一次「连接并启用」完成
保存、实时探测、范围确认和启用。
AdsPower 默认地址为 `http://127.0.0.1:50325`，比特浏览器为 `http://127.0.0.1:54345`；
地址、连接名称和默认厂商分组折叠在「更多设置」，只有 AdsPower 展示可选 API Key。
外部浏览器仍需在官方应用中登录并开启本机 API；比特浏览器未运行时由工作台引导启动，
不会静默直连或伪造空环境列表。
当前 AdsPower 和比特浏览器探测都返回空 `scopeId`；
连通成功和用户填写的说明都不能证明稳定的厂商账户身份。
保存连接、应用重启或外部观察失败后需要重新确认，确认前阻断写操作。
切换账户或工作区应新建连接，历史窗口不改绑；同一 Provider 同时只启用一个连接。
原「账户 / 工作区名称」是本机手工标记，并非厂商登录信息，界面不再要求填写。
新连接内部以连接名称建立标记；既有标记与已绑定窗口保持不变。
检测失败保留已保存的连接 ID 供重试；配置未改变时只做重新确认，
已启用连接不重复激活，避免待处理操作阻止账户确认与操作恢复。

API endpoint 只接受 loopback HTTP(S) 根地址，不接受凭据、查询或 fragment。
请求固定到校验后的 loopback 地址，拒绝重定向、绕过应用/系统代理，并禁用自动重放。
AdsPower 支持可选 Bearer API Key；当前比特浏览器适配器不接受 API Key 配置。
发现环境和厂商分组使用 `browser_profile_discover`、`browser_group_list`，
接管使用 `browser_window_attach`；Raccoon 分组关系与厂商默认分组不是同一概念。

| 能力                       | 内置 CloakBrowser            | AdsPower                        | 比特浏览器                           |
| -------------------------- | ---------------------------- | ------------------------------- | ------------------------------------ |
| 创建、启动、停止、删除环境 | 受管实现                     | 已有 Local API 适配，待真实验收 | 已有 Local API 适配，待真实验收      |
| 接管已有环境               | 不提供外部接管               | 按连接发现并登记                | 按连接发现并登记                     |
| 编辑厂商配置               | 支持受限配置，身份字段不可变 | 未验证，不可用；在厂商应用编辑  | 支持表单映射的指纹字段，未知字段保留 |
| 插件代理                   | 原生解析并在失败时阻断       | 未验证，不可用                  | 已有映射路径，待真实验收             |
| 指纹种子                   | Raccoon 数字种子，创建后固定 | 厂商管理，不接受 Raccoon 种子   | 厂商管理，不接受 Raccoon 种子        |
| 内核选择                   | 完整包版本，创建后固定       | 厂商管理                        | `coreVersion`，创建后固定            |
| 加密导出与同步             | manifest3 内置快照           | 不支持                          | 不支持                               |

以下为 0.1 AliasMode Local API 历史设计，0.2 已删除此适配器，不能作为当前
接入或自动化能力使用。旧 Provider 使用其 [Local API OpenAPI](https://github.com/aliasmode/aliasmode/blob/main/docs/public/local-api.openapi.json)，
默认地址为 `http://127.0.0.1:50400`。本机需先运行官方应用及 API；不接受 API Key。
支持默认指纹的 Chromium 直连环境创建、启动、停止、删除，以及运行中 CDP 的 Ecom Agent
自动化。创建通过持久操作标记和 `user_id` 回读确认，缺少稳定 `created_time` 时保留不确定
操作，避免将未知环境绑定为已确认。删除前后核对身份、停止状态、`deleted/locked`
回执及环境列表；失败或超时保留恢复入口，不盲目重试。
不支持接管已有环境、厂商配置修改、手动或插件代理、自定义时区/语言/尺寸/起始地址、
指纹种子、内核版本选择和加密转移。官方列表 API 不提供代理详情，因此无法验证用户
在 AliasMode 应用内事后修改的代理；本接入不能承诺实际流量始终直连，也不能用它
执行要求必需代理的窗口。此路径仅有受控 mock API 测试，未在真实 AliasMode、代理或
Windows 上完成验收，不把实验性接入描述为已完成真实环境验证。

AdsPower 的 `update` 和 `proxyPlugin` 能力均已在适配器关闭，
不能因通用接口存在这些字段就将其显示或承诺为可用。
编辑与插件代理须在真实验证完成后才能开放，不能通过覆盖完整指纹来实现未经验证的更新。
通用能力字段仅描述适配范围，不能替代真实厂商、版本和平台验收。

外部窗口的运行状态来自 Local API 观察。`unknown` 不等于 `stopped`，
`missing` 不触发插件关联删除；断开时保留历史身份，不按名称寻找替代环境。
解除 Raccoon 关联和删除厂商环境分别由 `deleteEnvironment` 表达。
退出或更新 Raccoon 不自动停止厂商环境。创建响应不明时通过持久操作 ID 协调，
不能盲目重试，细节见[核心后端](12-core-backend.md)。

## 内置运行时输入

以下快照、出口匹配、代理桥接和就绪协议仅适用于内置 CloakBrowser。
新建默认请求最新稳定内核，也可选择已安装的完整包版本；
下载、启动和浏览器快照需要内置激活码，内核策略见[浏览器内核](27-browser-kernels.md)。
`CloakBrowserProvider` 持有授权、内核、网络和运行时资源；
`packages/browser-runtime` 包含独立健康协议与真实持久上下文适配器。
`profile-runner` 处理内核准备、清单、授权校验、启动、便携状态校验与导出。
该名称是内部 CLI，不是旧 Tauri 命令兼容入口。

`launch` 和 `snapshot` 的 stdin 直接接收 `WindowRecord` v2：
必须有 `schema_version: 2` 和内置 Provider/连接绑定，`proxy_endpoint` 为整数或 `null`，
`settings` 按当前 schema 校验。`kernel_version` 保存完整包版本，
可选 `provider_config.displayVersion` 单独保存 Chrome 显示版本。
旧记录、缺失字段的默认补写和外部绑定都不能作为运行时兼容输入。
只有既有 SQLite 数据在应用启动初始化时执行一次 SQL 升级，见[本地数据](07-data-storage.md)。

`profile-runner version <binaryPath>` 离线执行指定内核的 `--version`，
以 `{ "version": "...", "binary_path": "..." }` 返回实际显示版本和输入路径。
二进制探测有 10 秒截止，原生调用另设 20 秒上限，不启动 Profile 或访问激活服务。
迁移用它核对本机缓存内核与窗口显示版本，完整内核包修订号另与记录及清单核对。
Manager 只作产品与隔离行为参考，不作为本应用的运行依赖。

## 窗口加密转移的便携状态契约

`profile-runner snapshot <userDataDir>` 从 stdin 首行读取与 `launch` 相同的
`WindowRecord` v2 JSON，核对内置绑定和精确内核后用该内核启动 headless 持久上下文，
调用 `context.storageState({ indexedDB: true, opfs: true })`，
关闭浏览器后仅向 stdout 输出一行：

```json
{ "schemaVersion": 1, "storageState": { "cookies": [], "origins": [] } }
```

主程序在导出或同步的任何运行时、插件和目录操作前检查整批 Provider；
混入任一外部窗口即拒绝整批，不读取厂商目录。
快照 manifest 只接受版本 3，携带 v2 记录和能力快照，旧 manifest 没有导入适配器。
这里的便携站点状态仍为 `schemaVersion: 1`，与 manifest 和记录版本无关。

主程序负责内置原始 `user-data` 目录复制与加密归档。导入主程序将上面的完整对象写入
`<userDataDir>/../portable-state.json`；Node 适配器在下一次正常 `launch` 时读取并恢复，
成功后删除便携状态文件，失败则保留文件并阻断启动。该文件是含会话数据的明文，
仅用于受管 Profile 的导入，不应进入日志、源码或非加密导出文件。
Cookie 由浏览器上下文 API 解密导出并在目标机器重新写入；
不能仅凭复制原始 Cookie 数据库和 `Local State` 承诺跨机器会话可用。
刚导入、尚未正常打开的窗口若再次导出，snapshot 会先离线恢复待导入状态再采集，
并保留该便携文件，直到正常启动成功恢复后再消费，避免将空目录重新导出为空会话。

导入在内核准备、插件检查与文件/SQLite 修改之前，先调用
`profile-runner validate-state <absolute-path> [absolute-path...]`。
命令接受 1–100 个绝对路径，按顺序读取并用恢复路径相同的完整 parser 校验，
每个文件最多 128 MiB；读取期间增长的文件也受相同上限约束。
所有文件有效后仅输出 `{"valid":true}` 一行并以 0 退出。
失败时 stdout 为空、退出码非 0，stderr 仅含
`PORTABLE_STATE_INVALID_ARGUMENTS`、`PORTABLE_STATE_READ_FAILED`、
`PORTABLE_STATE_TOO_LARGE` 或 `PORTABLE_STATE_INVALID`。
该操作不读取 stdin、不加载浏览器 SDK、不启动浏览器或访问授权/网络；
主程序另给校验子进程设置 30 秒上限，避免无效状态在下次启动时才被发现。

Snapshot 从创建上下文时即离线，跳过代理插件解析、GeoIP 与起始地址，
并阻断页面外部请求。Playwright 新建持久上下文不会自动追踪磁盘中已有的 origin；
适配器通过 Chromium 本地 `chrome://settings/content/all` 的站点数据列表发现
已有存储，再以拦截生成的空白文档登记 origin。该 Chromium 内部接口不兼容、
发现不支持的分区存储或 origin 时直接导出失败，不返回缺失存储的成功结果。

恢复使用所固定 Playwright `1.64.0` 的公开
[`context.setStorageState` API](https://playwright.dev/docs/api/class-browsercontext#browser-context-set-storage-state)。
其内部以拦截的空白页面初始化 origin，且绕过 Service Worker，
不向原站点发送初始化请求。保留 IndexedDB 的结构化编码、索引、版本与 OPFS 文件；
未知格式、浏览器拒绝或超时会阻断启动并保留文件，成功完成后才删除。
公开 API 会替换 Cookie 与所涉及 origin 的存储，所以导出同时包含 OPFS。
便携状态不覆盖 sessionStorage、系统密码库、硬件通行密钥或浏览器扩展的私有状态，
也不承诺完整保留 Service Worker 与缓存状态；
不能将原始目录复制描述为这些数据已完成跨机器解密。适配器不新增应用凭据的
Keychain/系统凭据库接入，Chromium 本身的存储行为仍由内核负责。

固定 Playwright 构建的 IndexedDB collector 会遗漏 falsy 值，
且直接 JSON 化非有限数字会改变数据。适配器仍调用公开 `storageState`，
同时通过离线 origin 的 IndexedDB API 读取记录，以 Playwright 支持的
encoded-value 格式补全索引、键和值。覆盖 `0`、`false`、`null`、空键、
非有限数字、Date、BigInt、ArrayBuffer/TypedArray、Map、Set 与循环引用；
Blob、CryptoKey、DataView 等不受该格式支持的类型明确导出失败，不退化成空对象。

历史执行结果统一见[质量与验证](09-quality-and-testing.md)，不作为当前重构的通过记录。
本次文档更新未执行 Rust、真实内核、厂商 API、跨机器或 Windows 登录恢复验证。

## 内置配置来源与映射

配置选项参考 CloakBrowser 官方
[JS README 的 Launch、Persistent Context、Fingerprint Management 部分](https://github.com/CloakHQ/CloakBrowser/blob/main/js/README.md)。
实际接入时必须按选用的 SDK 与二进制版本复核选项。

| 窗口字段           | 官方能力                                                    | 当前处理                                           |
| ------------------ | ----------------------------------------------------------- | -------------------------------------------------- |
| 独立窗口           | `launchPersistentContext({ userDataDir, headless: false })` | 原生 Profile 独立目录，显式打开后启动              |
| HTTP / SOCKS5 代理 | `proxy`                                                     | 手动地址或插件解析；代理失败则阻断                 |
| 出口自动匹配       | `timezone`、`locale`、`--fingerprint-webrtc-ip`             | 在线查询；有代理且未显式关闭时启用                 |
| 时区、语言         | `timezone`、`locale`                                        | 手工覆盖；空值使用在线结果或包装层默认             |
| 尺寸               | `viewport`                                                  | 默认或两个常用尺寸                                 |
| 指纹种子           | `--fingerprint=<seed>`；持久化 profile 会保留种子           | 创建时手填或随机生成于 `10000–99999`，之后不可修改 |
| 起始地址           | Playwright 页面导航                                         | 仅允许不含凭据的 HTTP(S) 地址                      |

`settings.cloakbrowser` 保存 README 列出的单项指纹覆写：平台身份、GPU 厂商、
硬件线程、设备内存、屏幕宽高、平台版本、存储配额、任务栏高度、WebRTC IP、
噪声、第三方 Cookie、SAPI 语音、触摸点数、默认搜索引擎、透明代理及其 DNS、
可移植 Cookie，以及关闭伪装的 `--fingerprint=off`。
单项为空时不生成对应参数，由种子继续提供一致值；只有明确填写的项目才覆写。
官方仍建议把种子作为身份主体，因为任意组合单项可能破坏一致性。

CloakBrowser 的颜色和标签关系复用可选 `settings.shardbrowser._meta`；
该字段对 CloakBrowser 只保存 `navigator.platform` 与 `_meta`，不参与 SDK 启动。
后端草稿校验允许 ShardBrowser 与 CloakBrowser 携带此字段，其他 Provider 仍拒绝。

## 内置代理启动与就绪时序

适配器核对 `--version` 后同时传递绑定路径与 `browserVersion`，
避免 SDK 在只有本地路径时将代理鉴权功能按未知版本处理。
正常代理启动保留完整连接 URL、认证信息与出口自动匹配，不在失败时回退直连。
当前持久字段为 `settings.geoip`，新建默认开启；v2 读取不接受缺失 settings，
直连不进行在线匹配。
适配器通过窗口代理依次请求 `https://ipwho.is/?fields=ip,success,country_code,timezone.id`
与备用 `https://api.ip.sb/geoip`，取得出口 IP、IANA 时区和国家代码；
语言由国家代码经 Node Intl Locale 推断，手工时区和语言优先。
接口不要求用户填写第三方密钥，不使用风险评分阻断窗口。
每个请求最多 5 秒，主接口超时、限流或返回无效数据时尝试备用接口。
两者都不可用时报 `PROFILE_GEO_ONLINE_UNAVAILABLE`；
两次均为代理连接/认证失败时报 `PROFILE_GEO_PROXY_CONNECT_FAILED`。
错误不包含代理凭据，也不会自动切换直连。

请求使用显式 Undici dispatcher，HTTP(S) 和 SOCKS5 均携带窗口代理认证，
不沿用应用代理或开发机的全局 fetch。SOCKS5 将目标域名交由代理解析。
返回 IP 必须有效且非 loopback/未指定地址，自动时区必须可被 Intl 识别。
手工填完时区和语言仍要求在线取得出口 IP，以匹配 WebRTC；
停止或启动超时会取消请求并回收连接。
所有启动入口均显式传 `geoip:false`，包括直连、关闭自动匹配和离线快照；
在线解析完成后将时区、语言和 WebRTC IP 交给最终持久上下文，
不调用 SDK 的 GeoIP 解析、不读取或下载 GeoLite2 数据库。
指纹种子参数保留，现有窗口内核绑定不变。

SDK GeoIP 数据库依赖已从本应用启动路径移除，
`mmdb-lib` 和 `socks-proxy-agent` 不再是应用显式生产依赖，
并通过工作区 `ignoredOptionalDependencies` 排除 SDK 的这两个可选依赖。
SQLite 和迁移契约中的 `geoip` 是当前自动匹配开关，
不表示启用 SDK 数据库功能；页面统一称“出口 IP 自动匹配”。
staging 与安装包 smoke 检查 SDK 的 `playwright-core`，
以及运行时的 `undici`、`socks`，缺失时报 `BROWSER_RUNTIME_DEPENDENCY_MISSING`。
SDK 启动阶段保留 60 秒上限及网络取消信号，迟到的上下文也会关闭。
适配器在 SDK 启动失败时也会关闭 stdin 读取器，防止已报错的子进程继续等待输入，
使原生窗口持续显示启动中直至外层 120 秒超时。

时区、多语言列表与明暗色偏好经 SDK `cloakbrowser@0.7.3` 的 `timezone`、
`locale`（含 `--lang` 与 `--fingerprint-locale`，支持逗号分隔多语言）及
`colorScheme` 统一传递，适配器不再重复拼装同名参数；屏幕宽高成对输出
`--fingerprint-screen-width` / `--fingerprint-screen-height`；有头模式显式传
`viewport: null`（避免触发可被检测的 CDP `Emulation.setDeviceMetricsOverride`），
旧窗口视口预设仅转换为 `--window-size`。指纹开启时将记录中的 `fingerprintSeed`
同步写入环境目录 `.cloakbrowser-seed`；开启 `nativeFingerprint`（`--fingerprint=off`）
本机透传模式时，跳过种子同步、GeoIP 解析与一切 `--fingerprint-*` 覆盖参数。
此外已接入官方拟人化参数（`humanize` + `humanPreset: default | careful`）、
单 Profile 许可校验路由（`--license-route=auto|direct|proxy`）、解压扩展目录加载
（`extensionPaths`，离线 `snapshot` 时不挂载）、操作员自定义启动参数
（`extraLaunchArgs`，拦截 `--fingerprint`、`--license-route`、`--raccoon-session-id`
等受管保留开关）、`headless` 无头启动、启动阶段取消轮询（`start_profile_checked`
响应 `cancelled` 返回 `launch_cancelled`）、Unix 端优先 `SIGINT` 优雅退出，以及
CDP 端点查询/复制（`copyCdp`、HTTP/MCP `start_profile` `cdp`）与窗口聚焦（`showWindow`）。

认证 SOCKS5 直接由 `cloakbrowser@0.7.3` 原生处理（携带完整凭据并保留浏览器侧
UDP/QUIC 支持），不再经由仅支持 TCP 的本机 `127.0.0.1` SOCKS5 relay 转发，
浏览器与在线查询也不会自动回退直连。手工填写 `webrtcIp` 时保留手工值；未开启
`geoip` 但 `webrtcIp` 为 `"auto"` 时，仍通过窗口代理在线解析真实出口 IP 并写入
`--fingerprint-webrtc-ip=<exitIp>`，查询失败直接阻断启动而不静默透传。

代理集成测试使用临时本地 SOCKS5 与 HTTPS 服务，测试证书仅在子进程中信任。
显式运行需要 `NEXUS_TEST_BROWSER_BINARY`、`NEXUS_TEST_BROWSER_CACHE` 和
`NEXUS_TEST_LICENSE_KEY`：二进制必须属于测试缓存内的受支持安装目录，
缓存应是预先下载最新内核的独立测试目录，不使用用户 Profile。
没有这三个参数时跳过真实浏览器测试。历史执行结果见[质量记录](09-quality-and-testing.md)，
不能作为当前授权内核或 Windows 的验证结论。

`NEXUS_READY` 表示真实持久浏览器上下文已创建，且待导入便携状态已成功恢复。
正常启动也从创建上下文时设置 `offline:true`，恢复成功后才 `setOffline(false)`，
再发就绪信号和导航，避免复制的旧 Profile 在便携 Cookie 替换前发送站点请求；
失败时保持离线并关闭上下文。该浏览器离线设置不阻断 Node 层的代理/GeoIP 解析。
远程 `startUrl` 导航独立执行，使用 `domcontentloaded` 与显式 30 秒截止时间，
不会阻塞就绪通知或停止命令。导航失败只产生不含 URL/凭据的
`PROFILE_START_URL_FAILED` 诊断，保留可用浏览器供用户操作。
浏览器自行关闭时适配器退出命令等待，stdin 读取器也会关闭。
原生侧在启动超时或就绪前 stdout 提前 EOF 时先请求关闭，再核对并回收该 Profile 的本机进程；
SOCKS5 地址校验接受普通 `socks5://host:port` 的空 path（含 IPv4/IPv6），
仍拒绝真实 URL 路径，避免合法代理在原生校验处被误拒绝。

## 生命周期与安全边界

内置 Provider 负责受管目录和进程，`WindowService` 负责业务锁、状态与操作协调；
Node.js 适配器封装内置官方 SDK。外部环境由厂商应用持有，通过 Local API 控制和观察。
不同 Profile 的启动和停止可并行；Raccoon 不自行猜测或固定 CloakBrowser 并发席位。
超额由 CloakBrowser 启动错误裁决。「检查授权席位」按需读取官方实时席位计数和本机会话。
UI 只接受稳定 DTO，不持有进程句柄或调试端口。启动前生成不可变、经过验证的快照；
修改窗口配置不静默改变已运行会话，重启后才应用。
代理必需时，配置无效、不可用或鉴权失败必须阻断启动和敏感流量，
禁止自动回退直连。官网指出部分 Playwright request API 不走浏览器 SOCKS5/认证 HTTP 代理，
适配器必须单独约束这类请求，不能凭页面代理配置声称全部流量已受保护。
日志仅存脱敏摘要，代理密码和许可证不进入 localStorage。

## Ecom Agent 自动化端口

当前浏览器工具层采用现有 `playwright-core` 与受管 Node 运行时，供 Rust 宿主网关调用。
它不包含销售流程、插件权限检查或持久任务协调；这些由
[Ecom Agent 架构](44-sales-agent-architecture.md) 所述宿主负责。
`WindowService` 提供以下 Rust 接口，均返回 `BrowserResult`，不是直接开放给页面的 IPC：

```rust
pub fn agent_window_snapshot(&self, id: &str) -> BrowserResult<Value>;
pub fn acquire_agent_window(&self, id: &str, owner: &str) -> BrowserResult<()>;
pub fn start_agent_window(&self, id: &str, owner: &str) -> BrowserResult<()>;
pub fn agent_browser_execute(&self, id: &str, request: Value) -> BrowserResult<Value>;
pub fn release_agent_window(&self, id: &str, owner: &str) -> BrowserResult<()>;
```

窗口快照仅含 `id/name/providerId/connectionId/profileId/state`，不包含代理、密码、
API Key 或许可证。宿主先取得持久账号/窗口/profile 锁与租约令牌，再用稳定 `owner`
取得本机窗口租约。该租约阻止手动启动、停止、修改、删除、转移、连接切换和安装更新。
Agent 使用独立 `start_agent_window`，要求匹配 owner，仍执行原有代理解析、启动意图、
状态核对与失败阻断；不能绕过普通 busy 检查调用手动入口。
宿主每次执行前验证持久令牌和账号/profile 关系；本机租约不代替持久锁或授权。

工具请求格式固定为 `{ operation, origin, input, timeoutMs? }`：

| operation         | input                    | 结果                                                       |
| ----------------- | ------------------------ | ---------------------------------------------------------- |
| `navigate`        | `{url}`                  | `{url}`                                                    |
| `snapshot`        | `{maxChars?}`            | `{url,title,text,controls:[{index,role,name,type,value}]}` |
| `click`           | `{target}`               | `{completed:true}`                                         |
| `submit`          | `{target,operationId}`   | `{completed:true,operationId}`                             |
| `fill` / `select` | `{target,value}`         | `{completed:true}`                                         |
| `upload`          | `{target,files}`         | `{completed:true}`                                         |
| `readFields`      | `{fields:{name:target}}` | 字段值对象                                                 |
| `request`         | `{path,method:"GET"}`    | `{url,status,text}`                                        |

`target` 只接受 `css/role/name/label/placeholder/testId/index`；选择方式最多一种，
`name` 仅用于 role，`index` 可选择快照可见控件或缩小指定选择器。
CSS 不接受 Playwright 的 `>>` 选择器链；表单变更与提交还核对目标文档来源，
拒绝将 iframe/object/embed 作为动作目标，不能通过选择器跨入其他来源的表单。
快照最多 100 个控件和 100,000 字符，默认 20,000 字符；字段最多 32 个，
`readFields` 单字段最多 16,384 字符，与 `fill` 一致，高于商品描述的 6,000 字符上限；
截断后的超长内容仍会超过商品校验上限，不能冒充完整合法描述。
请求和单行回执仍最多 256 KiB，截止时间默认 30 秒、最多 120 秒。
`navigate` 可在同一来源内访问 `/items/new` 和 `/inbox/<id>` 等平台路径，
复用原 profile 与页面，不重建环境。普通 `click` 读取实际 DOM，拒绝 submit/image
类型及发布、发送、删除、确认、支付等最终动作标签；button/link 角色及其子节点
同样受限，不能用 `type=button` 绕过。运行时覆盖适配器支持的完整发布/发送词表，
包括 Upload、List item、Hochladen、Mettre en ligne 及其他支持语言，
按 NFKC、空白、末尾必填星号和大小写归一后逐个名称来源精确匹配；
保留危险动作的通用识别。最终动作必须使用 `submit`。
`submit.input.operationId` 为宿主预先准备并验证的稳定 UUID。运行时在点击前记住该 ID，
重复 ID（包括上次调用失败或超时）拒绝重发，每个租约最多 256 次最终动作。
运行时不能自行证明 action 已持久化；Rust 协调器负责验证 prepared action、
账号/窗口/profile 与租约令牌。`completed` 仅表示点击调用结束，不代表平台发布已确认。
密码表单值与敏感 JSON 键脱敏；错误不回显 Playwright 调用日志、输入值或凭据。
`select.value` 同时与当前可选且未隐藏 option 的实际 value 和可见 label 精确匹配，
仅有一个匹配时选择该 DOM option；缺失、重复 label/value 或 value/label 冲突均拒绝，
不猜测平台分类或成色 ID。
上传最多 20 个绝对路径，必须由 Rust 工件网关解析授权引用后提供，
插件/模型不能自行选择本机文件。路径格式校验不代表工件授权。
`upload` 仍接受 `{target,files}` 并返回 `{completed:true}`；宿主外侧的
`{target,artifactIds}` 契约不变。target 为 file input 时直接设置受控文件；
为观察到的 Add photos 等可点击入口时，先拦截该页 filechooser，再点击入口。
实际 file input 必须属于绑定页面的主 frame 和固定来源，不向子 frame 或其他页面
提供文件；入口也执行最终动作保护，不能用 upload 绕过 prepared submit。
等待 chooser 与点击均收敛后才结束操作，期间持续拦截文件对话框；
超时不反馈完成，移除本次监听器，不保留可能消费后续上传的等待者。

`origin` 必须是工具层明确列出的 Vinted HTTPS 根域或 www 域来源，不接受其他子域、
凭据、非标准端口或通配后缀。actor 首次调用固定 exact origin，导航和后续操作均核对；
禁止原始 JavaScript、任意 Cookie、HTTP 请求头及远端 API 地址。
同源 GET 使用固定 `page.evaluate` 脚本中的浏览器 `fetch`，禁止跳转，
响应体最多 64 KiB，复用当前登录态、profile 与窗口网络路径；不调用 Node fetch
或 Playwright APIRequestContext。网站本身加载的资源不等于工具获准访问任意 API。
页面与 locator 的固定脚本均作为独立函数传给 Playwright，由其序列化并调用，
不传未调用的箭头函数字符串；工具输入仅作为数据参数。

每个窗口只有一个 actor；窗口之间可并行。已有目标来源页面多于一个时拒绝猜测；
已绑定页面关闭后拒绝自动换页。actor 不关闭用户已有页面或浏览器。
释放会撤销页面导航保护并清空 actor 的来源绑定。
每个租约最多记住 256 个最终动作 ID；仅在无未收敛操作且释放成功后清空本机重放集合，
同一受管 runner 可继续后续租约，跨租约防重仍由宿主持久 action journal 与 fence 负责。
超时只结束调用等待，仍保留底层操作与租约。收到最终收敛回执前，
后续执行和释放返回 `operation_pending`；未收到回执的断线不会释放占用或自动重连。
持久外部写入结果仍须由宿主核对，底层操作收敛不等于平台写入成功。

内置模式复用 `launchPersistentContext()` 的同一个上下文和已有 runner，
不会第二次启动浏览器。stdin 在首行 v2 配置后接受带 `requestId` 的工具 JSON，
stdout 保留 `NEXUS_READY`，增加
`NEXUS_AUTOMATION {"requestId":"...","ok":true,"result":...}` 或
`{"requestId":"...","ok":false,"error":{"code":"...","message":"..."}}`。
超时先回 `AUTOMATION_TIMEOUT`，操作实际结束后再以同一 ID 回
`AUTOMATION_SETTLED`；Rust 有界 stdout pump 按 ID 关联，忽略无关 ID。
内部释放命令为 `{requestId,control:"release"}`，不是公开 Agent 工具。
原来的 `stop`、浏览器关闭退出和离线恢复行为保留。

外部模式经 `BrowserProvider.automation_session` 独立只读扩展取得端点：
AdsPower 使用 V2 `GET /api/v2/browser-profile/active` 的 `ws.puppeteer`，
比特浏览器使用 `POST /browser/ports` 的 profile 到端口映射，再直连该端口
`/json/version` 取得浏览器 WebSocket。两者先验证不可变绑定和厂商身份；
只允许回环 IP 的 `/devtools/browser/<id>`，localhost 固定为 127.0.0.1，
拒绝凭据、查询、跳转及远端主机。发现会话不调用 start/open 或修改代理。
受管 `profile-runner automation-cdp` 从 stdin 接收经审核的端点，
通过 `connectOverCDP` 附着唯一已有上下文；不要求安装新的组件或配置环境变量。
释放/退出只终止 Node actor、断开 CDP，不发送 `Browser.close` 或停止厂商环境。

上述厂商接口已按官方资料核对：
[AdsPower V2 状态](https://localapi-doc-en.adspower.com/docs/Check-Browser-Status-V2)、
[比特浏览器窗口接口](https://doc2.bitbrowser.cn/jiekou/liu-lan-qi-jie-kou.html)、
[Playwright CDP](https://playwright.dev/docs/api/class-browsertype#browser-type-connect-over-cdp)。
本轮验证限于受控运行时测试、TypeScript/lint 与 rustfmt；
不宣称已完成 Rust 编译、真实厂商账号、真实代理、Windows 或发行验证。
运行时另保留使用本机已安装 Playwright Chromium 的受控表单回归，
所有页面/API 请求由 fixture 拦截；没有该测试浏览器时跳过，不自动下载。
可用 `NEXUS_TEST_AUTOMATION_BROWSER_BINARY` 指定独立测试 Chromium 路径。
该回归覆盖实际脚本序列化、完整 6,000 字符描述的表单读写、
普通按钮/链接最终动作保护、观察到的上传入口与隐藏/零尺寸 file input、
子 frame 上传拒绝、chooser 超时恢复、提交边界、同源 GET 脱敏和释放保留页面，
不替代授权内核或真实账号集成验收。

## 版本与分发

CloakBrowser 二进制版本、并发配额及再分发许可由所选版本和授权决定，不能从 profile 数量推断。
在正式打包前核对官方 [binary license](https://github.com/CloakHQ/CloakBrowser/blob/main/BINARY-LICENSE.md)；
macOS、Windows 分别进行启动、隔离、持久化、代理阻断及崩溃恢复验证。
本地表单、协议健康检查、前端构建均不能代替这些运行验证。

## 内置浏览器沙箱

统一窗口重构不代表 SDK 与 Playwright 的沙箱参数已完成新的安全验证。
若修改默认启动参数，需在受支持内核的 macOS 和 Windows 临时 Profile 上单独验证。

## 2026-11-18 ShardBrowser 官方表单与指纹库

0.2 原生入口恢复使用已导入的官方 ProfileFormDialog 与 FingerprintTab，
包含操作系统、模板、User-Agent、CPU、内存、刷新率、屏幕、窗口、语言、
噪声、WebRTC、端口、地理位置及媒体设备配置。代理页签使用全局代理库。
完整 JSON 由 Raccoon 边界传入 Rust，作为 settings.shardbrowser 持久化。
创建时冻结身份，后续编辑形成启动快照，并保留固定内核、种子及 Provider 绑定。

指纹库页面仅在 ShardBrowser Workspace 开放，沿用官方卡片、筛选、详情、
从模板创建及 JSON 导入交互。模板来自已安装内核和独立的自定义指纹目录。
GPU 兼容性采用官方引擎探测及 WebGL/WebGPU 对比逻辑，具有版本缓存和超时回收。
原生扩展库和密码保护仍显示未接入状态。

此次未执行真实浏览器启动或打包。用户自行构建 Preview 后进行运行核对。

## 2026-11-18 Profile 工作台交互补齐

Folder 创建和编辑使用官方对话框的名称、颜色及十二种图标选择，
一次保存到 Rust 管理的 connectionId 范围内记录。Sidebar、表格和表单读取同一外观。
Profile 移动 Folder 由 WindowStore 在一个 SQLite 事务内校验 Profile、Folder、
providerId 和 connectionId，并对数据库繁忙、目标缺失和 Workspace 范围错误返回独立信息。
Profile 标签具有独立的 Workspace 注册表与引用关系，支持批量分配、
改名、改色、删除和重启持久化。保存表单时标签引用与 Profile 在同一事务写入。

原生 Profile 表格复用官方 ProfilePeek 的配置、指纹和活动区，以及
Overview 的继续与待解决问题折叠区。问题来自已有代理检查、配置差异及
当前启动失败，未请求 ProxyShard 商业服务。活动展示实际观察的启动次数与运行时长，
流量统计尚未接入。应用首次记录前的历史运行时长未回填。

右键菜单已适配克隆、置顶/取消置顶、Cookie JSON 导入导出、调试地址复制、
显示浏览器、配置 JSON 导入导出、重新生成指纹、标签、Folder 和代理操作。
克隆沿用官方行为生成独立硬件选择与噪声种子，不复制浏览器站点数据。
Cookie 读写采用官方 Chromium 数据库格式与对应平台 OSCrypt 模式。
当前源码尚未通过本轮 Rust 编译及真实内核 Cookie 互通验收。

单 Profile 统一本地数据清理（2026-12-20，源码接入，仅 **ShardBrowser Workspace**，无批量接口）：
按白名单相对路径清理 `cookies`（`Cookies*`、`Trust Tokens*`、`Reporting and NEL*`、`Extension Cookies*`、`TransportSecurity`、`Network Persistent State`、`SCT Auditing Pending Reports`）、
`cache`（根与 `Default/` 下的 HTTP/Code/GPU/Dawn/Shader/Media 缓存、`Shared Dictionary`、`Application Cache` 与 Service Worker 缓存）、
`siteData`（`Local Storage`、`Session Storage`、`IndexedDB`、`WebStorage`、`File System`、`blob_storage`、`Databases`、`Service Worker/Database` 与缓存、`SessionData`、`QuotaManager*`、`SharedStorage*`、`DIPS*`、`PrivateAggregation*`、`InterestGroups*`、`Topics*`、`BrowsingTopicsSiteData*`）
与 `history`（`History*`、`Archived History*`、`Top Sites*`、`Shortcuts*`、`Favicons*`、`Network Action Predictor*`、`Visited Links`、`Sessions`、会话/标签页文件与 `DownloadMetadata`），至少选择一项，重叠路径自动去重；
严格保留 `create.json`、`profile.json`、`fingerprint.json`、`running.json`、`Local State`、`Default/Bookmarks*`、`Default/Preferences`、`Default/Secure Preferences`、`Default/Extensions` 与 `Default/Storage` 等受管及扩展状态文件。
前置校验：仅限非回收站、未加密码密封（`protected=false`）、已停止且无待核对操作的 ShardBrowser Profile，持有停止态 Profile 独占锁并逐段拒绝符号链接。
已暴露到 Tauri IPC / desktop-v2（`shardbrowser_profile_clear_local_data`，右键菜单/命令面板/Peek 菜单单选「清理本地数据」弹窗）、本地自动化 HTTP API（`POST /profiles/:id/clear-data`）、外部自动化 MCP（`clear_profile_local_data`）与工作台 AI 助手（`clear_profile_local_data`，L2 强制审批）。Rust 编译测试与实机浏览器验收待完成。

新建 Profile 默认名称由固定英文词表随机组合，例如 `Amber Fox`。
每次打开创建弹窗生成一次，弹窗会话内保持稳定，并避开当前列表已有名称。
ShardBrowser 启动错误按代理配置、代理出口检查、Profile 占用、CDP 建立和内核执行分类。
底层错误文字经过安全映射后写入操作记录，代理凭据保持在瞬时启动边界内。
绑定代理的启动前出口识别与代理页测试使用同一 provider 链
（`ip-api.com` → `ipapi.co` → `ipwho.is`），不硬编码单一 geo 服务；
全部来源失败时阻断启动并保留原因，不回退直连或用 UTC 冒充自动匹配结果。
创建、更新和启动的操作意图只持久化代理模式、代理库 ID、插件 ID 与端点 ID 等来源引用；
解析后的代理连接 URL 不写入 operation payload。创建重试会从原始引用重新解析本次凭据，
更新恢复只使用提交前生成的字段摘要核对远端结果，启动恢复只观察 Provider 状态。
旧调用方提交的 inline 手动代理会先规范化到 Rust 代理库的稳定引用，再准备 Profile 操作意图。
已有数据库中的历史 operation 记录不会在正常启动时自动改写，后续清理采用显式维护流程。

所有 Workspace 都可移入 Raccoon 回收站，保留 Profile、Folder 与标签关系，并支持
恢复与显式永久删除。**7 天自动过期与移入时剔除缓存是 ShardBrowser 专属策略**：
仅 `provider_id='shardbrowser'` 的条目在 `deleted_at + 7 天` 到期，并在回收站
列表读取和应用启动时清扫；其他 Provider 的条目返回 `expires_at=null`，由各自
Provider/产品策略管理，Raccoon 不自动过期，也不删除其缓存。

ShardBrowser 条目移入回收站时先提交 SQLite 标记，再尽力清除可重建缓存；缓存清理
失败不会回滚已提交的回收站状态。清理范围包括 `Cache`、`Code Cache`、GPU/Shader/
Dawn/Media cache、Service Worker 缓存和 Shared Dictionary；`Default/Cookies`、
`Default/Login Data`、`Default/Local Storage`、`Default/IndexedDB`、
`profile.json` 与 `fingerprint.json` 保留。其他 Workspace 不会执行这套 ShardBrowser
目录清理。`size_bytes` 仍未统计，界面显示为无数据。

配置 JSON 导入创建新 UUID，并清空导入文件中的原 Workspace 标签 ID，
避免把其他接入的业务引用写入本机。代理 ID 由本机代理库校验，缺失时显示错误。

## 2026-11-25 命名 Profile 模板（源码接入）

ShardBrowser Workspace 新增按 `connectionId` 隔离的命名 Profile 模板。
Rust 在 `profile_templates` 表保存模板名称、默认标记、Folder、标签、
指纹来源 ID 和可复用设置；同一 Workspace 内名称大小写不敏感唯一，
最多一个默认模板。模板不保存 Profile 名称、备注、指纹本体、Cookie、
浏览器数据或密码。Folder、标签和代理引用在保存时按当前 Workspace
或全局代理库校验，拒绝跨 Workspace 引用。

设置页“Profile 默认设置”现在可查看、从现有 ShardBrowser Profile 创建、
切换默认和删除模板。新建 ShardBrowser Profile 时，默认模板会恢复
可复用设置、Folder、标签、来源指纹和颜色；调用方显式选择的代理优先，
模板代理只在调用方未指定代理时应用。编辑已有 Profile 不重新套模板，
模板读取失败也不会阻止编辑表单打开。模板组仅在当前 Workspace 为
ShardBrowser 时显示；Rust 对模板的读写继续校验 `provider_id='shardbrowser'`，
其他接入不能借用此模板模型。

新建 ShardBrowser Profile 的表单已提供逐次模板选择：默认模板预先选中并应用，
操作者可在保存前切换任一模板；模板会恢复可复用设置、Folder、标签、来源指纹、
颜色和模板额外启动参数。调用方显式选择的代理优先于模板代理。表单内也可把当前
字段直接“另存为模板”，支持名称和默认标记，不需要先创建 Profile。设置页继续
提供模板查看、从现有 Profile 创建、切换默认和删除。

模板来源记录具体指纹来源 ID 和规范化后的操作系统来源；模板创建时，来源 ID 在
当前指纹库存在就优先使用，缺失时按来源 OS 随机选一条，没有匹配 OS 时再回退全库，
与官方 Launcher 的 `template_fingerprint` 语义一致。普通创建和临时 Profile
仍严格解析显式 `fingerprintId`，不会静默改抽其它指纹。本轮只有源码和前端状态
转换测试，未用真实模板启动内核。

HTTP API 与 MCP 已暴露模板列出、保存、删除和从模板创建。
`POST /templates/:id/profiles` 要求调用方提供稳定 `operationId`，同一操作重试
会复用已持久化的创建输入，不会重新抽取指纹或名称。标签在创建前写入
`_meta.raccoon_tag_ids`；若创建成功而标签分配失败，使用同一 `operationId`
重试会从持久化输入恢复标签并再次分配，不再要求新操作。创建输入与标签写入
仍是两个本地事务，不是跨表原子事务。返回对象带 `templateId` 和
`fingerprintId`，缺失的代理、扩展和标签引用不会写入新 Profile。

本轮通过 desktop-v2 TypeScript 无产物检查、变更文件 ESLint、Prettier
和 `profile_templates.rs` 的 rustfmt 检查；未执行 Cargo 编译/测试、
Tauri/应用构建、真实 SQLite 迁移或真实内核启动。

## 2026-11-25 额外启动参数（受管源码接入）

ShardBrowser Workspace 的“Profile 默认设置”新增专属“额外启动参数”字段，保存在
`workbench_settings.extra_launch_args`；每个 ShardBrowser Profile 的编辑表单
另有 `WindowSettings.extra_launch_args`。其他 Workspace 不显示该设置组，后端也
拒绝在非 ShardBrowser Profile 上保存非空逐 Profile 参数。启动时先追加全局参数，
再追加当前 Profile 参数，最后才传入位置参数 `startUrl`。SDK 仍在所有受管开关之后
写入这些参数，因此未受管开关可以覆盖前面的重复项；逐 Profile 值不会写回全局设置。

tokenizer 与官方 Launcher 一致：空白分隔，单/双引号可包含空格，接受
`-` 和 `--` 前缀。以下开关由 Provider 所有，设置保存和启动解析都会拒绝：
用户目录、指纹文件、代理、调试端口/地址/管道、扩展加载、Automation、Helper、
同步组、换 IP、图标、名称胶囊、摄像头、真实屏幕、Android media、
Widevine/恢复会话、语言、窗口尺寸和启动最大化。前端对
`--no-sandbox`、`--disable-web-security`、证书忽略和外部扩展等危险但未受管
的开关显示非阻断警告；它们不会绕过 Provider 的受管参数检查。

设置页另有 ShardBrowser 专属的“启动参数允许清单（本地）”，支持
`--flag`、`--flag=exact` 和 `--flag=prefix*` 三种规则，最多 64 条。开关名
大小写不敏感，值保持大小写敏感；受管开关即使出现在清单中也会被拒绝。空清单
表示只保留受管开关保护、不额外收窄其他参数。该清单只属于当前 Raccoon
Workspace，和官方团队 Spaces 的服务端参数 allowlist 不是同一机制；Raccoon
没有团队、成员或服务端下发策略，不能把它描述成官方团队限制。

本轮新增 `launch_args.rs` 单元测试覆盖 tokenizer、受管参数拒绝和数量/长度上限，
desktop-v2 新增 `launch-args.test.ts` 覆盖同样的前端校验及风险提示。
未执行 Cargo 编译/测试、真实内核启动或实际参数效果验证。

## 跨 Workspace Profile 复制（源码接入）

当前开放 **CloakBrowser ↔ ShardBrowser** 双向复制（以及未设密码的同引擎复制），入口为
Profile 行菜单、Peek 菜单和命令面板的“复制到其他 Workspace”。AdsPower、比特浏览器、
AliasMode 和 Camoufox 之间的跨引擎复制尚未实现；不能把本入口描述成通用厂商迁移。

Rust 持有完整流程，前端只读取预览并触发执行：

- `browser_window_copy_prepare` 读取源 Raccoon 记录、源 Workspace 连接名、
  源 Folder 和标签、代理来源及运行状态；源必须未密封且处于 `stopped`。源使用
  Provider 代理时直接拒绝，避免静默改直连。
- 目标必须是已启用、作用域已确认、探测可达且 `capabilities.create` 的
  ShardBrowser 或 CloakBrowser 连接，探测返回的 `scopeId` 必须与连接已确认的 `scopeId`
  一致，并至少有一个已安装内核；目标为 CloakBrowser 时还须已配置激活码。目标内核只从
  本机已安装列表选择，不触发下载。
- 复制计划保存在 Rust 内存中，10 分钟过期；应用重启后计划失效，必须重新生成。
  计划包含字段处理清单、目标 Folder/标签/代理摘要、延后对象和警告。
- `browser_window_copy` 重新校验源记录摘要、源停止状态、目标连接 revision、
  探测作用域和内核存在性；随后在目标 Workspace 解析或创建 Folder、复用同名标签，
  最后调用现有 `WindowService::create`，复用创建操作日志、Provider 收据和恢复逻辑。

字段规则：

- 名称、备注、业务平台、起始地址、额外启动参数、CPU 核心、内存、时区、语言、屏幕尺寸、
  平台版本和噪声开关按目标能力转换；名称默认生成不重名的“源名称 副本”。
- 目标为 ShardBrowser 时：源指纹的 UA、Client Hints、WebGL/WebGPU 和指纹种子不直接复制，
  按源操作系统与 GPU 厂商重新选择已安装内核的指纹模板并重新生成噪声种子。
- 目标为 CloakBrowser 时：从源 ShardBrowser 配置提取桌面系统身份、NVIDIA/Intel GPU 厂商、
  CPU 核数、设备内存、桌面分辨率、系统版本、时区、语言和全关噪声状态，并为新 Profile
  生成独立 CloakBrowser 数字种子（`10000–99999`）；源为 Android 指纹时回退宿主机桌面系统并提示。
- 代理全量跟随：直连、手动代理、代理插件及代理库 ID/端点引用原样写入目标；
  不复制明文凭据到预览或日志。
- 界面默认优先选中另一已启用受管 Workspace，并按源 Folder 名称在目标重建；目标已有同名
  Folder 时复用并提示。标签按名称在目标重建，同名标签沿用目标颜色；Profile 标签关系只写入新 Profile。
- 固定 WebRTC IP 或 ShardBrowser 非 `auto` WebRTC 策略在跨引擎复制时映射为 `auto` 并给出警告；
  源 `nativeFingerprint` 或本机真实 GPU 不能跨引擎原样复用，按目标模型重新生成。

可选支持跨引擎便携 Cookie 复制（`includeCookies: true`）：ShardBrowser 源离线解密环境 Cookie，
CloakBrowser 源在停止状态下通过离线 `snapshot`（`export_cloak_cookies_offline`，需已配置有效激活码）
导出便携 Cookie；写入 ShardBrowser 目标时直接加密落库，写入 CloakBrowser 目标时原子生成并经
`validate-state` 校验 `<profile_dir>/portable-state.json`，由目标首次启动时离线恢复并消费，
写入失败自动回滚新建 Profile。本阶段明确不复制：浏览器扩展、站点存储（localStorage/IndexedDB/OPFS/站点会话）、
Raccoon 插件业务关联、ShardBrowser 专属摄像头来源，以及另一引擎无等价项的专有字段。

执行失败时，目标 Folder 或标签可能已经创建；它们可以保留复用或手工删除，
但不会因此重复创建 Profile。复制计划过期、源变化、目标连接变化和内核删除都会
要求重新生成方案，不会盲目重试。

实现位于 `apps/desktop/src-tauri/src/core/profile_copy.rs`。`PortableProfileV1`
是后续完整迁移对象的扩展点；新增 Cookie、扩展、站点存储或插件关系时，必须先有
已验证的源读取与目标写入契约，再扩展该结构，不能把 CloakBrowser 指纹 JSON
直接序列化给其他 Provider。

本轮只完成源码接入和契约检查；未在本机编译 Rust、启动真实 CloakBrowser/
ShardBrowser 内核或验证真实代理、Cookie 和目标 Workspace 联调。真实双平台
验收仍需单独执行。

## 2026-11-24 ShardX 启动参数与官方启动器对照

官方 ShardBrowser Launcher 的启动参数以 `src-tauri/src/launch.rs` 的
`command_line` 为准；下面的“Raccoon”列是本仓库 `shardx-sdk` 与
`ShardBrowserProvider` 当前源码实际生成的开关。本轮未编译、未重装应用，
因此不能把源码差异当作已通过运行验证的结果。

### 自定义图标

官方启动器先用 `profile_icon::ensure_icon(runtime_dir, name, color)` 在运行时目录
生成 512×512 PNG，再把它作为绝对路径传给引擎：

```text
--shardx-profile-icon=/.../profile-icons/<hash>.png
```

开关缺失时引擎回退到自带的 Chromium/ShardX 图标。Raccoon 之前没有传这个开关，
所以从旧包打开的窗口显示默认图标；现在
`apps/desktop/src-tauri/src/core/browser/shardbrowser_icon.rs` 会按 Profile
`name` 和 `_meta.color` 生成 PNG，并在启动前写入 `LaunchOptions.profile_icon`。
图标缓存位于
`<profiles_root>/shardbrowser/profile-icons/<sha256>.png`。当前已安装的
`/Applications/Raccoon.app` 不含这条链路；`target/debug/nexus-desktop` 含有早期
图标实现。本机数据目录已经出现 `profile-icons/*.png`，说明当前源码路径能够生成
图标；但旧安装包仍不会把文件交给内核，不能作为最新源码已实机通过的证据。要验证
本轮结果，必须在获准后重新构建并实际启动一个 ShardBrowser Profile。

`--shardx-profile-icon` 提供 Profile 的运行时图像。官方 `profile_icon.rs` 注释明确
把 Dock、taskbar 和 Alt-Tab 作为区分多个窗口的目标，因此不能简化成“只换窗口
图像、不改 Dock”。不过当前安装包尚未重建，macOS Dock 的最终覆盖行为仍待实机
验证。

它不改写应用包身份。本机 157/158 引擎包的 `Info.plist` 仍是
`CFBundleName=ShardX`、`CFBundleDisplayName=ShardX`、
`CFBundleIdentifier=org.chromium.Chromium`；菜单栏应用名、进程名和 `.app` 包内
静态图标资源不会因为 `--shardx-profile-icon` 变成 Profile 名或 Profile 图像。
要改应用包名称、包身份或 Finder 中显示的静态应用图标，必须改引擎包元数据并处理
签名，不能靠启动参数完成。

官方图标是 Noto Sans Bold 字体＋平台形状＋品牌标记；该字体不含 CJK 字形，
因此中文名不会按字形排版，缺失字符由字体自身的 notdef 处理。Raccoon 当前是
圆角方块＋内置 5×7 字形，只覆盖 ASCII，非 ASCII 名称会显示为 `PROFILE`，
但底色仍由原名称派生，因此不同中文名称至少不会共用同一种颜色。

官方没有 `--shardx-profile-name=<name>` 这个开关。Profile 名称是
`fingerprint.json` 里的顶层 `name` 字段，由引擎显示到窗口标题和地址栏；
`--shardx-hide-profile-name` 只是隐藏它，`--shardx-profile-pill-color` 只改
名称胶囊颜色。应用包身份、菜单栏应用名和进程名来自引擎包 `Info.plist`，仍是
`ShardX`；Profile 运行时图像由 `--shardx-profile-icon` 单独提供，两者不是同一个
字段。
Raccoon 在启动前把 `WindowRecord.name` 写回引擎配置，避免旧 Profile 的
`fingerprint.json` 缺少名称时退回引擎默认标题；该字段只影响显示，不参与冻结的
指纹身份。

### 官方注入清单

| 参数                                                        | 官方条件                                                    | 作用                                                |
| ----------------------------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------- |
| `--fingerprint-profile=<file>`                              | 总是                                                        | 指纹 JSON 路径                                      |
| `--user-data-dir=<dir>`                                     | 总是                                                        | Profile 数据目录                                    |
| `--no-first-run`                                            | 总是                                                        | 跳过首次运行流程                                    |
| `--shardx-profile-icon=<png>`                               | 图标生成成功                                                | Profile 运行时图标；官方目标含 Dock/taskbar/Alt-Tab |
| `--shardx-hide-profile-name`                                | 设置关闭“显示 Profile 名称”                                 | 隐藏地址栏/标题中的 Profile 名                      |
| `--shardx-profile-pill-color=<hex>`                         | 显示名称且配置了颜色                                        | 地址栏名称胶囊颜色                                  |
| `--disable-extensions-except=<list>`                        | 旧内核或团队 Profile                                        | 限制可加载扩展                                      |
| `--load-extension=<list>`                                   | 有扩展                                                      | 加载扩展                                            |
| `--shardx-extension-library=<dir>`                          | 新内核                                                      | 扩展库根目录                                        |
| `--disable-features=WebGPU`                                 | 指纹没有 `webgpu`                                           | 模拟无 WebGPU                                       |
| `--hide-crash-restore-bubble`                               | 非 headless 且非 CDP                                        | 抑制崩溃恢复气泡                                    |
| `--proxy-server=<url>`                                      | 绑定代理                                                    | 代理                                                |
| `--enable-quic` / `--disable-quic`                          | 绑定代理                                                    | 按 UDP 探测结果启用/禁用 QUIC                       |
| `--force-webrtc-ip-handling-policy=disable_non_proxied_udp` | WebRTC `block`/`tcp_only`                                   | 禁止非代理 UDP                                      |
| `--shardx-webrtc-policy=block` / `tcp_only`                 | 对应模式                                                    | 引擎 WebRTC 策略                                    |
| `--shardx-webrtc-public-ip=<ip>`                            | `tcp_only` 且已知出口 IP                                    | ICE 公网 IP 伪装                                    |
| `--shardx-real-screen`                                      | 全局“真实屏幕”且非手机、非手选屏幕                          | 使用宿主屏幕参数                                    |
| `--shardx-bus=127.0.0.1:<port>`                             | 启动器 bus 已就绪                                           | 浏览器到启动器的回环通道                            |
| `--shardx-bus-token=<token>`                                | 同上                                                        | bus 准入令牌                                        |
| `--shardx-sync-profile=<profile-id>`                        | 同上                                                        | bus 中的 Profile 身份                               |
| `--shardx-sync-group=<group>`                               | 同步启动                                                    | 输入同步组                                          |
| `--shardx-helper`                                           | 设置开启 Helper                                             | 生成资料/表单填充 Helper                            |
| `--shardx-camera`                                           | 设置开启虚拟摄像头                                          | 引擎虚拟摄像头；来源在运行中工具栏选择              |
| `--shardx-change-ip`                                        | 代理有换 IP 链接且 bus 已就绪（157 不识别，158 已含该开关） | 浏览器内换 IP 动作                                  |
| `--shardx-change-ip-key=<hotkey>`                           | 同上且快捷键非空                                            | 换 IP 快捷键                                        |
| `--remote-debugging-port=0`                                 | 自动化启动                                                  | 随机 CDP 端口                                       |
| `--remote-allow-origins=*`                                  | 自动化启动                                                  | 允许 CDP 来源                                       |
| `--shardx-automation`                                       | 自动化启动                                                  | 启用 Motion 自动化域                                |
| `--headless=new`                                            | headless                                                    | 无头模式                                            |
| `--ozone-platform=x11`                                      | Linux、有 `DISPLAY`、且无用户覆盖                           | 固定 X11                                            |
| `--shardx-android-media`                                    | Profile 声明手机且 `_meta.android_media`                    | Android 媒体能力                                    |
| 设置中的额外启动参数                                        | 用户填写                                                    | 最后追加，重复项覆盖前面的开关                      |

官方启动器不传启动 URL，也不传 `--restore-last-session`。新标签页/主页由引擎内置的
`chrome://shardx` 提供；Profile 的“启动时”行为由浏览器自身设置决定。官方也不改
应用包名或可执行文件名：Profile 名称只影响地址栏/窗口标题，图标只提供运行时图像。

摄像头也是同一模式：官方 Launcher 只传全局 `--shardx-camera`，视频文件、静态
图片和屏幕区域由运行中浏览器的 `CameraToolbarButton` / `CameraPanel` 选择，
不进入 `Preferences` 或启动器启动参数。Raccoon 在官方开关之上增加了逐 Profile
的“摄像头来源”：跟随全局、ShardX 虚拟摄像头、OBS 虚拟摄像头（跟随指纹特征）、本机摄像头。

- 选“OBS 虚拟摄像头（跟随指纹特征）”（`obs`，当前 macOS 已接入；非 macOS 启动时明确报错拒绝，不回退暴露真机相机）时：不传 `--shardx-camera`，启动器向浏览器进程树注入 `libraccoon_obs_camera_bridge.dylib`（由 `build.rs` 以通用双架构 `arm64`/`x86_64` 编译并 `adhoc` 签名；外层 `Raccoon.app` 在 Hardened Runtime 下须携带 `AppEntitlements.plist` 中的 `com.apple.security.device.camera` 与 `com.apple.security.device.audio-input` 以满足 macOS TCC 对归属进程的授权检查），在 `AVCaptureDALDevice` 层自动挂起非 `OBS Virtual Camera` 的宿主相机，并将 `OBS Virtual Camera` 的 `localizedName`/`modelID`/`position` 映射为当前 Profile 指纹对应的摄像头特征（优先使用 `media_devices.video_input_labels` 首条非空名称，留空时按指纹系统与机型确定性生成并写入本次启动 `fingerprint.json`），从而无需注入网页脚本即可让 `enumerateDevices()` 与 `MediaStreamTrack.label` 原生一致。
- 选“本机摄像头”（`host`）时不传 `--shardx-camera`，页面直接枚举宿主设备。
  这仍不是 OBS RTMP/WHEP 网络推流接入。

设备名称是内核原生能力，但只覆盖 `enumerateDevices()` / 授权选择器：内核读取
`fingerprint.json` 的 `media_devices.video_input_labels`，按视频输入序号替换枚举
标签。2026-11-26 在本机 158.0.8127.36 实测：宿主摄像头与 `--shardx-camera` 的
`enumerateDevices()` 都会显示指纹名称，但 `MediaStreamTrack.label` 仍是系统设备名
（虚拟摄像头固定为 `Camera`），且 `getSettings().deviceId` 与枚举项可直接对应。
因此它不是完整的摄像头身份伪装，页面可以对比 track 标签和枚举标签。
多摄像头时标签按 OS 枚举顺序与数组下标对应；Profile 表单按视频输入数量逐项编辑，
留空项会回退到该设备的真实名称（158 实测），因此可以把 OBS 所在位置的项单独写成
指纹名称。摄像头数量应与系统实际设备数一致；多出的项会暴露一个占位设备。
Raccoon 不再注入页面脚本覆盖，避免用可检测的方式掩盖差异。要让 track 标签也一致，
必须由内核在 `MediaStreamDevice` / `ShardXCamera` 层使用指纹名称，或提供系统级虚拟摄像头；
视频文件、静态图片和屏幕区域仍必须在内核摄像头面板中选择。
在闭源内核提供稳定的来源持久化协议或控制命令前，Raccoon 不能伪造这些字段，
也不能把“运行中手工选择”描述成已保存的自动启动配置。

因此“自动打开网址”有两个不同来源：官方 Launcher 完全交给浏览器自己的
“On startup”设置；上游 SDK 在非 headless、非 CDP 启动时强制
`--restore-last-session`，会覆盖该设置。Raccoon 当前源码不传 restore 开关，
只在 `settings.start_url` 非空时把经过校验的 HTTP(S) 地址作为位置参数传入；
该参数不会注册新的 `chrome://` 页面。原生 ShardBrowser Profile 表单已开放
“启动时打开（可选）”：留空不传位置参数，由内核自己的启动页设置决定；填写后
只接受不含账号密码的 HTTP(S) 地址。该字段复用 `WindowSettings.startUrl`，
创建、编辑、脏状态和未保存提示走同一路径。

### 官方调用链与非 argv 注入

官方 UI 的启动入口最终都落到 `launch_using`：先校验数据迁移/空间切换/内核更新锁，
再按权限取出 Profile、代理、扩展和 bookmarks，随后 `start_browser` 依次执行
auto 字段解析、窗口补全、`fingerprint.json` 写入、Widevine 预置、图标生成、
Folder bookmarks 写入、代理 UDP/出口 IP 探测，最后才由 `command_line` 组装参数并
spawn 引擎。Raccoon 走的是
`browser_window_start → WindowService → BrowserProvider::start_profile →
shardx::launch_pinned_cdp → Browser::launch_pinned`，没有官方的空间/团队/权限对象，
且始终启用 CDP。

除命令行外，官方还会向 Profile 目录写入：

| 载体                                     | 内容                                                                                                                                                                   |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<user-data-dir>/fingerprint.json`       | 去掉 `_meta` 后的完整指纹；顶层 `name` 是窗口标题/地址栏名称；`ui_language=profile` 才保留该字段；屏幕、窗口、时区、语言、地理定位、WebRTC、WebGPU、噪声种子等都在这里 |
| 运行时目录的 `profile-icons/<hash>.png`  | 512×512 的 Profile 图标；只通过 `--shardx-profile-icon` 交给引擎                                                                                                       |
| `<user-data-dir>/WidevineCdm/<version>/` | 预置/收割的 Widevine CDM，并写 component hint                                                                                                                          |
| `<user-data-dir>` 的 bookmarks 文件      | Folder 绑定的书签，启动前合并                                                                                                                                          |
| 扩展目录                                 | 通过 `--load-extension` / `--shardx-extension-library` 交给引擎                                                                                                        |
| `<user-data-dir>/DevToolsActivePort`     | CDP 启动后由引擎写入，启动器读取端口和路径                                                                                                                             |

官方不写应用包名、进程名、Dock 名称或 `chrome://` 注册表；这些不在 Profile
配置或 argv 的可覆盖范围内。

官方 Rust SDK 又是另一条路径：它不生成也不传 `--shardx-profile-icon`，并且在
非 headless、非 CDP 启动时会追加 `--restore-last-session`。Raccoon 的 SDK 采用
Launcher 语义，不传 `--restore-last-session`，同时补了图标开关；Raccoon 的
ShardBrowser Provider 当前始终走 CDP，因此官方 SDK 的 restore 分支本来也不会触发。

### Raccoon 当前注入清单与差异

| 参数                                                                              | Raccoon 条件                                                                     | 与官方差异                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--fingerprint-profile`、`--user-data-dir`、`--no-first-run`                      | 总是                                                                             | 一致                                                                                                                                                                                                                                                                                                                                                                                        |
| `--shardx-profile-icon=<png>`                                                     | 图标生成成功                                                                     | 已补；生成风格不同。当前安装包是旧构建，尚未把该参数交给内核                                                                                                                                                                                                                                                                                                                                |
| `--shardx-hide-profile-name`                                                      | 工作台关闭“显示 Profile 名称”时                                                  | 已接入；开启时仍显示名称                                                                                                                                                                                                                                                                                                                                                                    |
| `--shardx-profile-pill-color`                                                     | 配置 `_meta.color`                                                               | 与官方显示名称分支一致                                                                                                                                                                                                                                                                                                                                                                      |
| `--disable-extensions-except` / `--load-extension` / `--shardx-extension-library` | 有扩展                                                                           | 条件接近，内核能力判断来自本仓库 SDK                                                                                                                                                                                                                                                                                                                                                        |
| `--disable-features=WebGPU`                                                       | 无 `webgpu` 且非 Linux 桌面                                                      | 官方只判断 `webgpu`                                                                                                                                                                                                                                                                                                                                                                         |
| `--hide-crash-restore-bubble`                                                     | 非 headless                                                                      | Raccoon 正常路径始终 CDP；官方 CDP 时不加                                                                                                                                                                                                                                                                                                                                                   |
| `--restore-last-session`                                                          | 源码从不；当前已安装旧包包含该开关                                               | 官方 Launcher 从不；旧 Raccoon 构建可能由更早的 SDK 注入；当前源码与 Provider 路径不会触发                                                                                                                                                                                                                                                                                                  |
| `--proxy-server`                                                                  | 绑定代理                                                                         | 一致                                                                                                                                                                                                                                                                                                                                                                                        |
| `--proxy-bypass-list=<-loopback>`                                                 | 绑定代理                                                                         | Raccoon 独有，强制 loopback 也走代理                                                                                                                                                                                                                                                                                                                                                        |
| `--no-proxy-server`                                                               | 直连                                                                             | Raccoon 独有，显式禁止系统代理                                                                                                                                                                                                                                                                                                                                                              |
| `--enable-quic` / `--disable-quic`                                                | 绑定代理；SOCKS5 会实时探测 UDP，失败时禁用 QUIC                                 | 与官方接近：Raccoon SDK 用实时 SOCKS5 UDP 探测决定 QUIC；HTTP/HTTPS 代理固定关闭。官方还处理“启动器不能发 UDP”而降级保留 UDP 的分支，Raccoon 没有该分支                                                                                                                                                                                                                                     |
| WebRTC 三个开关                                                                   | 按指纹；`auto` 在绑定代理但 UDP 不可用时降为 `tcp_only`                          | 与官方接近；官方还会在本机无法发送 UDP 时保留 UDP/auto，Raccoon 直接按探测失败处理                                                                                                                                                                                                                                                                                                          |
| `--shardx-real-screen`                                                            | 工作台设置 `screen_resolution_mode=real`，且非手机、未设置 `_meta.screen_custom` | 已有全局开关，默认 `fingerprint`，与官方同义；Raccoon 不改写已保存指纹，只请求宿主屏幕。窗口尺寸与宿主屏幕的实机行为尚未验证                                                                                                                                                                                                                                                                |
| `--shardx-bus` / `--shardx-bus-token` / `--shardx-sync-profile`                   | 总是；每次启动生成独立准入 token                                                 | Raccoon 的 loopback `sync_bus` 服务同步组与本机换 IP；已实现同组 `t` 输入转发、暂停、排列、排除、close 和换 IP 应答。原浏览器表单填充助手（`helper` 报告/面板/填充）已整体移除；焦点改由 CDP 命令处理                                                                                                                                                                                       |
| `--shardx-helper`                                                                 | 从不                                                                             | 浏览器表单填充助手已移除，启动路径不再注入该开关；`MANAGED` 参数拦截表仍禁止操作者手动传入                                                                                                                                                                                                                                                                                                  |
| `--shardx-camera`                                                                 | 工作台 `camera_enabled=true`，且 Profile 未覆盖为“本机摄像头”                    | 已接入全局开关与逐 Profile 来源；`host` 不注入，页面可枚举 OBS Virtual Camera；`virtual` 强制注入。逐 Profile 设备名称按视频输入逐项写入 `media_devices.video_input_labels`，空项回退真实名，内核原生只替换 `enumerateDevices()` 标签；`MediaStreamTrack.label` 仍是系统名或 `Camera`，Raccoon 不做页面脚本覆盖；视频/图片/屏幕区域仍只在内核运行中工具栏选择，官方 Launcher 也没有来源参数 |
| `--shardx-sync-group`                                                             | `browser_sync_start` / `start_profile_synced`                                    | 已接入组校验、同步启动、面板、暂停、排列、排除和关闭；尚未实机验证输入协议                                                                                                                                                                                                                                                                                                                  |
| `--shardx-change-ip` / `--shardx-change-ip-key`                                   | 手动或插件代理存在换 IP 链接；快捷键非空才加 key                                 | 已接入代理表、Tauri 命令、代理编辑、设置、Provider 注入和 bus 应答；尚未用真实服务商链接联调；157 Framework 不含该开关，158 Framework 已含                                                                                                                                                                                                                                                  |
| `--remote-debugging-port=0`、`--remote-allow-origins=*`、`--shardx-automation`    | 总是                                                                             | Raccoon 总是 CDP；官方只在自动化启动时加                                                                                                                                                                                                                                                                                                                                                    |
| `--remote-debugging-address=127.0.0.1`                                            | 总是                                                                             | Raccoon 独有                                                                                                                                                                                                                                                                                                                                                                                |
| `--headless=new`                                                                  | headless                                                                         | 一致                                                                                                                                                                                                                                                                                                                                                                                        |
| `--shardx-android-media`                                                          | 指纹声明手机且 `_meta.android_media`                                             | 与官方条件一致                                                                                                                                                                                                                                                                                                                                                                              |
| `--ozone-platform=x11`                                                            | 从不                                                                             | Raccoon 未注入；官方仅在 Linux 且检测到 `DISPLAY` 时固定 X11                                                                                                                                                                                                                                                                                                                                |
| `--use-mock-keychain`（macOS）/`--password-store=basic`（Linux）                  | 总是                                                                             | Raccoon 独有，用于 Cookie 导入导出的 OSCrypt 一致性                                                                                                                                                                                                                                                                                                                                         |
| `--lang=<locale>`                                                                 | `ui_language=profile` 且有语言                                                   | Raccoon 独有；官方只把 `ui_language` 写进引擎配置                                                                                                                                                                                                                                                                                                                                           |
| 位置参数 `<start_url>`                                                            | 原生表单“启动时打开”非空                                                         | Raccoon 独有；官方没有 URL 参数；留空不传，仍由内核启动页设置决定                                                                                                                                                                                                                                                                                                                           |

官方还会把设置里的“额外启动参数”解析后追加到命令行末尾，因此操作者的开关可以
覆盖前面的重复项。Raccoon 已把全局“额外启动参数”加入设置页，并在 Provider
注入的受管参数之后、位置参数 `start_url` 之前追加；身份、网络、扩展、调试、
图标、摄像头和窗口尺寸等受管开关会被拒绝，因此它不是任意覆盖，也不能绕过
Profile 的代理与独占锁。官方团队 Profile 还会追加 team 专用参数和额外的扩展限制，
Raccoon 没有团队 Profile 概念，不在当前对照范围。

当前安装包与源码不是同一版本：`/Applications/Raccoon.app`（2026-11-22 构建）的
二进制只有 `--restore-last-session`、`--shardx-hide-profile-name`、
`--shardx-real-screen` 等旧参数，没有 `--shardx-profile-icon`、
`--shardx-camera`、`--shardx-change-ip` 或 `--shardx-sync-group`。
本机 Raccoon 数据目录已在 2026-11-25 00:30 生成一个
`profiles/shardbrowser/profile-icons/*.png`，说明当前源码路径已经能生成图标；
但旧安装包二进制不认识 `--shardx-profile-icon`，所以不会把这个文件交给内核。
因此从当前安装包启动仍会落到内核自带的 Chromium/ShardX 图标，而不是本轮源码
生成的 Profile 图标。
官方 `/Applications/ShardBrowser Launcher.app` 的二进制包含
`--shardx-profile-icon`，其 `runtime/profile-icons` 下已有生成的 PNG，这是同一个
内核在不同启动器下显示不同图标的原因。重新构建并替换 Raccoon 安装包之前，
源码改动不会改变现有安装包的行为。

官方安装包也要区分版本：本机 `/Applications/ShardBrowser Launcher.app` 是 2.1.5，
其二进制含 `--shardx-profile-icon`、`--shardx-camera`、`--shardx-helper`、
`--shardx-sync-group` 和 `--shardx-real-screen`，但不含 `--shardx-change-ip`；
GitHub `main` 的 `launch.rs` 已加入换 IP 开关。因此换 IP 对照以 `main` 为准，
不能拿本机 2.1.5 包的行为反推当前 `main`。

配置文件差异：官方在写 `fingerprint.json` 前删除 `_meta`，并且只在
`ui_language == "profile"` 时保留 `ui_language`。Raccoon 本轮已改为同样的
`engine_config` 语义；此前会把 Raccoon 的 `id`、`color`、`gpu_preset_id`、
`extensions`、`raccoon_tag_ids` 等写进引擎指纹。图标生成和颜色读取在删除
`_meta` 之前完成，不受影响。

Widevine 差异：官方会从已有 Profile 收割更新版本、并可从 Google 组件服务拉取；
Raccoon 已接入等价源码链路：在 `<v2>/widevine-cdm` 建中央缓存，启动前扫描所有
本地 ShardBrowser Profile 的 `WidevineCdm/<version>/` 并按版本号收割最新副本，
再安装到当前 Profile。缓存过期时向
`https://update.googleapis.com/service/update2/json` 请求组件更新；有代理时经
该 Profile 代理，无代理时直连。首次无缓存最多等待 45 秒，已有缓存时后台刷新
最多 180 秒，5 小时内不重复检查；更新失败不阻断启动。

CRX3 下载同时校验 Google offer 的大小与 SHA-256、CRX3 签名和组件 ID，拒绝 header
内夹带 ZIP 标记、符号链接和超量解压。上述行为只有源码和单元测试，未进行真实
Google 网络请求、真实 CDM 播放或跨 Profile 收割实机验收。

### 当前边界与未实机验证

- `chrome://raccoon`：本机 157/158 内核只注册 `chrome://shardx`，二进制里没有
  `chrome://raccoon` 主机名或可配置的 WebUI 别名。启动参数、`start_url` 或
  `Preferences` 都不能注册新的 `chrome://` scheme；需要修改闭源内核的 WebUI
  注册和资源包，不能把本地 HTTP 页面冒充成 `chrome://raccoon`。Raccoon 源码
  已增加内核能力检测：只有具体内核版本目录的浏览器归档顶层带有
  `raccoon-capabilities.json` 且声明 `webuiHosts: ["raccoon"]` 时，空起始网址
  的 Profile 才会显式传入 `chrome://raccoon`；缺少声明时继续使用内核默认页。
  当前 157/158 都没有该文件，因此实际启动仍不是 Raccoon 页。内核侧交付要求见
  [`chrome://raccoon` 内置启动页规格](superpowers/specs/2026-11-24-raccoon-webui-start-page-design.md)。
- 换 IP：源码链路已经覆盖 `browser_proxy_rotation` 表、三个 Tauri 命令、代理编辑
  弹窗、设置快捷键、Provider 注入和 bus 的 `{"change_ip":true}` 应答；但没有用
  真实服务商链接验证失败提示或浏览器重连。换 IP 前会先读取当前代理出口 IP，
  请求接受后轮询代理出口并返回 `before`、`ip`、`country` 和 `changed`；出口未变化
  按成功但 `changed:false` 处理，不伪装成换 IP 失败；历史检测结果不参与判断。
  HTTP 与 MCP 使用同一结果。157 内核不认识该开关，只有 158 才具备运行前提。
- 同步组：源码已覆盖同一 Workspace、至少两个 Profile、去重、手机/桌面不混、
  手机同尺寸校验，以及批量启动、同步面板、暂停、排列、排除和关闭。输入事件通过
  与 Helper 共用的 loopback bus 转发；尚未用 158 内核实机验证鼠标/键盘帧格式、
  手机尺寸、面板窗口和关闭行为。
- 图标：生成、缓存和注入源码已存在，官方图标与 Raccoon 图标的字体/形状不同；
  本机数据目录已生成一个 `profile-icons/*.png`，但当前安装包未重建，旧二进制
  不认识 `--shardx-profile-icon`，尚未实机确认窗口、Dock、任务栏和 Alt-Tab 的最终效果。
  Raccoon 内置字形只覆盖 ASCII，中文名目前落到 `PROFILE` 占位字样但仍按原名称
  派生底色；官方 Noto Sans Bold 也不含 CJK 字形，因此双方都尚未做到中文名逐字
  排版。要显示真实中文名称，后续需引入字体栅格化与可分发的中文字体，或改由
  前端 Canvas 生成后交给原生层，不能拿占位字样冒充已完成。
- 摄像头：全局 `camera_enabled`、逐 Profile 来源和 `--shardx-camera` 已接入；
  `host` 不注入并交由页面枚举宿主设备，`virtual` 强制注入。OBS Virtual Camera
  属于宿主设备，需在 OBS 中启动虚拟摄像头后由页面选择；真实设备枚举、权限和
  工具栏交互尚未实机验证。视频文件、静态图片、屏幕区域仍只在内核工具栏选择。
- 真实屏幕、崩溃气泡和 Widevine：源码已注入/预热/联网更新，但没有在本轮启动
  真实内核验证宿主屏幕、CDP 启动下的气泡行为、Google 组件更新或 CDM 播放。
- 旧 Profile 兼容：`settings.shardbrowser = None` 的启动路径也已统一补入摄像头、
  真实屏幕、崩溃气泡、Android media、WebRTC 和名称胶囊颜色；同样未实机验证。
- 品牌：v2 侧栏标题和 Raccoon 自有内核/指纹文案已改为 Raccoon／浏览器；
  原生侧栏已移除 ShardLogo/ShardMini 品牌标记与 ProxyShard 商店入口，命令面板
  不再提供 shardbrowser.com 和 ProxyShard 页面；Provider 名称、Workspace 连接名、
  上游 URL 和 MIT 归属仍保留 ShardBrowser。
  原生入口不挂载 `PsTrialModal`；`proxyshard`/`team` 深链会落到设置页，旧 App
  壳中的 ProxyShard 页面和试用弹窗不在 Raccoon 原生可达路径上。
  内核 `Info.plist` 仍是 `CFBundleName=ShardX`、`CFBundleIdentifier=org.chromium.Chromium`，
  应用名/Dock 名称不能靠 argv 改成 Raccoon，必须改内核包元数据并处理签名。

### 本轮检查

- `rustfmt --edition 2021 --check`：`packages/shardx-sdk/src/browser.rs`、
  `runtime.rs` 通过。
- `rustfmt --edition 2024 --check`：Provider、helper bus、sync、代理库、图标模块、
  WindowService、设置、数据库入口、启动参数和模板模块通过。
- `pnpm --filter @raccoon/desktop-v2 exec tsc --noEmit` 通过；
  改动文件的 ESLint、Prettier 和 `git diff --check` 通过。
- `launch-args.test.ts`、`profile-template-preset.test.ts` 与
  `native-form-state.test.ts` 共 14 项通过，覆盖启动参数解析/受管开关拒绝、
  模板设置映射和额外参数脏状态。
- 2026-11-25 Profile 生命周期与官方平铺字段：`node --test
packages/automation-mcp/test/client.test.js
packages/automation-mcp/test/server.test.js` 9 项通过，MCP 工具数为 63；
  `profile-template-preset.test.ts` 与 `launch-args.test.ts` 10 项通过。
  `@nexus/contracts`、`@raccoon/desktop-v2` 无产物 TypeScript 检查通过；
  相关 Rust 文件 rustfmt 和 `git diff --check` 通过。未执行 Cargo 编译/测试。
- 未执行 Cargo 编译/测试、Tauri/应用构建、真实内核启动或图标实机验证。

## 2026-11-25 官方 Launcher 功能接入差距

以下对照基于官方 README、OpenAPI 和仓库文件树，不以本机安装包版本代替
`main`。状态只描述当前 Raccoon 源码和已经记录的验证结果；“已接入”不等于
真实内核、真实代理或双平台验收通过。

| 官方能力                                                           | Raccoon 当前状态                                                                                                                                                                                                                                                                                                                                                                                                                       | 仍未接入的部分                                                                                                                                                                                   |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Profile 工作台：Folder、标签、置顶、克隆、配置导入导出、Cookie I/O | 已接入                                                                                                                                                                                                                                                                                                                                                                                                                                 | 完整会话/站点存储迁移仍只在受管 CloakBrowser 转移链中，不等于通用 ShardBrowser 同步                                                                                                              |
| 指纹库、硬件随机化、GPU/OS 选择、Android 指纹                      | 已接入 SDK 运行时指纹库、导入和随机化；模板来源支持按 OS 回退，普通创建保持显式来源严格                                                                                                                                                                                                                                                                                                                                                | 完整模板来源选择 UI；库数量随内核/SDK 归档，不单独保证固定 220 条                                                                                                                                |
| 代理库、批量导入、TCP/UDP/Geo 检测、代理出口一致性                 | 已接入                                                                                                                                                                                                                                                                                                                                                                                                                                 | 官方代理商店/订单入口不属于当前 Raccoon 产品边界                                                                                                                                                 |
| 内核下载、版本固定、按 Profile 独占启动                            | 已接入；启动取消已贯通到最终 spawn 前；ShardBrowser 与 CloakBrowser 支持静默检查、相等版本不下载和后台安装                                                                                                                                                                                                                                                                                                                             | 自动更新节流、并发下载队列和官方更新通道仍需真实网络验收                                                                                                                                         |
| 首启自动运行时、指纹库 CDN 与 ETag                                 | 已接入已启用 Provider 的静默检查与后台内核下载；最新版本相等时不再提供下载入口，版本固定和 Profile 独占保持                                                                                                                                                                                                                                                                                                                            | 首次启动补齐其他运行组件、指纹库 CDN/ETag 增量更新和官方运行时完整更新通道仍待验收                                                                                                               |
| 命名 Profile 模板                                                  | **仅 ShardBrowser Workspace**：默认模板、设置页管理、新建时逐次选择、表单内“另存为模板”；HTTP/MCP 列表、保存、删除和从模板创建；模板带稳定幂等、OS 回退和标签失败重试补偿                                                                                                                                                                                                                                                              | 真实模板创建/启动及双平台 UI 验收                                                                                                                                                                |
| 扩展库、扩展更新、Folder 书签                                      | 已接入 URL/CRX/ZIP 导入、manifest 元数据、更新检查与应用、Folder 书签合并和启动注入；HTTP/MCP 读写路由已接入                                                                                                                                                                                                                                                                                                                           | Web Store 更新和书签写入尚未在真实内核、真实网络验收                                                                                                                                             |
| 自定义窗口图标                                                     | 源码已生成 PNG 并注入 `--shardx-profile-icon`                                                                                                                                                                                                                                                                                                                                                                                          | 当前安装包是旧构建；平台专属造型、中文名字形和实机验证未完成                                                                                                                                     |
| 额外启动参数                                                       | **仅 ShardBrowser Workspace**：全局 ShardBrowser 设置、逐 Profile 字段、官方同义 tokenizer、受管开关拒绝、危险开关警告、受管开关之后追加                                                                                                                                                                                                                                                                                               | 未用真实内核验证开关效果                                                                                                                                                                         |
| 显示/隐藏 Profile 名称                                             | 已接入设置与 `--shardx-hide-profile-name` 注入                                                                                                                                                                                                                                                                                                                                                                                         | 实机标题/地址栏胶囊验收；名称仍来自 `fingerprint.json`，不是独立 argv                                                                                                                            |
| 摄像头配置                                                         | **仅 ShardBrowser Workspace**：全局虚拟摄像头开关、逐 Profile 来源（跟随全局 / ShardX 虚拟 / OBS 虚拟摄像头跟随指纹 / 本机摄像头）、模板保存和 `--shardx-camera` 注入；macOS 下 `obs` 通过进程内 AVFoundation 桥接复用本机 OBS Virtual Camera 流，屏蔽其他宿主相机并原生统一 `enumerateDevices()` 与 `MediaStreamTrack.label`；Profile 表单按视频输入逐项保存并在模板中恢复 `media_devices.video_input_labels`；其他接入不读取这些字段 | 非 `obs` 模式下设备名称只原生影响 `enumerateDevices()`；Windows 的 OBS 指纹桥接尚未接入（启动时显式报不支持）。视频文件、静态图片、屏幕区域仍只在内核 `CameraPanel` 中选择；OBS 网络推流尚未桥接 |
| Android DRM、WebRTC、QUIC                                          | Profile 配置和启动参数透传已接入                                                                                                                                                                                                                                                                                                                                                                                                       | 真实内核上的 L1 应答、UDP relay、QUIC 和 WebRTC 出口行为尚未验收                                                                                                                                 |
| 自动打开网址                                                       | 已接入：`startUrl` 经校验后作为位置参数                                                                                                                                                                                                                                                                                                                                                                                                | 官方没有该 URL 参数，此项属于 Raccoon 扩展；不能与“恢复上次会话”混为一谈                                                                                                                         |
| 自定义 GeoIP、探测主机、STUN                                       | 未接入                                                                                                                                                                                                                                                                                                                                                                                                                                 | 官方可选 GeoIP 服务、自定义 URL、TCP/UDP 探测主机和 STUN 地址；Raccoon 使用固定实现                                                                                                              |
| 直连启动询问                                                       | **仅 ShardBrowser Profile**：Tauri、HTTP、自动化 Run、Agent Job 和前端均要求 `confirmDirect=true`；缺省为拒绝；其他 Provider 的直连启动不借用此规则                                                                                                                                                                                                                                                                                    | 真实内核和批量/Agent 交互验收                                                                                                                                                                    |
| Helper 开关                                                        | 已接入设置；关闭时不注入 `--shardx-helper`                                                                                                                                                                                                                                                                                                                                                                                             | Helper 的完整 `focus`/`quit` 消息和按 trigger kind 过滤尚未接入                                                                                                                                  |
| 完整本地 HTTP API                                                  | 已接入 `/profiles` 生命周期、`/profiles/temporary`、`/templates/:id/profiles`、`/running`、`/trash`、`/profiles/:id/launch-cancel`、Cookie 导入导出、Folder、标签、模板、代理、扩展、书签、指纹生成/库、`/automation/*`、`/health`；支持官方平铺 Profile 创建/编辑字段和 `headless`                                                                                                                                                    | 非 CDP 启动；内联代理完整对齐官方“入库、去重、全量测试后绑定”；`headless` 与真实换 IP 尚未实机验证                                                                                               |
| MCP Profile 编排                                                   | 63 个工具：自动化项目/模块/Fleet，Profile 生命周期、临时 Profile、模板创建、启动取消，以及显式官方平铺创建/编辑；Folder、标签、模板、Cookie、代理、指纹、扩展和书签                                                                                                                                                                                                                                                                    | 官方浏览器 CDP 工具（导航、点击、输入、等待、截图、标签页、网络拦截等）、模板内嵌指纹选择                                                                                                        |
| 团队 Spaces 与自托管同步                                           | 未接入                                                                                                                                                                                                                                                                                                                                                                                                                                 | 团队、成员权限、邀请、远程 Profile、团队回收站、团队自动化、个人跨设备同步和冲突保留                                                                                                             |
| 临时/一次性 Profile                                                | 已接入 `POST /profiles/temporary` 和 MCP：普通列表隐藏、停止即永久删除、浏览器自然关闭后清理、启动时清扫崩溃遗留、内联单代理、逐次噪声与刷新率；复用稳定 `operationId`                                                                                                                                                                                                                                                                 | 真实内核关闭事件、崩溃和代理失败路径的实机验收                                                                                                                                                   |
| 启动取消                                                           | 已接入 Tauri、HTTP 和 MCP；启动开始与最终 `spawn()` 前都会检查，取消且观察为停止时持久化 `cancelled` 并返回 `launch_cancelled`                                                                                                                                                                                                                                                                                                         | 只能在进程 spawn 前取消；未在真实慢启动、代理检测或内核下载路径验收                                                                                                                              |
| 同步组标签页/扩展弹窗                                              | 部分接入                                                                                                                                                                                                                                                                                                                                                                                                                               | 当前有同步启动、鼠标/键盘转发、填充、暂停、排列、排除；官方还同步标签页和扩展弹窗，并支持 `focus`/`quit` 消息与 trigger kind 过滤                                                                |
| 回收站保留策略                                                     | **仅 ShardBrowser Profile**：7 天自动过期；列表读取和应用启动清扫，先写标记再剔除缓存，保留 Cookie/登录/LocalStorage/IndexedDB；其他 Workspace 条目 `expires_at=null`，不自动清理缓存                                                                                                                                                                                                                                                  | 真实 Provider 永久删除、重启清扫和 Windows 验收                                                                                                                                                  |
| Widevine                                                           | **仅由 ShardBrowser Provider 启动路径调用**：中央缓存、跨 Profile 按版本收割、Google 组件更新、CRX3 校验；失败不阻断启动                                                                                                                                                                                                                                                                                                               | 真实 Google 网络、代理路径、CDM 播放和跨 Profile 实机验收                                                                                                                                        |
| `chrome://shardx` / `chrome://raccoon` 内置页                      | 未接入                                                                                                                                                                                                                                                                                                                                                                                                                                 | 本机 157/158 只注册 `chrome://shardx`；Raccoon 需要内核注册 `chrome://raccoon` 及资源包，不能用本地 HTTP 冒充                                                                                    |
| 独立 Python / Node SDK                                             | 未接入                                                                                                                                                                                                                                                                                                                                                                                                                                 | Raccoon 当前只有本仓库 Rust `shardx` SDK；官方三语言 SDK 共用同一预启动管线                                                                                                                      |
| 引导 Tour、首次使用教程                                            | 未挂载                                                                                                                                                                                                                                                                                                                                                                                                                                 | 上游 Tour/Onboarding 组件仍在源码中，但原生入口没有挂载；官方有首次启动和页面级 Tour，Raccoon 当前以空状态和设置说明替代                                                                         |
| 可移动数据根                                                       | 源码已接入 `data_root_migrate`、迁移锁、复制校验和 Profile/Agent 阻断                                                                                                                                                                                                                                                                                                                                                                  | 真实跨磁盘迁移、断电/中断恢复和 Windows 验收未执行                                                                                                                                               |

优先级建议：

1. 继续补齐 **Profile HTTP API** 的非 CDP 策略和内联代理完整语义；启动取消、
   官方换 IP 的 `before`/`ip`/`country`/`changed` 返回和 `headless` 已接入源码，
   但尚未实机验证，生命周期主干仍需真实内核验证。
2. **MCP Profile 生命周期** 已接入同一 Rust 边界，包括临时 Profile、模板创建、
   启动取消和官方平铺创建/编辑；下一步补浏览器 CDP 工具，不应各自维护一套
   Profile 状态。
3. **团队 Spaces / 自托管同步** 是独立产品面，涉及权限、租约、冲突和加密，
   不能作为普通 Profile 命令的薄包装。
4. 摄像头逐 Profile 的 `host` / `virtual` 来源已接入；OBS Virtual Camera 的实机
   枚举、视频/图片/屏幕区域和 OBS 网络推流桥接仍待真实内核与双平台验收。

## 内置支付连通性验证（多 Workspace 兼容，源码接入）

> 本节记录主应用内置支付验证能力，与独立插件机制正交；不替代目标商户的真实结账风控测试。

### 能力范围与双模式

- **命令与入口**：Rust 命令 `browser_payment_verify_proxies` 与 `browser_payment_verify_profile`，对应前端命令 `proxy.verifyPayment`（代理库行右键、批量操作栏、命令面板，单次 1 至 50 条）和 `profile.verifyPayment`（全 Workspace Profile 行右键、Peek 菜单、命令面板）。
- **快速隧道验证（`fast`）**：在 Rust 侧直接通过目标代理（`HTTP CONNECT`、`SOCKS5` 域名解析、`HTTPS`、`Direct`）并发探测 Stripe（`js.stripe.com`、`api.stripe.com`、`m.stripe.com`、`checkout.stripe.com` 可选）与 PayPal（`www.paypal.com`、`www.sandbox.paypal.com` 可选、`c.paypal.com` 可选）端点，区分 `pass`、`blocked`（代理 HTTP 403 或 SOCKS 规则拒绝）、`auth_failed`（407/SOCKS 鉴权失败）、`failed`（隧道中断/超时/不可达）与 `unsupported_provider_proxy`；诊断文本经过凭据脱敏，不泄露代理账号密码。
- **浏览器表单实测（`live`，仅 Stripe）**：针对运行中的 Chromium 内核 Profile 通过 `WindowService::cdp_info` 连接 CDP，创建隔离标签页加载 `https://example.com/`，挂载 Stripe Payment Element 测试公钥（`pk_test_TYooMQauvdEDq54NiTphI7jx`）并监听 `ready` / `loaderror` 与 `Network.loadingFailed`，最后关闭临时标签页。

### 跨 Workspace 兼容矩阵

| Workspace Provider                            | 快速隧道验证（`fast`）                                                  | 浏览器表单实测（`live` CDP）                                  | 备注                                   |
| --------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------- | -------------------------------------- |
| `ShardBrowser` / `CloakBrowser` / `AliasMode` | 支持（按 `direct` / `custom` / `proxy_plugin` 解析）                    | 支持 Chromium 内核（`AliasMode Firefox` 无 CDP 时会显式报错） | 自定义或代理库绑定均无需重启即可快检   |
| `BitBrowser` / `AdsPower`                     | 自定义/代理库支持；`provider` 内置代理返回 `unsupported_provider_proxy` | 支持（Profile 运行且本机管理 API 可达时提供 CDP）             | 厂商内置代理提示改用运行态 `live` 实测 |
| `Camoufox`                                    | 支持（按实际出站代理模式解析）                                          | 不支持（`supportsLiveCdp: false`）                            | 界面禁用 `live` 选项并保留快速隧道探测 |

### 验证边界

- 当前仅完成本地契约类型检查、`rustfmt`、Vitest 单测与前端静态规则校验，**未**在本环境中执行全量 Rust 编译测试或对真实第三方支付商户页面的完整下单验证。

## Raccoon 窗口助手内置诊断与支付检测（v0.3.0，源码接入）

> `extensions/raccoon-companion/` 在保留零指纹 MV3 约束（无 `key`、无 `content_scripts`、无 `host_permissions`、无 `web_accessible_resources`、CSP `connect-src 'none'` 与 `script-src 'self'`，仅补充 `frame-src 'self'` 供同源空白 iframe 一致性检查）的前提下，在 `chrome://raccoon` 全页与侧边栏中新增**环境检测（`who-are-you`）**与**支付检测**两个内置视图。

- **环境与指纹检测（`extensions/raccoon-companion/who/*` + `apps/desktop/src-tauri/src/core/companion_who.rs`）**：
  - 完整迁移 `yt1988/who-are-you`（MIT License）的 7 大分组共 136 项探测指标、15 项伪装一致性检查与 `A+`–`F` 评分、4 项协议检查、自然语言访客画像、目标地区 5 项清单、7 环指纹卡片与稳定性对比、最近 10 次历史趋势、OpenRTB 竞价请求预览、脱敏文字/JSON 导出与打印，以及全部交互式测试（打字节奏、本地 JPEG EXIF、本地字体访问、游戏手柄、精确定位距离、运动传感器、7 家追踪器拦截实测、FP-Agent 鼠标轨迹监测）。
  - 所有需要出网的探测（Cloudflare Trace、IP 地理/ASN、DoH PTR、Tor 出口列表、双次 `edns.ip-api.com` DNS 泄露与轮换、多出口分流、IPv4/IPv6 双栈、广告脚本可达性、7 家追踪器 HEAD 探测）统一通过 Native Messaging RPC（`companion.who.networkProbe` / `companion.who.trackerProbe`）由 Rust 宿主沿当前 Profile 的精确代理执行（`socks5://` 规范化为 `socks5h://` 远端解析，不泄露代理凭据，不回退直连）；依赖外部专用原始套接字/第三方域探针的项（TCP SYN、JA4、HTTP/2、QUIC、ETag、跨站 Cookie、扩展资源扫描与服务端原始请求头回显）在离线扩展模式下显式标示“没有配置测量点”或离线说明，不伪造读数。
- **窗口内支付连通性验证（`extensions/raccoon-companion/payment/payment-panel.mjs` + `companion.payment.verify`）**：
  - 直接复用 Rust `core/payment_verify.rs` 的 `verify_profile`，在窗口助手内按当前 Profile 路由执行 Stripe / PayPal / 全部网关快速隧道检测或运行中浏览器 CDP 表单实测，并支持一键复制诊断报告。
- **验证边界**：已完成扩展清单/打包表静态检查、Vitest（核心推理/EXIF/引擎/UI/支付面板与原工作台 UI）测试、TypeScript 无产物检查、`node --check` 与 `rustfmt --check`；未在本地执行 Rust 编译/测试、Tauri 打包或真实 Chromium 浏览器内 Native Messaging 联调。
