# 插件对接开发规范

## 1. 文档目的

本文规定 Raccoon 插件的开发、接入、运行与验收边界，涵盖代理、地址生成、共享货源、平台账号、接码、图片生成、浏览器环境配置、列表监控、同步、邮箱和商品能力。
插件负责实现能力，主程序通过统一 `WindowService` 负责各 Workspace（`connectionId`）下的 Profile（内部记录 `WindowRecord` v2）、Folder、Provider 分派、
连接范围、权限决策、密钥引用和统一交互。
Profile 使用 `WindowRecord` v2 与
`BrowserBinding { provider_id, connection_id, profile_id }`；
Raccoon UUID 是插件关联的 `windowId`（Profile UUID），不以厂商环境 ID 代替。
`ProviderRegistry` 当前接入受管内核 Provider（ShardBrowser、CloakBrowser、AliasMode）与外部本机 API Provider（AdsPower、BitBrowser；Camoufox 仍为占位）。
在删除 `studio.proxy-pool` 的代理条目或订阅前，宿主 `plugin_service::guard_proxy_pool_delete` 会跨全部 Workspace 检查 Profile 与未结操作引用，防止误删其他连接仍在使用的代理。

宿主侧已实现发现、安装、登记表、受管进程、权限检查点与窗口启动阻断，
代码位于 `apps/desktop/src-tauri/src/core/plugin_host`，实际边界与限制见
[插件宿主](17-plugin-host.md)。第 7 节协议按此实现；操作系统级隔离和包签名
仍属后续边界，见第 13 节。签名目录、授权和交付契约见[插件与插件仓库规范](55-plugin-and-marketplace-standard.md)。

仓库内 `plugins/proxy-pool` 已按第 7 节实现插件侧服务端、私有存储与密钥引用，
安装后可作为具备 `proxyPlugin` 能力的窗口代理来源；
AdsPower 插件代理在验证前不可用，不能因安装了代理池就开放。
实际范围与限制见[代理池插件](15-proxy-plugin.md)。

仓库内 `plugins/vinted-helper` 当前显示为 VInted helper，按同一协议提供 `address.*`
和本地面单提取 `vinted.labels.*` 方法，见[VInted helper 插件](19-address-generator-plugin.md)。

仓库内 `plugins/shared-supply` 是第三个完整插件，按同一协议提供 `supply.*` 方法，
见[共享货源插件](21-shared-supply-plugin.md)。它同时是第一个需要声明上游域名、
但不申请任何密钥槽的插件，用来验证“无凭据能力”也能完整走通安装与调用。

## 2. 核心原则

- 一个插件只通过声明的能力与主程序通信，不读取 Rust 内部对象、SQLite、浏览器进程句柄或其他插件目录。
- 业务窗口和插件关联由主程序管理；厂商环境 ID 只属于窗口绑定。插件不能创建第二套业务窗口，
  也不能绕过 Provider、连接确认和调度直接启动浏览器。
- 配置补丁必须在主程序和目标 Provider 允许的字段内，启动前校验并生成不可变快照；
  不能把内置 SDK 参数直接交给外部浏览器。
- 插件密钥值不得写入 manifest、日志或窗口记录；常规状态与调度快照使用不透明引用。
  凭据配置与启动所需的临时 IPC 按具体能力约定处理，不能把明文写入日志或调度快照。
- 所有外部能力失败都必须显式返回错误；代理为必需项时禁止回退直连。
- manifest 权限是申请清单，不是安全沙箱。首阶段仅加载工作室信任且版本固定的 TypeScript 插件。
- 插件不能改变窗口 Provider、连接、环境、内置内核和指纹身份；需要新身份时应创建新窗口。
- 切换浏览器 Tab、API 不可达或 `unknown` / `missing` 不等于窗口被删除，
  不自动解除账号、代理等插件关系。

外部连接探测只证明 Local API 可达，当前不能自动核验稳定账户范围。
用户须人工确认账户或工作区，修改连接、应用重启或外部观察失败后重新确认。
插件不能代替用户确认，也不能在确认失效时通过内部调用继续厂商写操作。
AdsPower 编辑和插件代理能力已关闭，验证前不可用，见[浏览器接入](05-browser-integration.md)。

## 3. 当前可用 SDK

插件 SDK 位于 `packages/plugin-sdk`，包名为 `@nexus/plugin-sdk`。当前公开内容包括：

- `definePluginManifest()`：使用严格 schema 校验 manifest。
- `PluginManifest`、`PluginPermissions`、`PluginCapability`：manifest 类型。
- `ProductCatalog` 与 `product.catalog`：独立商品资料及图片能力，不复用货源目录或生图记录。
  RPC 与图片传输契约公开于 `@nexus/plugin-products/contracts`，见[商品管理插件](43-products-plugin.md)。
  `products.publications.record` 只记录受信任调用方已确认的平台刊登事实，按操作 UUID 幂等，
  保存 Raccoon 窗口与商品快照修订；普通保存和导入不能修改发布历史。
  商品插件本身不执行刊登；Ecom Agent 的宿主网关与调用权限见[执行规范](44-sales-agent-architecture.md)。
- `SalesAgent`、`sales.agent` 与 `@nexus/plugin-sdk/agent`：
  批次输入、不可变快照、作业 scope、模型设置与分页状态的严格校验契约。
  `studio.sales-agent` 只接收宿主派发的单步任务，不在一次普通 RPC 内运行完整批次。
  `host.request` / `host.response` 使用 `hostVersion: 1`；
  宿主核对任务、租约、fence、进程代次及方法白名单，不开放任意 CDP 或脚本执行。
  账号快照与局部观察契约公开于 `@nexus/plugin-vinted-accounts/agent-contracts`；
  回写必须携带稳定 operationId、观察时间和来源，不能覆盖账号凭据。
