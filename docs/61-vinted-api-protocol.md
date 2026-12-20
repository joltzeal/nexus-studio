# Vinted 协议与 API 请求规范（US 站实测）

日期：2026-12-19。状态：基于真实已登录美国站账号（`www.vinted.com`）与 Profile 代理的只读实测整理。
本文档面向未来 **纯协议 + Session Cookie + 配置代理**（无需启动完整浏览器窗口）的数据采集与业务执行能力，明确区分**已实测验证的事实**与**待补充抓包的未知项**。

> 安全边界：本文档不包含任何真实 Cookie、JWT、代理账号密码或用户隐私数据。实际调用时，必须通过对应 Profile 绑定的代理发出（SOCKS5 须使用远程 DNS 解析 `socks5h://`），代理不可用时阻断请求，禁止回退本机直连。

---

## 1. 域名与基础设施架构

Vinted Web 端（美国站）拆分为三个核心 API 域，前端同源页面为 `https://www.vinted.com`，均位于 Cloudflare 后方且支持 HTTP/2：

| 域名                          | 职责                                                                        | 典型响应头                                                                          |
| ----------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `https://www.vinted.com`      | 主站 SSR 与核心 `/api/v2/*` 反向代理（用户信息、橱窗商品）                  | `server: cloudflare`, `etag`, `set-cookie`                                          |
| `https://core.www.vinted.com` | 核心业务后端直连域（与 `www.vinted.com/api/v2/*` 互通，提供卖家筛选计数等） | `server: cloudflare`, `etag`, `access-control-allow-origin: https://www.vinted.com` |
| `https://api.www.vinted.com`  | 微服务网关（站内会话、通知、钱包、银行卡、卖家徽章）                        | `server: cloudflare`, `access-control-allow-origin: https://www.vinted.com`         |

> 其他市场（`www.vinted.fr` / `www.vinted.co.uk` / `www.vinted.de` 等）的 `core.*` 与 `api.*` 域名规则待对应市场实机验证，当前禁止凭字符串硬推导非 US 站微服务域名。

---

## 2. 认证机制与 Session Cookie 生命周期

### 2.1 核心 Cookie 清单（实测于 `.www.vinted.com` / `.vinted.com`）

| Cookie 名称          | 作用域 Domain                              | 属性                                  | 生命周期（实测）      | 用途                                                                                                     |
| -------------------- | ------------------------------------------ | ------------------------------------- | --------------------- | -------------------------------------------------------------------------------------------------------- |
| `access_token_web`   | `.www.vinted.com`                          | `HttpOnly`, `Secure`, `SameSite=Lax`  | **3601 秒（1 小时）** | **核心认证凭证（PS256 JWT）**；前导点 `.www.vinted.com` 使其自动覆盖 `www` / `core.www` / `api.www` 三域 |
| `refresh_token_web`  | `.www.vinted.com`                          | `HttpOnly`, `Secure`, `SameSite=Lax`  | **604801 秒（7 天）** | 刷新过期 `access_token_web` 的 PS256 JWT（`purpose: "refresh"`）                                         |
| `_vinted_fr_session` | `.www.vinted.com` / `.core.www.vinted.com` | `HttpOnly`, `Secure`, `SameSite=Lax`  | 约 7 天               | Rails 服务端会话 Cookie（部分写接口 / CSRF 校验关联）                                                    |
| `v_udt`              | `.www.vinted.com`                          | `HttpOnly`, `Secure`                  | 长期                  | 用户设备令牌                                                                                             |
| `v_uid` / `v_sid`    | `core.www.vinted.com`                      | `HttpOnly`, `SameSite=Lax`            | 长期                  | 平台用户 ID / 会话标识                                                                                   |
| `anon_id`            | `www.vinted.com` / `core.www.vinted.com`   | `SameSite=Lax`                        | 长期                  | 36 位匿名 UUID（与请求头 `x-anon-id` 对应）                                                              |
| `cf_clearance`       | `.vinted.com`                              | `HttpOnly`, `Secure`, `SameSite=None` | 长期                  | Cloudflare 质询通行证                                                                                    |
| `__cf_bm`            | `.vinted.com`                              | `HttpOnly`, `Secure`                  | 约 30 分钟            | Cloudflare Bot Management 短期票据（响应 `Set-Cookie` 自动续期）                                         |
| `datadome`           | `.vinted.com`                              | `Secure`, `SameSite=Lax`              | 长期                  | DataDome 风控指纹 Cookie                                                                                 |

