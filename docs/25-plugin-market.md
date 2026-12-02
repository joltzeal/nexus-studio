# 插件商店与在线更新

开发插件、运营市场或部署授权服务时，使用[插件与插件仓库规范](55-plugin-and-marketplace-standard.md)。
desktop-v2 从 0.2.10 起只读取签名 v2 仓库。在插件中心填入 HTTPS 商店根地址或签名目录的
完整地址。官方仓库使用 `catalog-v2.json`。原先指向未签名目录的设置需改为 v2 地址，
从未签名仓库安装的插件需要在商店确认替换后才能运行，旧来源的私有数据保留。
`catalogs.json` 是 Ecom Agent 使用的 [Vinted 商品分类源数据](48-vinted-catalog-data.md)。

## 市场授权与替换

支持通过 HTTPS 分发的 `schemaVersion: 2` 签名目录。宿主读取 `signed.payload`
中的市场 ID、目录 URL、授权服务及每个插件的授权要求。`payload`、`publicKey` 和
`signature` 均使用标准 Base64。目录使用 Ed25519 签名，签名覆盖原始 payload
字节及其中的包 SHA-256。宿主从用户配置的 HTTPS 地址首次读取时记录签名身份，
之后拒绝该地址的签名身份变更和降级为无签名目录。

运营方使用 `market:catalog` 生成本地 `package-index.json`，再使用 `scripts/sign-market.mjs`
生成签名 v2 目录。市场配置的 `licensing.publicKey` 填入
签发租约的 Ed25519 原始 32 字节公钥的标准 Base64，目录签名私钥另行保管。

```json
{
  "id": "example-market",
  "catalogUrl": "https://market.example.com/catalog-v2.json",
  "licensedPluginIds": ["example.plugin"],
  "licensing": {
    "issuerId": "example-issuer",
    "protocolVersion": 1,
    "baseUrl": "https://license.example.com",
    "keyId": "issuer-2026-01",
    "publicKey": "<Base64>"
  }
}
```

免费市场填写空 `licensedPluginIds` 并省略 `licensing`。
宿主清单中的 13 个第一方保留 ID 仅由官方目录发布，避免第三方包取得按这些 ID
绑定的主程序能力。其他插件 ID 可在不同市场重复发布，安装时由用户选择唯一来源。

切换商店仅改变当前目录。安装记录保存实际来源、授权发行方和服务地址。
当前市场有同 ID 的其他来源插件时，用户确认后才替换。批量更新跳过这类条目。
宿主先验证新包和授权，再切换唯一安装记录。不同市场使用独立的设备密钥、租约和
插件私有数据目录。替换时停止旧进程，保留旧来源的私有数据。
没有记录来源的既有安装首次从商店覆盖时也需要确认。

## VInted helper 插件 `1.3.1` 发布与构建期密钥收敛（2026-12-02）

`studio.address-generator`（VInted helper）升级至 `1.3.1`（最低主程序仍为 `0.1.43`）：补齐打包阶段 `rolldown` `transform.define` 构建期 Google Maps API Key 注入（`__RACCOON_BUILD_GOOGLE_MAPS_API_KEY__`，支持 `VITE_GOOGLE_MAPS_API_KEY` / `GOOGLE_MAPS_API_KEY` / `~/.config/raccoon/vinted-helper/GOOGLE_MAPS_API_KEY` 并自动规范化引号与前缀），`address.config.get` 在未单独保存私有覆盖 Key 时回退构建注入 Key，`scripts/verify-package.mjs` 同步新增真实 `address.config.get` 握手后校验；主程序前端同步支持构建期解析注入与 `address.config.get` 运行时读取兜底。同时将包盐值（`RACCOON_MARKET_SALT`）、共享货源协议密钥（`RACCOON_SHARED_SUPPLY_PROTOCOL_KEY`）、门禁/目录地址与前端统计标识（`VITE_GA_MEASUREMENT_ID`）收敛为环境变量覆盖模式。新包 `plugins/studio.address-generator/1.3.1.nexuspkg`（6,177,499 字节，SHA-256 `58c756eb124ca3e484dc96789c80340634fe3353d4d74a5cc08cb061e6ef81e3`）与完整 13 项签名目录 `catalog-v2.json`（21,276 字节，R2 与公开 HTTPS `https://market.ca-cqt.cfd/catalog-v2.json` 回读 SHA-256 一致为 `aa19f9a035ed440c65ba141cb50342cf1b3cdf20ff7a183a2221af7214212f41`）已发布至 `nexus-studio-market`。

## 代理池插件 `1.3.2` 发布（2026-12-02）

`studio.proxy-pool` 升级至 `1.3.2`（最低主程序仍为 `0.1.35`）：`socks5` 与 `socks5h` 默认统一通过远端代理解析目标域名（`ATYP = 0x03`，对齐主程序 `geo.rs` 与 Chromium），修复双栈网络下本机解析 `api64.ipify.org` 返回 IPv6 导致检测报错的问题；补齐 SOCKS5 IPv6 目标地址编码（`ATYP = 0x04`）、按 `Content-Length` / `chunked` 即时收敛响应读取及 `my.ippure.com` 备用出口探测。新包 `plugins/studio.proxy-pool/1.3.2.nexuspkg`（298,647 字节，SHA-256 `12dde53d2139b3029267c96295103d1974bc6e8c4ba878d146be1f658e59b45a`）与完整 13 项签名目录 `catalog-v2.json`（21,164 字节，R2 与公开 HTTPS `https://market.ca-cqt.cfd/catalog-v2.json` 回读 SHA-256 一致为 `6c6715eb63d5b5181e40068f8cd59cce4f350eb257e10312cda6886736f06c32`）已发布至 `nexus-studio-market`，其余 12 个插件条目与全部历史版本对象保持原字节不变。

## 官方 R2 市场迁移与 `ca-cqt.cfd` 域名绑定（2026-12-02）

官方插件仓库全量迁移至 Cloudflare 账户 `bravesfly@hotmail.com`（`aad2ea366b599f9857806bc75d220e5f`）下的 R2 桶 `nexus-studio-market`，并绑定自定义域名 `https://market.ca-cqt.cfd/catalog-v2.json`（插件授权服务同步绑定 `https://gate.ca-cqt.cfd`）。全部 13 个第一方插件包（含 `studio.proxy-pool@1.3.2` 与已纳入付费门禁的 `studio.account-pool@1.0.0`）及签名目录 `catalog-v2.json`（21,164 字节，公开 HTTPS 回读 SHA-256 `6c6715eb63d5b5181e40068f8cd59cce4f350eb257e10312cda6886736f06c32`）已完成远端上传与回读校验。主程序 `0.2.21` 自动将历史配置的旧 `r2.dev` 官方地址切换至 `https://market.ca-cqt.cfd/catalog-v2.json`，并同时信任新旧官方目录签名身份以保留既有设备密钥、租约与私有数据。

## 账号池插件纳入付费卡密门禁（2026-12-01）

`studio.account-pool` 调整为第一方付费门禁插件（`licensedPluginIds` 新增 `studio.account-pool`，对应 Worker D1 迁移 `0004_account_pool_product.sql` 增加 `account-pool-{month,quarter,year}`，远端 D1 共 39 个启用 SKU 已同步就绪）。

## Raccoon 0.2.16 配套账号池、虚拟卡与代理池插件（2026-12-01）

