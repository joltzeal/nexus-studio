# 插件侧栏暴露项与快捷操作规范

状态：2026-12-20 已完成公共契约（`packages/plugin-sdk/src/ui.ts`）、Rust 清单校验（`manifest.rs`）、通用侧栏渲染器（`sidebar-panel.tsx`）、3 个标杆回退适配器（`sidebar-adapters.ts`：Vinted 商品监控 / 邮箱管理 / 代理池）以及 `plugins/vinted-monitor` 与 `plugins/email` 源码侧 `sidebar.summary` 接入；其余插件接入、Rust 编译测试、插件打包与实机 WebView 验收待后续完成。

## 1. 背景与目标

在双栏领域轨的「插件工作台」中，用户日常高频需要：

- 不点进插件主页面，就能看到关键运行状态（如正在监控几个任务、有几封新邮件、几个待接码号码、几张可用卡）；
- 点击插件行的展开箭头，直接展开并操作少数高频项（如 **Vinted 商品监控**展开正在监控的任务列表，快捷启停单个任务）。

同时必须守住 Raccoon 的既有边界：

- **宿主不硬编码插件名单或私有业务字段**：所有侧栏暴露项由插件自行声明与返回；
- **宿主只渲染受控原语**：不加载插件 React、任意 HTML、远程脚本或内联样式；
- **职责单一**：点击插件主行打开插件页面，点击展开箭头展开/收起暴露项；不保留冗余的 `⋮`「更多操作」按钮，低频管理动作统一收纳在右键菜单。

## 2. 侧栏行视觉与层级基线（强制规范）

1. **左轴绝对对齐，展开箭头一律放右侧**：所有插件图标严格对齐在左侧 `8px` 同一纵轴，**严禁把展开按钮放在图标左侧**；可展开插件仅在行尾显示轻量 `ChevronRight / ChevronDown` 折叠箭头，点击主行打开插件页，点击右侧箭头展开/收起快捷项。
2. **右轴齐平，去除多余行内按钮**：移除行尾 `⋮`「更多操作」和常驻占位图钉按钮；置顶排序、移入分组、复制 ID、查看错误、管理授权、卸载统一收纳在右键菜单，保证主行右侧徽标/箭头与展开子项控件右边缘严格齐平。
3. **禁止满屏常亮绿点与重色胶囊**：健康 `running` / `available` 插件行尾保持留白；摘要数字以克制的 `tabular-nums` 纯文本呈现（不用重色胶囊抢焦点）；仅 `unlicensed`（锁图标）、`starting` / `retrying`（琥珀呼吸点）、`lastError` 非空（琥珀点）显示状态提示。
4. **父子主次分明，子项严守单行**：
   - 展开时父行采用浅底提亮（`bg-bg-weak-50` + `font-medium`）并与下一项保留底部间距，明确归属边界；
   - 展开树竖线从父图标中心垂直落下（`ml-[15px] pl-[14px] border-l`）；
   - 所有子项强制**单行 `24px` + 次级字号 `text-micro`**，次要说明（`hint` 如间隔分钟）仅放 `Tooltip` 悬停展示，禁止双行撑高；开关等比缩紧凑（`scale-[0.82]`），轻量动作使用纯文字链接而非重边框按钮；零值无意义指标（如 `分组 0`）不占位展示。

## 3. 推荐契约（扩展 `@nexus/plugin-sdk/ui`）

延续 [插件自主声明导航图标](2026-11-19-plugin-navigation-icons-design.md) 的 `protocolVersion: 1` 可选能力扩展方式，**不改动业务插件 `apiVersion`**：

### 3.1 Manifest 静态声明（`ui.sidebarPanel`）

```ts
ui: {
  protocolVersion: 1,
  navigation: { icon: navigationIcon },
  sidebarPanel: {
    capability: 'monitor.collector',      // 宿主校验该能力已声明且已授权
    summaryMethod: 'sidebar.summary',     // 只读汇总与暴露项列表（禁用 ui.*/sync.*/transfer.*/window.detach）
    actionMethods: ['vinted.monitors.toggle'], // 允许侧栏直接调用的写方法白名单
    maxItems: 6,                          // 宿主硬上限 6 条，超出引导打开插件页
    pollIntervalMs: 10000,                // 可选，硬下限 5000ms，仅展开且窗口可见时轮询
  },
}
```

