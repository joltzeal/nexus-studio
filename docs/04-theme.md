# 主题与交互规范

## 当前基线：desktop-v2 与 ShardX UI Kit（0.2）

在 `0.2` 阶段，`apps/desktop-v2` 已成为唯一桌面前端，统一采用 **ShardX UI Kit**（`@proxyshard/shardx-ui-kit`）设计系统；旧版 `0.1` 前端的 `apps/desktop/src/theme.css`、`legacy-pages.css`、根 `.dark` 类名切换与 shadcn/Radix Nova 组件变体已随 `apps/desktop/src` 一并退役（仅在文末保留简短历史说明供旧文档对照）。

核心样式与门禁文件边界如下：

| 文件 / 脚本                                        | 当前职责                                                                                                                                         |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/desktop-v2/ui-kit/src/styles/tokens.css`     | 角色化设计 token（画布/面板/浮层/描边/文字层级/语义状态色、圆角与间距常量）、`[data-theme="dark"]` 与 5 套双极性主题预设变体                     |
| `apps/desktop-v2/ui-kit/scripts/colors.source.mjs` | OKLCH 色彩唯一真源（含 `default / graphite / ocean / forest / sand` 5 套预设）；通过 `gen-colors.mjs --check`（`pnpm run check:colors`）校验一致 |
| `apps/desktop-v2/src/app/styles/index.css`         | 引入 Tailwind CSS 4 与 `@proxyshard/shardx-ui-kit/tokens.css`，定义工作台整数像素间距表与字体加载                                                |
| `apps/desktop-v2/src/app/styles/app.css`           | Tailwind 行内工具类无法表达的复合选择器、主题双色色板（`.theme-preset-swatch`）、弹簧过渡（`PeekPanel` / `Overview` 折叠）与阅读器局部排版       |
| `apps/desktop-v2/scripts/check-classes.mjs`        | 静态类名门禁（`pnpm run check:classes`）：拦截未定义间距步进、裸色值与违规样式写法                                                               |
| `apps/desktop-v2/scripts/check-contrast.mjs`       | 可访问性对比度门禁（`pnpm run check:contrast`）：校验全部 5 套预设 × 明暗极性 × 高对比度下各文字层级、状态色、底板与暗色浮层阶差                 |

业务组件与插件专用页面直接使用 ShardX UI Kit 组件与语义 token，禁止在业务 JSX 中硬编码原始十六进制色值或新建第二套全局样式体系。

## 原生窗口装饰与外观同步

`tauri.v2.conf.json` 为开发与构建统一声明 `com.raccoon.desktop` 主窗口样式：

- **macOS**：采用 `titleBarStyle: Overlay`、隐藏系统标题文字并固定原生红绿灯坐标，WebView 画布延伸至窗口顶部，主壳层通过 `shellPadClass()` 预留 `38px` 顶部内边距；顶部与工作台底板统一使用 `--bg-canvas`，不额外绘制独立深浅色标题条。空白处拖动与双击缩放由 `dragWindow.ts` 控制，按钮、输入框与弹层菜单不误触拖窗。Rust 在创建窗口前还会将编译期内嵌的 `tauri.v2.conf.json` 主窗口装饰同步写入 Tauri context，防止长驻开发 CLI 缓存旧配置导致双标题栏叠加。
- **Windows / Linux**：Rust `setup` 移除 `v2` 主窗口系统标题条，由前端挂载 `ShellWindowControls` 提供最小化、最大化/还原与关闭按钮；窗口关闭默认隐藏窗口并保留托盘/Dock 驻留，「设置 → 常规」提供带未保存更改守卫的主动退出动作。
- **`capabilities/window-chrome.json`**：仅向主窗口与自动化辅助窗口授予拖动、最小化、最大化切换与窗口主题同步权限。
- **明暗极性与多主题预设双维解耦**：根节点保持 `data-theme="light"` / `data-theme="dark"` 仅表达明暗极性（`@custom-variant dark`、`color-scheme`、原生标题栏同步与暗色 `.page-ground` 实底覆盖全部复用），通过 `data-theme-preset`（`default` / `graphite` / `ocean` / `forest` / `sand`，存于 `localStorage` 键 `shardx.themePreset`）叠加 5 套成对浅/深色角色调色板；`index.html` 声明 `<meta name="color-scheme" content="light dark">` 并在首屏内联脚本同步注入 `data-theme` 与 `data-theme-preset` 防止首帧闪烁。原生入口挂载 `NativeThemeSync` 将浅色/深色选择同步至原生窗口外观（跟随系统时调用 `setTheme(null)`），并通过 `storage` 事件在主窗口与 `syncPanel` / `fleet` 辅助悬浮窗间实时同步明暗模式与主题预设。可在「设置 → 外观」或 `Mod+K` 命令面板（`更换主题` / `切换主题风格`）切换。

## 色彩、字体与尺度规范

- **角色化色彩（Role Tokens）**：区分底板画布（`--bg-canvas`）、主面板表面（`bg-white-0` / surface）、抬升浮层（raised）、弱填充块（weak fill）、多级文本（strong / sub / soft / disabled）、描边（`stroke-soft-200` 等）以及语义状态色（success / warning / danger / info / neutral）。状态不单靠颜色区分，始终配合文案、图标或选中态标识。
- **本地打包字体**：正文使用随前端打包的 `Inter Variable`（`src/app/fonts/InterVariable.woff2`），等宽代码与标识使用 `@fontsource-variable/jetbrains-mono`（`JetBrains Mono Variable`），不依赖外部字体 CDN。
- **面板与圆角节奏**：窗口外圈与面板间距 `--gap-panel: 8px`；侧栏与主页面面板圆角 `--radius-panel: 12px`；面板内部列表/卡片块 `--radius-tile: 10px`；弹窗与浮层 `--radius-dialog` / `--radius-surface: 12px`；按钮、输入框、下拉与导航项 `--radius-control: 8px`；徽标与标签 `--radius-chip: 6px` / `4px`。页面左右内边距为 `--spacing-gutter: 16px`，单元格侧边距 `--spacing-cell: 12px`。
- **动效与无障碍**：侧栏与右侧 `PeekPanel`（420px / 360px）采用可中断 CSS 过渡（`--motion-spring` / `--ease-spring`），开启系统或设置中的“减少动态效果”（`@variant reduced`）时自动归零位移、仅保留原地淡入淡出或即时切换。键盘导航保留清晰焦点环（`--focus`），代码主动聚焦页面标题时通过 `data-pointer-focus` 避免鼠标点击出现多余外框。

## 工作台与插件页面统一布局

- **侧栏与多 Workspace**。顶部提供命令搜索（`Mod+K`）与主业务导航，底部固定 AI 助手、团队入口（按权限显示）、回收站、设置与 Workspace 切换器。中部通过 ShardX `SegmentControl` 切换「全部」「文件夹」「插件」，列表独立滚动。切换 Workspace 后回到「全部」，清空临时筛选和滚动位置。
  - 「全部」保留置顶 Profile、当前连接的文件夹与视图、可见插件的可折叠分组。文件夹与插件各显示最多 5 项，当前项超出前 5 项时占最后一位。「再显示」打开对应完整列表。图标栏也能通过省略号展开完整列表。
  - 「文件夹」按名称筛选，提供新建入口。「插件」按名称或 ID 筛选，沿用宿主目录、团队可见性、插件图标与徽标。筛选框中按 `↓` 聚焦首项、`Enter` 打开首项、`Esc` 清空。原生侧栏接受 Profile 拖放，拖到「文件夹」切换到完整列表后可继续拖到目标行。
- **主列表与相邻 Peek 面板**：全部配置、全局代理以及所有内置插件业务页（`src/pages/plugins/PluginLayout.tsx` 的 `PluginPageLayout`）共享一致骨架：`PageHeader` + `PageBody scroll={false}` + `ListColumn`（单行自适应搜索与紧凑筛选条，空间不足时局部横向滚动而不整行折行） + 浮动多选栏 `BulkBarFrame`（`ProfileBulkBar` / `ProxyBulkBar` / `PluginBulkBar`） + 右侧同级推挤式 `PeekPanel`（详情、属性编辑或通用 `@nexus/plugin-sdk/ui` 插件面板）。
- **渐进加载与反馈**：本地有界库存通过受控分页循环聚合成统一 `DataList`，远程或追加型数据流（邮箱、SIM8、共享货源、Vinted 监控）使用 `LoadMoreSentinel` 触底加载；瞬时复制/保存结果统一经 `ToastHost` 提示，需要持久核对的信息（如验证码常驻可复制通知、导出完整路径、逐行导入报告）保留在面板或通知区。

## 验证边界

静态类名检查（`check-classes.mjs`）、明暗对比度检查（`check-contrast.mjs`）、OKLCH 色彩同步检查（`gen-colors.mjs --check`）、窗口装饰权限/拖动单测与受控 IPC 前端检查均在 Node / 浏览器受控环境执行；它们不替代 macOS AppKit 红绿灯合成、Windows WebView2 无边框标题栏与双平台打包实机验收，实际执行记录见[质量与验证](09-quality-and-testing.md)。

## 0.1 退役历史说明

`0.1` 阶段使用的 `apps/desktop/src/theme.css`（纸白钴蓝 `#535efd` + 珊瑚/石墨/鸢尾强调色、根 `.dark` 类）、`apps/desktop/src/legacy-pages.css`、shadcn/Radix Nova 基础组件与 `PluginWorkspace` 外层卡片包装均已随 `apps/desktop/src` 退役删除，不再作为当前前端开发依据；旧页面交互存档仅见 [11 · 页面交互（0.1 历史参考）](11-demo-pages.md)。