以下三个插件包已在本地编译、加密打包并通过独立启动握手验证后上传至 R2 `nexus-studio-market`，保留其余 10 个既有线上插件条目与全部历史版本对象不变（完整签名目录共 13 项）：

| 插件   | 标识                   | 版本    | 最低主程序 | 付费门禁      | 包大小（字节） | SHA-256                                                            |
| :----- | :--------------------- | :------ | :--------- | :------------ | -------------: | :----------------------------------------------------------------- |
| 账号池 | `studio.account-pool`  | `1.0.0` | `0.2.15`   | 否（`false`） |         172352 | `77fe51165595f401959a8c35c56af4452396b7bfa73073ec993fd9302167cdd2` |
| 虚拟卡 | `studio.virtual-cards` | `1.0.0` | `0.2.15`   | 是（`true`）  |         141630 | `bd80b30a33fef7a7168133761a28d514de1229ef8018c3d7672f70373652997c` |
| 代理池 | `studio.proxy-pool`    | `1.3.0` | `0.1.35`   | 是（`true`）  |         295016 | `f02ecf649c9c929ba6970ff6dbeebe4d3b7600690f72c0730ad792f191e3ed15` |

完整签名目录 `catalog-v2.json` 为 21,356 字节，公开 HTTPS 回读 SHA-256 为 `8888e3cec84f8c2d4de802b9a389fd1fb0fd925d2b6b55875cd917cb55d74754`，三个新增包亦已通过公开入口逐字节回读校验。插件源码与 `market/` 未提交 Git。

## Raccoon 0.1.42 配套 AI 生图插件（2026-11-16）

`studio.ai-image` 升至 `1.6.5`，最低主程序仍为 `0.1.38`。普通参考图按商品
类型与新任务选择不同的家庭摆放；批次多图请求指定逐张不同的场景和机位。
最终包启动握手通过，R2 上传与回读 SHA-256 相同：
`6cb37aa4e2df4650efb60f4b2873704c933554e467771870cbdadb07164d4c2f`。
线上完整索引保留 11 项，仅替换 AI 生图条目；回读 SHA-256 为
`6b147dd31eabf43197c158163565a2613fb485cf8b467e4914526a567ef0876b`。
插件源码未提交 Git。

## Raccoon 0.1.38 配套 AI 生图插件（2026-11-16）

`studio.ai-image` 升至 `1.6.3`，最低主程序 `0.1.38`；普通参考图任务使用结构化识图事实与自动家庭场景，
精简做旧提示词，并由主程序完成生成后的商品库导入。其他插件保持线上版本。
R2 已上传并回读 `plugins/studio.ai-image/1.6.3.nexuspkg`，SHA-256 为
`350f7b743f5d8d3a015b1b48b8d8ac7e873d2495d74e4966e3363c31c6f83fd8`。
完整索引回读 SHA-256 为
`8374e878e6004ff87cb341311eef155102b559d5afa7702d6d4844d59a99f83c`；
共 11 项，其余十项与上传前线上索引保持一致。插件源码未提交 Git。

## Raccoon 0.1.37 配套账号池插件（2026-11-16）

Vinted 账号池 `1.5.2` 新增从邮箱管理批量导入与自动关联邮箱，
最低主程序为 `0.1.37`。其他 10 个插件保留原版本。
本地仅编译和打包该私有插件，最终包的启动握手确认包含
`vinted.accounts.mailbox.import`。R2 包回读 SHA-256：
`df1d3ab0bae079950b301b5d91b1f91459d1b30adb87c3b12ba38511b4d39bbe`；
完整商店目录保留 11 项，回读 SHA-256：
`3b1e656e55fe695edc327e85902f7a63d2051751e965a5d6f7d42bca5ce37074`。
主程序应用安装包由 `v0.1.37` 发行工作流生成，结果以 GitHub Actions 为准。

## Raccoon 0.1.36 配套插件（2026-11-16）

11 个第一方插件各递增补丁版本，最低主程序统一为 `0.1.35`。
首次 `v0.1.35` 应用发行在原生测试阶段失败，应用以 `0.1.36` 修复重发；
已发布的新插件包仍满足最低版本要求，无需重打包或覆盖 R2。
本轮插件业务行为保持不变；新版主程序按插件 ID 分别核验签名租约。
插件源码只留在本机；最终包在本地编译、加密、校验后直接上传 R2。
商店完整目录保留 11 项和所有旧版本对象，上传前核对线上目录与旧版本，
上传后核对包与目录的远端 SHA-256：`d32858f81e0936e5e98d2e0bbbb0bebc19d7c9da3873d1edcb6578dfe7238ee4`。
应用更新后在插件中心按插件输入对应激活码，
再安装或更新；未激活插件保留卸载入口。

| 插件          | 新版    |
| ------------- | ------- |
| 地址生成器    | `1.1.2` |
| AI 生图       | `1.6.2` |
| 邮箱管理      | `1.2.1` |
| 商品管理      | `1.1.1` |
| 代理池        | `1.0.5` |
| Ecom Agent    | `1.1.2` |
| 共享货源      | `1.0.3` |
| SIM8 接码     | `1.0.5` |
| Vinted 账号池 | `1.5.1` |
| Vinted 监控   | `1.1.5` |
| 窗口同步      | `1.0.2` |

11 个最终包的启动握手与 R2 回读均已通过，目录亦已回读；
应用 Release 状态另见[发行记录](20-desktop-release-and-updates.md)。

## 批量更新与付费插件规划（2026-11-15）

插件中心商店卡片增加“全部更新”：点击后先重新获取商店目录，
仅对已安装且商店版本更高的条目依次调用现有安装/更新接口，
单项失败继续其余插件，最后显示成功数量和每个失败原因。
没有可更新项时按钮不可用；仅有未安装插件不触发批量安装。
当时批量更新与单项更新尚未检查付费授权；`0.1.35` 引入第一方插件逐项
签名租约门禁和未激活跳过逻辑，见[插件卡密授权](53-plugin-card-licensing.md)。

## Raccoon 0.1.31 补充发布（2026-11-15）

以下三个私有插件包已直接发布至 R2，最低主程序均为 `0.1.31`。
包内清单、实际启动握手、R2 对象及公开入口的 SHA-256 均已核对。
完整目录仍有 11 项，另外八项保持不变，历史对象没有覆盖。

| 插件       | 版本    | 包大小（字节） | SHA-256                                                            |
| ---------- | ------- | -------------: | ------------------------------------------------------------------ |
| AI 生图    | `1.6.1` |         194501 | `c560cc1fb24e7562bf2784248fabc7d2937775909e9f92f9089ea8fa2b01a572` |
| Ecom Agent | `1.1.1` |        1440061 | `b98c5919397b7e3c6815faeba4b77cad2c21ff35c82222bd77fa6b57e27ef753` |
| 邮箱管理   | `1.2.0` |        1502561 | `38ef488cead5e40264030124df3ba4a6c7153fd8570be1d7859d8116615d9628` |

完整目录为 17,655 字节，SHA-256 为
`09808ff4b3a8e9dc545ee7e6e18f8c68e0890682d485a33cc3cb9697d4c56411`。
本地发布回执位于 `.superpowers/sdd/2026-11-14-vinted-listing-tools/publication-patches.json`。
授权入口、确认弹窗和插件间返回由主程序页面提供，安装插件包后仍须更新主程序。

