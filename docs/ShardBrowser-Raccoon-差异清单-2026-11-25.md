# Raccoon × ShardBrowser 浏览器注入差异清单

> 对照日期：2026-11-25（2026-11-28 刷新）  
> 官方快照：`ProxyShard/ShardBrowser` commit `254896c2ff769e5c9be20201dca74152d84fd80b`  
> 本机官方包：`/Applications/ShardBrowser Launcher.app` 2.1.5  
> 本机 Raccoon 包：`/Applications/Raccoon.app`，2026-11-22 22:38 构建  
> 原则：**源码接入 ≠ 编译通过 ≠ 安装包生效 ≠ 真实内核/网络验收通过**。

## 0. 先给结论

| 问题                                                  | 结论                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 为什么官方能显示自定义图标？                          | 官方启动器生成 512×512 PNG，并传 `--shardx-profile-icon=<绝对路径>`。同一内核看到该参数就使用图片，看不到就回退自带 Chromium/ShardX 图标。                                                                                                                                                                                                                                                       |
| 为什么 Raccoon 仍显示 Chromium 默认图标？             | 当前源码已经生成并传同名参数，但 `/Applications/Raccoon.app` 是旧构建，二进制里没有 `--shardx-profile-icon` 字符串。旧安装包不会执行新源码，必须重新构建并安装后才可能生效。                                                                                                                                                                                                                     |
| Raccoon 能否自定义浏览器名称？                        | 能改“窗口/地址栏显示的 Profile 名称”，不能改应用包名。名称来自 `<user-data-dir>/fingerprint.json` 顶层 `name`，不是独立 CLI；`--shardx-hide-profile-name` 只隐藏，`--shardx-profile-pill-color` 只改胶囊颜色。                                                                                                                                                                                   |
| 自动打开网址是官方参数吗？                            | 不是。官方 Launcher 不传启动 URL。官方 Rust SDK 只在非 headless、非 CDP 时传 `--restore-last-session`。Raccoon 的 `startUrl` 是自有扩展，把校验后的 HTTP(S) URL 作为位置参数。                                                                                                                                                                                                                   |
| 摄像头视频/图片/屏幕区域/设备名能靠 Launcher 注入吗？ | 部分可以。官方 Launcher 只有全局 `--shardx-camera`；视频/图片/屏幕区域由运行中浏览器的摄像头工具栏选择。设备名按视频输入逐项写入指纹的 `media_devices.video_input_labels`，空项回退真实名；内核原生只替换 `enumerateDevices()` 标签，`MediaStreamTrack.label` 仍是系统名或 `Camera`，页面可以对比两者。Raccoon 已开放逐 Profile 输入并移除可检测的页面脚本覆盖；其余来源仍没有稳定的持久化协议。 |
| 五项功能完成到什么程度？                              | Widevine、直连确认、7 天回收站、模板/逐 Profile 参数、摄像头全局开关和逐 Profile 设备名已接入源码。以上均是 **ShardBrowser Workspace/Profile 定义**，已从其他 Provider 的 UI 与运行路径隔离。未执行 Cargo/Tauri/应用构建，也未做真实网络与真实内核验收。                                                                                                                                         |

## 1. 自定义图标的真实链路

官方 Launcher 的顺序是：

1. 从 Profile 配置顶层 `name` 取显示名，从 `_meta.color` 取颜色。
2. `profile_icon::ensure_icon(runtime_dir, name, color)` 生成 512×512 PNG。
3. 图标缓存到 `runtime/profile-icons/<hash>.png`。
4. 启动内核时传：

```text
--shardx-profile-icon=/绝对路径/runtime/profile-icons/<hash>.png
```

Raccoon 当前源码已完成对应链路：

- 生成：`apps/desktop/src-tauri/src/core/browser/shardbrowser_icon.rs`
- 注入：`apps/desktop/src-tauri/src/core/browser/providers/shardbrowser.rs`
- SDK 参数校验：`packages/shardx-sdk/src/browser.rs`
- 缓存目录：`<profiles_root>/shardbrowser/profile-icons/<sha256>.png`
- SDK 只接受存在、绝对路径的 PNG；不满足就忽略，避免传坏参数。

根因不是内核差异，而是**Launcher 二进制版本差异**：

```text
/Applications/ShardBrowser Launcher.app/Contents/MacOS/shardbrowser-launcher
  含 --shardx-profile-icon

/Applications/Raccoon.app/Contents/MacOS/nexus-desktop
  不含 --shardx-profile-icon
```

本机 Raccoon 数据目录已出现 `profiles/shardbrowser/profile-icons/*.png`，说明当前源码路径
已经能生成图标；但旧安装包二进制不认识该参数，所以窗口仍显示内核默认图标。
只有用户明确要求并执行重新构建、替换安装包后，才能验证图标在窗口/任务栏/Alt-Tab
中的最终效果。

### 图标与应用程序身份

`--shardx-profile-icon` 提供 Profile 的运行时图像。官方 `profile_icon.rs` 的模块
注释明确把 Dock、taskbar 和 Alt-Tab 列为设计目标，因此不能把它简化成“只影响
窗口标题栏图标”。当前旧 Raccoon 安装包没有传入该参数，重建后的 macOS Dock
覆盖效果仍需实机确认。

