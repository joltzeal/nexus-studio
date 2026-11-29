# Raccoon 内置启动页：`chrome://raccoon`

日期：2026-11-24。状态：内核页待供应方实施；Raccoon 侧能力检测和回退已实现。

## 目标

- ShardX 内核注册新的 WebUI 主机 `chrome://raccoon`，作为未指定
  `settings.startUrl` 时的默认启动页。
- 地址栏必须显示 `chrome://raccoon`，不是本地 HTTP、`file://`、扩展页或
  `chrome://shardx` 的跳转别名。
- 页面离线可用，不加载远程脚本、图片、字体或统计。
- 用户显式填写 HTTP(S) 起始网址时仍以该网址启动，不被默认页覆盖。

## 当前阻塞

本机 157/158 内核只注册 `chrome://shardx`。其 Framework、资源包和命令行中
没有 `chrome://raccoon` 主机名、别名参数或可配置 WebUI 入口。Raccoon 能控制的
只有：

- 是否向引擎传位置参数 `<start_url>`；
- `fingerprint.json` 与 `Preferences` 中的普通浏览器设置；
- `--shardx-*` 启动开关。

这些都不能注册新的 `chrome://` scheme。用本地 HTTP 页面或在 Raccoon 中显示
`chrome://raccoon` 文案都属于冒充，不能满足验收。

## 内核能力声明

支持 `chrome://raccoon` 的内核必须在该版本的浏览器归档顶层附带
`raccoon-capabilities.json`：macOS 为 `<内核版本>/ShardX-Mac-arm64/`，
Windows 为 `<内核版本>/ShardX-Windows/`。它是引擎包的一部分，不是用户数据：

```json
{
  "schema": 1,
  "webuiHosts": ["raccoon"]
}
```

- `schema` 必须为 `1`；未知版本不得启用。
- `webuiHosts` 只写 host，不写 `chrome://` URL。
- 文件随内核归档提取，并随引擎版本目录一起替换；不能在旧内核上外挂文件
  冒充支持。
- 缺少文件、文件不是普通文件、超过 16 KiB、JSON 无效或 host 未声明时，
  Raccoon 必须回退到内核自己的启动页。
- 该声明只控制“是否请求已批准的内置页”，不是任意 WebUI 访问授权。

## 内核侧改动

1. 在 Chromium WebUI 注册表中增加 `raccoon` host，绑定专用
   `WebUIControllerFactory`，仅在 ShardX 品牌构建启用。
2. 新增 grit 资源目标与页面资源，HTML/CSS/JS 全部随 Framework 打包；禁止
   远程依赖，设置严格 CSP。
3. 将新标签页和空会话启动页指向 `chrome://raccoon`；用户显式传入位置参数
   或浏览器自身“On startup”设置优先。
4. 保持 `chrome://shardx` 可访问，避免已有书签、帮助链接和测试失效；是否
   保留旧页由内核供应方决定，但不能用重定向掩盖新 host 未注册。
5. 页面不暴露 bus token、文件路径、Raccoon UUID、代理凭据或原生命令入口。
   如未来需要动作，必须另立受限 WebUI message handler 契约并做来源校验。

## Raccoon 侧改动

- 已在 `shardx-sdk` 增加 `Runtime::supports_webui_host()`，只读取具体内核
  版本目录中的 `raccoon-capabilities.json`，不按版本号猜测。
- 空 `startUrl` 的 ShardBrowser Profile 会请求 `chrome://raccoon`；内核没有
  声明支持时不传该位置参数，继续使用内核自己的启动页。
- 原生表单继续只接受 HTTP(S) 显式起始网址；空值不传位置参数。
- 显式 HTTP(S) 起始网址始终优先，不会被 `chrome://raccoon` 覆盖。
- 不为该页面新增本地 HTTP 服务，也不把页面塞进 `--load-extension` 来伪造
  `chrome://` 地址。

## 验收

- macOS 与 Windows 各自用声明支持的内核启动空起始网址 Profile，地址栏为
  `chrome://raccoon`，断网重启仍能显示。
- 页面无远程请求；开发者工具 Network 面板为空或仅限允许的本地资源。
- 显式 `https://example.com` 起始网址仍直接打开目标页，不被默认页替换。
- 旧内核、未签名或被替换资源包必须被能力探测拒绝，不能以白屏冒充成功。
- 内核包版本、签名、资源 hash 和双平台结果记录在发布证据中。
