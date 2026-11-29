# AI 生图插件 `studio.ai-image`

## 2026-11-24 创建与编辑弹窗

- 创建任务和测试生图弹窗改为约 1080px 的双栏布局，按“模型与输出、参考图片、
  提示词与场景、图片增强”分组。窄窗口自动单栏，正文仍由同一 Dialog 壳层滚动。
- 相机模板在创建弹窗中只保留启用开关、当前相机摘要和“配置模板”；完整 EXIF
  字段移入独立嵌套弹窗，模板修改仍写回本次表单和同一 localStorage 偏好。
- 参考图片使用带拖放能力的虚线选择区，只接受 JPEG/PNG/WebP。本地图片立即用
  对象 URL 预览；Vinted 来源使用监控插件返回的同一份受控字节生成预览后上传；
  共享货源等远程来源在插件完成受控下载后显示插件文件回显，WebView 不直接抓取
  远程预览。
- 生图与识图模型仍以插件返回的最近接受组合为准；插件未返回组合时，前端使用
  独立 localStorage 记录的上次可用组合补齐。失效组合不会被其他配置静默替换。
- 弹窗底部仅保留提交动作，不再重复主页面已有的“模型配置”入口。

## 2026-11-19 desktop-v2 页面

0.2 页面源码已迁入 `apps/desktop-v2/src/pages/plugins/ai-image/`，领域逻辑和严格
RPC 解析位于 `src/raccoon/plugins/ai-image/`。页面从插件导航 lazy 加载，使用现有
ShardX UI Kit、应用主题和原生 `plugin_call`，不依赖 0.1 页面或其 IPC 适配器。
下文提到 `apps/desktop/src/features/ai-image` 的内容保留为旧页面与业务协议的历史说明。

- 服务商增删改、连通性检查、显式识图/生图模型选择、最近准确组合恢复、等待时间与响应方式均保留。
- 实际测试生图、场景规划、远程上传、成片导出分别按已安装插件的方法声明启用；缺少可选能力不阻止普通任务和历史查询。
- 最多六张参考图，本地上传、失败重试与明确移除、按来源受控传输、智能识图、多视角方案编辑、四档做旧和全部可编辑 EXIF 字段均有入口。Vinted 参考图必须通过调用方提供的监控插件图片通道，不在 WebView 抓取远程 URL，也不回退为直连。
- 100 个场景可按分类与中英文内容搜索，场景原文可展开和复制。超长用户提示词保留在编辑器并报错，不使用 `maxLength` 截断。详情从完整记录读取任务、视角、实际提示词与原始识图方案，不用列表预览代替。
- 历史按完整批次分页和筛选，显示排队、生成、失败、部分完成及成片识图。支持参考图对比、成片识图、按原快照重试、补导出、查看公开来源和整组成片入库。
- 商品入库使用公开 `@nexus/plugin-contracts/products`，核对来源、进程与记录快照；已存在的商品不覆盖。应用级待办使用独立 v2 key，关闭生图页面后继续检查，应用重启后恢复待办；失败保留供手动重试。
- 独立与嵌入式历史共用全宽单行筛选：搜索 Input 填满剩余空间，后接任务状态、批次类型 Select 和刷新按钮。筛选、表格、分页在同一张 ShardX Card 内。场景搜索与分类也保持单行，提示词不变。

插件的 `presets.ts`、`photo-realism.ts`、`automatic-scene.ts` 与 `services/openai.ts`
未修改，提示词文件的迁移前后 SHA-256 核对记录见
[迁移计划](superpowers/plans/2026-11-19-ai-image-desktop-v2.md)。

按用户最新要求，本轮后续未执行插件 build、应用 build、浏览器/截图或图像验证；
仅执行源码单元测试、文本呈现测试、协议/状态检查、lint、格式与无产物类型检查。
真实付费模型、原生 WebView、系统下载文件及 Windows 仍未验收，实际结果见质量记录。

2026-11-14 增加独立“做旧程度”，默认适中，随规划、队列、重试和历史保存。
识图以商品身份和风格约束重建新场景，标题描述使用自然英文卖家口吻。
规则与接口见[场景重建与做旧程度](51-ai-reconstruction-and-photo-aging.md)；
可选 EXIF 模板、统一 JPEG 后置处理和随机图片名见[EXIF 模板](54-ai-image-exif-template.md)；
插件实现仅留在本地，发布方式见[本地开发](50-local-plugin-development.md)。

## 导入商品管理

开发版本的生成记录详情新增“导入商品库”，商品管理页也可选择生图批次导入。
一条记录保存为一件草稿商品，整组图片复制到商品插件，保留英文文案及公开来源。
重复导入返回已有商品，不覆盖手工资料；当前页面保持不变。
后续Ecom Agent 将从商品插件读取资料，生图记录不承担商品主档职责。
此能力需要包含 `product.catalog` 的新主程序及商品插件，尚未发布；
完整规则见[商品管理插件](43-products-plugin.md)。

