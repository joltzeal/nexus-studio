use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::{Map, Value, json};

use super::dto::{AgentMode, Preset};
use super::gateway::fields;
use super::service::{AgentService, HostGuard, browser_error};
use super::store::Job;
use super::{AgentResult, canonical, denied, invalid};
use crate::core::plugin_host::process::PluginCaller;
use crate::core::runtime_paths::RuntimePaths;
use crate::core::script_tasks::{
    SCRIPT_PACK_MANIFEST_FILE, SHARD_MOTION_SOURCE, ScriptCategory, ScriptDriver,
    ScriptFieldDefinition, ScriptPackManifest, WORKER_SCRIPT_SOURCE,
};

const MAX_BRIDGE_FIELDS: usize = 64;
const MAX_BRIDGE_FIELDS_BYTES: usize = 16 * 1024;
const PROTECTED_FIELDS: &[&str] = &[
    "siteOrigin",
    "expectedUserId",
    "_agentBridge",
    "_instruction",
];

struct ResolvedWarmupTask {
    pack_dir: PathBuf,
    entry_path: PathBuf,
    task_id: String,
    declared_fields: Vec<ScriptFieldDefinition>,
}

fn is_safe_identifier(value: &str) -> bool {
    let bytes = value.as_bytes();
    (2..=64).contains(&bytes.len())
        && (bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit())
        && bytes.iter().all(|b| {
            b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(*b, b'.' | b'_' | b'-')
        })
}

fn resolve_safe_pack_entry(pack_dir: &Path, entry: &str) -> Option<PathBuf> {
    let trimmed = entry.trim();
    if trimmed.is_empty()
        || trimmed.len() > 240
        || trimmed.starts_with('/')
        || trimmed.contains('\\')
        || !(trimmed.ends_with(".mjs") || trimmed.ends_with(".js"))
    {
        return None;
    }
    let rel = Path::new(trimmed);
    for comp in rel.components() {
        match comp {
            Component::Normal(part) if !part.is_empty() => {}
            _ => return None,
        }
    }
    let canonical_pack = fs::canonicalize(pack_dir).ok()?;
    let canonical_entry = fs::canonicalize(pack_dir.join(rel)).ok()?;
    if !canonical_entry.starts_with(&canonical_pack) || !canonical_entry.is_file() {
        return None;
    }
    Some(canonical_entry)
}