- 七类能力接口：`ProxyProvider`、`AddressGenerator`、`SupplyCatalog`、`PlatformAdapter`、`VerificationProvider`、`ImageProvider`、`EnvironmentConfigurator`。
- `ProxyResolution`：代理解析结果，只允许返回不透明配置句柄和可选密钥引用。
- `@nexus/plugin-sdk/configuration`：版本化配置导出、只读校验和导入，
  使用 `createConfigurationTransfer` 与 `CONFIGURATION_METHODS` 接入；
  带引用凭据的导入可用 `withConfigurationSecrets` 在文档提交前保留旧值。
  协议、各插件范围和文件上限见[配置导入导出](37-configuration-transfer.md)。

当前 `ProxyProvider.resolve()`、`AddressGenerator` 与 `SupplyCatalog` 已有实现路径。
抽象能力接口不能代替具体 RPC 契约；账号池、接码、图片与监控等实际方法以各模块文档为准。
扩展宿主尚未接入的接口时，需先明确 SDK 契约、边界校验和验证要求。

## 4. 插件包结构

目标插件包使用独立目录，不与主程序源码混放：

```text
plugin-root/
├── package.json
├── nexus.plugin.ts
├── src/
│   ├── index.ts
│   └── capabilities/
└── dist/
    └── index.js
```

约束如下：

- 入口使用 ESM，源码使用 strict TypeScript。
- 生产依赖必须锁定版本，不允许运行时执行远程代码或动态安装依赖。
- `dist` 由构建生成，不手工维护。
- SDK 的运行入口和子路径导出必须指向 `dist` 中的 JavaScript；类型入口使用 `.d.ts`。
  安装后的依赖位于真实 `node_modules`，不能依赖 Node 直接加载其中的 TypeScript。
  本仓库无构建的 Vitest 通过测试配置解析生命周期源码，不能将测试别名作为发行入口。
- 插件不得要求用户为 Raccoon 主程序配置 `.env`；插件需要的密码与密钥由插件自己保存在私有目录。
- 插件 ID 一经发布不得修改。仅修改显示名称时保留 ID、授权与私有数据；确需更换安装身份时使用新 ID，并提供显式迁移。

## 5. Manifest 规范

当前 manifest 必须通过 `definePluginManifest()` 校验，未知字段会被拒绝：

```ts
import { definePluginManifest } from '@nexus/plugin-sdk'

export default definePluginManifest({
  apiVersion: 1,
  id: 'studio.proxy-example',
  version: '1.0.0',
  name: 'Example Proxy',
  minCoreVersion: '0.1.0',
  capabilities: ['proxy.provider'],
  permissions: {
    networkDomains: ['api.example.com'],
    wantsBrowserAccess: false,
    storage: 'private',
    secrets: ['proxy-api-token'],
  },
})
```

字段规则：

| 字段                             | 规则                                                         |
| -------------------------------- | ------------------------------------------------------------ |
| `apiVersion`                     | 当前固定为 `1`；不匹配时拒绝加载                             |
| `id`                             | 反向域名风格，例如 `studio.proxy-example`；全局唯一且不可变  |
| `version`                        | 完整 SemVer，例如 `1.2.0`                                    |
| `name`                           | 1–80 个字符，仅用于展示                                      |
| `minCoreVersion`                 | 最低 Raccoon 核心版本，使用完整 SemVer，不使用范围表达式     |
| `capabilities`                   | 至少一个已知能力；运行时只能调用已声明能力                   |
| `permissions.networkDomains`     | 精确域名列表，不允许 URL、端口、路径、IP、localhost 或通配符 |
| `permissions.wantsBrowserAccess` | 申请通过宿主操作受控浏览器页面，不代表已获授权               |
| `permissions.storage`            | `private` 或 `none`；私有存储不能跨插件访问                  |
| `permissions.secrets`            | 插件需要的密钥槽名称，不放入密钥值                           |

## 6. 能力规范

### Profile 表格入口与通用插件面板

2026-11-19 新增可选 UI 协议，定义于 `@nexus/plugin-sdk/ui`。
`ui.protocolVersion` 为 `1`，`ui.profileTable` 声明 `title`、`viewId`、
已声明的 `capability`，以及 `icon.viewBox` 与 `icon.paths`。
图标使用 `0 0 24 24` 和经过校验的 SVG path，由宿主以 `currentColor` 渲染。
字段省略时插件不进入 Profile 表格。该字段需要更新后的 SDK 和 Rust 宿主。
同一声明也提供 Profile Peek 标题栏的插件图标入口，两处共用授权与会话切换逻辑。
插件 Peek 的标题栏可返回当前 Profile 详情，未保存修改继续使用统一退出确认。

宿主为每个 Profile 面板建立有界会话，核对 Profile UUID、connectionId、
WebView、插件安装版本和进程代次，再调用 `ui.view.open/dispatch/close`。
通用 `plugin_call` 拒绝这些保留方法。