本文说明本地插件 `plugins/ai-image` 与 `0.2` 桌面前端 `apps/desktop-v2/src/pages/plugins/ai-image/`（及领域适配层 `apps/desktop-v2/src/raccoon/plugins/ai-image/`）的当前实现；旧版 `0.1` 页面目录 `apps/desktop/src/features/ai-image` 已随 `apps/desktop/src` 退役。
宿主边界见[插件对接规范](14-plugin-integration-guide.md)与[插件宿主](17-plugin-host.md)。
当前工作区在已发布的上传格式校验、Vinted 原图本机 JPEG 转换及商品资料预填基础上，
将模型配置收敛为识图、生图两项。当前本地插件清单版本为 `1.6.5`，最低主程序版本 `0.1.38`；
自动场景与入库修改从 `v0.1.38` 开始提供。插件提供批次队列、历史分组检索，
以及服务商、密钥、模型与请求设置的配置迁移；
主程序与插件需配套更新，实际发布结果见[插件商店](25-plugin-market.md)。

`1.3.0` 新增服务商实际生图测试与通道错误诊断。
该入口需要新的主程序页面与包含 `image.providers.testImage` 的插件配套使用，
旧插件只保留连通性检查。详细接口与参考项目核对见[生图测试](33-ai-provider-testing.md)。

`1.4.0` 将生图默认等待时间提高到 15 分钟，支持每服务商设置 1–60 分钟与
自动/流式/普通响应。文生图、改图、测试和多视角共用同一实现；
流式协议和截止时间见[生图请求](35-ai-streaming-and-timeouts.md)。

`1.4.1` 统一英文标题、描述、识图说明与生图提示词，所有生成入口采用自然手机实拍约束。
用户原始商品要求可通过现有识图模型转为英文；纯文生图与手动提示词使用英文。
语言校验、历史兼容和发布方式见[英文文案与手机实拍](36-ai-english-phone-photos.md)。

## 当前能力

插件提供 `image.provider` 的 21 个 `image.*` 业务 RPC 方法，支持 `openai` 与 `openai_compatible`。
生图只走 `/images/generations` 与 `/images/edits`；识图使用 `/chat/completions`。
不支持网站自动化生图、chat 多模态出图或异步轮询型供应商通道。

- 只配置识图、生图两种模型；每个服务商至少填写一种，也可以两种都填。两种模型可使用不同服务商。
- 普通参考图任务识图一次返回商品类型、可见设计、明确磨损、不确定项，以及英文标题和描述；不再由识图模型编写原图场景提示词，也不请求文案模型。
- 未指定预设时按商品类型和任务 ID 选择不同的合理家庭场景；批次多图要求逐张改变摆放与机位。预设与多视角规划保留手动选择，不逐件强制选背景。生成成功后自动将整组图片和英文文案导入商品库草稿，入库失败保留记录供重试。
- 新任务必须显式提交服务商与模型，默认恢复上一次使用的准确组合；首次使用需手动选择。
- 带参考图生成时先识别一张参考图，或复用已完成的场景方案；生成完成后可在详情选择一张成片，明确点击识图。
- API Key **明文**保存于插件私有目录 `ai-image.json`（0600），只回显有无及末四位提示。
- 每次生成是一条记录，按 120 条回收旧记录，活动任务保留；图片在私有目录 `images/`，
  生成完成后自动写入导出副本到系统下载文件夹下的 `Nexus AI/`；多视角逐张导出已成功图片。
- 支持从商品图库选择最多六张参考图，生成记录可保存来源，并从商品页查看来源专属历史。
- 支持智能识图推荐场景、编辑提示词与单图多视角生成，见[智能场景规划](31-ai-scene-planning.md)。
- 生成与手动重试共用队列，最多两个批次并发，超出后按提交顺序等待。
- 主页面及商品专属历史按完整批次分页，可搜索商品、批次、方案、提示词和模型，单图任务仍单独可查。
- 主程序与插件分别发布，页面和插件需配套更新；本地不运行构建或打包。

## 包结构与宿主边界

`nexus.plugin.ts` 是 manifest 来源；`src/domain` 定义预设、输入校验与类型，
`src/services/openai.ts` 负责请求，`src/capabilities/ai-image.ts` 组织流程，
`src/store` 负责私有文档与图片文件，`src/rpc` 提供逐行 JSON RPC。
页面只通过宿主调用插件，不直接持有服务商 API Key 或直连模型接口。

manifest 保持 `apiVersion: 1`、`studio.ai-image`，
`wantsBrowserAccess: false`、`storage: private`、`secrets: []`。
网络域名声明含 OpenAI 及常见兼容网关；这是权限声明，不将它描述为网络执行沙箱。

## 排队与查找批次

