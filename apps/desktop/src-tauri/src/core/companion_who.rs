//! Out-of-band proxy-aware network & privacy probes for the Raccoon Companion
//! browser extension (`who-are-you` integration).
//!
//! All outbound probes strictly honor the Profile's configured proxy via
//! `WindowService::resolve_proxy_for_record` (converting `socks5://` to
//! `socks5h://` so DNS resolves on the proxy side, matching Chromium). Never
//! falls back to direct when a proxy is configured, and never leaks proxy
//! credentials in returned JSON or errors.

use super::{
    browser::{
        local_api::{ProxyConfig, parse_proxy},
        provider::ProxyMode,
    },
    window_service::WindowService,
    window_store::now_seconds,
};
use futures_util::future::join_all;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    net::{Ipv4Addr, Ipv6Addr},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::runtime::Builder;
use uuid::Uuid;

const PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(4);
const TOTAL_NETWORK_PROBE_TIMEOUT: Duration = Duration::from_secs(12);
const TOR_LIST_TTL: Duration = Duration::from_secs(3600);

struct TorCache {
    fetched_at: Instant,
    exits: HashSet<String>,
}

static TOR_CACHE: OnceLock<Mutex<Option<TorCache>>> = OnceLock::new();

const TRACKERS: &[(&str, &str)] = &[
    (
        "Google Analytics",
        "https://www.google-analytics.com/analytics.js",
    ),
    (
        "Google Ads",
        "https://securepubads.g.doubleclick.net/tag/js/gpt.js",
    ),
    (
        "Meta Pixel",
        "https://connect.facebook.net/en_US/fbevents.js",
    ),
    ("Microsoft Ads", "https://bat.bing.com/bat.js"),
    (
        "TikTok Pixel",
        "https://analytics.tiktok.com/i18n/pixel/events.js",
    ),
    ("百度统计", "https://hm.baidu.com/hm.js"),
    ("Hotjar", "https://static.hotjar.com/c/hotjar-0.js?sv=6"),
];

fn normalize_proxy_for_reqwest(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("socks5://") {
        format!("socks5h://{rest}")
    } else if let Some(rest) = trimmed.strip_prefix("SOCKS5://") {
        format!("socks5h://{rest}")
    } else {
        trimmed.to_owned()
    }
}

fn sanitize_error(detail: &str, config: Option<&ProxyConfig>) -> String {
    let mut out = detail.to_owned();
    if let Some(cfg) = config {
        if !cfg.password.is_empty() {
            out = out.replace(&cfg.password, "***");
        }
        if !cfg.username.is_empty() {
            out = out.replace(&cfg.username, "***");
        }
    }
    if out.contains("://") && out.contains('@') {
        let mut sanitized = String::with_capacity(out.len());
        let mut cursor = out.as_str();
        while let Some(scheme_pos) = cursor.find("://") {
            let after_scheme = &cursor[scheme_pos + 3..];
            let end_of_token = after_scheme
                .find(|c: char| c.is_whitespace() || matches!(c, ')' | ']' | '"' | '\'' | ','))
                .unwrap_or(after_scheme.len());
            let token = &after_scheme[..end_of_token];
            if let Some(at_pos) = token.rfind('@') {
                sanitized.push_str(&cursor[..scheme_pos + 3]);
                sanitized.push_str("***@");
                sanitized.push_str(&token[at_pos + 1..]);
                cursor = &after_scheme[end_of_token..];
            } else {
                sanitized.push_str(&cursor[..scheme_pos + 3]);
                cursor = after_scheme;
            }
        }
        sanitized.push_str(cursor);
        return sanitized;
    }
    out
}

fn build_profile_client(
    proxy_url: Option<&str>,
    config: Option<&ProxyConfig>,
) -> Result<reqwest::Client, String> {
    let builder = reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(PROBE_TIMEOUT)
        .user_agent("RaccoonCompanion/0.3");
    let builder = match proxy_url {
        Some(url) => {
            let normalized = normalize_proxy_for_reqwest(url);
            let proxy = reqwest::Proxy::all(&normalized)
                .map_err(|e| sanitize_error(&e.to_string(), config))?;
            builder.proxy(proxy)
        }
        None => builder.no_proxy(),
    };
    builder
        .build()
        .map_err(|e| sanitize_error(&e.to_string(), config))
}

