# 同步与协作服务端架构（`raccoon-sync-server`）

> **当前状态**：独立服务端 `apps/sync-server`（含管理员可控插件最低版本/Schema 锁定、单机密码锁入团门禁与跨集合原子事务包 `/bundle`）、共享零证书加密协议 `packages/sync-wire`、通用权限与元数据模型 `packages/sync-model`、容器构建定义 `apps/sync-server/Dockerfile`、插件同步 SDK 契约 `@nexus/plugin-sdk/sync`、桌面端 `apps/desktop/src-tauri/src/core/team_sync` 多团队物理分舱同步宿主与 `apps/desktop-v2/src/raccoon/team-sync`（「设置 → 同步」、左上角渐进式空间切换器、`NativeTeamPage` 6 层 RBAC 成员/插件锁/回收站管理与插件门禁态）已完成源码实现与前端/SDK 单测及静态门禁检查。
> 按仓库本地开发边界，Rust 编译与集成测试（`cargo check`/`cargo test`/`embed.rs`）、跨平台实机联调、Windows 运行核验及各具体业务插件的 `sync.*` 集合注册尚未在本地执行或全部接入，待 CI 编译与真实环境联调验证。

## 1. 为什么不能直接照搬 `shardbrowser-team-server`

`ProxyShard/ShardBrowser` 的 `shardbrowser-team-server` 针对单一内核启动器设计，存在以下结构性前提：

1. **单内核、单全局目录空间**：只存在单一浏览器模型，Folder 以纯名称字符串 `(space, name)` 作为主键，不支持 Raccoon 按 `connectionId` 隔离的多 Workspace（`ShardBrowser`、`CloakBrowser`、`AliasMode`、`Camoufox`、`AdsPower`、`BitBrowser`）以及 UUID 主键 Folder。
2. **闭合硬编码的数据种类**：服务端将表固定为 `profiles`、`proxies`、`folders`，并将通用项硬编码限制为 `["bookmark", "extension", "automation", "tag", "template"]` 五种枚举，大对象硬编码限制为 `session`（仅 Profile）和 `package`（仅 Extension）。
3. **无插件命名空间与去重附件能力**：Raccoon 承载 13+ 个第一方插件及后续商店插件（账号池 `studio.account-pool`、商品库 `studio.products`、代理池 `studio.proxy-pool`、虚拟卡 `studio.virtual-cards`、邮箱 `studio.email`、AI 生图 `studio.ai-image`、面单助手 `studio.vinted-helper` 等），包含数千条动态业务记录与大量图片/PDF 附件；服务端不能每新增一个插件就修改表结构或路由。
4. **全量列表轮询开销**：`shardbrowser-team-server` 每次同步需要拉取全表列表做哈希比对；对数千条插件账号或商品记录而言，需要按空间单调递增的变更游标（`seq`）支持 `O(变更量)` 增量拉取与批量读写。

因此，`raccoon-sync-server` **完整保留**了 ShardBrowser 经过验证的部署形态、零证书 TLS 1.3 链路加密、防中间人 Vouch 证明、双空间隔离与 `server.key` 静态加密机制，同时将底层存储、租约、大对象与 RBAC 升级为**零插件硬编码的通用多命名空间同步引擎**。

## 2. 模块划分

