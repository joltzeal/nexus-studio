# 邮箱插件

## 2.0 多协议重构、三栏两级下钻收件箱与全新沙箱渲染器（2026-12-20）

- **彻底推翻并重写邮件内容渲染引擎**：
  - 删除旧 `MailBody.tsx`、`MailReader.tsx`、`MailReader.test.tsx`、`packages/plugin-contracts/src/mail-style.ts`、`graph-read-state.ts` 以及 `app.css` 中的 `.mail-html` / `.mail-subject-marquee`；
  - 后端 `plugins/email/src/providers/content.ts` 移除 `sanitize-html` 暴力裁剪，完整保留 HTML 结构、超链接、图片、表格与样式（仅做 `<script>` / `on*` / `javascript:` / `<iframe/object/embed>` 传输层防御），HTML 上限提升至 `512 KiB`，并新增 `cid:` 内嵌图映射、附件元数据列表与中英文 OTP 验证码提取；
  - 前端全新 `apps/desktop-v2/src/pages/plugins/email/MailHtmlFrame.tsx` 基于 `DOMPurify` 白名单 + `<iframe sandbox="allow-same-origin" scrolling="no">` 渲染（**零脚本可执行**）：彻底解决主窗口 `body { user-select: none }` 导致的无法选中/复制问题；拦截合法 `http(s)` 链接经 `openExternalUrl` 安全交由系统浏览器打开并在底部预览目标 URL（防钓鱼），`mailto:` 拉起站内撰写弹窗；默认拦截远程追踪图片并提供一键加载；支持「跟随主题 / 原色纸面」与「富文本 / 纯文本」切换；内部强制 `overflow-x: hidden` 与容器自适应，确保**最右侧阅读栏不出现横向滚动条**；
  - `apps/desktop/src-tauri/tauri.v2.conf.json` 的 `csp` 与 `devCsp` 将 `frame-src 'none'` 调整为 `frame-src 'self' blob: data:` 以配合隔离沙箱帧（需随客户端发版生效）。
- **多协议与多服务商后端（`studio.email` `2.0.0`）**：
  - `nexus.plugin.ts` 版本升级至 `2.0.0`，`networkDomains` 新增 `accounts.google.com`、`oauth2.googleapis.com`、`gmail.googleapis.com`、`www.googleapis.com`；
  - 新增 **Gmail REST API v1 + Google OAuth 2.0 PKCE 本机回环授权**（`providers/gmail.ts`、`providers/oauth-loopback.ts`），支持原生会话、标签/目录、增量列表、收发、归档/移动/星标/删除与附件下载；
  - 升级 **Microsoft Graph**（`providers/graph.ts`、`providers/authorization.ts`）：授权 scope 升级为 `Mail.ReadWrite Mail.Send User.Read offline_access`（同时兼容旧 `Mail.Read` 令牌），新增完整目录、会话（`conversationId`）、星标、移动、删除、发信、附件与浏览器 PKCE 登录，保留设备代码授权与四段式导入；
  - 新增 **通用 IMAP + SMTP**（`providers/generic-imap.ts`、`providers/smtp.ts`）：内置 Fastmail / iCloud / QQ / 163 / Yahoo / Gmail（应用密码）/ Outlook / 自定义预设与连接测试，零依赖 Node `net`/`tls` SMTP（SSL/STARTTLS、AUTH PLAIN/LOGIN/XOAUTH2、严格遵循 `NEXUS_NETWORK_PROXY` 不回退直连），并增加内网/回环 SSRF 主机校验；支持通用批量导入 `email.accounts.importGeneric`；
  - 新增插件私有本地缓存 `store/mail-cache.ts`（按邮箱缓存目录与最近邮件摘要，支持会话聚合与快速搜索）；`store/private-store.ts` 自动无损补齐 1.x `email.json` 记录的新字段默认值；
  - **100% 向后兼容**既有 21 个 RPC（含跨插件 `studio.vinted-accounts` / `studio.sales-agent` 调用的 `email.accounts.*` 与 `email.messages.*`），新增 `email.accounts.pin/test/importGeneric`、`email.oauth.*`、`email.folders.list`、`email.threads.list/get`、`email.messages.flag/move/delete/send`、`email.attachments.download`。
