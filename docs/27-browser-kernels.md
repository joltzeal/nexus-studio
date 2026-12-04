# 浏览器内核下载与本地管理

> 0.2 的实验室另有 ShardBrowser 标签：通过 `shardx` Rust SDK 在 Raccoon
> 本机目录下载当前官方内核，并按实际 Chromium 完整版本保存到独立目录。
> 窗口只能选择本机已安装版本，创建后不换核；删除仍有窗口绑定的版本会被拒绝。
> 同一 Chromium 版本只保留一个固定包；本机清单按数字版本倒序排列。
> 上游 SDK 默认会自动更新，因此窗口启动走经适配的 `use_installed` /
> `launch_pinned_cdp`，不会在启动时更新内核。内核下载读取应用代理设置，
> 未进行本机编译、真机安装和跨平台验证。

## 静默更新规范（桌面实验室）

旧桌面入口 `apps/desktop/src/lib/platform/kernel-auto-update.ts` 和 v2
`apps/desktop-v2/src/raccoon/kernel-update.ts` 实现同一套 `KernelAutoUpdater`
规则；实验室页面只消费状态快照（v2 的 Camoufox 另保留显式检查更新与前台下载最新按钮）。规则适用于
ShardBrowser、CloakBrowser 与 v2 中的 Camoufox：

- 应用加载已启用连接后静默检查；每个 Provider 最多每 6 小时重新查询一次官方版本，
  成功结果只缓存版本和检查时间，不把缓存当成内核或安装证据。
- “最新版本已满足”使用完整点分数字版本比较：本机任一已安装版本等于或高于最新版本，
  即报告“已是最新版本”，不得调用下载命令，也不得显示下载入口。
- 只有最新版本检查成功且本机版本低于最新版本时，才自动在后台下载。
  CloakBrowser 未保存并验证激活码时停在“需要激活码”，不检查最新版本、不下载。
  ShardBrowser 不要求激活码。
- ShardBrowser 与 CloakBrowser 均不在实验室页面提供手动检查、手动下载或完整版本输入。
  可执行文件仍保留内部精确版本能力，但静默调度只调用“最新稳定版”下载。
- v2 页面状态使用 `idle / checking / update_available / downloading / up_to_date /
activation_required / cancelled / failed`。检查失败、未知版本、下载失败与取消
  都不得显示“已是最新版本”；旧桌面入口没有取消状态，其余状态含义相同。
- 连接被禁用时清除该 Provider 的前端快照和本次重试记录；禁用前已发出的检查或
  下载即使迟到，也不得重新写入“下载中”或“已是最新”等状态。
- v2 的 ShardBrowser 下载中保留“取消下载”，这是唯一显式下载控制；取消后已安装内核
  不变，同一会话不立即重试，等下一次静默检查。旧桌面入口当前只显示进度，不提供
  取消按钮；CloakBrowser 当前没有取消命令。
- 下载成功后重新读取本机清单，按完整版本重新判定；失败信息保留在页面，
  不弹出伪造的成功提示。应用重启后只以磁盘清单为准，不恢复内存下载进度。

旧桌面入口在 `App.tsx` 启动 `startKernelAutoUpdates()`，监听连接变更、激活码变更
和窗口重新聚焦；v2 在 `Application.tsx` 启动共享更新器，由连接变更和定时器驱动，
CloakBrowser 激活码保存或移除时由页面显式调用 `checkNow`。CloakBrowser 只有通过
`license_set` 官方校验并持久化激活码后，`activationConfigured` 才为真；该标志为假时
只允许读取本地清单，不得调用 `kernel_check_latest` 或 `kernel_download`。旧页面已移除
“检查更新”“下载最新内核”“下载指定版本”和“刷新本机列表”，v2 页面同样不提供这些
入口；只有删除已安装版本仍由用户确认。

