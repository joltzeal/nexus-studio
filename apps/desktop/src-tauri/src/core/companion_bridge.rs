//! Out-of-band Native Messaging bridge for the built-in `raccoon-companion`
//! ShardBrowser extension. Keeps `--remote-debugging-port` disabled on manual
//! Profile launches and leaves `--proxy-bypass-list=<-loopback>` untouched.

use super::browser::provider::{BrowserError, BrowserResult, ProxyMode};
use super::browser::proxy_library::ProxyLibrary;
use super::group_store::GroupStore;
use super::plugin_host::PluginHost;
use super::plugin_host::manifest::Capability;
use super::plugin_ui::{
    TaskOperation, UiInput, UiProfilesInput, UiTaskInput, close_owner_sessions, execute_ui_command,
    execute_ui_profiles, execute_ui_task,
};
use super::runtime_paths::RuntimePaths;
use super::window_service::{UpdateWindowInput, WindowService};
use super::workbench_tags::TagLibrary;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::Duration;
use tauri::Manager;
use uuid::Uuid;

pub const NATIVE_HOST_NAME: &str = "com.raccoon.companion";
pub const ENV_COMPANION_BUS: &str = "RACCOON_COMPANION_BUS";
pub const ENV_COMPANION_TOKEN: &str = "RACCOON_COMPANION_TOKEN";

const MAX_NATIVE_FRAME: usize = 1024 * 1024;
const PROXY_POOL_PLUGIN_ID: &str = "studio.proxy-pool";

static BRIDGE: OnceLock<Arc<CompanionBridge>> = OnceLock::new();

#[derive(Clone)]
struct Admission {
    connection_id: String,
    profile_id: String,
}

struct CompanionBridge {
    port: u16,
    windows: Weak<WindowService>,
    host: Weak<PluginHost>,
    #[cfg_attr(not(windows), allow(dead_code))]
    node_binary: PathBuf,
    admissions: Mutex<HashMap<String, Admission>>,
}

#[derive(Deserialize)]
struct Handshake {
    token: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RpcRequest {
    request_id: String,
    method: String,
    #[serde(default)]
    params: Value,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RpcEnvelope {
    kind: &'static str,
    request_id: String,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

/// Invoked at the very start of `lib::run()` before Tauri initializes single-instance
/// or GUI windows. Chromium spawns Native Messaging hosts with `chrome-extension://<id>/`
/// as the first positional argument.
pub fn maybe_run_native_messaging_host() {
    let is_native_host = std::env::args()
        .skip(1)
        .any(|arg| arg.starts_with("chrome-extension://"));
    if !is_native_host {
        return;
    }
    let code = match run_stdio_relay() {
        Ok(()) => 0,
        Err(_) => 1,
    };
    std::process::exit(code);
}

fn run_stdio_relay() -> io::Result<()> {
    let endpoint = std::env::var(ENV_COMPANION_BUS)
        .map_err(|_| io::Error::new(io::ErrorKind::NotConnected, "missing companion bus"))?;
    let token = std::env::var(ENV_COMPANION_TOKEN)
        .map_err(|_| io::Error::new(io::ErrorKind::PermissionDenied, "missing companion token"))?;

    let stream = TcpStream::connect_timeout(
        &endpoint
            .parse()
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "invalid bus address"))?,
        Duration::from_secs(5),
    )?;
    stream.set_nodelay(true)?;
    let mut writer = stream.try_clone()?;
    let handshake = serde_json::to_string(&json!({ "token": token }))
        .map_err(|e| io::Error::other(e.to_string()))?;
    writer.write_all(handshake.as_bytes())?;
    writer.write_all(b"\n")?;
    writer.flush()?;

    // Reader thread: TCP newline JSON -> Chromium 4-byte LE framed stdout
    let reader_handle = std::thread::spawn(move || {
        let mut reader = BufReader::new(stream);
        let mut stdout = io::stdout().lock();
        let mut line = Vec::new();
        loop {
            line.clear();
            let read = match reader.read_until(b'\n', &mut line) {
                Ok(n) => n,
                Err(_) => break,
            };
            if read == 0 {
                break;
            }
            while matches!(line.last(), Some(b'\n' | b'\r')) {
                line.pop();
            }
            if line.is_empty() || line.len() > MAX_NATIVE_FRAME {
                continue;
            }
            let len = (line.len() as u32).to_le_bytes();
            if stdout.write_all(&len).is_err()
                || stdout.write_all(&line).is_err()
                || stdout.flush().is_err()
            {
                break;
            }
        }
        // Exit immediately when the Raccoon host closes or resets the TCP channel so Chromium
        // observes `port.onDisconnect` right away instead of keeping a zombie stdin-blocked port.
        std::process::exit(0);
    });

    // Main thread: Chromium 4-byte LE framed stdin -> TCP newline JSON
    let mut stdin = io::stdin().lock();
    let mut header = [0u8; 4];
    loop {
        match stdin.read_exact(&mut header) {
            Ok(()) => {}
            Err(err) if err.kind() == io::ErrorKind::UnexpectedEof => break,
            Err(err) => return Err(err),
        }
        let len = u32::from_le_bytes(header) as usize;
        if len == 0 || len > MAX_NATIVE_FRAME {
            break;
        }
        let mut payload = vec![0u8; len];
        stdin.read_exact(&mut payload)?;
        if payload.contains(&b'\n') {
            // Normalize to single-line JSON frame
            let parsed: Value = serde_json::from_slice(&payload)
                .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;
            payload = serde_json::to_vec(&parsed)
                .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;
        }
        writer.write_all(&payload)?;
        writer.write_all(b"\n")?;
        writer.flush()?;
    }
    let _ = writer.shutdown(std::net::Shutdown::Both);
    let _ = reader_handle.join();
    Ok(())
}

pub fn initialize(app: &tauri::App) -> Result<(), String> {
    if BRIDGE.get().is_some() {
        return Ok(());
    }
    let windows = app
        .try_state::<Arc<WindowService>>()
        .ok_or_else(|| "窗口服务尚未初始化".to_owned())?
        .inner()
        .clone();
    let host = app
        .try_state::<Arc<PluginHost>>()
        .ok_or_else(|| "插件宿主尚未初始化".to_owned())?
        .inner()
        .clone();
    let runtime_paths = RuntimePaths::for_app(app).unwrap_or_else(|_| RuntimePaths::development());

    let listener =
        TcpListener::bind("127.0.0.1:0").map_err(|e| format!("无法初始化窗口助手桥接：{e}"))?;
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("无法配置窗口助手桥接：{e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("无法读取窗口助手桥接端口：{e}"))?
        .port();

    let bridge = Arc::new(CompanionBridge {
        port,
        windows: Arc::downgrade(&windows),
        host: Arc::downgrade(&host),
        node_binary: runtime_paths.node,
        admissions: Mutex::new(HashMap::new()),
    });
    let _ = BRIDGE.set(Arc::clone(&bridge));

    std::thread::spawn(move || {
        while bridge.windows.strong_count() > 0 {
            match listener.accept() {
                Ok((stream, peer)) if peer.ip().is_loopback() => {
                    let bridge = Arc::clone(&bridge);
                    std::thread::spawn(move || bridge.serve_connection(stream));
                }
                Ok(_) => {}
                Err(err) if err.kind() == io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(40));
                }
                Err(_) => break,
            }
        }
    });
    Ok(())
}

