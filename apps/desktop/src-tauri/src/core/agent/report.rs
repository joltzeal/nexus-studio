use std::collections::BTreeMap;

use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, Value, json};

use super::dto::text;
use super::gateway::{fields, validate_timestamp};
use super::store::read_job;
use super::{AgentResult, canonical, invalid, storage_error};

pub(super) fn initialize(db: &Connection) -> AgentResult<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS agent_job_receipts(
           job_id TEXT PRIMARY KEY REFERENCES agent_jobs(id),
           receipt_json TEXT NOT NULL,
           updated_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')));",
    )
    .map_err(storage_error)
}

fn valid_amount(value: &str) -> bool {
    let unsigned = value.strip_prefix('-').unwrap_or(value);
    let (whole, fraction) = unsigned
        .split_once('.')
        .map_or((unsigned, None), |(a, b)| (a, Some(b)));
    value.len() <= 18
        && !whole.is_empty()
        && whole.len() <= 12
        && whole.bytes().all(|b| b.is_ascii_digit())
        && (whole == "0" || !whole.starts_with('0'))
        && fraction
            .is_none_or(|v| !v.is_empty() && v.len() <= 4 && v.bytes().all(|b| b.is_ascii_digit()))
}

fn validate_money(value: &Value) -> AgentResult<()> {
    if value.is_null() {
        return Ok(());
    }
    fields(value, &["amount", "currency"])?;
    let amount = value["amount"]
        .as_str()
        .ok_or_else(|| invalid("Receipt money amount must be a decimal string"))?;
    let currency = value["currency"]
        .as_str()
        .ok_or_else(|| invalid("Receipt money currency must be a 3-letter code"))?;
    if !valid_amount(amount)
        || currency.len() != 3
        || !currency.bytes().all(|b| b.is_ascii_uppercase())
    {
        return Err(invalid("Invalid receipt money value"));
    }
    Ok(())
}

