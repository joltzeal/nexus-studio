// SPDX-License-Identifier: MIT
// Helper and sync bus adapted from ProxyShard/ShardBrowser sync_bus.rs and launch.rs
// at 99e780e2e685e5b3b5357c5baee8796e10b3ce1e. See engine/LICENSE.upstream.
//! Focused loopback transport for the kernel's generated-person helper and
//! input-sync groups.
use super::host::AutomationService;
use super::store::{invalid, storage_error};
use crate::core::browser::provider::{BrowserError, BrowserProviderId, BrowserResult};
use crate::core::browser::proxy_library::ProxyLibrary;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::Duration;

static BUS: OnceLock<Arc<HelperBus>> = OnceLock::new();
const MAX_REPORT: usize = 1024 * 1024;
type Area = (i32, i32, i32, i32);

#[derive(Clone)]
struct Admission {
    connection: String,
    profile: String,
    group: Option<String>,
    change_ip: Option<String>,
}

struct Member {
    generation: String,
    connection: String,
    profile: String,
    group: Option<String>,
    excluded: bool,
    win: WindowBox,
    writer: Arc<Mutex<TcpStream>>,
}

#[derive(Default)]
struct GroupState {
    paused: bool,
    driving: Option<String>,
    arranged: Option<(Layout, Area)>,
}

struct HelperBus {
    port: u16,
    service: Weak<AutomationService>,
    admissions: Mutex<HashMap<String, Admission>>,
    members: Mutex<HashMap<String, Member>>,
    groups: Mutex<HashMap<String, GroupState>>,
}

fn shared() -> BrowserResult<Arc<HelperBus>> {
    BUS.get()
        .cloned()
        .ok_or_else(|| BrowserError::new("unavailable", "Kernel helper bus is not initialized"))
}

#[derive(Deserialize)]
struct Hello {
    hello: String,
    token: String,
    profile: String,
    #[serde(default)]
    win: WindowBox,
}

#[derive(Debug, Clone, Copy, Default, Deserialize)]
pub struct WindowBox {
    #[serde(default)]
    w: i32,
    #[serde(default)]
    h: i32,
    #[serde(default)]
    max_w: i32,
    #[serde(default)]
    max_h: i32,
    #[serde(default)]
    fixed: bool,
}