每次提交保留一个父记录，其记录 ID 就是批次标识；多视角结果保存在父记录的
`scenePlan.views` 中，普通多图结果保存在同一记录的 `outputs` 中。
不会把每张图片拆成独立历史条目，分页也不会拆开批次。
主页面可按多视角、多图、单图、模型测试筛选，状态区分等待与执行中。
批次摘要显示已完成、失败、执行和等待的视角数；详情保留错误与可导出的成片。
列表结合当前记录和插件活动计数跟踪任务：活动筛选暂无结果时，
后续开始执行的排队任务仍会自动出现；全部结束后停止轮询。

`image.records.list` 在原有 `page/size/status/sourcePluginId/sourceItemId` 之上支持：

| 字段       | 范围                                     | 行为                                                |
| ---------- | ---------------------------------------- | --------------------------------------------------- |
| `query`    | 最多 200 字符                            | 按批次 ID、方案 ID、商品标题/标识、提示词或模型搜索 |
| `kind`     | `batch / scene / single / provider-test` | 分别表示普通多图、多视角、单图和模型测试            |
| `activity` | `queued / active`                        | 仅匹配等待或正在执行的记录                          |

插件先按完整记录检索，再分页。响应的 `historyFilters` 回显实际应用的筛选；
页面不能把旧插件忽略筛选得到的列表当成准确搜索结果。
商品页历史继续限制来源插件与商品 ID，在该来源内检索批次。
查询和查看历史不调用模型。

队列只控制生图批次并发；批次内部的多个视角仍串行执行。已排队的记录也受删除、
重复重试和文件回收保护。重启后等待与执行中的请求不会自动重新发送；
插件将中断状态持久化为失败、保留已有成片，用户可明确重试未完成部分。
队列不保证进程退出后继续执行，也不改变下载目录和原模型快照。

## 商品来源、图库选图与历史

在 `0.2` 前端中，来源与跨页 handoff 类型定义于 `apps/desktop-v2/src/raccoon/plugins/ai-image/source.ts`（以及 `source-history.ts`、`types.ts`；旧版 `0.1` 的 `apps/desktop/src/lib/page-handoff.ts` 已退役）：

```ts
interface GenerationSource {
  pluginId: string
  itemId: string
  title: string
  url: string
}

interface AiImageHandoff {
  images: string[]
  title: string
  source?: GenerationSource
  initialPrompt?: string
}
```

`images` 仅包含用户在图库选择的 URL，按选择顺序传入；不重新抓取整组图库。
`initialPrompt` 是可编辑的商品标题/描述，省略时为空，不自动添加方向性指令。
Vinted 入口会将标题、品牌、尺寸、成色以及已归档的文字描述带入此草稿，
不附带卖家资料、代理或原始详情对象；超长内容仍由生成表单提示用户自行精简。
handoff 只打开现有 `GenerateDialog` 并传输参考图，不自动生成、识图或调用付费模型。
主程序 `0.1.19` 起，handoff 可指定 `presentation: 'dialog'` 在来源页打开弹窗；
Vinted 商品使用该模式，提交与关闭后继续停留在商品表格。未指定时仍进入 AI 页面。
原页模式复用模型配置、识图、选图与提交逻辑，不拉取或轮询全局生成历史；
任务仍保存商品来源，并可在商品的生图历史中查看。
手动提交时仍使用原有预设、提示词与模型选择流程。
没有可用服务商时，“去配置”在原生成弹窗上覆盖打开 `ProvidersSheet`，不消费 handoff
或卸载 `GenerateDialog`。提示词草稿、来源、选图与已上传文件保留，进行中的传输继续；
保存配置后关闭侧栏即可回到原任务，只有关闭生成弹窗或成功提交才结束 handoff。

`image.generate` 新增可选 `source`，以相同结构保存到 `GenerationRecord.source`。
`pluginId/itemId` 各为 1–128 字符，`title` 为 1–500 字符，`url` 最多 2048 字符；
字段去除首尾空白，URL 必须为无内嵌账号密码的完整 HTTP(S) 链接，不接受额外字段。
调用方仅传公开商品信息，不能放入凭据或令牌。Vinted 的 `itemId` 使用监控插件的
完整内部标识 `domain:externalId`，不能只传数字或用标题关联。
来源元数据不会拼接到提示词，也不会发送给生图或识图模型。
初始失败、记录读取、进程重启、生成重试均保留来源；旧记录缺少来源时仍无来源，
不根据标题、图片或 URL 猜测关联。列表和详情显示来源标题与商品链接。
“查看来源商品”在桌面端通过 `external_url_open` 打开系统默认浏览器，
与 Vinted 商品/卖家外链共用适配器；打开失败显示提示，不导航当前 WebView。

`image.records.list` 保留 `page/size/status`，新增一对可选字段：

```ts
{
  page: 0,
  size: 10,
  sourcePluginId: 'studio.vinted-monitor',
  sourceItemId: 'vinted.fr:123',
}
```