该参数不改变应用包身份：

- `CFBundleName`
- `CFBundleDisplayName`
- `CFBundleIdentifier`
- `.app` 包内的静态应用图标资源
- 菜单栏应用名
- 进程名、可执行文件名

本机 157/158 内核仍是：

```text
CFBundleName=ShardX
CFBundleDisplayName=ShardX
CFBundleIdentifier=org.chromium.Chromium
```

要改应用包名称、包身份或 Finder 中显示的静态应用图标，必须改内核 `.app`
元数据并重新签名，不能靠 Profile argv 完成。

另外，当前 Raccoon 图标字形只覆盖 ASCII；中文 Profile 名会落到 `PROFILE` 占位字样，
但底色仍按原名称派生。官方 Noto Sans Bold 也不含 CJK 字形，双方都还没有做到
中文逐字排版。

## 2. 浏览器名称、名称胶囊与颜色

官方没有 `--shardx-profile-name=<name>` 这种开关。Profile 名来自
`<user-data-dir>/fingerprint.json` 顶层 `name`，内核把它显示到窗口标题和地址栏。

| 能力               | 官方机制                            | Raccoon 状态                                               |
| ------------------ | ----------------------------------- | ---------------------------------------------------------- |
| 显示名称           | `fingerprint.json` 顶层 `name`      | 启动前把 Raccoon Profile 名称写回 `profile.config["name"]` |
| 隐藏名称           | `--shardx-hide-profile-name`        | 已接入工作台设置                                           |
| 名称胶囊颜色       | `--shardx-profile-pill-color=<hex>` | 已接入，读取颜色配置                                       |
| 独立名称参数       | 不存在                              | 不伪造                                                     |
| 应用包/Dock 显示名 | 不能由 argv 改                      | 仍由内核 `.app` 元数据决定                                 |

注意：官方 README 曾写作 `--shardx-profile-color`，但官方 `launch.rs` 实际使用
`--shardx-profile-pill-color`。以代码为准。

## 3. 自动打开网址与“恢复上次会话”

这是两条完全不同的路径：

| 路径              | 官方 Launcher                          | 官方 Rust SDK                                          | Raccoon                                          |
| ----------------- | -------------------------------------- | ------------------------------------------------------ | ------------------------------------------------ |
| 启动 URL 位置参数 | 不传                                   | 不传                                                   | `settings.startUrl` 非空时作为最后一个位置参数   |
| 恢复上次会话      | 不传                                   | 仅在 `!headless && !cdp` 时传 `--restore-last-session` | 正常路径始终 CDP，不传 restore                   |
| 启动页            | 内核自身“On startup”/`chrome://shardx` | SDK 的 restore 分支                                    | 留空由内核启动页决定；填写则打开指定 HTTP(S) URL |

Raccoon 的 `startUrl` 只接受不含账号密码的 `http://` 或 `https://` 地址，不能注册新的
`chrome://` host。`chrome://raccoon` 仍取决于闭源内核是否注册该 WebUI host；本机
157/158 只确认注册 `chrome://shardx`，所以不能用启动 URL 或 Preferences 冒充
`chrome://raccoon`。

## 4. 官方启动参数完整清单

以下按官方 `src-tauri/src/launch.rs::command_line` 的实际顺序列出。条件不满足时参数
不出现。