/// Strict PII-free validation for `StepOutput.receipt` (no bank names, masked
/// account numbers, or routing numbers are ever accepted).
pub(super) fn validate_receipt(value: &Value) -> AgentResult<()> {
    fields(
        value,
        &[
            "accountStatus",
            "isAccountBanned",
            "platformUserId",
            "username",
            "executionMode",
            "wallet",
            "bankAccounts",
            "messages",
            "wardrobe",
            "warmup",
            "syncedToVintedAccounts",
            "observedAt",
        ],
    )?;
    if !matches!(
        value["accountStatus"].as_str(),
        Some("active" | "blocked" | "logged_out" | "unknown")
    ) {
        return Err(invalid("Invalid receipt accountStatus"));
    }
    if let Some(banned) = value.get("isAccountBanned")
        && !banned.is_boolean()
    {
        return Err(invalid("Invalid receipt isAccountBanned"));
    }
    if let Some(uid) = value.get("platformUserId").filter(|v| !v.is_null()) {
        let uid = uid
            .as_str()
            .ok_or_else(|| invalid("Invalid receipt platformUserId"))?;
        if uid.is_empty()
            || uid.len() > 32
            || uid.starts_with('0')
            || !uid.bytes().all(|b| b.is_ascii_digit())
        {
            return Err(invalid("Invalid receipt platformUserId"));
        }
    }
    if let Some(username) = value.get("username").filter(|v| !v.is_null()) {
        text(
            username
                .as_str()
                .ok_or_else(|| invalid("Invalid receipt username"))?,
            0,
            200,
        )?;
    }
    if let Some(mode) = value.get("executionMode")
        && !matches!(
            mode.as_str(),
            Some("api_only" | "api_only_blocked" | "warmup_and_api")
        )
    {
        return Err(invalid("Invalid receipt executionMode"));
    }
    if let Some(wallet) = value.get("wallet") {
        fields(wallet, &["status", "available", "pending"])?;
        if !matches!(
            wallet["status"].as_str(),
            Some("observed" | "not_activated" | "unavailable" | "skipped")
        ) {
            return Err(invalid("Invalid receipt wallet status"));
        }
        if let Some(avail) = wallet.get("available") {
            validate_money(avail)?;
        }
        if let Some(pend) = wallet.get("pending") {
            validate_money(pend)?;
        }
    }
    if let Some(banks) = value.get("bankAccounts") {
        fields(banks, &["status", "count", "hasDefault"])?;
        if !matches!(
            banks["status"].as_str(),
            Some("observed" | "unavailable" | "skipped")
        ) {
            return Err(invalid("Invalid receipt bankAccounts status"));
        }
        if let Some(count) = banks.get("count").filter(|v| !v.is_null())
            && count.as_u64().is_none_or(|n| n > 20)
        {
            return Err(invalid("Invalid receipt bankAccounts count"));
        }
        if let Some(def) = banks.get("hasDefault").filter(|v| !v.is_null())
            && !def.is_boolean()
        {
            return Err(invalid("Invalid receipt bankAccounts hasDefault"));
        }
    }
    if let Some(msgs) = value.get("messages") {
        fields(
            msgs,
            &[
                "status",
                "unreadMessages",
                "unreadNotifications",
                "conversationCount",
            ],
        )?;
        if !matches!(
            msgs["status"].as_str(),
            Some("observed" | "unavailable" | "skipped")
        ) {
            return Err(invalid("Invalid receipt messages status"));
        }
        for (key, limit) in [
            ("unreadMessages", 1_000_000u64),
            ("unreadNotifications", 1_000_000u64),
            ("conversationCount", 10_000u64),
        ] {
            if let Some(val) = msgs.get(key).filter(|v| !v.is_null())
                && val.as_u64().is_none_or(|n| n > limit)
            {
                return Err(invalid("Invalid receipt messages counter"));
            }
        }
    }
    if let Some(wardrobe) = value.get("wardrobe") {
        fields(wardrobe, &["status", "totalEntries"])?;
        if !matches!(
            wardrobe["status"].as_str(),
            Some("observed" | "unavailable" | "skipped")
        ) {
            return Err(invalid("Invalid receipt wardrobe status"));
        }
        if let Some(total) = wardrobe.get("totalEntries").filter(|v| !v.is_null())
            && total.as_u64().is_none_or(|n| n > 1_000_000)
        {
            return Err(invalid("Invalid receipt wardrobe totalEntries"));
        }
    }
    if let Some(warmup) = value.get("warmup") {
        fields(
            warmup,
            &[
                "visitedItems",
                "searches",
                "favorites",
                "noImageMode",
                "durationMs",
            ],
        )?;
        for (key, limit) in [
            ("visitedItems", 100u64),
            ("searches", 50u64),
            ("favorites", 10u64),
            ("durationMs", 3_600_000u64),
        ] {
            if let Some(val) = warmup.get(key)
                && val.as_u64().is_none_or(|n| n > limit)
            {
                return Err(invalid("Invalid receipt warmup counter"));
            }
        }
        if let Some(mode) = warmup.get("noImageMode")
            && !matches!(mode.as_str(), Some("off" | "cdn_only" | "all_images"))
        {
            return Err(invalid("Invalid receipt warmup noImageMode"));
        }
    }
    if let Some(synced) = value.get("syncedToVintedAccounts") {
        fields(synced, &["identity", "wallet", "bankAccounts"])?;
        for key in ["identity", "wallet", "bankAccounts"] {
            if let Some(flag) = synced.get(key)
                && !flag.is_boolean()
            {
                return Err(invalid("Invalid receipt syncedToVintedAccounts flag"));
            }
        }
    }
    if let Some(at) = value.get("observedAt") {
        validate_timestamp(
            at.as_str()
                .ok_or_else(|| invalid("Invalid receipt observedAt"))?,
        )?;
    }
    if canonical(value).len() > 16 * 1024 {
        return Err(invalid("Receipt exceeds bounded byte budget"));
    }
    Ok(())
}