### 2.2 JWT 结构解析（`access_token_web` & `refresh_token_web`）

- 签名算法：`PS256`
- 签发者 `iss`：`vinted-iam-oauth`
- 受众 `aud`：`fr.core.api.vinted.com`
- `client_id`：`web`、`scope`：`user`
- `purpose`：`access`（1 小时）或 `refresh`（7 天）
- 关键载荷字段：`sub`（Vinted 用户 ID 字符串）、`account_id`、`anid`（对应 `anon_id`）、`cc`（国家码如 `US`）、`sid`、`iat`、`exp`

### 2.3 直连协议最小 Cookie 集（实测消融结果）

通过标准 `curl --http2 --proxy socks5h://<profile-proxy>` 在**不启动浏览器**的前提下实测：

| Cookie 组合                               | `www /users/current` | `www /wardrobe` | `core /wardrobe` | `api /messaging/inbox` | `api /bank_accounts` |
| ----------------------------------------- | -------------------- | --------------- | ---------------- | ---------------------- | -------------------- |
| 仅 `access_token_web`                     | **HTTP/2 200**       | **HTTP/2 200**  | **HTTP/2 200**   | **HTTP/2 200**         | **HTTP/2 200**       |
| `access_token_web` + `_vinted_fr_session` | **HTTP/2 200**       | **HTTP/2 200**  | **HTTP/2 200**   | **HTTP/2 200**         | **HTTP/2 200**       |
| 完整域名匹配 Cookie Jar                   | **HTTP/2 200**       | **HTTP/2 200**  | **HTTP/2 200**   | **HTTP/2 200**         | **HTTP/2 200**       |

**工程结论**：

1. 只读 GET 协议接口在 `access_token_web` 有效期内（1 小时），仅凭 `access_token_web` + Profile 同源 `socks5h://` 代理 + 标准浏览器请求头即可直连获取完整 JSON，无需启动浏览器窗口，也无需 `x-csrf-token`。
2. 实际生产建议维护完整的按域名隔离的 Cookie Jar（保留 `access_token_web`、`refresh_token_web`、`_vinted_fr_session`、`v_udt`、`anon_id`、`cf_clearance`、`datadome`、`__cf_bm`），并自动吸收服务端响应中的 `Set-Cookie`。
3. `www` 与 `core.www` 接口返回 `ETag`（例如 `W/"..."`），后续定时轮询可携带 `If-None-Match` 换取 `304 Not Modified`，显著降低带宽与风控压力。

---

## 3. 通用请求头规范

浏览器真实请求与直连协议建议统一携带以下请求头（与 Profile 指纹保持一致）：

```http
Accept: application/json, text/plain, */*
Accept-Language: en-US,en;q=0.9
locale: en-US
Origin: https://www.vinted.com
Referer: https://www.vinted.com/
User-Agent: <对应 Profile 指纹的 Chrome UA>
Sec-Fetch-Dest: empty
Sec-Fetch-Mode: cors
Sec-Fetch-Site: same-site
x-anon-id: <与 Cookie anon_id 一致的 UUID>
```

> 写操作（`POST` / `PUT` / `DELETE`）及部分核心接口还需携带 `x-csrf-token`（详见第 6 节待确认项）。

---

## 4. 已验证只读 API 接口清单

### 4.1 当前登录用户与账号状态