| 模块路径                                     | Crate / 包名             | 职责                                                                                                                                        |
| -------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/sync-wire`                         | `raccoon-sync-wire`      | 零域名/零证书 `raccoon-tls/1` HTTP Upgrade → Ed25519 Raw Public Key TLS 1.3（RFC 7250）握手、公钥固定（`Pin`）与 `/wire/vouch` 令牌持有证明 |
| `packages/sync-model`                        | `raccoon-sync-model`     | 命名空间/集合/ID 校验、6 层特异性 RBAC 决策引擎（`decide`）及通用元数据信封 `RecordSummary`（含跨实体引用 `refs` 与附件引用 `blobs`）       |
| `apps/sync-server`                           | `raccoon-sync-server`    | 自托管同步与团队协作服务端二进制及可嵌入测试库（`TestServer`），管理 `sync.sqlite`（WAL）与 `server.key`                                    |
| `apps/sync-server/Dockerfile`                | 容器构建定义             | `rust:1.93-bookworm` 多阶段编译 + `gcr.io/distroless/cc-debian12:nonroot` 最小运行时镜像                                                    |
| `packages/plugin-sdk/src/sync.ts`            | `@nexus/plugin-sdk/sync` | 面向任意 Raccoon 插件的宿主私有同步适配器契约（`createPluginSyncAdapter`、确定性规范化 SHA-256 摘要与分阶段 CAS 附件读写）                  |
| `apps/desktop/src-tauri/src/core/team_sync/` | Tauri 原生分舱同步宿主   | `v2/`（个人）与 `v2/teams/<pubkey_hash>/`（多团队）物理隔离、`raccoon-tls/1` 客户端、SQLite 插件离线暂存与 25 条 `raccoon_*` 命令           |
| `apps/desktop-v2/src/raccoon/team-sync/`     | 桌面前端同步与团队工作区 | 渐进式空间切换器、「设置 → 同步」三阶配置、6 层特异性 RBAC 权限编辑器、插件最低版本锁定与团队回收站页面                                     |

## 3. 容器化自托管部署契约

官方部署命令与 `shardbrowser-team-server` 完全同构：

```sh
docker run -d \
  --name raccoon-sync \
  --restart unless-stopped \
  -p 8787:8787 \
  -v raccoon-sync:/data \
  -e RACCOON_SYNC_BIND=0.0.0.0:8787 \
  -e RACCOON_SYNC_DATA_DIR=/data \
  ghcr.io/raccoon/raccoon-sync-server:latest
```

- **首次启动原子引导**：若 `meta(admin_secret)` 尚未初始化，服务端生成 `server_id`、Ed25519 权限签名密钥对与 HS256 管理员密钥，先向标准输出完整写出一次性管理员邀请 `<url>#<admin_jwt>` 与公钥摘要，写出成功后再单事务落盘；若标准输出管道异常断开则不落盘任何记录，下次启动仍作为首次引导重新输出。
- **重签管理员邀请**：`raccoon-sync-server --print-invite` 基于已有 `admin_secret` 签发新的管理员邀请，不使已连接的管理员设备失效。
- **备份边界**：`/data` 下的 `sync.sqlite` 与 `server.key`（Unix 权限 `0600`，目录 `0700`；Windows 通过 `icacls` 收敛为运行账户独占）必须成对备份；单独拿到 `sync.sqlite` 无法解密任何记录或附件分块。

## 4. 传输与静态安全模型

1. **明文门禁（Cleartext Gate）**：
   - 未升级前仅放行 `GET /health`（仅返回服务存活状态与版本）及携带 `Connection: upgrade` + `Upgrade: raccoon-tls/1` 的 `GET /wire`。
   - 任何其他明文 HTTP 请求一律拦截并返回 `426 Upgrade Required`（`code: "upgrade_required"`），在读取请求体前拒绝，防止凭据误走明文连接。
2. **免证书 TLS 1.3（Ed25519 Raw Public Key）**：
   - `101 Switching Protocols` 后在同一 TCP 连接上直接握手 TLS 1.3，服务端出示自身 Ed25519 原始公钥（RFC 7250），无需申请域名或配置反代证书。
   - 已绑定客户端使用 `Pin::to(server_pubkey)` 严格锁定该 32 字节公钥；首次连接客户端使用 `Pin::learn()` 获取公钥后，先请求 `POST /wire/vouch` 发送 32 字节随机挑战与 `key_id(token_hash)`，验证服务端返回的 `HMAC-SHA256(proof_key(token_hash), "raccoon-wire/1 vouch\0" || challenge || server_pubkey)` 通过后才首次发送 Bearer Token，阻断首次连接中间人窃取令牌。