| 顺序 | 参数                                                        | 条件/说明                                                   |
| ---: | ----------------------------------------------------------- | ----------------------------------------------------------- |
|    1 | `--fingerprint-profile=<file>`                              | 总是；指向该 Profile 的 `fingerprint.json`                  |
|    2 | `--user-data-dir=<dir>`                                     | 总是；Profile 数据目录                                      |
|    3 | `--shardx-profile-icon=<png>`                               | 图标生成成功；绝对路径 PNG                                  |
|    4 | `--shardx-hide-profile-name`                                | 设置关闭“显示 Profile 名称”                                 |
|    5 | `--shardx-profile-pill-color=<hex>`                         | 未隐藏名称且配置了颜色                                      |
|    6 | `--no-first-run`                                            | 总是                                                        |
|    7 | `--disable-extensions-except=<list>`                        | 有扩展且（旧内核或团队 Profile）                            |
|    8 | `--load-extension=<list>`                                   | 有扩展                                                      |
|    9 | `--shardx-extension-library=<dir>`                          | 新内核支持独立扩展库                                        |
|   10 | `--disable-features=WebGPU`                                 | 指纹没有 `webgpu`                                           |
|   11 | `--hide-crash-restore-bubble`                               | 非 headless 且非 CDP                                        |
|   12 | `--proxy-server=<url>`                                      | 绑定代理                                                    |
|   13 | `--enable-quic` / `--disable-quic`                          | 绑定代理；按代理 UDP 探测结果二选一                         |
|   14 | `--force-webrtc-ip-handling-policy=disable_non_proxied_udp` | WebRTC `block`/`tcp_only`；或代理存在但 UDP 不可用的 `auto` |
|   15 | `--shardx-webrtc-policy=block` / `tcp_only`                 | 对应 WebRTC 策略                                            |
|   16 | `--shardx-webrtc-public-ip=<ip>`                            | `tcp_only` 且已知代理出口 IP                                |
|   17 | `--shardx-real-screen`                                      | 全局“真实屏幕”，且非手机、非手选屏幕                        |
|   18 | `--shardx-bus=127.0.0.1:<port>`                             | Launcher bus 已就绪                                         |
|   19 | `--shardx-bus-token=<token>`                                | 同上；准入令牌                                              |
|   20 | `--shardx-sync-profile=<profile-id>`                        | 同上；bus 中的 Profile 身份                                 |
|   21 | `--shardx-sync-group=<group>`                               | 同步组启动                                                  |
|   22 | `--shardx-helper`                                           | 设置开启表单填充 Helper                                     |
|   23 | `--shardx-camera`                                           | 设置开启虚拟摄像头；**没有来源路径参数**                    |
|   24 | `--shardx-change-ip`                                        | 代理存在换 IP 链接且 bus 已就绪                             |
|   25 | `--shardx-change-ip-key=<hotkey>`                           | 同上且快捷键非空                                            |
|   26 | `--remote-debugging-port=0`                                 | `cdp:true`                                                  |
|   27 | `--remote-allow-origins=*`                                  | `cdp:true`                                                  |
|   28 | `--shardx-automation`                                       | `cdp:true`；启用 Motion 自动化域                            |
|   29 | `--headless=new`                                            | `headless:true`                                             |
|   30 | `--ozone-platform=x11`                                      | Linux、检测到 `DISPLAY`、用户未自行覆盖                     |
|   31 | `--shardx-android-media`                                    | Profile 声明手机且 `_meta.android_media=true`               |
|   32 | 设置中的额外启动参数                                        | 操作者填写；最后追加，重复开关通常后者生效                  |
|    — | 启动 URL                                                    | 官方 Launcher **不传**                                      |

官方团队 Profile 还会先对额外参数做 team allowlist/限制，并可能改变扩展分支。
Raccoon 没有团队 Profile 概念，不在同一对照范围。

## 5. Raccoon 当前启动参数与官方差异

Raccoon 的实际注入顺序由 `packages/shardx-sdk/src/browser.rs` 与
`core/browser/providers/shardbrowser.rs` 决定。全局额外参数先追加，逐 Profile
额外参数后追加，最后才传位置参数。

| 顺序/参数                                                                         | Raccoon 条件                     | 与官方 Launcher 的差异                                                                                       |
| --------------------------------------------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `--fingerprint-profile`、`--user-data-dir`                                        | 总是                             | 一致                                                                                                         |
| `--shardx-profile-icon`                                                           | 图标生成成功                     | 已补；当前安装包旧，尚未实机生效；图标造型不同                                                               |
| `--no-first-run`                                                                  | 总是                             | 一致                                                                                                         |
| macOS `--use-mock-keychain` / Linux `--password-store=basic`                      | 总是                             | Raccoon 独有，用于 Cookie 导入导出的 OSCrypt 一致性                                                          |
| `--disable-features=WebGPU`                                                       | 无 `webgpu` 且非桌面 Linux       | 官方只判断 `webgpu`，不额外排除 Linux                                                                        |
| `--shardx-android-media`                                                          | 手机指纹且 `_meta.android_media` | 条件一致，但位置比官方更早                                                                                   |
| `--shardx-hide-profile-name`                                                      | 工作台关闭名称显示               | 一致                                                                                                         |
| `--shardx-profile-pill-color`                                                     | 配置颜色且显示名称               | 一致                                                                                                         |
| `--shardx-camera`                                                                 | 全局摄像头开关                   | 一致；没有来源字段                                                                                           |
| `--hide-crash-restore-bubble`                                                     | 非 headless                      | Raccoon 正常路径始终 CDP；官方 CDP 时反而不加                                                                |
| `--shardx-real-screen`                                                            | 全局真实屏幕、非手机、非手选屏幕 | 接近；未实机验证                                                                                             |
| `--proxy-server`                                                                  | 绑定代理                         | 一致                                                                                                         |
| `--proxy-bypass-list=<-loopback>`                                                 | 绑定代理                         | Raccoon 独有，强制 loopback 也过代理                                                                         |
| `--enable-quic` / `--disable-quic`                                                | 绑定代理，按 SOCKS5 UDP 探测     | 已对齐：SOCKS5 UDP 探测不可达时再测宿主机直连 STUN UDP（`host_can_send_stun_udp`），避免本机禁 UDP 误关 QUIC |
| `--no-proxy-server`                                                               | 直连                             | Raccoon 独有，显式禁止系统代理                                                                               |
| WebRTC 三组参数                                                                   | 按指纹与代理 UDP 可用性          | 已对齐：结合 `host_can_send_stun_udp` 避免宿主机自身阻断 UDP 时误把 WebRTC 降级为仅 TCP                      |
| `--shardx-sync-group`                                                             | 同步组启动                       | 一致；Raccoon 尚未同步标签页/扩展弹窗                                                                        |
| `--shardx-change-ip`、`--shardx-change-ip-key`                                    | 代理有换 IP 链接                 | 一致；真实服务商未联调                                                                                       |
| `--remote-debugging-port=0`                                                       | 总是                             | Raccoon 有意保留 `cdp:true`（见下说明），官方只在自动化启动时加                                              |
| `--remote-debugging-address=127.0.0.1`                                            | 总是                             | Raccoon 独有，限制 CDP 监听地址                                                                              |
| `--remote-allow-origins=*`                                                        | 总是                             | 只在 CDP 时出现                                                                                              |
| `--shardx-automation`                                                             | 总是                             | 只在 CDP 时出现                                                                                              |
| `--headless=new`                                                                  | headless                         | 一致                                                                                                         |
| `--shardx-bus`、`--shardx-bus-token`、`--shardx-sync-profile`                     | Raccoon 总是使用 loopback bus    | 官方只在 bus port 非 0 时加；Raccoon 用于 Helper/同步                                                        |
| `--shardx-helper`                                                                 | Helper 开关开启                  | 一致；Raccoon 缺少官方完整 `focus`/`quit` 与 trigger kind 过滤                                               |
| `--disable-extensions-except` / `--load-extension` / `--shardx-extension-library` | 有扩展                           | 条件接近；Raccoon 在 SDK 后段追加，官方在 argv 前段追加                                                      |
| `--ozone-platform=x11`                                                            | Linux、检测到 `DISPLAY` 且未覆盖 | 已对齐：Linux 下存在 `DISPLAY` 且参数未显式覆盖时注入 `--ozone-platform=x11`                                 |
| `--restore-last-session`                                                          | 从不                             | 官方 Launcher 也不传；官方 SDK 非 CDP 分支会传                                                               |
| `--lang=<locale>`                                                                 | `ui_language=profile` 且有语言   | Raccoon 独有；官方只写进指纹配置                                                                             |
| 全局额外启动参数                                                                  | 设置页                           | 官方只有全局值；Raccoon 追加在受管开关后                                                                     |
| 逐 Profile 额外启动参数                                                           | Profile 表单                     | Raccoon 独有；在全局参数之后追加                                                                             |
| `<start_url>`                                                                     | 非空且通过 HTTP(S) 校验          | Raccoon 独有；官方没有位置 URL 参数                                                                          |
| `chrome://raccoon`                                                                | 仅当内核能力文件声明 host        | 当前 157/158 不具备，实际不传                                                                                |