校验约束：

- `capability` 必须出现在插件 `capabilities` 且已在 `granted` 中；
- `summaryMethod` 与 `actionMethods` 必须逐项通过 `webview_method_capability` 检查，禁止 `ui.*`、`sync.*`、`transfer.*`、`window.detach` 等受保护前缀，且 `summaryMethod` 不得重复出现在 `actionMethods`；
- `maxItems` 取值 `1..6`；`pollIntervalMs` 若声明须为 `5000..60000` 整数；
- `summaryMethod` 为只读方法，不得产生副作用。

### 3.2 运行时返回 Schema（`PluginUiSidebarPanelSchema`，strict Zod）

插件响应 `summaryMethod` 返回结构化对象：

```ts
type PluginSidebarPanelPayload = {
  /** 可选：收起态主行右侧显示的紧凑徽标文本（如 "3"、"98%"） */
  badge?: {
    text: string // max 12 chars
    tone?: 'neutral' | 'success' | 'warning' | 'information'
  }
  /** 展开后的暴露项，按展示顺序排列，宿主最多渲染 maxItems 条 */
  items: PluginSidebarItem[]
  /** 可选：底部 "查看全部 / 去管理" 文案 */
  footerLabel?: string
}
```

支持 **4 种受控微控件原语**（`PluginSidebarItem` 判别联合）：

| `kind`       | 适用场景                                        | 核心字段                                                                     | 交互规则                                                                           |
| :----------- | :---------------------------------------------- | :--------------------------------------------------------------------------- | :--------------------------------------------------------------------------------- |
| **`toggle`** | 任务/定时开关（如单个监控任务、自动收信）       | `id`, `label`, `hint?`, `checked: boolean`, `disabled?`, `method`, `payload` | 渲染 UI Kit 紧凑开关；点击后调用白名单 `method`，**写入失败必须回滚并 Toast 报错** |
| **`metric`** | 只读关键数字/状态（如可用代理、待接码、草稿数） | `id`, `label`, `value`, `tone?`, `deepLink?`                                 | 右对齐 tabular-nums；若带 `deepLink` 点击可跳转插件对应子视图                      |
| **`action`** | 轻量一键动作（如立即收信、刷新目录、快速检测）  | `id`, `label`, `actionLabel`, `method`, `payload?`, `disabled?`              | 调用白名单 `method` 并展示加载态，禁止用于删除/扣费等破坏性操作                    |
| **`link`**   | 深链快捷入口（如待人工接管批次、异常账号筛选）  | `id`, `label`, `count?`, `deepLink`                                          | 通过宿主统一 `onOpenPlugin(id, deepLink)` 进入插件对应 Tab 或筛选态                |

`deepLink` 仅允许有界纯字符串路由键（如 `tab:queue`、`filter:failed`，长度 ≤ 96，字符集 `/^[a-zA-Z0-9._:-]+$/`），不得携带 URL、脚本或任意对象。

## 4. 全部 13 个第一方插件暴露项规划

> [!NOTE]
> 以下为各插件未来自行在各自源码中声明的目标清单；**宿主不会写死此映射表**。