两字段必须同时提供，否则拒绝请求；不需要传完整 `source`、标题或链接。
先按两个标识及可选状态筛选，再按创建时间倒序分页，`total` 为筛选后的总数。
提供来源筛选时，响应额外返回
`sourceFilter: { sourcePluginId, sourceItemId }`，用于确认已实际应用筛选。
分页与来源筛选字段保持兼容。列表返回 `GenerationSummary`，仅携带页面需要的
预览与状态；完整识图观察、方案和各视角实际提示词通过 `image.records.get` 读取。
预览长度限制只作用于列表响应，不裁剪持久化记录，不改变实际发送给模型的内容。
列表提示词预览最多 500 个转义后 JSON UTF-8 字节，来源标题预览最多 120 字节，
按完整 Unicode 字符截取；来源标识和 URL 不截断。输出图片只包含 `id/mime`，
智能视角只包含 `status/outputFileId`，成片识图只包含状态。
输入图片、文案、错误明细、模型观察和完整方案在详情读取，不能将列表摘要作为重试输入。
页面检测旧插件拒绝字段、缺少筛选确认或返回其他来源记录时，明确提示更新 AI 生图插件，
不将其显示为“没有历史”。带来源的生成在提交前进行一次只读来源列表兼容检查；
不兼容时阻止提交，不能删除来源后再次请求。若提交响应意外丢失来源，则提示任务已提交、
先检查记录、不要重复生成，不假报关联成功。

在 `0.2` 前端中，来源关联历史与详情复用 `apps/desktop-v2/src/pages/plugins/ai-image/`（`GenerateDialog.tsx`、`RecordDetail.tsx`、`HistoryFilters.tsx`）与 `apps/desktop-v2/src/raccoon/plugins/ai-image/source-history.ts`（以下 `@/features/ai-image/source-image-history-dialog` 示例保留为已退役 `0.1` 历史接口记录）：

```tsx
// 0.1 已退役历史调用形式（0.2 已迁入 apps/desktop-v2/src/pages/plugins/ai-image/）
import { SourceImageHistoryDialog } from '@/features/ai-image/source-image-history-dialog'
import type { GenerationSource } from '@/lib/page-handoff'

// props: { source: GenerationSource; onClose: () => void }
;<SourceImageHistoryDialog source={source} onClose={closeHistory} />
```

历史视图检查实际宿主目录，区分非桌面、未安装、已禁用、启动/重试中与运行状态；
仅读取已安装、已启用且运行中的 AI 插件。提供分页、空状态、读取错误与重试，
可见记录的生成或成片识图正在执行时轮询，完成后停止记录轮询。
选择记录复用 `RecordDetail` 并载入当前模型提供方。切换来源或分页时丢弃旧请求回调，
删除最后一页记录后回到有效页码。

当 `source.pluginId === 'studio.vinted-monitor'` 时，参考图必须通过监控插件前端适配层 `apps/desktop-v2/src/raccoon/plugins/vinted-monitor/image-transfer.ts`（及 `api.ts`；`0.1` 历史路径为 `@/features/vinted-monitor/api`）下载，
下载后的字节在本机通过 `apps/desktop-v2/src/raccoon/plugins/ai-image/prepare-reference.ts`（及 `reference-transfer.ts`）解码并转为 JPEG，
再由 `uploadImage` 分块写入 AI 插件私有 `images/` 目录。
WebP、PNG、JPEG 统一为真实 JPEG 字节与 `.jpg` 文件，最长边不超过 1536 像素，
保持宽高比，不放大小图；透明区域合成白底，并应用原图方向。
编码为空、输出类型不符或超过 8 MiB 时明确失败，不能仅修改 MIME 或扩展名伪装格式。
Vinted 参考图继续使用监控插件的采集代理；
AI 网关仍沿用 AI/应用网络策略，不改全局代理。两个插件后端互不调用，
仅前端经 IPC 协调；WebView 不 fetch 远程 URL，也不直接用远程 URL 预览。
其他来源保留 AI 插件原有远程下载流程，本地文件仍按既有规则预处理。

传输失败的选择留在列表中并阻止生成，可按原选择重试或明确移除；
失败不自动回退为 AI 插件直连下载，也不悄悄少传一张。最多六张；
超量 handoff 会保留全部选择并阻止提交，第七张及之后先不传输，
需明确移除多余选择后再重试剩余未传图片。稳定选择 key 在重试时不变，
移除、卸载或新 handoff 会取消旧传输并忽略迟到结果。
下载或本地编码完成后再次检查取消状态，已取消的选择不会继续上传；
转码期间无论成功、失败或取消，均释放已解码位图及 canvas 像素缓冲。

## 模型配置与兼容性

| 字段          | 用途                                                             |
| ------------- | ---------------------------------------------------------------- |
| `visionModel` | 理解图片并返回商品标题、描述和生图提示词；不从其他旧模型字段推断 |
| `imageModel`  | 生图或改图；发起生成时必须明确指定                               |

