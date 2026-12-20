use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::{Map, Value, json};

use super::dto::{AgentMode, Preset};
use super::gateway::fields;
use super::service::{AgentService, HostGuard, browser_error};
use super::store::Job;
use super::{AgentResult, denied, invalid};
use crate::core::plugin_host::process::PluginCaller;
use crate::core::runtime_paths::RuntimePaths;
use crate::core::script_tasks::{
    SCRIPT_PACK_MANIFEST_FILE, SHARD_MOTION_SOURCE, WORKER_SCRIPT_SOURCE,
};

const DEFAULT_WARMUP_PACK_ID: &str = "raccoon.vinted-warmup";
const DEFAULT_WARMUP_TASK_ID: &str = "vinted-daily-warmup";

fn valid_pack_token(raw: &str) -> bool {
    !raw.is_empty()
        && raw.len() <= 120
        && raw.as_bytes()[0].is_ascii_alphanumeric()
        && raw.bytes().all(|b| {
            b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'_' | b'-')
        })
        && !raw.contains("..")
}

fn resolve_task_entry_in_pack(
    pack_dir: &Path,
    pack_id: &str,
    task_id: &str,
) -> Option<(PathBuf, PathBuf)> {
    let manifest_path = pack_dir.join(SCRIPT_PACK_MANIFEST_FILE);
    let raw = fs::read_to_string(&manifest_path).ok()?;
    let manifest: Value = serde_json::from_str(&raw).ok()?;
    if manifest["id"].as_str() != Some(pack_id) {
        return None;
    }
    let tasks = manifest["tasks"].as_array()?;
    let task = tasks
        .iter()
        .find(|item| item["id"].as_str() == Some(task_id))?;
    let entry_rel = task["entry"].as_str()?.trim();
    if entry_rel.is_empty() || entry_rel.starts_with('/') || entry_rel.contains("..") {
        return None;
    }
    let canonical_pack = fs::canonicalize(pack_dir).ok()?;
    let canonical_entry = fs::canonicalize(pack_dir.join(entry_rel)).ok()?;
    if !canonical_entry.starts_with(&canonical_pack) || !canonical_entry.is_file() {
        return None;
    }
    Some((canonical_pack, canonical_entry))
}

fn resolve_script_pack_entry(
    space_root: Option<&Path>,
    pack_id: &str,
    task_id: &str,
) -> Option<(PathBuf, PathBuf)> {
    if !valid_pack_token(pack_id) || !valid_pack_token(task_id) {
        return None;
    }
    if let Some(root) = space_root {
        let pack_dir = root.join("script-packs").join(pack_id);
        if let Some(found) = resolve_task_entry_in_pack(&pack_dir, pack_id, task_id) {
            return Some(found);
        }
    }
    if cfg!(debug_assertions) {
        let dev_root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../scripts/cdp-tasks");
        if let Ok(entries) = fs::read_dir(&dev_root) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir()
                    && let Some(found) = resolve_task_entry_in_pack(&path, pack_id, task_id)
                {
                    return Some(found);
                }
            }
        }
    }
    None
}

fn ensure_agent_worker_script(space_root: &Path) -> AgentResult<PathBuf> {
    let worker_dir = space_root.join("script-packs").join(".worker");
    fs::create_dir_all(&worker_dir)
        .map_err(|_| invalid("Unable to prepare script worker directory for warmup"))?;
    for (filename, source) in [
        ("shard-motion.mjs", SHARD_MOTION_SOURCE),
        ("stdio-worker-v1.mjs", WORKER_SCRIPT_SOURCE),
    ] {
        let target = worker_dir.join(filename);
        let needs_write = fs::read_to_string(&target)
            .map(|existing| existing != source)
            .unwrap_or(true);
        if needs_write {
            let tmp = worker_dir.join(format!("{filename}-{}.tmp", uuid::Uuid::new_v4()));
            fs::write(&tmp, source.as_bytes())
                .map_err(|_| invalid("Unable to write script worker file for warmup"))?;
            fs::rename(&tmp, &target)
                .map_err(|_| invalid("Unable to update script worker file for warmup"))?;
        }
    }
    Ok(worker_dir.join("stdio-worker-v1.mjs"))
}