- **双模式 UI（三栏两级下钻收件箱 + 保留千级邮箱池管理）**：
  - `EmailPage` 顶部新增 `收件箱 / 邮箱管理` `SegmentControl`（默认进入 `收件箱`，支持记忆上次模式），新增 `AddMailboxDialog.tsx` 与 `ComposeDialog.tsx`；
  - `MailInboxView.tsx` 左侧采用**宽列两级下钻**：默认第 1 级展示 **Avatar（带状态点）+ 完整邮箱地址**、统一收件箱入口及搜索/分组/协议/状态（全部/有未读/正常/异常/常用）/排序筛选；点击任意邮箱下钻至第 2 级显示该邮箱的系统文件夹（收件箱、垃圾邮件、星标、已发送、草稿、归档、回收站）与自定义文件夹，并提供 **`← 返回邮箱列表`** 与 **`↑/↓` 连续切换邮箱**（保留第 1 级筛选）；
  - 中间列提供快捷筛选胶囊（全部/未读/含验证码/含附件/星标）、排序、批量操作条与统一模式下的所属邮箱标签；最右侧阅读栏工具栏自动换行、`overflow-x-hidden` 禁止横向滚动，提供折叠会话卡片、OTP 验证码一键复制、附件下载与内联回复/全部回复；
  - 完整保留 `邮箱管理` 模式下的千级虚拟表格、高级筛选、自定义列、批量导入/导出/刷新/收信/删除/创建 Vinted 账号与关联账号池，`进入收件箱` 可直接下钻至对应邮箱。
- **验证边界**：本地已完成 `@nexus/plugin-contracts`、`@nexus/plugin-sdk`、`@nexus/plugin-email`（`2.0.0` `dist` + 清单）编译，并通过后端 15 个测试文件（247/247）、前端适配器测试（22/22）、`MailHtmlFrame` 与 `EmailPage` JSDOM 测试（6/6）及修改文件 ESLint。真实 Google/Microsoft/IMAP 线上账号授权收发、对象存储插件包发布以及包含新 CSP 的桌面客户端打包验收尚未在当前轮次执行。

## 高密度表格重构、分片加载与错误分类更新（2026-12-04）

- **容量与分片传输**：`studio.email`（`1.3.0`）单库容量上限提升至 `10,000` 个邮箱，只读查询走零拷贝内存视图投影；桌面端 `emailApi.listAllMailboxes` 按每页 `200` 条自动分片拉取（旧版插件自动回退每页 `50` 条），批量导入（最高 `10,000` 行 / `8 MiB`）、批量删除、批量导出与收信/刷新排队均在客户端自动切片提交，避免触发宿主单行 `1 MiB` RPC 上限。
- **高密度千级虚拟列表**：`EmailPage` 对齐 `全部配置` 与 `虚拟卡` 的 ShardX 高密度表格体系（`PageHeader` 搜索、`FilterMenu` 实时分面计数、`FilterChips`、`EmailColumnsMenu` 列显隐/顺序/排序持久化、`useListLayout` 抽样列宽测量、`LIST_ROW_HEIGHT = 36px` 虚拟化 `DataList` 与底部横向滚动条），并通过单次扫描预计算 Graph 本机已读增量（`buildGraphReadDeltaMap`）与静默后台轮询，保证数千条记录流畅滚动与零抖动筛选。
- **错误文案修正**：`email/api.ts` 与 `email/parse.ts` 补齐 `UNAVAILABLE`、`INVALID_REQUEST`、`PROTOCOL_ERROR`、`CANCELLED` 及旧版插件数据结构不匹配的明确升级/网络指引，移除已退役的“应用代理”字样。

## desktop-v2 页面接入（2026-11-19）