`image.providers.save` 使用 `id/name/kind/baseUrl/apiKey/imageModel/visionModel`，
并支持 `imageTimeoutSeconds` 与 `imageResponseMode`；默认值、迁移与门禁见
[生图请求](35-ai-streaming-and-timeouts.md)。
两项模型至少一项非空；新表单默认都留空，示例仅作 placeholder。
编辑时省略 `apiKey` 保留原 Key；省略 `visionModel` 保留原识图配置，显式空字符串清空。
保存失败保留表单输入；保存已成功但列表刷新失败时，表单保留返回的 ID 并清空 Key 输入，
明确显示刷新失败，下次保存更新同一服务商，避免重复创建。
连通性测试仍只调用 `/models`，不证明具体模型支持相应协议。

`image.providers.list` 返回：

```ts
{
  items: ProviderView[]
  storageDurable: boolean
  modelConfigVersion: 2
  transportSettingsVersion: 1
  selections: {
    image: { providerId: string; model: string } | null
    vision: { providerId: string; model: string } | null
  }
}
```

选择随接受的生图、场景规划或成片识图操作一起写入私有文档，重启后恢复。
前端选择值同时包含服务商 ID 与模型名称，不以列表第一项作为回退。
服务商被删除、Key 缺失或模型名称改变时，标记旧选择失效并要求重新选择。
服务商只改名称不会使选择失效。新任务在调用上游前检查模型与当前配置一致；
历史重试仍使用原模型快照，不自动改为当前配置的模型。
配置读取按请求顺序保护，旧响应不能覆盖最新选择。关闭规划或成片详情弹窗只停止页面跟随，
已接受任务保存的模型选择仍会刷新到父页面，不因关闭弹窗而丢失。

旧文档和历史记录继续读取，旧 `textModel/supportsVision/copySupportsVision/copyError`
只用于历史兼容，不用于任何新模型请求。旧文案专用配置不会自动变成识图配置，
需要用户明确补填识图或生图模型后保存。旧文档的两种选择默认均为空。
主程序读取不到 `modelConfigVersion: 2` 时提示更新插件，阻止新模型配置和新任务，
历史记录仍可查看，不能静默退回三模型流程。

## 100 个原创场景

`src/domain/presets.ts` 固定提供 **100 个不同场景、10 类各 10 个**。
全部为本项目原创英文指令，未复制市场照片或第三方提示词，不声称来自实地摄影调查。
每项含稳定 `id`、中文短 `label`、中文 `category/hint` 与详细英文 `prompt`。
每个场景明确普通欧洲或美国住家环境、承托面、视角和日常光线。

| 分类     | 数量 | 内容举例                         |
| -------- | ---- | -------------------------------- |
| 素色家居 | 10   | 白墙小桌、灰墙边柜、软木垫桌     |
| 客厅角落 | 10   | 布艺沙发、茶几地毯、书柜下层     |
| 卧室织物 | 10   | 棉被床铺、床头小柜、短绒地毯     |
| 书桌餐桌 | 10   | 木质书桌、圆桌一角、折叶小桌     |
| 厨房日常 | 10   | 厨房台面、瓷砖台角、厨房推车     |
| 玄关收纳 | 10   | 家用储物架、玄关鞋凳、壁橱搁板   |
| 庭院阳台 | 10   | 阴天院桌、公寓阳台、门廊木凳     |
| 衣物鞋包 | 10   | 门上衣架、地板平铺、包袋玄台     |
| 手持细节 | 10   | 单手托物、标签近拍、磨损近拍     |
| 家务兴趣 | 10   | 车库工作台、兴趣室桌、闲置打包桌 |

原有 10 个 ID 全部保留。旧记录中的名称、提示词快照不会被改写：

| 旧 ID              | 当前标签   |
| ------------------ | ---------- |
| `white-studio`     | 白墙小桌   |
| `grey-studio`      | 灰墙边柜   |
| `home-sofa`        | 布艺沙发   |
| `bedroom-bed`      | 棉被床铺   |
| `wood-desk`        | 木质书桌   |
| `kitchen-counter`  | 厨房台面   |
| `wall-hang`        | 客厅挂墙   |
| `store-shelf`      | 家用储物架 |
| `outdoor-daylight` | 阴天院桌   |
| `hand-hold`        | 单手托物   |

保留带 `studio` 的旧 ID 是为了兼容历史，其当前内容已经是日常家居场景。
场景不要求奢华棚拍、广告布景、戏剧光或美化滤镜。
共用指令要求保留商品真实形状、材质、颜色、文字、标识、污渍、划痕、破损、褶皱、
缺件与修补；不修复、不磨皮、不补猜不可见细节，不虚构品牌或配件。
手持、挂置等有明确适用条件，不要求把不适用的商品强行缩小或新增挂点。
这些是模型指令，不能保证上游生成一定忠实，成片仍需用户检查。

页面提供“搜索场景”“场景分类”“场景预设”与英文场景展开查看。
搜索覆盖中文名、说明、分类、ID 和英文提示词，多个关键词取交集；
分类和搜索不会清空已选场景。“自由提示词”始终可选。