fn parse_instruction_overrides(instruction: &str, fields_map: &mut Map<String, Value>) {
    let trimmed = instruction.trim();
    if trimmed.is_empty() {
        return;
    }
    if let Ok(parsed) = serde_json::from_str::<Value>(trimmed)
        && let Some(obj) = parsed.as_object()
    {
        for key in [
            "intensity",
            "pace",
            "scrollSpeed",
            "noImageMode",
            "apiReads",
            "maxDurationSec",
            "searchKeywords",
            "modules",
            "allowFavorite",
            "maxFavorites",
            "seed",
        ] {
            if let Some(value) = obj.get(key) {
                fields_map.insert(key.to_owned(), value.clone());
            }
        }
        return;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.contains("all_images") {
        fields_map.insert("noImageMode".into(), json!("all_images"));
    } else if lower.contains("cdn_only") || lower.contains("无图") {
        fields_map.insert("noImageMode".into(), json!("cdn_only"));
    }
    if lower.contains("api_only") || lower.contains("纯api") || lower.contains("仅api") {
        fields_map.insert("modules".into(), json!("none"));
    }
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    let trimmed = text.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_owned();
    }
    trimmed.chars().take(max_chars).collect()
}

fn runtime_package_json(runtime: &RuntimePaths) -> Option<PathBuf> {
    runtime
        .network_preload
        .parent()
        .and_then(Path::parent)
        .map(|dir| dir.join("package.json"))
        .filter(|pkg| pkg.is_file())
}