## Raccoon 0.1.31 配套插件（2026-11-14）

2026-11-14 18:16（Asia/Shanghai）已从本地发布以下四个插件，
最低主程序均为 `0.1.31`。先升级主程序，再在插件中心检查更新。

| 插件          | 版本    | 包大小（字节） | SHA-256                                                            |
| ------------- | ------- | -------------- | ------------------------------------------------------------------ |
| AI 生图       | `1.6.0` | 194469         | `55be426a6ec9d8548a7a18852d281c0486d62ad6ac99677e6134bed9dc9f3baf` |
| 商品管理      | `1.1.0` | 116167         | `2906d8d7b574c008dd324f3516c6c368fd346c15e08171eeb2e3a08e5a29a45c` |
| Vinted 账号池 | `1.5.0` | 371536         | `cf1e12d3912b14b4f7a78c68ad3a933897366621e7bfd3d1a2db6400c2a04d39` |
| Ecom Agent    | `1.1.0` | 1440115        | `a6416b83016246dd568a32d5e2f2bd25706546ea17bc1a42a44cf910b63efe28` |

AI 生图增加独立做旧程度、商品风格场景重建与自然英文卖家文案；
商品管理保存分站点确认分类与属性；账号池增加逐窗口登录、主页和财务观察；
Ecom Agent 使用无浏览器内容准备和固定上架工具，恢复时优先核对原提交。
当前上架链路使用页面分类或手动确认的本地兜底，Jev 分类推荐库尚未接入用户确认界面。

四个最终加密包已校验内部摘要并实际启动握手。
Ecom Agent 从最终解包目录离线读取 2,916 节点分类资源，
内容 revision 为 `686e8dba7c6f647820c15b6693d8bf9d59a66ebed44f47670e1fdb338b92ee76`。
包及完整索引均从 R2 和公开入口回读，字节摘要一致。

发布前核对线上完整索引与同版本对象，先上传包，再次检查索引没有并发变化后才合并发布。
完整索引保留 11 项，其他七个插件逐项保持原值，所有历史对象保留，
未覆盖已发布同版本包。新索引为 17,820 字节，SHA-256：
`20ec5359780b0bf40eb00a2718b8dfe51e36e2e7f6dfeba10a8d092ae65e28c3`。
本地回执位于 `.superpowers/sdd/2026-11-14-vinted-listing-tools/publication.json`。

本次插件单独在本机编译、打包并上传对象存储，插件源码和 `market/` 不提交 Git。
主程序页面与原生能力由独立桌面 CI 发行；对象存储发布成功不代表应用安装包已经产出。
目录职责及公开契约边界见[插件本地开发](50-local-plugin-development.md)。

## Raccoon 0.1.30 配套插件（2026-11-14）

本次插件版本如下。Ecom Agent 保留 `studio.sales-agent` 标识，
展示名改为 `Ecom Agent`，配套主程序使用机器人图标。
修复模型地址校验异常，保留已有配置、任务与各插件业务数据。
页面新增的商品时间、上架次数、账号状态筛选和保存并测试入口随主程序 `0.1.30` 分发。

| 插件          | 标识                       | 版本    |
| ------------- | -------------------------- | ------- |
| Ecom Agent    | `studio.sales-agent`       | `1.0.1` |
| 商品管理      | `studio.products`          | `1.0.1` |
| Vinted 账号池 | `studio.vinted-accounts`   | `1.4.1` |
| AI 生图       | `studio.ai-image`          | `1.5.1` |
| 邮箱管理      | `studio.email`             | `1.1.1` |
| 地址生成器    | `studio.address-generator` | `1.1.1` |
| 代理池        | `studio.proxy-pool`        | `1.0.4` |
| SIM8 接码     | `studio.sim8`              | `1.0.4` |
| Vinted 监控   | `studio.vinted-monitor`    | `1.1.4` |
| 共享货源      | `studio.shared-supply`     | `1.0.2` |
| 窗口同步      | `studio.window-sync`       | `1.0.1` |

2026-11-14 00:26（Asia/Shanghai）已完成全部 11 个新包和完整目录的 R2 发布。
插件构建与加密打包在 Desktop release `43458994527` 执行，源提交为
`7882dcf0c5114b0fa70b263b66ac48dbd47d3d8d`，标签为 `v0.1.30`；
本地仅下载、校验和启动 CI 构件，没有重新构建或加密插件。
构件 `14055317603`（`plugin-market-v0.1.30`）为 4,831,595 字节，
ZIP 的 SHA-256 与 GitHub 元数据一致：
`2f9c7c78a7f71afc589207f40b82161011b8d91a2ac7b4332c1d21d07c4550b0`。

全部包均验证清单、内部文件摘要、独立启动和方法列表。
Ecom Agent 的实际加密包还通过 JSON-line RPC 验证首次配置、保存、进程重启后读回，
以及无效地址返回结构化错误并保留旧配置；没有发送真实模型请求。
Ecom Agent `1.0.1` 包为 1,247,866 字节，SHA-256：
`5c8ef152d67ac0e817f82543bcc153437af54e9681fc7264ba5a82d51ff6d7f3`。

发布前读取完整线上目录并检查同版本对象，新包上传并回读成功后才合并发布目录；
目录写入前再次核对并发变化。保留全部历史版本对象，没有覆盖已发布的同版本包。
11 个新包及目录均通过 R2 与公开入口回读核对，包括普通 URL 的目录读取。
完整目录为 17,614 字节、11 项，SHA-256：
`1250af420706cb83ac18bd8993d7465d12fd00d6708333d3b9caa1e585452337`。
完整回执位于 `/tmp/raccoon-branding-20261113/publication.json`。
先更新主程序至 `0.1.30`，再在插件中心检查并更新配套插件，才能使用新增页面。

## ecom agent 与商品管理（2026-11-13）

2026-11-13 21:52（Asia/Shanghai）已发布以下三个插件。
ecom agent 的展示名统一为 `ecom agent`，稳定标识为 `studio.sales-agent`；
各插件最低主程序均为 `0.1.29`，须先安装配套主程序再通过插件中心安装或更新。

| 插件          | 版本    | 包大小（字节） | SHA-256                                                            |
| ------------- | ------- | -------------- | ------------------------------------------------------------------ |
| ecom agent    | `1.0.0` | 1247741        | `108ad334897c27b9189c8b2b021ccaa8657c5aaa4fe8082b958274a334fa485d` |
| 商品管理      | `1.0.0` | 111975         | `8da5adac9ed25f8a400c3f67f6dd79530b00474d3453de47237bff6bd1f27ec8` |
| Vinted 账号池 | `1.4.0` | 359278         | `797af06ab5c702af296af54ff841bf342e32cd1126f9fe38b4e985c8eb39113d` |

ecom agent 通过独立商品库选择与分配商品，并使用账号池新增的只读身份快照及
局部观察写入方法。账号池从 `1.3.0` 升为 `1.4.0`，保留邮箱、地址、号码和订单查询能力。
三个最终加密包均核对清单、逐文件摘要、大小、包摘要及全部 8 / 15 / 29 个 RPC；
固定 Node 和实际 `.app` 内受管 Node 启动均成功，且持久存储状态为真。

