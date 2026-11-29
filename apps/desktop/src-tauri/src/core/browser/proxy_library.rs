use super::{
    local_api::parse_proxy,
    provider::{BrowserError, BrowserResult},
};
use crate::core::{
    database::open_database, window_service::WindowService, window_store::now_seconds,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use std::{
    io::Read,
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};
use tauri::State;
use tokio::runtime::Builder;
use uuid::Uuid;

const MAX_ENTRIES: usize = 10_000;
const MAX_BODY: u64 = 65_536;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProxyKind {
    Http,
    Https,
    Socks5,
}
impl ProxyKind {
    fn scheme(&self) -> &'static str {
        match self {
            Self::Http => "http",
            Self::Https => "https",
            Self::Socks5 => "socks5",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProxyEntry {
    pub id: String,
    pub name: String,
    pub kind: ProxyKind,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
    pub country: String,
    pub notes: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProxyTestSnapshot {
    pub first_seen: String,
    pub last_seen: String,
    pub ip: String,
    pub country_code: String,
    pub country: String,
    pub region: String,
    pub city: String,
    pub isp: String,
    pub timezone: String,
    pub latitude: f64,
    pub longitude: f64,
    pub tcp_ms: Option<u64>,
    pub udp_ms: Option<u64>,
    pub udp_error: Option<String>,
    pub geo_error: Option<String>,
    pub provider: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeIpResult {
    pub before: String,
    pub ip: String,
    pub country: String,
    pub city: String,
    pub changed: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyUsage {
    pub id: String,
    pub name: String,
    pub connection_id: String,
    pub proxy_id: String,
}

fn storage(_: impl std::fmt::Display) -> BrowserError {
    BrowserError::new("storage_failed", "无法读写全局代理库")
}
fn invalid(message: &str) -> BrowserError {
    BrowserError::new("invalid_config", message)
}
fn missing() -> BrowserError {
    BrowserError::new("proxy_missing", "绑定的代理不存在，请重新选择代理")
}

fn credential(value: &str) -> String {
    let mut encoded = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~".contains(&byte) {
            encoded.push(byte as char);
        } else {
            encoded.push('%');
            encoded.push(char::from(b"0123456789ABCDEF"[(byte >> 4) as usize]));
            encoded.push(char::from(b"0123456789ABCDEF"[(byte & 15) as usize]));
        }
    }
    encoded
}

impl ProxyEntry {
    pub fn connection_url(&self) -> BrowserResult<String> {
        let host = self.host.trim();
        if host.is_empty()
            || host.len() > 253
            || host
                .chars()
                .any(|c| c.is_control() || c.is_whitespace() || "@/?#\\".contains(c))
            || self.port == 0
        {
            return Err(invalid("代理主机或端口无效"));
        }
        let host = host.trim_start_matches('[').trim_end_matches(']');
        let host = if host.parse::<std::net::Ipv6Addr>().is_ok() {
            format!("[{host}]")
        } else {
            host.into()
        };
        let auth = if self.username.is_empty() && self.password.is_empty() {
            String::new()
        } else {
            format!(
                "{}:{}@",
                credential(&self.username),
                credential(&self.password)
            )
        };
        let raw = format!("{}://{auth}{host}:{}", self.kind.scheme(), self.port);
        parse_proxy(&raw)?;
        Ok(raw)
    }
    fn normalize(mut self) -> BrowserResult<Self> {
        if self.id.len() > 128
            || self.id.chars().any(char::is_control)
            || self.name.chars().count() > 200
            || self.notes.chars().count() > 4096
            || self.country.len() > 128
            || self.username.len() > 1024
            || self.password.len() > 1024
            || self.username.chars().any(char::is_control)
            || self.password.chars().any(char::is_control)
        {
            return Err(invalid("代理字段长度或内容无效"));
        }
        let config = parse_proxy(&self.connection_url()?)?;
        self.host = config.host;
        self.name = self.name.trim().into();
        self.country = self.country.trim().into();
        Ok(self)
    }
    fn same_endpoint(&self, other: &Self) -> bool {
        self.kind == other.kind
            && self.host == other.host
            && self.port == other.port
            && self.username == other.username
            && self.password == other.password
    }
}

pub struct ProxyLibrary {
    path: PathBuf,
}
impl ProxyLibrary {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }
    fn db(&self) -> BrowserResult<Connection> {
        open_database(&self.path).map_err(storage)
    }
    pub fn list(&self) -> BrowserResult<Vec<ProxyEntry>> {
        let db = self.db()?;
        let mut query = db
            .prepare("SELECT record_json FROM browser_proxy_library ORDER BY rowid")
            .map_err(storage)?;
        query
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(storage)?
            .map(|row| decode(&row.map_err(storage)?))
            .collect()
    }
    pub fn get(&self, id: &str) -> BrowserResult<ProxyEntry> {
        read_entry(&self.db()?, id)?.ok_or_else(missing)
    }
    pub fn save(&self, entry: ProxyEntry) -> BrowserResult<ProxyEntry> {
        let mut entry = entry.normalize()?;
        if entry.id.is_empty() {
            entry.id = Uuid::new_v4().to_string();
        }
        let mut db = self.db()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        if let Some(previous) = read_entry(&tx, &entry.id)?
            && !previous.same_endpoint(&entry)
        {
            tx.execute(
                "DELETE FROM browser_proxy_tests WHERE proxy_id=?1",
                [&entry.id],
            )
            .map_err(storage)?;
        }
        write_entry(&tx, &entry)?;
        tx.commit().map_err(storage)?;
        Ok(entry)
    }
    /// Official proxy adds reuse an identical stored endpoint. The id itself is
    /// not part of the identity, so callers may submit an empty draft id.
    pub fn save_dedup(&self, entry: ProxyEntry) -> BrowserResult<ProxyEntry> {
        let candidate = entry.normalize()?;
        if let Some(existing) = self
            .list()?
            .into_iter()
            .find(|stored| stored.same_endpoint(&candidate))
        {
            return Ok(existing);
        }
        self.save(candidate)
    }
    pub(crate) fn save_inline(
        &self,
        connection_url: &str,
        reference: Option<&str>,
    ) -> BrowserResult<ProxyEntry> {
        let config = parse_proxy(connection_url)?;
        let kind = match config.protocol.as_str() {
            "http" => ProxyKind::Http,
            "https" => ProxyKind::Https,
            "socks5" => ProxyKind::Socks5,
            _ => return Err(invalid("代理协议无效")),
        };
        let mut entry = ProxyEntry {
            id: String::new(),
            name: format!("{}:{}", config.host, config.port),
            kind,
            host: config.host,
            port: config.port,
            username: config.username,
            password: config.password,
            country: String::new(),
            notes: String::new(),
        }
        .normalize()?;
        let reference = reference
            .map(str::to_owned)
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        if reference.is_empty()
            || reference.len() > 120
            || !reference
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        {
            return Err(invalid("代理引用无效"));
        }
        entry.id = format!("inline-{reference}");
        let mut db = self.db()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        if let Some(existing) = read_entry(&tx, &entry.id)? {
            if !existing.same_endpoint(&entry) {
                return Err(BrowserError::new(
                    "operation_conflict",
                    "同一操作引用的代理配置已改变",
                ));
            }
            return Ok(existing);
        }
        write_entry(&tx, &entry)?;
        tx.commit().map_err(storage)?;
        Ok(entry)
    }
    pub fn bulk_save(&self, entries: Vec<ProxyEntry>) -> BrowserResult<usize> {
        if entries.len() > MAX_ENTRIES {
            return Err(invalid("单次导入最多 10000 条代理"));
        }
        let entries = entries
            .into_iter()
            .map(ProxyEntry::normalize)
            .collect::<BrowserResult<Vec<_>>>()?;
        let mut db = self.db()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        let mut added = 0;
        for mut entry in entries {
            let duplicate: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM browser_proxy_library WHERE json_extract(record_json,'$.kind')=?1
                 AND json_extract(record_json,'$.host')=?2 AND json_extract(record_json,'$.port')=?3
                 AND json_extract(record_json,'$.username')=?4 AND json_extract(record_json,'$.password')=?5)",
                params![entry.kind.scheme(),entry.host,entry.port,entry.username,entry.password], |row| row.get(0),
            ).map_err(storage)?;
            if duplicate {
                continue;
            }
            if entry.id.is_empty() || read_entry(&tx, &entry.id)?.is_some() {
                entry.id = Uuid::new_v4().to_string();
            }
            write_entry(&tx, &entry)?;
            added += 1;
        }
        tx.commit().map_err(storage)?;
        Ok(added)
    }
    pub fn delete(&self, id: &str) -> BrowserResult<()> {
        let mut db = self.db()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        let referenced: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM profile_records WHERE json_extract(record_json,'$.proxy_id')=?1)
             OR EXISTS(SELECT 1 FROM profile_secret_refs WHERE kind='proxy' AND ref_id=?1)
             OR EXISTS(SELECT 1 FROM browser_operations WHERE phase NOT IN('committed','failed','cancelled')
               AND (json_extract(record_json,'$.payload.record.proxy_id')=?1 OR json_extract(record_json,'$.payload.previous.proxy_id')=?1))",
            [id], |row| row.get(0),
        ).map_err(storage)?;
        if referenced {
            return Err(BrowserError::new(
                "proxy_in_use",
                "代理仍被 Profile 或待确认操作使用，请先解除绑定",
            ));
        }
        tx.execute("DELETE FROM browser_proxy_library WHERE id=?1", [id])
            .map_err(storage)?;
        tx.commit().map_err(storage)
    }
    pub fn usage(&self) -> BrowserResult<Vec<ProxyUsage>> {
        let db = self.db()?;
        let mut query = db.prepare(
            "SELECT id,json_extract(record_json,'$.name'),connection_id,json_extract(record_json,'$.proxy_id')
             FROM profile_records WHERE json_extract(record_json,'$.proxy_id') IS NOT NULL ORDER BY sort_order,id",
        ).map_err(storage)?;
        query
            .query_map([], |row| {
                Ok(ProxyUsage {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    connection_id: row.get(2)?,
                    proxy_id: row.get(3)?,
                })
            })
            .map_err(storage)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(storage)
    }
    pub fn history(&self, id: &str) -> BrowserResult<Vec<ProxyTestSnapshot>> {
        let db = self.db()?;
        let mut query = db
            .prepare(
                "SELECT record_json FROM browser_proxy_tests WHERE proxy_id=?1 ORDER BY sequence",
            )
            .map_err(storage)?;
        query
            .query_map([id], |row| row.get::<_, String>(0))
            .map_err(storage)?
            .map(|row| serde_json::from_str(&row.map_err(storage)?).map_err(storage))
            .collect()
    }
    pub fn rotation_ids(&self) -> BrowserResult<Vec<String>> {
        let db = self.db()?;
        let mut query = db
            .prepare("SELECT proxy_id FROM browser_proxy_rotation ORDER BY proxy_id")
            .map_err(storage)?;
        query
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(storage)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(storage)
    }
    pub fn rotation_get(&self, id: &str) -> BrowserResult<Option<String>> {
        self.db()?
            .query_row(
                "SELECT url FROM browser_proxy_rotation WHERE proxy_id=?1",
                [id],
                |row| row.get(0),
            )
            .optional()
            .map_err(storage)
    }
    pub fn rotation_set(&self, id: &str, url: Option<&str>) -> BrowserResult<()> {
        let db = self.db()?;
        read_entry(&db, id)?.ok_or_else(missing)?;
        match rotation_url(url)? {
            Some(url) => db
                .execute(
                    "INSERT INTO browser_proxy_rotation(proxy_id,url) VALUES(?1,?2)
                     ON CONFLICT(proxy_id) DO UPDATE SET url=excluded.url",
                    params![id, url],
                )
                .map_err(storage)?,
            None => db
                .execute("DELETE FROM browser_proxy_rotation WHERE proxy_id=?1", [id])
                .map_err(storage)?,
        };
        Ok(())
    }
    fn probe_targets(&self) -> (Option<String>, Option<String>) {
        crate::core::workbench_settings::load_from_path(&self.path)
            .ok()
            .map(|s| (s.geo_custom_url, s.stun_server))
            .unwrap_or((None, None))
    }
    fn persist_snapshot(
        &self,
        entry: &ProxyEntry,
        mut snapshot: ProxyTestSnapshot,
        carry_udp: bool,
    ) -> BrowserResult<ProxyTestSnapshot> {
        if entry.id.is_empty() {
            return Ok(snapshot);
        }
        let mut db = self.db()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage)?;
        if let Some(mut saved) = read_entry(&tx, &entry.id)?
            && saved.same_endpoint(entry)
        {
            if carry_udp && entry.kind == ProxyKind::Socks5 {
                let prev: Option<String> = tx
                    .query_row(
                        "SELECT record_json FROM browser_proxy_tests WHERE proxy_id=?1 ORDER BY sequence DESC LIMIT 1",
                        [&entry.id],
                        |row| row.get(0),
                    )
                    .optional()
                    .map_err(storage)?;
                if let Some(prev) =
                    prev.and_then(|raw| serde_json::from_str::<ProxyTestSnapshot>(&raw).ok())
                {
                    snapshot.udp_ms = prev.udp_ms;
                    snapshot.udp_error = prev.udp_error;
                }
            }
            let first: Option<String> = tx
                .query_row(
                    "SELECT json_extract(record_json,'$.first_seen') FROM browser_proxy_tests
                     WHERE proxy_id=?1 AND json_extract(record_json,'$.ip')=?2 ORDER BY sequence LIMIT 1",
                    params![entry.id, snapshot.ip],
                    |row| row.get(0),
                )
                .optional()
                .map_err(storage)?;
            if !snapshot.ip.is_empty()
                && let Some(first) = first
            {
                snapshot.first_seen = first;
            }
            tx.execute(
                "INSERT INTO browser_proxy_tests(proxy_id,record_json) VALUES(?1,?2)",
                params![entry.id, serde_json::to_string(&snapshot).map_err(storage)?],
            )
            .map_err(storage)?;
            tx.execute(
                "DELETE FROM browser_proxy_tests WHERE proxy_id=?1 AND sequence NOT IN(SELECT sequence FROM browser_proxy_tests WHERE proxy_id=?1 ORDER BY sequence DESC LIMIT 20)",
                [&entry.id],
            )
            .map_err(storage)?;
            if !snapshot.country_code.is_empty()
                && (saved.country.is_empty() || saved.country == "—")
            {
                saved.country = snapshot.country_code.clone();
                write_entry(&tx, &saved)?;
            }
        }
        tx.commit().map_err(storage)?;
        Ok(snapshot)
    }
    /// Run the provider's Change IP link and report the exit actually observed.
    /// A provider refusal is reported once; rotation links are rate-limited.
    pub fn change_ip(&self, id: &str) -> BrowserResult<ChangeIpResult> {
        let entry = self.get(id)?;
        let url = self
            .rotation_get(id)?
            .ok_or_else(|| invalid("绑定代理尚未配置换 IP 链接"))?;
        let (geo_url, _) = self.probe_targets();
        // A cached result may be old, and a first ever change has none. Read
        // the exit before the provider rotates so "success" always means the
        // proxy's address actually moved, never merely that it could be read.
        let before = exit_ip(&entry, geo_url.as_deref())
            .map_err(|_| BrowserError::new("change_ip_failed", "换 IP 前无法读取代理出口 IP"))?;
        let client = reqwest::blocking::Client::builder()
            .no_proxy()
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(20))
            .build()
            .map_err(|_| invalid("无法初始化换 IP 请求"))?;
        let response = client
            .get(&url)
            .send()
            .map_err(|_| BrowserError::new("change_ip_failed", "换 IP 链接无响应或超时"))?;
        let status = response.status();
        let mut bytes = Vec::new();
        response
            .take(MAX_BODY + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| BrowserError::new("change_ip_failed", "无法读取换 IP 响应"))?;
        if bytes.len() as u64 > MAX_BODY {
            return Err(BrowserError::new("change_ip_failed", "换 IP 响应过大"));
        }
        let said = String::from_utf8_lossy(&bytes);
        if !status.is_success() {
            let detail: String = said.trim().chars().take(200).collect();
            return Err(BrowserError::new(
                "change_ip_failed",
                if detail.is_empty() {
                    format!("换 IP 服务拒绝请求（{status}）")
                } else {
                    format!("换 IP 服务拒绝请求（{status}）：{detail}")
                },
            ));
        }
        let deadline = Instant::now() + Duration::from_secs(25);
        let mut after = None;
        let mut after_elapsed = Duration::from_millis(1);
        while Instant::now() < deadline {
            let pause = deadline
                .saturating_duration_since(Instant::now())
                .min(Duration::from_secs(3));
            std::thread::sleep(pause);
            let started = Instant::now();
            let Ok(after_geo) = exit_geo(&entry, geo_url.as_deref()) else {
                continue;
            };
            after_elapsed = started.elapsed();
            let changed = before != after_geo.ip;
            after = Some(after_geo);
            if changed {
                break;
            }
        }
        let after = after.ok_or_else(|| {
            BrowserError::new(
                "change_ip_failed",
                "换 IP 请求已接受，但无法读取代理出口 IP",
            )
        })?;
        let stamp = format!("@{}", now_seconds());
        let _ = self.persist_snapshot(
            &entry,
            ProxyTestSnapshot {
                first_seen: stamp.clone(),
                last_seen: stamp,
                ip: after.ip.clone(),
                country_code: after.country_code.clone(),
                country: after.country.clone(),
                region: after.region.clone(),
                city: after.city.clone(),
                isp: after.isp.clone(),
                timezone: after.timezone.clone(),
                latitude: after.latitude,
                longitude: after.longitude,
                tcp_ms: Some(after_elapsed.as_millis().max(1) as u64),
                udp_ms: None,
                udp_error: if entry.kind == ProxyKind::Socks5 {
                    None
                } else {
                    Some("UDP 检测仅适用于 SOCKS5 代理".into())
                },
                geo_error: None,
                provider: after.provider.clone(),
            },
            true,
        );
        Ok(ChangeIpResult {
            before: before.clone(),
            changed: before != after.ip,
            ip: after.ip,
            country: after.country_code,
            city: after.city,
        })
    }
    pub fn full_test(&self, entry: ProxyEntry) -> BrowserResult<ProxyTestSnapshot> {
        let entry = entry.normalize()?;
        let (geo_url, stun_server) = self.probe_targets();
        let snapshot = probe_with(&entry, geo_url.as_deref(), stun_server.as_deref())?;
        self.persist_snapshot(&entry, snapshot, false)
    }
}

