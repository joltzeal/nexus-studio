# 账号池插件 `studio.account-pool` 与跨插件实体引用规范

## 范围与当前状态

当前已完成源码与契约落地（`packages/plugin-contracts`、`plugins/account-pool`、`plugins/proxy-pool` 实体适配层及 `apps/desktop-v2` 专用页面与共享实体 UI 组件），并通过无产物 TypeScript 检查、ESLint、ShardX 样式门禁与 Vitest 单测/组件测试；桌面打包、Rust 编译、跨进程原生安装与双平台实机验收仍待独立执行。

本插件已纳入第一方付费卡密门禁（签名目录 `requiresLicense: true`，对应套餐 SKU 为 `account-pool-{month,quarter,year}`），与仓库既有垂直单平台插件 `studio.vinted-accounts` 独立并存，不读取、修改或迁移后者私有数据。

## 核心设计原则

1. **空白安装与零硬编码**：
   - 新装状态不预置任何平台名称、样例字段或样例账号；`manifest` 不硬编码任何上游网络域名或静态跨插件 `ui.services` 目标 ID。
   - 用户可自由创建任意数量的平台模型（上限 100 个），并为每个平台自由编排字段（如 A 平台配置「账号 + 密码」，B 平台配置「邮箱 + 密码 + 二步验证 + 关联代理」）。
2. **字段稳定标识与演进安全**：
   - 每个字段拥有不可变 UUID（`field.id`），账号记录的 `values` 按 `field.id` 存储；用户修改字段显示名称、调整顺序或修改枚举文案无需迁移已有账号。
   - 删除已有账号存有值的字段需显式确认；禁止对存有数据的字段直接更改底层元类型。
3. **跨插件双向统一实体协议（`@nexus/plugin-contracts/entity-ref`）**：
   - 任何对外暴露可引用实体的插件统一实现只读 `entity.types`、`entity.picker.list`、`entity.resolve` 三个方法。
   - 消费方持久化 `EntityRefRecord`（包含动态 `pointer: { pluginId, capability, entityType, entityId }` 与**绝不含敏感凭据**的 `snapshot`）。
   - 源插件未启用或离线时展示 `snapshot` 并提示快照状态，绝不自动清空业务关联；源插件在线并明确返回 `missing` 时提示记录已失效。
   - 账号池既是消费方（通过 `entity_ref` 字段关联代理池 `proxy.endpoint` 等任意插件实体），也是标准提供方（对外暴露 `account.item` 实体供其他插件选择、展示与跳转）。
4. **全局统一实体 UI 样式（`apps/desktop-v2/src/pages/plugins/entity-ref/`）**：
   - 所有插件统一复用基于 ShardX UI Kit 的 `<EntityCell />`、`<EntityChip />`、`<EntityPickerModal />` 与 `<EntityFormField />`，共享一致的语义色徽标、只读属性浮层、一键复制、跨插件跳转与两栏分组选择器。

## 支持的 11 类字段元类型

| 类型           | 说明                                                                                                               | 对外公开摘要暴露                                             |
| :------------- | :----------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------- |
| `text`         | 单行文本，支持邮箱语义校验与可选正则表达式校验                                                                     | 可勾选                                                       |
| `secret`       | 密码/Token/Cookie 等敏感凭据，明文存于插件 `0600` 私有文件，默认遮挡、失焦隐藏、日志脱敏                           | **禁止暴露**                                                 |
| `totp`         | 二步验证密钥（支持粘贴 Base32 种子或 `otpauth://totp/...` 链接自动提取），全界面仅展示实时 6 位 OTP 动态码与倒计时 | **禁止暴露种子**（对外摘要可暴露实时 6 位 OTP 动态码与复制） |
| `textarea`     | 多行文本                                                                                                           | 可勾选                                                       |
| `number`       | 精确十进制数值文本，支持可选单位后缀                                                                               | 可勾选                                                       |
| `boolean`      | 布尔开关                                                                                                           | 可勾选                                                       |
| `select`       | 单选枚举，选项完全由用户可视化添加与自定义                                                                         | 可勾选                                                       |
| `multi_select` | 多选枚举标签                                                                                                       | 可勾选                                                       |
| `url`          | 不含内嵌账密的 `http/https` 安全链接                                                                               | 可勾选                                                       |
| `datetime`     | ISO 日期时间                                                                                                       | 可勾选                                                       |
| `entity_ref`   | 跨插件实体引用，支持单选/多选、可选实体类型过滤，以及 `allow / warn / exclusive` 多账号共享策略                    | 在 `shallowRelations` 暴露 1 层只读标题摘要                  |