插件返回分区、属性、表单、按钮和确认描述。字段、文案、业务状态、
动作合法性、影响范围及原子写入均由插件实现。`saved` 表示该动作已完成
业务保存，`pendingChanges` 保留确认步骤中的未保存状态，视图切换不代表保存。
宿主提供 ShardX 渲染、同尺寸 Peek、会话、通用退出保护、复制和外链入口。
视图只接受协议组件和 HTTP(S) 外链，资源和 HTML 不作为可执行内容加载。
分区内的 action 可声明 `placement: "header"`，在该分区标题旁显示紧凑操作。
省略时默认为 `"body"`，保留内容区操作。视图级 `actions` 显示在固定底栏，
表单和属性内容独立滚动。分区、字段顺序和操作位置继续由插件声明。

本地 Vinted 示例已接入 SIM8 号码、邮箱关联、验证码等待及语音，衣柜快照直接内联展示。
当前专用页面继续按第 10.1 节交付，完整页面迁移与面板协议分别维护。

#### 声明式服务、后台任务与状态投影

`ui.services` 声明服务 ID、目标 pluginId、capability 和精确方法清单。
宿主仅在双方安装、授权、方法及进程身份均有效时调用。普通 `plugin_call` 拒绝所有 `ui.*` 方法。
插件返回有界 `service-request`，原生网关解析并转发，随后把可信 `services` 与 `serviceResults`
随原始操作重放。每批最多 8 项、最多 16 轮、累计 JSON 最多 1 MiB、总截止时间 120 秒。
私有生命周期、转移与 Agent 方法继续受通用调用策略限制。操作始终固定到原插件进程，
进程替换后不将写操作转发到新进程。

插件在服务结果齐备后提交业务写入。重放和服务失败时恢复尚未完成的导航状态，
避免翻页多次推进。服务结果不写入前端状态，业务数据校验及本地原子保存由插件实现。

`tasks` 声明临时任务 ID、标签、轮询间隔、截止时间和超时提示。
`ui.tasks.poll/cancel` 通过 `plugin_ui_task_command` 按 Profile 连接与插件身份调用。
应用级运行时保留首次任务 scope，跳过重叠读取并隔离迟到结果，面板关闭不取消已开始任务。
`action.cancelTasks` 在用户确认后、RPC 前撤销已知任务，`cancelledTasks` 同步服务端取消结果，
共享账号从其他 Profile 停止时仍使用任务最初的 scope。

`notices` 可提供常驻提示、复制内容和受限的 SMS/Email 数字语音描述。
`announce` 在点击调用栈准备音频，语音失败保留验证码并另行提示。
`refresh` 仅引用无表单视图已声明的非提交动作。
可选 `ui.profile.status` 通过 `plugin_ui_profiles` 批量返回每个 Profile 的语义 tone 与 label，
每批最多 200 个，宿主不解释业务状态。

### 6.1 代理 `proxy.provider`

代理插件把用户选择或服务端资源解析为宿主可理解的配置引用。当前 SDK 结果为：

```ts
interface ProxyResolution {
  readonly configHandle: string
  readonly secretRef?: string
}
```

- `configHandle` 是不透明标识，不得把账号、密码或完整代理 URL 编码其中。
- `secretRef` 是插件内部的不透明引用，宿主只透传，不解析也不保存其值。
- 插件不能自行启动浏览器验证代理后再让主程序直连。
- 选择和解析前先检查目标 Provider 的代理模式与 `proxyPlugin` 能力。
  AdsPower 插件代理当前不可用；其他外部适配路径也不能视为已经通过真实厂商验收。
- 宿主在启动前解析引用、验证协议和必要字段。调度快照只保存引用，
  完整连接地址通过本次启动的临时配置交给浏览器适配器，不写回窗口记录。
- 解析、鉴权或连通性检查失败时阻断窗口启动，不自动切换直连。

窗口启动使用原生专用的 `proxy.resolve` RPC，当前输入与结果如下：

```ts
type ResolveInput = { endpointId: number | null }
type ResolveResult =
  | { configured: false; configHandle: null; secretRef: null }
  | {
      configured: true
      configHandle: string
      secretRef?: string
      connectionUrl: string
    }
```

`endpointId` 是窗口选择的具体库存项，指定后不要求存在默认代理，也不能在指定项失效时
改用默认项。`null` 才跟随插件默认配置。宿主不传 `windowId` 等额外字段，
避免与插件的严格参数校验冲突。

`connectionUrl` 必须与返回引用来自同一次库存快照，包含完整协议、主机、显式端口和
必要的百分号编码认证信息，仅支持 `http`、`https`、`socks5`、`socks5h`。
缺少凭据时返回失败，不能省略认证继续启动。此字段只临时经过插件 IPC 和原生宿主内存；
内置 Provider 经运行时 stdin 使用，支持该能力的外部 Provider 经受限 Local API 映射。
不进入 UI、Raccoon 持久化窗口或普通诊断日志；外部厂商对收到的代理配置如何保存
由厂商管理，不能宣称其也只在内存中使用。外部更新代理失败时阻断启动，不回退直连。
WebView 的通用 `plugin_call` 不开放此原生启动方法。

公开 SDK 的 `ProxyProvider.resolve()` 继续只返回 `ProxyResolution`；
旧插件若缺少启动连接字段，新版宿主明确提示更新并阻断启动。
仓库代理池从 1.0.1 开始实现这一启动结果，详见[代理池插件](15-proxy-plugin.md)。

### 6.2 地址生成 `address.generator`

地址生成插件在 desktop-v2 中只处理地图选点资料生成与本地保存，公开地址查询已移除。
当前实现见[地址生成器插件](19-address-generator-plugin.md)，契约要点：