ShardBrowser 的 `shardbrowser_kernel_status` 保留 `downloading`，并返回 `download`。
任务阶段为 `idle / preparing / downloading / extracting / verifying / cancelling /
cancelled / ready / failed`，包含当前构件 `label`、实际 `receivedBytes`、可空
`totalBytes`、可空 `percent` 和错误 `error`。
Rust 将 ShardX SDK 的字节回调写入内存任务，下载百分比按当前构件的响应总长度计算。
浏览器、Widevine 和指纹库分别报告进度，切换构件时重新计数。
SDK 保持原有 `ProgressCb` 类型，新增 `extracting:<label>`、`verifying:<label>` 阶段通知，
此时两个字节计数均为零。解压、校验和总长度未知时显示不定进度条。
完成本机完整性记录和目录保存后才报告 `ready`，失败信息保留在任务状态供重访读取。

v2 实验室自动发起后台下载后持续读取任务；返回设置时先读取状态，发现活动任务后继续轮询。
已知下载百分比使用原版 UI Kit 的 `ProgressBar`，其他活动阶段使用原生不定进度条。
v2 其他 Provider 标签的禁用状态按现有接入范围保留。
旧桌面入口的 ShardBrowser、CloakBrowser 也已改为应用级静默更新，只显示进度条和
已安装清单；AliasMode Chromium / Firefox 仍沿用各自页面进度，已知百分比使用后端
上报值。AliasMode 重访时也轮询准备阶段，完成后刷新本机清单。

> 0.2 页面现状：在「应用设置 → 实验室」的 CloakBrowser、ShardBrowser、AliasMode 与 Camoufox
> 标签页分别启用接入、查看更新状态并删除已安装版本；AliasMode 内按 Chromium / Firefox 分开管理。
> 四个受管内核的检查更新、下载、前台准备与官方指纹库同步命令均受 `raccoon.laboratory` 卡密租约门禁保护；
> 未激活或到期时应用壳不发起后台静默检查/下载，Rust 命令入口亦直接拒绝，但保留本地清单读取（`*_status`）与未绑定版本删除。
> 旧桌面入口采用同一静默更新规则，页面只显示状态、进度和删除，不提供更新或版本输入。
> 页面不展示缓存目录、可执行文件路径。下文的「应用设置 → 浏览器内核」指
> 0.1 版历史页面位置，不代表 0.2 的独立设置入口。

本文主要描述 CloakBrowser，并列出 AliasMode Chromium 的独立管理命令。
`KernelService`、授权、缓存和 Node 准备流程由
`CloakBrowserProvider` 持有，通用 `WindowService` 只在内置操作时使用这些资源。
AdsPower 和比特浏览器的内核由厂商管理，不使用这些命令，也不要求 Raccoon 激活码。
外部版本未知时保留未知，不填入本机内置版本。

## 页面与操作

「应用设置 → 实验室 → CloakBrowser / ShardBrowser」显示自动更新状态、本机已安装
版本和必要的下载进度，不提供“检查更新”“下载内核”或“下载指定版本”按钮。
应用完成连接加载后自动检查；有更新且条件满足时自动下载。页面只呈现状态：
检查中、准备下载、下载中、已是最新、需要激活码、失败；v2 另有已取消。

CloakBrowser 仍须在同一标签页保存并验证激活码；激活码保存或移除后，自动更新器
立即复核授权并决定是否检查或下载，无需另点更新按钮。页面明文回显已保存激活码，
不提供内核类型切换或本机路径覆盖。ShardBrowser 不需要激活码。

已安装版本提供「删除」确认。Rust 拒绝删除被窗口绑定的版本，或该接入仍有待确认
操作的版本；准备中的内核同样不能删除。成功后刷新本机清单，失败时保留版本并在
确认弹窗内提示错误。页面不展示缓存目录和具体路径。

只有本地版本低于最新版本时才显示下载进度；本地版本等于或高于最新版本时只显示
“已是最新版本”，不存在可点击的下载按钮。检查失败不显示旧查询结果为“已是最新”；
失败、取消和未知状态分别保留。浏览器预览显示桌面应用入口提示，不模拟下载结果。
清单只识别 SDK 的 `chromium-<完整版本>-pro` 安装目录，目录中必须存在非空、
可执行的当前平台浏览器文件；未完成下载和其他目录不会进入清单。