- **URL**：`GET https://www.vinted.com/api/v2/users/current`（亦支持 `https://core.www.vinted.com/api/v2/users/current`）
- **成功响应（HTTP 200）**：
  - `code`: `0`
  - `user.id`: 数字用户 ID（如 `3215485911`）
  - `user.login`: 用户名（如 `ps_victoire`）
  - `user.is_account_banned`: 布尔值（`true` 表示官方封禁）
  - `user.account_status`: 整数状态码（`0` 为正常）
  - `user.action_restriction`: 限制信息对象或 `null`
  - `user.item_count` / `user.total_items_count`: 在售/总商品数
  - `user.followers_count` / `user.feedback_count` / `user.feedback_reputation`: 粉丝、评价数与好评度
  - `user.currency`: 币种字符串（如 `"USD"`，注意字段名为 `currency` 而非 `currency_code`）
  - `user.country_code` / `user.country_iso_code`: 国家码
  - `user.profile_url` / `user.share_profile_url`: 注意 `profile_url` 可能为空字符串 `""`，此时应回退读取 `share_profile_url`（如 `https://www.vinted.com/member/3215485911-psvictoire`）

### 4.2 公开用户资料

- **URL**：`GET https://www.vinted.com/api/v2/users/{userId}`
- **成功响应（HTTP 200）**：结构与 `users/current` 基本一致，包含 `share_profile_url`、`item_count`、`followers_count`、`feedback_count`、`feedback_reputation`。

### 4.3 橱窗商品列表（分页）

- **URL**：`GET https://core.www.vinted.com/api/v2/wardrobe/{userId}/items?page={page}&per_page={perPage}`
  - 同路径在 `https://www.vinted.com/api/v2/wardrobe/{userId}/items` 同样可用。
  - 可选查询参数：`order=relevance` 等；`per_page` 实测 `20` 稳定返回。
- **成功响应（HTTP 200）**：
  - `code`: `0`
  - `pagination`: `{ current_page, total_pages, total_entries, per_page, time }`
  - `items[]` 标准字段（实测已验证）：
    - `id`（数字商品 ID）、`user_id`、`title`、`url`、`path`
    - `price`: `{ amount: "5.99", currency_code: "USD" }`（卖家售价）
    - `service_fee`: `{ amount: "1.0", currency_code: "USD" }`（买家保障服务费）
    - `total_item_price`: `{ amount: "6.99", currency_code: "USD" }`（买家实付总价）
    - `brand`（字符串，注意列表页为 `brand` 而非 `brand_title`）、`size`（字符串，可能为空 `""`）、`status`（成色文案，如 `"New without tags"`）
    - `view_count`（浏览数）、`favourite_count`（收藏数）
    - `is_draft`、`is_closed`、`is_reserved`、`is_hidden`、`is_processing`、`transaction_permitted`、`can_edit`、`can_push_up`、`promoted`、`item_closing_action`
    - `photos[]`: `{ id, image_no, width, height, url, full_size_url, is_main, thumbnails[] }`
    - `item_box`: `{ first_line, second_line, accessibility_label, item_id }`
- **注意**：橱窗列表响应中**不包含** `description`（完整描述）与 `catalog_id`（类目 ID）。

### 4.4 橱窗状态汇总计数

- **URL**：`GET https://core.www.vinted.com/api/v2/closet/seller_filters`
- **成功响应（HTTP 200）**：
  ```json
  {
    "code": 0,
    "filters": [
      { "name": "All", "count": 1 },
      { "name": "Active", "count": 1 },
      { "name": "Reserved", "count": 0 },
      { "name": "Hidden", "count": 0 },
      { "name": "Drafts", "count": 0 },
      { "name": "Sold", "count": 0 }
    ]
  }
  ```

### 4.5 站内会话列表与未读计数

- **未读会话数**：`GET https://api.www.vinted.com/messaging/main/users/unread_count`
  - 响应：`{ "unread_count": 0 }`