- 城市目录用于地图定位；地图 SDK 解析建筑级完整地址，不猜门牌或邮编。
- firstname、lastname、username 与地址各字段独立展示和复制。
- 主程序通过 `VITE_GOOGLE_MAPS_API_KEY` 构建注入浏览器 Key，不由用户填写，也不通过 RPC 下发给插件。
- 插件持有已保存地址，显式保存成功后才能显示已保存；账号关联使用保存返回的规范资料。
- 缺少构建 Key 时仅地图不可用，地址列表与本地操作不伪造结果。

### 6.3 共享货源 `supply.catalog`

共享货源插件把分类商户、商品列表、关键词搜索、以图搜图和本地收藏放在插件进程里，
页面只负责展示、复制与触发动作。当前实现见[共享货源插件](21-shared-supply-plugin.md)，契约要点：

- 分类必须来自插件自己的固定白名单（10 个分类 ID），页面不能把任意 ID 变成上游查询。
- 上游失败按原因上报（`RATE_LIMITED` / `TIMEOUT` / `UNAVAILABLE`），不返回空列表冒充"该分类没有商户"。
- 上游报文使用固定常量做 AES-128-ECB 加密，该常量写在源码里、对所有调用方一致，
  不构成凭据，因此 manifest 的 `secrets` 为空数组；这不表示能力不需要网络授权。
- 收藏写入插件自己的 JSON 文档（`shared-supply.json`，0600），上限 500 条；
  重复收藏只刷新快照，保留原 `favoriteId` 与 `savedAt`，并回报 `alreadySaved`。
- 以图搜图只接受 JPEG：页面用 canvas 统一转码，插件校验 `FF D8 FF` 魔数后转发，
  非 JPEG 一律拒绝，不做格式猜测。
- 展示图片使用 `supply.image.open/read/close`，由插件继承应用代理下载并按 256 KiB 分块传输，
  页面只显示 Blob；精确限制来源、跳转、大小、MIME 与文件魔数，旧插件缺少方法时提示更新。
- 收藏导出 CSV 带 BOM 与 CRLF，并对以 `= + - @` 等开头的单元格加前缀，避免公式注入。

### 6.4 平台账号 `platform.adapter`

用于 Vinted、Poshmark 等平台的账号元数据和受控操作。目标协议必须满足：

- 账号记录只关联 `windowId` 和凭据引用，不存 Cookie 副本或浏览器 Profile 路径。
- 页面操作必须通过宿主授予的窗口会话执行，插件不能自行连接调试端口。
- 每项写操作单独定义输入、结果、超时和幂等性，不能提供任意脚本执行入口。
- 平台限流、验证挑战和账号状态必须原样上报，不把失败包装成成功。

### 6.5 接码 `verification.provider`

目标协议将“申请号码”和“等待验证码”分成两个调用：

- 申请结果返回宿主生成或验证过的任务 ID，不返回服务商令牌。
- 等待操作必须支持超时与取消；取消后到达的验证码不得继续写入当前任务。
- 验证码属于敏感短期数据，默认只在内存中展示，不进入普通日志。
- 插件不得自动向网页填码，除非同时获得浏览器访问授权并由用户触发对应动作。

当前实现为 `studio.sim8`，边界如下（细节见 [SIM8 接码插件](30-sim8-plugin.md)）：

- “申请号码”与“取码”是两个调用，但申请不产生宿主任务 ID：`sim8.buy.create`
  直接返回号码与接码链接，链接本身就是后续取码的凭据。
- 取码是一次读取而不是等待：`sim8.sms.read` 请求接码链接并立刻返回唯一匹配的验证码，
  没有长轮询、取消或“取消后到达的码丢弃”语义；页面按需重试。
- 验证码与原文只回到页面，`lastRead` 写在插件私有记录里，日志不打印响应体。
- 不碰浏览器：`wantsBrowserAccess: false`，插件只把号码与链接交给账号池，填码由用户自己做。
- 声明 `networkDomains: ["api.cc"]` 是请求而不是强制白名单，用户可改接口地址。

### 6.6 图片 `image.provider`

目标协议采用文件句柄或受控二进制流，不传任意本机路径：

- 请求明确尺寸、格式、数量和用途；响应逐项返回结果或分类错误。
- 临时文件由宿主管理生命周期，插件不能扫描工作区或用户图片目录。
- 外部服务域名必须在 manifest 中声明。
- 生成结果不自动发布到平台，发布属于平台适配器的独立操作。

当前实现为 `studio.ai-image`，边界如下（细节见 [AI 生图插件](22-ai-image-plugin.md)）：

- 二进制经分块 RPC 传输（插件侧 192 KiB、页面侧 256 KiB），任何一侧都不把整张图
  塞进单条消息，因此不触碰宿主 1 MiB 行上限；页面拿到的是 `image.file.chunk` 的偏移读取，
  不是本机路径。
- 图片落在插件私有目录的 `images/`，记录写在 `ai-image.json`；宿主不读取也不管理这些文件，
  删除记录时由插件自己清理。
- 模型配置（含 API Key）按明文存于插件私有文档（0600）。回显只给 `hasApiKey` 与末四位提示，
  密钥不进入日志，也不作为响应字段返回。
- 生成是“先落记录、再后台执行”：`image.generate` 立即返回 `running` 记录，
  慢任务不受 120 s 请求超时约束，页面按 2.5 s 轮询记录状态。
- 工作区新增 `image.providers.testImage`，显式传入已保存服务商、准确模型、模式、
  提示词、尺寸和参考图 ID，固定生成一张测试图，返回同类后台记录并标记
  `purpose: 'provider-test'`。测试不请求识图、不改变正式任务的最近选择；
  页面按方法清单启用，不将旧 `/models` 连通性检查当作生图成功。
  新能力尚未发布，详见[生图测试](33-ai-provider-testing.md)。