自动下载在原生后台准备内核，页面显示实际下载百分比、传输量以及校验、解压、重试阶段。
SDK 未报告传输量时只显示阶段，不生成估计进度。离开设置页面不会取消后台准备；
返回页面后重新读取当前任务。应用退出后任务不会继续，重新打开时以磁盘清单为准。
同一 Provider 的活动下载有任务占用，静默调度不会重复提交。v2 的 ShardBrowser
页面提供“取消下载”；取消后已安装内核不变，并在下一轮静默检查前不再自动重试。
旧桌面入口只显示后台进度，不提供取消按钮。
下载成功刷新本地清单；清单读取失败与下载失败分别反馈。

## 数据与命令

内置 Provider 的 `KernelService` 托管 Node 适配器，提供以下命令：

| 命令                            | 输入                                                        | 结果                                                      |
| ------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------- |
| `kernel_status`                 | `refresh: boolean`                                          | 本地目录、平台、安装清单、激活码配置标志和当前任务        |
| `kernel_check_latest`           | `channel?: "stable" \| "preview"`（默认 `"stable"`）        | 官方当前平台对应通道的 `{ version, platform, checkedAt }` |
| `kernel_download`               | `version?: string \| null, channel?: "stable" \| "preview"` | 成功准备后的 Chrome 显示版本；失败返回可操作错误          |
| `kernel_delete`                 | `version: string`                                           | 确认无窗口绑定和待确认操作后删除本机版本                  |
| `cloakbrowser_font_diagnostics` | 无                                                          | 宿主机各目标操作系统常用字体覆盖率与缺失字体诊断          |

ShardBrowser 使用独立命令：

| 命令                               | 输入       | 结果                                                              |
| ---------------------------------- | ---------- | ----------------------------------------------------------------- |
| `shardbrowser_kernel_status`       | 无         | 平台、已安装完整版本、活动下载阶段、字节进度和错误                |
| `shardbrowser_kernel_check_latest` | 无         | 只读取官方 manifest 的 `{ version, platform, checkedAt }`，不下载 |
| `shardbrowser_kernel_download`     | `priority` | 立即返回，后台安装最新官方内核；`foreground` 可抢占静默更新       |
| `shardbrowser_kernel_ensure`       | `version?` | 前台解析可用内核；显式版本必须已安装，空选择可等待前台下载完成    |
| `shardbrowser_kernel_cancel`       | 无         | 请求取消活动任务；完成清理后才进入 `cancelled`                    |
| `shardbrowser_kernel_delete`       | `version`  | 确认无窗口绑定和待确认操作后删除本机版本                          |
| `shardbrowser_kernel_repair`       | `version`  | 只补齐已安装版本的指纹库和 Widevine，不替换引擎                   |
| `shardbrowser_fingerprint_status`  | 无         | 官方指纹库阶段、ETag、检查时间和本机模板数量                      |
| `shardbrowser_fingerprint_sync`    | 无         | 静默同步官方指纹库；内核下载进行时不抢占                          |

官方指纹库保存在应用的 `v2/shardbrowser-fingerprints/official/`，使用 ShardX
manifest 的 `fingerprints_etag` 判断是否需要下载 `ShardX-Fingerprints.zip`。
ETag 未变化时不下载、不重写本机库；变化时下载完整压缩包，但并非逐文件增量。
Rust SDK 先解压到工作目录，逐个校验常规文件、JSON 对象、大小和指纹结构，再在
旁路构建完整新库；旧库先移开，新库整体 rename 成功后删除旧库，失败则回滚。
因此残缺下载不会替换可用库，官方删除的模板也会随整库发布消失，不会在旧目录中
累积。同步只替换官方模板，不修改内核目录、Widevine、Profile 或连接自定义指纹。指纹列表按
「官方库 → 已安装内核自带库 → 当前连接自定义库」合并并去重：官方库可用时报告
官方数量；尚未完成首次同步或离线时回退到内核自带库，因此不把“220 条”写成跨版本
固定承诺。实验室页显示官方和自定义数量以及同步状态。
官方 CDN 目录和内核自带 `fingerprints/` 都按官方托管区处理，不要手工放入模板；
需要保留的设备模板应写入当前连接的自定义指纹库，它不会随官方整库发布被删除。