pub fn revoke_profile(profile_id: &str) {
    let Some(bridge) = BRIDGE.get() else {
        return;
    };
    let mut removed_scopes = Vec::new();
    if let Ok(mut admissions) = bridge.admissions.lock() {
        admissions.retain(|_, admission| {
            if admission.profile_id == profile_id {
                removed_scopes.push((
                    admission.connection_id.clone(),
                    admission.profile_id.clone(),
                ));
                false
            } else {
                true
            }
        });
    }
    if let Some(host) = bridge.host.upgrade() {
        for (connection_id, pid) in removed_scopes {
            let owner = owner_label(&connection_id, &pid);
            close_owner_sessions(&host, &owner);
        }
    }
}

pub fn prepare_shardbrowser_launch(
    connection_id: &str,
    profile_id: &str,
    profile_folder: &Path,
    companion_ext_root: &Path,
) -> BrowserResult<Vec<(String, String)>> {
    let Some(bridge) = BRIDGE.get() else {
        // In headless unit tests without full Tauri setup, skip native host wiring gracefully.
        return Ok(Vec::new());
    };
    let allowed_origins = chromium_extension_origins(companion_ext_root);
    if allowed_origins.is_empty() {
        return Err(BrowserError::new(
            "invalid_config",
            "无法计算内置窗口助手扩展标识",
        ));
    }
    write_native_messaging_manifest(bridge, profile_folder, &allowed_origins)?;

    let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let mut admissions = bridge
        .admissions
        .lock()
        .map_err(|_| BrowserError::new("unavailable", "窗口助手会话表不可用"))?;
    admissions.retain(|_, item| item.profile_id != profile_id);
    admissions.insert(
        token.clone(),
        Admission {
            connection_id: connection_id.to_owned(),
            profile_id: profile_id.to_owned(),
        },
    );
    Ok(vec![
        (
            ENV_COMPANION_BUS.to_owned(),
            format!("127.0.0.1:{}", bridge.port),
        ),
        (ENV_COMPANION_TOKEN.to_owned(), token),
    ])
}

fn owner_label(connection_id: &str, profile_id: &str) -> String {
    format!("companion:{connection_id}:{profile_id}")
}

pub(crate) fn chromium_extension_id_from_bytes(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(32);
    for byte in &digest[..16] {
        out.push(char::from(b'a' + (byte >> 4)));
        out.push(char::from(b'a' + (byte & 0x0f)));
    }
    out
}

pub(crate) fn chromium_extension_origins(extension_root: &Path) -> Vec<String> {
    let mut ids = BTreeSet::new();
    let mut candidates = vec![extension_root.to_path_buf()];
    if let Ok(canonical) = fs::canonicalize(extension_root) {
        candidates.push(canonical);
    }

    for candidate in candidates {
        #[cfg(unix)]
        {
            use std::os::unix::ffi::OsStrExt;
            ids.insert(chromium_extension_id_from_bytes(
                candidate.as_os_str().as_bytes(),
            ));
        }
        #[cfg(windows)]
        {
            let raw = candidate.to_string_lossy();
            let stripped = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
            let mut normalized = stripped.to_owned();
            if normalized.as_bytes().get(1) == Some(&b':')
                && let Some(first) = normalized.get_mut(0..1)
            {
                first.make_ascii_uppercase();
            }
            for variant in [raw.as_ref(), stripped, normalized.as_str()] {
                let utf16: Vec<u8> = variant
                    .encode_utf16()
                    .flat_map(|unit| unit.to_le_bytes())
                    .collect();
                ids.insert(chromium_extension_id_from_bytes(&utf16));
            }
        }
    }

    ids.into_iter()
        .map(|id| format!("chrome-extension://{id}/"))
        .collect()
}