| 插件                | 主行收起态徽标 (`badge`) | 展开后的暴露项 (`items`，≤ 6 条)                                                                                                                             |
| :------------------ | :----------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Vinted 商品监控** | 运行中任务数（如 `3`）   | **`toggle`**：各监控任务名称 + 开关（如 `Nike Vintage · 开启`、`Arc'teryx · 暂停`）<br>**`metric`**：今日命中数<br>**`action`**：全部暂停 / 全部恢复（可选） |
| **邮箱管理**        | 未读 / 待取码数          | **`toggle`**：定时收信总开关<br>**`action`**：立即收信<br>**`metric`**：异常邮箱 / 需重新授权数                                                              |
| **SIM8 接码**       | 等待验证码数             | **`metric`**：正在等待 SMS 号码数<br>**`metric`**：24h 内即将到期号码<br>**`link`**：直达待取码列表                                                          |
| **代理池**          | 可用节点数或可用率       | **`metric`**：可用 / 失效节点数<br>**`action`**：快速连通性检测<br>**`link`**：查看被 Profile 引用的代理                                                     |
| **Ecom Agent**      | 进行中任务数             | **`metric`**：运行中批次<br>**`link`**：待人工接管 / 待审查项（高亮 `warning`）<br>**`link`**：草稿与模板                                                    |
| **Vinted 账号池**   | 待处理异常数             | **`metric`**：需关注账号数<br>**`link`**：订单监控提醒<br>**`link`**：未绑定 Profile 的账号                                                                  |
| **VInted helper**   | —                        | **`metric`**：已保存地址数<br>**`link`**：打开面单提取                                                                                                       |
| **AI 生图**         | 队列中批次数             | **`metric`**：排队中 / 生成中任务<br>**`metric`**：失败需重试批次<br>**`link`**：直达任务队列                                                                |
| **商品管理**        | 待发布草稿数             | **`metric`**：待发布草稿<br>**`metric`**：已上架商品<br>**`link`**：直达草稿筛选                                                                             |
| **共享货源**        | 今日上新数               | **`metric`**：收藏货源数<br>**`action`**：立即同步目录<br>**`link`**：直达收藏列表                                                                           |
| **账号池**          | —                        | **`metric`**：平台总数 / 异常账号数<br>**`link`**：异常账号筛选                                                                                              |
| **虚拟卡**          | —                        | **`metric`**：可用卡 / 即将过期卡数<br>**`link`**：按 BIN 筛选                                                                                               |
| **窗口同步**        | 在线配对设备数           | **`metric`**：已配对在线设备<br>**`action`**：检查同步状态<br>**`link`**：打开设备配对                                                                       |

## 5. 交互、性能与安全边界

1. **按需轮询**：仅当「该插件处于展开态」**且**「窗口可见」**且**「当前位于插件域」时才启动 `pollIntervalMs` 轮询；收起、切域或窗口隐藏立即停止。
2. **展开态持久化**：在 `useSidebarPrefs` 中增加 `expandedPlugins: string[]`（按 `connectionId` / `spaceKey` 隔离，卸载时经 `forgetPlugin` 清理）。
3. **视觉克制**：展开区沿用 `Atrium` 细竖线树形缩进（左侧 `1px` `border-stroke-soft-200`），行高 `28px`，使用 UI Kit `Switch` / `Badge` / `Button`；单插件展开最多显示 `6` 条，超过则仅显示底部 `footerLabel` 引导进主页面。
4. **失败如实反馈**：
   - `summaryMethod` 调用失败时保留最近一次有效数据并显示轻量错误提示与重试按钮，不得把失败显示为「0 个任务」或「全部已暂停」；
   - `toggle` / `action` 调用失败时立即回滚开关状态并弹出结构化错误 Toast。
5. **权限与破坏性隔离**：侧栏 `actionMethods` 不允许触发卸载、删除业务数据、清空存储或付费操作；所有调用统一经 Rust `PluginHost` 校验权限与参数。
6. **发布顺序**：与导航图标协议一致，先升级宿主支持校验与渲染（未知可选字段兼容前不可直接下发），再逐插件声明 `ui.sidebarPanel` 并提升插件 `minCoreVersion`。

## 6. 分阶段实施顺序

1. **阶段 1（契约与宿主）**：扩展 `packages/plugin-sdk/src/ui.ts` 与测试、同步 `apps/desktop/src-tauri/src/core/plugin_host/manifest.rs` 与 `apps/desktop-v2/src/raccoon/plugins/api.ts`。
2. **阶段 2（通用渲染器）**：在 `apps/desktop-v2/src/raccoon/plugins/` 新增通用 `PluginSidebarPanel`（4 种原语渲染、按需轮询、乐观回滚、错误处理），接入 `PluginsDomainPanel.tsx`。
3. **阶段 3（标杆插件先行）**：优先接入 **Vinted 商品监控**（任务开关）、**邮箱管理**（定时收信开关 + 立即收信）和 **Ecom Agent**（待接管深链），验证交互节奏后再铺开其余 10 个插件。
