//! Built-in payment gateway reachability & live browser form verification.
//!
//! Fast checks probe required/optional payment endpoints through the exact proxy
//! configured on a library proxy entry or Profile (manual, plugin, or direct) so
//! proxy-layer blocks such as HTTP `403` on `api.stripe.com` or SOCKS5 ruleset
//! `0x02` refusals are surfaced immediately without leaking proxy credentials.
//! Live checks optionally use CDP on running Chromium Profiles (`ShardBrowser`,
//! `CloakBrowser`, `BitBrowser`, `AliasMode` Chromium, `AdsPower`) to mount a
//! Stripe Payment Element in an isolated tab and capture `ready` / `loaderror`
//! and failed network requests.

use super::{
    browser::{
        local_api::{ProxyConfig, parse_proxy},
        provider::{BrowserError, BrowserProviderId, BrowserResult, ProxyMode},
        proxy_library::{ProxyEntry, ProxyKind, ProxyLibrary},
    },
    window_service::WindowService,
    window_store::{WindowRecord, now_seconds},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use futures_util::{SinkExt, StreamExt, stream};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    net::SocketAddr,
    sync::Arc,
    time::{Duration, Instant},
};
use tauri::State;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpStream, lookup_host},
    runtime::Builder,
};
use tokio_tungstenite::tungstenite::Message;

const MAX_BATCH_PROXIES: usize = 50;
const BATCH_CONCURRENCY: usize = 4;
const ENDPOINT_CONCURRENCY: usize = 2;
const PROBE_TIMEOUT: Duration = Duration::from_secs(6);
const HTTPS_PROBE_TIMEOUT: Duration = Duration::from_secs(8);
const DNS_LOOKUP_TIMEOUT: Duration = Duration::from_secs(4);
const RETRY_BACKOFF: Duration = Duration::from_millis(350);
const RETRY_BACKOFF_RATE_LIMIT: Duration = Duration::from_millis(600);
const LIVE_NAV_TIMEOUT: Duration = Duration::from_secs(12);
const LIVE_CDP_WAIT: Duration = Duration::from_secs(25);
/// Public Stripe documentation test publishable key (safe, client-side only).
const STRIPE_PUBLIC_TEST_KEY: &str = "pk_test_TYooMQauvdEDq54NiTphI7jx";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PaymentGateway {
    Stripe,
    Paypal,
    All,
}