参数顺序通常不影响布尔开关；真正有影响的是重复项和位置参数。Raccoon 把额外参数放在
受管参数之后，因此未受管且允许的重复项可以覆盖前面的值；身份、代理、调试、扩展、
图标、摄像头、窗口尺寸等受管开关会被参数校验拒绝。

补充：Raccoon 在常规启动路径**有意保留 `cdp: true`**（回环地址 `127.0.0.1` 随机端口），原因有三点：

1. `running.json` 恢复与跨重启核对依赖校验目标会话的 DevTools `/json/version` 身份，避免仅凭 PID 误杀或误绑其他进程；
2. 停止 Profile 时优先通过 CDP `Browser.close` 优雅关闭，确保 Chromium 将 Cookie、登录态与站点存储完整刷盘后再退出；
3. 运行中的 Profile 支持随时从 `LiveView`、`Ecom Agent` 与 `MCP` 工具无重启附着，无需为进入自动化而关闭重开浏览器。

## 6. 非 argv 文件与运行态注入

| 载体/机制                                | 官方 Launcher                                          | Raccoon                                                                                                           | 差异/边界                    |
| ---------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `<user-data-dir>/fingerprint.json`       | 去掉 `_meta` 后写入；仅 `ui_language=profile` 保留语言 | SDK 同样移除 `_meta`，条件保留 `ui_language`                                                                      | 基本一致                     |
| `fingerprint.json` 顶层 `name`           | Profile 显示名来源                                     | 启动前同步 Raccoon Profile 名                                                                                     | 只影响显示，不改变包名       |
| 运行时 `profile-icons/*.png`             | 官方运行时目录                                         | `<provider_root>/profile-icons/*.png`                                                                             | 目录不同；参数同名           |
| `<user-data-dir>/WidevineCdm/<version>/` | Google 更新/跨 Profile 收割后安装                      | 已接入同类中央缓存、收割、更新和安装                                                                              | 真实网络/CDM 播放未验收      |
| `latest-component-updated-widevine-cdm`  | 写入 CDM component hint                                | 源码同样写入                                                                                                      | 文件格式/权限未实机验证      |
| Folder bookmarks                         | 启动前合并到 Profile 书签                              | 源码已接 `shardbrowser_bookmarks`                                                                                 | 真实内核/书签树未验收        |
| 扩展目录/扩展库                          | `--load-extension`、`--shardx-extension-library`       | 同类参数；`shardbrowser_extensions.rs` 已接 Web Store `update2/crx` 检查、CRX3 验签、权限增长确认与停机后更新应用 | 真实网络更新未验收           |
| `<user-data-dir>/DevToolsActivePort`     | CDP 启动后由内核写入，Launcher 读取                    | SDK 读取并校验 `/json/version`                                                                                    | Raccoon 还监听固定回环地址   |
| `running.json`                           | 无                                                     | Raccoon 写入运行回执（PID、端口、debugger path）                                                                  | Raccoon 自有，用于恢复/观察  |
| 换 IP 映射                               | Launcher 内存映射，bus 请求时使用                      | Raccoon 自有代理轮换表 + bus 应答                                                                                 | 真实服务商未联调             |
| 应用包名/进程名/Dock 名                  | 不由 Launcher 写                                       | 不由 Raccoon 写                                                                                                   | 必须改内核包元数据           |
| `chrome://` host                         | 内核构建时注册                                         | 只读取内核能力声明                                                                                                | 不能由 argv/Preferences 注册 |

