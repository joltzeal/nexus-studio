use crate::core::browser::provider::{BrowserError, BrowserResult};
use std::net::{IpAddr, TcpStream, ToSocketAddrs};
use std::path::Path;
use std::time::Duration;

const TCP_CONNECT_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ProxyGeoResult {
    pub ip: String,
    pub timezone: String,
    pub country_code: Option<String>,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
}

pub(crate) fn verify_upstream_tcp(url: &url::Url) -> BrowserResult<()> {
    let host = url
        .host_str()
        .ok_or_else(|| {
            BrowserError::new("invalid_config", "所选窗口代理地址无效，已阻止浏览器启动")
        })?
        .trim_matches(['[', ']']);
    if host.is_empty() {
        return Err(BrowserError::new(
            "invalid_config",
            "所选窗口代理地址无效，已阻止浏览器启动",
        ));
    }
    let port = url
        .port_or_known_default()
        .filter(|port| *port != 0)
        .ok_or_else(|| {
            BrowserError::new("invalid_config", "所选窗口代理端口无效，已阻止浏览器启动")
        })?;
    let addrs: Vec<_> = (host, port)
        .to_socket_addrs()
        .map_err(|_| {
            BrowserError::new(
                "not_submitted",
                "无法解析所选代理服务器地址，已阻止浏览器启动",
            )
        })?
        .collect();
    if addrs.is_empty() {
        return Err(BrowserError::new(
            "not_submitted",
            "无法解析所选代理服务器地址，已阻止浏览器启动",
        ));
    }
    for addr in addrs {
        if TcpStream::connect_timeout(&addr, TCP_CONNECT_TIMEOUT).is_ok() {
            return Ok(());
        }
    }
    Err(BrowserError::new(
        "not_submitted",
        "无法连接所选窗口代理服务器，已阻止浏览器启动",
    ))
}

/// Resolve the exit IP and GeoIP metadata strictly through `raw_proxy` (never direct).
///
/// Reuses `shardx::geo_check_via_with_requirements` so that:
/// - `socks5://` proxies always route DNS remotely via `socks5h://`,
/// - global `workbench_settings.geo_custom_url` is honored ahead of built-in sources,
/// - multiple HTTP/HTTPS GeoIP providers race with retries and cooperative cancellation,
/// - proxy credentials are never included in returned errors.
pub(crate) fn resolve_proxy_geo(
    raw_proxy: &str,
    database: Option<&Path>,
    require_timezone: bool,
    cancelled: Option<&(dyn Fn() -> bool + Sync)>,
) -> BrowserResult<ProxyGeoResult> {
    if cancelled.is_some_and(|cb| cb()) {
        return Err(BrowserError::new("launch_cancelled", "launch cancelled"));
    }
    let parsed = shardx::parse_proxy(raw_proxy).map_err(|_| {
        BrowserError::new("invalid_config", "所选窗口代理配置无效，已阻止浏览器启动")
    })?;
    let custom_url = database
        .and_then(|path| crate::core::workbench_settings::load_from_path(path).ok())
        .and_then(|settings| settings.geo_custom_url);
    let geo_source = custom_url.as_deref().map(str::trim).unwrap_or("");

    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| BrowserError::new("not_submitted", "无法初始化代理出口检测运行时"))?;

    let info = runtime
        .block_on(shardx::geo_check_via_with_requirements(
            Some(&parsed),
            geo_source,
            shardx::GEO_MAX_ATTEMPTS,
            require_timezone,
            || cancelled.is_some_and(|cb| cb()),
        ))
        .map_err(|error| classify_proxy_geo_error(&error.to_string()))?;

    from_geo_info(info, require_timezone)
}

fn from_geo_info(info: shardx::GeoInfo, require_timezone: bool) -> BrowserResult<ProxyGeoResult> {
    let ip = info.ip.trim().to_string();
    let parsed_ip: IpAddr = ip.parse().map_err(|_| {
        BrowserError::new(
            "not_submitted",
            "无法通过窗口代理获取有效出口 IP，已阻止浏览器启动",
        )
    })?;
    if parsed_ip.is_loopback() || parsed_ip.is_unspecified() {
        return Err(BrowserError::new(
            "not_submitted",
            "代理出口 IP 无效（返回环回或未指定地址），已阻止浏览器启动",
        ));
    }

    let trimmed_tz = info.timezone.trim();
    let timezone = if valid_timezone_id(trimmed_tz) {
        trimmed_tz.to_string()
    } else if require_timezone {
        return Err(BrowserError::new(
            "not_submitted",
            "代理出口 IP 查询未返回有效时区，可在设置中配置自定义 IP 查询地址或手动指定时区，已阻止浏览器启动",
        ));
    } else {
        String::new()
    };

    let trimmed_cc = info.country_code.trim();
    let country_code = (trimmed_cc.len() == 2
        && trimmed_cc.bytes().all(|b| b.is_ascii_alphabetic()))
    .then(|| trimmed_cc.to_ascii_uppercase());

    let valid_coords = (info.latitude != 0.0 || info.longitude != 0.0)
        && (-90.0..=90.0).contains(&info.latitude)
        && (-180.0..=180.0).contains(&info.longitude);
    let (latitude, longitude) = if valid_coords {
        (Some(info.latitude), Some(info.longitude))
    } else {
        (None, None)
    };

    Ok(ProxyGeoResult {
        ip,
        timezone,
        country_code,
        latitude,
        longitude,
    })
}

