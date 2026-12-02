# 同步与协作服务端架构（`raccoon-sync-server`）

> **当前状态**：独立服务端 `apps/sync-server`、共享零证书加密协议 `packages/sync-wire`、通用权限与元数据模型 `packages/sync-model`、容器构建定义 `apps/sync-server/Dockerfile` 以及插件同步 SDK 契约 `@nexus/plugin-sdk/sync` 已完成源码实现与 TypeScript 契约单测。
> 按仓库本地开发边界，Rust 编译与集成测试（`embed.rs`）交由 CI 执行；桌面端 `apps/desktop/src-tauri` 同步引擎、`apps/desktop-v2`「设置 → 同步」界面与各业务插件的具体集合注册尚未接通，当前桌面设置页继续展示同步未接入说明。

## 1. 为什么不能直接照搬 `shardbrowser-team-server`

`ProxyShard/ShardBrowser` 的 `shardbrowser-team-server` 针对单一内核启动器设计，存在以下结构性前提：

1. **单内核、单全局目录空间**：只存在单一浏览器模型，Folder 以纯名称字符串 `(space, name)` 作为主键，不支持 Raccoon 按 `connectionId` 隔离的多 Workspace（`ShardBrowser`、`CloakBrowser`、`AliasMode`、`Camoufox`、`AdsPower`、`BitBrowser`）以及 UUID 主键 Folder。
2. **闭合硬编码的数据种类**：服务端将表固定为 `profiles`、`proxies`、`folders`，并将通用项硬编码限制为 `["bookmark", "extension", "automation", "tag", "template"]` 五种枚举，大对象硬编码限制为 `session`（仅 Profile）和 `package`（仅 Extension）。
3. **无插件命名空间与去重附件能力**：Raccoon 承载 13+ 个第一方插件及后续商店插件（账号池 `studio.account-pool`、商品库 `studio.products`、代理池 `studio.proxy-pool`、虚拟卡 `studio.virtual-cards`、邮箱 `studio.email`、AI 生图 `studio.ai-image`、面单助手 `studio.vinted-helper` 等），包含数千条动态业务记录与大量图片/PDF 附件；服务端不能每新增一个插件就修改表结构或路由。
4. **全量列表轮询开销**：`shardbrowser-team-server` 每次同步需要拉取全表列表做哈希比对；对数千条插件账号或商品记录而言，需要按空间单调递增的变更游标（`seq`）支持 `O(变更量)` 增量拉取与批量读写。

因此，`raccoon-sync-server` **完整保留**了 ShardBrowser 经过验证的部署形态、零证书 TLS 1.3 链路加密、防中间人 Vouch 证明、双空间隔离与 `server.key` 静态加密机制，同时将底层存储、租约、大对象与 RBAC 升级为**零插件硬编码的通用多命名空间同步引擎**。

## 2. 模块划分

| 模块路径                          | Crate / 包名             | 职责                                                                                                                                        |
| --------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/sync-wire`              | `raccoon-sync-wire`      | 零域名/零证书 `raccoon-tls/1` HTTP Upgrade → Ed25519 Raw Public Key TLS 1.3（RFC 7250）握手、公钥固定（`Pin`）与 `/wire/vouch` 令牌持有证明 |
| `packages/sync-model`             | `raccoon-sync-model`     | 命名空间/集合/ID 校验、6 层特异性 RBAC 决策引擎（`decide`）及通用元数据信封 `RecordSummary`（含跨实体引用 `refs` 与附件引用 `blobs`）       |
| `apps/sync-server`                | `raccoon-sync-server`    | 自托管同步与团队协作服务端二进制及可嵌入测试库（`TestServer`），管理 `sync.sqlite`（WAL）与 `server.key`                                    |
| `apps/sync-server/Dockerfile`     | 容器构建定义             | `rust:1.93-bookworm` 多阶段编译 + `gcr.io/distroless/cc-debian12:nonroot` 最小运行时镜像                                                    |
| `packages/plugin-sdk/src/sync.ts` | `@nexus/plugin-sdk/sync` | 面向任意 Raccoon 插件的宿主私有同步适配器契约（`createPluginSyncAdapter`、确定性规范化 SHA-256 摘要与分阶段 CAS 附件读写）                  |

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
    - `proxies`、`tags`、`templates`、`bookmarks`、`extensions`、`automation`、`settings`
  - `sync` 命名空间：同步控制文档（`space` 代次与同步开关配置、`stopped.<id>` 单机停用标记）
  - `plugin:<plugin_id>` 命名空间（零服务端硬编码）：
    - `config`：插件设置文档
    - 插件自定义集合（如 `plugin:studio.account-pool` 下的 `platforms` / `accounts` / `bindings`，`plugin:studio.products` 下的 `products`，`plugin:studio.proxy-pool` 下的 `endpoints` / `providers`，`plugin:studio.virtual-cards` 下的 `cards` / `billing_profiles` 等）

## 6. 核心服务端机制

### 6.1 增量变更流（`seq`）与乐观并发（`base_revision`）

- 每个 `space` 维护严格单调递增的 `space_sequences.seq`。每次记录写入、删除墓碑、回收站恢复/清理或二进制提交都会推进 `seq`。
- 客户端可通过 `GET /me/changes?since=<seq>&namespace=<opt>&limit=<n>`（及团队侧 `GET /changes`）仅拉取上次游标之后的增量变更，再配合 `POST .../batch-get` 与 `POST .../batch-put` 批量同步数千条插件记录。
- 每条记录维护独立 `revision`（新建为 `1`），写入或删除携带 `base_revision`：不匹配时返回 `409 Conflict`（`code: "stale"` 并附带 `current_revision`），`base_revision = 0` 表示仅允许新建。

### 6.2 通用独占设备租约（`leases`）

- 租约作用于任意 `(space, namespace, collection, id)`（如 `core/profiles/<uuid>` 防止两台电脑同时打开同一同步浏览器环境产生 Cookie 撕裂，也可用于自动化项目或独占插件任务）。
- 基于进程启动锚定的单调时钟计算 `90s` TTL，不受系统时间跳变影响；服务端重启时执行 `leases_resume` 给予在线客户端续租窗口，后台每 `10s` 自动清理超时租约并经 `/live` 广播。
- 个人空间支持 `POST /me/leases/:namespace/:collection/:id?takeover=true` 跨自有设备显式接管。

### 6.3 双模流式分块大对象引擎（`blobs` + `cas`）

所有大对象均以 `512 KiB` 密封分块流式写入与读取，不在内存拼装整包，引用计数 `HeldBody` 与后台分批 GC（每次持锁清理 16 个分块）协同回收：

1. **可变版本化流（`/blobs/:namespace/:kind/:id`）**：
   - 用于浏览器便携会话状态（`core/session/<profile_id>`，默认上限 `512 MiB`）与扩展包（`core/package/<ext_id>`，默认上限 `128 MiB`）。
   - `core/session/:id` 自动绑定 `core/profiles/:id` 的设备租约校验，并在长耗时流式上传期间每 `20s` 自动续期租约；支持 `base_rev` 乐观锁与可选 `X-Expected-Sha256` 完整性校验。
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