发布前读取完整九项线上目录，并确认三个版本对象不存在；只新增三个包，
分别从 R2 和公开入口回读逐字节核对后，重新读取目录、检查并发变化并合并。
完整目录现为 11 项，其他八个插件条目保持原值，所有历史版本对象保留，
没有重打包覆盖任何已发布版本。
目录共 17,700 字节，SHA-256：
`5f42865edd8476afac2db8f09471865a825448c990ee674f0010ee52e66b8f94`；
R2 与公开入口的完整目录均与本地合并结果一致。

本次直接从用户授权的当前工作区构建和发布，没有创建提交或标签。
完整回执位于
`/var/folders/xq/78x2bsq94x5__k5mc4vz02600000gn/T/nexus-ecom-agent-release-20261113-5fx64fvw/publication.json`。
主程序本地 macOS Apple Silicon 安装包与验证边界见
[桌面发行](20-desktop-release-and-updates.md)和[质量记录](09-quality-and-testing.md)。

## 邮箱管理 1.1.0 与账号池 1.3.0（2026-11-12）

邮箱管理 `studio.email 1.1.0` 增加已读未读同步、格式化阅读、
独立后台收信与账号选择。账号池 `studio.vinted-accounts 1.3.0`
增加邮箱关联、更换、解绑及从账号查看邮件。
两者最低主程序均为 `0.1.28`，新页面随主程序分发。

使用 `v0.1.28` 的 `plugin-market-v0.1.28` 远端构件。
发布前核对插件版本、清单、包内文件、大小和摘要，实际启动检查邮箱 16 个、
账号池 27 个 RPC。仅新增这两个版本的包，回读校验后再合并线上完整目录，
保留其他七项和历史包。

2026-11-12 21:51（Asia/Shanghai）已发布。源提交为
`58638c205d48ea57d36d0c54a37a78a36801be5a`，
Desktop release 运行 `43230203537` 的插件任务成功。
构件 `13950235952`（`plugin-market-v0.1.28`）为 3347306 字节，
下载 ZIP 的 SHA-256 与 GitHub 元数据一致：
`a38d4c1770e5c9e2851d19ae4c35d55f952c59203fa5ecbc70db421b95361291`。

| 插件           | 包大小（字节） | SHA-256                                                            |
| -------------- | -------------- | ------------------------------------------------------------------ |
| 邮箱 `1.1.0`   | 1493893        | `03ba8587c9e274c5df7fae953cd30d37d7cb16ca347f6de04a761ff19bf7b910` |
| 账号池 `1.3.0` | 354357         | `d5cdbe41d33f710d0b7deb868d9f80f23057cbfc15a1a4845ef1d0e3411ac610` |

两个包的逐文件摘要、清单和实际启动接口均通过验证，R2 与公开入口的包回读一致。
完整目录保留九项，其他七项逐项保持原值，历史版本对象没有覆盖。
目录 SHA-256 为 `0f13f4a584fd230c68cbb1b3daa43a538448b736bcfe2345e5b0cb6086863169`；
发布回执位于 `/tmp/nexus-email-1.1-release-20261112/publication.json`。
主程序 `v0.1.28` 标签已推送，本次没有等待桌面安装包构建；
CI 三平台安装包及运行时检查全部成功后由现有任务自动公开。
使用新页面须先更新主程序，再在“插件中心 → 检查更新”更新这两个插件。

## 邮箱管理 1.0.0（2026-11-12）

新增 `studio.email 1.0.0`，支持微软邮箱四段式导入、Graph/OAuth IMAP 收信、
定时刷新和轮换 token 持久化。最低主程序为 `0.1.27`，新增能力和页面随主程序分发，
用户应先更新主程序，再在插件中心安装邮箱管理。

使用 `v0.1.27` 发行任务生成的 `plugin-market-v0.1.27` 远端构件，
校验邮箱包身份、清单、内部文件、大小和摘要，并实际启动核对全部 12 个 RPC。
上传时只新增 `plugins/studio.email/1.0.0.nexuspkg`，回读成功后再合并完整线上目录，
保留其他八个插件条目与历史包。R2 与公开入口的实际回读证据另行记录；
推送标签或下载 artifact 本身不代表商店上线。

2026-11-12 16:42（Asia/Shanghai）已发布。源提交为
`9fee03668198ec6fb649192f194b70da36ff2b65`，Desktop release 运行 `43184381077`
的插件任务成功；构件 `13927857858`（`plugin-market-v0.1.27`）下载后，
ZIP 的 SHA-256 与 GitHub 元数据一致：
`960e9e40b14581d96146247e6f1d3c835dfd1d43bb4cf76581f72b530e361c87`。

邮箱包为 1290756 字节，SHA-256 为
`83d0d91f8e90fc311387bae7dc2d70127290e8912ab29dff285b03f258468cc6`。
包内清单、逐文件摘要和独立启动的全部 12 个 RPC 均验证通过。
R2 及公开入口的包与完整目录回读一致，目录现有九项，原有八项逐项保持原值。
目录 SHA-256 为 `b07a742f1b3efc5270edb5f02c0bb2e91c434b7104ca6de02aa018af6bb28200`；
发布回执位于 `/tmp/nexus-email-release-20261112/publication.json`。
主程序 `v0.1.27` 已推送并触发发行，本次未等待桌面安装包构建完成。

## 地址关联与 AI 批次配套更新（2026-11-12）

| 插件          | 版本    | 配套功能                                           |
| ------------- | ------- | -------------------------------------------------- |
| 地址生成器    | `1.1.0` | 保存地址、搜索分页、关联账号，美国城市共 21 个     |
| Vinted 账号池 | `1.2.0` | 完整地址快照、无凭据选择、条件替换与解绑、地址迁移 |
| AI 生图       | `1.5.0` | 两个批次并发的队列、完整批次分页、商品和批次检索   |

三个插件最低主程序均为 `0.1.26`。本次页面随主程序发布，使用新功能需配套更新。
`v0.1.26` 的 `plugin-market-v0.1.26` artifact 用于取得远端构件；
地址生成器应有 13 个 RPC，账号池 25 个，AI 方法表保持 24 个（含配置迁移）。

上传时只新增这三个版本包，读取并合并线上完整目录，其余五个插件及已发布包保持原样。
先核对新包身份、内部文件和摘要并实际启动，再上传包、回读，最后更新完整目录。
R2 使用 `--remote`。发行构件生成不等于商店已更新，实际执行记录写入质量文档。

2026-11-12 已发布上述三个版本。源提交为 `51acfcae092b9e25a451a1ad591d951440791f2e`，
Desktop release 运行 `43073279276` 的插件任务成功，构件
`13878154166`（`plugin-market-v0.1.26`）已下载并核对 GitHub ZIP 摘要。
本机仅启动远端加密包验证握手，没有重新构建或打包。

| 插件               | 字节数 | SHA-256                                                            |
| ------------------ | ------ | ------------------------------------------------------------------ |
| 地址生成器 `1.1.0` | 111518 | `4750580efe5f205fbbb9a5bb10b4dc917ce378e5d2e8014bc2bee91ca2117d8a` |
| 账号池 `1.2.0`     | 352141 | `51ee9f7f0d54221482d2c359b28e2aaf807a4cd7d0f677b95a0bb8422c8c474f` |
| AI 生图 `1.5.0`    | 188345 | `efce98c1fa92f7243bd3e3d2c79347f6af3bce2e50c42a5ba307df0c908b6471` |

