# 虚拟卡插件 `studio.virtual-cards`

## 范围与当前状态

当前已完成契约定义（`@nexus/plugin-contracts/virtual-cards`）、宿主能力与第一方付费卡密门禁注册（`virtual.card`、SKU `virtual-cards-{month,quarter,year}`）、本地插件服务端（`plugins/virtual-cards`，含窗口配置侧栏 `profile-virtual-card` 与 `window.detach` 清理）以及 `apps/desktop-v2` 专用表格页面的源码与单测落地；共享包/应用打包、Rust 编译、原生子进程联调与双平台实机安装验证仍待独立执行。

## 核心规则

1. **全明文保存与展示（不脱敏）**：
   - 全部卡资料字段（卡 BIN、卡号、有效期、安全码 CVV、持卡人、姓名、`firstname`、`lastname`、手机、邮箱、国家、州/省、城市、地址1、邮编、备注）以明文存入插件私有目录 `virtual-cards.json`（权限 `0600`），在表格、窗口配置侧栏、导出文件及实体摘要中完整返回，不做打码。
   - 全文/多段键值对文本解析（`parseVirtualCardTextBlocks`）同时兼容英文冒号 `:` 与中文冒号 `：`、12–19 位卡号（含 15 位 Amex）及 3–4 位安全码（CVV）；支持常见字段别名（如 `名字` / `firstname`、`姓氏` / `lastname`、`全名` / `姓名`、`电话` / `手机`、`到期` / `有效期`、`国家代码` 优先于长名称 `国家`），自动将 `地址2` 拼接到 `地址1`，并将卡段落末尾的 `品牌` / `类型` / `等级` / `发卡行` 并入 `备注`（同时避免末尾发卡 `国家` 覆盖账单 `国家代码` 或误切新卡块）。
   - 空白安装不预置任何样例卡记录。
2. **行首 Emoji 业务状态快速选择**：
   - 提供内部业务状态字段 `businessTagIds` 与可扩展状态目录 `businessTags`（默认预置 `👍 可用`、`💗 常用`、`🔥 主力`、`⏳ 待测`、`💰 已绑`、`⚠️ 风控`、`❌ 拒付`、`🧊 冷却`）。
   - **固定于表格行首首列**（`movable: false, hideable: false`，横向滚动时贴靠左侧选择框固定），点击行首单元格或底部批量操作栏即可呼出类 Profile `TagPicker` 的快速选择浮层，支持一键点选 Emoji 标签、关键字检索、多行混合态切换及直接输入新建自定义 Emoji 状态。
   - 该字段仅作为工作台内部业务状态保存与筛选，不混入对外复制的纯文本账单块。
3. **列显隐、列顺序调整与常显底部横向滚动条**：
   - 接入 `useListLayout`（持久化键 `raccoon.virtual-cards.layout.v1`）与顶栏「显示」浮层：除行首固定的 `业务状态` 外，其余全部 19 列（含 `创建时间`）均支持勾选显隐、上下调整列顺序、直接拖拽表头换序、拖拽列宽及一键恢复默认。
   - 当可见列总宽度超出表格视口宽度时，在 `.list-tile` 内部底边悬浮常显无边框极简横向滚动滑条（`PersistentHorizontalScrollbar`，复用 `--scrollbar-thumb` 色值，无外置底栏与分割线），支持拖拽滑块与点击轨道定位；列宽收敛至视口内时自动收起。
4. **无右侧 PeekPanel、无尾部复制图标，点击有值单元格直接复制**：
   - 页面采用单栏 `PageBody` + `ListColumn` 结构，不渲染右侧详情抽屉。
   - 单元格不展示尾部复制图标；空值显示 `—` 不触发复制，点击任意有值的字段单元格即刻原样写入剪贴板。
5. **与窗口配置（Profile）及账号池（`studio.account-pool`）双向连接**：
   - **窗口配置连接**：支持从虚拟卡表格关联/解绑当前 Workspace 下的窗口配置、点击已关联窗口直接跳转并打开对应 Profile、选中多张虚拟卡批量创建并绑定窗口配置（`ProfileBatchDialog`）；同时通过 `ui.profileTable` 在窗口配置列表、详情侧栏及浏览器内置 `raccoon-companion` 扩展内直接查看明文虚拟卡、新建并关联卡片、编辑已关联卡片或解绑卡片，并在窗口删除时经 `window.detach` 自动清理失效绑定。
   - **账号池连接**：虚拟卡可直接在表格或编辑弹窗中通过 `EntityPickerModal` 选择并关联「账号池」中的任意平台账号；同时自动发现「账号池」自定义 `entity_ref` 字段反向指向该虚拟卡的账号记录，支持在两端通过统一无边框 `.label-chip` 风格 `EntityChip` 一键互跳定位。
6. **对齐「全部配置」页的顶栏搜索与筛选体系**：
   - 复用 `PageHeader` 原生可折叠搜索框（`/` 与 `Cmd/Ctrl+F` 展开，支持卡号/BIN 前缀/姓名/邮箱等全字段检索）、顶栏 `FilterMenu`（`筛选`：含业务状态、卡 BIN 分面计数、国家、有效期、窗口配置与账号池连接状态）以及列表上方的可移除 `FilterChips`（带 `mb-2` 留白间距，无筛选条件时自动收起，不贴靠挤压表格）。

## RPC 方法清单（能力：`virtual.card`）

| 方法                                       | 说明                                                                        |
| :----------------------------------------- | :-------------------------------------------------------------------------- |
| `virtualCards.list`                        | 分页返回明文卡片、业务状态目录、窗口绑定记录及 `bins/countries/tags` 分面   |
| `virtualCards.save`                        | 新建或编辑单张虚拟卡（含业务状态与账号池引用，校验并发 `expectedRevision`） |
| `virtualCards.tags.toggle`                 | 单张或批量切换 Emoji 业务状态标签（全选则移除，部分或未选则补齐）           |
| `virtualCards.tags.create`                 | 解析 Emoji + 名称新建自定义业务状态标签并可选直接挂载到目标卡片             |
| `virtualCards.accounts.set`                | 直接更新单张虚拟卡关联的账号池 `EntityRefRecord[]`                          |
| `virtualCards.profile.bind` / `unbind`     | 绑定或解除虚拟卡与 Raccoon Profile UUID 的关联（含共用确认检查）            |
| `virtualCards.importText` / `importFile`   | 多行键值文本或 `.csv` / `.xlsx` 批量导入（更新时保留已有状态与关联）        |
| `virtualCards.template` / `export`         | 下载导入模板或按全量/选中导出明文 `.xlsx`、`.csv`、`.txt`                   |
| `virtualCards.remove`                      | 单条或批量删除虚拟卡记录并同步清理窗口绑定                                  |
| `window.detach`                            | 响应宿主窗口删除事件，自动清理对应 `profileBindings`                        |
| `ui.profile.status` / `ui.view.*`          | 为窗口配置列表提供绑定状态着色图标与明文虚拟卡侧栏交互                      |
| `entity.types` / `picker.list` / `resolve` | 按卡 BIN 分组对外暴露标准 `virtual.card` 实体（附带业务状态徽章）           |