fn write_native_messaging_manifest(
    _bridge: &CompanionBridge,
    profile_folder: &Path,
    allowed_origins: &[String],
) -> BrowserResult<()> {
    let host_dir = profile_folder.join("NativeMessagingHosts");
    fs::create_dir_all(&host_dir)
        .map_err(|e| BrowserError::new("storage_failed", format!("无法创建宿主桥接目录：{e}")))?;

    #[cfg(not(windows))]
    {
        let exe = std::env::current_exe().map_err(|e| {
            BrowserError::new("unavailable", format!("无法定位当前应用可执行文件：{e}"))
        })?;
        let manifest = json!({
            "name": NATIVE_HOST_NAME,
            "description": "Raccoon Companion Host Bridge",
            "path": exe,
            "type": "stdio",
            "allowed_origins": allowed_origins,
        });
        let manifest_path = host_dir.join(format!("{NATIVE_HOST_NAME}.json"));
        let bytes = serde_json::to_vec_pretty(&manifest)
            .map_err(|e| BrowserError::new("storage_failed", e.to_string()))?;
        fs::write(&manifest_path, bytes).map_err(|e| {
            BrowserError::new("storage_failed", format!("无法写入原生消息清单：{e}"))
        })?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&manifest_path, fs::Permissions::from_mode(0o600));
        }
    }

    #[cfg(windows)]
    {
        let script_path = host_dir.join("raccoon-companion-relay.mjs");
        let cmd_path = host_dir.join("raccoon-companion-host.cmd");
        let manifest_path = host_dir.join(format!("{NATIVE_HOST_NAME}.json"));
        let relay_js = r#"import net from 'node:net';
const bus = process.env.RACCOON_COMPANION_BUS;
const token = process.env.RACCOON_COMPANION_TOKEN;
if (!bus || !token) process.exit(1);
const [host, portStr] = bus.split(':');
const sock = net.createConnection({ host, port: Number(portStr) }, () => {
  sock.write(JSON.stringify({ token }) + '\n');
});
sock.on('error', () => process.exit(1));
sock.on('close', () => process.exit(0));
let tcpBuf = '';
sock.on('data', (chunk) => {
  tcpBuf += chunk.toString('utf8');
  let idx;
  while ((idx = tcpBuf.indexOf('\n')) !== -1) {
    const line = tcpBuf.slice(0, idx).trim();
    tcpBuf = tcpBuf.slice(idx + 1);
    if (!line) continue;
    const body = Buffer.from(line, 'utf8');
    const hdr = Buffer.alloc(4);
    hdr.writeUInt32LE(body.length, 0);
    process.stdout.write(hdr);
    process.stdout.write(body);
  }
});
let inBuf = Buffer.alloc(0);
process.stdin.on('data', (chunk) => {
  inBuf = Buffer.concat([inBuf, chunk]);
  while (inBuf.length >= 4) {
    const len = inBuf.readUInt32LE(0);
    if (len === 0 || len > 1048576) process.exit(0);
    if (inBuf.length < 4 + len) break;
    const frame = inBuf.subarray(4, 4 + len).toString('utf8').replace(/[\r\n]+/g, ' ');
    inBuf = inBuf.subarray(4 + len);
    sock.write(frame + '\n');
  }
});
process.stdin.on('end', () => { sock.end(); });
"#;
        fs::write(&script_path, relay_js)
            .map_err(|e| BrowserError::new("storage_failed", e.to_string()))?;
        let node_str = _bridge.node_binary.to_string_lossy();
        let cmd_body = format!(
            "@echo off\r\n\"{}\" \"{}\" %*\r\n",
            node_str,
            script_path.to_string_lossy()
        );
        fs::write(&cmd_path, cmd_body)
            .map_err(|e| BrowserError::new("storage_failed", e.to_string()))?;
        let manifest = json!({
            "name": NATIVE_HOST_NAME,
            "description": "Raccoon Companion Host Bridge",
            "path": cmd_path,
            "type": "stdio",
            "allowed_origins": allowed_origins,
        });
        let bytes = serde_json::to_vec_pretty(&manifest)
            .map_err(|e| BrowserError::new("storage_failed", e.to_string()))?;
        fs::write(&manifest_path, bytes)
            .map_err(|e| BrowserError::new("storage_failed", e.to_string()))?;

        for reg_root in [
            r"HKCU\Software\Chromium\NativeMessagingHosts\com.raccoon.companion",
            r"HKCU\Software\ShardX\NativeMessagingHosts\com.raccoon.companion",
            r"HKCU\Software\Google\Chrome\NativeMessagingHosts\com.raccoon.companion",
        ] {
            let _ = std::process::Command::new("reg")
                .args([
                    "add",
                    reg_root,
                    "/ve",
                    "/t",
                    "REG_SZ",
                    "/d",
                    &manifest_path.to_string_lossy(),
                    "/f",
                ])
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
        }
    }

    Ok(())
}

