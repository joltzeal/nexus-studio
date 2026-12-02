# Raccoon Sync Server (`apps/sync-server`)

面向自托管多端同步与团队协作的独立 Rust 服务端，参考 `shardbrowser-team-server` 的零证书加密链路与部署体验设计，并在数据模型上扩展为覆盖 Raccoon 多浏览器工作区（`connectionId`）与任意插件数据（`plugin:<plugin_id>`）的通用基础架构。

> **当前交付状态**：已完成独立服务端 `apps/sync-server`（含管理员可控插件最低版本与 Schema 锁定、单机 `ProfileVault` 密码锁入团拦截、跨集合原子事务包 `/bundle` 与空间闭包迁移 `/me/bundle-to-team` / `/bundle-to-me`）、共享加密通道 `packages/sync-wire`、通用权限与信封模型 `packages/sync-model`、插件同步 SDK 契约 `@nexus/plugin-sdk/sync` 以及前端自建部署命令模板对齐；桌面端 `apps/desktop/src-tauri` 多团队物理分舱同步引擎与 `apps/desktop-v2` 界面接线属于下一阶段，尚未接通真实界面。

## Docker 部署与运行

从仓库根目录构建镜像：

```sh
docker build -f apps/sync-server/Dockerfile -t raccoon-sync-server:latest .
```

启动容器（与 `shardbrowser-team-server` 部署参数对齐）：

```sh
docker run -d \
  --name raccoon-sync \
  --restart unless-stopped \
  -p 8787:8787 \
  -v raccoon-sync:/data \
  -e RACCOON_SYNC_BIND=0.0.0.0:8787 \
  -e RACCOON_SYNC_DATA_DIR=/data \
  raccoon-sync-server:latest
```

首次启动会在容器标准输出一次性打印管理员邀请串（`<url>#<admin_token>`）：

```sh
docker logs raccoon-sync
```

如遗失首次邀请串，可在同一数据目录签发新的管理员邀请（不影响此前未过期的管理员令牌）：

```sh
docker exec raccoon-sync /usr/local/bin/raccoon-sync-server --print-invite
```

## 环境变量

| 变量                      | 默认值           | 说明                                                                           |
| ------------------------- | ---------------- | ------------------------------------------------------------------------------ |
| `RACCOON_SYNC_DATA_DIR`   | `./data`         | 持久化目录（存放 `sync.sqlite` 与 32 字节 `server.key`；备份时须同时备份两者） |
| `RACCOON_SYNC_BIND`       | `127.0.0.1:8787` | 监听地址与端口（Docker 镜像内默认设为 `0.0.0.0:8787`）                         |
| `RACCOON_SYNC_NAME`       | `Raccoon Sync`   | 首次初始化写入的服务名称（后续可通过 `PATCH /admin/server` 修改）              |
| `RACCOON_SYNC_TRASH_DAYS` | `30`             | 团队空间删除记录在回收站保留的天数                                             |
| `RACCOON_SYNC_PUBLIC_URL` | 由监听地址推导   | 外部可达地址前缀，用于生成可直接粘贴的 `<url>#<token>` 邀请串                  |
| `RUST_LOG`                | `info`           | 日志级别过滤                                                                   |

完整协议、数据表结构、层级 RBAC 与插件接入契约见 [docs/58-sync-server.md](../../docs/58-sync-server.md)。