三个包、八条完整目录均通过 R2 与公开入口回读，另外五个条目逐项保持不变，
既有同版本包未覆盖。发布回执位于
`/tmp/nexus-address-linking-20261112/publication.json`。
主应用安装包在该次记录时仍由三平台 CI 继续生成；插件的最低主程序要求保持 `0.1.26`。

## Vinted 账号池 1.1.0 独立更新

账号池新增已有主页账号的自动已售查询与 Bark 提醒，最低主程序保持 `0.1.21`。
完整行为与公开页面证据边界见[账号订单查询](38-vinted-account-order-watch.md)。
查询在插件启动后自动执行；新增的「订单查询」设置面板属于桌面前端，
仅更新插件不会给已安装的 `0.1.23` 增加该面板；主程序 `0.1.24` 开始包含该入口。

`.github/workflows/accounts-plugin-release.yml` 由 `plugin-vinted-accounts@<版本>`
标签触发，只在 CI 构建账号插件与依赖，核对标签、清单、目录、包摘要和全部 23 个 RPC 方法，
产出 `plugin-market-plugin-vinted-accounts@<版本>`。CI 不持有 R2 凭据。
下载验证产物后仅上传账号池新包，再读取并合并线上目录；
保留其他七项与历史包，写目录前检查并行更新，最后回读远端与公开入口。
实际上传结果单独记录在[质量记录](09-quality-and-testing.md)。

2026-11-11 20:39（Asia/Shanghai）已完成独立 CI 运行 `43021164096`、
下载包启动检查、R2 上传以及远端和公开入口回读。线上账号池为 `1.1.0`，
包大小 348936 字节，SHA-256 为
`3a26b616ce469306ea1e920e7130842165a296859528d1ed322933c69afdd4c1`。
目录保留全部八项，其他七项与历史包不变。本次没有发布新主程序。

## 0.1.20 配套账号池与 SIM8

Vinted 账号池与 SIM8 均升为 `1.0.2`，最低主程序 `0.1.20`。
账号池实现标准 `window.detach`，SIM8 提供 `expire` 到期时间与每日关闭提醒。
先更新主程序，再通过插件中心更新这两项。

`plugin-market-v0.1.20` 额外包含两插件的新包与完整启动方法检查。
商店发布时只上传账号池、SIM8 的新版本，读取并合并现有完整目录；
其他六项及历史对象保留，不上传 artifact 中相同版本的 AI / Vinted 监控重打包文件。
实际 R2 上传和回读须单独记录，推送标签不能作为商店发布成功证据。

## Vinted 监控 1.1.2 与主程序 0.1.19

Vinted 商品的 AI 生图改为原页弹窗，提交后继续浏览商品，保留筛选与分页。
页面适配器随主程序分发，因此插件标记最低主程序 `0.1.19`；
采集、持久化格式和 20 个 RPC 方法保持不变。先更新主程序，再检查插件更新。

使用 `plugin-market-v0.1.19` 的 CI 构件，仅上传 Vinted `1.1.2` 新包，
校验大小、摘要、包内清单和启动握手。回读线上目录并只替换 Vinted 条目，
保留其他七项和历史包，不覆盖 artifact 中重新打包的同版本 AI `1.4.3`。
实际上传及回读结果单独记录在[质量记录](09-quality-and-testing.md)。

2026-10-28 19:42（Asia/Shanghai）已完成 R2 上传和远端、公开入口回读；
线上 Vinted 为 `1.1.2`，包大小 835026 字节，SHA-256 为
`68e39bd2bf6119b4628b304957422bc4c98d3843cb6795743e692d81b4d65435`。
其他七项保持原值。主程序 `v0.1.19` 已触发发行，未等待桌面编译完成。

## AI 生图 1.4.3 下载文件夹修正

自动与手动导出统一写入系统下载文件夹的 `Nexus AI/`，不再使用插件私有 `exports/`。
Windows 读取系统登记的下载位置；旧记录补导出使用新目标，保留原文件并且不调用模型。
最低主程序仍为 `0.1.18`，通过独立 `plugin-ai-image@1.4.3` 标签构建与发布。
实际构件与 R2 回读证据见[质量记录](09-quality-and-testing.md)。

2026-10-28 17:31（Asia/Shanghai）已发布到 R2。正式构件已在本机真实 Downloads
中写入、回读图片并验证补导出；线上 `1.4.3` 包大小 184297 字节，
SHA-256 为 `a27b64fe7edb3dac62371bdafb0c03c9c4b6e14393aa8976f57dcb4b36c7e7e3`。
其他七项保持原值。主程序 `0.1.18` 或以上通过“插件中心 → 检查更新”安装。

## AI 生图 1.4.2 导出修复

修复生成完成后没有写入导出目录的问题；普通生成和逐视角生成自动写入
AI 插件数据目录的 `exports/`。补导出复用相同副本，不覆盖已有不同内容，
也不会重新调用模型。最低主程序仍为 `0.1.18`。
使用独立 `plugin-ai-image@1.4.2` 标签构建，只发布 AI 新包并合并线上目录，
其他七项与历史包不覆盖。实际发布证据见[质量记录](09-quality-and-testing.md)。

2026-10-28 13:28（Asia/Shanghai）已完成 CI 构件启动与实际导出验证、
R2 上传和远端/公开回读。线上 AI 为 `1.4.2`，包大小 182991 字节，
SHA-256 为 `6bb48a24b4769e43cc3813a0d275bf8e532f8df75ce883d84cf3797524c70122`。
主程序 `0.1.18` 或以上可在“插件中心 → 检查更新”安装，无需更新主程序。

## AI 生图 1.4.1 独立更新

`studio.ai-image 1.4.1` 统一英文商品文案与提示词，并让自由提示词、场景预设、
测试和多视角生成使用自然手机实拍约束。行为见[英文文案与手机实拍](36-ai-english-phone-photos.md)。
最低主程序仍为 `0.1.18`，主程序本次不升版。

`.github/workflows/ai-plugin-release.yml` 由 `plugin-ai-image@<版本>` 标签触发，
只构建 AI 插件及依赖，校验代码、标签与清单、包摘要、包内文件和 21 方法启动握手，
产出 `plugin-market-plugin-ai-image@<版本>`。CI 不持有 R2 凭据或写商店目录。
下载该产物后只发布 AI 新包，并读取、合并线上完整目录；其他七项和历史包不覆盖。

2026-10-28 12:41（Asia/Shanghai）已完成独立 CI 运行 `40633444186`、
下载构件的摘要与启动检查、本地 HTTP 流式和英文生成流程验证，以及 R2 上传和远端/公开回读。
线上 AI 为 `1.4.1`，包大小 181290 字节，SHA-256 为
`eb5078af95e2bf1ae4029bbbf7329e20dd6d00a633d48e95ff7956c1d9ffee91`。
目录仍为八项，其他七项保持原值；主程序 `0.1.18` 或以上可在
“插件中心 → 检查更新”安装。完整证据见[质量记录](09-quality-and-testing.md)。

## AI 生图 1.4.0 与主程序 0.1.18

`studio.ai-image` 升为 `1.4.0`，默认生图等待 15 分钟，支持每服务商调整等待时间、
选择自动/流式/普通响应。文生图、改图、实际测试和逐视角生成共用新请求实现，
支持标准 Images SSE 和普通 JSON；读取响应与结果下载使用同一个截止时间。
配置迁移、兼容模式与异常处理见[生图请求](35-ai-streaming-and-timeouts.md)。