impl WindowBox {
    fn size_for(&self, cap_w: i32, cap_h: i32) -> (i32, i32) {
        if self.w <= 0 || self.h <= 0 {
            return (cap_w.max(1), cap_h.max(1));
        }
        if self.fixed {
            return (self.w, self.h);
        }
        let ceil_w = if self.max_w > 0 { self.max_w } else { self.w };
        let ceil_h = if self.max_h > 0 { self.max_h } else { self.h };
        (cap_w.clamp(1, ceil_w), cap_h.clamp(1, ceil_h))
    }
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Layout {
    Row,
    Grid,
    Cascade,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberStatus {
    pub profile: String,
    pub excluded: bool,
    pub driving: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupStatus {
    pub group: String,
    pub members: Vec<MemberStatus>,
    pub paused: bool,
}

pub fn validate_group_name(group: &str) -> BrowserResult<()> {
    if group.is_empty()
        || group.len() > 64
        || !group
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
    {
        return Err(invalid(
            "同步组名称需为 1 至 64 个字母、数字、点、短横线或下划线",
        ));
    }
    Ok(())
}

pub fn initialize(service: &Arc<AutomationService>) -> BrowserResult<()> {
    if let Some(bus) = BUS.get() {
        if bus
            .service
            .upgrade()
            .is_some_and(|current| Arc::ptr_eq(&current, service))
        {
            return Ok(());
        }
        return Err(invalid("Helper bus is already initialized"));
    }
    let listener = TcpListener::bind("127.0.0.1:0").map_err(storage_error)?;
    listener.set_nonblocking(true).map_err(storage_error)?;
    let bus = Arc::new(HelperBus {
        port: listener.local_addr().map_err(storage_error)?.port(),
        service: Arc::downgrade(service),
        admissions: Mutex::new(HashMap::new()),
        members: Mutex::new(HashMap::new()),
        groups: Mutex::new(HashMap::new()),
    });
    BUS.set(bus.clone())
        .map_err(|_| invalid("Helper bus initialization raced"))?;
    std::thread::spawn(move || {
        while bus.service.strong_count() > 0 {
            match listener.accept() {
                Ok((stream, peer)) if peer.ip().is_loopback() => {
                    let bus = bus.clone();
                    std::thread::spawn(move || bus.serve(stream));
                }
                Ok(_) => {}
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(50));
                }
                Err(_) => break,
            }
        }
    });
    Ok(())
}

/// Called only by the managed ShardBrowser launch path, before process spawn.
/// Token admission is bound to the Raccoon UUID and immutable connection.
pub fn launch_args(
    connection_id: &str,
    profile_id: &str,
    sync_group: Option<&str>,
    change_ip_proxy_id: Option<&str>,
    helper_enabled: bool,
) -> BrowserResult<Vec<String>> {
    let bus = BUS
        .get()
        .ok_or_else(|| BrowserError::new("unavailable", "Kernel helper bus is not initialized"))?;
    let service = bus
        .service
        .upgrade()
        .ok_or_else(|| BrowserError::new("unavailable", "Automation service is closed"))?;
    let record = service.require_profile(connection_id, profile_id)?;
    if record.binding.provider_id != BrowserProviderId::ShardBrowser {
        return Err(BrowserError::unsupported(
            "The native helper bus requires ShardBrowser",
        ));
    }
    if let Some(group) = sync_group {
        validate_group_name(group)?;
    }
    if change_ip_proxy_id
        .is_some_and(|id| id.is_empty() || id.len() > 128 || id.chars().any(char::is_control))
    {
        return Err(invalid("换 IP 代理引用无效"));
    }
    let token = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    let mut admissions = bus.admissions.lock().map_err(storage_error)?;
    admissions.retain(|_, admission| admission.profile != profile_id);
    admissions.insert(
        token.clone(),
        Admission {
            connection: connection_id.into(),
            profile: profile_id.into(),
            group: sync_group.map(str::to_owned),
            change_ip: change_ip_proxy_id.map(str::to_owned),
        },
    );
    let mut args = vec![
        format!("--shardx-bus=127.0.0.1:{}", bus.port),
        format!("--shardx-bus-token={token}"),
        format!("--shardx-sync-profile={profile_id}"),
    ];
    if helper_enabled {
        args.push("--shardx-helper".into());
    }
    if let Some(group) = sync_group {
        args.push(format!("--shardx-sync-group={group}"));
    }
    Ok(args)
}

fn group_key(connection: &str, group: &str) -> String {
    serde_json::to_string(&(connection, group)).unwrap_or_else(|_| format!("{connection}:{group}"))
}

fn matching_connections(
    members: &HashMap<String, Member>,
    groups: &HashMap<String, GroupState>,
    connection: Option<&str>,
    group: &str,
) -> Vec<String> {
    if let Some(conn) = connection.filter(|value| !value.trim().is_empty()) {
        return vec![conn.to_owned()];
    }
    let mut found: Vec<String> = members
        .values()
        .filter(|member| member.group.as_deref() == Some(group))
        .map(|member| member.connection.clone())
        .collect();
    for key in groups.keys() {
        if let Ok((conn, grp)) = serde_json::from_str::<(String, String)>(key)
            && grp == group
        {
            found.push(conn);
        }
    }
    found.sort();
    found.dedup();
    found
}

pub fn fill(connection: &str, profile: &str) -> BrowserResult<usize> {
    let bus = BUS
        .get()
        .ok_or_else(|| BrowserError::new("unavailable", "Kernel helper bus is not initialized"))?;
    let key = serde_json::to_string(&(connection, profile)).map_err(storage_error)?;
    let members = bus.members.lock().map_err(storage_error)?;
    let member = members.get(&key).ok_or_else(|| {
        BrowserError::new(
            "unavailable",
            "This running kernel has no helper bus connection",
        )
    })?;
    let Some(group) = member.group.as_deref() else {
        send_line(&member.writer, "{\"fill\":true}\n").map_err(|_| {
            BrowserError::new(
                "operation_uncertain",
                "Kernel helper fill result requires inspection",
            )
        })?;
        return Ok(1);
    };

    let line = "{\"fill\":true}\n";
    let mut candidates = 0;
    let mut told = 0;
    for target in members.values().filter(|target| {
        target.connection == connection
            && target.group.as_deref() == Some(group)
            && !target.excluded
    }) {
        candidates += 1;
        if send_line(&target.writer, line).is_ok() {
            told += 1;
        }
    }
    if candidates > 0 && told == 0 {
        return Err(BrowserError::new(
            "operation_uncertain",
            "Kernel helper group fill result requires inspection",
        ));
    }
    Ok(told)
}

pub fn status(group: &str) -> BrowserResult<GroupStatus> {
    status_scoped(None, group)
}

pub fn status_scoped(connection: Option<&str>, group: &str) -> BrowserResult<GroupStatus> {
    let bus = shared()?;
    status_on(&bus, connection, group)
}

fn status_on(bus: &HelperBus, connection: Option<&str>, group: &str) -> BrowserResult<GroupStatus> {
    validate_group_name(group)?;
    let connection = connection.filter(|value| !value.trim().is_empty());
    let members = bus.members.lock().map_err(storage_error)?;
    let groups = bus.groups.lock().map_err(storage_error)?;
    let resolved_conn = connection.map(str::to_owned).or_else(|| {
        matching_connections(&members, &groups, None, group)
            .into_iter()
            .next()
    });
    let state = resolved_conn
        .as_deref()
        .and_then(|conn| groups.get(&group_key(conn, group)));
    let paused = state.is_some_and(|state| state.paused);
    let driving = state.and_then(|state| state.driving.clone());
    drop(groups);
    Ok(GroupStatus {
        group: group.into(),
        members: members
            .values()
            .filter(|member| {
                member.group.as_deref() == Some(group)
                    && connection.is_none_or(|conn| member.connection == conn)
            })
            .map(|member| MemberStatus {
                profile: member.profile.clone(),
                excluded: member.excluded,
                driving: driving.as_deref() == Some(member.profile.as_str()),
            })
            .collect(),
        paused,
    })
}

pub fn set_paused(group: &str, paused: bool) -> BrowserResult<()> {
    set_paused_scoped(None, group, paused)
}

pub fn set_paused_scoped(connection: Option<&str>, group: &str, paused: bool) -> BrowserResult<()> {
    let bus = shared()?;
    set_paused_on(&bus, connection, group, paused)
}

fn set_paused_on(
    bus: &HelperBus,
    connection: Option<&str>,
    group: &str,
    paused: bool,
) -> BrowserResult<()> {
    validate_group_name(group)?;
    let connection = connection.filter(|value| !value.trim().is_empty());
    let members = bus.members.lock().map_err(storage_error)?;
    let mut groups = bus.groups.lock().map_err(storage_error)?;
    for conn in matching_connections(&members, &groups, connection, group) {
        groups.entry(group_key(&conn, group)).or_default().paused = paused;
    }
    drop(groups);
    let line = format!("{{\"suspended\":{paused}}}\n");
    for member in members.values().filter(|member| {
        member.group.as_deref() == Some(group)
            && connection.is_none_or(|conn| member.connection == conn)
    }) {
        let _ = send_line(&member.writer, &line);
    }
    Ok(())
}

pub fn set_excluded(group: &str, profile: &str, excluded: bool) -> BrowserResult<()> {
    set_excluded_scoped(None, group, profile, excluded)
}

pub fn set_excluded_scoped(
    connection: Option<&str>,
    group: &str,
    profile: &str,
    excluded: bool,
) -> BrowserResult<()> {
    let bus = shared()?;
    set_excluded_on(&bus, connection, group, profile, excluded)
}

fn set_excluded_on(
    bus: &HelperBus,
    connection: Option<&str>,
    group: &str,
    profile: &str,
    excluded: bool,
) -> BrowserResult<()> {
    validate_group_name(group)?;
    let connection = connection.filter(|value| !value.trim().is_empty());
    let mut members = bus.members.lock().map_err(storage_error)?;
    for member in members.values_mut() {
        if member.group.as_deref() == Some(group)
            && member.profile == profile
            && connection.is_none_or(|conn| member.connection == conn)
        {
            member.excluded = excluded;
            let _ = send_line(&member.writer, &format!("{{\"suspended\":{excluded}}}\n"));
        }
    }
    Ok(())
}

pub fn stop(group: &str) -> BrowserResult<()> {
    stop_scoped(None, group)
}

pub fn stop_scoped(connection: Option<&str>, group: &str) -> BrowserResult<()> {
    let bus = shared()?;
    stop_on(&bus, connection, group)
}

fn stop_on(bus: &HelperBus, connection: Option<&str>, group: &str) -> BrowserResult<()> {
    validate_group_name(group)?;
    let connection = connection.filter(|value| !value.trim().is_empty());
    let members = bus.members.lock().map_err(storage_error)?;
    for member in members.values().filter(|member| {
        member.group.as_deref() == Some(group)
            && connection.is_none_or(|conn| member.connection == conn)
    }) {
        let _ = send_line(&member.writer, "{\"close\":true}\n");
    }
    Ok(())
}

pub fn arrange(group: &str, layout: Layout, area: Area) -> BrowserResult<()> {
    arrange_scoped(None, group, layout, area)
}

pub fn arrange_scoped(
    connection: Option<&str>,
    group: &str,
    layout: Layout,
    area: Area,
) -> BrowserResult<()> {
    let bus = shared()?;
    arrange_on(&bus, connection, group, layout, area)
}

fn arrange_on(
    bus: &HelperBus,
    connection: Option<&str>,
    group: &str,
    layout: Layout,
    area: Area,
) -> BrowserResult<()> {
    validate_group_name(group)?;
    let connection = connection.filter(|value| !value.trim().is_empty());
    let members = bus.members.lock().map_err(storage_error)?;
    let mut groups = bus.groups.lock().map_err(storage_error)?;
    for conn in matching_connections(&members, &groups, connection, group) {
        groups.entry(group_key(&conn, group)).or_default().arranged = Some((layout, area));
    }
    drop(groups);
    let targets: Vec<(&Arc<Mutex<TcpStream>>, WindowBox)> = members
        .values()
        .filter(|member| {
            member.group.as_deref() == Some(group)
                && connection.is_none_or(|conn| member.connection == conn)
        })
        .map(|member| (&member.writer, member.win))
        .collect();
    let n = targets.len();
    if n == 0 {
        return Ok(());
    }
    let (ax, ay, aw, ah) = area;
    let flexible: Vec<&WindowBox> = targets
        .iter()
        .map(|(_, window)| window)
        .filter(|window| !window.fixed)
        .collect();
    let level_h = flexible
        .iter()
        .map(|window| {
            let ceil = if window.max_h > 0 {
                window.max_h
            } else {
                window.h
            };
            if ceil > 0 { ceil } else { ah }
        })
        .min()
        .unwrap_or(ah)
        .min(ah);
    let cols = match layout {
        Layout::Row => n,
        Layout::Grid => (n as f64).sqrt().ceil() as usize,
        Layout::Cascade => n,
    };
    let rows = match layout {
        Layout::Cascade => 1,
        _ => n.div_ceil(cols.max(1)),
    };
    let sizes: Vec<(i32, i32)> = targets
        .iter()
        .map(|(_, window)| {
            let cap_w = match layout {
                Layout::Cascade => aw * 3 / 4,
                _ => aw / cols.max(1) as i32,
            };
            let cap_h = match layout {
                Layout::Cascade => ah * 3 / 4,
                _ => (ah / rows.max(1) as i32).min(level_h),
            };
            window.size_for(cap_w, cap_h)
        })
        .collect();
    let mut placed: Vec<(i32, i32, i32, i32)> = Vec::with_capacity(n);
    match layout {
        Layout::Cascade => {
            let step = 32.min(ah / (n as i32 + 1).max(1));
            for (index, (width, height)) in sizes.iter().enumerate() {
                placed.push((
                    ax + step * index as i32,
                    ay + step * index as i32,
                    *width,
                    *height,
                ));
            }
        }
        _ => {
            let mut x = ax;
            let mut y = ay;
            let mut row_h = 0;
            for (width, height) in &sizes {
                if x > ax && x + width > ax + aw {
                    x = ax;
                    y += row_h;
                    row_h = 0;
                }
                placed.push((x, y, *width, *height));
                x += width;
                row_h = row_h.max(*height);
            }
            let total: i32 = sizes.iter().map(|(width, _)| *width).sum();
            if rows == 1 && total > aw && n > 1 {
                let step = (aw - sizes[n - 1].0).max(0) / (n as i32 - 1);
                for (index, slot) in placed.iter_mut().enumerate() {
                    slot.0 = ax + step * index as i32;
                    slot.1 = ay;
                }
            }
        }
    }
    for ((writer, _), (x, y, width, height)) in targets.iter().zip(placed) {
        let _ = send_line(
            writer,
            &format!(
                "{{\"bounds\":{{\"x\":{x},\"y\":{y},\"w\":{width},\"h\":{height}}},\"activate\":true}}\n"
            ),
        );
    }
    Ok(())
}

pub fn shutdown() {
    if let Some(bus) = BUS.get() {
        if let Ok(mut members) = bus.members.lock() {
            for member in members.values() {
                let _ = member
                    .writer
                    .lock()
                    .map(|writer| writer.shutdown(std::net::Shutdown::Both));
            }
            members.clear();
        }
        if let Ok(mut admissions) = bus.admissions.lock() {
            admissions.clear();
        }
        if let Ok(mut groups) = bus.groups.lock() {
            groups.clear();
        }
    }
}

fn read_line(reader: &mut BufReader<TcpStream>) -> std::io::Result<Option<String>> {
    let mut bytes = Vec::new();
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            return if bytes.is_empty() {
                Ok(None)
            } else {
                Err(std::io::Error::other("Incomplete helper frame"))
            };
        }
        let count = available
            .iter()
            .position(|byte| *byte == b'\n')
            .map_or(available.len(), |offset| offset + 1);
        if bytes.len() + count > MAX_REPORT {
            return Err(std::io::Error::other("Helper frame exceeds limit"));
        }
        bytes.extend_from_slice(&available[..count]);
        reader.consume(count);
        if bytes.last() == Some(&b'\n') {
            return String::from_utf8(bytes)
                .map(Some)
                .map_err(std::io::Error::other);
        }
    }
}