- 模型配置只包含 `visionModel/imageModel`，至少填写一项。
  `image.providers.list` 返回 `modelConfigVersion: 2` 与最近使用的两组服务商/模型选择；
  新调用必须明确提供模型名称，名称与当前配置不符时拒绝，不能默默替换。
  `image.generate` 必填 `imageModel`；直接改图还需成对提供 `visionProviderId/visionModel`，
  `visionFileId` 指向输入组图中的一张。识图一次返回标题、描述和生图提示词，不再请求文案模型。
  `image.records.recognize` 通过 `providerId/model` 对一张成片识图，不重新生图；
  模型、图片与结果持久化，重试保持原选择。字段及失败语义见模块文档。
- `image.presets` 返回 100 个原创生活化场景及分类，保留旧 ID；自定义约束不静默截断。
- `image.plans.create/get` 使用显式 `providerId/model` 异步识图，返回商品标题、描述、场景与逐张视角方案。
  `image.generate.scenePlan` 提交确认后的编辑稿，记录保留原方案及实际请求快照。
  每个视角独立改图，部分失败不删除成功输出，重试只补未完成视角；
  旧记录仍可读取；缺少显式模型的新调用需更新，主程序按协议版本阻止旧流程。
  完整契约见[智能场景规划](31-ai-scene-planning.md)。
- 跨插件生图通过页面 handoff 传递图片选择与公开 `source` 元数据：
  `pluginId`、`itemId`、`title`、`url`。AI 插件保存来源，重试保留来源，
  `image.records.list` 按来源筛选后分页；旧记录不推断来源。
  Vinted 参考图由监控插件通过它自己的代理下载，再经分块上传交给 AI 插件，
  不传代理凭据，不共享插件目录。提交前先检查来源筛选兼容性，不对旧插件自动删字段重试付费操作。
- 只声明用到的域名，没有通配符；插件不申请浏览器访问权限。
- 生成结果只回到记录里，不自动发布到任何平台。

### 6.7 环境配置 `environment.configurator`

该能力只能提出允许字段的配置补丁，例如语言、时区、窗口尺寸或起始地址：

- 插件不能设置 `binaryPath`、`userDataDir`、许可证、调试端口或进程环境变量。
- 插件不能修改已经固定的指纹种子、内核版本和 Profile 标识。
- 外部 Provider 不接受 Raccoon 数字种子或内置内核选择；
  不支持的字段明确拒绝，不能用全量指纹覆盖来模拟部分编辑。
- 多个插件修改同一字段时，由主程序按确定规则报冲突，不静默采用最后一个值。
- 所有补丁必须在启动前完成；运行中修改仅影响下一次启动。

### 6.8 列表监控 `monitor.collector`

目标协议是“保存监控 → 触发采集 → 查运行记录 → 查商品”四步，不提供任意 URL 抓取入口：

- 监控只能指向插件显式支持的站点与页面形态；不支持的 URL 在写入前拒绝，
  不做“尽力而为”的解析。
- 一次采集对应一条运行记录，记录里必须有状态、起止时间与发现 / 新增 / 更新 / 跳过 / 失败计数；
  失败要写清可读原因，不能把部分成功报成成功。
- 采集是长任务：调用只建记录并立即返回，进度由记录承载，页面轮询记录而不是等调用返回。
- 商品按“站点域名 + 来源商品 ID”去重，一件商品可以关联多个监控；每个关联保留首次与最近发现时间。
  首次商品快照不被后续列表覆盖，点赞数按后续采集更新。
- 定时只在应用运行时生效；进程重启时遗留的 `running` 记录必须被标记为中断，
  不能永远停在采集中。

当前实现为 `studio.vinted-monitor`（细节见 [Vinted 监控插件](23-vinted-monitor-plugin.md)）：
支持的 Vinted 搜索、分类、品牌及衣柜 URL 和筛选参数在插件内校验，不提供任意网页代理。
插件代理通过 `vinted.proxies.*` 独立管理，每个监控可指定代理或继承插件默认；
未配置插件默认时继承应用网络。显式代理覆盖宿主默认路由，失效时阻断，
一次采集固定代理配置快照，商品列表与卖家请求共用它；图片同样从来源监控解析代理。
`vinted.image.open/read/close` 仅接受归档商品或其卖家的允许 CDN 图片，分块交给页面显示或作为生图输入。
归档提供详情、星标、核查、删除排除、卖家监控，以及筛选排序后分页；旧私有文档迁移为
按站点商品归档并保留多监控关联。具体方法、迁移规则和失败行为见模块文档。

### 6.9 平台账号池 `account.pool`

目标协议是“账号是插件的，窗口是主程序的”，两侧只交换不透明标识：

- 账号记录至少包含登录方式、账号、密码；登录方式与账密缺失时写入必须被拒绝，
  其余字段留空是合法状态。
- 密码只进不出：列表可以回读以便编辑，但诊断日志、错误信息与状态上报不得包含密码。
- 导入必须给出逐行结果（新增 / 更新 / 跳过 + 出错行号），不能只报“导入成功”；
  同一登录方式下的同一账号视为同一条记录，重复导入是更新而不是新增。
- 一个窗口最多关联一个账号；同一账号被多个窗口关联是允许的，但写入前必须返回冲突，
  由页面提示后再确认，不能静默覆盖。