要求 `minCoreVersion: 0.1.18`，主程序同时提供设置页面和网络传输层修复。
从 `plugin-market-v0.1.18` CI artifact 取得新包，验证清单、摘要、包内文件和
21 方法启动握手后，仅发布 `plugins/studio.ai-image/1.4.0.nexuspkg`，
回读校验后再合并线上完整目录。其他七项及历史包保持原值；
artifact 中重新打包的同版本 Vinted 包不上传。
实际发布状态以[质量记录](09-quality-and-testing.md)中的远端和公开回读证据为准。

2026-10-28 01:39（Asia/Shanghai）已完成 CI artifact 摘要核对、包内文件与启动检查、
下载包的本地流式/JSON 实际请求验证，以及 R2 上传和远端/公开回读。
线上 AI 为 `1.4.0`，包摘要为
`f8c7e58166f932a0d0140f57b6c3047ed27984fb119daae1d8feb1f958db379f`，
其他七项保持原值。`v0.1.18` 已触发主程序发行流程；先更新主程序，再在插件中心检查更新。
按约定没有等待桌面安装包编译完成。

## AI 生图 1.3.0 与主程序 0.1.17

`studio.ai-image` 升为 `1.3.0`，新增 `image.providers.testImage`，
实际测试文生图或单张参考图改图，复用生成记录、文件存储和错误反馈。
“模型列表可访问”和“所选模型可生图”分开检查；通道不可用时保留 HTTP
状态、经脱敏的服务商说明和请求标识。接口详见[生图测试](33-ai-provider-testing.md)。

要求 `minCoreVersion: 0.1.17`，需要先更新主程序再检查插件更新。
主程序的短信等待功能复用已有账号池方法，不更改账号池和 SIM8 包版本。

发布使用 `plugin-market-v0.1.17` CI artifact，验证 AI manifest、包摘要、
内部文件摘要和 21 方法启动握手，只新增 `plugins/studio.ai-image/1.3.0.nexuspkg`。
读取线上完整目录后仅替换 AI 条目，不上传 artifact 中同版本的 Vinted 重打包文件，
保留其他七项及历史版本对象；先写包并回读，再确认目录未被并行修改，最后写目录。
实际上传及公开入口回读结果见[质量记录](09-quality-and-testing.md)。

2026-10-28 00:07（Asia/Shanghai）已完成 CI artifact 摘要与提交核对、
包内文件检查、21 方法实际启动握手、R2 上传以及远端和公开入口回读。
线上 AI 包摘要为 `7f31bfba37decfe302688bf57dcdda04a5650743cd8a772eae87fa27583b540a`，
目录仍为八项，其他七项保持原值。主程序 `v0.1.17` 已触发发行工作流，
按约定未等待桌面编译；用户升级主程序后可在插件中心检查更新。

## AI 生图 1.2.0 与主程序 0.1.16

`studio.ai-image` 升为 `1.2.0`，模型仅保留识图、生图两项，服务商至少配置一种。
识图返回标题、描述和生图提示词；任务必须指定准确的服务商与模型，
最近选择随任务接受而保存，支持重启恢复。

插件 manifest 要求 `minCoreVersion: 0.1.16`。旧版主程序的配置表单和调用参数不兼容，
因此本次同步推送主程序 `v0.1.16`，用户先更新主程序，再检查插件更新。
旧版主程序会过滤不兼容商店条目，已安装旧插件保持原状。

复用桌面发行的 `plugin-market-v0.1.16` artifact，只上传 AI `1.2.0` 新包。
读取线上完整目录后仅替换 AI 条目，保留其他七项和历史版本对象；
artifact 内重新打包的 Vinted `1.1.1` 不覆盖线上原包。
包校验完成后先上传包、回读核对摘要，再检查目录未被并行修改，最后写合并目录。
实际发布与公开入口回读证据见[质量记录](09-quality-and-testing.md)。

2026-10-27 17:46（Asia/Shanghai）已完成 CI 产物验证、下载包实际启动、
双模型协议检查、R2 上传及公开目录/包回读。线上 AI 为 `1.2.0`，
包摘要为 `ccb2651dbdc9d19c046589c4a3899c151ed78321ca6697d300b3cb07b03b9cc6`，
其他七项保持原值。主程序 `v0.1.16` 已触发 CI，本次未等待桌面编译；
主程序更新完成后可通过“插件中心 → 检查更新”安装。

## 0.1.15 配套 AI 生图插件

`studio.ai-image` 升为 `1.1.1`，完成上传时校验图片实际签名与声明 MIME 一致，
拒绝伪装格式和无效内容。主程序 `0.1.15` 负责将 Vinted 选图在本机转为 JPEG、
预填商品信息，并通过原生命令打开商品与卖家外链；两条更新通道分别安装。
已有模型配置、生成记录和商品来源保持兼容。

本次使用桌面发行流程的 `plugin-market-v0.1.15` artifact，仅发布其中新的 AI 包。
Vinted 监控后端未变，继续保留线上 `1.1.1` 的原包字节；artifact 中重新打包的
同版本 Vinted 包不上传。回读线上目录后仅替换 AI 条目，先上传包并验证摘要，
确认目录未发生并行修改后再更新目录，其他七项与历史包保持不变。
具体上传结果单独记录在[质量记录](09-quality-and-testing.md)。

2026-10-26 已完成远端 artifact 核对、AI 新包实际启动、R2 上传及公开目录/包回读。
线上 AI 为 `1.1.1`，其他七项保持原值；应用内“插件中心 → 检查更新”可安装。

## Vinted 监控 1.1.1 独立更新

`studio.vinted-monitor 1.1.1` 修复衣柜请求域名和匿名 Cookie 会话缺失造成的采集失败，
并提供带阶段、HTTP 状态的错误信息。插件数据和 RPC 方法保持兼容，
主程序版本不变，更新从现有插件商店分发。
2026-10-25 已完成远程构建、加密包实网采集验证、R2 上传和目录/包回读校验；
线上 Vinted 版本为 `1.1.1`，其他 7 个插件条目未变。证据见[质量记录](09-quality-and-testing.md)。

`.github/workflows/plugin-release.yml` 由 `plugin-vinted-monitor@<版本>` 标签触发。
仅在远程构建 Vinted 插件及其依赖，运行插件测试和 lint，
校验标签、package/manifest、目录和包摘要，再实际启动包核验全部 RPC 方法。
产物名称为 `plugin-market-plugin-vinted-monitor@<版本>`，只包含该插件与局部目录。

发布时下载这个 CI artifact，回读 R2 原目录，仅合并 Vinted 条目；
先上传新版本包并回读校验，确认原目录未变后再上传合并目录并复核。
其他插件及历史版本包保持原字节。CI artifact 完成不等于 R2 已上线，
实际结果单独记录在质量文档。用户在“插件中心 → 检查更新”安装该版本。

## 0.1.10 配套插件

本次主程序配套 AI 生图 `studio.ai-image 1.1.0` 与
Vinted 监控 `studio.vinted-monitor 1.1.0`。
AI 插件增加智能场景规划、逐视角生成与失败重试；Vinted 插件增加独立代理、
商品归档与过滤、卖家资料和供 AI 选图使用的图片传输。
插件私有数据目录不随版本变化，升级读取并保留既有资料。