impl CompanionBridge {
    fn serve_connection(self: Arc<Self>, stream: TcpStream) {
        // On macOS/BSD, accepted sockets inherit `O_NONBLOCK` from a non-blocking listener.
        // Switch the per-connection stream back to blocking mode before reading so idle
        // gaps between RPCs never trigger `WouldBlock` and silently drop the connection.
        let _ = stream.set_nonblocking(false);
        let _ = stream.set_nodelay(true);
        let Ok(writer_stream) = stream.try_clone() else {
            return;
        };
        let writer = Arc::new(Mutex::new(writer_stream));
        let mut reader = BufReader::new(stream);
        let Some(first_line) = read_bounded_line(&mut reader) else {
            return;
        };
        let Ok(handshake) = serde_json::from_str::<Handshake>(&first_line) else {
            return;
        };
        let admission = self
            .admissions
            .lock()
            .ok()
            .and_then(|map| map.get(&handshake.token).cloned());
        let Some(admission) = admission else {
            return;
        };

        let in_flight = Arc::new(AtomicUsize::new(0));
        const MAX_CONCURRENT_RPCS: usize = 8;

        while let Some(line) = read_bounded_line(&mut reader) {
            let Ok(req) = serde_json::from_str::<RpcRequest>(&line) else {
                continue;
            };
            if in_flight.fetch_add(1, Ordering::AcqRel) >= MAX_CONCURRENT_RPCS {
                in_flight.fetch_sub(1, Ordering::AcqRel);
                let busy = RpcEnvelope {
                    kind: "rpc-response",
                    request_id: req.request_id,
                    ok: false,
                    result: None,
                    error: Some("当前窗口助手并发探测请求过多，请稍后重试".to_owned()),
                };
                write_rpc_envelope(&writer, &busy);
                continue;
            }

            let bridge = Arc::clone(&self);
            let admission = admission.clone();
            let writer = Arc::clone(&writer);
            let in_flight = Arc::clone(&in_flight);
            std::thread::spawn(move || {
                struct InFlightGuard(Arc<AtomicUsize>);
                impl Drop for InFlightGuard {
                    fn drop(&mut self) {
                        self.0.fetch_sub(1, Ordering::AcqRel);
                    }
                }
                let _guard = InFlightGuard(in_flight);
                let envelope = match bridge.handle_rpc(&admission, &req.method, &req.params) {
                    Ok(result) => RpcEnvelope {
                        kind: "rpc-response",
                        request_id: req.request_id,
                        ok: true,
                        result: Some(result),
                        error: None,
                    },
                    Err(message) => RpcEnvelope {
                        kind: "rpc-response",
                        request_id: req.request_id,
                        ok: false,
                        result: None,
                        error: Some(message),
                    },
                };
                write_rpc_envelope(&writer, &envelope);
            });
        }
    }

    fn handle_rpc(
        &self,
        admission: &Admission,
        method: &str,
        params: &Value,
    ) -> Result<Value, String> {
        let windows = self
            .windows
            .upgrade()
            .ok_or_else(|| "Raccoon 窗口服务已关闭".to_owned())?;
        let host = self
            .host
            .upgrade()
            .ok_or_else(|| "Raccoon 插件宿主已关闭".to_owned())?;

        match method {
            "companion.bootstrap" | "companion.refresh" => build_snapshot(
                &windows,
                &host,
                &admission.connection_id,
                &admission.profile_id,
            ),
            "companion.profile.save" => save_profile_changes(
                &windows,
                &host,
                &admission.connection_id,
                &admission.profile_id,
                params,
            ),
            "companion.profile.changeIp" => change_profile_ip(
                &windows,
                &host,
                &admission.connection_id,
                &admission.profile_id,
            ),
            "companion.payment.verify" => {
                let gateway_raw = params.get("gateway").and_then(Value::as_str);
                let mode = params
                    .get("mode")
                    .and_then(Value::as_str)
                    .unwrap_or("fast")
                    .trim();
                let gateway = super::payment_verify::PaymentGateway::parse(gateway_raw)
                    .map_err(|e| e.message)?;
                let out = super::payment_verify::verify_profile(
                    &windows,
                    &admission.connection_id,
                    &admission.profile_id,
                    gateway,
                    mode,
                )
                .map_err(|e| e.message)?;
                serde_json::to_value(out).map_err(|e| e.to_string())
            }
            "companion.who.networkProbe" => super::companion_who::run_network_probe(
                &windows,
                &admission.connection_id,
                &admission.profile_id,
            ),
            "companion.who.trackerProbe" => super::companion_who::run_tracker_probe(
                &windows,
                &admission.connection_id,
                &admission.profile_id,
            ),
            "companion.pluginUi.open" => {
                let plugin_id = str_param(params, "pluginId")?;
                let view_id = str_param(params, "viewId")?;
                let owner = owner_label(&admission.connection_id, &admission.profile_id);
                let out = execute_ui_command(
                    &owner,
                    &host,
                    &windows,
                    UiInput {
                        operation: "open".into(),
                        plugin_id,
                        view_id,
                        profile_id: admission.profile_id.clone(),
                        connection_id: admission.connection_id.clone(),
                        session_id: None,
                        revision: None,
                        action_id: None,
                        values: HashMap::new(),
                    },
                )
                .map_err(|e| e.message)?;
                serde_json::to_value(out).map_err(|e| e.to_string())
            }
            "companion.pluginUi.dispatch" => {
                let plugin_id = str_param(params, "pluginId")?;
                let view_id = str_param(params, "viewId")?;
                let session_id = str_param(params, "sessionId")?;
                let revision = str_param(params, "revision")?;
                let action_id = str_param(params, "actionId")?;
                let values: HashMap<String, String> = params
                    .get("values")
                    .cloned()
                    .map(serde_json::from_value)
                    .transpose()
                    .map_err(|_| "表单字段格式无效".to_owned())?
                    .unwrap_or_default();
                let owner = owner_label(&admission.connection_id, &admission.profile_id);
                let out = execute_ui_command(
                    &owner,
                    &host,
                    &windows,
                    UiInput {
                        operation: "dispatch".into(),
                        plugin_id,
                        view_id,
                        profile_id: admission.profile_id.clone(),
                        connection_id: admission.connection_id.clone(),
                        session_id: Some(session_id),
                        revision: Some(revision),
                        action_id: Some(action_id),
                        values,
                    },
                )
                .map_err(|e| e.message)?;
                serde_json::to_value(out).map_err(|e| e.to_string())
            }
            "companion.pluginUi.close" => {
                let plugin_id = str_param(params, "pluginId")?;
                let view_id = str_param(params, "viewId")?;
                let session_id = str_param(params, "sessionId")?;
                let owner = owner_label(&admission.connection_id, &admission.profile_id);
                let out = execute_ui_command(
                    &owner,
                    &host,
                    &windows,
                    UiInput {
                        operation: "close".into(),
                        plugin_id,
                        view_id,
                        profile_id: admission.profile_id.clone(),
                        connection_id: admission.connection_id.clone(),
                        session_id: Some(session_id),
                        revision: None,
                        action_id: None,
                        values: HashMap::new(),
                    },
                )
                .map_err(|e| e.message)?;
                serde_json::to_value(out).map_err(|e| e.to_string())
            }
            "companion.pluginUi.task" => {
                let plugin_id = str_param(params, "pluginId")?;
                let view_id = str_param(params, "viewId")?;
                let identity = str_param(params, "identity")?;
                let task_id = str_param(params, "taskId")?;
                let op_raw = params
                    .get("operation")
                    .and_then(Value::as_str)
                    .unwrap_or("poll");
                let operation = if op_raw == "cancel" {
                    TaskOperation::Cancel
                } else {
                    TaskOperation::Poll
                };
                execute_ui_task(
                    &host,
                    &windows,
                    UiTaskInput {
                        plugin_id,
                        view_id,
                        profile_id: admission.profile_id.clone(),
                        connection_id: admission.connection_id.clone(),
                        identity,
                        task_id,
                        operation,
                    },
                )
                .map_err(|e| e.message)
            }
            _ => Err(format!("不支持的窗口助手方法：{method}")),
        }
    }
}