3. **落盘静态密封与客户端加密兼容**：
   - `Vault` 使用 `server.key` 的 AES-256-GCM 对每条记录载荷（AAD: `record:{space}:{namespace}:{collection}:{id}`）、元数据信封（AAD: `summary:{space}:{namespace}:{collection}:{id}`）以及每个 `512 KiB` 二进制分块（AAD: `{blob_aad}#{body}.{seq}[.end]`）独立密封，杜绝跨行搬移、分块乱序或尾部截断。
   - 载荷本身对服务端保持不透明字节流，`RecordSummary.encryption` 原生支持 `server_vault` 与 `client_sealed`（例如 ShardBrowser `ProfileVault` 的 PBKDF2 + AES-256-GCM 密封数据或后续端到端加密信封）。

## 5. 通用三维数据寻址与多 Provider / 插件覆盖

所有同步对象统一收敛到 `(space, namespace, collection, id)` 四元组：

- **`space`（双空间隔离）**：
  - `personal:<member_id>`（`/me/*` 路由）：成员私有多电脑同步空间，各成员及管理员拥有各自完全隔离的个人空间，不受团队 RBAC 影响。
  - `team`（顶层 `/*` 路由）：团队协作共享空间，受层级 RBAC、设备独占租约与团队回收站保护；可通过 `POST /me/records/.../to-team` 与 `POST /records/.../to-me` 在个人空间与团队空间间原子迁移（自动携带关联会话流与 CAS 附件引用）。
- **`namespace` 与 `collection`（核心工作台 + 任意插件）**：
  - `core` 命名空间：
    - `workspaces`：浏览器接入实例元数据（`connectionId`）
    - `profiles`：Raccoon `WindowRecord` v2（以 Raccoon UUID 为主键；受管内核同步完整配置及便携浏览器 `session` 流，外部 Local API 浏览器如 AdsPower / 比特浏览器同步 Raccoon 侧元数据、分组/标签及跨插件关联，不触碰厂商私有目录）
    - `folders`：连接作用域下的 UUID Folder（携带 `workspace_id`、颜色、图标与备注，不同 Workspace 同名互不冲突）
    - `proxies`、`tags`、`templates`、`bookmarks`、`extensions`、`fingerprints`、`automation`、`script_packs`、`settings`
  - `sync` 命名空间：同步控制文档（`space` 代次与同步开关配置、`stopped.<id>` 单机停用标记）
  - `plugin:<plugin_id>` 命名空间（零服务端硬编码）：
    - `config`：插件设置文档
    - 插件自定义集合（如 `plugin:studio.account-pool` 下的 `platforms` / `accounts` / `bindings`，`plugin:studio.products` 下的 `products`，`plugin:studio.proxy-pool` 下的 `endpoints` / `providers`，`plugin:studio.virtual-cards` 下的 `cards` / `billing_profiles` 等）

## 6. 核心服务端机制

### 6.1 增量变更流（`seq`）与乐观并发（`base_revision`）

- **增量变更流（`seq`）、乐观并发（`base_revision`）与跨集合原子事务包（`bundle`）**：
  - 每个 `space` 维护严格单调递增的 `space_sequences.seq`。每次记录写入、删除墓碑、回收站恢复/清理或二进制提交都会推进 `seq`。
  - 客户端可通过 `GET /me/changes?since=<seq>&namespace=<opt>&limit=<n>`（及团队侧 `GET /changes`）仅拉取上次游标之后的增量变更，配合 `POST .../batch-get` 与 `POST .../batch-put` 批量同步数千条插件记录。
  - 每条记录维护独立 `revision`（新建为 `1`），写入或删除携带 `base_revision`：不匹配时返回 `409 Conflict`（`code: "stale"` 并附带 `current_revision`），`base_revision = 0` 表示仅允许新建。
  - 跨命名空间/跨集合的复合变更（如新建 Profile 同时写入 Folder、标签与多条插件绑定）使用 `POST /bundle` 与 `POST /me/bundle`（单次上限 `500` 条操作）；跨空间依赖闭包发布或归档使用 `POST /me/bundle-to-team` 与 `POST /bundle-to-me`（支持 `mode: "move" | "copy"` 及可选 `target_id` 重映射）。所有操作在单个 SQLite 事务内执行，任一条失败（权限不足、版本冲突、租约占用等）整包回滚并返回精确 `failed_index` 与 `item_code`，杜绝半截孤儿数据。