## 7. 五项功能当前状态

### 7.1 Widevine 从 Google 更新并安装

状态：**仅 ShardBrowser Provider 启动路径调用，源码接入，未真实联网验证**。

- 中央缓存：`<v2>/profiles/widevine-cdm`（仅从经 CRX3 验签的包填充，不再跨 Profile 收割未验签原生二进制）。
- 按点分十进制版本号选择最新已验证副本，不会被内核自带较旧版本覆盖。
- 缓存过期时向 Google 组件更新服务请求，路由遵循 Raccoon 应用网络代理设置（不再借用单个 Profile 住宅代理）。
- 首次无缓存最多等待 5 秒（连接超时 4 秒）；已有缓存后台刷新最多 180 秒；失败同样记录检查时间，5 小时内不重复阻塞启动。
- 更新失败不阻断浏览器启动。
- 校验 Google offer 大小、SHA-256、CRX3 签名、组件 ID；拒绝 header 内 ZIP 标记、
  符号链接和超量解压。

未验证：真实 Google 响应、代理链路、CRX3 版本兼容、CDM 播放。

### 7.2 摄像头来源

状态：**ShardBrowser 专属全局开关、逐 Profile `obs` / `host` / `virtual` 来源和设备名称已接入；视频/图片/屏幕区域来源仍受内核协议限制**。

已确认事实：

- 官方 Launcher 仅传 `--shardx-camera`，没有视频/图片/屏幕区域/设备名参数。
- 官方 README 宣称 Profile 可用视频文件、静态图片或屏幕区域充当摄像头，并按
  模拟机型命名设备；但 Launcher 源码没有这些逐 Profile 来源参数，注释明确
  写“画面在运行中的浏览器选择”。
- 内核字符串包含 `ShardXCamera`、`../../media/capture/video/shardx_video_capture_device.cc`、
  `CameraToolbarButton`、`CameraPanel`、`CropView`，以及指纹协议字段
  `video_input_labels` / `audio_input_labels` / `audio_output_labels`。
- 实际 Profile 的 `Preferences` 只发现 `shardx.startup_default_migrated`，没有摄像头来源字段。
- CDP 的 `Browser.addMockCamera` 只接受 `deviceId`，会话断开即移除，不能设置文件、屏幕
  区域或设备名，不等价于 ShardX 工具栏来源。

2026-11-26 在本机 158.0.8127.36 做了直接验收：只写
`media_devices.video_input_labels` 的对应项时，宿主摄像头的 `enumerateDevices()` 标签
会被内核替换为指纹名称，但 `MediaStreamTrack.label` 仍是系统设备名（本机实测
`MacBook Air相机 (0000:0001)`）；加 `--shardx-camera` 时枚举标签同样是指纹名称，
track 标签固定为 `Camera`。`getSettings().deviceId` 与枚举项一致，因此站点可以把
两者对应起来检测差异。这说明设备名是**枚举层**原生能力，不是完整的摄像头身份伪装；
页面脚本覆盖 track 标签虽然能填平差异，但本身可被检测，Raccoon 已移除该注入。
多摄像头时标签按 OS 枚举顺序与数组下标对应；Profile 表单已按视频输入数量逐项编辑，
留空项会回退到真实设备名（158 实测），因此可以把 OBS 所在位置的项单独写成指纹名称。
摄像头数量应与系统实际设备数一致；多出的项会暴露一个占位设备。

因此当前实现是全局 `camera_enabled` / `--shardx-camera`，加上逐 Profile 的
`obs` / `host` / `virtual` 来源：macOS 下 `obs` 通过进程级 AVFoundation 桥接库（`libraccoon_obs_camera_bridge.dylib`）直接复用本机 `OBS Virtual Camera` 流，屏蔽其余物理/手机相机，并在 `AVCaptureDALDevice` 层按指纹同步 `localizedName`/`modelID`/`position`，已在 2026-11-28 本机 `ShardX 158.0.8127.36` + `OBS 33.0.2` 并发实测确认 `enumerateDevices()` 与 `MediaStreamTrack.label` 原生一致且不注入网页脚本（Raccoon 宿主安装包重编译与 Windows MediaFoundation 同类桥接仍待单独完成）；`host` 不注入 `--shardx-camera` 并直接枚举宿主摄像头；`virtual` 强制注入 `--shardx-camera`。视频文件、静态图片和屏幕区域没有
稳定持久化格式，仍只在运行中的 `CameraPanel` 选择；没有把路径写进未使用的 JSON
字段冒充已接入。OBS 的 RTMP/WHEP 网络流也未桥接；它和 OBS Virtual Camera 是两件
不同的事。