发行工作流只为这两个有源码变更的插件产生新包和局部目录。
`plugin-market-v0.1.10` artifact 不能直接覆盖线上 `catalog.json`；
上传时先回读商店、合并这两项，再按下述流程上传新版本包与目录。
共享货源、SIM8、代理池等其他插件保留线上版本及包摘要。
本节说明发行配置，实际上传和回读结果见[质量记录](09-quality-and-testing.md)。

应用不再内置任何插件：安装包只带 Node 运行时和浏览器适配器，插件列表来自用户填写的商店地址。
插件以加密的 `.nexuspkg` 发布，本机下载后校验、解密、安装并立即启动，之后由定时扫描发现新版本。

## 0.1.9 配套插件发布流程（2026-10-24）

AI 生图 `studio.ai-image` 与共享货源 `studio.shared-supply` 均升为 `1.0.1`。
前者提供 100 个生活场景、独立识图模型及参考图选择；后者提供继承应用代理的图片下载与分块读取。
主程序页面和插件需配套更新，单独升级桌面安装包不会替换已安装插件。

`.github/workflows/release.yml` 的 `plugins` 任务与桌面打包并行执行：
按根锁文件安装依赖，只构建这两个插件及依赖，生成加密包、实际启动验证握手，
将两包和局部目录保存为 `plugin-market-<标签>` artifact。
该任务无需 Cloudflare 凭据；主程序自动公开 Release 前会检查插件任务成功。

本轮不在本地构建。发布操作下载远端产物，例如：

```bash
rtk gh run download <run-id> --repo joltzeal/nexus-studio \
  --name plugin-market-v0.1.9 --dir /tmp/nexus-v0.1.9-plugins
```

**artifact 中的目录只含本次两个插件，不能直接覆盖线上目录。** 上传流程为：

1. 用 Wrangler `--remote` 读取最新线上 `catalog.json`。
2. 校验 artifact 中两个包的 ID、版本、大小、SHA-256 与清单一致；拒绝降级或覆盖同版本不同字节。
3. 在保留其他插件条目的基础上合并这两个新版本，并保留旧包对象。
4. 先将两个新包上传到其版本路径，回读并核对 SHA-256。
5. 确认线上目录未被其他发布修改后，最后上传合并后的目录，再回读核对版本及其他条目。

插件包继续使用一年 immutable 缓存，目录使用 60 秒缓存。
用户可在插件中心点“检查更新”安装新版本，或等待现有后台扫描。
这里描述发布流程；实际 R2 上传完成应以远端回读结果为准，不能用 workflow artifact 代替。

## 2026-10-23 配套插件发布

本次向 `nexus-studio-market` R2 桶发布以下新包：

| 插件                                   | 版本    | 内容                                           |
| -------------------------------------- | ------- | ---------------------------------------------- |
| 窗口同步 `studio.window-sync`          | `1.0.0` | 设备配对与窗口快照直连传输，最低主程序 `0.1.3` |
| 代理池 `studio.proxy-pool`             | `1.0.2` | 代理资料迁移、导入补偿及提交接口               |
| Vinted 账号池 `studio.vinted-accounts` | `1.0.1` | 账号和窗口关联迁移、导入补偿及提交接口         |

三个包均通过解包后的实际启动与宿主握手检查。其余四个插件保留既有版本和包字节，
避免对设置了长期 immutable 缓存的同版本地址重新加密打包。
上传先写包，最后写包含七个插件的 `catalog.json`，全部使用 Wrangler `--remote`。
应用中点插件商店的“检查更新”可立即刷新目录；桌面应用标签发布不会代替插件上传。
回读与检查结果记录在[质量验证](09-quality-and-testing.md)。

## 1. 当前事实

| 项目             | 现状                                                                       |
| ---------------- | -------------------------------------------------------------------------- |
| 默认插件列表     | 空。发布构建不再扫描安装包内的插件目录                                     |
| 开发构建         | 仍列出 `plugins/*` 工作区插件，方便宿主开发；`NEXUS_PLUGIN_DEV_ROOTS` 可加 |
| 商店地址         | 手动填写，存于 `<应用数据>/plugins/store.json`（0600，临时文件 + rename）  |
| 检查时机         | 保存地址后立即检查；启动约 40 秒后首次扫描，之后每 30 分钟一次             |
| 安装来源         | 签名目录内的 `package.url`，相对路径按目录文件所在路径解析                 |
| 完整性           | 下载后比对 catalog 中的 SHA-256，再逐文件校验包内摘要                      |
| 版本比较         | SemVer。高于已装版本才升级，同版本重装覆盖，低于已装版本直接拒绝           |
| 插件代码形态     | 单文件 ESM 打包 → AES-256-GCM 加密 → `payload.bin`，包内只有密文           |
| 进程入口         | 包内生成的 `bootstrap.cjs`，运行时解密到内存再加载                         |
| 发布构建的插件源 | 只有商店。安装包内不再随附明文插件                                         |

## 2. 商店目录结构

商店就是一个静态目录（Cloudflare R2、S3、任意静态托管均可）：

```
catalog-v2.json
plugins/studio.vinted-accounts/1.0.0.nexuspkg
plugins/studio.vinted-monitor/1.0.0.nexuspkg
```