- **全部会话列表（含已读与未读）**：`GET https://api.www.vinted.com/messaging/main/inbox`
  - 可选参数：`per_page=20`、`cursor=<next_cursor>`
  - 成功响应（HTTP 200）：
    ```json
    {
      "available_filters": [
        { "label": "All", "type": "all" },
        { "label": "Orders: to do", "type": "orders_todo" }
      ],
      "conversations": [],
      "current_filters": ["all"],
      "current_sort": "recency",
      "is_served_from_search": true,
      "pagination": { "has_next": false, "has_prev": false },
      "pagination_temp": { "has_next": false, "has_prev": false, "next_cursor": "..." }
    }
    ```
  - **分页注意**：游标字段可能位于 `pagination.next_cursor` 或 `pagination_temp.next_cursor`，代码需同时兼容两者。
  - **重要区分**：网页端 `/inbox` 顶部展示的 Vinted 官方营销卡片（如 `"Pick up where you left off"`，URL 为 `/inbox/<base64>`）来自第三方 **Braze Content Cards**（`POST https://sdk.fra-01.braze.eu/api/v3/content_cards/sync`），并非买家/卖家真实会话，不计入 `messaging/main/inbox` 的 `conversations`。

### 4.6 站内通知列表与未读计数

- **未读通知数**：`GET https://api.www.vinted.com/inbox-notifications/v1/notifications/unread_count`
  - 响应：`{ "count": 0 }`
- **通知列表**：`GET https://api.www.vinted.com/inbox-notifications/v1/notifications?per_page=20`
  - 成功响应（HTTP 200）：`{ "code": 0, "notifications": [{ "id", "body", "entry_type", "is_read", "link", "photo", "small_photo_url", ... }], "pagination": ... }`

### 4.7 钱包余额

- **URL**：`GET https://api.www.vinted.com/ledger/wallet/balance`
- **已开通账号（HTTP 200）**：`{ "main": { "amount": "12.50", "currency_code": "USD" }, "escrow": { "amount": "0.00", "currency_code": "USD" } }`
- **未开通钱包账号（实测 HTTP 404）**：`{ "error_message": "Not Found" }` —— 属于正常业务状态（`not_activated`），不是掉登或封禁。

### 4.8 收款银行卡

- **URL**：`GET https://api.www.vinted.com/payments/public/api/bank_accounts`
- **成功响应（HTTP 200）**：`{ "bank_accounts": [...] }`（无卡时为空数组 `[]`）。敏感字段（持卡人姓名、卡号掩码、Routing Number）仅在受控链路中写入账号池，不进入日志或普通检查点。

### 4.9 卖家徽章进度

- **URL**：`GET https://api.www.vinted.com/seller_insights/api/v1/seller_badges?sellerID={userId}&timeZone=America/New_York`
- **注意**：`timeZone` 为必填查询参数，缺失返回 HTTP 400。
- **成功响应（HTTP 200）**：`{ "badges": [{ "type": "ACTIVE_LISTER", "progress": { "current": 0, "goal": 5 } }, ...] }`

---

## 5. 认证与错误响应矩阵（实测）

| 场景                         | 目标域                                     | HTTP 状态码   | 实测响应体                                                                                                 | 判定语义                                                     |
| ---------------------------- | ------------------------------------------ | ------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| 缺少 `access_token_web`      | `www.vinted.com/api/v2/users/current`      | `401`         | `{"code":100,"message":"Jeton d'authentification invalide","message_code":"invalid_authentication_token"}` | Token 缺失或过期（需先刷新 Token，**不能**直接判为彻底掉登） |
| `access_token_web` 无效/过期 | `www.vinted.com/api/v2/users/current`      | `401`         | `{"code":"UNAUTHORIZED","message":"Authorization failed."}`                                                | JWT 失效/过期（需用 `refresh_token_web` 刷新或等待页面续期） |
| 会话已登出/撤销              | `www.vinted.com/api/v2/users/current`      | `200/401/403` | `{"code":106,"message_code":"access_denied"}`                                                              | 明确掉登（`logged_out`）                                     |
| 缺少 `access_token_web`      | `api.www.vinted.com/messaging/main/inbox`  | `403`         | `{"code":"FORBIDDEN","message":"Access denied."}`                                                          | 微服务网关未认证（需检查 `access_token_web`）                |
| `access_token_web` 无效      | `api.www.vinted.com/messaging/main/inbox`  | `401`         | `{"code":"UNAUTHORIZED","message":"Authorization failed."}`                                                | 微服务网关 JWT 无效                                          |
| 路由不存在                   | `www.vinted.com/api/v2/*`                  | `404`         | HTML（`La page n'existe pas`）或 `{"code":104,"message_code":"not_found"}`                                 | 路径变更或资源不存在                                         |
| 钱包未开通                   | `api.www.vinted.com/ledger/wallet/balance` | `404`         | `{"error_message":"Not Found"}`                                                                            | 钱包未激活（`not_activated`）                                |
| 触发 Cloudflare / DataDome   | 任意域（常见于 HTML 商品页 `/items/{id}`） | `403` / `429` | HTML 含 `__cf_chl_rt_tk` / `captcha-delivery`                                                              | 风控拦截（`challenge`），立即中止且不绕过                    |
| SOCKS5 本地 DNS / 代理超时   | 任意域                                     | 传输异常      | `ERR_PROXY_*` / `ERR_SOCKS_*` / `curl (28)`                                                                | 代理故障；直连模式必须使用 `socks5h://` 走远程 DNS           |

