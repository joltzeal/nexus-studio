use rusqlite::{Connection, OptionalExtension, ToSql, TransactionBehavior, params};
use serde_json::{Value, json};
use uuid::Uuid;

use super::markets;
use super::store::{AgentStore, Job};
use super::{AgentResult, conflict, denied, invalid, now_ms, storage_error};

pub(super) fn initialize(db: &Connection) -> AgentResult<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS agent_accounts(
           id TEXT PRIMARY KEY,
           connection_id TEXT NOT NULL,
           platform_id TEXT NOT NULL DEFAULT 'vinted',
           site_code TEXT NOT NULL DEFAULT 'US',
           login_method TEXT NOT NULL DEFAULT 'email',
           account TEXT NOT NULL,
           password TEXT NOT NULL DEFAULT '',
           phone TEXT NOT NULL DEFAULT '',
           email_otp_url TEXT NOT NULL DEFAULT '',
           sms_otp_url TEXT NOT NULL DEFAULT '',
           note TEXT NOT NULL DEFAULT '',
           status TEXT NOT NULL DEFAULT 'unknown',
           platform_user_id TEXT,
           homepage_url TEXT NOT NULL DEFAULT '',
           mailbox_json TEXT,
           address_json TEXT,
           observation_json TEXT NOT NULL DEFAULT '{}',
           wallet_available_json TEXT,
           wallet_pending_json TEXT,
           session_cookie_jar TEXT,
           created_at TEXT NOT NULL,
           updated_at TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS agent_accounts_scope
           ON agent_accounts(connection_id, platform_id, site_code, updated_at DESC);
         CREATE TABLE IF NOT EXISTS agent_account_bindings(
           window_id TEXT PRIMARY KEY,
           connection_id TEXT NOT NULL,
           account_id TEXT NOT NULL REFERENCES agent_accounts(id) ON DELETE CASCADE,
           revision TEXT NOT NULL,
           bound_at TEXT NOT NULL
         );
         CREATE INDEX IF NOT EXISTS agent_account_bindings_account
           ON agent_account_bindings(account_id);
         CREATE TABLE IF NOT EXISTS agent_account_bank_accounts(
           account_id TEXT NOT NULL REFERENCES agent_accounts(id) ON DELETE CASCADE,
           bank_id TEXT NOT NULL,
           name TEXT NOT NULL DEFAULT '',
           account_number TEXT NOT NULL DEFAULT '',
           routing_number TEXT NOT NULL DEFAULT '',
           spending_type TEXT NOT NULL DEFAULT '',
           hide_name INTEGER NOT NULL DEFAULT 0,
           is_default INTEGER NOT NULL DEFAULT 0,
           observed_at TEXT NOT NULL,
           PRIMARY KEY(account_id, bank_id)
         );
         CREATE TABLE IF NOT EXISTS agent_order_watch_settings(
           connection_id TEXT PRIMARY KEY,
           interval_minutes INTEGER NOT NULL DEFAULT 30,
           bark_enabled INTEGER NOT NULL DEFAULT 0,
           bark_base_url TEXT NOT NULL DEFAULT 'https://api.day.app',
           bark_device_key TEXT NOT NULL DEFAULT '',
           updated_at TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS agent_account_order_watch(
           account_id TEXT PRIMARY KEY REFERENCES agent_accounts(id) ON DELETE CASCADE,
           enabled INTEGER NOT NULL DEFAULT 1,
           last_checked_at TEXT,
           last_error TEXT NOT NULL DEFAULT '',
           detected_orders INTEGER NOT NULL DEFAULT 0
         );",
    )
    .map_err(storage_error)
}

fn clean_text(raw: Option<&Value>, max_chars: usize) -> String {
    let Some(s) = raw.and_then(Value::as_str) else {
        return String::new();
    };
    let trimmed = s.trim();
    if trimmed.chars().count() <= max_chars {
        trimmed.to_owned()
    } else {
        trimmed.chars().take(max_chars).collect()
    }
}

fn opt_text(raw: Option<&Value>, max_chars: usize) -> Option<String> {
    let text = clean_text(raw, max_chars);
    if text.is_empty() { None } else { Some(text) }
}

fn valid_login_method(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "google" => "google",
        "apple" => "apple",
        "facebook" => "facebook",
        _ => "email",
    }
}

fn valid_status(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "active" => "active",
        "pending" => "pending",
        "limited" => "limited",
        "blocked" => "blocked",
        _ => "unknown",
    }
}

fn require_connection_id(connection_id: &str) -> AgentResult<&str> {
    let trimmed = connection_id.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return Err(invalid("请选择有效的 Workspace"));
    }
    Ok(trimmed)
}

fn parse_json_opt(raw: Option<String>) -> Value {
    raw.and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(Value::Null)
}

fn parse_json_obj(raw: String) -> Value {
    serde_json::from_str(&raw)
        .ok()
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}))
}

fn safe_http_url(raw: Option<&Value>) -> String {
    let text = clean_text(raw, 2048);
    if text.starts_with("https://") || text.starts_with("http://") {
        text
    } else {
        String::new()
    }
}

fn extract_vinted_user_id(homepage: &str) -> Option<String> {
    let url = url::Url::parse(homepage.trim()).ok()?;
    let member = url.path().strip_prefix("/member/")?.trim_end_matches('/');
    let numeric = member.split('-').next()?;
    if !member.contains('/')
        && !numeric.is_empty()
        && !numeric.starts_with('0')
        && numeric.bytes().all(|b| b.is_ascii_digit())
    {
        Some(numeric.to_owned())
    } else {
        None
    }
}

fn resolved_site_code(platform_id: &str, raw_site: Option<&Value>, homepage: &str) -> String {
    if let Some(s) = raw_site
        .and_then(Value::as_str)
        .filter(|v| !v.trim().is_empty())
    {
        return markets::normalize_site_code(platform_id, s);
    }
    if let Some(inferred) = markets::infer_site_from_url(platform_id, homepage) {
        return inferred.code.to_owned();
    }
    markets::normalize_site_code(platform_id, "")
}