### 6.2 通用独占设备租约（`leases`）

- 租约作用于任意 `(space, namespace, collection, id)`（如 `core/profiles/<uuid>` 防止两台电脑同时打开同一同步浏览器环境产生 Cookie 撕裂，也可用于自动化项目或独占插件任务）。
- 基于进程启动锚定的单调时钟计算 `90s` TTL，不受系统时间跳变影响；服务端重启时执行 `leases_resume` 给予在线客户端续租窗口，后台每 `10s` 自动清理超时租约并经 `/live` 广播。
- 个人空间支持 `POST /me/leases/:namespace/:collection/:id?takeover=true` 跨自有设备显式接管。

### 6.3 双模流式分块大对象引擎（`blobs` + `cas`）

所有大对象均以 `512 KiB` 密封分块流式写入与读取，不在内存拼装整包，引用计数 `HeldBody` 与后台分批 GC（每次持锁清理 16 个分块）协同回收：

1. **可变版本化流（`/blobs/:namespace/:kind/:id`）**：
   - 用于浏览器便携会话状态（`core/session/<profile_id>`，默认上限 `512 MiB`）、扩展包（`core/package/<ext_id>`，默认上限 `128 MiB`）与脚本任务包归档（`core/script_pack/<pack_id>`，默认上限 `128 MiB`）。
   - `core/session/:id` 自动绑定 `core/profiles/:id` 的设备租约校验，并在长耗时流式上传期间每 `20s` 自动续期租约；支持 `base_rev` 乐观锁与可选 `X-Expected-Sha256` 完整性校验。
   - 团队空间下的核心大对象按所属集合统一做 RBAC 校验（`session` → `core/profiles`、`package` → `core/extensions`、`script_pack` → `core/script_packs`），跨空间迁移、回收站与彻底清理自动联动对应主大对象。
2. **内容寻址去重附件（`/cas/:namespace/:sha256`）**：
   - 专为商品图片、AI 生图结果、PDF 面单、WASM 模块等不可变插件附件设计。
   - 客户端先调用 `POST .../cas/:namespace/missing` 批量探测缺失的 SHA-256 列表，仅流式上传缺失文件；服务端边分块落盘边计算真实 SHA-256，与路径声明不一致立即拒绝（`400 hash_mismatch`）。
   - 记录在 `RecordSummary.blobs` 声明引用的 CAS 哈希后，服务端在事务内维护 `record_blob_refs` 引用图，并设置 `1 小时` 新上传宽限期，确保先传附件、后写记录的无竞态安全回收。

### 6.4 六层特异性团队 RBAC（`Scope` + `Action`）

`packages/sync-model` 将团队授权从原有的三层扩展为六层特异性（窄作用域优先覆盖宽作用域；同层级冲突时显式拒绝 `allow: false` 优先；无匹配规则默认拒绝）：

1. `Team`（权重 0）：整个团队空间
2. `Namespace { namespace }`（权重 1）：如 `"core"` 或某个插件 `"plugin:studio.account-pool"`
3. `Collection { namespace, collection }`（权重 2）：如仅开放商品读取而禁止改写其他集合
4. `Workspace { id }`（权重 3）：按 Raccoon `connectionId` 授权某个浏览器工作区
5. `Folder { workspace_id, folder_id }`（权重 4）：授权某工作区下的指定 Folder UUID
6. `Record { namespace, collection, id }`（权重 5）：精确到单条 Profile 或单条插件记录的放行/剔除

动作集包含：`see`、`read`、`start`、`edit`、`create`、`delete`、`session`、`take_out`。无 `see` 权限的资源统一返回 `404 not_found`，不向未授权成员暴露记录或回收站条目的存在性。

## 7. 插件同步接入契约（`@nexus/plugin-sdk/sync`）

业务插件无需感知网络、TLS、租约或服务端路由，只需通过 `@nexus/plugin-sdk/sync` 的 `createPluginSyncAdapter` 声明集合与可选 CAS 附件处理器，向原生宿主暴露以下宿主私有方法（WebView 通用 `plugin_call` 不可直接调用）：

