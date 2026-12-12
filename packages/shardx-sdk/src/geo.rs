//! Live geo lookup for proxies — mirrors `geo_check_via` in the launcher.
//! Supports ip-api.com / ipapi.co / ipwho.is / get.geojs.io / api.ip.sb, with
//! the chosen provider (or custom HTTP(S) URL) first and the others as
//! fallbacks. SOCKS5 routes via `socks5h` (DNS through the proxy); HTTP/HTTPS
//! via the matching scheme.

use anyhow::{anyhow, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::error::Error as StdError;
use std::net::IpAddr;
use std::time::Duration;
use tokio::task::JoinSet;

use crate::proxy::{ParsedProxy, ProxyScheme};

const GEO_PROVIDERS: [&str; 5] = [
    "ip-api.com",
    "ipapi.co",
    "ipwho.is",
    "get.geojs.io",
    "api.ip.sb",
];
const GEO_USER_AGENT: &str = "Raccoon/0.2";
const MAX_GEO_BODY_BYTES: usize = 64 * 1024;
const STEP_TIMEOUT: Duration = Duration::from_secs(6);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(4);
const TOTAL_TIMEOUT: Duration = Duration::from_secs(14);
const STAGGER: Duration = Duration::from_millis(900);
const CANCEL_POLL: Duration = Duration::from_millis(150);
pub const GEO_MAX_ATTEMPTS: usize = 3;
const RETRY_BACKOFF_MS: [u64; 2] = [800, 1600];

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct GeoInfo {
    pub ip: String,
    pub country: String,
    /// ISO-3166 alpha-2.
    pub country_code: String,
    pub region: String,
    pub city: String,
    pub isp: String,
    /// IANA timezone.
    pub timezone: String,
    pub latitude: f64,
    pub longitude: f64,
    pub provider: String,
}

fn canonical_provider(provider: &str) -> &'static str {
    match provider {
        "ipapi.co" => "ipapi.co",
        "ipwho.is" => "ipwho.is",
        "get.geojs.io" => "get.geojs.io",
        "api.ip.sb" => "api.ip.sb",
        _ => "ip-api.com",
    }
}

fn url_for(provider: &str) -> &'static str {
    match canonical_provider(provider) {
        "ipapi.co" => "https://ipapi.co/json/",
        "ipwho.is" => "https://ipwho.is/",
        "get.geojs.io" => "https://get.geojs.io/v1/ip/geo.json",
        "api.ip.sb" => "https://api.ip.sb/geoip",
        _ => "http://ip-api.com/json/?fields=status,message,query,country,countryCode,regionName,city,isp,timezone,lat,lon",
    }
}

fn valid_timezone_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() < 128
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'/' | b'_' | b'-' | b'+'))
}

fn is_custom_geo_url(value: &str) -> bool {
    let trimmed = value.trim();
    (trimmed.starts_with("http://") || trimmed.starts_with("https://"))
        && url::Url::parse(trimmed)
            .ok()
            .is_some_and(|u| u.host_str().is_some())
}

/// Every provider, chosen one first (including an optional custom HTTP(S) URL).
/// ip-api is plain HTTP on the free tier; the other two are HTTPS, so a proxy
/// that blocks one still gets a chance to report the exit identity through another.
fn provider_chain(chosen: &str) -> Vec<String> {
    let trimmed = chosen.trim();
    if is_custom_geo_url(trimmed) {
        let mut chain = vec![trimmed.to_string()];
        chain.extend(GEO_PROVIDERS.iter().map(|p| (*p).to_string()));
        return chain;
    }
    let chosen = canonical_provider(trimmed);
    let mut chain = vec![chosen.to_string()];
    chain.extend(
        GEO_PROVIDERS
            .iter()
            .copied()
            .filter(|provider| *provider != chosen)
            .map(str::to_owned),
    );
    chain
}