impl AgentStore {
    pub fn accounts_list(
        &self,
        connection_id: &str,
        platform_id: Option<&str>,
        site_code: Option<&str>,
        status: Option<&str>,
        query: Option<&str>,
    ) -> AgentResult<Value> {
        let conn = require_connection_id(connection_id)?;
        let plat_filter = platform_id
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "all")
            .map(markets::normalize_platform_id);
        let site_filter = site_code
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "all")
            .map(|s| s.to_ascii_uppercase());
        let status_filter = status
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "all")
            .map(valid_status);
        let needle = query
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_lowercase());

        let db = self.open()?;
        let mut stmt = db
            .prepare(
                "SELECT a.id, a.connection_id, a.platform_id, a.site_code, a.login_method,
                        a.account, a.phone, a.note, a.status, a.platform_user_id,
                        a.homepage_url, a.mailbox_json, a.address_json, a.observation_json,
                        a.wallet_available_json, a.wallet_pending_json,
                        a.created_at, a.updated_at,
                        b.window_id, b.revision, b.bound_at,
                        (SELECT COUNT(*) FROM agent_account_bank_accounts bk WHERE bk.account_id = a.id),
                        CASE WHEN a.password != '' THEN 1 ELSE 0 END,
                        CASE WHEN a.email_otp_url != '' THEN 1 ELSE 0 END,
                        CASE WHEN a.sms_otp_url != '' THEN 1 ELSE 0 END
                 FROM agent_accounts a
                 LEFT JOIN agent_account_bindings b ON b.account_id = a.id
                 WHERE a.connection_id = ?1
                 ORDER BY a.updated_at DESC",
            )
            .map_err(storage_error)?;

        let rows = stmt
            .query_map([conn], |row| {
                let platform: String = row.get(2)?;
                let site: String = row.get(3)?;
                let mailbox_raw: Option<String> = row.get(11)?;
                let address_raw: Option<String> = row.get(12)?;
                let obs_raw: String = row.get(13)?;
                let avail_raw: Option<String> = row.get(14)?;
                let pend_raw: Option<String> = row.get(15)?;
                let window_id: Option<String> = row.get(18)?;
                let binding_rev: Option<String> = row.get(19)?;
                let bound_at: Option<String> = row.get(20)?;
                let bank_count: i64 = row.get(21)?;
                let has_password: i64 = row.get(22)?;
                let has_email_otp: i64 = row.get(23)?;
                let has_sms_otp: i64 = row.get(24)?;
                Ok(json!({
                    "id": row.get::<_, String>(0)?,
                    "connectionId": row.get::<_, String>(1)?,
                    "platformId": platform,
                    "siteCode": site,
                    "loginMethod": row.get::<_, String>(4)?,
                    "account": row.get::<_, String>(5)?,
                    "phone": row.get::<_, String>(6)?,
                    "note": row.get::<_, String>(7)?,
                    "status": row.get::<_, String>(8)?,
                    "platformUserId": row.get::<_, Option<String>>(9)?,
                    "homepageUrl": row.get::<_, String>(10)?,
                    "mailbox": parse_json_opt(mailbox_raw),
                    "address": parse_json_opt(address_raw),
                    "observation": parse_json_obj(obs_raw),
                    "walletAvailable": parse_json_opt(avail_raw),
                    "walletPending": parse_json_opt(pend_raw),
                    "bankCount": bank_count,
                    "hasPassword": has_password != 0,
                    "hasEmailOtp": has_email_otp != 0,
                    "hasSmsOtp": has_sms_otp != 0,
                    "windowId": window_id,
                    "bindingRevision": binding_rev,
                    "boundAt": bound_at,
                    "createdAt": row.get::<_, String>(16)?,
                    "updatedAt": row.get::<_, String>(17)?,
                }))
            })
            .map_err(storage_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(storage_error)?;

        let items: Vec<Value> = rows
            .into_iter()
            .filter(|item| {
                if let Some(ref p) = plat_filter
                    && item["platformId"].as_str() != Some(p.as_str())
                {
                    return false;
                }
                if let Some(ref s) = site_filter
                    && item["siteCode"].as_str() != Some(s.as_str())
                {
                    return false;
                }
                if let Some(st) = status_filter
                    && item["status"].as_str() != Some(st)
                {
                    return false;
                }
                if let Some(ref q) = needle {
                    let hay = format!(
                        "{} {} {} {} {}",
                        item["account"].as_str().unwrap_or(""),
                        item["phone"].as_str().unwrap_or(""),
                        item["note"].as_str().unwrap_or(""),
                        item["siteCode"].as_str().unwrap_or(""),
                        item["platformUserId"].as_str().unwrap_or(""),
                    )
                    .to_lowercase();
                    if !hay.contains(q.as_str()) {
                        return false;
                    }
                }
                true
            })
            .collect();

        Ok(json!({ "items": items }))
    }

    pub fn account_get(&self, account_id: &str) -> AgentResult<Value> {
        let id = account_id.trim();
        if id.is_empty() {
            return Err(invalid("Account ID is required"));
        }
        let db = self.open()?;
        let item = db
            .query_row(
                "SELECT a.id, a.connection_id, a.platform_id, a.site_code, a.login_method,
                        a.account, a.password, a.phone, a.email_otp_url, a.sms_otp_url,
                        a.note, a.status, a.platform_user_id, a.homepage_url,
                        a.mailbox_json, a.address_json, a.observation_json,
                        a.wallet_available_json, a.wallet_pending_json,
                        a.created_at, a.updated_at,
                        b.window_id, b.revision, b.bound_at
                 FROM agent_accounts a
                 LEFT JOIN agent_account_bindings b ON b.account_id = a.id
                 WHERE a.id = ?1",
                [id],
                |row| {
                    Ok(json!({
                        "id": row.get::<_, String>(0)?,
                        "connectionId": row.get::<_, String>(1)?,
                        "platformId": row.get::<_, String>(2)?,
                        "siteCode": row.get::<_, String>(3)?,
                        "loginMethod": row.get::<_, String>(4)?,
                        "account": row.get::<_, String>(5)?,
                        "password": row.get::<_, String>(6)?,
                        "phone": row.get::<_, String>(7)?,
                        "emailOtpUrl": row.get::<_, String>(8)?,
                        "smsOtpUrl": row.get::<_, String>(9)?,
                        "note": row.get::<_, String>(10)?,
                        "status": row.get::<_, String>(11)?,
                        "platformUserId": row.get::<_, Option<String>>(12)?,
                        "homepageUrl": row.get::<_, String>(13)?,
                        "mailbox": parse_json_opt(row.get(14)?),
                        "address": parse_json_opt(row.get(15)?),
                        "observation": parse_json_obj(row.get(16)?),
                        "walletAvailable": parse_json_opt(row.get(17)?),
                        "walletPending": parse_json_opt(row.get(18)?),
                        "createdAt": row.get::<_, String>(19)?,
                        "updatedAt": row.get::<_, String>(20)?,
                        "windowId": row.get::<_, Option<String>>(21)?,
                        "bindingRevision": row.get::<_, Option<String>>(22)?,
                        "boundAt": row.get::<_, Option<String>>(23)?,
                    }))
                },
            )
            .optional()
            .map_err(storage_error)?
            .ok_or_else(|| invalid("未找到该账号"))?;

        let mut stmt = db
            .prepare(
                "SELECT bank_id, name, account_number, routing_number, spending_type,
                        hide_name, is_default, observed_at
                 FROM agent_account_bank_accounts
                 WHERE account_id = ?1
                 ORDER BY is_default DESC, bank_id ASC",
            )
            .map_err(storage_error)?;
        let banks: Vec<Value> = stmt
            .query_map([id], |row| {
                let hide: i64 = row.get(5)?;
                let is_default: i64 = row.get(6)?;
                Ok(json!({
                    "id": row.get::<_, String>(0)?,
                    "name": row.get::<_, String>(1)?,
                    "accountNumber": row.get::<_, String>(2)?,
                    "routingNumber": row.get::<_, String>(3)?,
                    "spendingType": row.get::<_, String>(4)?,
                    "hideName": hide != 0,
                    "isDefault": is_default != 0,
                    "observedAt": row.get::<_, String>(7)?,
                }))
            })
            .map_err(storage_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(storage_error)?;

        let mut out = item;
        if let Some(obj) = out.as_object_mut() {
            obj.insert("bankAccounts".into(), Value::Array(banks));
        }
        Ok(out)
    }

    pub fn account_save(&self, connection_id: &str, input: &Value) -> AgentResult<Value> {
        let conn = require_connection_id(connection_id)?;
        let obj = input
            .as_object()
            .ok_or_else(|| invalid("Account payload must be an object"))?;
        let account = clean_text(obj.get("account"), 320);
        if account.is_empty() {
            return Err(invalid("请填写账号"));
        }
        let platform_id = markets::normalize_platform_id(
            obj.get("platformId")
                .and_then(Value::as_str)
                .unwrap_or("vinted"),
        );
        let homepage = safe_http_url(obj.get("homepageUrl"));
        let site_code = resolved_site_code(&platform_id, obj.get("siteCode"), &homepage);
        let login_method = valid_login_method(
            obj.get("loginMethod")
                .and_then(Value::as_str)
                .unwrap_or("email"),
        );
        let password = clean_text(obj.get("password"), 512);
        let phone = clean_text(obj.get("phone"), 64);
        let email_otp_url = safe_http_url(obj.get("emailOtpUrl"));
        let sms_otp_url = safe_http_url(obj.get("smsOtpUrl"));
        let note = clean_text(obj.get("note"), 2000);
        let status = valid_status(
            obj.get("status")
                .and_then(Value::as_str)
                .unwrap_or("unknown"),
        );
        let inferred_uid = if platform_id == "vinted" {
            extract_vinted_user_id(&homepage)
        } else {
            None
        };
        let platform_user_id = opt_text(obj.get("platformUserId"), 64).or(inferred_uid);

        let mut db = self.open()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        let now_iso = super::schema::timestamp(&tx, now_ms())?;

        let existing_id = opt_text(obj.get("id"), 64);
        let id = if let Some(ref eid) = existing_id {
            let current_updated: Option<String> = tx
                .query_row(
                    "SELECT updated_at FROM agent_accounts WHERE id = ?1 AND connection_id = ?2",
                    params![eid, conn],
                    |row| row.get(0),
                )
                .optional()
                .map_err(storage_error)?;
            let Some(current_updated) = current_updated else {
                return Err(invalid("未找到该账号"));
            };
            if let Some(expected) = obj.get("expectedUpdatedAt").and_then(Value::as_str)
                && !expected.trim().is_empty()
                && expected.trim() != current_updated
            {
                return Err(conflict("账号信息已被更新，请刷新后再保存"));
            }
            let params: &[&dyn ToSql] = &[
                &platform_id,
                &site_code,
                &login_method,
                &account,
                &password,
                &phone,
                &email_otp_url,
                &sms_otp_url,
                &note,
                &status,
                &platform_user_id,
                &homepage,
                &now_iso,
                eid,
                &conn,
            ];
            tx.execute(
                "UPDATE agent_accounts
                 SET platform_id=?1, site_code=?2, login_method=?3, account=?4,
                     password=?5, phone=?6, email_otp_url=?7, sms_otp_url=?8,
                     note=?9, status=?10,
                     platform_user_id=COALESCE(?11, platform_user_id),
                     homepage_url=?12, updated_at=?13
                 WHERE id=?14 AND connection_id=?15",
                params,
            )
            .map_err(storage_error)?;
            eid.clone()
        } else {
            let new_id = Uuid::new_v4().to_string();
            let params: &[&dyn ToSql] = &[
                &new_id,
                &conn,
                &platform_id,
                &site_code,
                &login_method,
                &account,
                &password,
                &phone,
                &email_otp_url,
                &sms_otp_url,
                &note,
                &status,
                &platform_user_id,
                &homepage,
                &now_iso,
                &now_iso,
            ];
            tx.execute(
                "INSERT INTO agent_accounts(
                   id, connection_id, platform_id, site_code, login_method, account,
                   password, phone, email_otp_url, sms_otp_url, note, status,
                   platform_user_id, homepage_url, created_at, updated_at
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)",
                params,
            )
            .map_err(storage_error)?;
            new_id
        };

        tx.commit().map_err(storage_error)?;
        self.account_get(&id)
    }

    pub fn account_delete(&self, connection_id: &str, account_id: &str) -> AgentResult<Value> {
        let conn = require_connection_id(connection_id)?;
        let id = account_id.trim();
        let db = self.open()?;
        let affected = db
            .execute(
                "DELETE FROM agent_accounts WHERE id = ?1 AND connection_id = ?2",
                params![id, conn],
            )
            .map_err(storage_error)?;
        Ok(json!({ "deleted": affected > 0 }))
    }

    pub fn account_bind(
        &self,
        connection_id: &str,
        account_id: &str,
        window_id: &str,
    ) -> AgentResult<Value> {
        let conn = require_connection_id(connection_id)?;
        let acct = account_id.trim();
        let win = window_id.trim();
        if acct.is_empty() || win.is_empty() {
            return Err(invalid("Account ID and window ID are required"));
        }
        let mut db = self.open()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        let exists: Option<String> = tx
            .query_row(
                "SELECT id FROM agent_accounts WHERE id = ?1 AND connection_id = ?2",
                params![acct, conn],
                |row| row.get(0),
            )
            .optional()
            .map_err(storage_error)?;
        if exists.is_none() {
            return Err(invalid("未找到目标账号"));
        }
        let now_iso = super::schema::timestamp(&tx, now_ms())?;
        let revision = Uuid::new_v4().to_string();
        tx.execute(
            "INSERT INTO agent_account_bindings(window_id, connection_id, account_id, revision, bound_at)
             VALUES(?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(window_id) DO UPDATE SET
               connection_id=excluded.connection_id,
               account_id=excluded.account_id,
               revision=excluded.revision,
               bound_at=excluded.bound_at",
            params![win, conn, acct, revision, now_iso],
        )
        .map_err(storage_error)?;
        tx.commit().map_err(storage_error)?;
        Ok(json!({ "windowId": win, "accountId": acct, "revision": revision, "boundAt": now_iso }))
    }

    pub fn account_unbind(&self, window_id: &str) -> AgentResult<Value> {
        let win = window_id.trim();
        let db = self.open()?;
        let affected = db
            .execute(
                "DELETE FROM agent_account_bindings WHERE window_id = ?1",
                [win],
            )
            .map_err(storage_error)?;
        Ok(json!({ "unbound": affected > 0 }))
    }

    pub fn account_import_batch(&self, connection_id: &str, rows: &Value) -> AgentResult<Value> {
        let conn = require_connection_id(connection_id)?;
        let list = rows
            .as_array()
            .ok_or_else(|| invalid("Import rows must be an array"))?;
        if list.len() > 500 {
            return Err(invalid("单次最多导入 500 条账号"));
        }
        let mut db = self.open()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        let now_iso = super::schema::timestamp(&tx, now_ms())?;
        let mut inserted: usize = 0;
        let mut updated: usize = 0;
        let mut skipped: usize = 0;

        for raw in list {
            let Some(obj) = raw.as_object() else {
                skipped += 1;
                continue;
            };
            let account = clean_text(obj.get("account"), 320);
            if account.is_empty() {
                skipped += 1;
                continue;
            }
            let platform_id = markets::normalize_platform_id(
                obj.get("platformId")
                    .and_then(Value::as_str)
                    .unwrap_or("vinted"),
            );
            let homepage = safe_http_url(obj.get("homepageUrl"));
            let site_code = resolved_site_code(&platform_id, obj.get("siteCode"), &homepage);
            let login_method = valid_login_method(
                obj.get("loginMethod")
                    .and_then(Value::as_str)
                    .unwrap_or("email"),
            );
            let password = clean_text(obj.get("password"), 512);
            let phone = clean_text(obj.get("phone"), 64);
            let email_otp_url = safe_http_url(obj.get("emailOtpUrl"));
            let sms_otp_url = safe_http_url(obj.get("smsOtpUrl"));
            let note = clean_text(obj.get("note"), 2000);
            let status = valid_status(
                obj.get("status")
                    .and_then(Value::as_str)
                    .unwrap_or("unknown"),
            );
            let uid = if platform_id == "vinted" {
                extract_vinted_user_id(&homepage)
            } else {
                None
            };

            let existing: Option<String> = tx
                .query_row(
                    "SELECT id FROM agent_accounts
                     WHERE connection_id=?1 AND platform_id=?2 AND site_code=?3 AND lower(account)=lower(?4)",
                    params![conn, platform_id, site_code, account],
                    |row| row.get(0),
                )
                .optional()
                .map_err(storage_error)?;
            if let Some(eid) = existing {
                let p: &[&dyn ToSql] = &[
                    &login_method,
                    &password,
                    &phone,
                    &email_otp_url,
                    &sms_otp_url,
                    &note,
                    &status,
                    &uid,
                    &homepage,
                    &now_iso,
                    &eid,
                ];
                tx.execute(
                    "UPDATE agent_accounts
                     SET login_method=?1,
                         password=CASE WHEN ?2 != '' THEN ?2 ELSE password END,
                         phone=CASE WHEN ?3 != '' THEN ?3 ELSE phone END,
                         email_otp_url=CASE WHEN ?4 != '' THEN ?4 ELSE email_otp_url END,
                         sms_otp_url=CASE WHEN ?5 != '' THEN ?5 ELSE sms_otp_url END,
                         note=CASE WHEN ?6 != '' THEN ?6 ELSE note END,
                         status=CASE WHEN ?7 != 'unknown' THEN ?7 ELSE status END,
                         platform_user_id=COALESCE(?8, platform_user_id),
                         homepage_url=CASE WHEN ?9 != '' THEN ?9 ELSE homepage_url END,
                         updated_at=?10
                     WHERE id=?11",
                    p,
                )
                .map_err(storage_error)?;
                updated += 1;
            } else {
                let new_id = Uuid::new_v4().to_string();
                let p: &[&dyn ToSql] = &[
                    &new_id,
                    &conn,
                    &platform_id,
                    &site_code,
                    &login_method,
                    &account,
                    &password,
                    &phone,
                    &email_otp_url,
                    &sms_otp_url,
                    &note,
                    &status,
                    &uid,
                    &homepage,
                    &now_iso,
                    &now_iso,
                ];
                tx.execute(
                    "INSERT INTO agent_accounts(
                       id, connection_id, platform_id, site_code, login_method, account,
                       password, phone, email_otp_url, sms_otp_url, note, status,
                       platform_user_id, homepage_url, created_at, updated_at
                     ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)",
                    p,
                )
                .map_err(storage_error)?;
                inserted += 1;
            }
        }
        tx.commit().map_err(storage_error)?;
        Ok(json!({
            "total": list.len(),
            "inserted": inserted,
            "updated": updated,
            "skipped": skipped,
        }))
    }

    pub fn account_set_mailbox(
        &self,
        account_id: &str,
        mailbox: Option<&Value>,
    ) -> AgentResult<Value> {
        let id = account_id.trim();
        let encoded = mailbox.filter(|v| !v.is_null()).map(|v| v.to_string());
        let mut db = self.open()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        let now_iso = super::schema::timestamp(&tx, now_ms())?;
        let affected = tx
            .execute(
                "UPDATE agent_accounts SET mailbox_json=?1, updated_at=?2 WHERE id=?3",
                params![encoded, now_iso, id],
            )
            .map_err(storage_error)?;
        if affected == 0 {
            return Err(invalid("未找到目标账号"));
        }
        tx.commit().map_err(storage_error)?;
        self.account_get(id)
    }

    pub fn account_set_address(
        &self,
        account_id: &str,
        address: Option<&Value>,
    ) -> AgentResult<Value> {
        let id = account_id.trim();
        let encoded = address.filter(|v| !v.is_null()).map(|v| v.to_string());
        let mut db = self.open()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        let now_iso = super::schema::timestamp(&tx, now_ms())?;
        let affected = tx
            .execute(
                "UPDATE agent_accounts SET address_json=?1, updated_at=?2 WHERE id=?3",
                params![encoded, now_iso, id],
            )
            .map_err(storage_error)?;
        if affected == 0 {
            return Err(invalid("未找到目标账号"));
        }
        tx.commit().map_err(storage_error)?;
        self.account_get(id)
    }

    pub fn account_set_phone(
        &self,
        account_id: &str,
        phone: &str,
        sms_otp_url: Option<&str>,
    ) -> AgentResult<Value> {
        let id = account_id.trim();
        let mut db = self.open()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        let now_iso = super::schema::timestamp(&tx, now_ms())?;
        let clean_phone = phone.trim();
        let clean_otp = sms_otp_url
            .map(str::trim)
            .filter(|s| s.starts_with("https://") || s.starts_with("http://") || s.is_empty());
        let affected = if let Some(otp) = clean_otp {
            tx.execute(
                "UPDATE agent_accounts SET phone=?1, sms_otp_url=?2, updated_at=?3 WHERE id=?4",
                params![clean_phone, otp, now_iso, id],
            )
            .map_err(storage_error)?
        } else {
            tx.execute(
                "UPDATE agent_accounts SET phone=?1, updated_at=?2 WHERE id=?3",
                params![clean_phone, now_iso, id],
            )
            .map_err(storage_error)?
        };
        if affected == 0 {
            return Err(invalid("未找到目标账号"));
        }
        tx.commit().map_err(storage_error)?;
        self.account_get(id)
    }

    pub fn account_bindings(&self, connection_id: &str) -> AgentResult<Value> {
        let conn = require_connection_id(connection_id)?;
        let db = self.open()?;
        let mut stmt = db
            .prepare(
                "SELECT b.window_id, b.account_id, b.revision, b.bound_at,
                        a.platform_id, a.site_code, a.account, a.login_method,
                        a.status, a.note, a.platform_user_id, a.homepage_url
                 FROM agent_account_bindings b
                 LEFT JOIN agent_accounts a ON a.id = b.account_id
                 WHERE b.connection_id = ?1",
            )
            .map_err(storage_error)?;
        let items: Vec<Value> = stmt
            .query_map([conn], |row| {
                let account_id: String = row.get(1)?;
                let platform_id: Option<String> = row.get(4)?;
                let account_obj = if let Some(plat) = platform_id {
                    json!({
                        "id": account_id,
                        "platformId": plat,
                        "siteCode": row.get::<_, String>(5)?,
                        "account": row.get::<_, String>(6)?,
                        "loginMethod": row.get::<_, String>(7)?,
                        "status": row.get::<_, String>(8)?,
                        "note": row.get::<_, String>(9)?,
                        "platformUserId": row.get::<_, Option<String>>(10)?,
                        "homepageUrl": row.get::<_, String>(11)?,
                    })
                } else {
                    Value::Null
                };
                Ok(json!({
                    "windowId": row.get::<_, String>(0)?,
                    "accountId": account_id,
                    "revision": row.get::<_, String>(2)?,
                    "boundAt": row.get::<_, String>(3)?,
                    "account": account_obj,
                }))
            })
            .map_err(storage_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(storage_error)?;
        Ok(json!({ "items": items }))
    }

    /// Credential-free snapshot used directly by AgentService / preflight / schedules.
    pub(super) fn account_snapshot_by_window(&self, window_id: &str) -> AgentResult<Value> {
        let win = window_id.trim();
        let db = self.open()?;
        let row = db
            .query_row(
                "SELECT b.account_id, b.revision, a.platform_id, a.site_code,
                        a.account, a.status, a.platform_user_id, a.homepage_url,
                        a.observation_json
                 FROM agent_account_bindings b
                 JOIN agent_accounts a ON a.id = b.account_id
                 WHERE b.window_id = ?1",
                [win],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, Option<String>>(6)?,
                        row.get::<_, String>(7)?,
                        row.get::<_, String>(8)?,
                    ))
                },
            )
            .optional()
            .map_err(storage_error)?
            .ok_or_else(|| denied("Window has no bound platform account"))?;

        let (
            account_id,
            binding_rev,
            platform_id,
            site_code,
            account,
            status,
            platform_user_id,
            homepage_url,
            obs_raw,
        ) = row;
        let obs = parse_json_obj(obs_raw);
        let origin = markets::infer_site_from_url(&platform_id, &homepage_url)
            .map(|s| s.origin.to_owned())
            .unwrap_or_else(|| markets::site_origin(&platform_id, &site_code));
        let session_state = obs["session"]["state"].as_str().unwrap_or("");
        let session_observed = obs["session"]["observedAt"].as_str();
        let session_window = obs["session"]["windowId"].as_str();
        let session_binding = obs["session"]["bindingRevision"].as_str();
        let session = if session_window == Some(win)
            && session_binding == Some(binding_rev.as_str())
            && let Some(observed_at) = session_observed
        {
            match session_state {
                "authenticated" if platform_user_id.is_some() => json!({
                    "accountId": account_id,
                    "windowId": win,
                    "bindingRevision": binding_rev,
                    "observedAt": observed_at,
                    "source": "official",
                    "status": "authenticated",
                    "reason": "current_user",
                    "platformUserId": platform_user_id,
                }),
                "logged_out" => json!({
                    "accountId": account_id,
                    "windowId": win,
                    "bindingRevision": binding_rev,
                    "observedAt": observed_at,
                    "source": "official",
                    "status": "logged_out",
                    "reason": "current_access_denied",
                    "platformUserId": Value::Null,
                }),
                _ => Value::Null,
            }
        } else {
            Value::Null
        };
        Ok(json!({
            "windowId": win,
            "bindingRevision": binding_rev,
            "account": {
                "accountId": account_id,
                "bindingRevision": binding_rev,
                "platformId": platform_id,
                "siteCode": site_code,
                "platformOrigin": origin,
                "account": account,
                "status": status,
                "homepageUrl": homepage_url,
                "platformUserId": platform_user_id,
            },
            "session": session,
        }))
    }

    /// Direct SQLite observation writer replacing the cross-plugin `vinted.accounts.observations.record` RPC.
    pub(super) fn record_observation_local(
        &self,
        job: &Job,
        payload: &Value,
    ) -> AgentResult<Value> {
        let account_id = job.snapshot.account_id()?;
        let window_id = job.snapshot.window_id.as_str();
        let binding_rev = job.snapshot.account["bindingRevision"]
            .as_str()
            .unwrap_or("");
        let observed_at = opt_text(payload.get("observedAt"), 64);

        let mut db = self.open()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        let current = tx
            .query_row(
                "SELECT status, platform_user_id, homepage_url, observation_json,
                        wallet_available_json, wallet_pending_json, platform_id, site_code
                 FROM agent_accounts WHERE id = ?1",
                [account_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, Option<String>>(4)?,
                        row.get::<_, Option<String>>(5)?,
                        row.get::<_, String>(6)?,
                        row.get::<_, String>(7)?,
                    ))
                },
            )
            .optional()
            .map_err(storage_error)?
            .ok_or_else(|| denied("Bound account no longer exists"))?;

        let (
            mut status,
            mut uid,
            mut homepage,
            obs_raw,
            mut wallet_avail,
            mut wallet_pend,
            platform_id,
            mut site_code,
        ) = current;
        let mut obs = parse_json_obj(obs_raw);
        let now_iso = super::schema::timestamp(&tx, now_ms())?;
        let ts = observed_at.unwrap_or_else(|| now_iso.clone());

        if let Some(cur) = payload.get("current").and_then(Value::as_object) {
            let state = cur.get("status").and_then(Value::as_str).unwrap_or("");
            if state == "authenticated" {
                if let Some(observed_uid) = opt_text(cur.get("platformUserId"), 64) {
                    uid = Some(observed_uid);
                }
                let profile_url = safe_http_url(cur.get("profileUrl"));
                if !profile_url.is_empty() {
                    if let Some(inferred) = markets::infer_site_from_url(&platform_id, &profile_url)
                    {
                        site_code = inferred.code.to_owned();
                    }
                    homepage = profile_url;
                }
                if cur.get("isAccountBanned").and_then(Value::as_bool) == Some(true) {
                    status = "blocked".to_owned();
                } else if status == "unknown" || status == "pending" {
                    status = "active".to_owned();
                }
                obs["session"] = json!({
                    "state": "authenticated",
                    "reason": "current_user",
                    "windowId": window_id,
                    "bindingRevision": binding_rev,
                    "observedAt": ts,
                });
            } else if state == "logged_out" {
                obs["session"] = json!({
                    "state": "logged_out",
                    "reason": "current_access_denied",
                    "windowId": window_id,
                    "bindingRevision": binding_rev,
                    "observedAt": ts,
                });
            }
        }

        if let Some(wallet) = payload.get("wallet").and_then(Value::as_object) {
            if let Some(avail) = wallet.get("available") {
                wallet_avail = if avail.is_object() {
                    Some(avail.to_string())
                } else {
                    None
                };
            }
            if let Some(pend) = wallet.get("pending") {
                wallet_pend = if pend.is_object() {
                    Some(pend.to_string())
                } else {
                    None
                };
            }
            obs["wallet"] = json!({ "observedAt": ts });
        }

        if let Some(analysis) = payload.get("analysis").and_then(Value::as_object) {
            obs["analysis"] = json!({
                "summary": clean_text(analysis.get("summary"), 320),
                "tags": analysis.get("tags").cloned().unwrap_or_else(|| json!([])),
                "rating": analysis.get("rating").cloned().unwrap_or(Value::Null),
                "observedAt": ts,
            });
        }

        if let Some(banks) = payload
            .get("bankAccounts")
            .and_then(|v| v.get("records"))
            .and_then(Value::as_array)
        {
            tx.execute(
                "DELETE FROM agent_account_bank_accounts WHERE account_id = ?1",
                [account_id],
            )
            .map_err(storage_error)?;
            for entry in banks.iter().take(20) {
                let Some(b) = entry.as_object() else {
                    continue;
                };
                let Some(bank_id) = opt_text(b.get("id"), 64) else {
                    continue;
                };
                let hide: i64 = if b.get("hide_name").and_then(Value::as_bool) == Some(true) {
                    1
                } else {
                    0
                };
                let is_default: i64 = if b.get("is_default").and_then(Value::as_bool) == Some(true)
                {
                    1
                } else {
                    0
                };
                tx.execute(
                    "INSERT INTO agent_account_bank_accounts(
                       account_id, bank_id, name, account_number, routing_number,
                       spending_type, hide_name, is_default, observed_at
                     ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                    params![
                        account_id,
                        bank_id,
                        clean_text(b.get("name"), 160),
                        clean_text(b.get("account_number"), 64),
                        clean_text(b.get("routing_number"), 32),
                        clean_text(b.get("spending_type"), 64),
                        hide,
                        is_default,
                        ts,
                    ],
                )
                .map_err(storage_error)?;
            }
            obs["bankAccounts"] = json!({ "count": banks.len(), "observedAt": ts });
        }

        let obs_encoded = obs.to_string();
        tx.execute(
            "UPDATE agent_accounts
             SET status=?1, platform_user_id=?2, homepage_url=?3, site_code=?4,
                 observation_json=?5, wallet_available_json=?6, wallet_pending_json=?7,
                 updated_at=?8
             WHERE id=?9",
            params![
                status,
                uid,
                homepage,
                site_code,
                obs_encoded,
                wallet_avail,
                wallet_pend,
                now_iso,
                account_id,
            ],
        )
        .map_err(storage_error)?;
        tx.commit().map_err(storage_error)?;

        Ok(json!({
            "operationId": payload.get("operationId").cloned().unwrap_or(Value::Null),
            "accountId": account_id,
            "applied": true,
            "storageDurable": true,
        }))
    }

    pub fn account_delete_batch(
        &self,
        connection_id: &str,
        account_ids: &[String],
    ) -> AgentResult<Value> {
        let conn = require_connection_id(connection_id)?;
        if account_ids.is_empty() || account_ids.len() > 500 {
            return Err(invalid("单次最多删除 500 个账号"));
        }
        let mut db = self.open()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        let mut deleted: usize = 0;
        for raw_id in account_ids {
            let id = raw_id.trim();
            if id.is_empty() {
                continue;
            }
            deleted += tx
                .execute(
                    "DELETE FROM agent_accounts WHERE id = ?1 AND connection_id = ?2",
                    params![id, conn],
                )
                .map_err(storage_error)?;
        }
        tx.commit().map_err(storage_error)?;
        Ok(json!({ "deleted": deleted }))
    }

    pub fn account_bind_batch(&self, connection_id: &str, pairs: &Value) -> AgentResult<Value> {
        let conn = require_connection_id(connection_id)?;
        let list = pairs
            .as_array()
            .filter(|a| !a.is_empty() && a.len() <= 500)
            .ok_or_else(|| invalid("请提供 1–500 条绑定关系"))?;
        let mut db = self.open()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        let now_iso = super::schema::timestamp(&tx, now_ms())?;
        let mut bound: usize = 0;
        let mut skipped: usize = 0;
        for entry in list {
            let Some(obj) = entry.as_object() else {
                skipped += 1;
                continue;
            };
            let acct = clean_text(obj.get("accountId"), 64);
            let win = clean_text(obj.get("windowId"), 128);
            if acct.is_empty() || win.is_empty() {
                skipped += 1;
                continue;
            }
            let exists: Option<String> = tx
                .query_row(
                    "SELECT id FROM agent_accounts WHERE id = ?1 AND connection_id = ?2",
                    params![acct, conn],
                    |row| row.get(0),
                )
                .optional()
                .map_err(storage_error)?;
            if exists.is_none() {
                skipped += 1;
                continue;
            }
            let revision = Uuid::new_v4().to_string();
            tx.execute(
                "INSERT INTO agent_account_bindings(window_id, connection_id, account_id, revision, bound_at)
                 VALUES(?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(window_id) DO UPDATE SET
                   connection_id=excluded.connection_id,
                   account_id=excluded.account_id,
                   revision=excluded.revision,
                   bound_at=excluded.bound_at",
                params![win, conn, acct, revision, now_iso],
            )
            .map_err(storage_error)?;
            bound += 1;
        }
        tx.commit().map_err(storage_error)?;
        Ok(json!({ "bound": bound, "skipped": skipped }))
    }

    pub fn account_fetch_otp(&self, raw_url: &str) -> AgentResult<Value> {
        let trimmed = raw_url.trim();
        let parsed = url::Url::parse(trimmed).map_err(|_| invalid("接码地址格式无效"))?;
        if !matches!(parsed.scheme(), "http" | "https") {
            return Err(invalid("仅支持 http/https 接码地址"));
        }
        let client = reqwest::blocking::Client::builder()
            .timeout(std::time::Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| invalid("无法初始化请求客户端"))?;
        let resp = client
            .get(parsed)
            .header("accept", "text/plain, application/json, */*")
            .send()
            .map_err(|_| invalid("接码地址请求失败，请检查网络或地址是否有效"))?;
        let status = resp.status().as_u16();
        if !resp.status().is_success() {
            return Err(invalid(&format!("接码地址返回异常状态（HTTP {status}）")));
        }
        let bytes = resp.bytes().map_err(|_| invalid("接码内容读取失败"))?;
        let truncated = bytes.len() > 128 * 1024;
        let slice = if truncated {
            &bytes[..128 * 1024]
        } else {
            &bytes[..]
        };
        let body = String::from_utf8_lossy(slice).trim().to_owned();
        let code = extract_otp_code(&body);
        let db = self.open()?;
        let fetched_at = super::schema::timestamp(&db, now_ms())?;
        Ok(json!({
            "code": code,
            "body": body.chars().take(1000).collect::<String>(),
            "truncated": truncated,
            "fetchedAt": fetched_at,
        }))
    }

    pub fn order_watch_get(&self, connection_id: &str) -> AgentResult<Value> {
        let conn = require_connection_id(connection_id)?;
        let db = self.open()?;
        let settings = db
            .query_row(
                "SELECT interval_minutes, bark_enabled, bark_base_url, bark_device_key, updated_at
                 FROM agent_order_watch_settings WHERE connection_id = ?1",
                [conn],
                |row| {
                    let enabled: i64 = row.get(1)?;
                    Ok(json!({
                        "intervalMinutes": row.get::<_, i64>(0)?,
                        "bark": {
                            "enabled": enabled != 0,
                            "baseUrl": row.get::<_, String>(2)?,
                            "deviceKey": row.get::<_, String>(3)?,
                        },
                        "updatedAt": row.get::<_, String>(4)?,
                    }))
                },
            )
            .optional()
            .map_err(storage_error)?
            .unwrap_or_else(|| {
                json!({
                    "intervalMinutes": 30,
                    "bark": {
                        "enabled": false,
                        "baseUrl": "https://api.day.app",
                        "deviceKey": "",
                    },
                    "updatedAt": Value::Null,
                })
            });

        let mut stmt = db
            .prepare(
                "SELECT a.id, a.platform_id, a.site_code, a.account, a.status,
                        COALESCE(w.enabled, 0), w.last_checked_at, COALESCE(w.last_error, ''),
                        COALESCE(w.detected_orders, 0),
                        (SELECT p.pending_orders FROM agent_store_profiles p
                          WHERE p.connection_id = a.connection_id
                            AND p.platform_id = a.platform_id
                            AND p.account_id = a.id
                          LIMIT 1)
                 FROM agent_accounts a
                 LEFT JOIN agent_account_order_watch w ON w.account_id = a.id
                 WHERE a.connection_id = ?1
                 ORDER BY a.updated_at DESC",
            )
            .map_err(storage_error)?;
        let accounts: Vec<Value> = stmt
            .query_map([conn], |row| {
                let enabled: i64 = row.get(5)?;
                Ok(json!({
                    "accountId": row.get::<_, String>(0)?,
                    "platformId": row.get::<_, String>(1)?,
                    "siteCode": row.get::<_, String>(2)?,
                    "account": row.get::<_, String>(3)?,
                    "status": row.get::<_, String>(4)?,
                    "enabled": enabled != 0,
                    "lastCheckedAt": row.get::<_, Option<String>>(6)?,
                    "lastError": row.get::<_, String>(7)?,
                    "detectedOrders": row.get::<_, i64>(8)?,
                    "pendingOrders": row.get::<_, Option<i64>>(9)?,
                }))
            })
            .map_err(storage_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(storage_error)?;

        Ok(json!({
            "settings": settings,
            "accounts": accounts,
        }))
    }

    pub fn order_watch_save(&self, connection_id: &str, input: &Value) -> AgentResult<Value> {
        let conn = require_connection_id(connection_id)?;
        let obj = input.as_object().ok_or_else(|| invalid("设置格式无效"))?;
        let interval = obj
            .get("intervalMinutes")
            .and_then(Value::as_i64)
            .unwrap_or(30)
            .clamp(5, 1440);
        let bark = obj.get("bark").and_then(Value::as_object);
        let bark_enabled = bark
            .and_then(|b| b.get("enabled"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let base_url_raw = bark
            .and_then(|b| b.get("baseUrl"))
            .and_then(Value::as_str)
            .unwrap_or("https://api.day.app")
            .trim()
            .trim_end_matches('/')
            .to_owned();
        if bark_enabled || !base_url_raw.is_empty() {
            let parsed =
                url::Url::parse(&base_url_raw).map_err(|_| invalid("Bark 服务地址无效"))?;
            if !matches!(parsed.scheme(), "https" | "http") {
                return Err(invalid("Bark 服务地址必须为 http/https"));
            }
        }
        let device_key = bark
            .and_then(|b| b.get("deviceKey"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_owned();
        if bark_enabled && device_key.is_empty() {
            return Err(invalid("启用 Bark 推送前请填写设备 Key"));
        }
        let enabled_flag: i64 = if bark_enabled { 1 } else { 0 };
        let mut db = self.open()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        let now_iso = super::schema::timestamp(&tx, now_ms())?;
        tx.execute(
            "INSERT INTO agent_order_watch_settings(
               connection_id, interval_minutes, bark_enabled, bark_base_url, bark_device_key, updated_at
             ) VALUES(?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(connection_id) DO UPDATE SET
               interval_minutes=excluded.interval_minutes,
               bark_enabled=excluded.bark_enabled,
               bark_base_url=excluded.bark_base_url,
               bark_device_key=excluded.bark_device_key,
               updated_at=excluded.updated_at",
            params![conn, interval, enabled_flag, base_url_raw, device_key, now_iso],
        )
        .map_err(storage_error)?;
        tx.commit().map_err(storage_error)?;
        self.order_watch_get(conn)
    }

    pub fn order_watch_set_enabled(
        &self,
        connection_id: &str,
        account_id: &str,
        enabled: bool,
    ) -> AgentResult<Value> {
        let conn = require_connection_id(connection_id)?;
        let acct = account_id.trim();
        let db = self.open()?;
        let exists: Option<String> = db
            .query_row(
                "SELECT id FROM agent_accounts WHERE id = ?1 AND connection_id = ?2",
                params![acct, conn],
                |row| row.get(0),
            )
            .optional()
            .map_err(storage_error)?;
        if exists.is_none() {
            return Err(invalid("未找到目标账号"));
        }
        let flag: i64 = if enabled { 1 } else { 0 };
        db.execute(
            "INSERT INTO agent_account_order_watch(account_id, enabled)
             VALUES(?1, ?2)
             ON CONFLICT(account_id) DO UPDATE SET enabled=excluded.enabled",
            params![acct, flag],
        )
        .map_err(storage_error)?;
        Ok(json!({ "accountId": acct, "enabled": enabled }))
    }

    pub fn order_watch_bark_test(&self, connection_id: &str) -> AgentResult<Value> {
        let conn = require_connection_id(connection_id)?;
        let db = self.open()?;
        let row: Option<(String, String)> = db
            .query_row(
                "SELECT bark_base_url, bark_device_key FROM agent_order_watch_settings WHERE connection_id = ?1",
                [conn],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(storage_error)?;
        let Some((base_url, device_key)) = row else {
            return Err(invalid("请先保存 Bark 服务地址和设备 Key"));
        };
        if base_url.trim().is_empty() || device_key.trim().is_empty() {
            return Err(invalid("请先保存有效的 Bark 服务地址和设备 Key"));
        }
        let push_url = format!("{}/push", base_url.trim().trim_end_matches('/'));
        let payload = json!({
            "device_key": device_key.trim(),
            "title": "Ecom Agent 测试通知",
            "body": "Bark 推送连接正常。",
            "group": "Ecom Agent 订单监控",
        });
        let client = reqwest::blocking::Client::builder()
            .timeout(std::time::Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| invalid("无法初始化请求客户端"))?;
        let resp = client
            .post(&push_url)
            .header("content-type", "application/json")
            .header("accept", "application/json")
            .body(payload.to_string())
            .send()
            .map_err(|_| invalid("Bark 推送请求失败，请检查服务地址和网络"))?;
        if !resp.status().is_success() {
            return Err(invalid("Bark 拒绝了本次推送请求"));
        }
        let bytes = resp.bytes().map_err(|_| invalid("Bark 响应读取失败"))?;
        if bytes.len() > 16 * 1024 {
            return Err(invalid("Bark 响应异常"));
        }
        if let Ok(parsed) = serde_json::from_slice::<Value>(&bytes)
            && let Some(code) = parsed.get("code").and_then(Value::as_i64)
            && code != 200
        {
            return Err(invalid("Bark 返回了非成功状态码"));
        }
        Ok(json!({ "ok": true }))
    }
}

fn extract_otp_code(text: &str) -> Option<String> {
    let chars: Vec<char> = text.chars().collect();
    let mut best_six: Option<String> = None;
    let mut best_other: Option<String> = None;
    let mut i = 0;
    while i < chars.len() {
        if chars[i].is_ascii_digit() {
            let start = i;
            while i < chars.len() && chars[i].is_ascii_digit() {
                i += 1;
            }
            let len = i - start;
            if len == 6 && best_six.is_none() {
                best_six = Some(chars[start..i].iter().collect());
            } else if (4..=8).contains(&len) && best_other.is_none() {
                best_other = Some(chars[start..i].iter().collect());
            }
        } else {
            i += 1;
        }
    }
    best_six.or(best_other)
}