/// The provider's rotation endpoint lives beside the proxy, never inside its
/// record: it may carry a secret and must not be copied by a proxy export.
fn rotation_url(raw: Option<&str>) -> BrowserResult<Option<String>> {
    let Some(raw) = raw.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    if raw.len() > 2048 || raw.chars().any(char::is_control) {
        return Err(invalid("换 IP 链接格式无效"));
    }
    let parsed = url::Url::parse(raw).map_err(|_| invalid("换 IP 链接格式无效"))?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err(invalid("换 IP 链接必须使用 http:// 或 https://"));
    }
    Ok(Some(parsed.to_string()))
}

/// One proxied exit-IP read, for the browser's Change IP action.
pub(crate) fn probe_exit_ip(entry: &ProxyEntry) -> BrowserResult<String> {
    let snapshot = probe(entry)?;
    if snapshot.ip.is_empty() {
        return Err(BrowserError::new(
            "proxy_test_failed",
            "代理出口 IP 无法读取",
        ));
    }
    Ok(snapshot.ip)
}

fn decode(text: &str) -> BrowserResult<ProxyEntry> {
    let entry: ProxyEntry = serde_json::from_str(text).map_err(storage)?;
    entry.normalize().map_err(storage)
}
fn read_entry(db: &Connection, id: &str) -> BrowserResult<Option<ProxyEntry>> {
    let text: Option<String> = db
        .query_row(
            "SELECT record_json FROM browser_proxy_library WHERE id=?1",
            [id],
            |row| row.get(0),
        )
        .optional()
        .map_err(storage)?;
    text.map(|text| decode(&text)).transpose()
}
fn write_entry(db: &Connection, entry: &ProxyEntry) -> BrowserResult<()> {
    db.execute("INSERT INTO browser_proxy_library(id,record_json) VALUES(?1,?2) ON CONFLICT(id) DO UPDATE SET record_json=excluded.record_json",
        params![entry.id,serde_json::to_string(entry).map_err(storage)?]).map_err(storage)?;
    Ok(())
}