fn encode_userinfo(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for byte in raw.bytes() {
        let ch = byte as char;
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '.' | '_' | '~') {
            out.push(ch);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn proxy_url(proxy: &ParsedProxy) -> String {
    let scheme = match proxy.scheme {
        ProxyScheme::Socks5 => "socks5h",
        ProxyScheme::Http => "http",
        ProxyScheme::Https => "https",
    };
    let host = if proxy.host.contains(':') && !proxy.host.starts_with('[') {
        format!("[{}]", proxy.host)
    } else {
        proxy.host.clone()
    };
    if proxy.username.is_empty() && proxy.password.is_empty() {
        format!("{scheme}://{host}:{}", proxy.port)
    } else {
        format!(
            "{scheme}://{}:{}@{host}:{}",
            encode_userinfo(&proxy.username),
            encode_userinfo(&proxy.password),
            proxy.port
        )
    }
}

fn field_str(value: &Value, keys: &[&str]) -> String {
    keys.iter()
        .find_map(|key| {
            value
                .get(*key)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|text| !text.is_empty())
        })
        .unwrap_or("")
        .to_string()
}

fn field_f64(value: &Value, keys: &[&str]) -> f64 {
    keys.iter()
        .find_map(|key| {
            value
                .get(*key)
                .and_then(|item| item.as_f64().or_else(|| item.as_str()?.parse().ok()))
        })
        .unwrap_or(0.0)
}

fn error_reason(value: &Value) -> Option<String> {
    let failed = value.get("status").and_then(Value::as_str) == Some("fail")
        || value.get("success").and_then(Value::as_bool) == Some(false)
        || value.get("error").and_then(Value::as_bool) == Some(true);
    let error_text = value
        .get("error")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty());
    if !failed && error_text.is_none() {
        return None;
    }
    let message = field_str(value, &["reason", "message"]);
    Some(if message.is_empty() {
        error_text.unwrap_or("refused").to_string()
    } else {
        message
    })
}

/// A geo answer in whatever shape a service gives it: the usual JSON field
/// names (ip-api, ipapi, ipwho, ipinfo and the like, also under `data`), or a
/// bare address as plain text.
fn parse_any_geo(text: &str, provider: &str) -> Result<GeoInfo> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err(anyhow!("{provider}: answered with an empty body"));
    }
    let root: Value = match serde_json::from_str(trimmed) {
        Ok(value) => value,
        Err(_) => {
            let ip: IpAddr = trimmed
                .parse()
                .map_err(|_| anyhow!("{provider}: answered neither JSON nor an IP address"))?;
            return Ok(GeoInfo {
                ip: ip.to_string(),
                provider: provider.to_string(),
                ..Default::default()
            });
        }
    };
    let value = root
        .get("data")
        .filter(|data| data.is_object())
        .unwrap_or(&root);
    if let Some(reason) = error_reason(value) {
        return Err(anyhow!("{provider}: {reason}"));
    }

    let mut country = field_str(value, &["country_name", "countryName", "country"]);
    let mut country_code = field_str(
        value,
        &["country_code", "countryCode", "country_iso", "countryIso"],
    );
    if country_code.is_empty() && country.len() == 2 {
        country_code = country.to_ascii_uppercase();
        country.clear();
    }
    country_code.make_ascii_uppercase();

    let (mut latitude, mut longitude) = (
        field_f64(value, &["latitude", "lat"]),
        field_f64(value, &["longitude", "lon", "lng"]),
    );
    if let Some((lat, lon)) = value
        .get("loc")
        .and_then(Value::as_str)
        .and_then(|loc| loc.split_once(','))
    {
        latitude = lat.trim().parse().unwrap_or(latitude);
        longitude = lon.trim().parse().unwrap_or(longitude);
    }

    let mut timezone = field_str(value, &["time_zone"]);
    if let Some(item) = value.get("timezone") {
        if let Some(text) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) {
            timezone = text.to_string();
        } else if let Some(text) = item
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            timezone = text.to_string();
        }
    }

    let mut isp = field_str(value, &["isp", "org", "organization", "asn_org"]);
    if isp.is_empty() {
        isp = value
            .get("connection")
            .and_then(|connection| connection.get("isp"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
    }

    Ok(GeoInfo {
        ip: field_str(
            value,
            &[
                "ip",
                "query",
                "ip_address",
                "ipAddress",
                "origin",
                "clientIp",
            ],
        ),
        country,
        country_code,
        region: field_str(
            value,
            &["region", "regionName", "region_name", "province", "state"],
        ),
        city: field_str(value, &["city"]),
        isp,
        timezone,
        latitude,
        longitude,
        provider: provider.to_string(),
    })
}

fn summarize_reqwest_error(error: &reqwest::Error) -> String {
    if let Some(status) = error.status() {
        return match status.as_u16() {
            407 => "proxy authentication failed (HTTP 407)".to_string(),
            429 => "rate limited (HTTP 429)".to_string(),
            403 => "forbidden (HTTP 403)".to_string(),
            code => format!("HTTP {code}"),
        };
    }
    if error.is_timeout() {
        return "timed out".to_string();
    }

    let mut chain = String::new();
    let mut current: Option<&(dyn StdError + 'static)> = Some(error);
    for _ in 0..8 {
        let Some(err) = current else {
            break;
        };
        if !chain.is_empty() {
            chain.push(' ');
        }
        chain.push_str(&err.to_string().to_ascii_lowercase());
        current = err.source();
    }

    if chain.contains("proxy authentication")
        || chain.contains("407")
        || chain.contains("auth failed")
        || chain.contains("authentication failed")
        || chain.contains("username/password")
        || (chain.contains("socks") && (chain.contains("no acceptable") || chain.contains("auth")))
    {
        return "proxy authentication failed".to_string();
    }
    if chain.contains("connection refused") {
        return "proxy connection refused".to_string();
    }
    if chain.contains("connection reset") || chain.contains("broken pipe") {
        return "connection reset".to_string();
    }
    if chain.contains("no route to host")
        || chain.contains("network is unreachable")
        || chain.contains("host unreachable")
    {
        return "proxy host unreachable".to_string();
    }
    if chain.contains("failed to lookup address")
        || chain.contains("dns error")
        || chain.contains("name or service not known")
        || chain.contains("nodename nor servname")
    {
        return "dns resolution failed".to_string();
    }
    if chain.contains("timed out") || chain.contains("timeout") {
        return "timed out".to_string();
    }
    if chain.contains("certificate") || chain.contains("tls") || chain.contains("handshake") {
        return "tls handshake failed".to_string();
    }
    if error.is_connect() {
        return "proxy connect failed".to_string();
    }
    "request failed".to_string()
}

async fn read_body_bounded(mut response: reqwest::Response, label: &str) -> Result<String> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| anyhow!("{label}: {}", summarize_reqwest_error(&error)))?
    {
        if bytes.len().saturating_add(chunk.len()) > MAX_GEO_BODY_BYTES {
            return Err(anyhow!("{label}: response body too large"));
        }
        bytes.extend_from_slice(&chunk);
    }
    String::from_utf8(bytes).map_err(|_| anyhow!("{label}: response was not valid UTF-8"))
}