## 提示词与约束

有预设时，组合为“商品真实状态保留约束 + 英文场景 + Additional requirements + 用户原文”。
不再截断为 6000 字符。用户文本最多 **12000 字符**，输入框允许保留超长粘贴内容，
显示字数与错误并阻止提交；RPC 也明确拒绝超长输入，不截取前半段。

无预设时，仍加入手机实拍与商品保真规则，不添加特定预设；
用户文本包括首尾空格与换行保存在识图前记录，纯文字生成的空白提示词仍拒绝。
带参考图且选定识图模型时，可以不填写附加要求，由结构化商品事实和本地摆放规则生成提示词。
未知预设明确拒绝，不静默退化为自由提示词。
生成前识图提取商品事实及英文用户约束，原图仅用于商品身份与可见状态；
最终生图提示词不拼回原语言文本或卖家文案；
纯文字生成、测试及手动编辑直接要求英文。上游模型的提示词上限仍由上游决定，拒绝时显示错误。

## 生成前单张识图

`image.generate` 新任务必须显式指定生图模型。直接改图还需指定识图服务商与模型：

```ts
{
  providerId: string
  imageModel: string
  mode: 'generate' | 'edit'
  presetId: string | null
  prompt: string
  size: '1024x1024' | '1024x1536' | '1536x1024' | 'auto'
  count: number // 1-4
  inputFileIds: string[] // 0-6；改图至少 1 张
  source?: GenerationSource // 仅元数据，不作为模型指令
  visionProviderId?: string | null
  visionModel?: string | null
  visionFileId?: string | null
}
```

- 纯文字生成只需要明确的 `providerId/imageModel`，不请求识图或文案。
- 直接改图需要 `visionProviderId/visionModel`；两者成对提供，模型名称必须与服务商配置一致。
- 使用已完成的 `scenePlan` 时复用方案的识图结果，不重复请求识图。
- `visionFileId` 缺失或为 null 时取第一张输入；指定时必须属于本次 `inputFileIds`。
- 只指定图片而没有识图服务商、无图片、重复文件 ID、图片不属于本次输入均明确拒绝。
- 页面按稳定上传 key 解析具体文件，不按可能变化的数组下标猜测。
  上传失败不能偷偷跳过；需用户重新选择或明确移除。
- 没有图片时提示“请添加一张参考图片用于识图。”；指定图片被移除则提示重新选择。

直接改图顺序为 `queued -> vision -> image -> done`；纯文字生成跳过 `vision`。
识图请求只发送一张指定源图，返回 `title/description/product/visibleDesign/confirmedWear/uncertainties/translatedRequirements`。
标题与描述直接保存到生成记录；可见事实、本地自动摆放或所选预设、用户英文约束及商品保真规则组成生图提示词。
改图仍发送全部已选参考图。场景方案生成直接复用方案中的标题与描述。
所有新任务都没有 `copy` 阶段，也不请求第三个模型。

识图 HTTP 错误、超时、无效 JSON、缺少必要商品事实/文案或超过长度限制均让任务失败并阻止生图。
缺失参考图也会失败，不能丢图继续或把改图退化为文生图。

## 详情内单张成片识图

用户先看到已生成的组图，点击缩略图“选择成片 1/2/…”选择目标，默认第一张。
在“成片识图服务商 / 模型”选择配置，点击“识别当前成片”才发出请求。
使用最近一次识图选择；只有当前成片被发送，返回标题、描述与建议提示词，
单独保存在 `outputVision` 中，不改写原生成记录的标题与描述。
远程参考图上传时用占位，成功后由 `RecordImage` 通过插件文件 API 显示；
本地 blob 可以即时预览，WebView 不直接加载远程预览 URL。

新增方法 `image.records.recognize`，与现有生成方法一样立即返回 `{ record }`：

```ts
// 新识图：省略或 null fileId 取第一张成片
{ id: string, providerId: string, model: string, fileId?: string | null }
// 原选择重试：不允许同时覆盖 providerId/model/fileId
{ id: string, retry: true }
```

指定图片必须属于该记录的 `outputs` 且文件可读。其他记录图片、参考图、缺失成片
或未配置识图模型均拒绝，不退回第一张。失败在结果区显示，提供
“重试成片识图（原模型与原图片）”。新识图可以显式换图或换服务商；重试固定原选择。

成片识图用独立 `outputVision.status`，原记录的 `status` 保持生成结果；
页面按 `image.records.get` 轮询两种任务状态。进行中的同记录任务阻止删除和重试。

## 新增记录字段与重试

旧记录缺失这些字段仍可读取；`schemaVersion` 仍为 1：