内核下载采用单一队列。应用静默更新提交 `background`；创建或启动 Profile 等
前台需求提交 `foreground`。前台请求到达时，后台任务进入 `cancelling` 并保留
`queued=true`，旧任务清理完成后立即开始前台任务，不并行写同一个内核目录。
创建 ShardBrowser Profile 时，表单不再因“本机没有内核”阻断保存：未显式选择版本
时调用 `shardbrowser_kernel_ensure`，复用最新已安装版本，或在空机器上启动前台
下载并等待完成；显式选择的版本必须已安装，不会静默换成另一个版本。等待期间表单
显示进度并可取消准备。导入 Profile 走同一前台准备路径，不再要求用户先去实验室
手动下载。启动已存在但内核被删除的 Profile 仍会失败并提示重新准备，这是当前已知
缺口。
指纹库同步在任一内核下载活动期间让路，不占用下载带宽。已完成的内核目录和
`.install-*` 临时目录不会被当成已安装版本；无活动任务时清理临时目录。

`shardbrowser_kernel_check_latest` 只复用 ShardX manifest 读取，不创建安装目录、
不替换现有内核，也不要求激活码。最新版本与本地清单的等价判定由前端共享协调器完成；
后端不因“检查成功”自动安装，自动安装由该协调器在确认本机版本较低后触发。