新页面位于 `apps/desktop-v2/src/pages/plugins/email`，适配器位于
`src/raccoon/plugins/email`；经现有 `plugin_call` 调用 `email.provider`，
不引用旧前端 UI/IPC。本轮 v2 页面使用 ShardX UI Kit 与应用明暗主题，
邮箱表一次读取并展示全部记录，按分组、收信方式、添加日期和状态高级筛选；
支持邮箱 CRUD、四段导入、Graph/IMAP、选中和单项刷新/收信、自动设置、
设备授权、目录和邮件翻页。
列表在页面可见且没有弹窗或操作时检查队列结果，避免重叠轮询。
收信设置收在弹窗中，失败信息显示在发生操作的弹窗内。

设备授权按插件间隔自动轮询，遵循 pending retryAfterSeconds；关闭后取消挑战，
包括启动响应迟到的挑战。终态停止轮询。邮件读取携带 expectedEmail。
阅读器固定在 1120×760 上限内，左侧邮件列表宽度固定，右侧详情独立滚动；
选择使用 Checkbox，长标题在 hover 或当前打开时跑马灯。格式化正文由 DOMPurify
二次清理后用浏览器原生 HTML 渲染，并使用独立作用域样式，不再手工重建节点。
IMAP 已读写入由 `updatedIds` 确认，批量标记失败的邮件保留选择。
凭据不回显，RPC 与导入错误转换为固定的安全提示，不显示服务商原始错误。

每行“关联账号”打开账号池的无凭据分页目标，可关联、更换或解除；账号池保存唯一关系。
账号池页可反向选择邮箱和读取邮件。邮箱地址相同仅作提示，不自动写关系。
邮箱删除不会自动清空其他插件的业务关系；失效关联仍需用户核对并显式解除。

2026-11-19 轮次执行了受控 Node 测试与 Playwright 交互检查：失败确认保留/错误可见、
双向关联、关联读信、授权轮询/关闭取消、XLSX 上传入口、Profile 绑定、
写入期间切换搜索后保留最新查询；检查浅色 1280×800 与深色 1024×680。
Browser 插件未提供，使用已安装 Playwright 和本地开发服务器，未新增浏览器依赖。
测试夹具不连接 Microsoft/Vinted，也不代表原生 WebView 下载、Windows、
真实授权、网络代理或重启验收。无产物全量 TS 和全量测试仍受仓库既有问题阻挡，
不能把定向通过描述为整个应用检查通过。

该轮最终插件定向回归为 51/51 通过（含代理池与 SIM8）；定向 ESLint、Prettier、
check-errors 与 diff 空白检查通过。全量前端 Node 为 183/196，13 项因引用缺失的
旧后端/团队服务路径失败；全量 TS 为 106 条诊断，含测试 Node 类型缺失等，
本次修改的业务文件没有诊断。check-i18n 有 269 项，包含新插件中文/技术文案；
未添加忽略名单来掩盖这些问题。邮箱编辑弹窗的未修改退出提示仍有一次多余确认。
2026-11-25 轮次为 desktop-v2 增加 `dompurify`，用于阅读器的二次清理与原生 HTML 渲染。

## 目标与边界

新增 `studio.email` 邮箱插件，首个提供方为微软邮箱。支持按行导入
`邮箱----密码----client_id----refresh_token`，邮箱增删改查、分组与高级筛选、
收件箱与垃圾箱列表、格式化/纯文本详情、已读未读同步、后台收信及 token 刷新。
密码仅作为用户资料明文保存，不用于密码登录或自动申请新的 OAuth 授权。

参考 `assast/outlookEmail` 的四段式导入、Graph/IMAP 收信和 token 轮换行为，
不引入其 Python、Web 服务或数据库，也不复制其实现。
本次不包含发信、删除远程邮件、附件下载或其他邮箱的虚假实现。

## 使用入口

邮箱插件 `1.3.0` 的 Graph 授权入口要求主程序 `0.1.31`；
实际构件与商店回读结果见[插件商店](25-plugin-market.md)。

