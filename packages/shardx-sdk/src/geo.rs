//! Live geo lookup for proxies — mirrors `geo_check_via` in the launcher.
//! Supports ip-api.com / ipapi.co / ipwho.is, with the chosen provider first
//! and the others as fallbacks. SOCKS5 routes via `socks5h` (DNS through the
//! proxy); HTTP/HTTPS via the matching scheme.

use anyhow::{anyhow, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::net::IpAddr;
use std::time::Duration;
use tokio::task::JoinSet;

use crate::proxy::{ParsedProxy, ProxyScheme};

const GEO_PROVIDERS: [&str; 3] = ["ip-api.com", "ipapi.co", "ipwho.is"];
const STEP_TIMEOUT: Duration = Duration::from_secs(6);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(4);
const TOTAL_TIMEOUT: Duration = Duration::from_secs(12);
const STAGGER: Duration = Duration::from_millis(900);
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
        _ => "ip-api.com",
    }
}

fn url_for(provider: &str) -> &'static str {
    match canonical_provider(provider) {
        "ipapi.co" => "https://ipapi.co/json/",
        "ipwho.is" => "https://ipwho.is/",
        _ => "http://ip-api.com/json/?fields=status,message,query,country,countryCode,regionName,city,isp,timezone,lat,lon",
    }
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
        if let Some(text) = item.as_str() {
            timezone = text.to_string();
        } else if let Some(text) = item.get("id").and_then(Value::as_str) {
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
        .send()
        .await
        .with_context(|| format!("{label}: request failed"))?
        .error_for_status()
        .with_context(|| format!("{label}: refused the request"))?;
    let body = response
        .text()
        .await
        .with_context(|| format!("{label}: response could not be read"))?;
    let info = parse_any_geo(&body, &label)?;
    info.ip
        .parse::<IpAddr>()
        .map_err(|_| anyhow!("{label}: answered without a valid IP"))?;
    Ok(info)
}

async fn geo_race(proxy: Option<ParsedProxy>, chain: Vec<String>) -> Result<GeoInfo> {
    let mut tasks = JoinSet::new();
    let mut next = 0usize;
    let mut failures = Vec::new();
    let mut stagger = tokio::time::interval(STAGGER);
    stagger.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    loop {
        if tasks.is_empty() && next >= chain.len() {
            break;
        }
        tokio::select! {
            biased;

            Some(joined) = tasks.join_next(), if !tasks.is_empty() => {
                match joined {
                    Ok((_provider, Ok(info))) => {
                        tasks.abort_all();
                        return Ok(info);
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

async fn geo_check_once(proxy: Option<&ParsedProxy>, provider: &str) -> Result<GeoInfo> {
    let chain = provider_chain(provider);
    tokio::time::timeout(TOTAL_TIMEOUT, geo_race(proxy.cloned(), chain))
        .await
        .map_err(|_| anyhow!("geo lookup timed out after {}s", TOTAL_TIMEOUT.as_secs()))?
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
/// transient proxy/network failures before returning an error.
pub async fn geo_check_via_with_retry<F>(
    proxy: Option<&ParsedProxy>,
    provider: &str,
    max_attempts: usize,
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
        match geo_check_once(proxy, provider).await {
            Ok(info) => return Ok(info),
            Err(error) => {
                eprintln!("[shardx] proxy geo check attempt {attempt}/{attempts} failed: {error}");
                last_error = Some(error);
                if attempt < attempts {
                    let backoff_ms = RETRY_BACKOFF_MS.get(attempt - 1).copied().unwrap_or(1600);
                    sleep_cancelable(Duration::from_millis(backoff_ms), &mut is_cancelled).await?;
                }
            }
        }
    }
    Err(last_error.unwrap_or_else(|| anyhow!("every geo source failed")))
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

    #[test]
    fn provider_chain_puts_the_chosen_source_first_without_duplicates() {
        assert_eq!(
            provider_chain("ipwho.is"),
            vec!["ipwho.is", "ip-api.com", "ipapi.co"]
        );
        assert_eq!(
            provider_chain(""),
            vec!["ip-api.com", "ipapi.co", "ipwho.is"]
        );
        assert_eq!(
            provider_chain("https://ipinfo.io/json"),
            vec![
                "https://ipinfo.io/json",
                "ip-api.com",
                "ipapi.co",
                "ipwho.is"
            ]
        );
    }

    #[test]
    fn parses_ip_api_and_ipwho_shapes() {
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