/// Discovers an installed CDP warmup task solely from `<space_root>/script-packs/*/raccoon.script.json`.
///
/// The host stays completely decoupled from any private script pack IDs, paths,
/// or platform-specific field names.
fn resolve_warmup_task(
    space_root: Option<&Path>,
    requested_pack_id: Option<&str>,
    requested_task_id: Option<&str>,
) -> Option<ResolvedWarmupTask> {
    let packs_root = space_root?.join("script-packs");
    let entries = fs::read_dir(&packs_root).ok()?;
    let mut dirs: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            if name_str.starts_with('.') {
                return None;
            }
            let path = entry.path();
            path.is_dir().then_some(path)
        })
        .collect();
    dirs.sort();

    for pack_dir in dirs {
        let manifest_path = pack_dir.join(SCRIPT_PACK_MANIFEST_FILE);
        let Ok(raw) = fs::read_to_string(&manifest_path) else {
            continue;
        };
        let Ok(manifest) = serde_json::from_str::<ScriptPackManifest>(&raw) else {
            continue;
        };
        if !is_safe_identifier(&manifest.id) {
            continue;
        }
        if requested_pack_id.is_some_and(|wanted| manifest.id != wanted) {
            continue;
        }
        for task in manifest.tasks {
            if task.driver != ScriptDriver::Cdp || task.category != ScriptCategory::Warmup {
                continue;
            }
            if !is_safe_identifier(&task.id) {
                continue;
            }
            if requested_task_id.is_some_and(|wanted| task.id != wanted) {
                continue;
            }
            if let Some(entry_path) = resolve_safe_pack_entry(&pack_dir, &task.entry) {
                return Some(ResolvedWarmupTask {
                    pack_dir,
                    entry_path,
                    task_id: task.id,
                    declared_fields: task.fields,
                });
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

fn build_warmup_fields(
    declared_fields: &[ScriptFieldDefinition],
    platform_origin: &str,
    expected_user_id: &Value,
    caller_fields: Option<&Map<String, Value>>,
    instruction: &str,
) -> Map<String, Value> {
    let mut fields_map = Map::new();
    for field in declared_fields {
        if PROTECTED_FIELDS.contains(&field.name.as_str()) {
            continue;
        }
        if let Some(default_value) = &field.default_value {
            fields_map.insert(field.name.clone(), default_value.clone());
        }
    }

    if let Some(extra) = caller_fields {
        for (key, value) in extra {
            if PROTECTED_FIELDS.contains(&key.as_str()) {
                continue;
            }
            fields_map.insert(key.clone(), value.clone());
        }
    }

    let trimmed = instruction.trim();
    if !trimmed.is_empty() {
        if let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(trimmed) {
            for field in declared_fields {
                if PROTECTED_FIELDS.contains(&field.name.as_str()) {
                    continue;
                }
                if let Some(value) = obj.get(&field.name) {
                    fields_map.insert(field.name.clone(), value.clone());
                }
            }
        } else {
            fields_map.insert("_instruction".into(), json!(trimmed));
        }
    }

    fields_map.insert("siteOrigin".into(), json!(platform_origin));
    fields_map.insert("expectedUserId".into(), expected_user_id.clone());
    fields_map.insert("_agentBridge".into(), json!(true));
    fields_map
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
    /// Zero-exposure ShardBrowser warmup bridge (`agent.warmup.run`).
    ///
    /// Executes a user-installed CDP warmup task discovered via
    /// `raccoon.script.json` (`category: "warmup"`, `driver: "cdp"`) over the
    /// profile's native ShardMotion CDP WebSocket (`Runtime.enable=OFF`)
    /// without attaching Playwright. On non-ShardBrowser providers or when no
    /// matching warmup script pack is installed, returns `{ supported: false }`
    /// so the caller can cleanly fall back to its standard path.
    pub(super) fn run_warmup_bridge(
        &self,
        caller: &PluginCaller,
        job: &Job,
        guard: &HostGuard,
        payload: &Value,
        deadline: Instant,
    ) -> AgentResult<Value> {
        super::execution::require_browser(job)?;
        if job.preset != Preset::Warmup || guard.0.scope.mode != AgentMode::Browser {
            return Err(denied(
                "Zero-exposure warmup bridge is restricted to browser warmup jobs",
            ));
        }
        fields(
            payload,
            &[
                "platformOrigin",
                "expectedUserId",
                "instruction",
                "packId",
                "taskId",
                "fields",
            ],
        )?;
        if payload["platformOrigin"].as_str() != Some(job.snapshot.platform_origin.as_str()) {
            return Err(denied(
                "Warmup platform origin differs from immutable job scope",
            ));
        }
        if payload["expectedUserId"].as_str() != job.snapshot.account["platformUserId"].as_str() {
            return Err(denied(
                "Warmup expectedUserId differs from immutable bound identity",
            ));
        }

        let requested_pack_id = match payload.get("packId") {
            None | Some(Value::Null) => None,
            Some(Value::String(id)) if is_safe_identifier(id) => Some(id.as_str()),
            Some(_) => return Err(invalid("Invalid warmup script packId")),
        };
        let requested_task_id = match payload.get("taskId") {
            None | Some(Value::Null) => None,
            Some(Value::String(id)) if is_safe_identifier(id) => Some(id.as_str()),
            Some(_) => return Err(invalid("Invalid warmup script taskId")),
        };
        let caller_fields = match payload.get("fields") {
            None | Some(Value::Null) => None,
            Some(Value::Object(map)) => {
                if map.len() > MAX_BRIDGE_FIELDS
                    || canonical(&Value::Object(map.clone())).len() > MAX_BRIDGE_FIELDS_BYTES
                {
                    return Err(invalid("Warmup fields payload exceeds allowed budget"));
                }
                Some(map)
            }
            Some(_) => return Err(invalid("Warmup fields must be a JSON object")),
        };

        if job.snapshot.provider_id != "shardbrowser" {
            return Ok(json!({
                "supported": false,
                "reason": "non_shardbrowser_provider"
            }));
        }

        let space_root = self.artifacts.space_root();
        let Some(resolved) =
            resolve_warmup_task(space_root.as_deref(), requested_pack_id, requested_task_id)
        else {
            return Ok(json!({
                "supported": false,
                "reason": "warmup_pack_not_installed"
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
        if remaining < 5_000 {
            return Err(invalid("Host deadline elapsed before warmup invocation"));
        }
        let timeout_ms = remaining.saturating_sub(2_000).clamp(15_000, 110_000);

        let instruction_str = payload["instruction"].as_str().unwrap_or(&job.instruction);
        let fields_map = build_warmup_fields(
            &resolved.declared_fields,
            &job.snapshot.platform_origin,
            &job.snapshot.account["platformUserId"],
            caller_fields,
            instruction_str,
        );

        let mut cmd = Command::new(&runtime.node);
        if let Some(pkg) = runtime_package_json(&runtime) {
            cmd.env("RACCOON_RUNTIME_PACKAGE_JSON", pkg);
        }
        cmd.arg(&worker_path)
            .current_dir(&resolved.pack_dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }

        let mut child = cmd
            .spawn()
            .map_err(|_| invalid("Unable to launch zero-exposure warmup worker"))?;
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| invalid("Warmup worker stdin unavailable"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| invalid("Warmup worker stdout unavailable"))?;

        let init_frame = json!({
            "type": "init",
            "entryPath": resolved.entry_path.to_string_lossy(),
            "taskId": resolved.task_id,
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
            .map_err(|_| invalid("Failed to send init frame to warmup worker"))?;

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

        let wait_deadline = Instant::now() + Duration::from_millis(timeout_ms + 3_000);
        let mut final_frame: Option<Value> = None;
        while Instant::now() < wait_deadline {
            let slice = wait_deadline
                .saturating_duration_since(Instant::now())
                .min(Duration::from_millis(500));
            match rx.recv_timeout(slice) {
                Ok(frame) => {
                    if frame["type"] == "plugin_call" {
                        // Direct plugin calls are disabled in bridge mode; the calling agent
                        // persists observations through the fenced Rust gateway instead.
                        let id = frame["id"].as_str().unwrap_or("");
                        let reply = json!({
                            "type": "plugin_result",
                            "id": id,
                            "ok": false,
                            "error": { "code": "bridge_disabled", "message": "Handled by agent gateway" }
                        });
                        let _ = writeln!(stdin, "{reply}");
                        let _ = stdin.flush();
                    } else if frame["type"] == "result" {
                        final_frame = Some(frame);
                        break;
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
        drop(stdin);
        let _ = child.kill();
        let _ = child.wait();

        self.recheck(caller, &guard.0.scope)?;

        let Some(frame) = final_frame else {
            return Err(invalid(
                "Zero-exposure warmup worker timed out without a result",
            ));
        };
        Ok(json!({
            "supported": true,
            "status": frame["status"].as_str().unwrap_or("failed"),
            "output": frame.get("output").cloned().unwrap_or(Value::Null),
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::script_tasks::ScriptFieldType;

    #[test]
    fn resolves_warmup_task_from_installed_manifest_without_hardcoded_pack_names() {
        let root = std::env::temp_dir().join(format!("raccoon-warmup-{}", uuid::Uuid::new_v4()));
        let pack_dir = root.join("script-packs").join("custom.demo-pack");
        let tasks_dir = pack_dir.join("tasks");
        fs::create_dir_all(&tasks_dir).expect("create tasks dir");
        fs::write(
            tasks_dir.join("run.mjs"),
            "export default async () => ({})\n",
        )
        .expect("write task entry");
        fs::write(
            pack_dir.join(SCRIPT_PACK_MANIFEST_FILE),
            json!({
                "schemaVersion": 1,
                "id": "custom.demo-pack",
                "name": "Demo Warmup Pack",
                "version": "1.0.0",
                "tasks": [
                    {
                        "id": "demo-warmup",
                        "name": "Demo Warmup",
                        "category": "warmup",
                        "driver": "cdp",
                        "entry": "tasks/run.mjs",
                        "fields": [
                            { "name": "pace", "label": "Pace", "type": "text", "defaultValue": "light" }
                        ]
                    }
                ]
            })
            .to_string(),
        )
        .expect("write manifest");

        let resolved = resolve_warmup_task(Some(&root), None, None).expect("resolve warmup task");
        assert_eq!(resolved.task_id, "demo-warmup");
        assert!(resolved.entry_path.ends_with("tasks/run.mjs"));
        assert!(resolve_warmup_task(Some(&root), Some("other.pack"), None).is_none());
        assert!(
            resolve_warmup_task(Some(&root), Some("custom.demo-pack"), Some("demo-warmup"))
                .is_some()
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_traversal_entry_and_protects_immutable_scope_fields() {
        let root = std::env::temp_dir().join(format!("raccoon-warmup-{}", uuid::Uuid::new_v4()));
        let pack_dir = root.join("script-packs").join("bad.pack");
        fs::create_dir_all(&pack_dir).expect("create pack dir");
        fs::write(root.join("escape.mjs"), "export default async () => ({})\n")
            .expect("write outside file");
        fs::write(
            pack_dir.join(SCRIPT_PACK_MANIFEST_FILE),
            json!({
                "schemaVersion": 1,
                "id": "bad.pack",
                "name": "Bad Pack",
                "version": "1.0.0",
                "tasks": [
                    {
                        "id": "bad-warmup",
                        "name": "Bad",
                        "category": "warmup",
                        "driver": "cdp",
                        "entry": "../../escape.mjs"
                    }
                ]
            })
            .to_string(),
        )
        .expect("write manifest");
        assert!(resolve_warmup_task(Some(&root), None, None).is_none());
        let _ = fs::remove_dir_all(&root);

        let declared = vec![ScriptFieldDefinition {
            name: "pace".into(),
            label: "Pace".into(),
            r#type: ScriptFieldType::Text,
            required: false,
            secret: false,
            placeholder: None,
            description: None,
            default_value: Some(json!("light")),
            options: None,
            min_length: None,
            max_length: None,
            pattern: None,
            plugin_hint: None,
        }];
        let mut caller_fields = Map::new();
        caller_fields.insert("siteOrigin".into(), json!("https://evil.example"));
        caller_fields.insert("extra".into(), json!(42));

        let built = build_warmup_fields(
            &declared,
            "https://shop.example",
            &json!("12345"),
            Some(&caller_fields),
            r#"{"pace":"medium","undeclared":"ignored","expectedUserId":"999"}"#,
        );
        assert_eq!(built["pace"], json!("medium"));
        assert_eq!(built["extra"], json!(42));
        assert!(!built.contains_key("undeclared"));
        assert_eq!(built["siteOrigin"], json!("https://shop.example"));
        assert_eq!(built["expectedUserId"], json!("12345"));
        assert_eq!(built["_agentBridge"], json!(true));
    }
}