fn valid_timezone_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() < 128
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'/' | b'_' | b'-' | b'+'))
}

fn classify_proxy_geo_error(raw: &str) -> BrowserError {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("launch cancelled") {
        return BrowserError::new("launch_cancelled", "launch cancelled");
    }
    if lower.contains("proxy authentication failed")
        || lower.contains("http 407")
        || lower.contains("auth failed")
    {
        return BrowserError::new(
            "invalid_config",
            "窗口代理鉴权失败，请检查代理用户名或密码，已阻止浏览器启动",
        );
    }
    if lower.contains("proxy connection refused")
        || lower.contains("proxy host unreachable")
        || lower.contains("proxy connect failed")
        || lower.contains("dns resolution failed")
    {
        return BrowserError::new(
            "not_submitted",
            "无法连接所选窗口代理服务器，请检查代理地址、端口和连通性，已阻止浏览器启动",
        );
    }
    if lower.contains("timed out") || lower.contains("timeout") {
        return BrowserError::new(
            "not_submitted",
            "通过窗口代理查询出口 IP 超时，请检查代理节点质量或稍后重试，已阻止浏览器启动",
        );
    }
    if lower.contains("without a valid timezone") {
        return BrowserError::new(
            "not_submitted",
            "代理出口 IP 查询未返回有效时区，可在设置中配置自定义 IP 查询地址或手动指定时区，已阻止浏览器启动",
        );
    }
    BrowserError::new(
        "not_submitted",
        "无法通过窗口代理查询出口 IP（在线 IP 服务不可用或代理无法访问外网），已阻止浏览器启动",
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn classifies_geo_errors_without_leaking_credentials() {
        let secret = "socks5://secret-user:secret-pass@proxy.invalid:1080";
        let cases = [
            (
                format!("launch cancelled {secret}"),
                "launch_cancelled",
                "launch cancelled",
            ),
            (
                format!(
                    "every geo source failed — ip-api.com: proxy authentication failed {secret}"
                ),
                "invalid_config",
                "鉴权失败",
            ),
            (
                format!("every geo source failed — ip-api.com: proxy connection refused {secret}"),
                "not_submitted",
                "无法连接所选窗口代理服务器",
            ),
            (
                format!("geo lookup timed out after 14s {secret}"),
                "not_submitted",
                "超时",
            ),
            (
                format!(
                    "every geo source failed — custom: answered without a valid timezone {secret}"
                ),
                "not_submitted",
                "未返回有效时区",
            ),
            (
                format!("every geo source failed — ipwho.is: rate limited (HTTP 429) {secret}"),
                "not_submitted",
                "在线 IP 服务不可用",
            ),
        ];

        for (raw, expected_code, expected_fragment) in cases {
            let err = classify_proxy_geo_error(&raw);
            assert_eq!(err.code, expected_code);
            assert!(err.message.contains(expected_fragment), "{}", err.message);
            assert!(!err.message.contains("secret-user"));
            assert!(!err.message.contains("secret-pass"));
        }
    }

    #[test]
    fn converts_geo_info_and_enforces_timezone_only_when_required() {
        let ip_only = shardx::GeoInfo {
            ip: "82.26.25.183".into(),
            country_code: "gb".into(),
            timezone: String::new(),
            latitude: 0.0,
            longitude: 0.0,
            ..Default::default()
        };

        assert!(from_geo_info(ip_only.clone(), true).is_err());
        let accepted = from_geo_info(ip_only, false).unwrap();
        assert_eq!(accepted.ip, "82.26.25.183");
        assert!(accepted.timezone.is_empty());
        assert_eq!(accepted.country_code.as_deref(), Some("GB"));
        assert_eq!(accepted.latitude, None);
        assert_eq!(accepted.longitude, None);

        let full = shardx::GeoInfo {
            ip: "82.26.25.183".into(),
            country_code: "GB".into(),
            timezone: "Europe/London".into(),
            latitude: 51.5074,
            longitude: -0.1278,
            ..Default::default()
        };
        let resolved = from_geo_info(full, true).unwrap();
        assert_eq!(resolved.timezone, "Europe/London");
        assert_eq!(resolved.latitude, Some(51.5074));
        assert_eq!(resolved.longitude, Some(-0.1278));

        let loopback = shardx::GeoInfo {
            ip: "127.0.0.1".into(),
            timezone: "UTC".into(),
            ..Default::default()
        };
        assert!(from_geo_info(loopback, false).is_err());
    }

    #[test]
    fn verify_upstream_tcp_connects_to_live_listener_and_rejects_missing_port() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let url = url::Url::parse(&format!("socks5://127.0.0.1:{port}")).unwrap();
        assert!(verify_upstream_tcp(&url).is_ok());
        drop(listener);

        let no_port = url::Url::parse("socks5://127.0.0.1").unwrap();
        assert_eq!(
            verify_upstream_tcp(&no_port).unwrap_err().code,
            "invalid_config"
        );
    }

    #[test]
    fn resolve_proxy_geo_respects_cancellation_immediately() {
        let cancelled = || true;
        let err =
            resolve_proxy_geo("socks5://127.0.0.1:1080", None, true, Some(&cancelled)).unwrap_err();
        assert_eq!(err.code, "launch_cancelled");
    }
}