pub(crate) fn parse_cloudflare_trace(text: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for line in text.lines() {
        if let Some((k, v)) = line.split_once('=') {
            let key = k.trim();
            let val = v.trim();
            if !key.is_empty() {
                map.insert(key.to_owned(), val.to_owned());
            }
        }
    }
    map
}

pub(crate) fn ptr_arpa_name(ip: &str) -> Option<String> {
    let trimmed = ip.trim();
    if let Ok(v4) = trimmed.parse::<Ipv4Addr>() {
        let [a, b, c, d] = v4.octets();
        return Some(format!("{d}.{c}.{b}.{a}.in-addr.arpa"));
    }
    if let Ok(v6) = trimmed.parse::<Ipv6Addr>() {
        let mut nibbles = String::with_capacity(64);
        for seg in v6.segments() {
            use std::fmt::Write;
            let _ = write!(&mut nibbles, "{seg:04x}");
        }
        let rev: Vec<String> = nibbles.chars().rev().map(|c| c.to_string()).collect();
        return Some(format!("{}.ip6.arpa", rev.join(".")));
    }
    None
}

/// Parses an RFC 7231 IMF-fixdate header (`Sun, 06 Nov 1994 08:49:37 GMT`) to Unix ms.
pub(crate) fn parse_http_date_ms(raw: &str) -> Option<i64> {
    let parts: Vec<&str> = raw.split_whitespace().collect();
    if parts.len() < 6 {
        return None;
    }
    let day: i64 = parts[1].parse().ok()?;
    let month: i64 = match parts[2] {
        "Jan" => 1,
        "Feb" => 2,
        "Mar" => 3,
        "Apr" => 4,
        "May" => 5,
        "Jun" => 6,
        "Jul" => 7,
        "Aug" => 8,
        "Sep" => 9,
        "Oct" => 10,
        "Nov" => 11,
        "Dec" => 12,
        _ => return None,
    };
    let year: i64 = parts[3].parse().ok()?;
    let time_parts: Vec<&str> = parts[4].split(':').collect();
    if time_parts.len() != 3 {
        return None;
    }
    let hour: i64 = time_parts[0].parse().ok()?;
    let min: i64 = time_parts[1].parse().ok()?;
    let sec: i64 = time_parts[2].parse().ok()?;
    let days = days_from_civil(year, month, day);
    let total_sec = days * 86_400 + hour * 3_600 + min * 60 + sec;
    Some(total_sec * 1_000)
}

/// Howard Hinnant's civil-to-days algorithm relative to 1970-01-01.
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = year - i64::from(month <= 2);
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * (month + if month > 2 { -3 } else { 9 }) + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

async fn fetch_json(client: &reqwest::Client, url: &str) -> Option<Value> {
    let resp = client.get(url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let text = resp.text().await.ok()?;
    serde_json::from_str::<Value>(&text).ok()
}

async fn fetch_trace(
    client: &reqwest::Client,
    url: &str,
) -> Option<(HashMap<String, String>, Option<i64>, u64)> {
    let started = Instant::now();
    let resp = client.get(url).send().await.ok()?;
    let elapsed = started.elapsed().as_millis().max(1) as u64;
    if !resp.status().is_success() {
        return None;
    }
    let date_ms = resp
        .headers()
        .get(reqwest::header::DATE)
        .and_then(|v| v.to_str().ok())
        .and_then(parse_http_date_ms);
    let text = resp.text().await.ok()?;
    let map = parse_cloudflare_trace(&text);
    if map.is_empty() {
        return None;
    }
    Some((map, date_ms, elapsed))
}

async fn lookup_ptr(client: &reqwest::Client, ip: &str) -> Option<String> {
    let arpa = ptr_arpa_name(ip)?;
    let url = format!("https://cloudflare-dns.com/dns-query?name={arpa}&type=PTR");
    let resp = client
        .get(&url)
        .header("Accept", "application/dns-json")
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let text = resp.text().await.ok()?;
    let parsed: Value = serde_json::from_str(&text).ok()?;
    let answers = parsed.get("Answer")?.as_array()?;
    for item in answers {
        if item.get("type").and_then(Value::as_u64) == Some(12)
            && let Some(data) = item.get("data").and_then(Value::as_str)
        {
            return Some(data.trim_end_matches('.').to_owned());
        }
    }
    None
}

async fn check_tor_exit(client: &reqwest::Client, ip: &str) -> Value {
    let trimmed = ip.trim();
    if trimmed.is_empty() {
        return json!({ "ok": false, "v6": false });
    }
    if trimmed.contains(':') {
        return json!({ "ok": false, "v6": true });
    }
    if trimmed.parse::<Ipv4Addr>().is_err() {
        return json!({ "ok": false, "v6": false });
    }

    let cache = TOR_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock()
        && let Some(existing) = guard.as_ref()
        && existing.fetched_at.elapsed() < TOR_LIST_TTL
    {
        return json!({ "ok": true, "tor": existing.exits.contains(trimmed), "v6": false });
    }

    // Fetch public Tor exit list through the profile client (never sending visitor IP).
    let text = match client
        .get("https://check.torproject.org/torbulkexitlist")
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => resp.text().await.ok(),
        _ => None,
    };
    let Some(body) = text else {
        return json!({ "ok": false, "v6": false });
    };
    let set: HashSet<String> = body
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .map(str::to_owned)
        .collect();
    let is_tor = set.contains(trimmed);
    if let Ok(mut guard) = cache.lock() {
        *guard = Some(TorCache {
            fetched_at: Instant::now(),
            exits: set,
        });
    }
    json!({ "ok": true, "tor": is_tor, "v6": false })
}