async fn geo_check_one(proxy: Option<&ParsedProxy>, provider: &str) -> Result<GeoInfo> {
    let (target_url, label) = if is_custom_geo_url(provider) {
        let trimmed = provider.trim();
        let host = url::Url::parse(trimmed)
            .ok()
            .and_then(|u| u.host_str().map(str::to_owned))
            .unwrap_or_else(|| "custom".to_string());
        (trimmed.to_string(), host)
    } else {
        let canonical = canonical_provider(provider);
        (url_for(canonical).to_string(), canonical.to_string())
    };
    let mut builder = reqwest::Client::builder()
        .user_agent(GEO_USER_AGENT)
        .timeout(STEP_TIMEOUT)
        .connect_timeout(CONNECT_TIMEOUT);
    if let Some(proxy) = proxy {
        builder = builder
            .no_proxy()
            .proxy(reqwest::Proxy::all(proxy_url(proxy)).context("bad proxy URL")?);
    } else {
        builder = builder.no_proxy();
    }
    let client = builder.build()?;
    let response = client
        .get(&target_url)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(|error| anyhow!("{label}: {}", summarize_reqwest_error(&error)))?
        .error_for_status()
        .map_err(|error| anyhow!("{label}: {}", summarize_reqwest_error(&error)))?;
    let body = read_body_bounded(response, &label).await?;
    let info = parse_any_geo(&body, &label)?;
    let parsed_ip: IpAddr = info
        .ip
        .parse()
        .map_err(|_| anyhow!("{label}: answered without a valid IP"))?;
    if parsed_ip.is_loopback() || parsed_ip.is_unspecified() {
        return Err(anyhow!("{label}: answered with non-routable IP"));
    }
    Ok(info)
}