安装并启用邮箱插件后，在“插件中心 → 邮箱管理”操作。
新增邮箱时填写邮箱、Client ID 和 Refresh token，密码可选。
批量导入在同一弹窗中选择 Graph 或 IMAP，按四段格式粘贴多行资料；
每批最多 500 行、512 KiB，逐行报告新增、重复或格式错误，不覆盖已有邮箱。
邮箱列表支持搜索、状态筛选、分组/收信方式/添加日期高级筛选、无分页全表展示、
批量删除、编辑、删除、单个及选中刷新 token/收信。手动添加和整批导入都可指定
已有或新分组，空分组表示未分组。
表格另显示收件箱及垃圾箱未读数量、最近检查、下次检查和收信错误；
尚未检查的计数显示未知，不把它当作零封邮件。

收信与 token 刷新使用独立开关和间隔。关闭自动任务后，对应手动操作仍可入队，
排队意图会落盘，重启后继续处理；暂停的邮箱不执行新的刷新、收信或邮件读取。
“读取邮件”分别打开收件箱和垃圾箱，每页最多 20 封，支持全部/未读/已读筛选、
当前页多选与批量标记。点击未读邮件后，阅读器在详情载入成功时自动标记已读。
邮箱行的“全部标记为已读”逐页处理该邮箱的收件箱和垃圾箱，停在当前邮箱列表页。
已处理、服务端写入失败和未完成的目录分别反馈。
Graph 的自动及批量标记只保存在当前应用的 WebView，按邮箱和目录分别保存。
列表筛选和未读计数会应用本机标记，Outlook 和其他设备继续显示各自的服务端状态。
本机记录只包含邮箱标识、邮件 ID 和已读标记。目录计数基于最近读取的服务端计数和本机标记，
从其他客户端更改的状态在读取到该邮件时重新核对。Graph 的筛选按原始分页逐批检查。
IMAP 在服务器确认后更新列表和未读数，写入失败时保留正文并显示提示。
正文支持格式化与纯文本切换及复制，收件人、发件人与完整时间可查看。

## 提供方与抽象工厂

`EmailProviderFactory` 为每个已注册提供方创建配套的 `TokenRefresher` 与
`MailboxClient`。通用邮箱服务只依赖这两个接口，不包含微软 HTTP/IMAP 分支。
添加其他邮箱时注册新的工厂，按对应凭据定义边界校验；界面只展示实际实现的提供方。

微软提供方支持明确选择 Graph 或 OAuth IMAP。Graph 使用
`login.microsoftonline.com/common/oauth2/v2.0/token` 和 Microsoft Graph v1.0，
请求既有 Graph 授权的 `.default` scope。IMAP 请求
`https://outlook.office.com/IMAP.AccessAsUser.All offline_access`，
通过 TLS 连接 `outlook.office365.com:993`。
token 必须与 client ID 配对并已获得所选通道的权限；四段文本不能授予额外权限。
不在权限失败时偷偷更换收信通道，也不使用密码登录回退。

HTTP 请求使用宿主注入的 `fetch`；IMAP 显式继承 `NEXUS_NETWORK_PROXY`，
使用开源 ImapFlow 的代理连接。已配置代理连接失败时不回退直连。
desktop-v2 阅读器对 Graph 只调用读信接口。邮箱管理可使用已保存的 Client ID 启动微软设备代码授权，
请求 `Mail.Read`、`User.Read` 和 `offline_access`，按微软间隔轮询，
核对返回邮箱与当前邮箱相同后，才原子保存新的 refresh/access token 并切换 Graph。
取消、拒绝、过期、错号及落盘失败均保留原凭据；落盘失败重试保存已获得的令牌，
不会再次兑换已消费的设备代码。原应用未允许公共客户端流或租户禁止同意时，
需应用所有者或管理员配置后重新开始授权。
IMAP 使用服务器确认的 `\Seen` 增删，读取内容不隐式设置已读。
插件端过滤脚本、样式表、远程资源、表单和链接目标，新源码保留允许的内联颜色、
字体、边框、间距和对齐。desktop-v2 阅读器再用 DOMPurify 清理一次，
以浏览器 HTML 渲染器显示标题、段落、强调、列表和表格，并在应用样式中限定正文排版。
来自已安装旧插件的正文以该插件实际返回的格式为准，原始内联样式由独立邮箱插件包交付。