`catalog-v2.json` 的外层和签名 payload 均声明 `schemaVersion: 2`。签名有效后，宿主读取
`market` 和 `plugins`。目录最多 256 项、1 MiB，重复插件 ID 会使整份目录被拒绝。
无法解析或 manifest 校验失败的条目会跳过。发布规范包含[完整目录字段和约束](55-plugin-and-marketplace-standard.md#仓库目录与签名)。

## 3. `.nexuspkg` 容器

宿主只做切片和校验，不做解密，因此 Rust 侧不需要任何加密实现。

```
偏移 0   "NXP1"                     4 字节 magic
偏移 4   header 长度                 u32 大端
偏移 8   header                      UTF-8 JSON
其后     files[] 依次拼接的原始字节
```

header：

```json
{
  "schemaVersion": 1,
  "manifest": { …插件清单… },
  "entry": "bootstrap.cjs",
  "description": "…",
  "changelog": "…",
  "createdAt": "2026-10-22T09:00:00.000Z",
  "files": [
    { "path": "nexus.plugin.json", "size": 308, "sha256": "…" },
    { "path": "bootstrap.cjs", "size": 2219, "sha256": "…" },
    { "path": "package.json", "size": 88, "sha256": "…" },
    { "path": "payload.bin", "size": 91293, "sha256": "…" }
  ]
}
```

宿主安装时的约束（`core/plugin_host/package.rs`）：

- 包体上限 32 MiB，header 上限 128 KiB，文件数上限 64。
- 文件路径必须是纯相对路径：不接受 `..`、绝对路径、反斜杠、空段，只允许 `A-Z a-z 0-9 . - _`。
- 每个文件按 header 的 `size` 切片并比对 `sha256`，任何一个不符即整包拒绝。
- `entry` 必须出现在文件表里。

安装写入 `installed/<id>/<version>/`，先写暂存目录再整体 rename，失败不会留下半个版本。

## 4. 加密与密钥

`payload.bin` 的布局：

```
"NXPAY1\n"   7 字节
nonce       12 字节
密文        AES-256-GCM
tag         16 字节
```

密钥不在包里。宿主按插件 id 与版本推导后通过 `NEXUS_PLUGIN_KEY` 传给插件进程：

```
key = SHA-256(salt + "\n" + pluginId + "\n" + version)
```

- `salt` 存在 `apps/desktop/src-tauri/src/core/plugin_host/market.salt`，用 `include_str!` 编进应用二进制，打包脚本读同一个文件。
- 两侧各有一次已知向量测试（Rust 的 `package_key_matches_the_packer`、Node 的 `derives the same key the desktop host uses`），任何一边改动都会立刻失败。

包内生成的 `bootstrap.cjs` 做的事：读 `payload.bin` → 用 `NEXUS_PLUGIN_KEY` 解密 → 把明文写进系统临时目录的 0600 文件 → 把 `process.argv[1]` 指向它 → `import()` → 进程退出时删除。写临时文件是因为插件靠「`argv[1]` 与 `import.meta.url` 相同」判断自己是不是进程入口，加密包不能破坏这个约定。

**边界要说清楚**：这是「源码不可直接阅读与复制」级别的保护，不是密码学意义上的机密性。salt 编在应用里，拿到应用二进制的人可以逆出密钥；明文在进程运行期间短暂落在临时目录。它挡住的是「打开 R2 桶把 JS 拷走」这类复制，不挡有针对性逆向。

## 5. 应用侧行为

- 商店目录使用 HTTPS。省略协议时补 `https://`，末尾省略 `.json` 文件名时补 `/catalog-v2.json`。宿主去掉查询串和 fragment。
- 拉取在 Rust 侧完成（`reqwest`，25 秒超时），**不经过 WebView，因此商店不需要配置 CORS**。
- 失败只记录在 `store.json` 的 `lastError` 上，后台扫描失败不会弹窗；页面把错误显示在商店面板里。
- 安装失败（校验不符、manifest 不合法、包损坏）不改动已安装版本。
- 升级流程：停旧进程 → 写新版本目录 → 换登记表记录 → 删除旧版本目录 → 启动新进程。插件私有数据目录 `data/<id>` 不随版本变化，升级后数据仍在。
- 已安装插件使用安装时记录的授权来源。切换或清除当前商店后，付费插件仍向原来源续租。

## 6. 本地执行方案

### 6.1 打包一个插件

```bash
pnpm plugins:build                 # 仅在本地编译插件；源码不提交 Git
pnpm market:pack                    # 产物写到 market/plugins/<id>/<version>.nexuspkg
pnpm market:catalog                 # 汇总成 market/package-index.json
```

只打一个插件：

```bash
node scripts/pack-plugin.mjs plugins/vinted-accounts
node scripts/build-market.mjs
```

`market:pack` 会打印包大小与打包后的源码大小。`package-index.json` 每个插件只保留最高版本，供目录签名使用。

### 6.2 上线前自检

```bash
pnpm market:verify market/plugins/studio.vinted-accounts/1.0.0.nexuspkg
```

它用宿主同样的密钥解开包、真正启动 `bootstrap.cjs`，等到 `ready` 才退出：

```
ok studio.vinted-accounts 1.0.0
   方法 8 个：vinted.accounts.list, …
   状态 {"storage":"file","storageDurable":true,"pid":16093}
```

这一步能抓住打包后才会暴露的问题：密钥派生不一致、loader 语法错误、依赖没打进 bundle、入口没有自动启动。

### 6.3 生成签名目录

市场配置示例见本文开头。以下命令使用 `market/market-config.json` 和运营方保管的
`market/catalog-signing-key.pem`。

```bash
node scripts/sign-market.mjs market/package-index.json market/market-config.json \
  market/catalog-signing-key.pem market/catalog-v2.json
```

上传前使用 `pnpm market:publish --dry-run` 核对目录签名与本地包的 SHA-256。

### 6.4 上传 Cloudflare R2

一次性准备：

```bash
npx wrangler login                          # 浏览器授权
npx wrangler r2 bucket create nexus-studio-market
npx wrangler r2 bucket list                 # 确认桶在远端存在
```

日常上传用仓库脚本，它按 catalog 只传最新包，先传包再传 catalog，缓存头也写好了：

```bash
pnpm market:publish                      # 默认桶 nexus-studio-market
pnpm market:publish -- --dry-run         # 只打印命令，不真的上传
pnpm market:publish -- --bucket 其他桶名
```

> **必须带 `--remote`。** Wrangler 4 把 `r2 object put/get/delete` 默认指向本地模拟器，
> 不带 `--remote` 时命令会「成功」，但文件只写进仓库下的 `.wrangler/state/v3/r2/`，
> 真实桶里什么都没有。脚本已经内置 `--remote`；手敲命令时别漏。

上传后可以回读目录，并用本地签名目录的 SHA-256 核对：

```bash
npx wrangler r2 object get nexus-studio-market/catalog-v2.json --remote --file /tmp/catalog-v2.json
shasum -a 256 market/catalog-v2.json /tmp/catalog-v2.json
```

本地模拟器留下的 `.wrangler/` 可以直接删掉，它不影响任何东西，并且已经在 `.gitignore` 里。

> **`npx` 报 `EBADDEVENGINES`**：`package.json` 的 `devEngines.packageManager` 声明了 pnpm，
> 而 npm 只认识 `onFail` 的 `warn` / `error` / `ignore` 三个值。历史上这里写的是 pnpm 专用的
> `download`，npm 会把它当成非法配置直接报错，导致仓库内任何 `npx` 都跑不起来。
> 现已改为 `warn`：版本不匹配时 pnpm 只提示而不自动下载，npm 也能正常执行 `npx`。
> 如果你的分支还是旧值，改成 `warn` 即可，或改用 `pnpm dlx wrangler@4 …`。

开放读取（二选一）：

- 桶设置里开启 **Public Development URL**，得到 `https://pub-xxxxxxxx.r2.dev`。
- 绑定自定义域名，例如 `https://market.example.com`。

应用里填桶根地址即可，`/catalog-v2.json` 由宿主补上：

```
https://pub-xxxxxxxx.r2.dev
https://market.example.com
```

不需要配置 CORS —— 请求由 Rust 发起，没有浏览器同源限制。

### 6.5 发一个新版本

1. 改 `plugins/<name>/nexus.plugin.ts` 的 `version`。
2. `pnpm plugins:build && pnpm market:build`。
3. `pnpm market:verify market/plugins/<id>/<新版本>.nexuspkg`。
4. 用同一个市场配置和签名私钥生成新的 `catalog-v2.json`。
5. `pnpm market:publish`。
6. 应用每 30 分钟检查一次；点「检查更新」立即请求目录。

旧版本的 `.nexuspkg` 留在桶里没有害处：catalog 只引用最新版，旧包可以在需要时手工回滚。

## 7. 已知边界

- 宿主校验 Ed25519 目录签名、已记录的市场身份和下载包的 SHA-256。
- 没有增量下载，每次升级下载完整包（当前单包 100 KB 量级）。
- 不支持多商店，也不支持私有商店鉴权头。需要时再加。
- 降级只能手工：把 catalog 的版本改低后应用会拒绝安装，必须先卸载。
- 明文在进程运行期间短暂存在临时目录，见第 4 节的边界说明。