### 7.3 直连启动显式确认

状态：**ShardBrowser 专属源码贯通，其他 Provider 不受影响；未实机验收**。

- Tauri `browser_window_start` 接收 `confirmDirect`，缺省 `false`。
- 无代理 Profile 且 `confirmDirect=false` 返回 `direct_confirmation_required`。
- 该检查只在 `connection.provider_id == shardbrowser` 时执行；AdsPower、比特、
  CloakBrowser、AliasMode 的直连启动不会借用 ShardBrowser 的确认策略。
- HTTP 自动化 launch/run、Agent Job、Run 快照和前端启动路径都传递该确认。
- 旧数据缺字段默认拒绝，保持 fail-closed。
- 浏览器已启动后的停止/恢复不因该字段绕过回收站或操作锁。

未验证：批量启动、Agent 冷启动恢复、真实无代理内核启动路径。

### 7.4 回收站 7 天自动过期与缓存剔除

状态：**ShardBrowser 专属源码接入，未执行 Rust 编译和真实删除链路**。

- 保留期：`deleted_at + 7 × 24 × 60 × 60`。
- 仅 `provider_id='shardbrowser'` 返回 `expires_at` 并参与自动清扫；其他
  Workspace 返回 `null`，只能手动永久删除。
- `browser_trash_list` 与应用启动只清扫 ShardBrowser 过期条目。
- 过期删除走完整 Provider 删除、插件解绑、本地记录删除；失败保留标记与绑定。
- 移入时先提交 SQLite 标记，再仅对 ShardBrowser 条目 best-effort 清理缓存。
- 删除 `Cache`、`Code Cache`、GPU/Shader/Dawn/Media cache、Service Worker 缓存、
  Shared Dictionary。
- 保留 `Default/Cookies`、`Default/Login Data`、`Default/Local Storage`、
  `Default/IndexedDB`、`profile.json`、`fingerprint.json`。
- `size_bytes` 对受管内核 Provider 执行非符号链接有界目录扫描（`MAX_SCAN_DEPTH = 16`、`MAX_SCAN_ENTRIES = 25_000`）；外部厂商（AdsPower / 比特浏览器）环境不归 Raccoon 托管磁盘目录，继续保持 `None`。

未验证：真实 Provider 永久删除、插件绑定清理、断电/中断恢复、Windows 路径。

### 7.5 模板、表单另存为模板、逐 Profile 启动参数

状态：**ShardBrowser 专属源码与前端状态转换接入，未用真实模板启动内核**。

| 能力                | 当前实现                                                            |
| ------------------- | ------------------------------------------------------------------- |
| 新建时逐次选择模板  | 新建 ShardBrowser Profile 表单列出当前 Workspace 模板；默认模板预选 |
| 表单内另存为模板    | 不需要先创建 Profile；支持模板名和默认标记                          |
| 模板内容            | 可复用设置、Folder、标签、来源指纹、颜色、代理引用、扩展、额外参数  |
| 模板隔离            | 按 `connectionId`；Folder/标签/代理保存时校验范围                   |
| 指纹来源回退        | 指定来源不存在时按 `sourceOS` 回退，再回退全库                      |
| 全局额外参数        | `workbench_settings.extra_launch_args`                              |
| 逐 Profile 额外参数 | `WindowSettings.extra_launch_args`                                  |
| 顺序                | 受管参数 → 全局额外参数 → 逐 Profile 参数 → 启动 URL                |
| 受管开关拒绝        | 用户目录、指纹、代理、调试、扩展、图标、摄像头、窗口尺寸等          |

未验证：真实 SQLite 迁移、模板 UI 双平台、模板启动后的指纹/代理/扩展实际效果。

### 7.5.1 内核准备、指纹库与参数允许清单

| 能力           | 当前实现                                                                                                                                                               |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 内核前台准备   | 创建或导入 Profile 时调用 `shardbrowser_kernel_ensure`：有已安装版本就复用；空机器启动前台下载并等待；等待期间可取消。显式选择的版本必须已安装，不会静默换版本         |
| 下载队列优先级 | 静默更新为 `background`；创建/导入的 `foreground` 请求会让后台任务进入 `cancelling`，清理后立即执行，单一 worker 不并行写盘                                            |
| 指纹库 ETag    | 只读取官方 manifest 的 `fingerprints_etag`；未变化不下载，变化时下载完整 `ShardX-Fingerprints.zip`，不是逐文件增量                                                     |
| 指纹库发布     | 解压到工作目录，逐个校验常规文件、大小、JSON 对象与指纹结构；在旁路构建完整新库后整体 rename，失败回滚，官方删除的模板不会残留                                         |
| 模板数量       | 官方当前发行 220 条，但 Raccoon 不写死数量；运行时合并官方库、已安装内核自带库和当前连接自定义库并去重，数量随内核与 CDN 版本变化                                      |
| 参数允许清单   | 设置页提供本地 Workspace 规则 `--flag`、`--flag=exact`、`--flag=prefix*`；开关名大小写不敏感、值大小写敏感，受管开关始终拒绝。它不是官方团队 Spaces 的服务端 allowlist |