pub fn bulk_parse(text: &str, kind: ProxyKind) -> BrowserResult<Vec<ProxyEntry>> {
    if text.len() > 8 * 1024 * 1024 {
        return Err(invalid("代理导入文本过大"));
    }
    let mut entries = Vec::new();
    for (index, raw) in text.lines().enumerate() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if entries.len() == MAX_ENTRIES {
            return Err(invalid("单次导入最多 10000 条代理"));
        }
        let result = parse_line(line, &kind);
        entries.push(result.map_err(|_| invalid(&format!("第 {} 行代理格式无效", index + 1)))?);
    }
    Ok(entries)
}
fn parse_line(line: &str, default_kind: &ProxyKind) -> BrowserResult<ProxyEntry> {
    let (line, label) = match line.split_once("  # ") {
        Some((address, name)) => (address.trim(), Some(name.trim())),
        None => (line, None),
    };
    let (scheme, address) = match line.split_once("://") {
        Some((scheme, address)) => (scheme.to_ascii_lowercase(), address),
        None => (default_kind.scheme().into(), line),
    };
    let kind = match scheme.as_str() {
        "http" => ProxyKind::Http,
        "https" => ProxyKind::Https,
        "socks5" => ProxyKind::Socks5,
        _ => return Err(invalid("代理协议无效")),
    };
    let (host, port, username, password) = if address.contains('@') || address.starts_with('[') {
        // Bracketed IPv6 also accepts the host:port:user:password form.
        if address.starts_with('[') && !address.contains('@') {
            let (host, rest) = address
                .split_once(']')
                .ok_or_else(|| invalid("IPv6 格式无效"))?;
            let mut parts = rest
                .strip_prefix(':')
                .ok_or_else(|| invalid("代理端口缺失"))?
                .splitn(3, ':');
            (
                host.trim_start_matches('[').into(),
                parts
                    .next()
                    .unwrap_or("")
                    .parse::<u16>()
                    .map_err(|_| invalid("代理端口无效"))?,
                parts.next().unwrap_or("").into(),
                parts.next().unwrap_or("").into(),
            )
        } else {
            let config = parse_proxy(&format!("{scheme}://{address}"))?;
            (config.host, config.port, config.username, config.password)
        }
    } else {
        let mut parts = address.splitn(4, ':');
        (
            parts.next().unwrap_or("").into(),
            parts
                .next()
                .unwrap_or("")
                .parse::<u16>()
                .map_err(|_| invalid("代理端口无效"))?,
            parts.next().unwrap_or("").into(),
            parts.next().unwrap_or("").into(),
        )
    };
    ProxyEntry {
        id: Uuid::new_v4().to_string(),
        name: label
            .map(str::to_owned)
            .unwrap_or_else(|| format!("{host}:{port}")),
        kind,
        host,
        port,
        username,
        password,
        country: String::new(),
        notes: String::new(),
    }
    .normalize()
}