```ts
basePrompt?: string // 识图前的预设与用户约束，重试避免重复附加观察
userRequirements?: string // 用户原始附加要求，仅发给识图模型翻译；旧记录回退 basePrompt
source?: GenerationSource // 缺失保持无来源，重试与读取时保留
vision?: {
  providerId: string
  providerName: string
  providerKind: 'openai' | 'openai_compatible'
  model: string
  inputFileId: string
  title?: string | null // 新识图一定有此字段；旧记录可能缺失
  description: string | null
  prompt?: string | null // 历史识图提示词；新普通识图不再生成此字段
  product?: string // 新普通识图的商品类型
  visibleDesign?: string
  confirmedWear?: string
  uncertainties?: string
  translatedRequirements?: string
} | null
outputVision?: {
  providerId: string
  providerName: string
  providerKind: 'openai' | 'openai_compatible'
  model: string
  outputFileId: string
  status: 'running' | 'success' | 'failed'
  title?: string | null // 新识图一定有此字段；旧记录可能缺失
  description: string | null
  prompt?: string | null // 历史识图提示词；新成片识图不再生成此字段
  error: string | null
} | null
```

`prompt` 记录实际生图提示词，`basePrompt` 保存识图前版本；旧记录无后者时使用原 `prompt`。
`vision` 保存源图识图快照，`outputVision` 保存最近一次成片识图的模型、图片、结果或错误。
文件 ID 与输入/输出的归属关系在私有文档读取时校验，损坏时拒绝而非猜测替代。

生成重试使用已记录的生图、识图模型和图片；成片识图重试使用已记录的模型与成片。
修改提供方配置不会把已有重试换成新模型；端点和 Key 仍取该提供方当前配置，
便于修正凭据。提供方删除、Key 缺失或文件丢失会明确失败。
旧记录不会因新增了 `visionModel` 而自动启用识图。

## RPC 方法

| 方法                        | 作用                                             |
| --------------------------- | ------------------------------------------------ |
| `image.providers.list`      | 提供方列表，不回传明文 Key                       |
| `image.providers.save`      | 保存配置；省略 Key/visionModel 保留原值          |
| `image.providers.remove`    | 删除配置，保留生成记录                           |
| `image.providers.test`      | GET /models 连通性检查                           |
| `image.providers.testImage` | 实际生成一张测试图，返回可轮询的生成记录         |
| `image.presets`             | 返回 100 个场景，含 category                     |
| `image.upload.begin`        | 开始分块上传                                     |
| `image.upload.chunk`        | 追加图片分块                                     |
| `image.upload.finish`       | 校验总大小并写入图片                             |
| `image.upload.abort`        | 放弃上传会话                                     |
| `image.upload.remote`       | 插件下载远程图片，按实际字节校验格式             |
| `image.file.chunk`          | 页面分块读取插件图片                             |
| `image.plans.create`        | 后台识图并规划场景与多视角提示词                 |
| `image.plans.get`           | 读取规划进度、结果或错误                         |
| `image.records.list`        | 按状态与来源筛选，返回倒序分页摘要               |
| `image.records.get`         | 读取记录，含两类识图状态                         |
| `image.records.remove`      | 删除记录及其图片文件                             |
| `image.records.retry`       | 重试生成，沿用模型与选图快照                     |
| `image.records.recognize`   | 识别单张成片，或按原选择重试                     |
| `image.records.export`      | 补导出到下载文件夹的 Raccoon AI 子目录并返回路径 |
| `image.generate`            | 创建记录并后台执行                               |

同时最多 6 个上传会话；单图最多 8 MiB，仅接受 PNG/JPEG/WebP。
分块上传完成时检查文件签名与声明 MIME 一致后才落盘；格式不符时丢弃上传会话，
不会把 WebP 直接保存成 JPEG 文件。此检查识别格式，不代替完整的图片解码验证。
本地上传及 Vinted 选图预处理会缩放到最长边 1536 像素，原图细节可能因此减少；
其他来源的远程下载保持原字节。监控图库可展示 GIF，但 AI 参考图
仅接受 PNG/JPEG/WebP；GIF 转运明确失败，不能自动转码或忽略该选择。

## 上游请求与外部数据

- 生图：JSON `POST /images/generations`，传 `model/prompt/n` 与可选 `size`。
- 改图：multipart `POST /images/edits`，参考图字段 `image[]`，其余参数同生图。
- 独立识图：`POST /chat/completions`，明确的识图 `model`，一条文字指令加
  **恰好一个** base64 `image_url`。普通识图返回上述结构化商品事实与英文卖家文案；
  标题、商品类型最多 500 字符，描述最多 6000 字符，事实字段最多 2000 字符；错误不截断后当作成功。
- 智能规划：相同 chat 路径，只读取所选的一张参考图，返回经过校验的商品观察、
  预设 ID 和逐张视角提示词；生成使用单独的 `n=1` 改图请求，详见智能场景规划文档。
- 超时：生图默认 15 分钟，可按服务商设置 1–60 分钟；识图 5 分钟，
  连通性/参考图远程下载各 20 秒。单次生成与结果下载共用截止时间。
- 生图支持标准 Images SSE，仍接受返回普通 JSON 的兼容网关；
  只有最终完整图片才保存，不因流式失败自动重发请求。