## 私有持久化

账号、密码、client ID、refresh/access token、到期时间、刷新结果、
目录计数、收信结果、独立调度时间及设置，
明文存入插件私有目录的 `email.json`，文件权限 0600。
Rust 仍是主程序 SQLite 的唯一所有者，插件不读写 SQLite 或其他插件的目录。
列表只返回凭据存在标记；token 和密码不回显，不进入日志、错误或 localStorage。
编辑时留空凭据保留原值。重复导入跳过已有邮箱，不能覆盖已轮换的 refresh token。

写入使用串行队列、文档副本、临时文件和原子 rename；落盘成功才替换内存。
损坏存储显式失败，不重置为空数据。刷新失败保留上次成功 token 和成功时间。
配置迁移只包含 token 刷新和自动收信设置，不包含邮箱、密码、token、计数或邮件内容。
正文按需读取，不把完整邮件缓存当作本地邮箱。

## 定时收信

默认开启，每 1 分钟检查，允许配置 1–60 分钟。调度器每 15 秒检查到期任务，
与 token 刷新独立，最多同时处理两个邮箱，同一邮箱收信单飞。
每轮读取收件箱、垃圾箱首页和全目录总数/未读数，不标记已读；
两个目录均成功后才一起保存计数、最近检查与最新邮件时间，避免混合不同轮次的结果。
token 不可用时复用令牌刷新调度器，不以重复刷新绕过权限错误。

手动收信会持久化意图；应用或插件重启后可恢复。
临时网络失败按 1–60 分钟退避，并保留上次成功计数。
永久授权或收信权限错误停止该邮箱重复自动收信，更新凭据/通道后恢复；
已读写入的权限错误单独反馈，不作为收信永久失败。
暂停、删除、更改凭据、切换通道或停止插件均取消旧任务，迟到结果不能覆盖新资料。
收信依赖主程序与插件保持运行；退出应用后不在系统后台收信。

## 与账号池联动

desktop-v2 的 Vinted Profile Peek 已通过通用 UI 服务声明接入邮箱选择、替换、解除和验证码等待。
邮箱选择使用 `email.accounts.targets` 的无凭据投影，保存前重新核对 UUID、地址和 enabled。
验证码等待复用 `email.accounts.get` 与 `email.messages.list/get`，每次读取携带关联的 expectedEmail，
不隐式标记已读。匹配规则和任务由 Vinted 插件管理，宿主提供有界转发、轮询、通知和数字音频。

账号池 `1.5.2` 另提供从邮箱管理选取多条邮箱并批量创建账号的入口：
先列明重复邮箱、确认跳过，新增账号密码为空并自动保存邮箱关系。
该入口不覆盖已有账号；详情见[账号池](24-vinted-accounts-plugin.md)。

邮箱行可以搜索并选择 Vinted 账号，账号池的“关联邮箱”列可以反向选择邮箱、
查看邮件、更换或解除关联。匹配邮箱地址只作为搜索建议，不自动绑定。
一个账号保存一条邮箱关系，同一邮箱可以关联多个账号；这不修改登录账号、
密码、手机号、接码链接、地址或窗口绑定。

关系由账号池保存 `{ pluginId, mailboxId, email, linkedAt }`，
邮箱插件只公开不含密码/token 的目标投影。跨插件调用由主程序组合，
插件不直接打开对方存储。替换或解除携带最后看到的邮箱 ID，
账号池在同一次持久化修改中核对关系，仅更新关联字段与更新时间。
解除关联不依赖邮箱插件仍然安装。

读信按 UUID 找到邮箱，并在网络操作前后核对关联时的邮箱地址；
邮箱被删除、改名或暂停时需要用户处理，不按地址猜测另一个邮箱。
插件停用或更换进程后关闭旧阅读入口。窗口复制/迁移清空设备本地邮箱关联，
目标设备需显式重新绑定，不携带源设备的邮箱 ID。

## 刷新与恢复