fn send_line(writer: &Arc<Mutex<TcpStream>>, line: &str) -> std::io::Result<()> {
    let mut writer = writer
        .lock()
        .map_err(|_| std::io::Error::other("bus writer is poisoned"))?;
    writer.write_all(line.as_bytes())
}

fn is_action(line: &str) -> bool {
    serde_json::from_str::<serde_json::Map<String, Value>>(line)
        .is_ok_and(|message| message.contains_key("t"))
}

fn change_ip_answer(database: &Path, proxy_id: &str) -> Value {
    match ProxyLibrary::new(database.to_path_buf()).change_ip(proxy_id) {
        Ok(outcome) => serde_json::json!({
            "reconnect": outcome.changed,
            "change_ip_result": {
                "ok": true,
                "ip": outcome.ip,
                "country": outcome.country,
                "changed": outcome.changed
            }
        }),
        Err(error) => serde_json::json!({
            "change_ip_result": {"ok": false, "error": error.message}
        }),
    }
}

impl HelperBus {
    fn serve(&self, stream: TcpStream) {
        let _ = stream.set_nodelay(true);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
        let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
        let Ok(writer) = stream.try_clone() else {
            return;
        };
        let writer = Arc::new(Mutex::new(writer));
        let mut reader = BufReader::new(stream);
        let Ok(Some(first)) = read_line(&mut reader) else {
            return;
        };
        let Ok(hello) = serde_json::from_str::<Hello>(&first) else {
            return;
        };
        if hello.hello.len() > 256 {
            return;
        }
        let admission = self.admissions.lock().ok().and_then(|admissions| {
            admissions
                .get(&hello.token)
                .filter(|admission| admission.profile == hello.profile)
                .cloned()
        });
        let Some(admission) = admission else {
            return;
        };
        let Some(service) = self.service.upgrade() else {
            return;
        };
        if service
            .require_profile(&admission.connection, &admission.profile)
            .is_err()
        {
            return;
        }
        let key = match serde_json::to_string(&(&admission.connection, &admission.profile)) {
            Ok(key) => key,
            Err(_) => return,
        };
        let generation = uuid::Uuid::new_v4().to_string();
        let Ok(mut members) = self.members.lock() else {
            return;
        };
        members.insert(
            key.clone(),
            Member {
                generation: generation.clone(),
                connection: admission.connection.clone(),
                profile: admission.profile.clone(),
                group: admission.group.clone(),
                excluded: false,
                win: hello.win,
                writer: writer.clone(),
            },
        );
        drop(members);
        if let Some(group) = admission.group.as_deref() {
            let scoped = group_key(&admission.connection, group);
            let paused = self
                .groups
                .lock()
                .ok()
                .and_then(|groups| groups.get(&scoped).map(|state| state.paused))
                .unwrap_or(false);
            if paused {
                let _ = send_line(&writer, "{\"suspended\":true}\n");
            }
            let replay = self
                .groups
                .lock()
                .ok()
                .and_then(|groups| groups.get(&scoped).and_then(|state| state.arranged));
            if let Some((layout, area)) = replay {
                let _ = arrange_on(self, Some(&admission.connection), group, layout, area);
            }
        }
        let _ = reader.get_ref().set_read_timeout(None);
        while let Ok(Some(line)) = read_line(&mut reader) {
            let current = self.members.lock().ok().is_some_and(|members| {
                members
                    .get(&key)
                    .is_some_and(|member| member.generation == generation)
            });
            if !current {
                break;
            }
            let Ok(message) = serde_json::from_str::<Value>(&line) else {
                break;
            };
            if message.get("change_ip").and_then(Value::as_bool) == Some(true) {
                let writer = writer.clone();
                let database = service.windows.store.database_path();
                let proxy_id = admission.change_ip.clone();
                std::thread::spawn(move || {
                    let answer = match proxy_id {
                        Some(proxy_id) => change_ip_answer(&database, &proxy_id),
                        None => serde_json::json!({
                            "change_ip_result": {
                                "ok": false,
                                "error": "此 Profile 启动时未绑定带换 IP 链接的代理"
                            }
                        }),
                    };
                    let _ = send_line(&writer, &format!("{answer}\n"));
                });
                continue;
            }
            if let Some(report) = message.get("helper") {
                if service
                    .helper_report(
                        &admission.connection,
                        &admission.profile,
                        Some(report.clone()),
                    )
                    .is_err()
                {
                    break;
                }
                continue;
            }
            if is_action(&line) {
                self.fan_out(&key, &line);
            }
        }
        let removed = match self.members.lock() {
            Ok(mut members) => {
                if members
                    .get(&key)
                    .is_some_and(|member| member.generation == generation)
                {
                    members.remove(&key)
                } else {
                    None
                }
            }
            Err(_) => None,
        };
        if let Some(member) = removed {
            let still_connected = self.members.lock().ok().is_some_and(|members| {
                members
                    .values()
                    .any(|current| current.profile == member.profile)
            });
            if !still_connected {
                let _ = service.helper_report(&member.connection, &member.profile, None);
            }
            if let Some(group) = member.group.as_deref() {
                let group_empty = self.members.lock().ok().is_some_and(|members| {
                    !members.values().any(|current| {
                        current.connection == member.connection
                            && current.group.as_deref() == Some(group)
                    })
                });
                if group_empty && let Ok(mut groups) = self.groups.lock() {
                    groups.remove(&group_key(&member.connection, group));
                }
            }
        }
    }

    fn fan_out(&self, sender_key: &str, line: &str) {
        let Ok(members) = self.members.lock() else {
            return;
        };
        let Some(sender) = members.get(sender_key) else {
            return;
        };
        let Some(group) = sender.group.as_deref() else {
            return;
        };
        if sender.excluded {
            return;
        }
        let scoped = group_key(&sender.connection, group);
        let paused = self
            .groups
            .lock()
            .ok()
            .and_then(|groups| groups.get(&scoped).map(|state| state.paused))
            .unwrap_or(false);
        if paused {
            return;
        }
        if let Ok(mut groups) = self.groups.lock() {
            groups.entry(scoped).or_default().driving = Some(sender.profile.clone());
        }
        let framed = format!("{line}\n");
        for member in members.values() {
            if member.connection == sender.connection
                && member.group.as_deref() == Some(group)
                && !member.excluded
                && member.profile != sender.profile
            {
                let _ = send_line(&member.writer, &framed);
            }
        }
    }
}