以上仍是源码与前端状态转换接入；未执行 Cargo/Tauri/应用构建，也未做真实网络、
真实内核启动或官方团队服务端策略验收。

### 7.6 Workspace 隔离矩阵

这五项能力不是 Raccoon 通用 Profile 契约，而是 ShardBrowser Workspace/Profile
的专属行为。其他接入仍使用各自 Provider 的相机、生命周期、回收站和启动语义。

| 能力                          | ShardBrowser 入口                                | 当前隔离实现                                                                                                                                                                                                                                                                                                                                                                                                        | 其他 Workspace 的行为                                                                        |
| ----------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Widevine 更新/跨 Profile 收割 | `ShardBrowserProvider` 启动前                    | 仅 `core/browser/providers/shardbrowser.rs` 调用 `widevine::prepare_for_launch`；缓存位于 ShardBrowser 数据根                                                                                                                                                                                                                                                                                                       | 不调用更新、不扫描 ShardBrowser Profile、不写入 CDM 缓存                                     |
| 摄像头来源                    | ShardBrowser 设置组 + Profile 指纹表单           | 全局 `camera_enabled`；逐 Profile `obs` / `host` / `virtual` 决定注入策略（macOS 下 `obs` 通过进程级 AVFoundation 桥接复用 OBS Virtual Camera 并原生对齐 `enumerateDevices()` 与 `MediaStreamTrack.label`；`host` 直接枚举本机相机；`virtual` 强制注入 `--shardx-camera`）；设备名称按视频输入逐项写入 `media_devices.video_input_labels`，空项回退真实名；不注入页面脚本覆盖；视频/图片/屏幕区域仍只在内核面板选择 | 不显示开关、不读取来源或设备名称字段、不注入 `--shardx-camera`；继续使用各接入自己的相机能力 |
| 直连启动显式确认              | 无代理 ShardBrowser Profile 启动                 | Rust 仅在 `provider_id=shardbrowser && proxy_mode=direct && !confirmDirect` 时拒绝；前端 `ProfileMeta.providerId` 同步过滤                                                                                                                                                                                                                                                                                          | 不弹 ShardBrowser 确认，不要求 `confirmDirect=true`                                          |
| 回收站 7 天/缓存裁剪          | ShardBrowser Profile 移入回收站                  | `expires_at` 与清扫查询限定 `provider_id='shardbrowser'`；缓存目录只解析 `<root>/shardbrowser/<id>`                                                                                                                                                                                                                                                                                                                 | `expires_at=null`，不自动过期、不裁剪缓存，保留至显式永久删除                                |
| 模板/另存为模板/额外启动参数  | ShardBrowser Profile 表单、设置组、模板 HTTP/MCP | 模板后端校验 `provider_id='shardbrowser'`；非空逐 Profile `extra_launch_args` 被存储层拒绝；设置组仅在 ShardBrowser 显示                                                                                                                                                                                                                                                                                            | 不显示模板或 ShardBrowser 内核设置组；不会回退到 ShardBrowser 指纹/模板表单                  |

补充：自定义图标、名称胶囊和 `fingerprint.json` 名称写入同样只在
`ShardBrowserProvider`/`shardx` SDK 的 ShardBrowser 启动路径中生成与注入。
`startUrl` 不是 ShardBrowser 内核参数，而是 Raccoon 对支持启动 URL 的 Provider
所做的通用适配；它不属于上表的隔离范围。

## 8. 官方仍值得接入但当前未完成的能力