- `sync.collections`：按依赖顺序返回集合清单（`collection`、`schemaVersion`、`conflictStrategy: 'server_wins' | 'keep_both'`、`supportsBlobs`）
- `sync.records.list`：返回轻量索引项与规范化 `contentHash`（支持 `normalizeForHash` 剔除本机临时检测时间戳）
- `sync.records.get`：按 ID 批量读取经 Zod 校验的记录信封与关联 `refs` / `blobs`
- `sync.records.apply`：入站先校验 `schemaVersion`、单条大小预算（`512 KiB`）与集合 Zod Schema，再执行幂等 `upsert` 或 `makeConflictCopy`
- `sync.records.delete`：按远端删除墓碑移除本机对应记录
- `sync.blobs.read` / `sync.blobs.write`：通过宿主受控临时文件路径导入导出大体积二进制附件，避免阻塞或撑爆 `1 MiB` stdio JSON 行通道

### 6.5 插件最低版本与 Schema 锁定（`plugin_requirements`）

- 服务端 `plugin_requirements` 表按 `(space, plugin_id)` 持久化 `{ min_plugin_version, min_schema_version, updated_at, updated_by }`（只升不降），提供 `GET /plugins`、`GET /admin/plugins`、`PUT /admin/plugins/:plugin_id` 以及个人空间 `GET /me/plugins`、`PUT /me/plugins/:plugin_id`。
- 任何写入 `plugin:<plugin_id>` 的记录若 `summary.schema_version < min_schema_version` 或携带的 `summary.plugin_version < min_plugin_version`（按 SemVer 2.0 优先级比较），服务端直接拒绝并返回 `409 Conflict`（`code: "plugin_outdated"`，附带 `plugin_requirement` 详情）。
- **多团队防误锁规则**：在 `team` 空间内，**仅团队管理员（`admin`）** 有权通过显式锁定接口或写入高版本记录抬升该团队的 `min_schema_version`；普通成员若因加入其他团队而安装了跨大版本 Schema 的新版插件，在当前团队管理员升级前尝试写入更高 `schema_version` 时会被拒绝（`409 plugin_schema_locked`），防止单个成员意外锁死同团队其他低版本成员。

---

## 8. 桌面客户端多团队物理分舱与产权契约（已定稿蓝图）

Raccoon 的核心浏览器环境与 13+ 个常驻插件之间存在双向引用网（`Profile UUID` ⇄ 账号池 / 代理池 / 商品库 / 虚拟卡 / 邮箱 / Sales Agent），因此**不在同一数据库内按单条记录混装个人与团队数据**，而是采用 **「底层按产权物理分舱，舱内核心与插件一刀切」**：

### 8.1 磁盘目录与多团队唯一标识

```text
app_data_dir/
├── kernels/                            # [全局共享] 受管浏览器内核二进制，只装一份
├── plugins/installed/                  # [全局共享] 插件程序包 + 本机设备卡密租约，只装一份
├── v2/teams.json                       # [本机独占] 已加入团队清单、各自服务端公钥指纹与当前活跃舱
├── v2/local/                           # [个人永久舱] 产权归本机，永不被团队覆盖或自动删除
│   ├── raccoon.sqlite
│   ├── browser_profiles/
│   └── plugins_storage/<plugin_id>/
└── v2/teams/<server_pubkey_hash>/      # [团队受控舱] 产权归对应团队服务端，支持同时加入 N 个团队
    ├── raccoon.sqlite                  # 含 core 同步表与插件离线同步缓冲表（Staging）
    ├── browser_profiles/
    └── plugins_storage/<plugin_id>/
```