- 保留既有尺寸映射与错误分类，供应商不支持模型/格式时显示真实错误。
- `/models` 成功不表示生图或改图通道可用；需分别实际测试对应模式。
  无可用通道错误提示检查当前 Key 分组、模型名称与服务商通道状态，保留 HTTP 状态和请求标识；
  不自动改名、换模型、切换接口或重试付费请求。

生图服务商收到提示词和改图参考图；独立识图服务商只收到所选的一张源图或成片。
生成前识图的观察结果还会发送给生图服务商。详情成片识图的结构化结果仅保存与显示。
所有请求可能产生供应商费用；用户明确触发，失败不自动重试。
不发送本机路径、窗口资料、代理配置或收藏内容。图片本身可能含背景信息。

## 存储与限制

私有文档用 `z.looseObject` 校验，保留未知字段，写入使用临时文件加 rename。
写入失败不报告已保存；损坏文档拒绝读写，不清空重建。
宿主未提供目录时使用内存，页面标记“仅本次运行”。导出重复文件名不会覆盖。

### 1.4.3 下载文件夹与导出恢复

`1.4.2` 自动导出到了插件私有 `exports/`，不符合用户从设备下载文件夹取图的需求。
现在普通生成、改图、生图测试和多视角生成会在保存成片后自动导出；
多视角中部分失败时，成功图片仍会导出。目标为系统“下载”文件夹中的 `Nexus AI/`：
macOS 通常为 `~/Downloads/Nexus AI/`，Windows 使用系统登记的 Downloads 路径，
支持用户把下载文件夹移动到其他磁盘或网络目录。系统查询不可用时使用用户主目录下的
`Downloads/Nexus AI/`；写入失败不会悄悄转存插件私有目录。
目录查询在第一次导出时执行并限制三秒，不阻塞插件启动握手。

导出使用文件 ID 命名并通过独占创建防止并发覆盖。再次导出相同成片时校验字节，
复用相同副本；文件丢失则补写，同名文件内容不同则另加后缀，不覆盖已有内容。
`exportedPaths` 与 `exportError` 保存在生成记录，旧记录无需迁移。
导出失败不会删除成片、把已生成图片改成失败，或再次调用模型；详情中显示补导出提示。
点击“导出图片”可处理旧记录或重试导出；只有导出全部成功才返回成功路径。
旧记录中的私有导出路径不会被当成下载文件夹的副本，补导出会重新写入新位置，
同时保留原文件。旧主程序仍使用现有详情和导出按钮，本次只更新插件。
旧版主程序可能仍显示“插件私有目录”的说明文字，返回的完整路径才是实际导出位置；
该说明的前端源码已改为中性文案，随后续主程序版本发布。

- 上游需支持相应图像/多模态协议；不保证任意兼容网关或任意模型可用。
- 识图可能误读文字或瑕疵，不能作为成色、真伪或工作状态的保证。
- 成片识图只保存最近一次结果；新识图替换旧识图结果，不建立完整识图历史。
- 进程重启不会自动重发请求。记录列表（含来源筛选）与详情共用读取恢复逻辑，将没有
  活动任务的中断成片识图持久化为失败，允许按原模型与原图片手动重试。
  写入队列内重新检查当前识图状态与活动任务集合，保护真正执行中的生图/识图和已完成结果；
  来源、成片、原生成结果与模型/选图快照保留。恢复失败会报告读取错误，后续读取可重试，
  不伪报已恢复；已恢复的记录不重复写入。历史列表无需先打开详情才能停止中断识图的轮询。
  原生图任务没有自动续跑。没有全局任务并发上限；每条记录独立执行。
- 超过 120 条会淘汰未执行中的旧记录，并清理没有其他记录、方案或正在接入的任务引用的图片；
  活动任务不会被淘汰，导出副本不受影响。
- 导出到系统下载文件夹的 `Nexus AI/`，详情可复制完整路径；没有额外弹出保存对话框。

## 验证边界

本次只运行无构建检查：定向 Vitest、ESLint、Prettier 与 `tsc --noEmit`，
以及真实 React 页面和实际插件服务配合受控上游响应的浏览器验证。
覆盖两种模型的配置、显式选择、重启恢复、模型变更失效、结构化识图、
识图到生图的请求顺序、场景方案复用、旧数据和原模型重试。
实际命令与结果以[质量与验证](09-quality-and-testing.md)为准。
没有调用真实付费模型，也未运行本地构建、打包、Rust、Windows 或签名验证。

## 设置配置迁移

新增通用 `configuration.export / configuration.validate / configuration.import` 三个 RPC，
通过插件原有能力调用，统一接入「应用设置 → 配置迁移」。
迁移服务商、实际 Key、识图/生图模型、响应方式、超时和最近选择；
生成记录、场景任务、图片文件和本机路径保持独立。
文件、校验和失败写入规则见[配置导入导出](37-configuration-transfer.md)。