async fn probe_edns(client: &reqwest::Client) -> Option<Value> {
    let nonce = Uuid::new_v4().simple().to_string();
    let url = format!("https://{nonce}.edns.ip-api.com/json");
    let parsed = fetch_json(client, &url).await?;
    let dns = parsed.get("dns")?;
    let ip = dns
        .get("ip")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let geo = dns
        .get("geo")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let ecs = parsed
        .get("edns")
        .and_then(|e| e.get("ip"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    if ip.is_empty() && geo.is_empty() {
        return None;
    }
    Some(json!({ "ip": ip, "geo": geo, "ecs": ecs }))
}

async fn probe_geoip(client: &reqwest::Client) -> Option<Value> {
    let (ipsb, ipwho) = tokio::join!(
        fetch_json(client, "https://api.ip.sb/geoip"),
        fetch_json(client, "https://ipwho.is/"),
    );
    if let Some(j) = ipsb
        && j.get("ip").and_then(Value::as_str).is_some()
    {
        return Some(json!({
            "source": "ip.sb",
            "ip": j.get("ip").and_then(Value::as_str),
            "country": j.get("country_code").and_then(Value::as_str),
            "city": j.get("city").and_then(Value::as_str),
            "region": j.get("region").and_then(Value::as_str),
            "postalCode": j.get("postal_code").and_then(Value::as_str),
            "latitude": j.get("latitude").and_then(Value::as_f64),
            "longitude": j.get("longitude").and_then(Value::as_f64),
            "timezone": j.get("timezone").and_then(Value::as_str),
            "asn": j.get("asn").and_then(Value::as_u64),
            "asOrganization": j.get("asn_organization")
                .or_else(|| j.get("isp"))
                .or_else(|| j.get("organization"))
                .and_then(Value::as_str),
            "isp": j.get("isp").and_then(Value::as_str),
        }));
    }
    if let Some(j) = ipwho
        && j.get("success").and_then(Value::as_bool) != Some(false)
        && j.get("ip").and_then(Value::as_str).is_some()
    {
        let conn = j.get("connection");
        return Some(json!({
            "source": "ipwho.is",
            "ip": j.get("ip").and_then(Value::as_str),
            "country": j.get("country_code").and_then(Value::as_str),
            "city": j.get("city").and_then(Value::as_str),
            "region": j.get("region").and_then(Value::as_str),
            "postalCode": j.get("postal").and_then(Value::as_str),
            "latitude": j.get("latitude").and_then(Value::as_f64),
            "longitude": j.get("longitude").and_then(Value::as_f64),
            "timezone": j.get("timezone").and_then(|tz| tz.get("id")).and_then(Value::as_str),
            "asn": conn.and_then(|c| c.get("asn")).and_then(Value::as_u64),
            "asOrganization": conn
                .and_then(|c| c.get("org").or_else(|| c.get("isp")))
                .and_then(Value::as_str),
            "isp": conn.and_then(|c| c.get("isp")).and_then(Value::as_str),
        }));
    }
    None
}

async fn probe_ipip_cn(client: &reqwest::Client) -> Option<Value> {
    let j = fetch_json(client, "https://myip.ipip.net/json").await?;
    let data = j.get("data")?;
    let ip = data.get("ip").and_then(Value::as_str)?.trim();
    if ip.is_empty() {
        return None;
    }
    let note = data
        .get("location")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .collect::<Vec<_>>()
                .join(" ")
        })
        .unwrap_or_default();
    Some(json!({ "ip": ip, "cc": Value::Null, "note": note }))
}