---

## 6. 协议直连架构建议（100+ 账号规模）

基于本次实测，面向 100+ 账号的日常同步不应批量启动浏览器窗口，建议分层执行：

1. **轻量协议同步层（无浏览器）**：
   - 每个账号复用其绑定 Profile 的代理（`socks5h://` 或 `http://`）+ 本地持久化的 Session Cookie Jar（含 `access_token_web`、`refresh_token_web` 等）+ 对应 Profile UA。
   - 定时低频错峰轮询：`users/current` → `core.www/wardrobe` + `core.www/closet/seller_filters` → `api.www/messaging/main/inbox` → `api.www/ledger/wallet/balance` & `bank_accounts`。
   - 结合 `ETag` / `If-None-Match` 降低负载；单个请求毫秒至秒级完成，内存占用极低。
2. **浏览器兜底层（仅按需启动）**：
   - 仅当 `refresh_token_web` 7 天过期、首次登录、触发 Cloudflare/DataDome 质询，或需要执行页面养号/复杂写操作时，才唤醒单个浏览器窗口刷新会话并同步回写 Cookie Jar。

---

## 7. 待一起抓包确认的未知项

当前测试账号（`3215485911`）无历史订单、无买家会话且处于 `access_token_web` 有效期内，以下协议细节需后续在具备对应数据的测试账号上做一次只读抓包补全：

1. **Token 静默刷新接口**：当 1 小时 `access_token_web` 过期时，前端用 `refresh_token_web` 换取新 Token 的确切路径与方法（常见为 `POST https://www.vinted.com/web/api/auth/refresh` 或 `/oauth/token`），以及是否需要 `x-csrf-token` 与 `_vinted_fr_session`。
2. **真实会话条目结构、单会话消息流与回复接口**：
   - `GET https://api.www.vinted.com/messaging/main/inbox` 在存在真实买家/卖家会话时，单条 `conversations[i]` 的完整 JSON 字段（议价、关联商品、对方用户信息）。
   - 打开单个会话时拉取历史消息正文的接口路径（预计在 `https://api.www.vinted.com/messaging/main/conversations/{id}/...`）。
   - 发送回复消息的 `POST` 路径、请求体结构与必备头（`x-csrf-token` / 幂等键）。
3. **订单列表 API**：实测 `www.vinted.com/api/v2/my_orders` 与 `core.www.vinted.com/api/v2/my_orders` 均返回 404，需在有实际售出/购入订单的账号上打开 `/my_orders` 抓取真实订单列表接口路径与字段。
4. **商品详情 / 完整描述 API**：`wardrobe` 列表不返回 `description` 与 `catalog_id`，`/api/v2/items/{id}` 返回 404、`/api/v2/items/{id}/details` 返回 403 WAF；需抓取卖家点击“编辑商品”时的表单读取接口（预计如 `/api/v2/item_upload/items/{id}` 或 `core.www` 对应端点）以协议方式获取完整描述、类目与属性。
5. **发布商品 / 注册账号的协议可行性**：写接口对 `x-csrf-token`、DataDome 传感器与 TLS 指纹（JA3/JA4）的校验强度需实测后再决定走纯协议还是浏览器通道。