fn exit_ip(entry: &ProxyEntry, geo_url: Option<&str>) -> BrowserResult<String> {
    Ok(exit_geo(entry, geo_url)?.ip)
}

fn geo_failure(error: impl std::fmt::Display) -> BrowserError {
    BrowserError::new("proxy_geo_failed", format!("代理出口检测失败：{error}"))
}

fn parsed_proxy(entry: &ProxyEntry) -> BrowserResult<shardx::ParsedProxy> {
    let raw = entry.connection_url()?;
    shardx::parse_proxy(&raw).map_err(|_| invalid("代理配置无效"))
}

fn geo_for_entry(entry: &ProxyEntry, geo_url: Option<&str>) -> BrowserResult<shardx::GeoInfo> {
    let parsed = parsed_proxy(entry)?;
    let runtime = Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| BrowserError::new("proxy_test_failed", "无法初始化代理检测"))?;
    runtime
        .block_on(shardx::geo_check_via(Some(&parsed), geo_url.unwrap_or("")))
        .map_err(geo_failure)
}

fn exit_geo(entry: &ProxyEntry, geo_url: Option<&str>) -> BrowserResult<shardx::GeoInfo> {
    geo_for_entry(entry, geo_url)
}

fn probe(entry: &ProxyEntry) -> BrowserResult<ProxyTestSnapshot> {
    probe_with(entry, None, None)
}