默认启用自动刷新，每 60 分钟刷新，允许配置 5–1440 分钟。
下次刷新取配置间隔与 access token 到期前 5 分钟中的较早者，避免高频空转。
自动刷新开启时，新导入且启用的邮箱在下一轮检查中执行；
启动后检查持久化到期任务，不依赖页面打开。
每 15 秒检查到期任务，同时最多刷新两个邮箱，同一邮箱只执行一次。
手动批量刷新持久化排队意图后立即返回，页面轮询状态。

微软返回新的 refresh token 时，与 access token 和到期时间一并落盘；
未返回新 refresh token 时保留旧值，不能误判刷新失败。
失败按 1–60 分钟指数退避，遵守受限的 `Retry-After`。
`invalid_grant`、`invalid_client`、`interaction_required` 等不可自动恢复的授权错误
以及 `invalid_scope`、`unauthorized_client`、`access_denied` 等权限错误，
持久化分类、清除手动排队意图并停止自动重试；修改凭据或收信通道后恢复。
暂停再启用或重启插件不会重试相同的永久授权错误。
读取邮件先使用有效 access token，必要时复用同一邮箱的刷新任务。
403 权限不足与 token 失效分别反馈，不能以空收件箱掩盖错误；
桌面只把经过校验的错误类别映射为固定文案，不展示上游原始错误。

修改凭据、更换通道、删除或暂停邮箱后，旧任务结果不能覆盖新记录。
轮换响应拿到后须先尝试落盘；磁盘写入失败明确失败，保留旧文档，
并保留本进程中待持久化的刷新结果供重试，不能继续用旧 token 再发起轮换。
主程序退出或插件停止后取消网络并停止计时器；不提供应用退出后的系统服务。

## 页面与协议

邮箱页面使用现有紧凑表格、搜索、状态筛选、高级筛选、导入和编辑弹窗。
列表一次加载至 2000 个邮箱上限，不显示分页，区分收信状态与 token 状态，
显示分组和添加时间，并使用紧凑工具栏、未读计数和可检查的错误提示。
阅读器使用固定宽度的邮件列表与独立滚动的正文主从布局。
IMAP 已读未读写入只应用服务端确认成功的 ID；部分失败保留失败项选择并给出分类提示。
刷新列表不主动清空当前正文；改变目录、筛选或页码时隔离旧请求。

能力为 `email.provider`，不借用 `account.pool`，不参与窗口删除与窗口迁移。
RPC 统一使用 `email.*`，邮箱列表可请求至 2000 项，邮件列表最多 20 项，
纯文本正文限制 64 KiB、HTML 限制 128 KiB，任一截断都反馈 `truncated`；
任何完整响应仍须低于宿主 1 MiB 单行上限。
Graph 分页游标绑定邮箱、目录和已读筛选，仅在当前插件进程中有效；
IMAP 邮件标识包含邮箱、目录、UIDVALIDITY 和 UID，防止目录重建后错读邮件。
页面按插件进程、邮箱、目录、筛选和页码隔离请求；
重启插件或切换目录后，迟到结果不能覆盖新页面。
新增能力、manifest 和专用页面需随主程序发布，单独更新插件不能为旧主程序增加页面。