- 插件只保存窗口标识，不保存窗口名称：窗口名称属于主程序，插件不得复制一份会过期的副本。
- `windowId` 必须是全局 Raccoon UUID；同一厂商环境 ID 在不同连接下不能合并为一个窗口。
  关联查询使用全部连接的业务窗口集合，不能只用当前浏览器 Tab 的列表清理其他关联。
- API 失败、范围未确认、环境 `missing` 仅影响观察和操作；
  删除或解除关联必须使用明确的业务操作，不借列表缺失自动清空关联。

当前实现为 `studio.vinted-accounts`（细节见 [Vinted 账号池插件](24-vinted-accounts-plugin.md)）。
其 `1.1.0` 增加插件内部的公开衣柜查询与 Bark 推送，沿用 `account.pool`，
不向宿主添加交易订单能力或要求浏览器访问权限。新增 RPC、自动任务、配置迁移与
公开页面证据的边界见[账号订单查询](38-vinted-account-order-watch.md)。

账号池还需要实现宿主专用的 `window.detach` 方法。输入为 `{ windowId: string }`，
返回为 `{ windowId: string, unbound: boolean }`；
类型和校验器从 `@nexus/plugin-sdk/lifecycle` 公开导出。

该方法只解除对应 Raccoon UUID 的窗口关联，保留账号、手机号和代理记录；
重复调用在没有关联时返回 `unbound: false`，不能报错或删除业务资料。
宿主在删除浏览器环境或移出 Raccoon 得到确认后调用它，并核对回传的窗口 ID。
清理失败时保留待完成删除记录，只重试关联清理。
普通 WebView `plugin_call` 拒绝此保留方法；面向用户的解绑仍使用插件自己的明确业务方法。
已安装但停用的账号池仍属于清理范围，宿主不会为清理改动启用状态或补授予权限。

### 6.10 邮箱 `email.provider`

`studio.email` 提供邮箱账号管理、收信、已读未读同步与独立后台收信/OAuth 刷新，
不拥有浏览器访问或账号池生命周期能力。新增收信调度和已读同步属于当前开发版本。
业务凭据只明文存入插件私有文档；普通列表和详情不回传密码或 token。
提供方抽象工厂创建配套的刷新器与邮箱客户端，当前只注册微软 Graph/OAuth IMAP。
新增厂商必须实现真实提供方与凭据校验，不能通过任意 URL 或旧格式猜测收信协议。
账号邮箱关系由账号池持有，桌面通过无凭据目标投影、条件写入和邮箱身份核对组合两项能力，
插件不能读写另一插件的私有存储。Graph 写入权限不足不能关闭已有读信能力。
RPC、分页、代理、轮换持久化与失败恢复约束见[邮箱插件](41-email-plugin.md)。
新增能力及专用页面需要随主程序发布，旧版宿主不能靠单独更新插件增加此能力。

## 7. 宿主协议

首阶段宿主采用“每个已启用插件一个受管 Node.js 子进程”。进程隔离用于故障管理，不作为恶意代码沙箱。
以下为已实现的协议，实现细节与常量见[插件宿主](17-plugin-host.md)。

生命周期为：

```text
发现 → 校验 manifest → 校验兼容性 → 安装（即授予声明的全部能力）→ 启动进程
     → 握手 → 可调用 → 进程退出 → 监督线程按退避重启
```

没有单独的启用、停用或重启步骤：安装是唯一的决策点，之后进程生命周期由宿主负责。
插件只有完成握手后才可调用。目标 RPC 使用逐行 JSON 或等价的有界消息协议，每个请求至少包含：

```ts
interface PluginRequest<T> {
  protocolVersion: 1
  requestId: string
  capability: string
  method: string
  deadlineMs: number
  payload: T
}

interface PluginResponse<T> {
  protocolVersion: 1
  requestId: string
  ok: boolean
  result?: T
  error?: {
    code: string
    message: string
    retryable: boolean
  }
}
```

实现约束：

- `requestId` 在单次宿主进程生命周期内唯一，响应必须关联原请求。
- 消息设置大小上限，超限在解析前拒绝。
- 每个调用有截止时间；超时后结果不得再改变主程序状态。
- 取消使用独立控制消息；插件需返回最终取消状态。
- 标准输出只传协议消息，诊断写标准错误并由宿主脱敏。
- 连续协议错误、崩溃或无法停止时，宿主标记插件失败并回收进程。

已实现的具体取值：

- 握手为插件发 `hello`、宿主回 `handshake`、插件发 `ready`，三者完成后才可调用；
  `hello` 的插件标识、版本与 `apiVersion` 必须与安装记录一致。
- 单行上限 1 MiB，握手超时 15 秒，截止时间上限 120 秒，超时后再等 750 毫秒发 `cancel`。
- 连续 3 次协议错误即回收进程；标准错误只保留最近 4 KiB 并脱敏。
- WebView 的 `plugin_call` 失败保留 `code/message/retryable`，前端经校验后以
  `PluginCallError` 提供给能力适配器；界面按受控错误类别生成提示，不拼接任意上游响应。
- 插件 `ready` 只表示可接受 RPC，不代表内置浏览器已发送 `NEXUS_READY`，
  也不代表外部 Local API 连接已确认账户范围或窗口正在运行。

## 8. 权限、安全与数据边界