fn str_param(params: &Value, key: &str) -> Result<String, String> {
    params
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| format!("缺少必要参数：{key}"))
}

fn write_rpc_envelope(writer: &Arc<Mutex<TcpStream>>, envelope: &RpcEnvelope) {
    let Ok(encoded) = serde_json::to_string(envelope) else {
        return;
    };
    if let Ok(mut guard) = writer.lock() {
        let _ = guard.write_all(encoded.as_bytes());
        let _ = guard.write_all(b"\n");
        let _ = guard.flush();
    }
}

fn read_bounded_line(reader: &mut BufReader<TcpStream>) -> Option<String> {
    let mut bytes = Vec::new();
    loop {
        let available = match reader.fill_buf() {
            Ok(buf) => buf,
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => return None,
        };
        if available.is_empty() {
            return if bytes.is_empty() {
                None
            } else {
                String::from_utf8(bytes).ok()
            };
        }
        let count = available
            .iter()
            .position(|b| *b == b'\n')
            .map_or(available.len(), |i| i + 1);
        if bytes.len() + count > MAX_NATIVE_FRAME + 1024 {
            return None;
        }
        bytes.extend_from_slice(&available[..count]);
        reader.consume(count);
        if bytes.last() == Some(&b'\n') {
            while matches!(bytes.last(), Some(b'\n' | b'\r')) {
                bytes.pop();
            }
            return String::from_utf8(bytes).ok();
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParsedProxyChoice {
    pub proxy_mode: ProxyMode,
    pub proxy_id: Option<String>,
    pub proxy: Option<String>,
    pub proxy_plugin: Option<String>,
    pub proxy_endpoint: Option<i64>,
}

pub(crate) fn parse_proxy_choice(
    choice: &str,
    manual_proxy: &str,
) -> Result<ParsedProxyChoice, String> {
    let trimmed = choice.trim();
    if trimmed.is_empty() || trimmed == "direct" {
        return Ok(ParsedProxyChoice {
            proxy_mode: ProxyMode::Direct,
            proxy_id: None,
            proxy: None,
            proxy_plugin: None,
            proxy_endpoint: None,
        });
    }
    if trimmed == "plugin:studio.proxy-pool:default" {
        return Ok(ParsedProxyChoice {
            proxy_mode: ProxyMode::Plugin,
            proxy_id: None,
            proxy: None,
            proxy_plugin: Some(PROXY_POOL_PLUGIN_ID.to_owned()),
            proxy_endpoint: None,
        });
    }
    if let Some(rest) = trimmed.strip_prefix("plugin:studio.proxy-pool:") {
        let ep: i64 = rest
            .parse()
            .ok()
            .filter(|v| *v >= 1)
            .ok_or_else(|| "代理池端点编号无效".to_owned())?;
        return Ok(ParsedProxyChoice {
            proxy_mode: ProxyMode::Plugin,
            proxy_id: None,
            proxy: None,
            proxy_plugin: Some(PROXY_POOL_PLUGIN_ID.to_owned()),
            proxy_endpoint: Some(ep),
        });
    }
    if let Some(proxy_id) = trimmed.strip_prefix("library:") {
        let id = proxy_id.trim();
        if id.is_empty() {
            return Err("全局代理库标识无效".to_owned());
        }
        return Ok(ParsedProxyChoice {
            proxy_mode: ProxyMode::Manual,
            proxy_id: Some(id.to_owned()),
            proxy: None,
            proxy_plugin: None,
            proxy_endpoint: None,
        });
    }
    if trimmed == "manual" {
        let addr = manual_proxy.trim();
        if addr.is_empty() {
            return Err("请填写手动代理地址".to_owned());
        }
        return Ok(ParsedProxyChoice {
            proxy_mode: ProxyMode::Manual,
            proxy_id: None,
            proxy: Some(addr.to_owned()),
            proxy_plugin: None,
            proxy_endpoint: None,
        });
    }
    Err("代理选择项格式无效".to_owned())
}

fn save_profile_changes(
    windows: &Arc<WindowService>,
    host: &Arc<PluginHost>,
    connection_id: &str,
    profile_id: &str,
    params: &Value,
) -> Result<Value, String> {
    let record = windows
        .store
        .get(profile_id)
        .map_err(|_| "读取当前窗口记录失败".to_owned())?;
    if record.binding.connection_id != connection_id
        || !record.binding.provider_id.supports_chromium_extensions()
    {
        return Err("窗口归属校验失败".to_owned());
    }
    let name = params
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Profile 名称不能为空".to_owned())?
        .to_owned();
    let note = params
        .get("note")
        .and_then(Value::as_str)
        .unwrap_or(&record.settings.note)
        .to_owned();
    let proxy_choice = params
        .get("proxyChoice")
        .and_then(Value::as_str)
        .unwrap_or("direct");
    let manual_proxy = params
        .get("manualProxy")
        .and_then(Value::as_str)
        .unwrap_or("");
    let parsed_proxy = parse_proxy_choice(proxy_choice, manual_proxy)?;

    let group_id = windows.store.group_id(profile_id).unwrap_or(None);

    let mut settings = record.settings.clone();
    settings.note = note;

    windows
        .update(UpdateWindowInput {
            id: profile_id.to_owned(),
            name,
            color: record.color.clone(),
            pinned: Some(record.pinned),
            tag_ids: record.tag_ids.clone(),
            extension_ids: record.extension_ids.clone(),
            proxy_mode: parsed_proxy.proxy_mode,
            proxy: parsed_proxy.proxy,
            proxy_id: parsed_proxy.proxy_id,
            proxy_plugin: parsed_proxy.proxy_plugin,
            proxy_endpoint: parsed_proxy.proxy_endpoint,
            settings,
            group_id,
        })
        .map_err(|e| e.message)?;

    build_snapshot(windows, host, connection_id, profile_id)
}

fn change_profile_ip(
    windows: &Arc<WindowService>,
    host: &Arc<PluginHost>,
    connection_id: &str,
    profile_id: &str,
) -> Result<Value, String> {
    let record = windows
        .store
        .get(profile_id)
        .map_err(|_| "读取当前窗口记录失败".to_owned())?;
    if record.binding.connection_id != connection_id {
        return Err("窗口归属校验失败".to_owned());
    }
    let proxy_id = record
        .proxy_id
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "当前窗口未关联支持换 IP 的全局代理库条目".to_owned())?;
    let library = ProxyLibrary::new(windows.store.database_path());
    let outcome = library.change_ip(proxy_id).map_err(|e| e.message)?;
    let snapshot = build_snapshot(windows, host, connection_id, profile_id)?;
    Ok(json!({
        "ip": outcome.ip,
        "country": outcome.country,
        "city": outcome.city,
        "changed": outcome.changed,
        "snapshot": snapshot,
    }))
}

fn build_snapshot(
    windows: &Arc<WindowService>,
    host: &Arc<PluginHost>,
    connection_id: &str,
    profile_id: &str,
) -> Result<Value, String> {
    let record = windows
        .store
        .get(profile_id)
        .map_err(|_| "无法读取当前 Profile".to_owned())?;
    if record.binding.connection_id != connection_id {
        return Err("Profile 不属于当前连接作用域".to_owned());
    }

    let db_path = windows.store.database_path();

    // Folder name
    let group_id = windows.store.group_id(profile_id).unwrap_or(None);
    let folder_name = group_id.as_deref().and_then(|gid| {
        GroupStore::new(db_path.clone())
            .ok()?
            .list_for_connection(connection_id)
            .ok()?
            .into_iter()
            .find(|g| g.id == gid)
            .map(|g| g.name)
    });

    // Tags
    let tags: Vec<String> = TagLibrary::new(db_path.clone())
        .list(connection_id)
        .ok()
        .map(|state| {
            let tag_map: HashMap<String, String> =
                state.tags.into_iter().map(|t| (t.id, t.name)).collect();
            state
                .by_profile
                .get(profile_id)
                .cloned()
                .unwrap_or_else(|| record.tag_ids.clone().unwrap_or_default())
                .into_iter()
                .filter_map(|id| tag_map.get(&id).cloned())
                .collect()
        })
        .unwrap_or_default();

    // Global Proxy Library & Rotation
    let proxy_lib = ProxyLibrary::new(db_path.clone());
    let library_entries = proxy_lib.list().unwrap_or_default();
    let rotation_set: BTreeSet<String> = proxy_lib
        .rotation_ids()
        .unwrap_or_default()
        .into_iter()
        .collect();

    let mut exit_ip: Option<String> = None;
    let mut exit_country: Option<String> = None;
    let mut can_change_ip = false;

    // Proxy Pool Plugin endpoints (if studio.proxy-pool is installed & running)
    let mut pool_available = false;
    let mut pool_endpoints: Vec<Value> = Vec::new();
    if let Ok(pool_view) = host.view_of(PROXY_POOL_PLUGIN_ID)
        && pool_view.enabled
        && pool_view.state == "running"
    {
        pool_available = true;
        if let Ok(res) = host.call(
            PROXY_POOL_PLUGIN_ID,
            Capability::ProxyProvider,
            "proxy.list",
            json!({ "page": 1, "pageSize": 100 }),
            Duration::from_secs(5),
        ) && let Some(items) = res.get("items").and_then(Value::as_array)
        {
            for item in items {
                let Some(id) = item.get("id").and_then(Value::as_i64) else {
                    continue;
                };
                let host_str = item.get("host").and_then(Value::as_str).unwrap_or("");
                let port_num = item.get("port").and_then(Value::as_u64).unwrap_or(0);
                let country = item
                    .get("country")
                    .or_else(|| item.get("exitCountry"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let name = item.get("name").and_then(Value::as_str).unwrap_or("");
                let label = if !name.is_empty() {
                    format!("{name} ({host_str}:{port_num})")
                } else if !country.is_empty() {
                    format!("[{country}] {host_str}:{port_num}")
                } else {
                    format!("{host_str}:{port_num}")
                };
                pool_endpoints.push(json!({
                    "id": id,
                    "label": label,
                    "exitIp": item.get("exitIp").and_then(Value::as_str),
                    "country": country,
                }));
            }
        }
    }

    let (proxy_source_label, saved_proxy_choice, saved_proxy_summary, saved_manual_proxy) =
        match record.proxy_mode {
            ProxyMode::Direct | ProxyMode::Provider => (
                "本机直连".to_owned(),
                "direct".to_owned(),
                "直连".to_owned(),
                String::new(),
            ),
            ProxyMode::Plugin => {
                if let Some(ep) = record.proxy_endpoint {
                    let matched = pool_endpoints
                        .iter()
                        .find(|item| item.get("id").and_then(Value::as_i64) == Some(ep));
                    if let Some(m) = matched {
                        exit_ip = m.get("exitIp").and_then(Value::as_str).map(str::to_owned);
                        exit_country = m
                            .get("country")
                            .and_then(Value::as_str)
                            .filter(|s| !s.is_empty())
                            .map(str::to_owned);
                    }
                    let summary = matched
                        .and_then(|m| m.get("label").and_then(Value::as_str))
                        .map(|l| format!("代理池 #{ep} · {l}"))
                        .unwrap_or_else(|| format!("代理池节点 #{ep}"));
                    (
                        "代理池插件".to_owned(),
                        format!("plugin:{PROXY_POOL_PLUGIN_ID}:{ep}"),
                        summary,
                        String::new(),
                    )
                } else {
                    (
                        "代理池插件".to_owned(),
                        format!("plugin:{PROXY_POOL_PLUGIN_ID}:default"),
                        "代理池默认自动分配".to_owned(),
                        String::new(),
                    )
                }
            }
            ProxyMode::Manual => {
                if let Some(pid) = record.proxy_id.as_deref().filter(|s| !s.is_empty()) {
                    can_change_ip = rotation_set.contains(pid);
                    if let Ok(hist) = proxy_lib.history(pid)
                        && let Some(last) = hist.last()
                        && !last.ip.is_empty()
                    {
                        exit_ip = Some(last.ip.clone());
                        if !last.country_code.is_empty() {
                            exit_country = Some(last.country_code.clone());
                        } else if !last.country.is_empty() {
                            exit_country = Some(last.country.clone());
                        }
                    }
                    let entry = library_entries.iter().find(|e| e.id == pid);
                    let summary = entry
                        .map(|e| {
                            if e.name.trim().is_empty() {
                                format!("{}:{}", e.host, e.port)
                            } else {
                                format!("{} ({}:{})", e.name, e.host, e.port)
                            }
                        })
                        .unwrap_or_else(|| format!("代理库条目 {pid}"));
                    (
                        "全局代理库".to_owned(),
                        format!("library:{pid}"),
                        summary,
                        String::new(),
                    )
                } else {
                    let raw = record.proxy.clone().unwrap_or_default();
                    let redacted = redact_proxy_url(&raw);
                    (
                        "独立手动代理".to_owned(),
                        "manual".to_owned(),
                        if redacted.is_empty() {
                            "未填写".to_owned()
                        } else {
                            redacted
                        },
                        raw,
                    )
                }
            }
        };

    let library_options: Vec<Value> = library_entries
        .iter()
        .map(|entry| {
            let prefix = if entry.country.is_empty() {
                String::new()
            } else {
                format!("[{}] ", entry.country)
            };
            let title = if entry.name.trim().is_empty() {
                format!("{prefix}{}:{}", entry.host, entry.port)
            } else {
                format!("{prefix}{} ({}:{})", entry.name, entry.host, entry.port)
            };
            json!({
                "id": entry.id,
                "label": title,
            })
        })
        .collect();

    // Installed Plugins + Profile UI Status
    let mut plugins_json = Vec::new();
    if let Ok(catalog) = host.catalog() {
        for view in catalog {
            if view.state == "available" {
                continue;
            }
            let identity = view
                .runtime_generation
                .as_ref()
                .filter(|g| !g.is_empty() && !view.installation.is_empty())
                .map(|g| format!("{}:{g}", view.installation));

            let profile_table = view.ui.as_ref().and_then(|u| u.profile_table.as_ref());
            let nav_icon = view.ui.as_ref().and_then(|u| u.navigation.as_ref());

            let mut status_label: Option<String> = None;
            let mut status_tone: Option<String> = None;

            if let (Some(entry), Some(id_token)) = (profile_table, identity.as_deref())
                && view.enabled
                && view.state == "running"
                && view.methods.iter().any(|m| m == "ui.profile.status")
                && let Ok(res) = execute_ui_profiles(
                    host,
                    windows,
                    UiProfilesInput {
                        plugin_id: view.id.clone(),
                        view_id: entry.view_id.clone(),
                        connection_id: connection_id.to_owned(),
                        profile_ids: vec![profile_id.to_owned()],
                        identity: id_token.to_owned(),
                    },
                )
                && let Some(first) = res
                    .get("items")
                    .and_then(Value::as_array)
                    .and_then(|arr| arr.first())
            {
                status_label = first
                    .get("label")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                status_tone = first.get("tone").and_then(Value::as_str).map(str::to_owned);
            } else if view.id == PROXY_POOL_PLUGIN_ID && record.proxy_mode == ProxyMode::Plugin {
                status_label = Some(saved_proxy_summary.clone());
                status_tone = Some("success".to_owned());
            }

            let state_label = match view.state.as_str() {
                "running" => "运行中",
                "stopped" => {
                    if view.license_required {
                        "未启动（请核对插件卡密授权）"
                    } else {
                        "已停止"
                    }
                }
                "failed" => "启动异常（自动重试中）",
                _ => &view.state,
            };

            let icon = profile_table
                .map(|e| &e.icon)
                .or_else(|| nav_icon.map(|n| &n.icon));

            plugins_json.push(json!({
                "id": view.id,
                "name": profile_table.map(|e| e.title.as_str()).unwrap_or(&view.name),
                "version": view.version,
                "enabled": view.enabled,
                "state": view.state,
                "stateLabel": state_label,
                "hasProfilePanel": profile_table.is_some(),
                "viewId": profile_table.map(|e| e.view_id.clone()),
                "identity": identity,
                "statusLabel": status_label,
                "statusTone": status_tone,
                "iconViewBox": icon.map(|i| i.view_box.clone()),
                "iconPaths": icon.map(|i| i.paths.clone()),
            }));
        }
    }

    Ok(json!({
        "theme": "system",
        "profile": {
            "id": record.id,
            "name": record.name,
            "providerId": record.binding.provider_id,
            "color": record.effective_color(),
            "folderName": folder_name,
            "tags": tags,
            "platform": record.settings.platform,
            "note": record.settings.note,
            "kernelVersion": record.kernel_version,
            "proxySourceLabel": proxy_source_label,
            "savedProxyChoice": saved_proxy_choice,
            "savedProxySummary": saved_proxy_summary,
            "savedManualProxy": saved_manual_proxy,
            "exitIp": exit_ip,
            "exitCountry": exit_country,
            "canChangeIp": can_change_ip,
        },
        "proxyOptions": {
            "library": library_options,
            "poolAvailable": pool_available,
            "poolEndpoints": pool_endpoints,
        },
        "plugins": plugins_json,
    }))
}

fn redact_proxy_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if let Ok(mut parsed) = url::Url::parse(trimmed) {
        if parsed.password().is_some() {
            let _ = parsed.set_password(Some("***"));
        }
        return parsed.to_string();
    }
    trimmed.to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chromium_extension_id_uses_base16_a_to_p_alphabet() {
        let id = chromium_extension_id_from_bytes(b"/tmp/raccoon-companion");
        assert_eq!(id.len(), 32);
        assert!(id.bytes().all(|b| (b'a'..=b'p').contains(&b)));
    }

    #[test]
    fn parse_proxy_choice_covers_direct_pool_library_and_manual() {
        assert_eq!(
            parse_proxy_choice("direct", "").unwrap().proxy_mode,
            ProxyMode::Direct
        );
        let pool_default = parse_proxy_choice("plugin:studio.proxy-pool:default", "").unwrap();
        assert_eq!(pool_default.proxy_mode, ProxyMode::Plugin);
        assert_eq!(pool_default.proxy_endpoint, None);

        let pool_pinned = parse_proxy_choice("plugin:studio.proxy-pool:42", "").unwrap();
        assert_eq!(pool_pinned.proxy_mode, ProxyMode::Plugin);
        assert_eq!(pool_pinned.proxy_endpoint, Some(42));

        let lib = parse_proxy_choice("library:px-1", "").unwrap();
        assert_eq!(lib.proxy_mode, ProxyMode::Manual);
        assert_eq!(lib.proxy_id.as_deref(), Some("px-1"));

        let manual = parse_proxy_choice("manual", "socks5://127.0.0.1:1080").unwrap();
        assert_eq!(manual.proxy_mode, ProxyMode::Manual);
        assert_eq!(manual.proxy.as_deref(), Some("socks5://127.0.0.1:1080"));
        assert!(parse_proxy_choice("manual", "   ").is_err());
    }
}