| RPC                                     | 输入与结果                                                           |
| --------------------------------------- | -------------------------------------------------------------------- |
| `email.accounts.list`                   | 搜索、状态、页码、页大小；返回无密码和 token 的摘要                  |
| `email.accounts.get`                    | `{ id }`；返回一个无凭据邮箱视图                                     |
| `email.accounts.targets`                | 搜索、分页（页大小不超过 50）；只返回 ID、邮箱、启用状态与状态分类   |
| `email.accounts.save`                   | 新增或按 ID 编辑；编辑时省略密码/token 则保留原值                    |
| `email.accounts.import`                 | 四段式文本、收信通道与可选分组；返回新增/跳过数量和行错误            |
| `email.accounts.remove`                 | 邮箱 ID；删除本地资料，停止其后续任务                                |
| `email.accounts.removeMany`             | 1–2000 个邮箱 ID；批量删除本地资料并返回已删除与不存在项             |
| `email.refresh.queue`                   | 1–100 个邮箱 ID；返回排队与跳过数量                                  |
| `email.receive.queue`                   | 1–100 个邮箱 ID；手动排队收信，返回排队与跳过数量                    |
| `email.settings.get/save`               | token 刷新 5–1440 分钟、收信 1–60 分钟及独立开关                     |
| `email.messages.list`                   | 邮箱 ID、目录、已读筛选和可选游标；返回摘要、目录总数/未读数及下一页 |
| `email.messages.get`                    | 邮箱 ID、目录和邮件 ID；返回有界纯文本及安全 HTML                    |
| `email.messages.read`                   | 邮箱 ID、目录、1–20 个邮件 ID、isRead；返回成功 ID 和分类失败        |
| `email.authorization.start/poll/cancel` | 已保存的邮箱与 Client ID；设备代码同意、同邮箱核对及可取消的结果     |
| `configuration.export/validate/import`  | 仅迁移 token 刷新和自动收信设置                                      |

消息 list/get/read 可以传 `expectedEmail`，桌面阅读器固定传入打开时的邮箱地址。
`1.3.0` 协议共 21 个方法（含 3 个配置迁移方法）；`1.2.x` 为 20 个。

## 扩展与源码

### 2026-11-25 desktop-v2 分组、批量删除与阅读器

`1.3.0` 源码为邮箱增加 `group`，手动添加与整批导入均可填写已有或新分组；
旧 `email.json` 在加载时补为空分组，不丢弃现有邮箱。列表顶部搜索、状态和
分组/收信方式/添加日期高级筛选不显示可见标签，邮箱表一次请求到 2000 项，
不再分页，并在同一表格中显示分组、添加时间和完整操作列。

新增 `email.accounts.removeMany`，一次删除 1–2000 个本地邮箱记录，
返回实际删除数和已不存在的 ID；不访问 Microsoft 远端邮箱，也不删除其他插件的业务关系。
批量删除按钮只在选择邮箱后显示，并先展示数量与前几个地址确认。

阅读器使用宽 1120 px、高 760 px 上限的固定弹窗，左侧 320 px 邮件列表和右侧详情
各自滚动。邮件选择使用 Checkbox；超长主题在 hover 或当前打开时按实际溢出距离滚动。
正文不再由 React 节点重建，而由 DOMPurify 清理后交给浏览器渲染，`.mail-html` 使用独立的 `color-scheme: light` 浅色纸面容器（`--color-static-white` 底板 + `--color-static-black` 默认文字色）隔离页面暗色继承，确保携带内联白底表格但未声明正文文字颜色（如 Vinted 验证码邮件）或携带深色内联文字但无根背景的 HTML 邮件在深色主题下依然清晰可读；邮件内联样式仅保留 `safeMailStyle` 白名单中的安全排版属性，并可覆盖这些默认值。
邮件正文限制在居中的 760 px 阅读列；阅读器不再给邮件布局表格的单元格强制加边框
或背景，仅保留轻量内边距，固定宽度邮件按自身样式居中，超出列宽时仅在正文区域内横向滚动。
本轮已用 `tsc` 和 `emit-manifest.mjs` 在本地生成 `1.3.0` 插件 `dist` 与清单；
尚未打包、发布或执行商店回读，发布状态不以本段代替构件回读。

### 2026-11-19 desktop-v2 批量操作

`apps/desktop-v2/src/pages/plugins/email` 继续使用现有四段导入协议，增加不超过
512 KiB 的 UTF-8 TXT 文件导入，仍可直接粘贴。解析失败或写入失败保留输入，
新增、重复跳过和无效行分别反馈。跨页多选邮箱保留选择，并提供显式清空操作。