| 资源   | 插件可做                   | 插件不可做                                        |
| ------ | -------------------------- | ------------------------------------------------- |
| 网络   | 请求已声明的精确域名       | 通配访问、绕过宿主代理策略                        |
| 密钥   | 按声明槽位请求一次能力调用 | 枚举、导出或记录明文密钥                          |
| 存储   | 访问自己的受限命名空间     | 直接打开业务数据库或其他插件目录                  |
| 浏览器 | 调用宿主提供的受限窗口操作 | 持有进程句柄、Profile 路径或任意 CDP 连接         |
| 日志   | 输出脱敏诊断和关联 ID      | 输出 Cookie、令牌、验证码、代理密码或完整页面内容 |

首阶段受信任插件仍可能拥有 Node.js 进程权限。正式开放第三方插件前，必须另行实现操作系统级隔离、包签名/完整性校验、权限执行和来源审查；不能仅凭 manifest 宣称安全。

## 9. 错误约定

错误码应稳定、可分类，错误消息面向开发者但不得包含秘密。建议公共分类：

- `INVALID_REQUEST`：请求字段或状态不合法，不重试。
- `PERMISSION_DENIED`：未声明或未授权能力，不重试。
- `NOT_CONFIGURED`：缺少插件配置或密钥引用，配置后重试。
- `UNAVAILABLE`：外部服务暂不可用，可按宿主策略重试。
- `RATE_LIMITED`：服务商限流，仅按明确的等待时间重试。
- `TIMEOUT`：超过截止时间，结果作废。
- `CANCELLED`：调用已取消。
- `AUTH_FAILED`：外部服务凭据无效，不自动重试。
- `PROTOCOL_ERROR`：插件违反宿主协议，停止或隔离该插件。

插件不得吞掉外部服务错误后返回空成功，也不得自行无限重试。重试次数、退避和用户反馈由主程序统一决定。

## 10. 版本与兼容性

- `apiVersion` 表示宿主协议主版本；不兼容变更提升该值。
- 插件自身 `version` 遵循 SemVer。
- `minCoreVersion` 高于当前 Raccoon 版本时拒绝安装。
- 新增可选能力或可选字段属于兼容扩展；删除字段、改变语义或收紧已有输入属于不兼容变更。
- 宿主不得猜测未知能力的行为；未知 capability、method 或字段应返回明确错误。
- 更新插件前保存旧包和配置迁移结果，迁移失败时保留原版本，不留下半更新状态。

### 10.1 页面入口与主程序版本

在 `0.2` 唯一桌面前端 `apps/desktop-v2` 中（旧版 `0.1` 的 `apps/desktop/src/features/plugins/plugin-page.tsx` 已退役），侧栏可折叠 `Plugins` 分组由 `plugin_catalog` 动态生成，
不需要把插件 ID 硬编码进侧栏固定菜单。
记录必须已启用且不是 `available`；标签直接使用 manifest 对应的宿主名称，
导航路由按插件 ID 隔离，不依赖名称唯一性。启动中、重试中的插件也保留入口。
安装与卸载成功后立即刷新，后台变化定期同步；目录读取错误不会清空已有菜单。

导航入口和专用操作界面是两层能力：

- 任意通过宿主校验并启用的插件都有通用详情视图，展示状态、版本、能力与方法数量。
- 需要专用列表、Peek 面板、表单或工作流时，在
  `apps/desktop-v2/src/pages/plugins/PluginPage.tsx` 通过 `React.lazy` 登记随应用发布的页面组件（源码位于 `apps/desktop-v2/src/pages/plugins/<plugin>/`，受控 RPC 与领域解析位于 `apps/desktop-v2/src/raccoon/plugins/<plugin>/`），统一使用 `PluginPageLayout` 与 `plugin_call` 调用能力；主程序不从插件包远程加载 React 代码。
- 只上传 `.nexuspkg` 不会把新前端专用页面添加到旧版主程序；
  新增专用页面需要随主程序发布，插件私有数据和插件包仍独立管理（声明式 `@nexus/plugin-sdk/ui` Profile 面板则按第 6 节协议渲染）。
- `window.sync` 插件的通用详情页提供工作台跳转入口，复用已有同步流程。

## 11. 开发与测试要求

插件开发至少覆盖：

- manifest 正常、缺字段、未知字段、版本不兼容和权限未声明。
- 每个能力的成功、无配置、鉴权失败、限流、超时、取消和异常响应。
- 日志脱敏，确保令牌、代理密码、Cookie 和验证码不出现在输出中。
- 重复请求、迟到响应和插件进程崩溃不会重复写入主程序状态。
- 代理失败阻断窗口启动，不能回退直连。
- 环境配置不能改变 Profile、内核版本或已固定指纹种子。
- Windows 与 macOS 分别验证路径、退出、子进程回收和打包资源定位。

仓库内 SDK 检查使用：

```bash
rtk proxy pnpm --filter @nexus/plugin-sdk typecheck
rtk proxy pnpm run test
```

这些是开发检查入口，不是本轮执行记录；根测试脚本会先构建共享包。
宿主侧的安装即启动、能力拒绝、崩溃重启和代理阻断还需独立核对，
见[插件宿主](17-plugin-host.md)第 11 节。
多浏览器回归还应检查连接范围确认、AdsPower 未验证能力关闭、全局窗口关联保留，
以及外部失败不回退直连。本次文档更新未运行构建、Rust、真实厂商或 Windows 测试，
实际结果统一见[质量与验证](09-quality-and-testing.md)。
这些检查均不能证明操作系统级隔离或第三方插件安全。

## 12. 对接验收清单

插件进入工作室使用前必须满足：