async fn geo_race<F>(
    proxy: Option<ParsedProxy>,
    chain: Vec<String>,
    require_timezone: bool,
    is_cancelled: &mut F,
) -> Result<GeoInfo>
where
    F: FnMut() -> bool,
{
    let mut tasks = JoinSet::new();
    let mut next = 0usize;
    let mut failures = Vec::new();
    let mut stagger = tokio::time::interval(STAGGER);
    stagger.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut cancel_poll = tokio::time::interval(CANCEL_POLL);
    cancel_poll.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    cancel_poll.reset();

    loop {
        if is_cancelled() {
            tasks.abort_all();
            anyhow::bail!("launch cancelled");
        }
        if tasks.is_empty() && next < chain.len() {
            let provider = chain[next].clone();
            next += 1;
            let proxy = proxy.clone();
            tasks.spawn(async move {
                let result = geo_check_one(proxy.as_ref(), &provider).await;
                (provider, result)
            });
            stagger.reset();
        }
        if tasks.is_empty() && next >= chain.len() {
            break;
        }
        tokio::select! {
            biased;

            _ = cancel_poll.tick() => {
                if is_cancelled() {
                    tasks.abort_all();
                    anyhow::bail!("launch cancelled");
                }
            }

            Some(joined) = tasks.join_next(), if !tasks.is_empty() => {
                match joined {
                    Ok((provider, Ok(info))) => {
                        if !require_timezone || valid_timezone_id(&info.timezone) {
                            tasks.abort_all();
                            return Ok(info);
                        }
                        failures.push(format!("{provider}: answered without a valid timezone"));
                    }
                    Ok((provider, Err(error))) => {
                        failures.push(format!("{provider}: {error}"));
                    }
                    Err(error) if !error.is_cancelled() => {
                        failures.push(format!("geo task: {error}"));
                    }
                    Err(_) => {}
                }
            }

            _ = stagger.tick(), if next < chain.len() => {
                let provider = chain[next].clone();
                next += 1;
                let proxy = proxy.clone();
                tasks.spawn(async move {
                    let result = geo_check_one(proxy.as_ref(), &provider).await;
                    (provider, result)
                });
            }

            else => break,
        }
    }

    Err(anyhow!("every geo source failed — {}", failures.join("; ")))
}

async fn geo_check_once<F>(
    proxy: Option<&ParsedProxy>,
    provider: &str,
    require_timezone: bool,
    is_cancelled: &mut F,
) -> Result<GeoInfo>
where
    F: FnMut() -> bool,
{
    let chain = provider_chain(provider);
    tokio::time::timeout(
        TOTAL_TIMEOUT,
        geo_race(proxy.cloned(), chain, require_timezone, is_cancelled),
    )
    .await
    .map_err(|_| anyhow!("geo lookup timed out after {}s", TOTAL_TIMEOUT.as_secs()))?
}

fn is_non_retryable_proxy_auth(error: &anyhow::Error) -> bool {
    let text = error.to_string().to_ascii_lowercase();
    text.contains("proxy authentication failed")
}

async fn sleep_cancelable<F>(duration: Duration, is_cancelled: &mut F) -> Result<()>
where
    F: FnMut() -> bool,
{
    let mut elapsed = Duration::ZERO;
    let step = Duration::from_millis(100);
    while elapsed < duration {
        if is_cancelled() {
            anyhow::bail!("launch cancelled");
        }
        let chunk = step.min(duration - elapsed);
        tokio::time::sleep(chunk).await;
        elapsed += chunk;
    }
    if is_cancelled() {
        anyhow::bail!("launch cancelled");
    }
    Ok(())
}

/// Probe the geo `proxy` exits at, retrying up to `max_attempts` rounds on
/// transient proxy/network failures before returning an error. When
/// `require_timezone` is true, providers that omit a valid IANA timezone are
/// skipped in favor of remaining providers in the race.
pub async fn geo_check_via_with_requirements<F>(
    proxy: Option<&ParsedProxy>,
    provider: &str,
    max_attempts: usize,
    require_timezone: bool,
    mut is_cancelled: F,
) -> Result<GeoInfo>
where
    F: FnMut() -> bool,
{
    let attempts = max_attempts.max(1);
    let mut last_error = None;
    for attempt in 1..=attempts {
        if is_cancelled() {
            anyhow::bail!("launch cancelled");
        }
        match geo_check_once(proxy, provider, require_timezone, &mut is_cancelled).await {
            Ok(info) => return Ok(info),
            Err(error) => {
                if error
                    .to_string()
                    .to_ascii_lowercase()
                    .contains("launch cancelled")
                {
                    return Err(error);
                }
                eprintln!("[shardx] proxy geo check attempt {attempt}/{attempts} failed: {error}");
                let auth_failed = is_non_retryable_proxy_auth(&error);
                last_error = Some(error);
                if auth_failed {
                    break;
                }
                if attempt < attempts {
                    let backoff_ms = RETRY_BACKOFF_MS.get(attempt - 1).copied().unwrap_or(1600);
                    sleep_cancelable(Duration::from_millis(backoff_ms), &mut is_cancelled).await?;
                }
            }
        }
    }
    Err(last_error.unwrap_or_else(|| anyhow!("every geo source failed")))
}

/// Probe the geo `proxy` exits at, retrying up to `max_attempts` rounds on
/// transient proxy/network failures before returning an error.
pub async fn geo_check_via_with_retry<F>(
    proxy: Option<&ParsedProxy>,
    provider: &str,
    max_attempts: usize,
    is_cancelled: F,
) -> Result<GeoInfo>
where
    F: FnMut() -> bool,
{
    geo_check_via_with_requirements(proxy, provider, max_attempts, false, is_cancelled).await
}