1. **防撞库主键**：每个已加入团队在本地以 `raccoon-tls/1` 握手验证的服务端 **Ed25519 公钥哈希** 作为唯一目录键，防不同自建服务器同名或伪造 `server_id` 冲突；同一服务端重发邀请码粘贴时原地更新凭证，不产生重复条目。
2. **单活跃舱（Single-Active-Space）**：无论加入多少个团队，同一时刻仅挂载当前选中空间的 SQLite、`/live` WebSocket 与 1 套 Node 插件子进程，其余团队零内存、零网络休眠；切换空间前若存在运行中受管窗口、自动化、Agent 或脚本任务，提示统一关闭/停止并释放租约（及输入同步总线 `sync_bus`）后再切换；脚本任务自动启动受管 Profile 前同样遵循 `team_sync` 设备独占租约。
3. **渐进式界面**：未创建或加入任何团队时，界面完全隐藏空间切换器；加入 1~N 个团队后，仅在侧边栏顶栏显示 `个人工作台 ⇄ 团队列表` 下拉胶囊，侧边栏底栏继续专职切换当前舱内的浏览器接入实例 `Workspace（connectionId）`。

### 8.2 加入、离团/被踢、解散与回收站全生命周期

- **已有旧数据成员加入团队**：自动新建并切入独立的 `v2/teams/<pubkey_hash>/`；原有的 `v2/local/` 私人数据与插件存储原封不动保留，不要求清空本地数据，也不会误推至团队服。
- **单窗口密码锁隔离**：个人单品密码锁（`ProfileVault` 等 `EncryptionMode::is_personal_only()`）仅限 `v2/local/` 使用；服务端在入口层拒绝未解锁的单品密码锁记录进入 `team` 空间（`400 personal_only_encryption`）。
- **退出团队或被踢（`revoked`）**：仅执行本地 `v2/teams/<pubkey_hash>/` 纯文件目录擦除并切回活跃空间，**严禁在退团/擦除流程调用 AdsPower / 比特浏览器等外部厂商的远端删除接口**；团队 A 被踢或停服不影响正在使用的团队 B 与个人舱。无 `take_out` 权限的成员在团队舱内禁用窗口/配置/插件导出。
- **建团发布与团队解散归档**：管理员建团发布资产使用 `POST /me/bundle-to-team`（或 `POST /bundle`），解散关服前使用 `POST /bundle-to-me`（`mode: "copy"` 配合新 UUID `target_id` 重映射）将全量核心与插件资产原子归档回 `v2/local/`；**严禁跨团队（团队 A ⇄ 团队 B）直接互导数据**。
- **团队回收站与插件解绑时机**：Profile 移入团队回收站（30 天保留期）期间保留插件绑定记录并投影为软挂起态，恢复时关联无损；仅当回收站记录被彻底销毁（`DELETE /trash/...` 或到期清理 `trash-purged`）时才触发 `window.detach`。

### 8.3 第一方付费插件在多人团队中的授权边界

- **按每台设备（席位）独立验签**：客户端 `PluginHost` 始终只信任官方授权网关（`gate.ca-cqt.cfd`，见[第一方插件卡密授权](53-plugin-card-licensing.md)）对本机 `devicePublicKey` 签发的租约；自托管 `raccoon-sync-server` 不具备绕过或替代本机卡密验签的权限。本机激活一次插件卡密，可在该电脑的个人舱与所有已加入团队舱中通用。
- **未安装 / 未授权 / 低版本降级表现**：员工电脑未安装、未激活卡密或版本低于团队 `min_plugin_version` 时，Rust 宿主仍将远端 `plugin:<id>` 记录拉取存入团队舱 SQLite Staging 缓冲表（待安装激活后自动重放灌入），前台仅锁定该插件页面与调用能力；若某团队 Profile 绑定了 `studio.proxy-pool` 代理条目而本机未安装/未授权 `proxy-pool`，按必需窗口代理红线阻断该窗口启动并给出明确安装激活提示。

### 8.4 个人同步与发布到团队的用户契约（2026-12-03 当前实现）