- manifest 校验通过，ID、版本、能力和权限与实际行为一致。
- 依赖来源明确并锁定，构建可复现，不包含远程代码加载。
- 所有外部域名均已声明，未使用通配符或动态域名绕过。
- 密钥只存于模块明确声明的私有存储，调用时使用宿主引用或受限临时 IPC，
  不出现在源码、manifest、普通日志和错误中。
- 超时、取消、崩溃、重启和停止行为均有测试。
- 浏览器操作只通过宿主窗口会话，不直接启动 CloakBrowser。
- 插件失败不会破坏窗口 Profile，也不会改变其他插件状态。
- 安装后侧栏出现入口，卸载后入口移除；当前页面被卸载时返回插件中心，
  专用页面尚未随主程序发布时显示通用详情。
- 文档注明所需配置、外部服务、费用、数据发送范围和已知限制。
- macOS 与 Windows 均完成实际验证后，才标记为双平台可用。

## 13. 当前实现与后续边界

宿主已有 RPC、握手、受管 Node 进程、权限检查点和私有存储路径。
代理池、地址生成、共享货源、账号池、接码、图片和监控等插件通过各自公开 RPC 接入；
SDK 中的抽象能力接口不等于每个插件方法都已经标准化。
环境配置及浏览器操作仍必须按宿主和 Provider 的实际能力开放。
插件密码按模块实现保存在私有明文文件中，不能把私有目录称为系统密钥库。

多浏览器改造复用同一宿主，以 Raccoon UUID 保留关联，外部环境仍属于厂商应用。
AdsPower 编辑和插件代理尚不可用；支持声明、源码映射和真实验收必须分别说明。
签名、来源验证和操作系统隔离仍是开放第三方插件前的独立工作，
见[插件宿主](17-plugin-host.md)第 12 节。以上描述实现边界，不构成测试通过记录。

## 14. 窗口迁移与同步

`proxy.provider`、`account.pool` 可以提供宿主内部的 `transfer.export`、
`transfer.import`、`transfer.rollback` 与 `transfer.commit`。
这些方法只由原生窗口迁移服务调用，WebView 的 `plugin_call` 拒绝所有 `transfer.*`。
代理、账号的业务格式仍由插件负责，宿主仅保存和传递不透明附件。
迁移服务只接受内置 CloakBrowser 窗口。任何外部窗口使整批预检失败，
且失败发生在快照、插件附件导出和目录复制前，不读取厂商资料目录。
当前归档仅接受 manifest3，窗口条目包含 v2 记录和能力快照，
旧 manifest、旧记录和运行时输入均不提供兼容读取。

- 导出输入为 `{ windowIds, endpointIds }`；代理额外支持 `includeDefault`，
  只有所选窗口跟随默认代理时才设为真。
- 导入输入为 `{ data, windowIdMap, transactionId }`。`transactionId` 为 UUID，
  同一请求重试应幂等，收据必须落盘。
- 导入结果为 `{ receipt }`；代理还必须返回 `{ endpointIdMap }`，
  对原端点数字标识映射到新端点，不能自动选择本机默认代理。
- 回滚和提交输入均为 `{ receipt }`，重复调用应成功。
  回滚只能撤销该收据创建的资料，覆盖关联时要恢复原有绑定。
- 原生资料回滚完成后先写持久检查点，再重试插件补偿；
  不能因插件暂不可用而在重试时再次覆盖用户已经编辑的窗口。
- 导出允许把所选窗口关联的密码交给原生服务，由服务写入加密容器；
  不导出无关账号、应用激活码、代理检测 API Key 等全局秘密。

新能力 `window.sync` 承担已加密快照的设备直连传输。
主应用通过 `window_sync_offer/receive/status/cancel/import` 调用它，
本机归档使用 `window_transfer_*`，不保留旧 `profile_*` 命令别名，
也不向通用 `plugin_call` 开放；
同步插件不直接读取浏览器目录，也不解释账号与代理字段。
完整格式与恢复约束见[窗口加密迁移](28-window-transfer.md)，
具体插件协议见[窗口同步插件](29-window-sync-plugin.md)。

## desktop-v2 导航图标（2026-11-21）

插件可在 manifest 中声明 `ui.navigation.icon`，与 Profile 表格入口分别授权：

```ts
ui: {
  protocolVersion: 1,
  navigation: {
    icon: { viewBox: '0 0 24 24', paths: ['M3 6h18v12H3z M3 7l9 6 9-6'] },
  },
}
```

`navigation` 与 `profileTable` 都是可选字段，但 `ui` 至少提供其中一个。
没有 `profileTable` 时不能声明非空 `services`；导航图标不授权 Profile 状态读取、面板或跨插件调用。
原有 Profile 表格入口仍需在 capabilities 和 granted 中声明相应业务能力。
路径固定使用 24 × 24 viewBox、1–8 条有界 SVG 路径，仅接受路径字符和 ASCII 空白；
拒绝 HTML、SVG 文本、URL、事件代码、额外颜色与脚本字段。
应用以统一线宽和 `currentColor` 绘制，复用 NavItem 的亮暗主题、焦点和折叠提示。
侧栏与已安装插件列表读取同一份目录元数据；没有图标的包继续使用通用图形。

第一方 11 个插件的图形维护在各自 `nexus.plugin.ts` 内，宿主不维护插件 ID 到图标的硬编码名单。
更新顺序必须为支持新清单结构的宿主、再更新插件包；本轮未构建、安装或发布任何包。
已有同版本发行包不能因源码被修改就宣称支持新字段，正式发行仍须分配实际版本并核对最低核心版本。
