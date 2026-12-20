use base64::Engine as _;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

const MAX_AUDIT_LOG_ROWS: i64 = 2_000;
const AUDIT_RETENTION_MS: i64 = 90 * 24 * 60 * 60 * 1000;

use super::dto::*;
use super::scheduler::compute_next_run_at;
use super::schema::{connect_assistant_database, open_assistant_database};

#[derive(Clone)]
pub struct AssistantStore {
    db_path: PathBuf,
    attachments_dir: PathBuf,
    exports_dir: PathBuf,
}

#[derive(Debug, Clone)]
pub struct StoredSessionMeta {
    pub summary_text: Option<String>,
    pub summary_upto_message_id: Option<String>,
}

fn db_err(context: &str) -> impl FnOnce(rusqlite::Error) -> AssistantError + '_ {
    move |err| AssistantError::new("storage_error", format!("{context}: {err}"))
}

fn dir_size_bytes(path: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(path) else {
        return 0;
    };
    let mut total = 0u64;
    for entry in entries.flatten() {
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.is_dir() {
            total = total.saturating_add(dir_size_bytes(&entry.path()));
        } else if meta.is_file() {
            total = total.saturating_add(meta.len());
        }
    }
    total
}

impl AssistantStore {
    pub fn open(db_path: PathBuf, attachments_dir: PathBuf) -> AssistantResult<Self> {
        let exports_dir = db_path
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .join("assistant-exports");
        Self::open_with_exports(db_path, attachments_dir, exports_dir)
    }

    pub fn open_with_exports(
        db_path: PathBuf,
        attachments_dir: PathBuf,
        exports_dir: PathBuf,
    ) -> AssistantResult<Self> {
        fs::create_dir_all(&attachments_dir)
            .map_err(|_| AssistantError::new("storage_io", "无法创建助手附件目录"))?;
        fs::create_dir_all(&exports_dir)
            .map_err(|_| AssistantError::new("storage_io", "无法创建助手导出目录"))?;
        let _ = open_assistant_database(&db_path)?;
        let store = Self {
            db_path,
            attachments_dir,
            exports_dir,
        };
        store.recover_interrupted_state()?;
        store.prune_retention()?;
        Ok(store)
    }

    pub fn exports_dir(&self) -> &Path {
        &self.exports_dir
    }

    fn connect(&self) -> AssistantResult<Connection> {
        connect_assistant_database(&self.db_path)
    }

    pub fn recover_interrupted_state(&self) -> AssistantResult<()> {
        let mut db = self.connect()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_err("开启恢复事务失败"))?;
        let now = now_ms();

        // Converge any leftover in-flight `tool_call` or `takeover_ref` parts inside messages.
        let mut candidate_rows: Vec<(String, String)> = Vec::new();
        {
            let mut stmt = tx
                .prepare(
                    "SELECT id, parts_json FROM assistant_messages
                     WHERE status = 'streaming'
                        OR parts_json LIKE '%\"awaiting_approval\"%'
                        OR parts_json LIKE '%\"running\"%'
                        OR parts_json LIKE '%\"takeover_ref\"%'",
                )
                .map_err(db_err("查询待恢复消息失败"))?;
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(db_err("读取待恢复消息失败"))?;
            for row in rows {
                candidate_rows.push(row.map_err(db_err("解析待恢复消息失败"))?);
            }
        }
        for (msg_id, parts_json) in candidate_rows {
            if let Ok(mut parts) = serde_json::from_str::<Vec<Value>>(&parts_json) {
                let mut mutated = false;
                for part in &mut parts {
                    let Some(obj) = part.as_object_mut() else {
                        continue;
                    };
                    let kind = obj.get("type").and_then(Value::as_str).map(str::to_string);
                    match kind.as_deref() {
                        Some("tool_call") => {
                            let is_active = matches!(
                                obj.get("state").and_then(Value::as_str),
                                Some("running" | "awaiting_approval")
                            );
                            if is_active {
                                obj.insert("state".into(), Value::String("cancelled".into()));
                                if !obj.contains_key("summary") {
                                    obj.insert(
                                        "summary".into(),
                                        Value::String("应用重启，工具调用已中断".into()),
                                    );
                                }
                                mutated = true;
                            }
                        }
                        Some("takeover_ref") => {
                            let is_pending =
                                obj.get("state").and_then(Value::as_str) == Some("pending");
                            if is_pending {
                                obj.insert("state".into(), Value::String("cancelled".into()));
                                mutated = true;
                            }
                        }
                        Some("thinking") => {
                            let not_done = obj.get("done").and_then(Value::as_bool) != Some(true);
                            if not_done {
                                obj.insert("done".into(), Value::Bool(true));
                                mutated = true;
                            }
                        }
                        _ => {}
                    }
                }
                if mutated {
                    let updated_json = serde_json::to_string(&parts).unwrap_or(parts_json);
                    tx.execute(
                        "UPDATE assistant_messages SET parts_json = ?2 WHERE id = ?1",
                        params![&msg_id, &updated_json],
                    )
                    .map_err(db_err("更新恢复消息片段失败"))?;
                }
            }
        }