impl AgentService {
    /// Generalized zero-exposure ShardBrowser script pack bridge
    /// (`agent.script.execute` and legacy alias `agent.warmup.run`).
    ///
    /// Executes an installed or dev script pack over the profile's native
    /// ShardMotion CDP WebSocket (`Runtime.enable=OFF`) without attaching
    /// Playwright. On non-ShardBrowser providers or when the requested pack is
    /// absent, returns `{ supported: false }` so `sales-agent` can cleanly fall
    /// back to its built-in pure-API tools.
    pub(super) fn run_script_bridge(
        &self,
        caller: &PluginCaller,
        job: &Job,
        guard: &HostGuard,
        payload: &Value,
        deadline: Instant,
        generic_script: bool,
    ) -> AgentResult<Value> {
        super::execution::require_browser(job)?;
        if !matches!(job.preset, Preset::Warmup | Preset::InspectAccounts)
            || guard.0.scope.mode != AgentMode::Browser
        {
            return Err(denied(
                "Zero-exposure script bridge is restricted to browser patrol and warmup jobs",
            ));
        }
        if generic_script {
            fields(
                payload,
                &[
                    "packId",
                    "taskId",
                    "platformOrigin",
                    "expectedUserId",
                    "instruction",
                    "fields",
                ],
            )?;
        } else {
            fields(
                payload,
                &["platformOrigin", "expectedUserId", "instruction"],
            )?;
        }
        let pack_id = if generic_script {
            payload["packId"]
                .as_str()
                .ok_or_else(|| invalid("Script packId is required"))?
        } else {
            DEFAULT_WARMUP_PACK_ID
        };
        let task_id = if generic_script {
            payload["taskId"]
                .as_str()
                .ok_or_else(|| invalid("Script taskId is required"))?
        } else {
            DEFAULT_WARMUP_TASK_ID
        };
        if !valid_pack_token(pack_id) || !valid_pack_token(task_id) {
            return Err(invalid("Invalid script packId or taskId"));
        }
        if payload["platformOrigin"].as_str() != Some(job.snapshot.platform_origin.as_str()) {
            return Err(denied(
                "Script platform origin differs from immutable job scope",
            ));
        }
        let requested_uid = payload
            .get("expectedUserId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty());
        let frozen_uid = job.snapshot.account["platformUserId"]
            .as_str()
            .filter(|s| !s.is_empty());
        if requested_uid != frozen_uid {
            return Err(denied(
                "Script expectedUserId differs from immutable bound identity",
            ));
        }

        if job.snapshot.provider_id != "shardbrowser" {
            return Ok(json!({
                "supported": false,
                "reason": "non_shardbrowser_provider"
            }));
        }

        let space_root = self.artifacts.space_root();
        let Some((pack_dir, entry_path)) =
            resolve_script_pack_entry(space_root.as_deref(), pack_id, task_id)
        else {
            return Ok(json!({
                "supported": false,
                "reason": "script_pack_not_installed"
            }));
        };
        let Some(root_for_worker) = space_root else {
            return Ok(json!({
                "supported": false,
                "reason": "space_root_unavailable"
            }));
        };

        let _tool = guard
            .0
            .tool
            .try_lock()
            .map_err(|_| denied("Another tool is in flight for this actor"))?;
        self.verify_binding(&job.snapshot)?;
        self.verify_account(&job.snapshot, true)?;
        self.recheck(caller, &guard.0.scope)?;

        let (cdp_ws_url, runtime) = self
            .windows()?
            .agent_shard_cdp_endpoint(&job.snapshot.window_id, &job.id)
            .map_err(browser_error)?;
        let worker_path = ensure_agent_worker_script(&root_for_worker)?;

        let remaining = deadline
            .saturating_duration_since(Instant::now())
            .as_millis() as u64;
        if remaining < 8_000 {
            return Err(invalid("Host deadline elapsed before script invocation"));
        }
        // Always finish strictly before HostChannel's 95s RPC deadline so Rust
        // can cleanly cancel the worker, capture diagnostics, and return a
        // structured status instead of triggering an opaque host timeout.
        let timeout_ms = remaining.saturating_sub(5_000).clamp(12_000, 88_000);
        let max_script_sec = (timeout_ms / 1_000).saturating_sub(8).max(15);

        let mut fields_map = Map::new();
        fields_map.insert("country".into(), json!("auto"));
        let has_homepage = !job.snapshot.account["homepageUrl"]
            .as_str()
            .unwrap_or("")
            .is_empty();
        fields_map.insert(
            "siteOrigin".into(),
            if has_homepage {
                json!(job.snapshot.platform_origin.clone())
            } else {
                json!("")
            },
        );
        fields_map.insert(
            "expectedUserId".into(),
            json!(
                job.snapshot.account["platformUserId"]
                    .as_str()
                    .unwrap_or("")
            ),
        );
        fields_map.insert("intensity".into(), json!("light"));
        fields_map.insert("scrollSpeed".into(), json!("brisk"));
        fields_map.insert("noImageMode".into(), json!("cdn_only"));
        fields_map.insert("maxDurationSec".into(), json!(max_script_sec.min(76)));
        fields_map.insert(
            "apiReads".into(),
            json!("wallet,bank_accounts,messages,orders,wardrobe,profile"),
        );
        let instruction_str = payload["instruction"].as_str().unwrap_or(&job.instruction);
        parse_instruction_overrides(instruction_str, &mut fields_map);
        // Phase-scoped overrides from sales-agent (e.g. step 1 `modules: "none"` or
        // step 2 `apiReads: "none"`) apply after instruction defaults while security
        // boundaries remain host-controlled below.
        if let Some(extra) = payload.get("fields").and_then(Value::as_object) {
            for (k, v) in extra.iter().take(24) {
                if k.len() <= 64
                    && !k.starts_with('_')
                    && k != "siteOrigin"
                    && k != "expectedUserId"
                    && k != "writeToVintedAccounts"
                    && (v.is_string() || v.is_number() || v.is_boolean())
                {
                    fields_map.insert(k.clone(), v.clone());
                }
            }
        }
        let requested_sec = fields_map
            .get("maxDurationSec")
            .and_then(|v| {
                v.as_u64()
                    .or_else(|| v.as_f64().map(|f| f.max(0.0) as u64))
                    .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
            })
            .unwrap_or(max_script_sec.min(76));
        fields_map.insert(
            "maxDurationSec".into(),
            json!(requested_sec.clamp(15, max_script_sec)),
        );
        fields_map.insert("writeToVintedAccounts".into(), json!(false));
        fields_map.insert("_agentBridge".into(), json!(true));

        let mut cmd = Command::new(&runtime.node);
        if let Some(pkg) = runtime_package_json(&runtime) {
            cmd.env("RACCOON_RUNTIME_PACKAGE_JSON", pkg);
        }
        cmd.arg(&worker_path)
            .current_dir(&pack_dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }

        let mut child = cmd
            .spawn()
            .map_err(|_| invalid("Unable to launch zero-exposure script worker"))?;
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| invalid("Script worker stdin unavailable"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| invalid("Script worker stdout unavailable"))?;
        let stderr = child.stderr.take();
        let stderr_handle = std::thread::spawn(move || {
            let Some(stream) = stderr else {
                return String::new();
            };
            let mut buf = Vec::new();
            let _ = stream.take(8_192).read_to_end(&mut buf);
            truncate_chars(&String::from_utf8_lossy(&buf), 800)
        });

        let init_frame = json!({
            "type": "init",
            "entryPath": entry_path.to_string_lossy(),
            "taskId": task_id,
            "connectionId": job.snapshot.connection_id,
            "profileId": job.snapshot.window_id,
            "cdpWsUrl": cdp_ws_url,
            "dryRun": false,
            "timeoutMs": timeout_ms,
            "fields": Value::Object(fields_map),
        });
        let init_line = format!("{init_frame}\n");
        stdin
            .write_all(init_line.as_bytes())
            .and_then(|_| stdin.flush())
            .map_err(|_| invalid("Failed to send init frame to script worker"))?;

        let (tx, rx) = mpsc::channel::<Value>();
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(Result::ok) {
                if let Ok(frame) = serde_json::from_str::<Value>(&line) {
                    let is_terminal = frame["type"] == "result";
                    let _ = tx.send(frame);
                    if is_terminal {
                        break;
                    }
                }
            }
        });