AliasMode 通过同一组带 `engine: "chromium" | "firefox"` 参数的独立命令管理
[AliasMode Chromium](https://github.com/aliasmode/aliasmode-chromium)（基于 Apostate 补丁）
与 [AliasMode Firefox](https://github.com/aliasmode/aliasmode-firefox) 官方发行包，支持
macOS arm64、macOS x64 与 Windows x64：

| 命令                             | 输入                          | 结果                                                                           |
| -------------------------------- | ----------------------------- | ------------------------------------------------------------------------------ |
| `aliasmode_kernel_status`        | `engine`                      | 平台、已安装完整版本清单、活动下载阶段、字节进度和错误                         |
| `aliasmode_kernel_job`           | `engine`                      | 读取当前或上次下载任务状态快照                                                 |
| `aliasmode_kernel_check_latest`  | `engine`                      | 读取官方 GitHub Releases 最新支持构建 `{ version, platform, checkedAt }`       |
| `aliasmode_kernel_download`      | `engine, version?, priority?` | 后台或前台下载、校验 `SHA256SUMS(.txt)` / `asset.digest` 并落盘                |
| `aliasmode_kernel_ensure`        | `engine, version?`            | 前台解析可用内核；显式版本须已安装，空选择可等待前台下载完成并返回完整版本号   |
| `aliasmode_kernel_cancel`        | `engine`                      | 请求取消活动下载并清理临时目录进入 `cancelled`                                 |
| `aliasmode_kernel_delete`        | `engine, version`             | 确认该引擎下无 Profile 绑定与待确认操作后删除本机版本                          |
| `aliasmode_font_pack_status`     | 无                            | 查询 Firefox 跨系统字体包（`windows / macos / linux`）的本机标记、安装与进度   |
| `aliasmode_font_pack_download`   | `os`                          | 下载并校验固定版本 `aliasmode-fonts-<os>-1.zip` SHA-256 与文件数量             |
| `aliasmode_font_pack_ensure`     | `os`                          | 前台确保目标系统字体包已就绪并返回解压目录（同系统直接跳过）                   |
| `aliasmode_font_pack_cancel`     | `os`                          | 取消进行中的字体包下载并清理暂存目录                                           |
| `aliasmode_font_pack_delete`     | `os`                          | 删除已安装的跨系统字体包目录                                                   |

前端 `KernelAutoUpdater` 使用 `aliasmode:chromium` 与 `aliasmode:firefox` 两个独立通道，
仅对本机**已安装至少一个版本**的引擎执行后台静默更新下载；未安装的引擎在后台轮询中保持
`idle`，避免强行后台拉取双引擎安装包，但可通过实验室显式「检查更新 / 下载最新版」或在创建
Profile（含批量创建）选择「最新稳定版」时前台按需准备。Firefox 标签使用完整
`aliasmode-runtime-<版本>-r<修订>`，已创建 Profile 的引擎、内核版本、操作系统、CPU 核数、
GPU/WebGL 身份与种子均固定；Firefox 不提供 CDP 自动化能力（预留接口返回 `unsupported`）。

Camoufox 使用独立命令管理官方 [daijro/camoufox](https://github.com/daijro/camoufox) 发行包（无需激活码，支持 SemVer 预发布版本如 `135.0.1-beta.24` / `146.0-beta.25`）：

| 命令                           | 输入        | 结果                                                                        |
| ------------------------------ | ----------- | --------------------------------------------------------------------------- |
| `camoufox_kernel_status`       | 无          | 平台、已安装完整版本清单、活动下载阶段、字节进度和错误                      |
| `camoufox_kernel_check_latest` | 无          | 读取 GitHub Releases 最新支持构建 `{ version, platform, checkedAt }`        |
| `camoufox_kernel_download`     | `priority?` | 后台或前台（`foreground` 可抢占静默更新）下载、SHA-256 与 `properties` 校验 |
| `camoufox_kernel_ensure`       | `version?`  | 前台解析可用内核；显式版本必须已安装，空选择可等待前台下载完成              |
| `camoufox_kernel_cancel`       | 无          | 请求取消活动任务；清理临时目录后进入 `cancelled`                            |
| `camoufox_kernel_delete`       | `version`   | 确认无 Profile 绑定和待确认操作后删除本机版本                               |

`kernel_download` 省略版本或传 `null` 时重新检查并下载最新稳定版；
传完整包版本时只准备该包，不因失败回退最新版本。后一种精确能力仅用于内部窗口
创建/恢复或测试契约，实验室自动更新只调用无版本的最新稳定版下载，不暴露版本输入。
`kernel_status.installed[].version` 始终是完整包版本；
`download.version` 和下载命令的返回值仍为实际 Chrome 显示版本，不用于精确重试。
`download.requestedVersion` 是当前或上次任务的完整目标包版本，`null` 表示最新稳定版，
空闲时也为 `null`；它在进度与失败状态中保持不变，本文按当前响应定义该字段。

命令错误以 `{ code, message, retryable }` 返回；前端仅展示结构化消息，
不把未知桥接错误或原始日志当成用户文案。

清单通过适配器的 `inventory` 操作离线读取，按数字版本倒序排列。
只有包含可执行文件的完整目录才进入清单；忽略 SDK 的临时解压目录。
清单检查不代替 SDK 下载时的签名和校验和验证，也不证明浏览器已能正常启动。

下载与窗口创建共用同一个服务、准备锁和应用数据目录下的 `cloakbrowser/` 缓存，
避免同一应用中多个请求争抢下载与解压。任务进行中再次请求准备会返回等待提示。
读取清单不会占用准备锁；轮询当前任务使用内存状态，不在每次轮询时启动 Node。
任务状态是内存状态，内核文件保存在磁盘，激活码继续由 Rust 从明文 SQLite 读取。

桌面 v2 的 Tauri 标识固定为 `com.raccoon.desktop`，实验室内核与字体资源位于系统应用数据目录的
`v2/cloakbrowser/`、`v2/shardbrowser-kernels/`、`v2/aliasmode-kernels/`、
`v2/aliasmode-firefox-kernels/`、`v2/aliasmode-firefox-fonts/` 和 `v2/camoufox-kernels/`。macOS 的根目录为
`~/Library/Application Support/com.raccoon.desktop/v2/`。同一标识启动的 dev 实例重用这些目录，
退出应用不会删除已完成并通过完整性检查的内核；下载进度与临时解压目录不作为已安装版本保留。
这只保存内核文件，不改变 Profile、SQLite、授权或其他应用数据的目录与归属。

## 适配器协议

Node 使用固定 SDK 的公开 `ensureBinary` 接口获取内核，完成后执行二进制 `--version`，
把实际路径和版本返回 Rust。进度与错误走 stderr 的结构化行：

```text
NEXUS_KERNEL_PROGRESS {"phase":"downloading","percent":39,"downloadedMb":63,"totalMb":162}
NEXUS_KERNEL_PROGRESS {"phase":"verifying"}
NEXUS_KERNEL_ERROR {"code":"NETWORK","message":"…","retryable":true}
```

SDK 原始日志不能直接展示为用户错误。适配器沿 `cause` 链提取网络错误类别，
使用固定文案，不回显请求 URL、令牌、密钥或任意上游报文。
Rust 同时排空 stdout 和 stderr，避免下载过程因管道写满卡住，并限制保留输出的大小。
单次准备总期限为 12 分钟；超过期限会结束适配进程并返回超时。

瞬时网络或服务不可达错误最多尝试三次。签名、校验和、版本绑定以及权限失败
不自动重试，不跳过 SDK 校验。404、校验清单获取失败、激活码问题和网络问题分开反馈。
不把所有 `Pro binary unavailable` 包装错误统一显示为“稍后重试”。

应用代理预加载模块同时作用于激活码校验和内核准备，见[应用代理](26-application-network-proxy.md)。
选择的代理不可达时不能自动改成直连。

## 最新版本检查与后台下载

版本查询使用 SDK 0.7.3 本身使用的官方接口
`https://cloakbrowser.dev/api/download/version`（`preview` 通道附加 `?channel=preview`），通过 `X-Platform` 指定当前平台，
只接受完整数字包版本。应用后台静默更新固定查询并下载 `stable` 通道；v2 实验室支持显式切换 `stable` / `preview` 通道查看与获取对应通道的最新内核，同时提供宿主机跨平台字体完备性诊断（`cloakbrowser_font_diagnostics`）。查询由 Rust 启动 Node 的 `latest` 操作，
沿用应用代理；15 秒请求截止时间覆盖响应读取，元数据最多 16 KiB，
拒绝重定向、非成功状态与无效版本。查询不使用 SDK 的一小时磁盘缓存。

静默更新检测到本机版本低于最新版本后，通过 `KernelService::download(None)` 进入
Node 的 `download` 操作；用户不需要点击按钮或指定版本。
先查询当前发布版本，再删除 SDK 对应平台的两份稳定版本查询缓存
（`.last_pro_version_check_*` 与 `.last_pro_version_resolution_*`），
迫使固定 SDK 重新解析最新版本；不清除激活码、已安装包、当前包标记或浏览器资料。
随后仍调用公开 `ensureBinary(key, undefined, 'stable')`，签名和完整性验证继续由 SDK 执行。
不深层导入 SDK 私有下载函数、不绕过激活码校验、不自行解压官方包。

SDK 可能在下载异常后返回已有包，因此适配器还会对照查询结果校验返回的完整包版本。
返回旧包时报告「最新内核未能下载完成」，不把缓存复用当成升级成功；
同时保留本机原内核供已有窗口使用。官方在两次查询之间发布更新时，可接受更新的包。
下载成功后刷新本地清单及版本查询；检查、下载和本地清单读取的错误分别展示。
两份 SDK 缓存文件名是固定 0.6.3 适配细节，升级 SDK 时必须同步检查及回归。

内部精确准备仍可把完整包版本交给原生服务，用于窗口创建、恢复或测试。授权、签名和
完整性校验仍由 SDK 执行；实际取得的完整包版本必须与请求相符，不能用另一修订或
最新包替代。前端实验室不提供该输入，不提供任意本机二进制路径导入，也不把显示版本
相同当成包版本相同。

## 与窗口的关系

内置新建和批量创建表单默认选择「最新稳定版」，也可选择本机清单中的完整包版本。
选择器通过 `kernel_status(refresh: true)` 读取清单，提供刷新、加载与错误重试状态。
读取失败不清空当前选择；刷新后原选择不在清单中时仍保留该目标，由创建流程尝试获取。
清单加载或失败不阻止已配置激活码的用户创建最新稳定版窗口。
编辑已有窗口不读取内核清单、不展示版本选择器，也不提交新版本。

创建使用 `browser_window_create({ input })`，输入包含稳定 `operationId`、
`connectionId` 和 `kernelVersion: string | null`。
内置 `kernelVersion: null` 表示最新稳定版，完整包版本选择对应内核并优先复用已安装包。
`browser_window_update({ input })` 不接受内核或新绑定；外部创建必须传空内核选择，
其 `kernelSelection` 能力为假。旧 `profile_*` 命令及位置参数调用不再保留。

`KernelService::prepare(None)` 从 SQLite 读取必需的激活码，调用 SDK
`ensureBinary(key, undefined, 'stable')`。SDK 负责解析新版与缓存复用；未填激活码时，
Rust 在启动适配器之前直接返回错误，Node 层也在调用 SDK 之前拒绝空密钥。
SDK 返回的二进制还必须属于受管安装清单，不能接受其他下载通道或任意本机文件。
上游不可达时仍遵循 SDK 的新版缓存策略；不因此承诺每次联网都能立即取得服务器最新发布。

创建完成后，`WindowRecord` v2 直接保存 `binary_path` 和完整包版本 `kernel_version`，
`BrowserBinding` 指向 `cloakbrowser` / `builtin-cloakbrowser` / 本窗口环境 ID。
Chrome `--version` 显示值单独保存于可选 `provider_config.displayVersion`，
不能把缺失修订号的显示值补成完整包标识，也不再通过旧记录读取器推导绑定。
正常启动和 Node 快照只读当前 v2 schema。
Rust 向运行组件传递固定内核路径、完整包版本和实际运行所需字段。代理库 ID 保存在
Raccoon 配置中，启动前由 Rust 解析为连接地址，离线快照无需解析。运行组件拒绝配置格式时
单独反馈配置读取错误，内核绑定错误用于路径或版本校验失败。

默认最新版本的内置批量任务在首个确认创建结果后固定完整包版本，
后续创建、继续及失败重试均复用它；种子和原始配置快照不随之修改。
缺失完整包版本不能作为有效的内置绑定结果，不能改用 Chrome 显示版本进行固定。
具体恢复行为见[批量创建窗口](32-batch-window-creation.md)。
启动和快照同样要求激活码、受支持的本机内核路径、匹配的完整包版本，
记录存在 `displayVersion` 时还要与二进制显示值核对。
这些操作关闭 SDK 自动更新，仅使用绑定二进制；下载新内核不会重绑已有窗口或改变指纹种子。
编辑表单不提供内核切换。旧公开内核的窗口不再支持启动、导出或迁移，需重新创建；
程序不自动转版本，不迁移或删除原浏览器数据目录。

内核包修订号和 Chrome 显示版本可能不同，例如合成测试中的包 `155.0.8059.39.2`
只报告 `155.0.8059.39`。本机清单保留完整包版本；迁移按完整版本准备并再次核对，
不能用相同 Chrome 显示版本的另一修订替代。
精确版本获取同时用于指定版本下载、新建窗口和已有受支持窗口的导入恢复。
若 SDK 或激活码对应计划无法取得所选包，该操作失败，不换成最新包继续创建或恢复。
迁移仅接受 manifest3，窗口条目携带 v2 记录、能力快照与完整包版本；
记录、manifest 条目和受管安装清单必须一致，旧 manifest 不提供导入适配。
数据库的既有行只在启动初始化时执行一次 SQL 升级，不扩展到运行时或快照兼容，
见[本地数据](07-data-storage.md)与[窗口加密迁移](28-window-transfer.md)。

## 问题排查与证据边界

“激活码已保存”只表示应用持有一条通过 SDK 校验流程的记录，不能证明本次网络能够
访问内核文件或校验清单。SDK 可能使用本地激活状态缓存；新机器缺少内核缓存时，
下载服务器、平台构件、网络代理及校验文件链路的故障才会首次暴露。

源码中的下载、签名、校验和及绑定检查需要分别验收，不能因本机已有缓存就认定
新机器能够完成首次准备，也不能将下载成功等同于窗口启动成功。
本次文档更新未运行构建、Rust、真实下载、厂商 API 或 Windows 测试。
实际执行与历史安装包结果统一记录在[质量与验证](09-quality-and-testing.md)，
历史内核结果不替代当前多浏览器重构的验证。