## 列表、表单与交互规范

- **对齐「全部配置」页的布局与筛选体系**：顶栏采用 `PageHeader` 原生折叠搜索（`/` 呼出）、`FilterMenu`（`筛选`：账号状态、2FA 验证、窗口关联）、`ProxyDisplayControl`（`显示`：列显隐、排序与重置）与 `HeaderMenu` 更多菜单；平台切换使用位于 `ListColumn` 内的 `SegmentControl`（带 `mb-2` 留白间距，右侧 `PeekPanel` 始终紧贴 `PageHeader` 下沿对齐），已应用筛选以 `FilterChips` 展示；表格统一接入 `useListLayout` 实现按各平台列自适应宽度、表头拖拽换序/调宽、首列与右侧操作列横向滚动固定，以及悬停渐显单元格复制图标。
- **平台创建/编辑弹窗（`PlatformSchemaModal`）**：采用宽幅无边框分区（`rounded-tile bg-bg-weak-50`）三步式引导结构（基本信息 → 常用字段一键模板与可视化卡片配置 → 账号状态标签），自动在底层生成内部 `slug`、`field.key`（兼容 `2fa` 等数字开头键名）与状态码，不向用户暴露开发术语。
- **2FA 全链路 OTP 展示**：账号表格（全部平台汇总列与单平台专属列）、右侧详情抽屉（`AccountPoolPeek`）、新建/编辑账号弹窗实时预览（`DynamicAccountModal`）、Profile 插件面板（编辑态留空保留原密钥）及跨插件 `EntitySummary.attributes` 均只展示实时计算的 6 位 OTP 动态验证码与剩余秒数，支持一键复制 OTP，绝不回显或泄露原始 Base32 密钥。
- **精确字段级校验与焦点环防裁切**：所有表单弹窗直接使用 `DialogModal` 的 `bodyClassName="... py-inset"`（禁止内部嵌套无水平内边距的 `overflow-auto` 容器导致激活态焦点光环被裁切）；必填、邮箱、安全 URL、十进制数值、单选/多选枚举、Base32/`otpauth://` 密钥非法字符及唯一键冲突均定位到具体字段并给出明确的中文原因。

## RPC 方法清单（能力：`account.pool`）

| 方法                                                                    | 说明                                                                                              |
| :---------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------ |
| `entity.types` / `entity.picker.list` / `entity.resolve`                | 对外暴露标准 `account.item` 实体（按自定义平台分组，剥离原始 `secret`/`totp` 种子并投影实时 OTP） |
| `accountPool.platforms.list` / `save` / `remove`                        | 自定义平台模型 CRUD 与并发/字段删除保护                                                           |
| `accountPool.accounts.list` / `get` / `save` / `batchUpdate` / `remove` | 账号分页读取、保存（含唯一键查重与 `entity_ref` 共享冲突校验）、批量更新与删除                    |
| `accountPool.accounts.totp` / `accountPool.accounts.totpBatch`          | 按单字段或批量账号计算当前 RFC 6238 6 位动态验证码与剩余秒数                                      |
| `accountPool.accounts.template` / `import` / `export`                   | 按平台动态字段生成 CSV/XLSX 模板、幂等导入（保留已有 `entity_ref` 关系）与防公式注入导出          |
| `accountPool.bindings.list` / `bind` / `unbind`                         | 关联 Raccoon 浏览器 Profile UUID（`windowId`）                                                    |
| `accountPool.runtime.resolveAccount`                                    | 面向受控运行期消费方的按账号/Profile 字段读取                                                     |
| `configuration.export` / `validate` / `import`                          | 平台模型配置导入导出（不含账号业务凭据）                                                          |
| `window.detach`                                                         | 宿主专用：删除浏览器 Profile 后幂等清理绑定                                                       |
| `transfer.export` / `import` / `rollback` / `commit`                    | 宿主专用：窗口加密迁移附件导出、重映射与回滚                                                      |
| `ui.view.open` / `dispatch` / `close` / `ui.profile.status`             | Profile 表格状态投影与右侧通用插件面板                                                            |