impl PaymentGateway {
    pub(crate) fn parse(raw: Option<&str>) -> BrowserResult<Self> {
        match raw.unwrap_or("stripe").trim().to_ascii_lowercase().as_str() {
            "" | "stripe" => Ok(Self::Stripe),
            "paypal" => Ok(Self::Paypal),
            "all" => Ok(Self::All),
            _ => Err(BrowserError::new("invalid_config", "不支持的支付网关类型")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PaymentEndpointStatus {
    Ok,
    ProxyBlocked403,
    ProxyBlockedRuleset,
    ProxyAuthFailed,
    ProxyTunnelAborted,
    Timeout,
    Unreachable,
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaymentEndpointCheck {
    pub host: String,
    pub port: u16,
    pub role: String,
    pub required: bool,
    pub status: PaymentEndpointStatus,
    pub http_status: Option<u16>,
    pub socks_reply: Option<u8>,
    pub latency_ms: Option<u64>,
    pub detail: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PaymentVerdict {
    Pass,
    Blocked,
    AuthFailed,
    Failed,
    UnsupportedProviderProxy,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaymentProxyVerifyResult {
    pub proxy_id: String,
    pub proxy_name: String,
    pub proxy_kind: ProxyKind,
    pub proxy_address: String,
    pub gateway: PaymentGateway,
    pub verdict: PaymentVerdict,
    pub summary: String,
    pub checked_at: i64,
    pub endpoints: Vec<PaymentEndpointCheck>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaymentLiveFailure {
    pub url: String,
    pub error_text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaymentLiveCheck {
    pub ready: bool,
    pub load_error: Option<String>,
    pub duration_ms: u64,
    pub failed_requests: Vec<PaymentLiveFailure>,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaymentProfileVerifyResult {
    pub profile_id: String,
    pub profile_name: String,
    pub connection_id: String,
    pub provider_id: BrowserProviderId,
    pub proxy_mode: ProxyMode,
    pub proxy_label: String,
    pub gateway: PaymentGateway,
    pub mode: String,
    pub verdict: PaymentVerdict,
    pub summary: String,
    pub checked_at: i64,
    pub endpoints: Vec<PaymentEndpointCheck>,
    pub live: Option<PaymentLiveCheck>,
    pub supports_live_cdp: bool,
}

#[derive(Clone, Copy)]
struct GatewayEndpoint {
    host: &'static str,
    port: u16,
    role: &'static str,
    required: bool,
}

const STRIPE_ENDPOINTS: &[GatewayEndpoint] = &[
    GatewayEndpoint {
        host: "js.stripe.com",
        port: 443,
        role: "script",
        required: true,
    },
    GatewayEndpoint {
        host: "api.stripe.com",
        port: 443,
        role: "api",
        required: true,
    },
    GatewayEndpoint {
        host: "merchant-ui-api.stripe.com",
        port: 443,
        role: "checkout_api",
        required: true,
    },
    GatewayEndpoint {
        host: "checkout.stripe.com",
        port: 443,
        role: "checkout_page",
        required: false,
    },
    GatewayEndpoint {
        host: "m.stripe.com",
        port: 443,
        role: "telemetry",
        required: false,
    },
    GatewayEndpoint {
        host: "pay.google.com",
        port: 443,
        role: "wallet",
        required: false,
    },
];

const PAYPAL_ENDPOINTS: &[GatewayEndpoint] = &[
    GatewayEndpoint {
        host: "www.paypal.com",
        port: 443,
        role: "checkout_page",
        required: true,
    },
    GatewayEndpoint {
        host: "api-m.paypal.com",
        port: 443,
        role: "api",
        required: true,
    },
];

fn endpoints_for(gateway: PaymentGateway) -> Vec<GatewayEndpoint> {
    match gateway {
        PaymentGateway::Stripe => STRIPE_ENDPOINTS.to_vec(),
        PaymentGateway::Paypal => PAYPAL_ENDPOINTS.to_vec(),
        PaymentGateway::All => {
            let mut combined = STRIPE_ENDPOINTS.to_vec();
            combined.extend_from_slice(PAYPAL_ENDPOINTS);
            combined
        }
    }
}

fn format_authority(host: &str, port: u16) -> String {
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    if bare.contains(':') {
        format!("[{bare}]:{port}")
    } else {
        format!("{bare}:{port}")
    }
}

fn sanitize_detail(text: &str, config: Option<&ProxyConfig>) -> String {
    let mut cleaned = text.trim().to_owned();
    if let Some(cfg) = config {
        if !cfg.username.is_empty() {
            cleaned = cleaned.replace(&cfg.username, "<user>");
        }
        if !cfg.password.is_empty() {
            cleaned = cleaned.replace(&cfg.password, "<redacted>");
        }
    }
    cleaned
}

fn parse_http_connect_status(header_bytes: &[u8]) -> Option<u16> {
    let text = std::str::from_utf8(header_bytes).ok()?;
    let status_line = text.lines().next()?.trim();
    let rest = status_line.strip_prefix("HTTP/")?;
    let mut parts = rest.split_whitespace();
    let _version = parts.next()?;
    let code_str = parts.next()?;
    code_str.parse::<u16>().ok()
}

fn classify_socks5_reply(reply: u8) -> (PaymentEndpointStatus, &'static str) {
    match reply {
        0x00 => (PaymentEndpointStatus::Ok, "SOCKS5 隧道建立成功"),
        0x02 => (
            PaymentEndpointStatus::ProxyBlockedRuleset,
            "SOCKS5 代理规则拒绝连接（0x02 ruleset）",
        ),
        0x03 => (
            PaymentEndpointStatus::Unreachable,
            "SOCKS5 网络不可达（0x03）",
        ),
        0x04 => (
            PaymentEndpointStatus::Unreachable,
            "SOCKS5 目标主机不可达（0x04）",
        ),
        0x05 => (
            PaymentEndpointStatus::Unreachable,
            "SOCKS5 目标连接被拒（0x05）",
        ),
        0x06 => (PaymentEndpointStatus::Timeout, "SOCKS5 TTL 超时（0x06）"),
        _ => (PaymentEndpointStatus::Error, "SOCKS5 代理拒绝或不支持请求"),
    }
}

fn sort_ipv4_first(addrs: Vec<SocketAddr>) -> Vec<SocketAddr> {
    let mut ipv4 = Vec::new();
    let mut ipv6 = Vec::new();
    for addr in addrs {
        if addr.is_ipv4() {
            if !ipv4.contains(&addr) {
                ipv4.push(addr);
            }
        } else if !ipv6.contains(&addr) {
            ipv6.push(addr);
        }
    }
    ipv4.extend(ipv6);
    ipv4.truncate(3);
    ipv4
}

async fn resolve_proxy_addrs(config: Option<&ProxyConfig>) -> Vec<SocketAddr> {
    let Some(cfg) = config else {
        return Vec::new();
    };
    if !matches!(cfg.protocol.as_str(), "http" | "socks5" | "socks5h") {
        return Vec::new();
    }
    let authority = format_authority(&cfg.host, cfg.port);
    match tokio::time::timeout(DNS_LOOKUP_TIMEOUT, lookup_host(&authority)).await {
        Ok(Ok(iter)) => sort_ipv4_first(iter.collect()),
        _ => Vec::new(),
    }
}

async fn connect_proxy_tcp(
    resolved: Option<SocketAddr>,
    authority: &str,
) -> std::io::Result<TcpStream> {
    match resolved {
        Some(addr) => TcpStream::connect(addr).await,
        None => TcpStream::connect(authority).await,
    }
}

fn is_transient_status(status: PaymentEndpointStatus) -> bool {
    matches!(
        status,
        PaymentEndpointStatus::Timeout
            | PaymentEndpointStatus::ProxyTunnelAborted
            | PaymentEndpointStatus::Unreachable
    )
}

fn should_retry_check(check: &PaymentEndpointCheck) -> bool {
    is_transient_status(check.status) || matches!(check.http_status, Some(429 | 502 | 503 | 504))
}

fn select_retry_addr(
    resolved_addrs: &[SocketAddr],
    first_addr: Option<SocketAddr>,
) -> Option<SocketAddr> {
    resolved_addrs
        .iter()
        .skip(1)
        .find(|addr| first_addr.is_none_or(|first| addr.is_ipv4() == first.is_ipv4()))
        .copied()
        .or(first_addr)
}

async fn probe_http_proxy(
    config: &ProxyConfig,
    resolved_addr: Option<SocketAddr>,
    target: GatewayEndpoint,
) -> PaymentEndpointCheck {
    let started = Instant::now();
    let authority = format_authority(&config.host, config.port);
    let result = tokio::time::timeout(PROBE_TIMEOUT, async {
        let mut stream = connect_proxy_tcp(resolved_addr, &authority)
            .await
            .map_err(|err| format!("连接代理失败：{err}"))?;
        let target_authority = format_authority(target.host, target.port);
        let mut req = format!(
            "CONNECT {target_authority} HTTP/1.1\r\nHost: {target_authority}\r\nProxy-Connection: Keep-Alive\r\n"
        );
        if !config.username.is_empty() || !config.password.is_empty() {
            let token = STANDARD.encode(format!("{}:{}", config.username, config.password));
            req.push_str(&format!("Proxy-Authorization: Basic {token}\r\n"));
        }
        req.push_str("\r\n");
        stream
            .write_all(req.as_bytes())
            .await
            .map_err(|err| format!("发送 CONNECT 失败：{err}"))?;

        let mut buf = Vec::with_capacity(1024);
        let mut chunk = [0u8; 512];
        loop {
            let n = stream
                .read(&mut chunk)
                .await
                .map_err(|err| format!("读取代理响应失败：{err}"))?;
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&chunk[..n]);
            if buf.windows(4).any(|w| w == b"\r\n\r\n")
                || buf.windows(2).any(|w| w == b"\n\n")
                || buf.len() >= 4096
            {
                break;
            }
        }
        Ok::<Vec<u8>, String>(buf)
    })
    .await;

    let latency_ms = Some(started.elapsed().as_millis().max(1) as u64);
    match result {
        Err(_) => PaymentEndpointCheck {
            host: target.host.into(),
            port: target.port,
            role: target.role.into(),
            required: target.required,
            status: PaymentEndpointStatus::Timeout,
            http_status: None,
            socks_reply: None,
            latency_ms,
            detail: "HTTP CONNECT 超时".into(),
        },
        Ok(Err(message)) => PaymentEndpointCheck {
            host: target.host.into(),
            port: target.port,
            role: target.role.into(),
            required: target.required,
            status: PaymentEndpointStatus::Unreachable,
            http_status: None,
            socks_reply: None,
            latency_ms,
            detail: sanitize_detail(&message, Some(config)),
        },
        Ok(Ok(bytes)) => {
            if bytes.is_empty() {
                return PaymentEndpointCheck {
                    host: target.host.into(),
                    port: target.port,
                    role: target.role.into(),
                    required: target.required,
                    status: PaymentEndpointStatus::ProxyTunnelAborted,
                    http_status: None,
                    socks_reply: None,
                    latency_ms,
                    detail: "代理直接中断 CONNECT 连接（无 HTTP 状态）".into(),
                };
            }
            match parse_http_connect_status(&bytes) {
                Some(200) => PaymentEndpointCheck {
                    host: target.host.into(),
                    port: target.port,
                    role: target.role.into(),
                    required: target.required,
                    status: PaymentEndpointStatus::Ok,
                    http_status: Some(200),
                    socks_reply: None,
                    latency_ms,
                    detail: "HTTP 200 隧道建立成功".into(),
                },
                Some(403) => PaymentEndpointCheck {
                    host: target.host.into(),
                    port: target.port,
                    role: target.role.into(),
                    required: target.required,
                    status: PaymentEndpointStatus::ProxyBlocked403,
                    http_status: Some(403),
                    socks_reply: None,
                    latency_ms,
                    detail: "代理网关返回 HTTP 403 Forbidden，拦截了该支付域名".into(),
                },
                Some(407) => PaymentEndpointCheck {
                    host: target.host.into(),
                    port: target.port,
                    role: target.role.into(),
                    required: target.required,
                    status: PaymentEndpointStatus::ProxyAuthFailed,
                    http_status: Some(407),
                    socks_reply: None,
                    latency_ms,
                    detail: "代理认证失败（HTTP 407）".into(),
                },
                Some(code) => PaymentEndpointCheck {
                    host: target.host.into(),
                    port: target.port,
                    role: target.role.into(),
                    required: target.required,
                    status: PaymentEndpointStatus::Error,
                    http_status: Some(code),
                    socks_reply: None,
                    latency_ms,
                    detail: format!("代理返回 HTTP {code}"),
                },
                None => PaymentEndpointCheck {
                    host: target.host.into(),
                    port: target.port,
                    role: target.role.into(),
                    required: target.required,
                    status: PaymentEndpointStatus::ProxyTunnelAborted,
                    http_status: None,
                    socks_reply: None,
                    latency_ms,
                    detail: "代理返回的 CONNECT 响应格式无效".into(),
                },
            }
        }
    }
}

async fn probe_socks5_proxy(
    config: &ProxyConfig,
    resolved_addr: Option<SocketAddr>,
    target: GatewayEndpoint,
) -> PaymentEndpointCheck {
    let started = Instant::now();
    let authority = format_authority(&config.host, config.port);
    let has_auth = !config.username.is_empty() || !config.password.is_empty();
    let result =
        tokio::time::timeout(PROBE_TIMEOUT, async {
            if target.host.len() > 255 {
                return Err((
                    PaymentEndpointStatus::Error,
                    None,
                    "目标域名过长".to_owned(),
                ));
            }
            if config.username.len() > 255 || config.password.len() > 255 {
                return Err((
                    PaymentEndpointStatus::ProxyAuthFailed,
                    None,
                    "SOCKS5 用户名或密码过长".to_owned(),
                ));
            }
            let mut stream = connect_proxy_tcp(resolved_addr, &authority)
                .await
                .map_err(|err| {
                    (
                        PaymentEndpointStatus::Unreachable,
                        None,
                        format!("连接 SOCKS5 代理失败：{err}"),
                    )
                })?;

            let greeting = if has_auth {
                vec![0x05, 0x02, 0x00, 0x02]
            } else {
                vec![0x05, 0x01, 0x00]
            };
            stream.write_all(&greeting).await.map_err(|err| {
                (
                    PaymentEndpointStatus::Unreachable,
                    None,
                    format!("SOCKS5 握手发送失败：{err}"),
                )
            })?;
            let mut method_rep = [0u8; 2];
            stream.read_exact(&mut method_rep).await.map_err(|err| {
                (
                    PaymentEndpointStatus::ProxyTunnelAborted,
                    None,
                    format!("SOCKS5 握手响应读取失败：{err}"),
                )
            })?;
            if method_rep[0] != 0x05 {
                return Err((
                    PaymentEndpointStatus::Error,
                    None,
                    "代理不支持 SOCKS5 协议".to_owned(),
                ));
            }
            match method_rep[1] {
                0x00 => {}
                0x02 if has_auth => {
                    let user = config.username.as_bytes();
                    let pass = config.password.as_bytes();
                    let mut auth_req = Vec::with_capacity(3 + user.len() + pass.len());
                    auth_req.push(0x01);
                    auth_req.push(user.len() as u8);
                    auth_req.extend_from_slice(user);
                    auth_req.push(pass.len() as u8);
                    auth_req.extend_from_slice(pass);
                    stream.write_all(&auth_req).await.map_err(|err| {
                        (
                            PaymentEndpointStatus::ProxyAuthFailed,
                            None,
                            format!("SOCKS5 认证发送失败：{err}"),
                        )
                    })?;
                    let mut auth_rep = [0u8; 2];
                    stream.read_exact(&mut auth_rep).await.map_err(|err| {
                        (
                            PaymentEndpointStatus::ProxyAuthFailed,
                            None,
                            format!("SOCKS5 认证响应读取失败：{err}"),
                        )
                    })?;
                    if auth_rep[1] != 0x00 {
                        return Err((
                            PaymentEndpointStatus::ProxyAuthFailed,
                            None,
                            "SOCKS5 用户名或密码认证失败".to_owned(),
                        ));
                    }
                }
                0xFF | 0x02 => {
                    return Err((
                        PaymentEndpointStatus::ProxyAuthFailed,
                        None,
                        "SOCKS5 代理需要或拒绝认证方式".to_owned(),
                    ));
                }
                _ => {
                    return Err((
                        PaymentEndpointStatus::Error,
                        None,
                        "SOCKS5 返回未知认证方法".to_owned(),
                    ));
                }
            }

            // Always use ATYP = 0x03 (Domain Name) to match Chromium's remote DNS behavior
            // when configured with `--proxy-server=socks5://...`.
            let host_bytes = target.host.as_bytes();
            let mut connect_req = Vec::with_capacity(7 + host_bytes.len());
            connect_req.extend_from_slice(&[0x05, 0x01, 0x00, 0x03, host_bytes.len() as u8]);
            connect_req.extend_from_slice(host_bytes);
            connect_req.extend_from_slice(&target.port.to_be_bytes());
            stream.write_all(&connect_req).await.map_err(|err| {
                (
                    PaymentEndpointStatus::ProxyTunnelAborted,
                    None,
                    format!("发送 SOCKS5 CONNECT 失败：{err}"),
                )
            })?;

            let mut head = [0u8; 4];
            stream.read_exact(&mut head).await.map_err(|err| {
                (
                    PaymentEndpointStatus::ProxyTunnelAborted,
                    None,
                    format!("读取 SOCKS5 连接结果失败：{err}"),
                )
            })?;
            let reply = head[1];
            let (status, detail) = classify_socks5_reply(reply);
            Ok::<
                (PaymentEndpointStatus, Option<u8>, String),
                (PaymentEndpointStatus, Option<u8>, String),
            >((status, Some(reply), detail.to_owned()))
        })
        .await;

    let latency_ms = Some(started.elapsed().as_millis().max(1) as u64);
    match result {
        Err(_) => PaymentEndpointCheck {
            host: target.host.into(),
            port: target.port,
            role: target.role.into(),
            required: target.required,
            status: PaymentEndpointStatus::Timeout,
            http_status: None,
            socks_reply: None,
            latency_ms,
            detail: "SOCKS5 连接超时".into(),
        },
        Ok(Ok((status, reply, detail))) | Ok(Err((status, reply, detail))) => {
            PaymentEndpointCheck {
                host: target.host.into(),
                port: target.port,
                role: target.role.into(),
                required: target.required,
                status,
                http_status: None,
                socks_reply: reply,
                latency_ms,
                detail: sanitize_detail(&detail, Some(config)),
            }
        }
    }
}

async fn probe_via_reqwest(
    proxy_url: Option<&str>,
    config: Option<&ProxyConfig>,
    target: GatewayEndpoint,
) -> PaymentEndpointCheck {
    let started = Instant::now();
    let client_result = match proxy_url {
        Some(url) => reqwest::Proxy::all(url).and_then(|proxy| {
            reqwest::Client::builder()
                .proxy(proxy)
                .connect_timeout(Duration::from_secs(5))
                .timeout(HTTPS_PROBE_TIMEOUT)
                .redirect(reqwest::redirect::Policy::none())
                .build()
        }),
        None => reqwest::Client::builder()
            .no_proxy()
            .connect_timeout(Duration::from_secs(5))
            .timeout(HTTPS_PROBE_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build(),
    };
    let client = match client_result {
        Ok(client) => client,
        Err(err) => {
            return PaymentEndpointCheck {
                host: target.host.into(),
                port: target.port,
                role: target.role.into(),
                required: target.required,
                status: PaymentEndpointStatus::Error,
                http_status: None,
                socks_reply: None,
                latency_ms: Some(started.elapsed().as_millis().max(1) as u64),
                detail: sanitize_detail(&err.to_string(), config),
            };
        }
    };
    let url = format!("https://{}/", target.host);
    match client.head(&url).send().await {
        Ok(response) => PaymentEndpointCheck {
            host: target.host.into(),
            port: target.port,
            role: target.role.into(),
            required: target.required,
            status: PaymentEndpointStatus::Ok,
            http_status: Some(response.status().as_u16()),
            socks_reply: None,
            latency_ms: Some(started.elapsed().as_millis().max(1) as u64),
            detail: format!("HTTPS 可达（状态 {}）", response.status().as_u16()),
        },
        Err(err) => {
            let text = sanitize_detail(&err.to_string(), config);
            let lower = text.to_ascii_lowercase();
            let status = if err.is_timeout() || lower.contains("timed out") {
                PaymentEndpointStatus::Timeout
            } else if lower.contains("407") {
                PaymentEndpointStatus::ProxyAuthFailed
            } else if lower.contains("403") {
                PaymentEndpointStatus::ProxyBlocked403
            } else if err.is_connect() {
                PaymentEndpointStatus::Unreachable
            } else if lower.contains("unexpected eof")
                || lower.contains("connection reset")
                || lower.contains("broken pipe")
                || lower.contains("closed before message completed")
            {
                PaymentEndpointStatus::ProxyTunnelAborted
            } else {
                PaymentEndpointStatus::Error
            };
            PaymentEndpointCheck {
                host: target.host.into(),
                port: target.port,
                role: target.role.into(),
                required: target.required,
                status,
                http_status: None,
                socks_reply: None,
                latency_ms: Some(started.elapsed().as_millis().max(1) as u64),
                detail: text,
            }
        }
    }
}

async fn probe_endpoint_via_proxy(
    raw_url: Option<&str>,
    config: Option<&ProxyConfig>,
    resolved_addr: Option<SocketAddr>,
    target: GatewayEndpoint,
) -> PaymentEndpointCheck {
    match config {
        None => probe_via_reqwest(None, None, target).await,
        Some(cfg) => match cfg.protocol.as_str() {
            "http" => probe_http_proxy(cfg, resolved_addr, target).await,
            "socks5" | "socks5h" => probe_socks5_proxy(cfg, resolved_addr, target).await,
            "https" => probe_via_reqwest(raw_url, Some(cfg), target).await,
            _ => PaymentEndpointCheck {
                host: target.host.into(),
                port: target.port,
                role: target.role.into(),
                required: target.required,
                status: PaymentEndpointStatus::Error,
                http_status: None,
                socks_reply: None,
                latency_ms: None,
                detail: "不支持的代理协议".into(),
            },
        },
    }
}

async fn probe_endpoint_resilient(
    raw_url: Option<&str>,
    config: Option<&ProxyConfig>,
    resolved_addrs: &[SocketAddr],
    target: GatewayEndpoint,
) -> PaymentEndpointCheck {
    let first_addr = resolved_addrs.first().copied();
    let first = probe_endpoint_via_proxy(raw_url, config, first_addr, target).await;
    if !should_retry_check(&first) {
        return first;
    }
    let backoff = if first.http_status == Some(429) {
        RETRY_BACKOFF_RATE_LIMIT
    } else {
        RETRY_BACKOFF
    };
    tokio::time::sleep(backoff).await;
    let second_addr = select_retry_addr(resolved_addrs, first_addr);
    let mut second = probe_endpoint_via_proxy(raw_url, config, second_addr, target).await;
    if second.status == PaymentEndpointStatus::Ok {
        second.detail = format!("{}（重试后通过）", second.detail);
    }
    second
}

async fn probe_gateway_endpoints(
    raw_url: Option<&str>,
    config: Option<&ProxyConfig>,
    gateway: PaymentGateway,
) -> Vec<PaymentEndpointCheck> {
    let resolved_addrs = resolve_proxy_addrs(config).await;
    let targets = endpoints_for(gateway);
    stream::iter(targets)
        .map(|target| {
            let addrs = &resolved_addrs;
            async move { probe_endpoint_resilient(raw_url, config, addrs, target).await }
        })
        .buffered(ENDPOINT_CONCURRENCY)
        .collect::<Vec<_>>()
        .await
}

fn summarize_endpoints(
    gateway: PaymentGateway,
    endpoints: &[PaymentEndpointCheck],
) -> (PaymentVerdict, String) {
    let required: Vec<&PaymentEndpointCheck> =
        endpoints.iter().filter(|item| item.required).collect();
    if required
        .iter()
        .any(|item| item.status == PaymentEndpointStatus::ProxyAuthFailed)
    {
        return (
            PaymentVerdict::AuthFailed,
            "代理账号或密码认证失败（HTTP 407 / SOCKS5 认证被拒）".into(),
        );
    }
    let blocked: Vec<&str> = required
        .iter()
        .filter(|item| {
            matches!(
                item.status,
                PaymentEndpointStatus::ProxyBlocked403 | PaymentEndpointStatus::ProxyBlockedRuleset
            )
        })
        .map(|item| item.host.as_str())
        .collect();
    if !blocked.is_empty() {
        return (
            PaymentVerdict::Blocked,
            format!(
                "代理网关拦截了核心支付域名：{}（HTTP 403 / SOCKS5 0x02）",
                blocked.join("、")
            ),
        );
    }
    let failed_req: Vec<&str> = required
        .iter()
        .filter(|item| item.status != PaymentEndpointStatus::Ok)
        .map(|item| item.host.as_str())
        .collect();
    if !failed_req.is_empty() {
        return (
            PaymentVerdict::Failed,
            format!("核心支付域名连接失败：{}", failed_req.join("、")),
        );
    }
    let optional_issues: Vec<&str> = endpoints
        .iter()
        .filter(|item| !item.required && item.status != PaymentEndpointStatus::Ok)
        .map(|item| item.host.as_str())
        .collect();
    let gw_label = match gateway {
        PaymentGateway::Stripe => "Stripe",
        PaymentGateway::Paypal => "PayPal",
        PaymentGateway::All => "Stripe / PayPal",
    };
    if optional_issues.is_empty() {
        (
            PaymentVerdict::Pass,
            format!("{gw_label} 核心与辅助支付域名全部可达"),
        )
    } else {
        (
            PaymentVerdict::Pass,
            format!(
                "{gw_label} 核心支付域名可达（部分可选域名未通：{}）",
                optional_issues.join("、")
            ),
        )
    }
}

async fn verify_proxy_entry(
    entry: &ProxyEntry,
    gateway: PaymentGateway,
) -> BrowserResult<PaymentProxyVerifyResult> {
    let raw_url = entry.connection_url()?;
    let config = parse_proxy(&raw_url)?;
    let endpoints = probe_gateway_endpoints(Some(&raw_url), Some(&config), gateway).await;
    let (verdict, summary) = summarize_endpoints(gateway, &endpoints);
    Ok(PaymentProxyVerifyResult {
        proxy_id: entry.id.clone(),
        proxy_name: entry.name.clone(),
        proxy_kind: entry.kind.clone(),
        proxy_address: format_authority(&config.host, config.port),
        gateway,
        verdict,
        summary,
        checked_at: now_seconds(),
        endpoints,
    })
}

async fn cdp_send_wait(
    socket: &mut tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<TcpStream>>,
    next_id: &mut u64,
    session_id: Option<&str>,
    method: &str,
    params: Value,
    failed_requests: &mut Vec<PaymentLiveFailure>,
) -> BrowserResult<Value> {
    *next_id += 1;
    let id = *next_id;
    let mut payload = json!({
        "id": id,
        "method": method,
        "params": params,
    });
    if let Some(sid) = session_id {
        payload["sessionId"] = json!(sid);
    }
    socket
        .send(Message::Text(payload.to_string()))
        .await
        .map_err(|_| BrowserError::new("unavailable", "发送浏览器 CDP 调试命令失败"))?;

    let deadline = tokio::time::Instant::now() + Duration::from_secs(12);
    loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            return Err(BrowserError::new("timeout", "浏览器 CDP 调试响应超时"));
        }
        let frame = tokio::time::timeout(remaining, socket.next())
            .await
            .map_err(|_| BrowserError::new("timeout", "浏览器 CDP 调试响应超时"))?
            .ok_or_else(|| BrowserError::new("unavailable", "浏览器调试连接已关闭"))?
            .map_err(|_| BrowserError::new("unavailable", "读取浏览器调试消息失败"))?;
        let Message::Text(text) = frame else {
            continue;
        };
        let value: Value = serde_json::from_str(&text)
            .map_err(|_| BrowserError::new("unavailable", "浏览器返回的 CDP 消息格式无效"))?;
        if value.get("method").and_then(Value::as_str) == Some("Network.loadingFailed")
            && let Some(params) = value.get("params")
        {
            record_loading_failure(params, failed_requests);
        }
        if value.get("id").and_then(Value::as_u64) == Some(id) {
            if let Some(err) = value
                .get("error")
                .and_then(|e| e.get("message"))
                .and_then(Value::as_str)
            {
                return Err(BrowserError::new("unavailable", err));
            }
            return Ok(value.get("result").cloned().unwrap_or(Value::Null));
        }
    }
}

fn record_loading_failure(params: &Value, out: &mut Vec<PaymentLiveFailure>) {
    let Some(doc_url) = params.get("documentURL").and_then(Value::as_str) else {
        return;
    };
    if !doc_url.contains("stripe")
        && !doc_url.contains("pay.google.com")
        && !doc_url.contains("paypal")
    {
        return;
    }
    let error_text = params
        .get("errorText")
        .and_then(Value::as_str)
        .unwrap_or("net::ERR_FAILED");
    if out.len() < 32 {
        out.push(PaymentLiveFailure {
            url: doc_url.to_owned(),
            error_text: error_text.to_owned(),
        });
    }
}

async fn resolve_browser_ws_url(ws_url: &str, http_url: &str) -> BrowserResult<String> {
    if ws_url.contains("/devtools/browser/") {
        return Ok(ws_url.to_owned());
    }
    let version_url = format!("{}/json/version", http_url.trim_end_matches('/'));
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(3))
        .build()
        .map_err(|_| BrowserError::new("unavailable", "无法初始化本机 CDP 请求"))?;
    let info: Value = client
        .get(&version_url)
        .send()
        .await
        .map_err(|_| BrowserError::new("unavailable", "无法读取运行中浏览器的 CDP 端口信息"))?
        .json()
        .await
        .map_err(|_| BrowserError::new("unavailable", "浏览器 CDP 版本信息无效"))?;
    info.get("webSocketDebuggerUrl")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| BrowserError::new("unavailable", "浏览器未返回全局调试 WebSocket 地址"))
}

async fn verify_profile_live_cdp(ws_url: &str, http_url: &str) -> BrowserResult<PaymentLiveCheck> {
    let started = Instant::now();
    let browser_ws = resolve_browser_ws_url(ws_url, http_url).await?;
    let (mut socket, _) = tokio_tungstenite::connect_async(&browser_ws)
        .await
        .map_err(|_| BrowserError::new("unavailable", "无法连接运行中浏览器的 CDP 端口"))?;

    let mut next_id = 0_u64;
    let mut request_urls: std::collections::HashMap<String, String> =
        std::collections::HashMap::new();
    let mut failed_requests: Vec<PaymentLiveFailure> = Vec::new();
    let created = cdp_send_wait(
        &mut socket,
        &mut next_id,
        None,
        "Target.createTarget",
        json!({ "url": "about:blank" }),
        &mut failed_requests,
    )
    .await?;
    let target_id = created["targetId"]
        .as_str()
        .ok_or_else(|| BrowserError::new("unavailable", "浏览器未能创建验证标签页"))?
        .to_owned();

    let run = async {
        let attached = cdp_send_wait(
            &mut socket,
            &mut next_id,
            None,
            "Target.attachToTarget",
            json!({ "targetId": &target_id, "flatten": true }),
            &mut failed_requests,
        )
        .await?;
        let session_id = attached["sessionId"]
            .as_str()
            .ok_or_else(|| BrowserError::new("unavailable", "无法附着到验证标签页"))?
            .to_owned();

        let _ = cdp_send_wait(
            &mut socket,
            &mut next_id,
            Some(&session_id),
            "Network.enable",
            json!({}),
            &mut failed_requests,
        )
        .await?;
        let _ = cdp_send_wait(
            &mut socket,
            &mut next_id,
            Some(&session_id),
            "Page.enable",
            json!({}),
            &mut failed_requests,
        )
        .await?;
        let _ = cdp_send_wait(
            &mut socket,
            &mut next_id,
            Some(&session_id),
            "Runtime.enable",
            json!({}),
            &mut failed_requests,
        )
        .await?;

        // Navigate inside the attached session and wait for both the Page.navigate response
        // and DOM readiness in a single event loop so fast cached loads never miss the event
        // and slow proxies cannot commit later and wipe our harness.
        next_id += 1;
        let nav_id = next_id;
        let nav_req = json!({
            "id": nav_id,
            "sessionId": &session_id,
            "method": "Page.navigate",
            "params": { "url": "https://example.com/" },
        });
        socket
            .send(Message::Text(nav_req.to_string()))
            .await
            .map_err(|_| BrowserError::new("unavailable", "发送浏览器 CDP 导航命令失败"))?;

        let nav_deadline = tokio::time::Instant::now() + LIVE_NAV_TIMEOUT;
        let mut nav_ack = false;
        let mut nav_committed = false;
        let mut nav_loaded = false;
        while !(nav_ack && nav_loaded) {
            let rem = nav_deadline.saturating_duration_since(tokio::time::Instant::now());
            if rem.is_zero() {
                break;
            }
            let frame = match tokio::time::timeout(rem, socket.next()).await {
                Ok(Some(Ok(frame))) => frame,
                Ok(Some(Err(_))) | Ok(None) => {
                    return Err(BrowserError::new("unavailable", "浏览器调试连接中断"));
                }
                Err(_) => break,
            };
            let text = match frame {
                Message::Text(text) => text,
                Message::Close(_) => {
                    return Err(BrowserError::new("unavailable", "浏览器调试连接中断"));
                }
                _ => continue,
            };
            let Ok(value) = serde_json::from_str::<Value>(&text) else {
                continue;
            };
            if value.get("id").and_then(Value::as_u64) == Some(nav_id) {
                if let Some(err) = value
                    .get("error")
                    .and_then(|e| e.get("message"))
                    .and_then(Value::as_str)
                {
                    return Err(BrowserError::new("unavailable", err));
                }
                if let Some(nav_err) = value
                    .pointer("/result/errorText")
                    .and_then(Value::as_str)
                    && !nav_err.is_empty()
                {
                    return Err(BrowserError::new(
                        "unavailable",
                        format!("隔离测试页加载失败：{nav_err}"),
                    ));
                }
                nav_ack = true;
                continue;
            }
            if value.get("sessionId").and_then(Value::as_str) != Some(session_id.as_str()) {
                continue;
            }
            if let Some(method) = value.get("method").and_then(Value::as_str) {
                if method == "Page.frameNavigated"
                    && value.pointer("/params/frame/parentId").is_none()
                    && value
                        .pointer("/params/frame/url")
                        .and_then(Value::as_str)
                        .is_some_and(|url| url.starts_with("https://example.com"))
                {
                    nav_committed = true;
                } else if matches!(method, "Page.domContentEventFired" | "Page.loadEventFired")
                    && (nav_committed || nav_ack)
                {
                    nav_loaded = true;
                }
            }
        }
        if !nav_committed && !nav_loaded {
            return Err(BrowserError::new(
                "timeout",
                "隔离测试页加载超时（12s），当前代理可能不可用或过慢",
            ));
        }

        let harness = format!(
            r#"(() => {{
                window.__raccoonPayState = {{ done: false, ready: false, error: null }};
                try {{
                    document.body.innerHTML = '<div style="font-family:system-ui;max-width:440px;margin:32px auto;padding:16px"><h3>Raccoon Stripe Form Check</h3><div id="raccoon-pe"></div></div>';
                    const script = document.createElement('script');
                    script.src = 'https://js.stripe.com/v3/';
                    script.onload = () => {{
                        try {{
                            const stripe = window.Stripe({key:?});
                            const elements = stripe.elements({{ mode: 'payment', amount: 1099, currency: 'usd' }});
                            const el = elements.create('payment');
                            el.on('ready', () => {{
                                window.__raccoonPayState = {{ done: true, ready: true, error: null }};
                            }});
                            el.on('loaderror', (ev) => {{
                                const err = ev && ev.error ? ev.error : ev;
                                window.__raccoonPayState = {{
                                    done: true,
                                    ready: false,
                                    error: (err && (err.message || err.code)) || 'Stripe loaderror'
                                }};
                            }});
                            el.mount('#raccoon-pe');
                        }} catch (err) {{
                            window.__raccoonPayState = {{
                                done: true,
                                ready: false,
                                error: err && err.message ? err.message : String(err)
                            }};
                        }}
                    }};
                    script.onerror = () => {{
                        window.__raccoonPayState = {{
                            done: true,
                            ready: false,
                            error: '无法加载 https://js.stripe.com/v3/'
                        }};
                    }};
                    document.head.appendChild(script);
                }} catch (err) {{
                    window.__raccoonPayState = {{
                        done: true,
                        ready: false,
                        error: err && err.message ? err.message : String(err)
                    }};
                }}
                return true;
            }})()"#,
            key = STRIPE_PUBLIC_TEST_KEY
        );

        let _ = cdp_send_wait(
            &mut socket,
            &mut next_id,
            Some(&session_id),
            "Runtime.evaluate",
            json!({ "expression": harness, "returnByValue": true }),
            &mut failed_requests,
        )
        .await?;

        let deadline = tokio::time::Instant::now() + LIVE_CDP_WAIT;
        let mut ready = false;
        let load_error: Option<String>;
        let mut poll_tick = tokio::time::interval(Duration::from_millis(450));
        let mut last_poll_id = 0_u64;

        loop {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                load_error = Some("等待 Stripe Payment Element 就绪超时（25s）".into());
                break;
            }
            tokio::select! {
                _ = poll_tick.tick() => {
                    next_id += 1;
                    last_poll_id = next_id;
                    let req = json!({
                        "id": last_poll_id,
                        "sessionId": &session_id,
                        "method": "Runtime.evaluate",
                        "params": {
                            "expression": "window.__raccoonPayState",
                            "returnByValue": true,
                        }
                    });
                    if socket.send(Message::Text(req.to_string())).await.is_err() {
                        load_error = Some("浏览器调试通道已断开".into());
                        break;
                    }
                }
                maybe_frame = socket.next() => {
                    let text = match maybe_frame {
                        Some(Ok(Message::Text(text))) => text,
                        Some(Ok(Message::Close(_))) | Some(Err(_)) | None => {
                            load_error = Some("浏览器调试连接中断".into());
                            break;
                        }
                        Some(Ok(_)) => continue,
                    };
                    let Ok(value) = serde_json::from_str::<Value>(&text) else {
                        continue;
                    };
                    if let Some(method) = value.get("method").and_then(Value::as_str)
                        && let Some(params) = value.get("params")
                    {
                        if method == "Network.requestWillBeSent"
                            && let (Some(req_id), Some(url)) = (
                                params.get("requestId").and_then(Value::as_str),
                                params.pointer("/request/url").and_then(Value::as_str),
                            )
                        {
                            if request_urls.len() < 512 {
                                request_urls.insert(req_id.to_owned(), url.to_owned());
                            }
                        } else if method == "Network.loadingFailed" {
                            let req_id = params.get("requestId").and_then(Value::as_str).unwrap_or("");
                            let url = request_urls
                                .get(req_id)
                                .cloned()
                                .unwrap_or_else(|| "(unknown url)".into());
                            let error_text = params
                                .get("errorText")
                                .and_then(Value::as_str)
                                .unwrap_or("net::ERR_FAILED")
                                .to_owned();
                            if (url.contains("stripe") || url.contains("pay.google.com") || url.contains("paypal"))
                                && failed_requests.len() < 32
                            {
                                failed_requests.push(PaymentLiveFailure { url, error_text });
                            }
                        }
                    }
                    if value.get("id").and_then(Value::as_u64) == Some(last_poll_id)
                        && let Some(state) = value.pointer("/result/result/value")
                        && state.get("done").and_then(Value::as_bool) == Some(true)
                    {
                        ready = state.get("ready").and_then(Value::as_bool) == Some(true);
                        load_error = state
                            .get("error")
                            .and_then(Value::as_str)
                            .map(str::to_owned);
                        break;
                    }
                }
            }
        }

        let duration_ms = started.elapsed().as_millis().max(1) as u64;
        let summary = if ready {
            "运行中浏览器已成功挂载 Stripe Payment Element 表单".into()
        } else if !failed_requests.is_empty() {
            format!(
                "浏览器内 Stripe 表单挂载失败（检测到 {} 个失败网络请求）",
                failed_requests.len()
            )
        } else {
            load_error
                .clone()
                .unwrap_or_else(|| "浏览器内 Stripe 表单未能就绪".into())
        };
        Ok::<PaymentLiveCheck, BrowserError>(PaymentLiveCheck {
            ready,
            load_error,
            duration_ms,
            failed_requests,
            summary,
        })
    }
    .await;

    let mut close_failures = Vec::new();
    let _ = cdp_send_wait(
        &mut socket,
        &mut next_id,
        None,
        "Target.closeTarget",
        json!({ "targetId": &target_id }),
        &mut close_failures,
    )
    .await;
    run
}

fn supports_live_cdp(provider: BrowserProviderId) -> bool {
    matches!(
        provider,
        BrowserProviderId::ShardBrowser
            | BrowserProviderId::CloakBrowser
            | BrowserProviderId::BitBrowser
            | BrowserProviderId::AdsPower
            | BrowserProviderId::AliasMode
    )
}

fn proxy_label_for(service: &WindowService, record: &WindowRecord) -> String {
    match record.proxy_mode {
        ProxyMode::Direct => "直连".into(),
        ProxyMode::Provider => "厂商内置代理".into(),
        ProxyMode::Manual => {
            if let Some(id) = record.proxy_id.as_deref()
                && let Ok(entry) = ProxyLibrary::new(service.store.database_path()).get(id)
            {
                let name = if entry.name.trim().is_empty() {
                    format!("{}:{}", entry.host, entry.port)
                } else {
                    entry.name
                };
                format!("代理库 / {name}")
            } else if let Some(raw) = record.proxy.as_deref()
                && let Ok(parsed) = parse_proxy(raw)
            {
                format!("手动代理 / {}", format_authority(&parsed.host, parsed.port))
            } else {
                "手动代理".into()
            }
        }
        ProxyMode::Plugin => {
            let plugin = record.proxy_plugin.as_deref().unwrap_or("代理插件");
            match record.proxy_endpoint {
                Some(ep) => format!("代理插件 / {plugin} #{ep}"),
                None => format!("代理插件 / {plugin}"),
            }
        }
    }
}

pub(crate) fn verify_proxies(
    service: &WindowService,
    proxy_ids: Vec<String>,
    gateway: PaymentGateway,
) -> BrowserResult<Vec<PaymentProxyVerifyResult>> {
    if proxy_ids.is_empty() || proxy_ids.len() > MAX_BATCH_PROXIES {
        return Err(BrowserError::new(
            "invalid_config",
            "每次支付验证需选择 1 至 50 条代理",
        ));
    }
    let lib = ProxyLibrary::new(service.store.database_path());
    let mut entries = Vec::with_capacity(proxy_ids.len());
    for id in proxy_ids {
        entries.push(lib.get(&id)?);
    }
    let runtime = Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .map_err(|_| BrowserError::new("payment_verify_failed", "无法初始化支付验证运行时"))?;
    runtime.block_on(async move {
        let mut results: Vec<PaymentProxyVerifyResult> = stream::iter(entries)
            .map(|entry| async move { verify_proxy_entry(&entry, gateway).await })
            .buffer_unordered(BATCH_CONCURRENCY)
            .collect::<Vec<_>>()
            .await
            .into_iter()
            .collect::<BrowserResult<Vec<_>>>()?;
        // Preserve selection order isn't critical for map, but stable name sort keeps UI tidy.
        results.sort_by(|a, b| a.proxy_name.cmp(&b.proxy_name));
        Ok(results)
    })
}

pub(crate) fn verify_profile(
    service: &WindowService,
    connection_id: &str,
    profile_id: &str,
    gateway: PaymentGateway,
    mode: &str,
) -> BrowserResult<PaymentProfileVerifyResult> {
    if mode != "fast" && mode != "live" {
        return Err(BrowserError::new("invalid_config", "不支持的验证模式"));
    }
    let record = service
        .store
        .get(profile_id)
        .map_err(|_| BrowserError::new("profile_missing", "Profile 不存在"))?;
    if record.binding.connection_id != connection_id {
        return Err(BrowserError::new(
            "scope_mismatch",
            "Profile 不属于当前 Workspace",
        ));
    }
    if record.protected {
        return Err(BrowserError::new(
            "password_required",
            "请先解锁或移除此 Profile 的密码保护再执行支付验证",
        ));
    }
    let live_supported = supports_live_cdp(record.binding.provider_id);
    let proxy_label = proxy_label_for(service, &record);

    if record.proxy_mode == ProxyMode::Provider && mode == "fast" {
        return Ok(PaymentProfileVerifyResult {
            profile_id: record.id,
            profile_name: record.name,
            connection_id: record.binding.connection_id,
            provider_id: record.binding.provider_id,
            proxy_mode: record.proxy_mode,
            proxy_label,
            gateway,
            mode: mode.into(),
            verdict: PaymentVerdict::UnsupportedProviderProxy,
            summary: "该外部环境使用厂商内置代理，无法离线读取凭据；请启动该 Profile 后使用「浏览器表单实测」".into(),
            checked_at: now_seconds(),
            endpoints: Vec::new(),
            live: None,
            supports_live_cdp: live_supported,
        });
    }

    let (fast_url, fast_config) = if record.proxy_mode == ProxyMode::Provider {
        (None, None)
    } else {
        let resolved = service.resolve_proxy_for_record(&record)?;
        match resolved.connection_url {
            Some(url) => {
                let parsed = parse_proxy(&url)?;
                (Some(url), Some(parsed))
            }
            None => (None, None),
        }
    };

    let cdp = if mode == "live" {
        if !live_supported {
            return Err(BrowserError::unsupported(
                "当前浏览器引擎不支持 CDP 自动表单实测",
            ));
        }
        Some(service.cdp_info(connection_id, profile_id)?)
    } else {
        None
    };

    let runtime = Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| BrowserError::new("payment_verify_failed", "无法初始化支付验证运行时"))?;

    let (endpoints, live) = runtime.block_on(async {
        let endpoints = if record.proxy_mode == ProxyMode::Provider {
            Vec::new()
        } else {
            probe_gateway_endpoints(fast_url.as_deref(), fast_config.as_ref(), gateway).await
        };
        let live = match cdp {
            Some(info) => {
                Some(verify_profile_live_cdp(&info.web_socket_debugger_url, &info.http_url).await?)
            }
            None => None,
        };
        Ok::<_, BrowserError>((endpoints, live))
    })?;

    let (verdict, summary) = if let Some(live_result) = &live {
        if live_result.ready {
            (PaymentVerdict::Pass, live_result.summary.clone())
        } else if !endpoints.is_empty() {
            let (fast_verdict, fast_summary) = summarize_endpoints(gateway, &endpoints);
            if fast_verdict == PaymentVerdict::Pass {
                (PaymentVerdict::Failed, live_result.summary.clone())
            } else {
                (
                    fast_verdict,
                    format!("{fast_summary}；{}", live_result.summary),
                )
            }
        } else {
            let has_tunnel_err = live_result.failed_requests.iter().any(|req| {
                req.error_text.contains("ERR_TUNNEL_CONNECTION_FAILED")
                    || req.error_text.contains("ERR_SOCKS_CONNECTION_FAILED")
            });
            (
                if has_tunnel_err {
                    PaymentVerdict::Blocked
                } else {
                    PaymentVerdict::Failed
                },
                live_result.summary.clone(),
            )
        }
    } else {
        summarize_endpoints(gateway, &endpoints)
    };

    Ok(PaymentProfileVerifyResult {
        profile_id: record.id,
        profile_name: record.name,
        connection_id: record.binding.connection_id,
        provider_id: record.binding.provider_id,
        proxy_mode: record.proxy_mode,
        proxy_label,
        gateway,
        mode: mode.into(),
        verdict,
        summary,
        checked_at: now_seconds(),
        endpoints,
        live,
        supports_live_cdp: live_supported,
    })
}

#[tauri::command]
pub async fn browser_payment_verify_proxies(
    state: State<'_, Arc<WindowService>>,
    proxy_ids: Vec<String>,
    gateway: Option<String>,
) -> BrowserResult<Vec<PaymentProxyVerifyResult>> {
    let state = Arc::clone(&state);
    let gateway = PaymentGateway::parse(gateway.as_deref())?;
    tauri::async_runtime::spawn_blocking(move || verify_proxies(&state, proxy_ids, gateway))
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "支付连通性验证任务中断"))?
}