fn probe_with(
    entry: &ProxyEntry,
    geo_url: Option<&str>,
    stun_server: Option<&str>,
) -> BrowserResult<ProxyTestSnapshot> {
    let parsed = parsed_proxy(entry)?;
    let runtime = Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| BrowserError::new("proxy_test_failed", "无法初始化代理检测"))?;
    let stamp = format!("@{}", now_seconds());
    let (geo, udp) = runtime.block_on(async {
        let geo = async {
            let started = Instant::now();
            let result = shardx::geo_check_via(Some(&parsed), geo_url.unwrap_or("")).await;
            (result, started.elapsed())
        };
        let udp = async {
            if entry.kind != ProxyKind::Socks5 {
                return (None, Some("UDP 检测仅适用于 SOCKS5 代理".into()));
            }
            match tokio::time::timeout(
                Duration::from_secs(15),
                shardx::probe_udp_with_stun(&parsed, 6_000, stun_server),
            )
            .await
            {
                Ok(Ok(ms)) => (Some(u64::try_from(ms).unwrap_or(u64::MAX)), None),
                Ok(Err(error)) => {
                    let text = error.to_string();
                    let message = if text.contains("UDP reply timeout") {
                        "SOCKS5 代理未转发 UDP，QUIC 将关闭"
                    } else if text.contains("UDP_ASSOCIATE refused") {
                        "SOCKS5 代理拒绝 UDP ASSOCIATE，QUIC 将关闭"
                    } else if text.contains("auth failed") {
                        "SOCKS5 代理认证失败，无法检测 UDP"
                    } else if text.contains("STUN") {
                        "无法连接 STUN 服务，UDP 检测未完成"
                    } else {
                        "SOCKS5 UDP 检测失败，QUIC 将关闭"
                    };
                    (None, Some(message.into()))
                }
                Err(_) => (None, Some("SOCKS5 UDP 检测超时，QUIC 将关闭".into())),
            }
        };
        tokio::join!(geo, udp)
    });

    let mut snapshot = ProxyTestSnapshot {
        first_seen: stamp.clone(),
        last_seen: stamp,
        ip: String::new(),
        country_code: String::new(),
        country: String::new(),
        region: String::new(),
        city: String::new(),
        isp: String::new(),
        timezone: String::new(),
        latitude: 0.0,
        longitude: 0.0,
        tcp_ms: None,
        udp_ms: udp.0,
        udp_error: udp.1,
        geo_error: None,
        provider: "ip-api.com / ipapi.co / ipwho.is".into(),
    };
    match geo {
        (Ok(info), elapsed) => {
            snapshot.ip = info.ip;
            snapshot.country_code = info.country_code;
            snapshot.country = info.country;
            snapshot.region = info.region;
            snapshot.city = info.city;
            snapshot.isp = info.isp;
            snapshot.timezone = info.timezone;
            snapshot.latitude = info.latitude;
            snapshot.longitude = info.longitude;
            snapshot.provider = info.provider;
            snapshot.tcp_ms = Some(elapsed.as_millis().max(1) as u64);
        }
        (Err(error), _) => {
            snapshot.geo_error = Some(format!("代理出口检测失败：{error}"));
        }
    }
    snapshot.last_seen = format!("@{}", now_seconds());
    Ok(snapshot)
}