/// Probe the geo `proxy` exits at, or direct geo when `proxy` is `None`.
/// The provider argument chooses which source is tried first; the other
/// built-in sources are always tried as fallbacks, retrying up to 3 rounds
/// on transient network jitter.
pub async fn geo_check_via(proxy: Option<&ParsedProxy>, provider: &str) -> Result<GeoInfo> {
    geo_check_via_with_retry(proxy, provider, GEO_MAX_ATTEMPTS, || false).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::proxy::parse_proxy;

    #[test]
    fn provider_chain_puts_the_chosen_source_first_without_duplicates() {
        assert_eq!(
            provider_chain("ipwho.is"),
            vec![
                "ipwho.is",
                "ip-api.com",
                "ipapi.co",
                "get.geojs.io",
                "api.ip.sb"
            ]
        );
        assert_eq!(
            provider_chain(""),
            vec![
                "ip-api.com",
                "ipapi.co",
                "ipwho.is",
                "get.geojs.io",
                "api.ip.sb"
            ]
        );
        assert_eq!(
            provider_chain("https://ipinfo.io/json"),
            vec![
                "https://ipinfo.io/json",
                "ip-api.com",
                "ipapi.co",
                "ipwho.is",
                "get.geojs.io",
                "api.ip.sb"
            ]
        );
    }

    #[test]
    fn socks5_proxy_urls_always_route_dns_through_socks5h() {
        let parsed = parse_proxy("socks5://user%40a:p%3Ass@proxy.example:1080").unwrap();
        assert_eq!(
            proxy_url(&parsed),
            "socks5h://user%40a:p%3Ass@proxy.example:1080"
        );
        let parsed_h = parse_proxy("socks5h://[::1]:1080").unwrap();
        assert_eq!(proxy_url(&parsed_h), "socks5h://[::1]:1080");
    }

    #[test]
    fn parses_ip_api_ipwho_geojs_ipsb_and_bare_ip_shapes() {
        let ip_api = parse_any_geo(
            r#"{"status":"success","query":"82.26.25.183","country":"United Kingdom","countryCode":"GB","regionName":"England","city":"London","isp":"Example ISP","timezone":"Europe/London","lat":51.5,"lon":-0.1}"#,
            "ip-api.com",
        )
        .unwrap();
        assert_eq!(ip_api.ip, "82.26.25.183");
        assert_eq!(ip_api.country_code, "GB");
        assert_eq!(ip_api.timezone, "Europe/London");

        let ipwho = parse_any_geo(
            r#"{"success":true,"ip":"82.26.25.183","country":"United Kingdom","country_code":"GB","region":"England","city":"London","connection":{"isp":"Example ISP"},"timezone":{"id":"Europe/London"},"latitude":51.5,"longitude":-0.1}"#,
            "ipwho.is",
        )
        .unwrap();
        assert_eq!(ipwho.country_code, "GB");
        assert_eq!(ipwho.isp, "Example ISP");
        assert_eq!(ipwho.timezone, "Europe/London");

        let geojs = parse_any_geo(
            r#"{"ip":"82.26.25.183","country_code":"GB","timezone":"Europe/London","latitude":"51.5074","longitude":"-0.1278"}"#,
            "get.geojs.io",
        )
        .unwrap();
        assert_eq!(geojs.ip, "82.26.25.183");
        assert_eq!(geojs.country_code, "GB");
        assert_eq!(geojs.timezone, "Europe/London");
        assert!((geojs.latitude - 51.5074).abs() < 1e-6);
        assert!((geojs.longitude + 0.1278).abs() < 1e-6);

        let ipsb = parse_any_geo(
            r#"{"ip":"82.26.25.183","country_code":"GB","timezone":"Europe/London","latitude":51.5,"longitude":-0.1,"organization":"Example ISP"}"#,
            "api.ip.sb",
        )
        .unwrap();
        assert_eq!(ipsb.country_code, "GB");
        assert_eq!(ipsb.isp, "Example ISP");
        assert_eq!(ipsb.timezone, "Europe/London");

        let bare = parse_any_geo("82.26.25.183\n", "api.ipify.org").unwrap();
        assert_eq!(bare.ip, "82.26.25.183");
        assert!(bare.timezone.is_empty());
    }

    #[test]
    fn quota_and_error_objects_do_not_look_like_a_location() {
        let error = parse_any_geo(
            r#"{"success":false,"message":"quota exceeded"}"#,
            "ipwho.is",
        )
        .unwrap_err();
        assert!(error.to_string().contains("quota exceeded"));
    }
}