        let wait_deadline = Instant::now() + Duration::from_millis(timeout_ms);
        let mut final_frame: Option<Value> = None;
        let mut recent_logs: Vec<String> = Vec::new();
        let mut timed_out = false;
        while Instant::now() < wait_deadline {
            let slice = wait_deadline
                .saturating_duration_since(Instant::now())
                .min(Duration::from_millis(500));
            match rx.recv_timeout(slice) {
                Ok(frame) => {
                    let frame_type = frame["type"].as_str().unwrap_or("");
                    if frame_type == "plugin.call" || frame_type == "plugin_call" {
                        let req_id = frame["requestId"]
                            .as_str()
                            .or_else(|| frame["id"].as_str())
                            .unwrap_or("");
                        let reply = if frame_type == "plugin.call" {
                            json!({
                                "type": "plugin.response",
                                "requestId": req_id,
                                "ok": false,
                                "error": {
                                    "code": "bridge_disabled",
                                    "message": "Handled by sales-agent gateway"
                                }
                            })
                        } else {
                            json!({
                                "type": "plugin_result",
                                "id": req_id,
                                "ok": false,
                                "error": {
                                    "code": "bridge_disabled",
                                    "message": "Handled by sales-agent gateway"
                                }
                            })
                        };
                        let _ = writeln!(stdin, "{reply}");
                        let _ = stdin.flush();
                    } else if frame_type == "log" {
                        if let Some(msg) = frame["message"].as_str() {
                            let clean = truncate_chars(msg, 240);
                            if !clean.is_empty() {
                                if recent_logs.len() >= 12 {
                                    recent_logs.remove(0);
                                }
                                recent_logs.push(clean);
                            }
                        }
                    } else if frame_type == "result" {
                        final_frame = Some(frame);
                        break;
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
        if final_frame.is_none() && Instant::now() >= wait_deadline {
            timed_out = true;
            let _ = writeln!(stdin, r#"{{"type":"cancel"}}"#);
            let _ = stdin.flush();
            let cancel_grace = deadline
                .saturating_duration_since(Instant::now())
                .saturating_sub(Duration::from_millis(2_500))
                .min(Duration::from_millis(1_500));
            let cancel_deadline = Instant::now() + cancel_grace;
            while Instant::now() < cancel_deadline {
                let slice = cancel_deadline
                    .saturating_duration_since(Instant::now())
                    .min(Duration::from_millis(200));
                match rx.recv_timeout(slice) {
                    Ok(frame) if frame["type"] == "result" => {
                        final_frame = Some(frame);
                        break;
                    }
                    Ok(frame) if frame["type"] == "log" => {
                        if let Some(msg) = frame["message"].as_str() {
                            let clean = truncate_chars(msg, 240);
                            if !clean.is_empty() {
                                if recent_logs.len() >= 12 {
                                    recent_logs.remove(0);
                                }
                                recent_logs.push(clean);
                            }
                        }
                    }
                    Ok(_) => continue,
                    Err(mpsc::RecvTimeoutError::Timeout) => continue,
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                }
            }
        }
        drop(stdin);
        let _ = child.kill();
        let _ = child.wait();
        let stderr_tail = stderr_handle.join().unwrap_or_default();

        self.recheck(caller, &guard.0.scope)?;

        let Some(frame) = final_frame else {
            let detail = if !stderr_tail.is_empty() {
                stderr_tail
            } else if let Some(last_log) = recent_logs.last() {
                format!("最后阶段：{last_log}")
            } else if timed_out {
                format!("零暴露脚本执行超过 {} 秒未返回结果", timeout_ms / 1_000)
            } else {
                "零暴露脚本工作进程异常退出且未返回结果".to_owned()
            };
            return Ok(json!({
                "supported": true,
                "status": if timed_out { "timeout" } else { "failed" },
                "currentUrl": Value::Null,
                "output": Value::Null,
                "error": {
                    "code": if timed_out { "worker_timeout" } else { "worker_exited" },
                    "message": detail,
                },
                "logs": recent_logs,
            }));
        };
        let status = if timed_out && frame["status"].as_str() == Some("cancelled") {
            "timeout"
        } else {
            frame["status"].as_str().unwrap_or("failed")
        };
        let error_val = if timed_out && frame["status"].as_str() == Some("cancelled") {
            let msg = if let Some(last_log) = recent_logs.last() {
                format!(
                    "零暴露脚本执行超过 {} 秒超时（最后阶段：{last_log}）",
                    timeout_ms / 1_000
                )
            } else {
                format!("零暴露脚本执行超过 {} 秒超时", timeout_ms / 1_000)
            };
            json!({
                "code": "worker_timeout",
                "message": msg,
            })
        } else {
            let raw_err = frame.get("error").cloned().unwrap_or(Value::Null);
            if raw_err.is_null()
                && !stderr_tail.is_empty()
                && status != "completed"
                && status != "dry_run_ok"
            {
                json!({
                    "code": "worker_stderr",
                    "message": stderr_tail,
                })
            } else {
                raw_err
            }
        };
        Ok(json!({
            "supported": true,
            "status": status,
            "currentUrl": frame.get("currentUrl").cloned().unwrap_or(Value::Null),
            "output": frame.get("output").cloned().unwrap_or(Value::Null),
            "error": error_val,
            "logs": recent_logs,
        }))
    }
}