#[tauri::command]
pub async fn browser_payment_verify_profile(
    state: State<'_, Arc<WindowService>>,
    connection_id: String,
    profile_id: String,
    gateway: Option<String>,
    mode: Option<String>,
) -> BrowserResult<PaymentProfileVerifyResult> {
    let state = Arc::clone(&state);
    let gateway = PaymentGateway::parse(gateway.as_deref())?;
    let mode = mode.unwrap_or_else(|| "fast".into());
    tauri::async_runtime::spawn_blocking(move || {
        verify_profile(&state, &connection_id, &profile_id, gateway, &mode)
    })
    .await
    .map_err(|_| BrowserError::new("task_interrupted", "Profile 支付验证任务中断"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ep(host: &str, required: bool, status: PaymentEndpointStatus) -> PaymentEndpointCheck {
        PaymentEndpointCheck {
            host: host.into(),
            port: 443,
            role: "api".into(),
            required,
            status,
            http_status: None,
            socks_reply: None,
            latency_ms: Some(120),
            detail: String::new(),
        }
    }

    #[test]
    fn parses_http_connect_status_lines() {
        assert_eq!(
            parse_http_connect_status(b"HTTP/1.1 200 Connection established\r\n\r\n"),
            Some(200)
        );
        assert_eq!(
            parse_http_connect_status(b"HTTP/1.0 403 Forbidden\r\n\r\n"),
            Some(403)
        );
        assert_eq!(
            parse_http_connect_status(b"HTTP/1.1 407 Proxy Authentication Required\r\n\r\n"),
            Some(407)
        );
        assert_eq!(parse_http_connect_status(b""), None);
        assert_eq!(parse_http_connect_status(b"INVALID"), None);
    }

    #[test]
    fn maps_socks5_reply_codes() {
        assert_eq!(classify_socks5_reply(0x00).0, PaymentEndpointStatus::Ok);
        assert_eq!(
            classify_socks5_reply(0x02).0,
            PaymentEndpointStatus::ProxyBlockedRuleset
        );
        assert_eq!(
            classify_socks5_reply(0x04).0,
            PaymentEndpointStatus::Unreachable
        );
        assert_eq!(
            classify_socks5_reply(0x06).0,
            PaymentEndpointStatus::Timeout
        );
    }

    #[test]
    fn summarizes_verdicts_across_required_and_optional_endpoints() {
        let (verdict, _) = summarize_endpoints(
            PaymentGateway::Stripe,
            &[
                ep("js.stripe.com", true, PaymentEndpointStatus::Ok),
                ep("api.stripe.com", true, PaymentEndpointStatus::Ok),
                ep(
                    "merchant-ui-api.stripe.com",
                    true,
                    PaymentEndpointStatus::Ok,
                ),
                ep(
                    "pay.google.com",
                    false,
                    PaymentEndpointStatus::ProxyBlockedRuleset,
                ),
            ],
        );
        assert_eq!(verdict, PaymentVerdict::Pass);

        let (blocked_verdict, summary) = summarize_endpoints(
            PaymentGateway::Stripe,
            &[
                ep("js.stripe.com", true, PaymentEndpointStatus::Ok),
                ep(
                    "api.stripe.com",
                    true,
                    PaymentEndpointStatus::ProxyBlocked403,
                ),
                ep(
                    "merchant-ui-api.stripe.com",
                    true,
                    PaymentEndpointStatus::Ok,
                ),
            ],
        );
        assert_eq!(blocked_verdict, PaymentVerdict::Blocked);
        assert!(summary.contains("api.stripe.com"));

        let (auth_verdict, _) = summarize_endpoints(
            PaymentGateway::Stripe,
            &[ep(
                "api.stripe.com",
                true,
                PaymentEndpointStatus::ProxyAuthFailed,
            )],
        );
        assert_eq!(auth_verdict, PaymentVerdict::AuthFailed);
    }

    #[test]
    fn retries_only_transient_statuses_and_prefers_ipv4_proxy_addresses() {
        assert!(is_transient_status(PaymentEndpointStatus::Timeout));
        assert!(is_transient_status(
            PaymentEndpointStatus::ProxyTunnelAborted
        ));
        assert!(is_transient_status(PaymentEndpointStatus::Unreachable));
        assert!(!is_transient_status(PaymentEndpointStatus::Ok));
        assert!(!is_transient_status(PaymentEndpointStatus::ProxyBlocked403));
        assert!(!is_transient_status(
            PaymentEndpointStatus::ProxyBlockedRuleset
        ));
        assert!(!is_transient_status(PaymentEndpointStatus::ProxyAuthFailed));

        let mut rate_limited = ep("api.stripe.com", true, PaymentEndpointStatus::Error);
        rate_limited.http_status = Some(429);
        assert!(should_retry_check(&rate_limited));
        rate_limited.http_status = Some(502);
        assert!(should_retry_check(&rate_limited));
        rate_limited.http_status = Some(403);
        rate_limited.status = PaymentEndpointStatus::ProxyBlocked403;
        assert!(!should_retry_check(&rate_limited));

        let v6: SocketAddr = "[2001:db8::1]:10001".parse().unwrap();
        let v4_a: SocketAddr = "203.0.113.10:10001".parse().unwrap();
        let v4_b: SocketAddr = "203.0.113.11:10001".parse().unwrap();
        let sorted = sort_ipv4_first(vec![v6, v4_a, v4_a, v4_b]);
        assert_eq!(sorted, vec![v4_a, v4_b, v6]);
        assert_eq!(select_retry_addr(&sorted, Some(v4_a)), Some(v4_b));
        assert_eq!(select_retry_addr(&[v4_a, v6], Some(v4_a)), Some(v4_a));
    }
}