        tx.execute(
            "UPDATE assistant_messages
             SET status = 'cancelled',
                 error_message = COALESCE(error_message, '应用已重启，生成已中断')
             WHERE status = 'streaming'",
            [],
        )
        .map_err(db_err("收敛中断消息失败"))?;
        tx.execute(
            "UPDATE assistant_approvals
             SET state = 'expired', decided_at = COALESCE(decided_at, ?1)
             WHERE state = 'pending'",
            params![now],
        )
        .map_err(db_err("收敛未决审批失败"))?;
        let _ = tx.execute(
            "UPDATE assistant_schedules
             SET last_status = 'error', last_summary = COALESCE(last_summary, '应用重启导致后台巡检中断')
             WHERE last_status = 'running'",
            [],
        );
        let _ = tx.execute(
            "UPDATE assistant_schedule_runs
             SET status = 'error', error_message = COALESCE(error_message, '应用重启导致后台巡检中断'), finished_at = COALESCE(finished_at, ?1)
             WHERE status = 'running'",
            params![now],
        );
        tx.commit().map_err(db_err("提交恢复事务失败"))?;
        Ok(())
    }

    /// Prune expired audit logs and sweep orphaned attachment files left on disk.
    pub fn prune_retention(&self) -> AssistantResult<()> {
        let db = self.connect()?;
        let cutoff = now_ms().saturating_sub(AUDIT_RETENTION_MS);
        db.execute(
            "DELETE FROM assistant_audit_logs WHERE created_at < ?1",
            params![cutoff],
        )
        .map_err(db_err("清理过期审计日志失败"))?;
        db.execute(
            "DELETE FROM assistant_audit_logs
             WHERE id NOT IN (
                 SELECT id FROM assistant_audit_logs
                 ORDER BY created_at DESC
                 LIMIT ?1
             )",
            params![MAX_AUDIT_LOG_ROWS],
        )
        .map_err(db_err("裁剪超限审计日志失败"))?;

        // Sweep files under `attachments_dir` whose relative path is not tracked in SQLite.
        let mut tracked: HashSet<String> = HashSet::new();
        {
            let mut stmt = db
                .prepare("SELECT rel_path FROM assistant_attachments")
                .map_err(db_err("查询受管附件路径失败"))?;
            let rows = stmt
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(db_err("读取受管附件路径失败"))?;
            for rel in rows.flatten() {
                tracked.insert(rel);
            }
        }

        if let Ok(session_dirs) = fs::read_dir(&self.attachments_dir) {
            for dir_entry in session_dirs.flatten() {
                let path = dir_entry.path();
                let Some(dir_name) = dir_entry.file_name().to_str().map(str::to_string) else {
                    continue;
                };
                if path.is_file() {
                    if !tracked.contains(&dir_name) {
                        let _ = fs::remove_file(&path);
                    }
                    continue;
                }
                if !path.is_dir() {
                    continue;
                }
                let mut remaining = 0usize;
                if let Ok(files) = fs::read_dir(&path) {
                    for file_entry in files.flatten() {
                        let file_path = file_entry.path();
                        let file_name_os = file_entry.file_name();
                        let Some(file_name) = file_name_os.to_str() else {
                            remaining += 1;
                            continue;
                        };
                        let rel = format!("{dir_name}/{file_name}");
                        if !tracked.contains(&rel) {
                            let _ = fs::remove_file(&file_path);
                        } else {
                            remaining += 1;
                        }
                    }
                }
                if remaining == 0 {
                    let _ = fs::remove_dir(&path);
                }
            }
        }
        Ok(())
    }

    pub fn list_providers(&self) -> AssistantResult<Vec<AssistantProviderView>> {
        let db = self.connect()?;
        let mut stmt = db
            .prepare(
                "SELECT id, name, driver, base_url, api_key, custom_headers_json, proxy_url,
                        models_json, enabled, created_at, updated_at
                 FROM assistant_providers
                 ORDER BY created_at ASC, name ASC",
            )
            .map_err(db_err("查询模型供应商失败"))?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, Option<String>>(6)?,
                    row.get::<_, String>(7)?,
                    row.get::<_, i64>(8)?,
                    row.get::<_, i64>(9)?,
                    row.get::<_, i64>(10)?,
                ))
            })
            .map_err(db_err("读取模型供应商失败"))?;

        let mut out = Vec::new();
        for row in rows {
            let (
                id,
                name,
                driver_raw,
                base_url,
                api_key,
                headers_json,
                proxy_url,
                models_json,
                enabled,
                created_at,
                updated_at,
            ) = row.map_err(db_err("解析模型供应商失败"))?;
            let driver = AssistantProviderDriver::parse(&driver_raw)?;
            let raw_headers: Vec<AssistantHeaderInput> =
                serde_json::from_str(&headers_json).unwrap_or_default();
            let custom_headers = raw_headers
                .into_iter()
                .map(|h| {
                    let has_value = !h.value.trim().is_empty();
                    AssistantMaskedHeader {
                        name: h.name,
                        masked_value: if has_value {
                            mask_secret(&h.value)
                        } else {
                            String::new()
                        },
                        has_value,
                    }
                })
                .collect();
            let models: Vec<AssistantModelDescriptor> =
                serde_json::from_str(&models_json).unwrap_or_default();
            let has_api_key = api_key.as_deref().is_some_and(|k| !k.trim().is_empty());
            let api_key_mask = api_key
                .as_deref()
                .filter(|k| !k.trim().is_empty())
                .map(mask_secret);
            let (display_proxy, has_proxy_auth) = match proxy_url.as_deref() {
                Some(raw) if !raw.trim().is_empty() => {
                    let (clean, auth) = scrub_proxy_url_for_display(raw);
                    (Some(clean), auth)
                }
                _ => (None, false),
            };
            out.push(AssistantProviderView {
                id,
                name,
                driver,
                base_url,
                has_api_key,
                api_key_mask,
                custom_headers,
                proxy_url: display_proxy,
                has_proxy_auth,
                models,
                enabled: enabled != 0,
                created_at,
                updated_at,
            });
        }
        Ok(out)
    }

    pub fn get_provider_credentials(
        &self,
        provider_id: &str,
    ) -> AssistantResult<(WorkerProviderCredentials, Vec<AssistantModelDescriptor>)> {
        let db = self.connect()?;
        let row = db
            .query_row(
                "SELECT id, name, driver, base_url, api_key, custom_headers_json, proxy_url, models_json, enabled
                 FROM assistant_providers WHERE id = ?1",
                params![provider_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, Option<String>>(3)?,
                        r.get::<_, Option<String>>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, Option<String>>(6)?,
                        r.get::<_, String>(7)?,
                        r.get::<_, i64>(8)?,
                    ))
                },
            )
            .optional()
            .map_err(db_err("读取模型凭据失败"))?
            .ok_or_else(|| {
                AssistantError::new("provider_not_found", "未找到指定的 AI 模型供应商")
            })?;

        let (
            id,
            name,
            driver_raw,
            base_url,
            api_key,
            headers_json,
            proxy_url,
            models_json,
            enabled,
        ) = row;
        if enabled == 0 {
            return Err(AssistantError::new(
                "provider_disabled",
                format!("模型供应商「{name}」已停用"),
            ));
        }
        let driver = AssistantProviderDriver::parse(&driver_raw)?;
        let custom_headers: Vec<AssistantHeaderInput> =
            serde_json::from_str(&headers_json).unwrap_or_default();
        let models: Vec<AssistantModelDescriptor> =
            serde_json::from_str(&models_json).unwrap_or_default();
        Ok((
            WorkerProviderCredentials {
                id,
                name,
                driver,
                base_url,
                api_key,
                custom_headers,
                proxy_url,
            },
            models,
        ))
    }

    pub fn save_provider(
        &self,
        input: AssistantProviderSaveInput,
    ) -> AssistantResult<AssistantProviderView> {
        let name = input.name.trim().to_string();
        if name.is_empty() || name.len() > 160 {
            return Err(AssistantError::new(
                "invalid_provider_name",
                "供应商名称长度需在 1–160 个字符之间",
            ));
        }
        let base_url = match input.base_url.as_deref() {
            Some(raw) if !raw.trim().is_empty() => Some(validate_http_url(raw, "接口地址")?),
            _ => None,
        };
        let proxy_url = match input.proxy_url.as_deref() {
            Some(raw) if !raw.trim().is_empty() => Some(validate_proxy_url(raw)?),
            _ => None,
        };
        let models_json = serde_json::to_string(&input.models)
            .map_err(|_| AssistantError::new("serialize_error", "序列化模型列表失败"))?;

        let mut db = self.connect()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_err("开启供应商保存事务失败"))?;

        let now = now_ms();
        let id = input
            .id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| Uuid::new_v4().to_string());

        let existing: Option<(Option<String>, String, Option<String>, i64)> = tx
            .query_row(
                "SELECT api_key, custom_headers_json, proxy_url, created_at FROM assistant_providers WHERE id = ?1",
                params![&id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()
            .map_err(db_err("读取已有供应商失败"))?;

        let (prev_key, prev_headers_json, prev_proxy_url, created_at) =
            existing.unwrap_or((None, "[]".into(), None, now));

        let next_key = if input.clear_api_key {
            None
        } else if let Some(raw_key) = input.api_key.as_deref().map(str::trim) {
            if raw_key.is_empty() {
                prev_key
            } else {
                Some(raw_key.to_string())
            }
        } else {
            prev_key
        };

        let next_headers_json = match input.custom_headers {
            Some(headers) => serde_json::to_string(&headers)
                .map_err(|_| AssistantError::new("serialize_error", "序列化请求头失败"))?,
            None => prev_headers_json,
        };

        let next_proxy_url = match proxy_url {
            None => None,
            Some(incoming) => {
                let (incoming_scrubbed, incoming_has_auth) = scrub_proxy_url_for_display(&incoming);
                if input.clear_proxy_auth {
                    Some(incoming_scrubbed)
                } else if !incoming_has_auth
                    && let Some(prev_raw) = prev_proxy_url.as_deref()
                    && scrub_proxy_url_for_display(prev_raw).0 == incoming_scrubbed
                {
                    Some(prev_raw.to_string())
                } else {
                    Some(incoming)
                }
            }
        };

        tx.execute(
            "INSERT INTO assistant_providers (
                id, name, driver, base_url, api_key, custom_headers_json, proxy_url,
                models_json, enabled, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                driver = excluded.driver,
                base_url = excluded.base_url,
                api_key = excluded.api_key,
                custom_headers_json = excluded.custom_headers_json,
                proxy_url = excluded.proxy_url,
                models_json = excluded.models_json,
                enabled = excluded.enabled,
                updated_at = excluded.updated_at",
            params![
                &id,
                &name,
                input.driver.as_str(),
                base_url,
                next_key,
                next_headers_json,
                next_proxy_url,
                models_json,
                if input.enabled { 1 } else { 0 },
                created_at,
                now
            ],
        )
        .map_err(db_err("写入模型供应商失败"))?;

        tx.commit().map_err(db_err("提交模型供应商保存事务失败"))?;
        self.list_providers()?
            .into_iter()
            .find(|item| item.id == id)
            .ok_or_else(|| AssistantError::new("storage_error", "保存后无法读回模型供应商"))
    }

    pub fn delete_provider(&self, provider_id: &str) -> AssistantResult<()> {
        let mut db = self.connect()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_err("开启供应商删除事务失败"))?;
        tx.execute(
            "UPDATE assistant_settings
             SET primary_provider_id = CASE WHEN primary_provider_id = ?1 THEN NULL ELSE primary_provider_id END,
                 primary_model_id = CASE WHEN primary_provider_id = ?1 THEN NULL ELSE primary_model_id END,
                 aux_provider_id = CASE WHEN aux_provider_id = ?1 THEN NULL ELSE aux_provider_id END,
                 aux_model_id = CASE WHEN aux_provider_id = ?1 THEN NULL ELSE aux_model_id END,
                 voice_provider_id = CASE WHEN voice_provider_id = ?1 THEN NULL ELSE voice_provider_id END,
                 voice_model_id = CASE WHEN voice_provider_id = ?1 THEN NULL ELSE voice_model_id END,
                 updated_at = ?2
             WHERE id = 1",
            params![provider_id, now_ms()],
        )
        .map_err(db_err("清理模型角色引用失败"))?;
        tx.execute(
            "DELETE FROM assistant_providers WHERE id = ?1",
            params![provider_id],
        )
        .map_err(db_err("删除模型供应商失败"))?;
        tx.commit().map_err(db_err("提交供应商删除事务失败"))?;
        Ok(())
    }

    pub fn get_settings(&self) -> AssistantResult<AssistantSettings> {
        let db = self.connect()?;
        db.query_row(
            "SELECT primary_provider_id, primary_model_id, aux_provider_id, aux_model_id,
                    voice_provider_id, voice_model_id, voice_language, voice_auto_send,
                    web_search_provider, web_search_api_key, web_search_base_url,
                    web_search_proxy_url, web_fetch_enabled,
                    approval_mode, show_floating_button, shortcut, max_steps_per_run,
                    compaction_threshold_ratio, reasoning_effort, custom_prompts_json, updated_at
             FROM assistant_settings WHERE id = 1",
            [],
            |row| {
                let web_provider_raw: String = row.get(8)?;
                let web_api_key: Option<String> = row.get(9)?;
                let web_proxy_raw: Option<String> = row.get(11)?;
                let approval_raw: String = row.get(13)?;
                let reasoning_raw: String = row.get(18)?;
                let prompts_json: String = row.get(19)?;
                let custom_prompts: Vec<AssistantCustomPrompt> =
                    serde_json::from_str(&prompts_json).unwrap_or_default();
                let has_web_search_api_key =
                    web_api_key.as_deref().is_some_and(|k| !k.trim().is_empty());
                let web_search_api_key_mask = web_api_key
                    .as_deref()
                    .filter(|k| !k.trim().is_empty())
                    .map(mask_secret);
                let (web_search_proxy_url, has_web_search_proxy_auth) =
                    match web_proxy_raw.as_deref().filter(|p| !p.trim().is_empty()) {
                        Some(raw) => {
                            let (scrubbed, has_auth) = scrub_proxy_url_for_display(raw);
                            (Some(scrubbed), has_auth)
                        }
                        None => (None, false),
                    };
                Ok(AssistantSettings {
                    primary_provider_id: row.get(0)?,
                    primary_model_id: row.get(1)?,
                    aux_provider_id: row.get(2)?,
                    aux_model_id: row.get(3)?,
                    voice_provider_id: row.get(4)?,
                    voice_model_id: row.get(5)?,
                    voice_language: row.get(6)?,
                    voice_auto_send: row.get::<_, i64>(7)? != 0,
                    web_search_provider: AssistantWebSearchProvider::parse(&web_provider_raw),
                    has_web_search_api_key,
                    web_search_api_key_mask,
                    web_search_base_url: row.get(10)?,
                    web_search_proxy_url,
                    has_web_search_proxy_auth,
                    web_fetch_enabled: row.get::<_, i64>(12)? != 0,
                    approval_mode: AssistantApprovalMode::parse(&approval_raw),
                    show_floating_button: row.get::<_, i64>(14)? != 0,
                    shortcut: row.get(15)?,
                    max_steps_per_run: row.get::<_, i64>(16)?.clamp(1, 100) as u32,
                    compaction_threshold_ratio: row.get::<_, f64>(17)?.clamp(0.4, 0.95),
                    reasoning_effort: AssistantReasoningEffort::parse(&reasoning_raw),
                    custom_prompts,
                    updated_at: row.get(20)?,
                })
            },
        )
        .map_err(db_err("读取助手设置失败"))
    }

    pub fn get_web_search_credentials(&self) -> AssistantResult<WebSearchCredentials> {
        let db = self.connect()?;
        db.query_row(
            "SELECT web_search_provider, web_search_api_key, web_search_base_url,
                    web_search_proxy_url, web_fetch_enabled
             FROM assistant_settings WHERE id = 1",
            [],
            |row| {
                let provider_raw: String = row.get(0)?;
                Ok(WebSearchCredentials {
                    provider: AssistantWebSearchProvider::parse(&provider_raw),
                    api_key: row.get(1)?,
                    base_url: row.get(2)?,
                    proxy_url: row.get(3)?,
                    web_fetch_enabled: row.get::<_, i64>(4)? != 0,
                })
            },
        )
        .map_err(db_err("读取联网搜索凭据失败"))
    }

    pub fn save_settings(
        &self,
        input: AssistantSettingsSaveInput,
    ) -> AssistantResult<AssistantSettings> {
        let shortcut = input.shortcut.trim().to_string();
        if shortcut.is_empty() || shortcut.len() > 40 {
            return Err(AssistantError::new("invalid_shortcut", "快捷键格式无效"));
        }
        let max_steps = input.max_steps_per_run.clamp(1, 100);
        let compaction_ratio = input.compaction_threshold_ratio.clamp(0.4, 0.95);
        let voice_provider_id = input
            .voice_provider_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 128)
            .map(str::to_string);
        let voice_model_id = input
            .voice_model_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 160)
            .map(str::to_string);
        let voice_language = input
            .voice_language
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 16)
            .map(str::to_string);
        let prev_web = self.get_web_search_credentials()?;
        let next_web_provider = input.web_search_provider.unwrap_or(prev_web.provider);
        let next_web_api_key = if input.clear_web_search_api_key {
            None
        } else {
            match input
                .web_search_api_key
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(key) => Some(key.to_string()),
                None => prev_web.api_key,
            }
        };
        let next_web_base_url = match input.web_search_base_url {
            Some(ref raw) if !raw.trim().is_empty() => {
                Some(validate_http_url(raw, "联网搜索 Base URL")?)
            }
            Some(_) => None,
            None => prev_web.base_url,
        };
        let next_web_proxy_url = match input.web_search_proxy_url {
            Some(ref raw) if !raw.trim().is_empty() => {
                let incoming = validate_proxy_url(raw)?;
                let (incoming_scrubbed, incoming_has_auth) = scrub_proxy_url_for_display(&incoming);
                if input.clear_web_search_proxy_auth {
                    Some(incoming_scrubbed)
                } else if !incoming_has_auth
                    && let Some(prev_raw) = prev_web.proxy_url.as_deref()
                    && scrub_proxy_url_for_display(prev_raw).0 == incoming_scrubbed
                {
                    Some(prev_raw.to_string())
                } else {
                    Some(incoming)
                }
            }
            Some(_) => None,
            None => prev_web.proxy_url,
        };
        let next_web_fetch_enabled = input
            .web_fetch_enabled
            .unwrap_or(prev_web.web_fetch_enabled);
        let prompts_json = serde_json::to_string(&input.custom_prompts)
            .map_err(|_| AssistantError::new("serialize_error", "序列化自定义指令失败"))?;
        let now = now_ms();
        let db = self.connect()?;
        db.execute(
            "UPDATE assistant_settings
             SET primary_provider_id = ?1,
                 primary_model_id = ?2,
                 aux_provider_id = ?3,
                 aux_model_id = ?4,
                 voice_provider_id = ?5,
                 voice_model_id = ?6,
                 voice_language = ?7,
                 voice_auto_send = ?8,
                 web_search_provider = ?9,
                 web_search_api_key = ?10,
                 web_search_base_url = ?11,
                 web_search_proxy_url = ?12,
                 web_fetch_enabled = ?13,
                 approval_mode = ?14,
                 show_floating_button = ?15,
                 shortcut = ?16,
                 max_steps_per_run = ?17,
                 compaction_threshold_ratio = ?18,
                 reasoning_effort = ?19,
                 custom_prompts_json = ?20,
                 updated_at = ?21
             WHERE id = 1",
            params![
                input.primary_provider_id,
                input.primary_model_id,
                input.aux_provider_id,
                input.aux_model_id,
                voice_provider_id,
                voice_model_id,
                voice_language,
                if input.voice_auto_send { 1 } else { 0 },
                next_web_provider.as_str(),
                next_web_api_key,
                next_web_base_url,
                next_web_proxy_url,
                if next_web_fetch_enabled { 1 } else { 0 },
                input.approval_mode.as_str(),
                if input.show_floating_button { 1 } else { 0 },
                shortcut,
                max_steps as i64,
                compaction_ratio,
                input.reasoning_effort.as_str(),
                prompts_json,
                now
            ],
        )
        .map_err(db_err("保存助手设置失败"))?;
        self.get_settings()
    }

    pub fn storage_stats(&self) -> AssistantResult<AssistantStorageStats> {
        let db = self.connect()?;
        let session_count: i64 = db
            .query_row("SELECT COUNT(*) FROM assistant_sessions", [], |r| r.get(0))
            .map_err(db_err("统计会话数失败"))?;
        let message_count: i64 = db
            .query_row("SELECT COUNT(*) FROM assistant_messages", [], |r| r.get(0))
            .map_err(db_err("统计消息数失败"))?;
        let audit_log_count: i64 = db
            .query_row("SELECT COUNT(*) FROM assistant_audit_logs", [], |r| {
                r.get(0)
            })
            .map_err(db_err("统计审计日志失败"))?;
        let memory_count: i64 = db
            .query_row("SELECT COUNT(*) FROM assistant_memories", [], |r| r.get(0))
            .unwrap_or(0);
        let schedule_count: i64 = db
            .query_row("SELECT COUNT(*) FROM assistant_schedules", [], |r| r.get(0))
            .unwrap_or(0);
        let db_bytes = fs::metadata(&self.db_path).map(|m| m.len()).unwrap_or(0);
        let attachments_bytes = dir_size_bytes(&self.attachments_dir);
        let exports_bytes = dir_size_bytes(&self.exports_dir);
        Ok(AssistantStorageStats {
            db_path: self.db_path.to_string_lossy().into_owned(),
            db_bytes,
            attachments_dir: self.attachments_dir.to_string_lossy().into_owned(),
            attachments_bytes,
            exports_dir: self.exports_dir.to_string_lossy().into_owned(),
            exports_bytes,
            session_count: session_count.max(0) as u64,
            message_count: message_count.max(0) as u64,
            audit_log_count: audit_log_count.max(0) as u64,
            memory_count: memory_count.max(0) as u64,
            schedule_count: schedule_count.max(0) as u64,
        })
    }

    pub fn clear_history(&self) -> AssistantResult<()> {
        let mut db = self.connect()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_err("开启清理历史事务失败"))?;
        tx.execute("DELETE FROM assistant_sessions", [])
            .map_err(db_err("清理会话失败"))?;
        tx.execute("DELETE FROM assistant_audit_logs", [])
            .map_err(db_err("清理审计日志失败"))?;
        tx.commit().map_err(db_err("提交历史清理事务失败"))?;
        if self.attachments_dir.is_dir() {
            let _ = fs::remove_dir_all(&self.attachments_dir);
            let _ = fs::create_dir_all(&self.attachments_dir);
        }
        Ok(())
    }

    pub fn list_sessions(
        &self,
        connection_id: Option<&str>,
    ) -> AssistantResult<Vec<AssistantSessionSummary>> {
        let db = self.connect()?;
        let mut stmt = db
            .prepare(
                "SELECT s.id, s.title, s.scope_connection_id, s.active_branch_leaf_id, s.pinned,
                        (SELECT COUNT(*) FROM assistant_messages m WHERE m.session_id = s.id) AS msg_count,
                        (SELECT COUNT(*) FROM assistant_approvals a WHERE a.session_id = s.id AND a.state = 'pending') AS pending_count,
                        s.created_at, s.updated_at
                 FROM assistant_sessions s
                 WHERE (?1 IS NULL OR s.scope_connection_id = ?1)
                 ORDER BY s.pinned DESC, s.updated_at DESC",
            )
            .map_err(db_err("查询会话列表失败"))?;
        let rows = stmt
            .query_map(params![connection_id], |row| {
                Ok(AssistantSessionSummary {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    scope_connection_id: row.get(2)?,
                    active_branch_leaf_id: row.get(3)?,
                    pinned: row.get::<_, i64>(4)? != 0,
                    message_count: row.get::<_, i64>(5)?.max(0) as u64,
                    pending_approval_count: row.get::<_, i64>(6)?.max(0) as u64,
                    created_at: row.get(7)?,
                    updated_at: row.get(8)?,
                })
            })
            .map_err(db_err("读取会话列表失败"))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(db_err("解析会话记录失败"))?);
        }
        Ok(out)
    }

    pub fn create_session(
        &self,
        title: Option<&str>,
        scope_connection_id: Option<&str>,
    ) -> AssistantResult<AssistantSessionSummary> {
        let id = Uuid::new_v4().to_string();
        let now = now_ms();
        let resolved_title = title
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("新对话")
            .chars()
            .take(200)
            .collect::<String>();
        let db = self.connect()?;
        db.execute(
            "INSERT INTO assistant_sessions (
                id, title, scope_connection_id, pinned, created_at, updated_at
             ) VALUES (?1, ?2, ?3, 0, ?4, ?5)",
            params![&id, &resolved_title, scope_connection_id, now, now],
        )
        .map_err(db_err("创建会话失败"))?;
        Ok(AssistantSessionSummary {
            id,
            title: resolved_title,
            scope_connection_id: scope_connection_id.map(str::to_string),
            active_branch_leaf_id: None,
            pinned: false,
            message_count: 0,
            pending_approval_count: 0,
            created_at: now,
            updated_at: now,
        })
    }

    pub fn rename_session(
        &self,
        session_id: &str,
        title: &str,
    ) -> AssistantResult<AssistantSessionSummary> {
        let clean = title.trim();
        if clean.is_empty() || clean.chars().count() > 200 {
            return Err(AssistantError::new(
                "invalid_session_title",
                "会话标题长度需在 1–200 个字符之间",
            ));
        }
        let db = self.connect()?;
        let updated = db
            .execute(
                "UPDATE assistant_sessions SET title = ?1, updated_at = ?2 WHERE id = ?3",
                params![clean, now_ms(), session_id],
            )
            .map_err(db_err("重命名会话失败"))?;
        if updated == 0 {
            return Err(AssistantError::new("session_not_found", "未找到对应会话"));
        }
        self.get_session_summary(session_id)
    }

    pub fn pin_session(
        &self,
        session_id: &str,
        pinned: bool,
    ) -> AssistantResult<AssistantSessionSummary> {
        let db = self.connect()?;
        let updated = db
            .execute(
                "UPDATE assistant_sessions SET pinned = ?1, updated_at = ?2 WHERE id = ?3",
                params![if pinned { 1 } else { 0 }, now_ms(), session_id],
            )
            .map_err(db_err("更新会话置顶状态失败"))?;
        if updated == 0 {
            return Err(AssistantError::new("session_not_found", "未找到对应会话"));
        }
        self.get_session_summary(session_id)
    }

    pub fn delete_session(&self, session_id: &str) -> AssistantResult<()> {
        let db = self.connect()?;
        db.execute(
            "DELETE FROM assistant_sessions WHERE id = ?1",
            params![session_id],
        )
        .map_err(db_err("删除会话失败"))?;
        let session_dir = self.attachments_dir.join(session_id);
        if session_dir.is_dir() {
            let _ = fs::remove_dir_all(&session_dir);
        }
        Ok(())
    }

    pub fn get_session_summary(
        &self,
        session_id: &str,
    ) -> AssistantResult<AssistantSessionSummary> {
        let db = self.connect()?;
        db.query_row(
            "SELECT s.id, s.title, s.scope_connection_id, s.active_branch_leaf_id, s.pinned,
                    (SELECT COUNT(*) FROM assistant_messages m WHERE m.session_id = s.id),
                    (SELECT COUNT(*) FROM assistant_approvals a WHERE a.session_id = s.id AND a.state = 'pending'),
                    s.created_at, s.updated_at
             FROM assistant_sessions s WHERE s.id = ?1",
            params![session_id],
            |row| {
                Ok(AssistantSessionSummary {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    scope_connection_id: row.get(2)?,
                    active_branch_leaf_id: row.get(3)?,
                    pinned: row.get::<_, i64>(4)? != 0,
                    message_count: row.get::<_, i64>(5)?.max(0) as u64,
                    pending_approval_count: row.get::<_, i64>(6)?.max(0) as u64,
                    created_at: row.get(7)?,
                    updated_at: row.get(8)?,
                })
            },
        )
        .optional()
        .map_err(db_err("读取会话摘要失败"))?
        .ok_or_else(|| AssistantError::new("session_not_found", "未找到对应会话"))
    }

    pub fn get_session_meta(&self, session_id: &str) -> AssistantResult<StoredSessionMeta> {
        let db = self.connect()?;
        db.query_row(
            "SELECT summary_text, summary_upto_message_id FROM assistant_sessions WHERE id = ?1",
            params![session_id],
            |row| {
                Ok(StoredSessionMeta {
                    summary_text: row.get(0)?,
                    summary_upto_message_id: row.get(1)?,
                })
            },
        )
        .optional()
        .map_err(db_err("读取会话压缩摘要失败"))?
        .ok_or_else(|| AssistantError::new("session_not_found", "未找到对应会话"))
    }

    pub fn update_session_meta(
        &self,
        session_id: &str,
        title: Option<&str>,
        summary_text: Option<&str>,
        summary_upto_message_id: Option<&str>,
        active_branch_leaf_id: Option<&str>,
    ) -> AssistantResult<()> {
        let db = self.connect()?;
        db.execute(
            "UPDATE assistant_sessions
             SET title = COALESCE(?1, title),
                 summary_text = COALESCE(?2, summary_text),
                 summary_upto_message_id = COALESCE(?3, summary_upto_message_id),
                 active_branch_leaf_id = COALESCE(?4, active_branch_leaf_id),
                 updated_at = ?5
             WHERE id = ?6",
            params![
                title.map(str::trim).filter(|s| !s.is_empty()),
                summary_text,
                summary_upto_message_id,
                active_branch_leaf_id,
                now_ms(),
                session_id
            ],
        )
        .map_err(db_err("更新会话元数据失败"))?;
        Ok(())
    }

    pub fn list_session_messages(
        &self,
        session_id: &str,
    ) -> AssistantResult<Vec<AssistantMessageRecord>> {
        let db = self.connect()?;
        let mut stmt = db
            .prepare(
                "SELECT id, session_id, parent_id, role, parts_json, model_id, usage_json,
                        status, error_message, created_at
                 FROM assistant_messages
                 WHERE session_id = ?1
                 ORDER BY created_at ASC, rowid ASC",
            )
            .map_err(db_err("查询会话消息失败"))?;
        let rows = stmt
            .query_map(params![session_id], |row| {
                let parts_json: String = row.get(4)?;
                let usage_json: Option<String> = row.get(6)?;
                let parts: Vec<Value> = serde_json::from_str(&parts_json).unwrap_or_default();
                let usage: Option<AssistantUsage> = usage_json
                    .as_deref()
                    .and_then(|raw| serde_json::from_str(raw).ok());
                Ok(AssistantMessageRecord {
                    id: row.get(0)?,
                    session_id: row.get(1)?,
                    parent_id: row.get(2)?,
                    role: row.get(3)?,
                    parts,
                    model_id: row.get(5)?,
                    usage,
                    status: row.get(7)?,
                    error_message: row.get(8)?,
                    created_at: row.get(9)?,
                })
            })
            .map_err(db_err("读取会话消息失败"))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(db_err("解析会话消息失败"))?);
        }
        Ok(out)
    }

    pub fn list_pending_approvals(
        &self,
        session_id: &str,
    ) -> AssistantResult<Vec<AssistantApprovalRecord>> {
        let db = self.connect()?;
        let mut stmt = db
            .prepare(
                "SELECT id, session_id, message_id, run_id, tool_call_id, tool_name, risk_level,
                        operation_id, connection_id, title, description, warning, items_json,
                        args_json, state, decision_note, decided_at, created_at
                 FROM assistant_approvals
                 WHERE session_id = ?1 AND state = 'pending'
                 ORDER BY created_at ASC",
            )
            .map_err(db_err("查询待审批单失败"))?;
        let rows = stmt
            .query_map(params![session_id], |row| {
                let items_json: String = row.get(12)?;
                let args_json: String = row.get(13)?;
                Ok(AssistantApprovalRecord {
                    id: row.get(0)?,
                    session_id: row.get(1)?,
                    message_id: row.get(2)?,
                    run_id: row.get(3)?,
                    tool_call_id: row.get(4)?,
                    tool_name: row.get(5)?,
                    risk_level: row.get(6)?,
                    operation_id: row.get(7)?,
                    connection_id: row.get(8)?,
                    title: row.get(9)?,
                    description: row.get(10)?,
                    warning: row.get(11)?,
                    items: serde_json::from_str(&items_json).unwrap_or_default(),
                    display_args: serde_json::from_str(&args_json).unwrap_or(Value::Null),
                    state: row.get(14)?,
                    decision_note: row.get(15)?,
                    decided_at: row.get(16)?,
                    created_at: row.get(17)?,
                })
            })
            .map_err(db_err("读取待审批单失败"))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(db_err("解析待审批单失败"))?);
        }
        Ok(out)
    }

    pub fn get_session_plan(&self, session_id: &str) -> AssistantResult<Vec<AssistantPlanStep>> {
        let db = self.connect()?;
        let plan_json: Option<String> = db
            .query_row(
                "SELECT plan_json FROM assistant_sessions WHERE id = ?1",
                params![session_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(db_err("读取任务清单失败"))?;
        Ok(plan_json
            .as_deref()
            .and_then(|raw| serde_json::from_str::<Vec<AssistantPlanStep>>(raw).ok())
            .unwrap_or_default())
    }

    pub fn set_session_plan(
        &self,
        session_id: &str,
        steps: &[AssistantPlanStep],
    ) -> AssistantResult<()> {
        let json = serde_json::to_string(steps)
            .map_err(|_| AssistantError::new("serialize_error", "序列化任务清单失败"))?;
        let db = self.connect()?;
        db.execute(
            "UPDATE assistant_sessions SET plan_json = ?1, updated_at = ?2 WHERE id = ?3",
            params![json, now_ms(), session_id],
        )
        .map_err(db_err("更新任务清单失败"))?;
        Ok(())
    }

    pub fn get_session_detail(&self, session_id: &str) -> AssistantResult<AssistantSessionDetail> {
        let session = self.get_session_summary(session_id)?;
        let messages = self.list_session_messages(session_id)?;
        let pending_approvals = self.list_pending_approvals(session_id)?;
        let plan = self.get_session_plan(session_id)?;
        Ok(AssistantSessionDetail {
            session,
            messages,
            pending_approvals,
            plan,
        })
    }

    /// Walk the active branch chain from `leaf_id` back to the root, returning
    /// messages in chronological root -> leaf order.
    pub fn get_branch_messages(
        &self,
        session_id: &str,
        leaf_id: Option<&str>,
    ) -> AssistantResult<Vec<AssistantMessageRecord>> {
        let all = self.list_session_messages(session_id)?;
        if all.is_empty() {
            return Ok(Vec::new());
        }
        let target_leaf = match leaf_id {
            Some(id) => id.to_string(),
            None => all.last().map(|m| m.id.clone()).unwrap_or_default(),
        };
        let by_id: HashMap<&str, &AssistantMessageRecord> =
            all.iter().map(|m| (m.id.as_str(), m)).collect();
        let mut chain = Vec::new();
        let mut cursor = Some(target_leaf.as_str());
        let mut guard = 0usize;
        while let Some(id) = cursor {
            guard += 1;
            if guard > all.len() + 1 {
                break;
            }
            let Some(msg) = by_id.get(id) else {
                break;
            };
            chain.push((*msg).clone());
            cursor = msg.parent_id.as_deref();
        }
        chain.reverse();
        Ok(chain)
    }

    pub fn append_message(&self, record: &AssistantMessageRecord) -> AssistantResult<()> {
        let parts_json = serde_json::to_string(&record.parts)
            .map_err(|_| AssistantError::new("serialize_error", "序列化消息内容失败"))?;
        let usage_json = record
            .usage
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(|_| AssistantError::new("serialize_error", "序列化用量统计失败"))?;
        let mut db = self.connect()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_err("开启写入消息事务失败"))?;
        tx.execute(
            "INSERT INTO assistant_messages (
                id, session_id, parent_id, role, parts_json, model_id,
                usage_json, status, error_message, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                &record.id,
                &record.session_id,
                &record.parent_id,
                &record.role,
                parts_json,
                &record.model_id,
                usage_json,
                &record.status,
                &record.error_message,
                record.created_at
            ],
        )
        .map_err(db_err("写入消息失败"))?;
        tx.execute(
            "UPDATE assistant_sessions
             SET active_branch_leaf_id = ?1, updated_at = ?2
             WHERE id = ?3",
            params![&record.id, record.created_at, &record.session_id],
        )
        .map_err(db_err("更新会话活跃分支失败"))?;
        tx.commit().map_err(db_err("提交消息写入事务失败"))?;
        Ok(())
    }

    pub fn update_message_parts(&self, message_id: &str, parts: &[Value]) -> AssistantResult<()> {
        let parts_json = serde_json::to_string(parts)
            .map_err(|_| AssistantError::new("serialize_error", "序列化增量消息片段失败"))?;
        let db = self.connect()?;
        db.execute(
            "UPDATE assistant_messages SET parts_json = ?1 WHERE id = ?2",
            params![parts_json, message_id],
        )
        .map_err(db_err("增量持久化消息片段失败"))?;
        Ok(())
    }

    pub fn finalize_message(
        &self,
        message_id: &str,
        parts: &[Value],
        usage: Option<&AssistantUsage>,
        status: &str,
        error_message: Option<&str>,
    ) -> AssistantResult<()> {
        let parts_json = serde_json::to_string(parts)
            .map_err(|_| AssistantError::new("serialize_error", "序列化最终消息失败"))?;
        let usage_json = usage
            .map(serde_json::to_string)
            .transpose()
            .map_err(|_| AssistantError::new("serialize_error", "序列化最终用量失败"))?;
        let db = self.connect()?;
        db.execute(
            "UPDATE assistant_messages
             SET parts_json = ?1,
                 usage_json = COALESCE(?2, usage_json),
                 status = ?3,
                 error_message = ?4
             WHERE id = ?5",
            params![parts_json, usage_json, status, error_message, message_id],
        )
        .map_err(db_err("更新流式消息终态失败"))?;
        Ok(())
    }

    pub fn insert_approval(&self, approval: &AssistantApprovalRecord) -> AssistantResult<()> {
        let items_json = serde_json::to_string(&approval.items)
            .map_err(|_| AssistantError::new("serialize_error", "序列化审批条目失败"))?;
        let args_json = serde_json::to_string(&approval.display_args)
            .map_err(|_| AssistantError::new("serialize_error", "序列化审批参数失败"))?;
        let db = self.connect()?;
        db.execute(
            "INSERT INTO assistant_approvals (
                id, session_id, message_id, run_id, tool_call_id, tool_name, risk_level,
                operation_id, connection_id, title, description, warning, items_json,
                args_json, state, decision_note, decided_at, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
            params![
                &approval.id,
                &approval.session_id,
                &approval.message_id,
                &approval.run_id,
                &approval.tool_call_id,
                &approval.tool_name,
                &approval.risk_level,
                &approval.operation_id,
                &approval.connection_id,
                &approval.title,
                &approval.description,
                &approval.warning,
                items_json,
                args_json,
                &approval.state,
                &approval.decision_note,
                &approval.decided_at,
                approval.created_at
            ],
        )
        .map_err(db_err("写入审批单失败"))?;
        Ok(())
    }

    pub fn decide_approval(
        &self,
        approval_id: &str,
        next_state: &str,
        decision_note: Option<&str>,
    ) -> AssistantResult<AssistantApprovalRecord> {
        let mut db = self.connect()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_err("开启审批事务失败"))?;
        let now = now_ms();
        let changed = tx
            .execute(
                "UPDATE assistant_approvals
                 SET state = ?1, decision_note = ?2, decided_at = ?3
                 WHERE id = ?4 AND state = 'pending'",
                params![next_state, decision_note, now, approval_id],
            )
            .map_err(db_err("更新审批单状态失败"))?;
        if changed == 0 {
            return Err(AssistantError::new(
                "approval_not_pending",
                "审批单不存在或已完成处理，无法重复提交",
            ));
        }
        tx.commit().map_err(db_err("提交审批事务失败"))?;
        self.get_approval(approval_id)
    }

    pub fn mark_approval_result(&self, approval_id: &str, state: &str) -> AssistantResult<()> {
        let db = self.connect()?;
        db.execute(
            "UPDATE assistant_approvals SET state = ?1 WHERE id = ?2",
            params![state, approval_id],
        )
        .map_err(db_err("更新审批执行终态失败"))?;
        Ok(())
    }

    pub fn get_approval(&self, approval_id: &str) -> AssistantResult<AssistantApprovalRecord> {
        let db = self.connect()?;
        db.query_row(
            "SELECT id, session_id, message_id, run_id, tool_call_id, tool_name, risk_level,
                    operation_id, connection_id, title, description, warning, items_json,
                    args_json, state, decision_note, decided_at, created_at
             FROM assistant_approvals WHERE id = ?1",
            params![approval_id],
            |row| {
                let items_json: String = row.get(12)?;
                let args_json: String = row.get(13)?;
                Ok(AssistantApprovalRecord {
                    id: row.get(0)?,
                    session_id: row.get(1)?,
                    message_id: row.get(2)?,
                    run_id: row.get(3)?,
                    tool_call_id: row.get(4)?,
                    tool_name: row.get(5)?,
                    risk_level: row.get(6)?,
                    operation_id: row.get(7)?,
                    connection_id: row.get(8)?,
                    title: row.get(9)?,
                    description: row.get(10)?,
                    warning: row.get(11)?,
                    items: serde_json::from_str(&items_json).unwrap_or_default(),
                    display_args: serde_json::from_str(&args_json).unwrap_or(Value::Null),
                    state: row.get(14)?,
                    decision_note: row.get(15)?,
                    decided_at: row.get(16)?,
                    created_at: row.get(17)?,
                })
            },
        )
        .optional()
        .map_err(db_err("查询审批单失败"))?
        .ok_or_else(|| AssistantError::new("approval_not_found", "未找到对应审批单"))
    }

    #[allow(clippy::too_many_arguments)]
    pub fn append_audit_log(
        &self,
        session_id: Option<&str>,
        run_id: Option<&str>,
        tool_name: &str,
        source: &str,
        connection_id: Option<&str>,
        operation_id: Option<&str>,
        approval_id: Option<&str>,
        redacted_args: &Value,
        outcome: &str,
        duration_ms: u64,
    ) -> AssistantResult<()> {
        let args_json = serde_json::to_string(redacted_args).unwrap_or_else(|_| "{}".into());
        let db = self.connect()?;
        db.execute(
            "INSERT INTO assistant_audit_logs (
                id, session_id, run_id, tool_name, source, connection_id,
                operation_id, approval_id, redacted_args_json, outcome, duration_ms, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                Uuid::new_v4().to_string(),
                session_id,
                run_id,
                tool_name,
                source,
                connection_id,
                operation_id,
                approval_id,
                args_json,
                outcome,
                duration_ms as i64,
                now_ms()
            ],
        )
        .map_err(db_err("写入工具审计日志失败"))?;
        Ok(())
    }

    pub fn save_attachment(
        &self,
        input: AssistantAttachmentSaveInput,
    ) -> AssistantResult<AssistantAttachmentMeta> {
        let (ext, resolved_kind) = match input.mime_type.as_str() {
            "image/png" => ("png", "image"),
            "image/jpeg" => ("jpg", "image"),
            "image/webp" => ("webp", "image"),
            "text/csv" => ("csv", "file"),
            "text/tab-separated-values" => ("tsv", "file"),
            "application/json" => ("json", "file"),
            "text/plain" => ("txt", "file"),
            "text/markdown" => ("md", "file"),
            "application/pdf" => ("pdf", "file"),
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" => ("xlsx", "file"),
            other => {
                return Err(AssistantError::new(
                    "invalid_attachment_mime",
                    format!(
                        "暂不支持该附件类型（支持图片 PNG/JPEG/WebP 与文档 CSV/TSV/XLSX/JSON/MD/TXT/PDF）：{other}"
                    ),
                ));
            }
        };
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(input.data_base64.trim())
            .map_err(|_| AssistantError::new("invalid_base64", "附件数据编码无效"))?;
        if bytes.is_empty() || bytes.len() > 10 * 1024 * 1024 {
            return Err(AssistantError::new(
                "attachment_too_large",
                "单个附件大小需在 1B – 10MB 之间",
            ));
        }

        // Verify session exists before writing to disk.
        let _ = self.get_session_summary(&input.session_id)?;
        let id = Uuid::new_v4().to_string();
        let rel_path = format!("{}/{}.{}", input.session_id, id, ext);
        let full_path = self.attachments_dir.join(&rel_path);
        if let Some(parent) = full_path.parent() {
            fs::create_dir_all(parent)
                .map_err(|_| AssistantError::new("storage_io", "无法创建会话附件目录"))?;
        }
        fs::write(&full_path, &bytes)
            .map_err(|_| AssistantError::new("storage_io", "写入附件文件失败"))?;

        let clean_name = input
            .name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| truncate_chars(s, 240));
        let now = now_ms();
        let db = self.connect()?;
        db.execute(
            "INSERT INTO assistant_attachments (
                id, session_id, message_id, kind, mime_type, rel_path,
                byte_size, width, height, name, created_at
             ) VALUES (?1, ?2, NULL, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                &id,
                &input.session_id,
                resolved_kind,
                &input.mime_type,
                &rel_path,
                bytes.len() as i64,
                input.width.map(|v| v as i64),
                input.height.map(|v| v as i64),
                clean_name.as_deref(),
                now
            ],
        )
        .map_err(db_err("登记附件记录失败"))?;

        Ok(AssistantAttachmentMeta {
            id,
            session_id: input.session_id,
            kind: resolved_kind.into(),
            mime_type: input.mime_type,
            byte_size: bytes.len() as u64,
            width: input.width,
            height: input.height,
            name: clean_name,
            created_at: now,
        })
    }

    pub fn get_attachment_meta(
        &self,
        attachment_id: &str,
    ) -> AssistantResult<AssistantAttachmentMeta> {
        let db = self.connect()?;
        let row = db
            .query_row(
                "SELECT id, session_id, kind, mime_type, byte_size, width, height, name, created_at
                 FROM assistant_attachments WHERE id = ?1",
                params![attachment_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, i64>(4)?,
                        r.get::<_, Option<i64>>(5)?,
                        r.get::<_, Option<i64>>(6)?,
                        r.get::<_, Option<String>>(7)?,
                        r.get::<_, i64>(8)?,
                    ))
                },
            )
            .optional()
            .map_err(db_err("查询附件元数据失败"))?
            .ok_or_else(|| AssistantError::new("attachment_not_found", "未找到指定附件"))?;
        let (id, session_id, raw_kind, mime_type, byte_size, width, height, name, created_at) = row;
        let kind = if raw_kind == "file" || !mime_type.starts_with("image/") {
            "file".to_string()
        } else {
            "image".to_string()
        };
        Ok(AssistantAttachmentMeta {
            id,
            session_id,
            kind,
            mime_type,
            byte_size: byte_size.max(0) as u64,
            width: width.map(|v| v.max(0) as u32),
            height: height.map(|v| v.max(0) as u32),
            name,
            created_at,
        })
    }

    pub fn bind_attachments_to_message(
        &self,
        session_id: &str,
        message_id: &str,
        attachment_ids: &[String],
    ) -> AssistantResult<()> {
        if attachment_ids.is_empty() {
            return Ok(());
        }
        let db = self.connect()?;
        for att_id in attachment_ids {
            db.execute(
                "UPDATE assistant_attachments
                 SET message_id = ?1
                 WHERE id = ?2 AND session_id = ?3 AND message_id IS NULL",
                params![message_id, att_id, session_id],
            )
            .map_err(db_err("绑定附件到消息失败"))?;
        }
        Ok(())
    }

    pub fn read_attachment(&self, attachment_id: &str) -> AssistantResult<AssistantAttachmentData> {
        let db = self.connect()?;
        let row = db
            .query_row(
                "SELECT id, session_id, kind, mime_type, rel_path, byte_size, width, height, name, created_at
                 FROM assistant_attachments WHERE id = ?1",
                params![attachment_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, i64>(5)?,
                        r.get::<_, Option<i64>>(6)?,
                        r.get::<_, Option<i64>>(7)?,
                        r.get::<_, Option<String>>(8)?,
                        r.get::<_, i64>(9)?,
                    ))
                },
            )
            .optional()
            .map_err(db_err("查询附件失败"))?
            .ok_or_else(|| AssistantError::new("attachment_not_found", "未找到指定附件"))?;

        let (
            id,
            session_id,
            raw_kind,
            mime_type,
            rel_path,
            byte_size,
            width,
            height,
            name,
            created_at,
        ) = row;
        if rel_path.starts_with('/') || rel_path.contains("..") || rel_path.contains('\\') {
            return Err(AssistantError::new(
                "invalid_attachment_path",
                "附件路径非法",
            ));
        }
        let full_path = self.attachments_dir.join(&rel_path);
        let bytes = fs::read(&full_path)
            .map_err(|_| AssistantError::new("storage_io", "读取附件文件失败"))?;
        let data_base64 = base64::engine::general_purpose::STANDARD.encode(bytes);
        let kind = if raw_kind == "file" || !mime_type.starts_with("image/") {
            "file".to_string()
        } else {
            "image".to_string()
        };
        Ok(AssistantAttachmentData {
            meta: AssistantAttachmentMeta {
                id,
                session_id,
                kind,
                mime_type,
                byte_size: byte_size.max(0) as u64,
                width: width.map(|v| v.max(0) as u32),
                height: height.map(|v| v.max(0) as u32),
                name,
                created_at,
            },
            data_base64,
        })
    }

    pub fn save_export_artifact(
        &self,
        raw_file_name: &str,
        bytes: &[u8],
    ) -> AssistantResult<(String, PathBuf, u64)> {
        if bytes.is_empty() || bytes.len() > 25 * 1024 * 1024 {
            return Err(AssistantError::new(
                "export_too_large",
                "导出文件大小需在 1B – 25MB 之间",
            ));
        }
        let clean_name: String = raw_file_name
            .trim()
            .chars()
            .map(|c| {
                if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
                    || c.is_control()
                {
                    '_'
                } else {
                    c
                }
            })
            .collect();
        let clean_name = clean_name.trim_matches('.').to_string();
        if clean_name.is_empty() || clean_name.contains("..") {
            return Err(AssistantError::new("invalid_filename", "导出文件名无效"));
        }
        fs::create_dir_all(&self.exports_dir)
            .map_err(|_| AssistantError::new("storage_io", "无法创建助手导出目录"))?;
        let stamped = format!("{}-{clean_name}", now_ms());
        let full_path = self.exports_dir.join(&stamped);
        fs::write(&full_path, bytes)
            .map_err(|_| AssistantError::new("storage_io", "写入导出文件失败"))?;
        Ok((stamped, full_path, bytes.len() as u64))
    }

    pub fn resolve_export_path(&self, rel_path: &str) -> AssistantResult<PathBuf> {
        let trimmed = rel_path.trim();
        if trimmed.is_empty()
            || trimmed.starts_with('/')
            || trimmed.starts_with('\\')
            || trimmed.contains("..")
            || trimmed.contains('\\')
            || trimmed.contains('/')
        {
            return Err(AssistantError::new(
                "invalid_export_path",
                "导出文件路径非法",
            ));
        }
        let target = self.exports_dir.join(trimmed);
        if !target.is_file() {
            return Err(AssistantError::new(
                "export_not_found",
                "导出文件不存在或已被移除",
            ));
        }
        Ok(target)
    }

    pub fn list_export_artifacts(&self) -> AssistantResult<Vec<AssistantExportFileItem>> {
        if !self.exports_dir.is_dir() {
            return Ok(Vec::new());
        }
        let entries = fs::read_dir(&self.exports_dir)
            .map_err(|_| AssistantError::new("storage_io", "无法读取导出目录"))?;
        let mut items = Vec::new();
        for entry in entries.flatten() {
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            let rel_path = entry.file_name().to_string_lossy().into_owned();
            if rel_path.starts_with('.') {
                continue;
            }
            // Strip leading `{timestamp}-` prefix for clean display name when present.
            let display_name = rel_path
                .split_once('-')
                .filter(|(ts, rest)| {
                    !rest.is_empty() && ts.len() >= 10 && ts.bytes().all(|b| b.is_ascii_digit())
                })
                .map(|(_, rest)| rest.to_string())
                .unwrap_or_else(|| rel_path.clone());
            let lower = rel_path.to_ascii_lowercase();
            let format = if lower.ends_with(".md") || lower.ends_with(".markdown") {
                "markdown"
            } else if lower.ends_with(".csv") || lower.ends_with(".tsv") {
                "csv"
            } else if lower.ends_with(".json") {
                "json"
            } else if lower.ends_with(".xlsx") {
                "xlsx"
            } else {
                "other"
            };
            let modified_at = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            items.push(AssistantExportFileItem {
                file_name: display_name,
                rel_path,
                format: format.into(),
                byte_size: meta.len(),
                modified_at,
            });
        }
        items.sort_by(|a, b| b.modified_at.cmp(&a.modified_at));
        Ok(items)
    }

    pub fn delete_export_artifact(&self, rel_path: &str) -> AssistantResult<()> {
        let target = self.resolve_export_path(rel_path)?;
        fs::remove_file(target)
            .map_err(|_| AssistantError::new("storage_io", "删除导出文件失败"))?;
        Ok(())
    }

    pub fn list_audit_logs(
        &self,
        query: Option<&str>,
        outcome: Option<&str>,
        session_id: Option<&str>,
        limit: usize,
        offset: usize,
    ) -> AssistantResult<AssistantAuditLogPage> {
        let db = self.connect()?;
        let q_pattern = query
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| format!("%{}%", s.to_lowercase()));
        let outcome_filter = outcome.map(str::trim).filter(|s| !s.is_empty());
        let session_filter = session_id.map(str::trim).filter(|s| !s.is_empty());
        let limit_i64 = limit.clamp(1, 200) as i64;
        let offset_i64 = offset as i64;

        let total: i64 = db
            .query_row(
                "SELECT COUNT(*) FROM assistant_audit_logs
                 WHERE (?1 IS NULL OR LOWER(tool_name) LIKE ?1 OR LOWER(redacted_args_json) LIKE ?1)
                   AND (?2 IS NULL OR outcome = ?2)
                   AND (?3 IS NULL OR session_id = ?3)",
                params![q_pattern, outcome_filter, session_filter],
                |r| r.get(0),
            )
            .map_err(db_err("统计审计日志失败"))?;

        let mut stmt = db
            .prepare(
                "SELECT id, session_id, run_id, tool_name, source, connection_id,
                        operation_id, approval_id, redacted_args_json, outcome, duration_ms, created_at
                 FROM assistant_audit_logs
                 WHERE (?1 IS NULL OR LOWER(tool_name) LIKE ?1 OR LOWER(redacted_args_json) LIKE ?1)
                   AND (?2 IS NULL OR outcome = ?2)
                   AND (?3 IS NULL OR session_id = ?3)
                 ORDER BY created_at DESC
                 LIMIT ?4 OFFSET ?5",
            )
            .map_err(db_err("查询审计日志失败"))?;
        let rows = stmt
            .query_map(
                params![
                    q_pattern,
                    outcome_filter,
                    session_filter,
                    limit_i64,
                    offset_i64
                ],
                |r| {
                    let args_raw: String = r.get(8)?;
                    Ok(AssistantAuditLogRecord {
                        id: r.get(0)?,
                        session_id: r.get(1)?,
                        run_id: r.get(2)?,
                        tool_name: r.get(3)?,
                        source: r.get(4)?,
                        connection_id: r.get(5)?,
                        operation_id: r.get(6)?,
                        approval_id: r.get(7)?,
                        redacted_args: serde_json::from_str(&args_raw).unwrap_or(Value::Null),
                        outcome: r.get(9)?,
                        duration_ms: r.get::<_, i64>(10)?.max(0) as u64,
                        created_at: r.get(11)?,
                    })
                },
            )
            .map_err(db_err("读取审计日志失败"))?;
        let mut items = Vec::new();
        for row in rows {
            items.push(row.map_err(db_err("解析审计日志失败"))?);
        }
        Ok(AssistantAuditLogPage {
            items,
            total: total.max(0) as u64,
        })
    }

    // ── P1: Cross-Session Business Memory ────────────────────────────────────

    pub fn list_memories(
        &self,
        query: Option<&str>,
        category: Option<&str>,
        connection_id: Option<&str>,
    ) -> AssistantResult<Vec<AssistantMemoryRecord>> {
        let db = self.connect()?;
        let mut stmt = db
            .prepare(
                "SELECT id, title, content, category, tags_json, scope_connection_id,
                        pinned, source, created_at, updated_at
                 FROM assistant_memories
                 WHERE (?1 IS NULL OR category = ?1)
                   AND (?2 IS NULL OR scope_connection_id IS NULL OR scope_connection_id = ?2)
                 ORDER BY pinned DESC, updated_at DESC",
            )
            .map_err(db_err("查询业务记忆失败"))?;
        let rows = stmt
            .query_map(params![category, connection_id], |r| {
                let tags_json: String = r.get(4)?;
                Ok(AssistantMemoryRecord {
                    id: r.get(0)?,
                    title: r.get(1)?,
                    content: r.get(2)?,
                    category: r.get(3)?,
                    tags: serde_json::from_str(&tags_json).unwrap_or_default(),
                    scope_connection_id: r.get(5)?,
                    pinned: r.get::<_, i64>(6)? != 0,
                    source: r.get(7)?,
                    created_at: r.get(8)?,
                    updated_at: r.get(9)?,
                })
            })
            .map_err(db_err("读取业务记忆失败"))?;
        let needle = query
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_lowercase);
        let mut out = Vec::new();
        for row in rows {
            let item = row.map_err(db_err("解析业务记忆失败"))?;
            if let Some(ref q) = needle {
                let hay = format!(
                    "{} {} {} {}",
                    item.title,
                    item.content,
                    item.category,
                    item.tags.join(" ")
                )
                .to_lowercase();
                if !hay.contains(q) {
                    continue;
                }
            }
            out.push(item);
        }
        Ok(out)
    }

    pub fn get_prompt_memories(
        &self,
        connection_id: Option<&str>,
        limit: usize,
    ) -> AssistantResult<Vec<AssistantMemoryRecord>> {
        let all = self.list_memories(None, None, connection_id)?;
        Ok(all.into_iter().take(limit).collect())
    }

    pub fn save_memory(
        &self,
        input: AssistantMemorySaveInput,
    ) -> AssistantResult<AssistantMemoryRecord> {
        let title = truncate_chars(input.title.trim(), 160);
        let content = truncate_chars(input.content.trim(), 4000);
        if title.is_empty() || content.is_empty() {
            return Err(AssistantError::new(
                "invalid_memory",
                "业务记忆标题和内容不能为空",
            ));
        }
        let category = match input.category.trim() {
            "preference" | "sourcing" | "ecommerce" | "workflow" | "general" => {
                input.category.trim().to_string()
            }
            _ => "general".to_string(),
        };
        let tags: Vec<String> = input
            .tags
            .unwrap_or_default()
            .into_iter()
            .map(|t| truncate_chars(t.trim(), 40))
            .filter(|t| !t.is_empty())
            .take(20)
            .collect();
        let tags_json = serde_json::to_string(&tags)
            .map_err(|_| AssistantError::new("serialize_error", "序列化记忆标签失败"))?;
        let source = match input.source.as_deref() {
            Some("assistant") => "assistant",
            _ => "user",
        };
        let scope_connection_id = input
            .scope_connection_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let now = now_ms();
        let id = input
            .id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        let db = self.connect()?;
        let existing: Option<(i64, i64)> = db
            .query_row(
                "SELECT created_at, pinned FROM assistant_memories WHERE id = ?1",
                params![&id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(db_err("查询已有业务记忆失败"))?;
        let created_at = existing.map(|(c, _)| c).unwrap_or(now);
        let pinned = input
            .pinned
            .unwrap_or_else(|| existing.is_some_and(|(_, p)| p != 0));
        db.execute(
            "INSERT INTO assistant_memories (
                id, title, content, category, tags_json, scope_connection_id,
                pinned, source, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(id) DO UPDATE SET
                title = excluded.title,
                content = excluded.content,
                category = excluded.category,
                tags_json = excluded.tags_json,
                scope_connection_id = excluded.scope_connection_id,
                pinned = excluded.pinned,
                updated_at = excluded.updated_at",
            params![
                &id,
                &title,
                &content,
                &category,
                &tags_json,
                &scope_connection_id,
                if pinned { 1 } else { 0 },
                source,
                created_at,
                now
            ],
        )
        .map_err(db_err("保存业务记忆失败"))?;
        Ok(AssistantMemoryRecord {
            id,
            title,
            content,
            category,
            tags,
            scope_connection_id,
            pinned,
            source: source.into(),
            created_at,
            updated_at: now,
        })
    }

    pub fn delete_memory(&self, memory_id: &str) -> AssistantResult<()> {
        let db = self.connect()?;
        db.execute(
            "DELETE FROM assistant_memories WHERE id = ?1",
            params![memory_id],
        )
        .map_err(db_err("删除业务记忆失败"))?;
        Ok(())
    }

    // ── P2: Webhook Notifications ────────────────────────────────────────────

    pub fn list_webhooks(&self) -> AssistantResult<Vec<AssistantWebhookView>> {
        let db = self.connect()?;
        let mut stmt = db
            .prepare(
                "SELECT id, name, kind, url, secret, chat_id, enabled, created_at, updated_at
                 FROM assistant_webhooks ORDER BY created_at ASC",
            )
            .map_err(db_err("查询 Webhook 列表失败"))?;
        let rows = stmt
            .query_map([], |r| {
                let raw_url: String = r.get(3)?;
                let raw_secret: Option<String> = r.get(4)?;
                let has_url = !raw_url.trim().is_empty();
                let url_mask = has_url.then(|| mask_secret(&raw_url));
                let has_secret = raw_secret.as_deref().is_some_and(|s| !s.trim().is_empty());
                let secret_mask = raw_secret
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                    .map(mask_secret);
                Ok(AssistantWebhookView {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    kind: r.get(2)?,
                    has_url,
                    url_mask,
                    has_secret,
                    secret_mask,
                    chat_id: r.get(5)?,
                    enabled: r.get::<_, i64>(6)? != 0,
                    created_at: r.get(7)?,
                    updated_at: r.get(8)?,
                })
            })
            .map_err(db_err("读取 Webhook 列表失败"))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(db_err("解析 Webhook 记录失败"))?);
        }
        Ok(out)
    }

    pub fn get_webhook_credentials(
        &self,
        webhook_id: &str,
    ) -> AssistantResult<AssistantWebhookCredentials> {
        let db = self.connect()?;
        db.query_row(
            "SELECT id, name, kind, url, secret, chat_id, enabled
             FROM assistant_webhooks WHERE id = ?1",
            params![webhook_id],
            |r| {
                Ok(AssistantWebhookCredentials {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    kind: r.get(2)?,
                    url: r.get(3)?,
                    secret: r.get(4)?,
                    chat_id: r.get(5)?,
                    enabled: r.get::<_, i64>(6)? != 0,
                })
            },
        )
        .optional()
        .map_err(db_err("查询 Webhook 凭据失败"))?
        .ok_or_else(|| AssistantError::new("webhook_not_found", "未找到指定的通知通道"))
    }

    pub fn save_webhook(
        &self,
        input: AssistantWebhookSaveInput,
    ) -> AssistantResult<AssistantWebhookView> {
        let name = truncate_chars(input.name.trim(), 160);
        if name.is_empty() {
            return Err(AssistantError::new(
                "invalid_webhook",
                "通知通道名称不能为空",
            ));
        }
        let kind = match input.kind.trim() {
            "feishu" | "wecom" | "dingtalk" | "telegram" | "slack" | "generic" => {
                input.kind.trim().to_string()
            }
            other => {
                return Err(AssistantError::new(
                    "invalid_webhook",
                    format!("不支持的 Webhook 类型: {other}"),
                ));
            }
        };
        let now = now_ms();
        let id = input
            .id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| Uuid::new_v4().to_string());

        let db = self.connect()?;
        let existing: Option<(String, Option<String>, i64)> = db
            .query_row(
                "SELECT url, secret, created_at FROM assistant_webhooks WHERE id = ?1",
                params![&id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(db_err("查询已有 Webhook 失败"))?;

        let next_url = match input
            .url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(raw) => {
                let valid = validate_http_url(raw, "Webhook 地址")?;
                if !valid.starts_with("https://") {
                    return Err(AssistantError::new(
                        "invalid_url",
                        "出于安全限制，Webhook 地址必须使用 https://",
                    ));
                }
                valid
            }
            None => existing
                .as_ref()
                .map(|(u, _, _)| u.clone())
                .ok_or_else(|| AssistantError::new("invalid_url", "请填写 Webhook HTTPS 地址"))?,
        };
        let next_secret = if input.clear_secret {
            None
        } else {
            match input
                .secret
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(s) => Some(s.to_string()),
                None => existing.as_ref().and_then(|(_, sec, _)| sec.clone()),
            }
        };
        let chat_id = input
            .chat_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| truncate_chars(s, 128));
        if kind == "telegram" && chat_id.is_none() {
            return Err(AssistantError::new(
                "invalid_webhook",
                "Telegram 通知通道必须填写 Chat ID",
            ));
        }
        let created_at = existing.map(|(_, _, c)| c).unwrap_or(now);

        db.execute(
            "INSERT INTO assistant_webhooks (
                id, name, kind, url, secret, chat_id, enabled, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                kind = excluded.kind,
                url = excluded.url,
                secret = excluded.secret,
                chat_id = excluded.chat_id,
                enabled = excluded.enabled,
                updated_at = excluded.updated_at",
            params![
                &id,
                &name,
                &kind,
                &next_url,
                &next_secret,
                &chat_id,
                if input.enabled { 1 } else { 0 },
                created_at,
                now
            ],
        )
        .map_err(db_err("保存 Webhook 失败"))?;

        self.list_webhooks()?
            .into_iter()
            .find(|w| w.id == id)
            .ok_or_else(|| AssistantError::new("storage_error", "保存后无法读回 Webhook"))
    }

    pub fn delete_webhook(&self, webhook_id: &str) -> AssistantResult<()> {
        let mut db = self.connect()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_err("开启删除 Webhook 事务失败"))?;
        tx.execute(
            "UPDATE assistant_schedules SET webhook_id = NULL WHERE webhook_id = ?1",
            params![webhook_id],
        )
        .map_err(db_err("解绑定时任务 Webhook 失败"))?;
        tx.execute(
            "DELETE FROM assistant_webhooks WHERE id = ?1",
            params![webhook_id],
        )
        .map_err(db_err("删除 Webhook 失败"))?;
        tx.commit().map_err(db_err("提交删除 Webhook 事务失败"))?;
        Ok(())
    }

    // ── P2: Scheduled Automations ────────────────────────────────────────────

    fn row_to_schedule(r: &rusqlite::Row<'_>) -> rusqlite::Result<AssistantScheduleRecord> {
        Ok(AssistantScheduleRecord {
            id: r.get(0)?,
            name: r.get(1)?,
            prompt: r.get(2)?,
            connection_id: r.get(3)?,
            schedule_kind: r.get(4)?,
            interval_minutes: r.get::<_, Option<i64>>(5)?.map(|v| v.max(5) as u32),
            daily_time: r.get(6)?,
            cron_expr: r.get(7)?,
            timezone: r.get(8)?,
            webhook_id: r.get(9)?,
            notify_condition: r.get(10)?,
            enabled: r.get::<_, i64>(11)? != 0,
            last_run_at: r.get(12)?,
            next_run_at: r.get(13)?,
            last_status: r.get(14)?,
            last_summary: r.get(15)?,
            last_session_id: r.get(16)?,
            created_at: r.get(17)?,
            updated_at: r.get(18)?,
        })
    }

    pub fn list_schedules(&self) -> AssistantResult<Vec<AssistantScheduleRecord>> {
        let db = self.connect()?;
        let mut stmt = db
            .prepare(
                "SELECT id, name, prompt, connection_id, schedule_kind, interval_minutes,
                        daily_time, cron_expr, timezone, webhook_id, notify_condition,
                        enabled, last_run_at, next_run_at, last_status, last_summary,
                        last_session_id, created_at, updated_at
                 FROM assistant_schedules ORDER BY created_at DESC",
            )
            .map_err(db_err("查询定时任务列表失败"))?;
        let rows = stmt
            .query_map([], Self::row_to_schedule)
            .map_err(db_err("读取定时任务列表失败"))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(db_err("解析定时任务失败"))?);
        }
        Ok(out)
    }

    pub fn get_schedule(&self, schedule_id: &str) -> AssistantResult<AssistantScheduleRecord> {
        let db = self.connect()?;
        db.query_row(
            "SELECT id, name, prompt, connection_id, schedule_kind, interval_minutes,
                    daily_time, cron_expr, timezone, webhook_id, notify_condition,
                    enabled, last_run_at, next_run_at, last_status, last_summary,
                    last_session_id, created_at, updated_at
             FROM assistant_schedules WHERE id = ?1",
            params![schedule_id],
            Self::row_to_schedule,
        )
        .optional()
        .map_err(db_err("查询定时任务失败"))?
        .ok_or_else(|| AssistantError::new("schedule_not_found", "未找到指定的定时任务"))
    }

    pub fn save_schedule(
        &self,
        input: AssistantScheduleSaveInput,
    ) -> AssistantResult<AssistantScheduleRecord> {
        let name = truncate_chars(input.name.trim(), 160);
        let prompt = truncate_chars(input.prompt.trim(), 8000);
        if name.is_empty() || prompt.is_empty() {
            return Err(AssistantError::new(
                "invalid_schedule",
                "定时任务名称与执行指令不能为空",
            ));
        }
        let notify_condition = match input.notify_condition.trim() {
            "always" | "on_error" | "never" => input.notify_condition.trim().to_string(),
            _ => "always".to_string(),
        };
        let now = now_ms();
        let next_run = compute_next_run_at(
            &input.schedule_kind,
            input.interval_minutes,
            input.daily_time.as_deref(),
            input.cron_expr.as_deref(),
            input.timezone.as_deref(),
            now,
        )?;
        let next_run_at = if input.enabled { Some(next_run) } else { None };
        let id = input
            .id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        let db = self.connect()?;
        let existing = db
            .query_row(
                "SELECT created_at, last_run_at, last_status, last_summary, last_session_id
                 FROM assistant_schedules WHERE id = ?1",
                params![&id],
                |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, Option<i64>>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, Option<String>>(3)?,
                        r.get::<_, Option<String>>(4)?,
                    ))
                },
            )
            .optional()
            .map_err(db_err("查询已有定时任务失败"))?;
        let (created_at, last_run_at, last_status, last_summary, last_session_id) =
            existing.unwrap_or((now, None, "idle".to_string(), None, None));
        let connection_id = input
            .connection_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let webhook_id = input
            .webhook_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let timezone = input
            .timezone
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| truncate_chars(s, 64));

        db.execute(
            "INSERT INTO assistant_schedules (
                id, name, prompt, connection_id, schedule_kind, interval_minutes,
                daily_time, cron_expr, timezone, webhook_id, notify_condition,
                enabled, last_run_at, next_run_at, last_status, last_summary,
                last_session_id, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                prompt = excluded.prompt,
                connection_id = excluded.connection_id,
                schedule_kind = excluded.schedule_kind,
                interval_minutes = excluded.interval_minutes,
                daily_time = excluded.daily_time,
                cron_expr = excluded.cron_expr,
                timezone = excluded.timezone,
                webhook_id = excluded.webhook_id,
                notify_condition = excluded.notify_condition,
                enabled = excluded.enabled,
                next_run_at = excluded.next_run_at,
                updated_at = excluded.updated_at",
            params![
                &id,
                &name,
                &prompt,
                &connection_id,
                &input.schedule_kind,
                input.interval_minutes.map(|v| v as i64),
                input.daily_time.as_deref().map(str::trim),
                input.cron_expr.as_deref().map(str::trim),
                &timezone,
                &webhook_id,
                &notify_condition,
                if input.enabled { 1 } else { 0 },
                last_run_at,
                next_run_at,
                &last_status,
                &last_summary,
                &last_session_id,
                created_at,
                now
            ],
        )
        .map_err(db_err("保存定时任务失败"))?;
        self.get_schedule(&id)
    }

    pub fn toggle_schedule(
        &self,
        schedule_id: &str,
        enabled: bool,
    ) -> AssistantResult<AssistantScheduleRecord> {
        let sched = self.get_schedule(schedule_id)?;
        let now = now_ms();
        let next_run_at = if enabled {
            Some(compute_next_run_at(
                &sched.schedule_kind,
                sched.interval_minutes,
                sched.daily_time.as_deref(),
                sched.cron_expr.as_deref(),
                sched.timezone.as_deref(),
                now,
            )?)
        } else {
            None
        };
        let db = self.connect()?;
        db.execute(
            "UPDATE assistant_schedules SET enabled = ?1, next_run_at = ?2, updated_at = ?3 WHERE id = ?4",
            params![if enabled { 1 } else { 0 }, next_run_at, now, schedule_id],
        )
        .map_err(db_err("切换定时任务开关失败"))?;
        self.get_schedule(schedule_id)
    }

    pub fn delete_schedule(&self, schedule_id: &str) -> AssistantResult<()> {
        let db = self.connect()?;
        db.execute(
            "DELETE FROM assistant_schedules WHERE id = ?1",
            params![schedule_id],
        )
        .map_err(db_err("删除定时任务失败"))?;
        Ok(())
    }

    pub fn claim_due_schedules(&self, now: i64) -> AssistantResult<Vec<AssistantScheduleRecord>> {
        let mut db = self.connect()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_err("开启定时任务认领事务失败"))?;
        let mut due = Vec::new();
        {
            let mut stmt = tx
                .prepare(
                    "SELECT id, name, prompt, connection_id, schedule_kind, interval_minutes,
                            daily_time, cron_expr, timezone, webhook_id, notify_condition,
                            enabled, last_run_at, next_run_at, last_status, last_summary,
                            last_session_id, created_at, updated_at
                     FROM assistant_schedules
                     WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?1 AND last_status != 'running'
                     ORDER BY next_run_at ASC",
                )
                .map_err(db_err("查询到期定时任务失败"))?;
            let rows = stmt
                .query_map(params![now], Self::row_to_schedule)
                .map_err(db_err("读取到期定时任务失败"))?;
            for row in rows {
                due.push(row.map_err(db_err("解析到期定时任务失败"))?);
            }
        }
        for sched in &due {
            let next_run = compute_next_run_at(
                &sched.schedule_kind,
                sched.interval_minutes,
                sched.daily_time.as_deref(),
                sched.cron_expr.as_deref(),
                sched.timezone.as_deref(),
                now,
            )
            .ok();
            tx.execute(
                "UPDATE assistant_schedules
                 SET last_status = 'running', next_run_at = ?1, updated_at = ?2
                 WHERE id = ?3",
                params![next_run, now, &sched.id],
            )
            .map_err(db_err("推进定时任务下一次运行时间失败"))?;
        }
        tx.commit().map_err(db_err("提交定时任务认领事务失败"))?;
        Ok(due)
    }

    pub fn record_schedule_run_start(
        &self,
        schedule_id: &str,
        session_id: Option<&str>,
    ) -> AssistantResult<String> {
        let id = Uuid::new_v4().to_string();
        let now = now_ms();
        let db = self.connect()?;
        db.execute(
            "INSERT INTO assistant_schedule_runs (
                id, schedule_id, session_id, status, started_at
             ) VALUES (?1, ?2, ?3, 'running', ?4)",
            params![&id, schedule_id, session_id, now],
        )
        .map_err(db_err("记录定时任务开始失败"))?;
        db.execute(
            "UPDATE assistant_schedules
             SET last_status = 'running', last_run_at = ?1, last_session_id = COALESCE(?2, last_session_id), updated_at = ?1
             WHERE id = ?3",
            params![now, session_id, schedule_id],
        )
        .map_err(db_err("更新定时任务运行态失败"))?;
        Ok(id)
    }

    pub fn finish_schedule_run(
        &self,
        run_record_id: &str,
        schedule_id: &str,
        status: &str,
        summary: Option<&str>,
        error_message: Option<&str>,
        notified: bool,
    ) -> AssistantResult<()> {
        let now = now_ms();
        let bounded_summary = summary.map(|s| truncate_chars(s, 3900));
        let bounded_short = summary.map(|s| truncate_chars(s, 950));
        let bounded_err = error_message.map(|s| truncate_chars(s, 1900));
        let db = self.connect()?;
        db.execute(
            "UPDATE assistant_schedule_runs
             SET status = ?1, summary = ?2, error_message = ?3, notified = ?4, finished_at = ?5
             WHERE id = ?6",
            params![
                status,
                bounded_summary.as_deref(),
                bounded_err.as_deref(),
                if notified { 1 } else { 0 },
                now,
                run_record_id
            ],
        )
        .map_err(db_err("更新定时任务运行记录失败"))?;
        db.execute(
            "UPDATE assistant_schedules
             SET last_status = ?1,
                 last_summary = COALESCE(?2, ?3, last_summary),
                 updated_at = ?4
             WHERE id = ?5",
            params![
                status,
                bounded_short.as_deref(),
                bounded_err.as_deref(),
                now,
                schedule_id
            ],
        )
        .map_err(db_err("回写定时任务最新状态失败"))?;
        // Keep latest 100 runs per schedule
        let _ = db.execute(
            "DELETE FROM assistant_schedule_runs
             WHERE schedule_id = ?1 AND id NOT IN (
                SELECT id FROM assistant_schedule_runs WHERE schedule_id = ?1 ORDER BY started_at DESC LIMIT 100
             )",
            params![schedule_id],
        );
        Ok(())
    }

    pub fn list_schedule_runs(
        &self,
        schedule_id: &str,
        limit: usize,
    ) -> AssistantResult<Vec<AssistantScheduleRunRecord>> {
        let db = self.connect()?;
        let mut stmt = db
            .prepare(
                "SELECT id, schedule_id, session_id, status, summary, error_message,
                        notified, started_at, finished_at
                 FROM assistant_schedule_runs
                 WHERE schedule_id = ?1
                 ORDER BY started_at DESC
                 LIMIT ?2",
            )
            .map_err(db_err("查询定时任务历史失败"))?;
        let rows = stmt
            .query_map(params![schedule_id, limit.clamp(1, 100) as i64], |r| {
                Ok(AssistantScheduleRunRecord {
                    id: r.get(0)?,
                    schedule_id: r.get(1)?,
                    session_id: r.get(2)?,
                    status: r.get(3)?,
                    summary: r.get(4)?,
                    error_message: r.get(5)?,
                    notified: r.get::<_, i64>(6)? != 0,
                    started_at: r.get(7)?,
                    finished_at: r.get(8)?,
                })
            })
            .map_err(db_err("读取定时任务历史失败"))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(db_err("解析定时任务历史失败"))?);
        }
        Ok(out)
    }

    #[allow(clippy::too_many_arguments)]
    fn row_to_mcp_view(
        id: String,
        slug: String,
        name: String,
        transport: String,
        command: Option<String>,
        args_json: String,
        cwd: Option<String>,
        env_json: String,
        url: Option<String>,
        headers_json: String,
        enabled: i64,
        trust_readonly: i64,
        overrides_json: String,
        timeout_ms: i64,
        created_at: i64,
        updated_at: i64,
    ) -> AssistantMcpServerView {
        let args: Vec<String> = serde_json::from_str(&args_json).unwrap_or_default();
        let env_raw: Vec<AssistantMcpEnvInput> =
            serde_json::from_str(&env_json).unwrap_or_default();
        let env = env_raw
            .into_iter()
            .map(|e| {
                let has_value = !e.value.trim().is_empty();
                AssistantMaskedHeader {
                    name: e.name,
                    masked_value: if has_value {
                        mask_secret(&e.value)
                    } else {
                        String::new()
                    },
                    has_value,
                }
            })
            .collect();
        let headers_raw: Vec<AssistantHeaderInput> =
            serde_json::from_str(&headers_json).unwrap_or_default();
        let headers = headers_raw
            .into_iter()
            .map(|h| {
                let has_value = !h.value.trim().is_empty();
                AssistantMaskedHeader {
                    name: h.name,
                    masked_value: if has_value {
                        mask_secret(&h.value)
                    } else {
                        String::new()
                    },
                    has_value,
                }
            })
            .collect();
        let tool_overrides: std::collections::BTreeMap<String, String> =
            serde_json::from_str(&overrides_json).unwrap_or_default();

        AssistantMcpServerView {
            id,
            slug,
            name,
            transport,
            command,
            args,
            cwd,
            env,
            url,
            headers,
            enabled: enabled != 0,
            trust_readonly_annotations: trust_readonly != 0,
            tool_overrides,
            timeout_ms: timeout_ms.clamp(5_000, 120_000) as u32,
            created_at,
            updated_at,
        }
    }

    pub fn list_mcp_servers(&self) -> AssistantResult<Vec<AssistantMcpServerView>> {
        let db = self.connect()?;
        let mut stmt = db
            .prepare(
                "SELECT id, slug, name, transport, command, args_json, cwd, env_json, url,
                        headers_json, enabled, trust_readonly_annotations, tool_overrides_json,
                        timeout_ms, created_at, updated_at
                 FROM assistant_mcp_servers ORDER BY created_at ASC",
            )
            .map_err(db_err("查询 MCP 服务器列表失败"))?;
        let rows = stmt
            .query_map([], |r| {
                Ok(Self::row_to_mcp_view(
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                    r.get(9)?,
                    r.get(10)?,
                    r.get(11)?,
                    r.get(12)?,
                    r.get(13)?,
                    r.get(14)?,
                    r.get(15)?,
                ))
            })
            .map_err(db_err("读取 MCP 服务器记录失败"))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(db_err("解析 MCP 服务器记录失败"))?);
        }
        Ok(out)
    }

    pub fn list_enabled_mcp_configs(&self) -> AssistantResult<Vec<WorkerMcpServerConfig>> {
        let db = self.connect()?;
        let mut stmt = db
            .prepare(
                "SELECT id, slug, name, transport, command, args_json, cwd, env_json, url,
                        headers_json, enabled, trust_readonly_annotations, tool_overrides_json,
                        timeout_ms
                 FROM assistant_mcp_servers WHERE enabled = 1 ORDER BY created_at ASC",
            )
            .map_err(db_err("查询启用 MCP 配置失败"))?;
        let rows = stmt
            .query_map([], |r| {
                let args_json: String = r.get(5)?;
                let env_json: String = r.get(7)?;
                let headers_json: String = r.get(9)?;
                let overrides_json: String = r.get(12)?;
                let timeout_ms: i64 = r.get(13)?;
                Ok(WorkerMcpServerConfig {
                    id: r.get(0)?,
                    slug: r.get(1)?,
                    name: r.get(2)?,
                    transport: r.get(3)?,
                    command: r.get(4)?,
                    args: serde_json::from_str(&args_json).unwrap_or_default(),
                    cwd: r.get(6)?,
                    env: serde_json::from_str(&env_json).unwrap_or_default(),
                    url: r.get(8)?,
                    headers: serde_json::from_str(&headers_json).unwrap_or_default(),
                    enabled: r.get::<_, i64>(10)? != 0,
                    trust_readonly_annotations: r.get::<_, i64>(11)? != 0,
                    tool_overrides: serde_json::from_str(&overrides_json).unwrap_or_default(),
                    timeout_ms: timeout_ms.clamp(5_000, 120_000) as u32,
                })
            })
            .map_err(db_err("读取启用 MCP 配置失败"))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(db_err("解析启用 MCP 配置失败"))?);
        }
        Ok(out)
    }

    pub fn get_mcp_server_config(&self, server_id: &str) -> AssistantResult<WorkerMcpServerConfig> {
        let db = self.connect()?;
        db.query_row(
            "SELECT id, slug, name, transport, command, args_json, cwd, env_json, url,
                    headers_json, enabled, trust_readonly_annotations, tool_overrides_json,
                    timeout_ms
             FROM assistant_mcp_servers WHERE id = ?1",
            params![server_id],
            |r| {
                let args_json: String = r.get(5)?;
                let env_json: String = r.get(7)?;
                let headers_json: String = r.get(9)?;
                let overrides_json: String = r.get(12)?;
                let timeout_ms: i64 = r.get(13)?;
                Ok(WorkerMcpServerConfig {
                    id: r.get(0)?,
                    slug: r.get(1)?,
                    name: r.get(2)?,
                    transport: r.get(3)?,
                    command: r.get(4)?,
                    args: serde_json::from_str(&args_json).unwrap_or_default(),
                    cwd: r.get(6)?,
                    env: serde_json::from_str(&env_json).unwrap_or_default(),
                    url: r.get(8)?,
                    headers: serde_json::from_str(&headers_json).unwrap_or_default(),
                    enabled: r.get::<_, i64>(10)? != 0,
                    trust_readonly_annotations: r.get::<_, i64>(11)? != 0,
                    tool_overrides: serde_json::from_str(&overrides_json).unwrap_or_default(),
                    timeout_ms: timeout_ms.clamp(5_000, 120_000) as u32,
                })
            },
        )
        .optional()
        .map_err(db_err("查询 MCP 配置失败"))?
        .ok_or_else(|| AssistantError::new("mcp_not_found", "未找到指定的外部 MCP 服务器"))
    }

    pub fn get_mcp_server_config_by_slug(
        &self,
        slug: &str,
    ) -> AssistantResult<WorkerMcpServerConfig> {
        let db = self.connect()?;
        db.query_row(
            "SELECT id, slug, name, transport, command, args_json, cwd, env_json, url,
                    headers_json, enabled, trust_readonly_annotations, tool_overrides_json,
                    timeout_ms
             FROM assistant_mcp_servers WHERE slug = ?1",
            params![slug],
            |r| {
                let args_json: String = r.get(5)?;
                let env_json: String = r.get(7)?;
                let headers_json: String = r.get(9)?;
                let overrides_json: String = r.get(12)?;
                let timeout_ms: i64 = r.get(13)?;
                Ok(WorkerMcpServerConfig {
                    id: r.get(0)?,
                    slug: r.get(1)?,
                    name: r.get(2)?,
                    transport: r.get(3)?,
                    command: r.get(4)?,
                    args: serde_json::from_str(&args_json).unwrap_or_default(),
                    cwd: r.get(6)?,
                    env: serde_json::from_str(&env_json).unwrap_or_default(),
                    url: r.get(8)?,
                    headers: serde_json::from_str(&headers_json).unwrap_or_default(),
                    enabled: r.get::<_, i64>(10)? != 0,
                    trust_readonly_annotations: r.get::<_, i64>(11)? != 0,
                    tool_overrides: serde_json::from_str(&overrides_json).unwrap_or_default(),
                    timeout_ms: timeout_ms.clamp(5_000, 120_000) as u32,
                })
            },
        )
        .optional()
        .map_err(db_err("查询 MCP 服务器失败"))?
        .ok_or_else(|| AssistantError::new("mcp_not_found", format!("未找到 MCP 服务器: {slug}")))
    }

    pub fn save_mcp_server(
        &self,
        input: AssistantMcpServerSaveInput,
    ) -> AssistantResult<AssistantMcpServerView> {
        let slug = validate_mcp_slug(&input.slug)?;
        let name = input.name.trim().to_string();
        if name.is_empty() || name.len() > 160 {
            return Err(AssistantError::new(
                "invalid_mcp_name",
                "MCP 服务器名称长度需在 1–160 字符之间",
            ));
        }
        if !matches!(input.transport.as_str(), "stdio" | "http") {
            return Err(AssistantError::new(
                "invalid_mcp_transport",
                "仅支持 stdio 或 http 传输方式",
            ));
        }

        let command = input
            .command
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let cwd = input
            .cwd
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let url = match input.url.as_deref() {
            Some(raw) if !raw.trim().is_empty() => Some(validate_http_url(raw, "MCP 地址")?),
            _ => None,
        };

        if input.transport == "stdio" && command.is_none() {
            return Err(AssistantError::new(
                "invalid_mcp_config",
                "stdio 类型的 MCP 服务器必须填写启动命令",
            ));
        }
        if input.transport == "http" && url.is_none() {
            return Err(AssistantError::new(
                "invalid_mcp_config",
                "http 类型的 MCP 服务器必须填写 http:// 或 https:// 地址",
            ));
        }
        if !(5_000..=120_000).contains(&input.timeout_ms) {
            return Err(AssistantError::new(
                "invalid_mcp_timeout",
                "MCP 超时时间需在 5000–120000 ms 之间",
            ));
        }

        let db = self.connect()?;
        let now = now_ms();
        let id = input
            .id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| Uuid::new_v4().to_string());

        let existing = db
            .query_row(
                "SELECT env_json, headers_json, tool_overrides_json, created_at
                 FROM assistant_mcp_servers WHERE id = ?1",
                params![&id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, i64>(3)?,
                    ))
                },
            )
            .optional()
            .map_err(db_err("查询已有 MCP 服务器失败"))?;

        let (prev_env, prev_headers, prev_overrides, created_at) = match existing {
            Some((ej, hj, oj, ca)) => (
                serde_json::from_str::<Vec<AssistantMcpEnvInput>>(&ej).unwrap_or_default(),
                serde_json::from_str::<Vec<AssistantHeaderInput>>(&hj).unwrap_or_default(),
                serde_json::from_str::<std::collections::BTreeMap<String, String>>(&oj)
                    .unwrap_or_default(),
                ca,
            ),
            None => (
                Vec::new(),
                Vec::new(),
                std::collections::BTreeMap::new(),
                now,
            ),
        };

        let merged_env: Vec<AssistantMcpEnvInput> = if input.clear_env {
            Vec::new()
        } else {
            match input.env {
                None => prev_env,
                Some(list) => list
                    .into_iter()
                    .filter_map(|item| {
                        let key = item.name.trim().to_string();
                        if key.is_empty() {
                            return None;
                        }
                        let val = if item.value.is_empty() {
                            prev_env
                                .iter()
                                .find(|p| p.name == key)
                                .map(|p| p.value.clone())
                                .unwrap_or_default()
                        } else {
                            item.value
                        };
                        Some(AssistantMcpEnvInput {
                            name: key,
                            value: val,
                        })
                    })
                    .collect(),
            }
        };

        let merged_headers: Vec<AssistantHeaderInput> = if input.clear_headers {
            Vec::new()
        } else {
            match input.headers {
                None => prev_headers,
                Some(list) => list
                    .into_iter()
                    .filter_map(|item| {
                        let key = item.name.trim().to_string();
                        if key.is_empty() {
                            return None;
                        }
                        let val = if item.value.is_empty() {
                            prev_headers
                                .iter()
                                .find(|p| p.name.eq_ignore_ascii_case(&key))
                                .map(|p| p.value.clone())
                                .unwrap_or_default()
                        } else {
                            item.value
                        };
                        Some(AssistantHeaderInput {
                            name: key,
                            value: val,
                        })
                    })
                    .collect(),
            }
        };

        let merged_overrides = match input.tool_overrides {
            Some(map) => {
                let mut clean = std::collections::BTreeMap::new();
                for (k, v) in map {
                    if matches!(v.as_str(), "inherit" | "ask" | "disabled") && !k.trim().is_empty()
                    {
                        clean.insert(k.trim().to_string(), v);
                    }
                }
                clean
            }
            None => prev_overrides,
        };

        let args_json = serde_json::to_string(&input.args).unwrap_or_else(|_| "[]".into());
        let env_json = serde_json::to_string(&merged_env).unwrap_or_else(|_| "[]".into());
        let headers_json = serde_json::to_string(&merged_headers).unwrap_or_else(|_| "[]".into());
        let overrides_json =
            serde_json::to_string(&merged_overrides).unwrap_or_else(|_| "{}".into());

        // Check slug uniqueness excluding current server id.
        let dup: Option<String> = db
            .query_row(
                "SELECT id FROM assistant_mcp_servers WHERE slug = ?1 AND id != ?2",
                params![&slug, &id],
                |r| r.get(0),
            )
            .optional()
            .map_err(db_err("校验 MCP Slug 唯一性失败"))?;
        if dup.is_some() {
            return Err(AssistantError::new(
                "mcp_slug_conflict",
                format!("已存在相同 Slug「{slug}」的外部 MCP 服务器"),
            ));
        }

        db.execute(
            "INSERT INTO assistant_mcp_servers (
                id, slug, name, transport, command, args_json, cwd, env_json, url,
                headers_json, enabled, trust_readonly_annotations, tool_overrides_json,
                timeout_ms, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
             ON CONFLICT(id) DO UPDATE SET
                slug = excluded.slug,
                name = excluded.name,
                transport = excluded.transport,
                command = excluded.command,
                args_json = excluded.args_json,
                cwd = excluded.cwd,
                env_json = excluded.env_json,
                url = excluded.url,
                headers_json = excluded.headers_json,
                enabled = excluded.enabled,
                trust_readonly_annotations = excluded.trust_readonly_annotations,
                tool_overrides_json = excluded.tool_overrides_json,
                timeout_ms = excluded.timeout_ms,
                updated_at = excluded.updated_at",
            params![
                &id,
                &slug,
                &name,
                &input.transport,
                command.as_deref(),
                &args_json,
                cwd.as_deref(),
                &env_json,
                url.as_deref(),
                &headers_json,
                if input.enabled { 1 } else { 0 },
                if input.trust_readonly_annotations {
                    1
                } else {
                    0
                },
                &overrides_json,
                input.timeout_ms as i64,
                created_at,
                now
            ],
        )
        .map_err(db_err("保存 MCP 服务器配置失败"))?;

        Ok(Self::row_to_mcp_view(
            id,
            slug,
            name,
            input.transport,
            command,
            args_json,
            cwd,
            env_json,
            url,
            headers_json,
            if input.enabled { 1 } else { 0 },
            if input.trust_readonly_annotations {
                1
            } else {
                0
            },
            overrides_json,
            input.timeout_ms as i64,
            created_at,
            now,
        ))
    }

    pub fn delete_mcp_server(&self, server_id: &str) -> AssistantResult<()> {
        let db = self.connect()?;
        db.execute(
            "DELETE FROM assistant_mcp_servers WHERE id = ?1",
            params![server_id],
        )
        .map_err(db_err("删除 MCP 服务器失败"))?;
        Ok(())
    }

    pub fn toggle_mcp_server(
        &self,
        server_id: &str,
        enabled: bool,
    ) -> AssistantResult<AssistantMcpServerView> {
        let db = self.connect()?;
        let changed = db
            .execute(
                "UPDATE assistant_mcp_servers SET enabled = ?2, updated_at = ?3 WHERE id = ?1",
                params![server_id, if enabled { 1 } else { 0 }, now_ms()],
            )
            .map_err(db_err("更新 MCP 启用状态失败"))?;
        if changed == 0 {
            return Err(AssistantError::new(
                "mcp_not_found",
                "未找到指定的外部 MCP 服务器",
            ));
        }
        let all = self.list_mcp_servers()?;
        all.into_iter()
            .find(|item| item.id == server_id)
            .ok_or_else(|| AssistantError::new("mcp_not_found", "未找到指定的外部 MCP 服务器"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn provider_save_masks_secrets_and_preserves_key_on_edit() {
        let dir = tempfile::tempdir().unwrap();
        let store = AssistantStore::open(
            dir.path().join("assistant.sqlite"),
            dir.path().join("attachments"),
        )
        .unwrap();

        let saved = store
            .save_provider(AssistantProviderSaveInput {
                id: None,
                name: "OpenAI".into(),
                driver: AssistantProviderDriver::Openai,
                base_url: Some("https://api.openai.com/v1".into()),
                api_key: Some("sk-secret-1234567890".into()),
                clear_api_key: false,
                custom_headers: Some(vec![AssistantHeaderInput {
                    name: "X-Org".into(),
                    value: "org-abcdef1234".into(),
                }]),
                proxy_url: Some("socks5://user:pass@127.0.0.1:7890".into()),
                clear_proxy_auth: false,
                models: vec![AssistantModelDescriptor {
                    id: "gpt-4.1".into(),
                    label: "GPT-4.1".into(),
                    vision: true,
                    reasoning: false,
                    context_window: 128_000,
                }],
                enabled: true,
            })
            .unwrap();

        assert!(saved.has_api_key);
        assert_eq!(saved.api_key_mask.as_deref(), Some("sk-••••7890"));
        assert!(saved.has_proxy_auth);
        assert_eq!(saved.proxy_url.as_deref(), Some("socks5://127.0.0.1:7890"));

        // Edit name passing back scrubbed proxyUrl from view: stored key AND proxy creds must remain intact.
        let updated = store
            .save_provider(AssistantProviderSaveInput {
                id: Some(saved.id.clone()),
                name: "OpenAI Prod".into(),
                driver: AssistantProviderDriver::Openai,
                base_url: Some("https://api.openai.com/v1".into()),
                api_key: None,
                clear_api_key: false,
                custom_headers: None,
                proxy_url: saved.proxy_url.clone(),
                clear_proxy_auth: false,
                models: saved.models.clone(),
                enabled: true,
            })
            .unwrap();
        assert!(updated.has_api_key);
        assert!(updated.has_proxy_auth);
        let (creds, _) = store.get_provider_credentials(&saved.id).unwrap();
        assert_eq!(creds.api_key.as_deref(), Some("sk-secret-1234567890"));
        assert_eq!(
            creds.proxy_url.as_deref(),
            Some("socks5://user:pass@127.0.0.1:7890")
        );

        // Explicit `clear_proxy_auth: true` strips credentials while keeping host:port.
        let cleared = store
            .save_provider(AssistantProviderSaveInput {
                id: Some(saved.id.clone()),
                name: "OpenAI Prod".into(),
                driver: AssistantProviderDriver::Openai,
                base_url: Some("https://api.openai.com/v1".into()),
                api_key: None,
                clear_api_key: false,
                custom_headers: None,
                proxy_url: saved.proxy_url.clone(),
                clear_proxy_auth: true,
                models: saved.models.clone(),
                enabled: true,
            })
            .unwrap();
        assert!(!cleared.has_proxy_auth);
        let (creds_cleared, _) = store.get_provider_credentials(&saved.id).unwrap();
        assert_eq!(
            creds_cleared.proxy_url.as_deref(),
            Some("socks5://127.0.0.1:7890")
        );
    }

    #[test]
    fn startup_recovery_converges_streaming_messages_and_pending_approvals() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("assistant.sqlite");
        let att_dir = dir.path().join("attachments");
        let store = AssistantStore::open(db_path.clone(), att_dir.clone()).unwrap();
        let session = store
            .create_session(Some("Recovery"), Some("builtin-shardbrowser"))
            .unwrap();
        store
            .append_message(&AssistantMessageRecord {
                id: "m1".into(),
                session_id: session.id.clone(),
                parent_id: None,
                role: "assistant".into(),
                parts: vec![json!({ "type": "text", "id": "p1", "text": "partial" })],
                model_id: Some("gpt-4.1".into()),
                usage: None,
                status: "streaming".into(),
                error_message: None,
                created_at: now_ms(),
            })
            .unwrap();

        let reopened = AssistantStore::open(db_path, att_dir).unwrap();
        let detail = reopened.get_session_detail(&session.id).unwrap();
        assert_eq!(detail.messages.len(), 1);
        assert_eq!(detail.messages[0].status, "cancelled");
        assert!(detail.messages[0].error_message.is_some());
    }

    #[test]
    fn mcp_server_save_masks_env_and_headers_and_enforces_unique_slug() {
        let dir = tempfile::tempdir().unwrap();
        let store = AssistantStore::open(
            dir.path().join("assistant.sqlite"),
            dir.path().join("attachments"),
        )
        .unwrap();

        let saved = store
            .save_mcp_server(AssistantMcpServerSaveInput {
                id: None,
                slug: "github".into(),
                name: "GitHub MCP".into(),
                transport: "stdio".into(),
                command: Some("npx".into()),
                args: vec!["-y".into(), "@modelcontextprotocol/server-github".into()],
                cwd: None,
                env: Some(vec![AssistantMcpEnvInput {
                    name: "GITHUB_TOKEN".into(),
                    value: "ghp_secret_1234567890".into(),
                }]),
                clear_env: false,
                url: None,
                headers: None,
                clear_headers: false,
                enabled: true,
                trust_readonly_annotations: false,
                tool_overrides: None,
                timeout_ms: 30_000,
            })
            .unwrap();

        assert_eq!(saved.slug, "github");
        assert_eq!(saved.env.len(), 1);
        assert_eq!(saved.env[0].masked_value, "ghp••••7890");
        assert!(saved.env[0].has_value);

        // Duplicate slug must be rejected.
        let dup = store.save_mcp_server(AssistantMcpServerSaveInput {
            id: None,
            slug: "github".into(),
            name: "Other".into(),
            transport: "http".into(),
            command: None,
            args: vec![],
            cwd: None,
            env: None,
            clear_env: false,
            url: Some("https://mcp.example.com".into()),
            headers: None,
            clear_headers: false,
            enabled: false,
            trust_readonly_annotations: false,
            tool_overrides: None,
            timeout_ms: 30_000,
        });
        assert!(dup.is_err());

        // Toggling off disables server cleanly.
        let toggled = store.toggle_mcp_server(&saved.id, false).unwrap();
        assert!(!toggled.enabled);
        assert!(store.list_enabled_mcp_configs().unwrap().is_empty());
    }

    #[test]
    fn startup_recovery_converges_zombie_tool_calls_takeovers_and_orphan_attachments() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("assistant.sqlite");
        let att_dir = dir.path().join("attachments");
        let store = AssistantStore::open(db_path.clone(), att_dir.clone()).unwrap();
        let session = store
            .create_session(Some("Zombie Check"), Some("builtin-shardbrowser"))
            .unwrap();

        store
            .append_message(&AssistantMessageRecord {
                id: "m-zombie".into(),
                session_id: session.id.clone(),
                parent_id: None,
                role: "assistant".into(),
                parts: vec![
                    json!({
                        "type": "tool_call",
                        "id": "tc-1",
                        "toolCallId": "call-1",
                        "toolName": "browser_click",
                        "source": "browser",
                        "displayArgs": {},
                        "state": "awaiting_approval"
                    }),
                    json!({
                        "type": "takeover_ref",
                        "id": "tk-1",
                        "takeoverId": "take-1",
                        "profileId": "p1",
                        "connectionId": "c1",
                        "reason": "captcha",
                        "state": "pending"
                    }),
                ],
                model_id: Some("gpt-4.1".into()),
                usage: None,
                status: "streaming".into(),
                error_message: None,
                created_at: now_ms(),
            })
            .unwrap();

        // Plant an orphaned attachment file not present in SQLite.
        let orphan_dir = att_dir.join("orphan-session");
        fs::create_dir_all(&orphan_dir).unwrap();
        let orphan_file = orphan_dir.join("leftover.png");
        fs::write(&orphan_file, b"orphan-bytes").unwrap();

        // Reopen triggers `recover_interrupted_state` + `prune_retention`.
        let reopened = AssistantStore::open(db_path, att_dir).unwrap();
        let detail = reopened.get_session_detail(&session.id).unwrap();
        assert_eq!(detail.messages[0].status, "cancelled");
        assert_eq!(detail.messages[0].parts[0]["state"], "cancelled");
        assert_eq!(detail.messages[0].parts[1]["state"], "cancelled");
        assert!(!orphan_file.exists());
        assert!(!orphan_dir.exists());
    }

    #[test]
    fn voice_settings_roundtrip_and_provider_delete_clears_voice_binding() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("assistant.sqlite");
        let att_dir = dir.path().join("attachments");
        let store = AssistantStore::open(db_path.clone(), att_dir.clone()).unwrap();

        let provider = store
            .save_provider(AssistantProviderSaveInput {
                id: None,
                name: "SiliconFlow STT".into(),
                driver: AssistantProviderDriver::OpenaiCompatible,
                base_url: Some("https://api.siliconflow.cn/v1".into()),
                api_key: Some("sk-voice-test".into()),
                clear_api_key: false,
                custom_headers: None,
                proxy_url: None,
                clear_proxy_auth: false,
                models: vec![],
                enabled: true,
            })
            .unwrap();

        let saved = store
            .save_settings(AssistantSettingsSaveInput {
                primary_provider_id: None,
                primary_model_id: None,
                aux_provider_id: None,
                aux_model_id: None,
                voice_provider_id: Some(provider.id.clone()),
                voice_model_id: Some("FunAudioLLM/SenseVoiceSmall".into()),
                voice_language: Some("zh".into()),
                voice_auto_send: true,
                web_search_provider: Some(AssistantWebSearchProvider::Builtin),
                web_search_api_key: None,
                clear_web_search_api_key: false,
                web_search_base_url: None,
                web_search_proxy_url: None,
                clear_web_search_proxy_auth: false,
                web_fetch_enabled: Some(true),
                approval_mode: AssistantApprovalMode::Strict,
                show_floating_button: true,
                shortcut: ASSISTANT_DEFAULT_SHORTCUT.into(),
                max_steps_per_run: ASSISTANT_DEFAULT_MAX_STEPS,
                compaction_threshold_ratio: ASSISTANT_DEFAULT_COMPACTION_RATIO,
                reasoning_effort: AssistantReasoningEffort::Medium,
                custom_prompts: vec![],
            })
            .unwrap();
        assert_eq!(
            saved.voice_provider_id.as_deref(),
            Some(provider.id.as_str())
        );
        assert_eq!(
            saved.voice_model_id.as_deref(),
            Some("FunAudioLLM/SenseVoiceSmall")
        );
        assert_eq!(saved.voice_language.as_deref(), Some("zh"));
        assert!(saved.voice_auto_send);

        store.delete_provider(&provider.id).unwrap();
        let after_delete = store.get_settings().unwrap();
        assert!(after_delete.voice_provider_id.is_none());
        assert!(after_delete.voice_model_id.is_none());
        assert_eq!(after_delete.voice_language.as_deref(), Some("zh"));
        assert!(after_delete.voice_auto_send);
    }
}