当前插件源码新增可选 `email.accounts.export`，不增加 base 页面依赖。
输入为 `mailboxes: { id, email }[]`，每批 1–100 个；插件核对 UUID 对应的当前地址，
拒绝重复选择、地址变化和无法按四段格式往返的内容。返回按 Graph/IMAP 分开的
`{ filename, transport, count, text }[]` 及总数，完整响应上限为 512 KiB。
导出前明确确认文件包含密码、Client ID 和当前 Refresh token，不自动复制到剪贴板。
失败保留选择，界面反馈仅表示已发起 TXT 下载，不宣称原生 WebView 已写盘。
没有该方法的插件会明确禁用导出；本轮未构建或发布新包。

选中多个启用邮箱后可批量创建 Vinted 本地账号池记录。先读取无凭据目标列表，
逐邮箱展示重复情况，再确认新增和跳过数量；提交前重新核对邮箱地址、启用状态、
两侧插件身份及重复集合。按归一化登录邮箱、已关联邮箱 UUID 和已关联邮箱地址查重，
后端事务复核 `expectedDuplicateIds`，不覆盖已有账号资料。账号密码为空，
默认状态沿用当前契约的 `unknown`，可显式选择其他状态；这不是平台账号注册或登录。
桥接载荷只包含允许的身份和建档字段，不传邮箱密码或 token。

邮箱列表顶部筛选不显示可见标签，以 aria-label 与 placeholder 命名；
高级筛选使用同一紧凑 FilterRow，批量操作独立排列。
邮件阅读器的目录和已读状态同样以 aria-label 命名，统计与标记操作另行排列。
本轮仅执行源码测试和静态检查，不执行 build 或图像验证。

- `plugins/email/src/domain/types.ts` 定义抽象工厂、令牌刷新器和邮箱读写接口。
- `plugins/email/src/providers/factory.ts` 注册实际提供方；微软实现位于同目录。
- `plugins/email/src/services/refresh.ts` 负责通用调度、单飞、退避和待保存结果。
- `plugins/email/src/services/reception.ts` 负责独立收信调度、目录计数及恢复。
- `plugins/email/src/providers/content.ts` 负责有界文本和 HTML 允许列表。
- `plugins/email/src/store/private-store.ts` 负责校验及原子持久化。
- `plugins/email/src/capabilities/email.ts` 负责业务 RPC 和配置迁移。
- `apps/desktop-v2/src/pages/plugins/email/` 负责 desktop-v2 页面与阅读器。
- `apps/desktop-v2/src/raccoon/plugins/email/` 负责边界校验、HTML 与已读状态适配。

新增提供方时实现自己的工厂及凭据校验，再扩展实际支持的提供方枚举与表单；
不在通用调度器加入厂商分支，不将密码登录或通道降级作为隐式兼容路径。
HTTP/IMAP 适配器应验证取消、代理失败、权限拒绝、分页上限与稳定的邮件身份。

## 验证

使用受控 HTTP/IMAP 响应验证导入、token 轮换、定时刷新/收信、并发、重启、
写入失败、已读未读部分失败、权限分离、取消、代理传递、分页、
格式化邮件边界及账号关系一致性。
`1.1.0` 历史包已从 CI 构件发布至 R2。`1.2.0` 发布和启动回读见
[插件商店](25-plugin-market.md)，受控测试覆盖授权拒绝、错号、取消和持久化失败。
`1.3.0` 插件 `dist` 已在本地编译，清单版本为 `1.3.0`；打包、发布和商店回读
尚未执行。
真实微软账号、原生 WebView、Windows 安装和真实代理仍需对应环境验证。
主应用构建、打包和 Rust 编译/测试不在本地执行；实际检查和发布结果统一记录在质量文档。

## 参考

- [参考项目](https://github.com/assast/outlookEmail)
- [Microsoft refresh tokens](https://learn.microsoft.com/en-us/entra/identity-platform/refresh-tokens)
- [Graph 邮件列表](https://learn.microsoft.com/en-us/graph/api/user-list-messages?view=graph-rest-1.0)
- [Microsoft OAuth IMAP](https://learn.microsoft.com/en-us/exchange/client-developer/legacy-protocols/how-to-authenticate-an-imap-pop-smtp-application-by-using-oauth)
- [ImapFlow](https://github.com/postalsys/imapflow)