async fn probe_cf_exit(client: &reqwest::Client, host: &str) -> Option<Value> {
    let (map, _, _) = fetch_trace(client, &format!("https://{host}/cdn-cgi/trace")).await?;
    let ip = map.get("ip")?.clone();
    let cc = map.get("loc").cloned();
    let mut parts = Vec::new();
    if let Some(colo) = map.get("colo")
        && !colo.is_empty()
    {
        parts.push(colo.clone());
    }
    if let Some(warp) = map.get("warp")
        && !warp.is_empty()
        && warp != "off"
    {
        parts.push("WARP".to_owned());
    }
    Some(json!({ "ip": ip, "cc": cc, "note": parts.join(" · ") }))
}

async fn probe_radar_stack(client: &reqwest::Client, family: u8) -> Option<String> {
    let j = fetch_json(
        client,
        &format!("https://ipv{family}-check-perf.radar.cloudflare.com/"),
    )
    .await?;
    j.get("ip_address")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

async fn probe_head_reachable(client: &reqwest::Client, url: &str) -> Option<bool> {
    match client.head(url).send().await {
        Ok(_) => Some(true),
        Err(err) if err.is_timeout() => None,
        Err(_) => Some(false),
    }
}

pub(crate) fn run_network_probe(
    service: &WindowService,
    connection_id: &str,
    profile_id: &str,
) -> Result<Value, String> {
    let record = service
        .store
        .get(profile_id)
        .map_err(|_| "无法读取当前 Profile".to_owned())?;
    if record.binding.connection_id != connection_id {
        return Err("Profile 不属于当前连接作用域".to_owned());
    }
    if record.proxy_mode == ProxyMode::Provider {
        return Ok(json!({
            "ok": false,
            "providerProxyUnsupported": true,
            "proxyMode": "provider",
            "checkedAt": now_seconds(),
            "error": "该外部环境使用厂商内置代理，无法从宿主离线读取凭据以执行网络探测"
        }));
    }

    let resolved = service
        .resolve_proxy_for_record(&record)
        .map_err(|e| e.message)?;
    let proxy_url = resolved.connection_url;
    let parsed_cfg = proxy_url.as_deref().and_then(|u| parse_proxy(u).ok());

    let runtime = Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .map_err(|_| "无法初始化环境检测运行时".to_owned())?;

    let proxy_mode = match record.proxy_mode {
        ProxyMode::Direct => "direct",
        ProxyMode::Manual => "manual",
        ProxyMode::Plugin => "plugin",
        ProxyMode::Provider => "provider",
    };

    runtime.block_on(async move {
        let client = build_profile_client(proxy_url.as_deref(), parsed_cfg.as_ref())?;
        tokio::time::timeout(TOTAL_NETWORK_PROBE_TIMEOUT, async move {
            let (
            cf_trace_1,
            geo,
            ex_cn,
            ex_gpt,
            ex_claude,
            v4_stack,
            v6_stack,
            dns1,
            ad_head,
            google_head,
        ) = tokio::join!(
            fetch_trace(&client, "https://www.cloudflare.com/cdn-cgi/trace"),
            probe_geoip(&client),
            probe_ipip_cn(&client),
            probe_cf_exit(&client, "chatgpt.com"),
            probe_cf_exit(&client, "claude.ai"),
            probe_radar_stack(&client, 4),
            probe_radar_stack(&client, 6),
            probe_edns(&client),
            probe_head_reachable(
                &client,
                "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js",
            ),
            probe_head_reachable(&client, "https://www.google.com/generate_204"),
        );

        // Second DNS lookup right after the first (matches who-are-you rotation detection)
        // plus 2 warm RTT pings to Cloudflare trace + PTR & Tor check for primary IP.
        let primary_ip = cf_trace_1
            .as_ref()
            .and_then(|(m, _, _)| m.get("ip").cloned())
            .or_else(|| {
                geo.as_ref()
                    .and_then(|g| g.get("ip").and_then(Value::as_str).map(str::to_owned))
            })
            .unwrap_or_default();

        let (dns2, rtt_2, rtt_3, ptr, tor) = tokio::join!(
            probe_edns(&client),
            fetch_trace(&client, "https://www.cloudflare.com/cdn-cgi/trace?rtt=1"),
            fetch_trace(&client, "https://www.cloudflare.com/cdn-cgi/trace?rtt=2"),
            async {
                if primary_ip.is_empty() {
                    None
                } else {
                    lookup_ptr(&client, &primary_ip).await
                }
            },
            check_tor_exit(&client, &primary_ip),
        );

        let mut rtt_samples = Vec::new();
        if let Some((_, _, ms)) = &cf_trace_1 {
            rtt_samples.push(*ms);
        }
        if let Some((_, _, ms)) = &rtt_2 {
            rtt_samples.push(*ms);
        }
        if let Some((_, _, ms)) = &rtt_3 {
            rtt_samples.push(*ms);
        }
        let proxy_rtt_ms = rtt_samples.iter().copied().min();

        let trace_map = cf_trace_1
            .as_ref()
            .map(|(m, _, _)| m.clone())
            .unwrap_or_default();
        let server_at_ms = cf_trace_1
            .as_ref()
            .and_then(|(_, d, _)| *d)
            .unwrap_or_else(now_ms);

        let cf_loc = trace_map
            .get("loc")
            .cloned()
            .filter(|c| !c.is_empty() && c != "XX");
        let geo_country = geo
            .as_ref()
            .and_then(|g| g.get("country").and_then(Value::as_str))
            .map(str::to_owned)
            .or(cf_loc);

        let ex_cf = if let Some(ip) = trace_map.get("ip") {
            let mut parts = Vec::new();
            if let Some(colo) = trace_map.get("colo")
                && !colo.is_empty()
            {
                parts.push(colo.clone());
            }
            if let Some(warp) = trace_map.get("warp")
                && !warp.is_empty()
                && warp != "off"
            {
                parts.push("WARP".to_owned());
            }
            Some(json!({
                "ip": ip,
                "cc": trace_map.get("loc"),
                "note": parts.join(" · "),
            }))
        } else {
            None
        };

        let ex_intl = geo.as_ref().and_then(|g| {
            let ip = g.get("ip").and_then(Value::as_str)?;
            Some(json!({
                "ip": ip,
                "cc": g.get("country").and_then(Value::as_str),
                "note": g.get("isp")
                    .or_else(|| g.get("asOrganization"))
                    .and_then(Value::as_str)
                    .unwrap_or(""),
            }))
        });

        let ip_ver = if primary_ip.contains(':') { 6 } else { 4 };

        json!({
            "ok": !primary_ip.is_empty(),
            "providerProxyUnsupported": false,
            "proxyMode": proxy_mode,
            "checkedAt": now_seconds(),
            "srv": {
                "ip": primary_ip,
                "v": ip_ver,
                "at": server_at_ms,
                "ptr": ptr,
                "cf": {
                    "country": geo_country,
                    "city": geo.as_ref().and_then(|g| g.get("city")).cloned().unwrap_or(Value::Null),
                    "region": geo.as_ref().and_then(|g| g.get("region")).cloned().unwrap_or(Value::Null),
                    "postalCode": geo.as_ref().and_then(|g| g.get("postalCode")).cloned().unwrap_or(Value::Null),
                    "latitude": geo.as_ref().and_then(|g| g.get("latitude")).cloned().unwrap_or(Value::Null),
                    "longitude": geo.as_ref().and_then(|g| g.get("longitude")).cloned().unwrap_or(Value::Null),
                    "timezone": geo.as_ref().and_then(|g| g.get("timezone")).cloned().unwrap_or(Value::Null),
                    "asn": geo.as_ref().and_then(|g| g.get("asn")).cloned().unwrap_or(Value::Null),
                    "asOrganization": geo.as_ref().and_then(|g| g.get("asOrganization")).cloned().unwrap_or(Value::Null),
                    "colo": trace_map.get("colo"),
                    "httpProtocol": trace_map.get("http"),
                    "tlsVersion": trace_map.get("tls"),
                    "clientTcpRtt": proxy_rtt_ms,
                },
                "h": {}
            },
            "trace": {
                "ip": trace_map.get("ip"),
                "loc": trace_map.get("loc"),
                "colo": trace_map.get("colo"),
                "http": trace_map.get("http"),
                "tls": trace_map.get("tls"),
                "kex": trace_map.get("kex"),
                "sni": trace_map.get("sni"),
                "warp": trace_map.get("warp"),
                "gateway": trace_map.get("gateway"),
            },
            "rtt": {
                "proxyMs": proxy_rtt_ms,
                "samples": rtt_samples,
            },
            "tor": tor,
            "dns": {
                "first": dns1,
                "second": dns2,
            },
            "exits": {
                "ex_cn": ex_cn,
                "ex_intl": ex_intl,
                "ex_gpt": ex_gpt,
                "ex_claude": ex_claude,
                "ex_cf": ex_cf,
            },
            "stack": {
                "v4": v4_stack,
                "v6": v6_stack,
            },
            "adblockNet": {
                "adReachable": ad_head,
                "googleReachable": google_head,
            }
        })
        })
        .await
        .map_err(|_| "网络探测超时，请检查当前代理链路是否畅通".to_owned())
    })
}

pub(crate) fn run_tracker_probe(
    service: &WindowService,
    connection_id: &str,
    profile_id: &str,
) -> Result<Value, String> {
    let record = service
        .store
        .get(profile_id)
        .map_err(|_| "无法读取当前 Profile".to_owned())?;
    if record.binding.connection_id != connection_id {
        return Err("Profile 不属于当前连接作用域".to_owned());
    }
    if record.proxy_mode == ProxyMode::Provider {
        return Err("厂商内置代理无法从宿主执行追踪探测".to_owned());
    }

    let resolved = service
        .resolve_proxy_for_record(&record)
        .map_err(|e| e.message)?;
    let proxy_url = resolved.connection_url;
    let parsed_cfg = proxy_url.as_deref().and_then(|u| parse_proxy(u).ok());

    let runtime = Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .map_err(|_| "无法初始化追踪探测运行时".to_owned())?;

    runtime.block_on(async move {
        let client = build_profile_client(proxy_url.as_deref(), parsed_cfg.as_ref())?;
        let futs = TRACKERS.iter().map(|(name, url)| {
            let client = client.clone();
            let name = (*name).to_owned();
            let url = (*url).to_owned();
            async move {
                let started = Instant::now();
                match client.head(&url).send().await {
                    Ok(_) => json!({
                        "name": name,
                        "status": "ok",
                        "latencyMs": started.elapsed().as_millis().max(1) as u64,
                    }),
                    Err(_) => {
                        let elapsed = started.elapsed().as_millis() as u64;
                        let status = if elapsed < 50 { "blocked" } else { "net" };
                        json!({
                            "name": name,
                            "status": status,
                            "latencyMs": elapsed.max(1),
                        })
                    }
                }
            }
        });
        let items = join_all(futs).await;
        Ok::<Value, String>(json!({ "items": items }))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_ipv4_and_ipv6_reverse_ptr_names() {
        assert_eq!(
            ptr_arpa_name("1.2.3.4").as_deref(),
            Some("4.3.2.1.in-addr.arpa")
        );
        assert_eq!(
            ptr_arpa_name("2001:db8::1").as_deref(),
            Some("1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.8.b.d.0.1.0.0.2.ip6.arpa")
        );
        assert_eq!(ptr_arpa_name("not-an-ip"), None);
    }

    #[test]
    fn parses_cloudflare_trace_and_http_dates() {
        let parsed = parse_cloudflare_trace("ip=203.0.113.5\nloc=US\ncolo=LAX\nwarp=off\n");
        assert_eq!(parsed.get("ip").map(String::as_str), Some("203.0.113.5"));
        assert_eq!(parsed.get("loc").map(String::as_str), Some("US"));
        assert_eq!(parsed.get("colo").map(String::as_str), Some("LAX"));
        assert_eq!(
            parse_http_date_ms("Thu, 01 Jan 1970 00:00:05 GMT"),
            Some(5_000)
        );
    }

    #[test]
    fn normalizes_socks5_to_remote_dns_socks5h_and_sanitizes_credentials() {
        assert_eq!(
            normalize_proxy_for_reqwest("socks5://user:secret@proxy.example:1080"),
            "socks5h://user:secret@proxy.example:1080"
        );
        let red = sanitize_error("proxy error for http://u:p@1.2.3.4:8080 failed", None);
        assert!(!red.contains("u:p"));
        assert!(red.contains("***@1.2.3.4:8080"));
    }
}