pub(super) fn merge_and_save_receipt(
    db: &Connection,
    job_id: &str,
    incoming: &Value,
) -> AgentResult<()> {
    validate_receipt(incoming)?;
    let existing: Option<String> = db
        .query_row(
            "SELECT receipt_json FROM agent_job_receipts WHERE job_id=?1",
            [job_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(storage_error)?;
    let mut merged: Map<String, Value> = match existing {
        Some(raw) => serde_json::from_str::<Value>(&raw)
            .ok()
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default(),
        None => Map::new(),
    };
    if let Some(inc) = incoming.as_object() {
        for (key, value) in inc {
            if key == "syncedToVintedAccounts" {
                let mut prev = merged
                    .get("syncedToVintedAccounts")
                    .and_then(Value::as_object)
                    .cloned()
                    .unwrap_or_default();
                for flag in ["identity", "wallet", "bankAccounts"] {
                    let prev_val = prev.get(flag).and_then(Value::as_bool).unwrap_or(false);
                    let next_val = value.get(flag).and_then(Value::as_bool).unwrap_or(false);
                    prev.insert(flag.to_owned(), json!(prev_val || next_val));
                }
                merged.insert(key.clone(), Value::Object(prev));
            } else {
                merged.insert(key.clone(), value.clone());
            }
        }
    }
    let merged_value = Value::Object(merged);
    db.execute(
        "INSERT INTO agent_job_receipts(job_id,receipt_json,updated_at)
         VALUES(?1,?2,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         ON CONFLICT(job_id) DO UPDATE SET receipt_json=excluded.receipt_json,
         updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')",
        params![job_id, canonical(&merged_value)],
    )
    .map_err(storage_error)?;
    Ok(())
}

pub(super) fn read_job_receipt(db: &Connection, job_id: &str) -> AgentResult<Option<Value>> {
    let raw: Option<String> = db
        .query_row(
            "SELECT receipt_json FROM agent_job_receipts WHERE job_id=?1",
            [job_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(storage_error)?;
    raw.map(|s| serde_json::from_str(&s).map_err(storage_error))
        .transpose()
}

/// Parses a validated decimal money string (`-?whole(.frac{1,4})?`) into exact
/// fixed-point units scaled by `10_000` (4 decimal places) to avoid float drift.
fn parse_scaled_amount(raw: &str) -> Option<i128> {
    if !valid_amount(raw) {
        return None;
    }
    let (negative, unsigned) = match raw.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, raw),
    };
    let (whole_str, frac_str) = unsigned
        .split_once('.')
        .map_or((unsigned, ""), |(w, f)| (w, f));
    let whole: i128 = whole_str.parse().ok()?;
    let mut frac: i128 = 0;
    for (idx, b) in frac_str.bytes().enumerate() {
        let digit = i128::from(b - b'0');
        let mult = match idx {
            0 => 1_000,
            1 => 100,
            2 => 10,
            3 => 1,
            _ => return None,
        };
        frac += digit * mult;
    }
    let scaled = whole.checked_mul(10_000)?.checked_add(frac)?;
    Some(if negative { -scaled } else { scaled })
}

fn format_scaled_amount(scaled: i128) -> String {
    let negative = scaled < 0;
    let abs = scaled.unsigned_abs();
    let whole = abs / 10_000;
    let frac = abs % 10_000;
    let mut frac_str = format!("{frac:04}");
    while frac_str.len() > 2 && frac_str.ends_with('0') {
        frac_str.pop();
    }
    if negative {
        format!("-{whole}.{frac_str}")
    } else {
        format!("{whole}.{frac_str}")
    }
}

#[derive(Default)]
struct CurrencyAccumulator {
    available_scaled: i128,
    pending_scaled: i128,
    available_accounts: u64,
    pending_accounts: u64,
}

pub(super) fn batch_report(db: &Connection, batch_id: &str) -> AgentResult<Value> {
    let mut stmt = db
        .prepare(
            "SELECT j.id,r.receipt_json
             FROM agent_jobs j LEFT JOIN agent_job_receipts r ON r.job_id=j.id
             WHERE j.batch_id=?1 ORDER BY j.created_at,j.id",
        )
        .map_err(storage_error)?;
    let rows = stmt
        .query_map([batch_id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
        })
        .map_err(storage_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(storage_error)?;
    drop(stmt);

    let mut total_windows: u64 = 0;
    let mut completed_windows: u64 = 0;
    let mut blocked_windows: u64 = 0;
    let mut login_required_windows: u64 = 0;
    let mut attention_windows: u64 = 0;
    let mut running_windows: u64 = 0;
    let mut queued_windows: u64 = 0;
    let mut unread_messages_total: u64 = 0;
    let mut synced_count: u64 = 0;

    let mut blocked_accounts: Vec<Value> = Vec::new();
    let mut balances: Vec<Value> = Vec::new();
    let mut currencies: BTreeMap<String, CurrencyAccumulator> = BTreeMap::new();

    for (job_id, receipt_raw) in rows {
        let job = read_job(db, &job_id)?;
        total_windows += 1;
        match job.state.as_str() {
            "completed" | "skipped" => completed_windows += 1,
            "blocked" => {
                blocked_windows += 1;
                attention_windows += 1;
            }
            "login_required" => {
                login_required_windows += 1;
                attention_windows += 1;
            }
            "review_required" | "result_unknown" | "sync_pending" | "failed" => {
                attention_windows += 1;
            }
            "running" => running_windows += 1,
            "queued" => queued_windows += 1,
            _ => {}
        }

        let receipt: Option<Value> = receipt_raw.and_then(|s| serde_json::from_str(&s).ok());
        let account_status = receipt
            .as_ref()
            .and_then(|r| r["accountStatus"].as_str())
            .unwrap_or(match job.state.as_str() {
                "blocked" => "blocked",
                "login_required" => "logged_out",
                "completed" => "active",
                _ => "unknown",
            });
        let wallet_status = receipt
            .as_ref()
            .and_then(|r| r["wallet"]["status"].as_str())
            .unwrap_or("skipped");
        let available = receipt
            .as_ref()
            .and_then(|r| r.get("wallet"))
            .and_then(|w| w.get("available"))
            .filter(|v| !v.is_null())
            .cloned()
            .unwrap_or(Value::Null);
        let pending = receipt
            .as_ref()
            .and_then(|r| r.get("wallet"))
            .and_then(|w| w.get("pending"))
            .filter(|v| !v.is_null())
            .cloned()
            .unwrap_or(Value::Null);
        let bank_count = receipt
            .as_ref()
            .and_then(|r| r["bankAccounts"]["count"].as_u64());
        let unread_messages = receipt
            .as_ref()
            .and_then(|r| r["messages"]["unreadMessages"].as_u64());
        if let Some(unread) = unread_messages {
            unread_messages_total = unread_messages_total.saturating_add(unread);
        }
        let synced = receipt
            .as_ref()
            .and_then(|r| r.get("syncedToVintedAccounts"))
            .is_some_and(|s| {
                s["identity"] == true || s["wallet"] == true || s["bankAccounts"] == true
            });
        if synced {
            synced_count += 1;
        }

        if let (Some(amount), Some(currency)) =
            (available["amount"].as_str(), available["currency"].as_str())
            && let Some(scaled) = parse_scaled_amount(amount)
        {
            let acc = currencies.entry(currency.to_owned()).or_default();
            acc.available_scaled = acc.available_scaled.saturating_add(scaled);
            acc.available_accounts += 1;
        }
        if let (Some(amount), Some(currency)) =
            (pending["amount"].as_str(), pending["currency"].as_str())
            && let Some(scaled) = parse_scaled_amount(amount)
        {
            let acc = currencies.entry(currency.to_owned()).or_default();
            acc.pending_scaled = acc.pending_scaled.saturating_add(scaled);
            acc.pending_accounts += 1;
        }

        let account_id = job.snapshot.account_id()?.to_owned();
        let account_name = job.snapshot.account["account"]
            .as_str()
            .unwrap_or("")
            .to_owned();
        let row = json!({
            "jobId": job.id,
            "windowId": job.snapshot.window_id,
            "windowName": job.snapshot.window_name,
            "accountId": account_id,
            "account": account_name,
            "accountStatus": account_status,
            "walletStatus": wallet_status,
            "available": available,
            "pending": pending,
            "bankAccountCount": bank_count,
            "unreadMessages": unread_messages,
            "synced": synced,
        });
        if job.state == "blocked" || account_status == "blocked" {
            blocked_accounts.push(row.clone());
        }
        balances.push(row);
    }

    let currency_totals: Vec<Value> = currencies
        .into_iter()
        .map(|(currency, acc)| {
            json!({
                "currency": currency,
                "availableTotal": format_scaled_amount(acc.available_scaled),
                "pendingTotal": format_scaled_amount(acc.pending_scaled),
                "availableAccounts": acc.available_accounts,
                "pendingAccounts": acc.pending_accounts,
            })
        })
        .collect();

    Ok(json!({
        "totalWindows": total_windows,
        "completedWindows": completed_windows,
        "blockedWindows": blocked_windows,
        "loginRequiredWindows": login_required_windows,
        "attentionWindows": attention_windows,
        "runningWindows": running_windows,
        "queuedWindows": queued_windows,
        "blockedAccounts": blocked_accounts,
        "balances": balances,
        "currencyTotals": currency_totals,
        "unreadMessagesTotal": unread_messages_total,
        "syncedCount": synced_count,
    }))
}

pub(super) fn format_notification_summary(
    preset: &str,
    kind: &str,
    batch: &Value,
    report: &Value,
) -> (String, String) {
    let label = match preset {
        "warmup" => "预热任务",
        "inspect_accounts" => "账号检查任务",
        _ => "销售任务",
    };
    let title = if kind == "attention" {
        format!("{label}需要处理")
    } else {
        format!("{label}已结束")
    };

    let total = report["totalWindows"]
        .as_u64()
        .unwrap_or_else(|| batch["total"].as_u64().unwrap_or(0));
    let completed = report["completedWindows"]
        .as_u64()
        .unwrap_or_else(|| batch["completed"].as_u64().unwrap_or(0));
    let blocked = report["blockedWindows"].as_u64().unwrap_or(0);
    let logged_out = report["loginRequiredWindows"].as_u64().unwrap_or(0);
    let attention = report["attentionWindows"]
        .as_u64()
        .unwrap_or_else(|| batch["attention"].as_u64().unwrap_or(0));

    let mut lines = vec![format!(
        "共运行 {total} 个窗口：完成 {completed}，封禁 {blocked}，掉登 {logged_out}，待处理 {attention}。"
    )];

    if let Some(totals) = report["currencyTotals"].as_array()
        && !totals.is_empty()
    {
        let items: Vec<String> = totals
            .iter()
            .filter_map(|entry| {
                let cur = entry["currency"].as_str()?;
                let avail = entry["availableTotal"].as_str()?;
                let pend = entry["pendingTotal"].as_str()?;
                Some(format!("可用 {avail} {cur} / 待结算 {pend} {cur}"))
            })
            .collect();
        if !items.is_empty() {
            lines.push(format!("余额汇总：{}。", items.join("；")));
        }
    }

    if let Some(blocked_list) = report["blockedAccounts"].as_array()
        && !blocked_list.is_empty()
    {
        let items: Vec<String> = blocked_list
            .iter()
            .take(8)
            .map(|entry| {
                let name = entry["account"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .or_else(|| entry["windowName"].as_str())
                    .unwrap_or("unknown");
                if let (Some(amt), Some(cur)) = (
                    entry["available"]["amount"].as_str(),
                    entry["available"]["currency"].as_str(),
                ) {
                    format!("{name}({amt} {cur})")
                } else {
                    name.to_owned()
                }
            })
            .collect();
        let suffix = if blocked_list.len() > 8 { " 等" } else { "" };
        lines.push(format!("封禁账号：{}{suffix}。", items.join("、")));
    }

    let unread = report["unreadMessagesTotal"].as_u64().unwrap_or(0);
    let synced = report["syncedCount"].as_u64().unwrap_or(0);
    if unread > 0 || synced > 0 {
        lines.push(format!(
            "未读消息合计 {unread} 条，已同步账号池 {synced} 个窗口。"
        ));
    }

    lines.push("打开 Raccoon 查看完整执行汇报。".to_owned());
    let mut body = lines.join("\n");
    if body.chars().count() > 3800 {
        body = body.chars().take(3800).collect();
    }
    (title, body)
}