- **个人多设备同步默认手动**：`SyncKindsConfig::default()` 为 `profiles: "selected"`、`proxies: "bound"`；只有 `sync_profile_opt_in` 中的 Profile 会上传。曾上传过（`sync_ledger` 有行）不再使其继续同步或显示已同步标记；从同一用户其他设备拉取到的 Profile 自动加入 opt-in，除非本机 `sync_profile_opt_out` 明确停止。开启「自动同步全部配置」需确认，开启期间每次进入个人工作台弹出全局提醒，可一键改回手动。
- **右键入口**：个人工作台配置右键/批量菜单提供「在电脑间同步此配置 / 停止同步」「删除云端副本」「同步到团队…」「从团队中删除」。表格名称前为个人同步标记，名称后的团队图标表示该 Raccoon UUID 已存在于某个已加入团队（`raccoon_team_profile_membership` 实时读取团队 `/records/core/profiles`）。
- **删除云端副本**：`raccoon_profile_sync_remove_remote` 停止同步并 `DELETE /me/records/core/profiles/{id}`；本机先写 `sync_remote_removed` 标记，changefeed 回传的删除只清标记、不删除本机 Profile；同一用户其他设备收到删除后会移除其同步副本。自动同步全部开启时禁用（否则会立即重新上传）。
- **发布到团队是一次性复制**：只携带所选 Profile 及其接入、文件夹、标签和绑定代理（`publish_scope`），不再推送整库。之后个人修改需再次「同步到团队」，团队修改不回流个人。本机在 `team_publish_ledger` 记录每次发布的内容摘要；再次发布前 `raccoon_team_publish_preview` 比较团队当前摘要，团队成员改过（`team_changed`）时必须显式勾选覆盖，后端在未传 `overwrite_team_changes` 时同样拒绝。成员权限按缓存的 grants 预检 `create`，最终以服务端为准。
- **从团队中删除**：`raccoon_team_unpublish_profiles` 只删除团队副本（进入团队回收站），不调用厂商删除接口、不影响个人 Profile。
- **同步记录**：每个空间 SQLite 的 `sync_activity` 保留最近 500 条上传、拉取、远端删除、发布、从团队删除、删除云端副本记录及原因，在「设置 → 同步」展示最近 100 条，只存本机。
- **服务端审计日志**：`raccoon-sync-server` 以 INFO 记录每个请求的方法、路径、状态与耗时（不记录请求头与正文），并为每次 bundle 写入一行 `bundle applied`（空间、成员、设备、按集合计数），可用 `docker logs raccoon-sync` 查看；需重建镜像后生效。

---

## 9. 待办事项清单（TODO Roadmap）

- **[P0 TODO] 外部商业浏览器（AdsPower / 比特浏览器）团队引导与厂商 RBAC 协同**：
  - AdsPower、比特浏览器本身具备独立商业账号与团队 RBAC 权限体系；需设计专门的团队 Workspace 引导界面与本机厂商账号/团队归属校验流程，避免与厂商自有权限规则冲突或误连私人厂商账号。
- **[下一阶段] 桌面客户端与前端接线**：
  - 在 `apps/desktop/src-tauri` 落地 `v2/local` + `v2/teams/<pubkey_hash>` 分舱管理器、SQLite 插件同步 Staging 表与 `raccoon-sync-wire` 客户端同步循环；
  - 在 `apps/desktop-v2` 接通原生 `Sync` 设置页（含插件同步开关与多厂商说明）、顶栏多团队渐进式切换器、`TeamPage` 与对齐 6 层 `Scope` 的 `RightsDialog`。
- **[安全加固延后 TODO]（本阶段暂不实施，预留演进位）**：
  - `TODO-SEC-1`（离线防拷贝）：团队舱本地缓存改用 `/permission` 实时鉴权下发的内存会话密钥密封，防止成员断网直接从磁盘拷走 `v2/teams/<pubkey_hash>/` 明文文件。
  - `TODO-SEC-2`（运行态即时回收）：收到 `/live` 的 `Revoked` / `switched_off` 或撤回当前窗口 `start` 权限时，立即终止该团队舱名下已打开的受管浏览器进程与自动化/Agent 任务，且禁止回写覆盖服务端会话。
  - `TODO-SEC-3`（细粒度运行态隔离）：授予 `start` 但未授予 `session` / `read` 权限时，在 Rust 原生门禁层屏蔽 CDP 远程调试端点暴露并对前端/本地网关脱敏敏感凭据字段。
- **[P2 商业演进 TODO] 多席位团队卡密**：
  - 基于 `gate.ca-cqt.cfd` D1 `licenses.max_devices` 支持多设备席位团队卡密与成员离团自动释放本机席位。