fn library(state: &WindowService) -> ProxyLibrary {
    ProxyLibrary::new(state.store.database_path())
}
async fn run<T: Send + 'static>(
    job: impl FnOnce() -> BrowserResult<T> + Send + 'static,
) -> BrowserResult<T> {
    tauri::async_runtime::spawn_blocking(job)
        .await
        .map_err(|_| BrowserError::new("task_interrupted", "代理操作任务中断，请重新读取结果"))?
}
#[tauri::command]
pub async fn browser_proxy_list(
    state: State<'_, Arc<WindowService>>,
) -> BrowserResult<Vec<ProxyEntry>> {
    let lib = library(&state);
    run(move || lib.list()).await
}
#[tauri::command]
pub async fn browser_proxy_save(
    state: State<'_, Arc<WindowService>>,
    entry: ProxyEntry,
) -> BrowserResult<ProxyEntry> {
    let lib = library(&state);
    run(move || lib.save(entry)).await
}
#[tauri::command]
pub async fn browser_proxy_delete(
    state: State<'_, Arc<WindowService>>,
    id: String,
) -> BrowserResult<()> {
    let lib = library(&state);
    run(move || lib.delete(&id)).await
}
#[tauri::command]
pub async fn browser_proxy_usage(
    state: State<'_, Arc<WindowService>>,
) -> BrowserResult<Vec<ProxyUsage>> {
    let lib = library(&state);
    run(move || lib.usage()).await
}
#[tauri::command]
pub async fn browser_proxy_rotation_ids(
    state: State<'_, Arc<WindowService>>,
) -> BrowserResult<Vec<String>> {
    let lib = library(&state);
    run(move || lib.rotation_ids()).await
}
#[tauri::command]
pub async fn browser_proxy_rotation_get(
    state: State<'_, Arc<WindowService>>,
    id: String,
) -> BrowserResult<Option<String>> {
    let lib = library(&state);
    run(move || lib.rotation_get(&id)).await
}
#[tauri::command]
pub async fn browser_proxy_rotation_set(
    state: State<'_, Arc<WindowService>>,
    id: String,
    url: Option<String>,
) -> BrowserResult<()> {
    let lib = library(&state);
    run(move || lib.rotation_set(&id, url.as_deref())).await
}
#[tauri::command]
pub async fn browser_proxy_change_ip(
    app: tauri::AppHandle,
    state: State<'_, Arc<WindowService>>,
    id: String,
) -> BrowserResult<ChangeIpResult> {
    let lib = library(&state);
    let result = run(move || lib.change_ip(&id)).await?;
    let _ = tauri::Emitter::emit(&app, "store-changed", "proxies");
    Ok(result)
}
#[tauri::command]
pub async fn browser_proxy_bulk_parse(
    text: String,
    kind: ProxyKind,
) -> BrowserResult<Vec<ProxyEntry>> {
    run(move || bulk_parse(&text, kind)).await
}
#[tauri::command]
pub async fn browser_proxy_bulk_save(
    state: State<'_, Arc<WindowService>>,
    entries: Vec<ProxyEntry>,
) -> BrowserResult<usize> {
    let lib = library(&state);
    run(move || lib.bulk_save(entries)).await
}
#[tauri::command]
pub async fn browser_proxy_bulk_import(
    state: State<'_, Arc<WindowService>>,
    text: String,
    kind: ProxyKind,
) -> BrowserResult<usize> {
    let lib = library(&state);
    run(move || lib.bulk_save(bulk_parse(&text, kind)?)).await
}
#[tauri::command]
pub async fn browser_proxy_full_test(
    state: State<'_, Arc<WindowService>>,
    entry: ProxyEntry,
) -> BrowserResult<ProxyTestSnapshot> {
    let lib = library(&state);
    run(move || lib.full_test(entry)).await
}
#[tauri::command]
pub async fn browser_proxy_history(
    state: State<'_, Arc<WindowService>>,
    id: String,
) -> BrowserResult<Vec<ProxyTestSnapshot>> {
    let lib = library(&state);
    run(move || lib.history(&id)).await
}
#[tauri::command]
pub async fn browser_proxy_last_test(
    state: State<'_, Arc<WindowService>>,
    id: String,
) -> BrowserResult<Option<ProxyTestSnapshot>> {
    let lib = library(&state);
    run(move || Ok(lib.history(&id)?.pop())).await
}