| 能力                                          | 当前差距                                                                                                                                                                                                                                |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 首启自动补齐内核/运行时                       | 已接入静默检查、后台下载与 `shardbrowser_kernel_repair`；只补齐指纹库/Widevine，不换已固定引擎                                                                                                                                          |
| 指纹库 CDN/ETag 更新                          | 已接入官方 manifest `fingerprints_etag`；仅 ETag 变化时下载完整包，校验后整库原子发布并清除旧模板，离线回退内核自带库。不是逐文件 CDN 增量                                                                                              |
| Chrome Web Store 扩展更新                     | `shardbrowser_extensions.rs` 已接入 `update2/crx` 检查、CRX3 签名校验、权限增长确认与等待 Profile 停止后应用更新；真实网络仍待验收                                                                                                      |
| 自定义 GeoIP/探测主机/STUN                    | Raccoon 使用固定实现，未开放官方可选服务/URL/STUN                                                                                                                                                                                       |
| 非 CDP 启动                                   | 有意差异：Raccoon 保留 `cdp: true` 以支持 `running.json` 会话身份核验、`Browser.close` 优雅刷盘 Cookie 及运行态 `LiveView`/`Agent`/`MCP` 直接附着                                                                                       |
| Helper `focus`/`quit` 与 trigger kind 过滤    | 部分接入；完整 bus 消息和过滤缺失                                                                                                                                                                                                       |
| 同步组标签页/扩展弹窗                         | 当前有启动、输入、填充、暂停、排列、排除；标签页/扩展弹窗未同步                                                                                                                                                                         |
| 团队 Spaces/自托管同步                        | 未接入；成员权限、邀请、远程 Profile、团队回收站、团队自动化、冲突保留均缺                                                                                                                                                              |
| `chrome://shardx` / `chrome://raccoon` 内置页 | 内核只注册 `chrome://shardx`；Raccoon 需要内核交付新 host/资源包/签名                                                                                                                                                                   |
| Python/Node SDK                               | 只有本仓库 Rust SDK；官方三语言 SDK 共用预启动管线                                                                                                                                                                                      |
| 新人 Tour/首次使用教程                        | 上游组件存在但原生入口未挂载                                                                                                                                                                                                            |
| 逐 Profile 摄像头来源                         | 设备名称已按视频输入逐项接入 `media_devices.video_input_labels`，空项回退真实名；只原生替换 `enumerateDevices()`，track 标签一致需要内核/系统级虚拟摄像头。视频文件、静态图片、屏幕区域仍需要内核持久化协议/控制命令，不能仅靠现有 argv |
| Linux X11 固定                                | 已对齐：Linux 下检测到 `DISPLAY` 且未被额外参数覆盖时注入 `--ozone-platform=x11`                                                                                                                                                        |
| 官方团队额外参数限制                          | Raccoon 无团队 Profile 概念，未实现服务端 team allowlist；仅提供本地 Workspace 启动参数允许清单                                                                                                                                         |
| 下载队列优先级                                | 已完成源码接入：`background` 静默更新可被 `foreground` 创建/导入请求抢占，单一 worker 顺序写盘                                                                                                                                          |
| 完整 runtime bootstrap                        | 已接入已安装版本的指纹库/Widevine 静默修复与首次引擎下载；官方运行时按团队/渠道分发仍未接入                                                                                                                                             |

## 9. 用户报错的当前源码核对

用户贴出的报错点已与当前源码不一致；当前核对结果：

| 报错点                                              | 当前源码                                            |
| --------------------------------------------------- | --------------------------------------------------- |
| `open_database(path)` 期望 `&PathBuf`，实际 `&Path` | `database.rs::open_database` 已接受 `&Path`         |
| `workbench_settings.rs` 传 `&PathBuf`               | 当前调用传 `&Path`，签名匹配                        |
| `find_folder` 返回 `Group` 而非 `Folder`            | `automation/http.rs` 已 `.map(Folder::from)`        |
| `windows` 被 move 后再次使用                        | `create_folder_profile` 已克隆 `Arc<WindowService>` |
| `parse_proxy` 未使用 import                         | 已移除                                              |
| `proxy_library.rs` 不必要 `mut`                     | 已移除                                              |
| `AutomationService::run` 缺少第 4 个 `bool` 参数    | `RunRequest.confirm_direct` 已传入四参调用          |

2026-11-28 更新：`desktop:dev` 已在本机完成编译并启动桌面开发窗口；但 `/Applications/Raccoon.app`
生产安装包重打包替换、CI `cargo test` / `clippy` 全量门禁及真实外网/内核运行验收仍属独立发布门禁。

## 10. 验证边界与建议

已做（截至 2026-11-28）：

- 官方 `launch.rs`、Rust SDK、README、OpenAPI 与本地内核字符串对照。
- 五项功能及后续对齐项（Linux `--ozone-platform=x11`、宿主机 STUN UDP 探测防误降级、Web Store `update2/crx` 更新与 CRX3 验签、受管回收站有界体积扫描）的源码核对。
- Workspace 隔离核对：直连确认、回收站过期/缓存裁剪、设置页分组、Profile 表单和 Peek 指纹读取均按 Provider 分流。
- `desktop:dev` 本机编译并启动验证通过。
- `desktop-v2` 静态门禁与测试全部通过：`check-i18n`（含 CJK/Cyrillic 纯中文/西里尔 UI 文本扫描与 `copy-rules`）、`check-classes`、`check-errors`、`check-allowlist`、`check-contrast`、无产物 `tsc --noEmit`、Vitest 与 Node 测试套件全绿。
- 相关 Rust 文件 `rustfmt --check` 与文档 Prettier 格式检查通过。

未做（独立发布门禁）：

- 生产安装包重新构建打包并替换 `/Applications/Raccoon.app`（及代码签名/公证）。
- CI 全量 `cargo test` / `cargo clippy` 门禁。
- 真实外网环境下的 Chrome Web Store 在线更新、Widevine Google 请求与 CDM 播放验收。
- 真实外部厂商（AdsPower / 比特浏览器）与双平台（macOS / Windows）实机回归验收。
- 摄像头工具栏视频/图片/屏幕区域来源的跨重启持久化（受限于闭源内核协议）。
