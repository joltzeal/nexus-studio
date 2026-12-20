use rusqlite::{Connection, ToSql, TransactionBehavior};
use serde_json::{Value, json};

use super::store::{AgentStore, Job};
use super::{AgentResult, invalid, now_ms, storage_error};

const MAX_LISTINGS: usize = 200;
const MAX_CONVERSATIONS: usize = 200;
const MAX_MESSAGES: usize = 200;

pub(super) fn initialize(db: &Connection) -> AgentResult<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS agent_store_profiles(
           connection_id TEXT NOT NULL,
           platform_id TEXT NOT NULL,
           account_id TEXT NOT NULL,
           site_code TEXT NOT NULL DEFAULT '',
           window_id TEXT NOT NULL,
           window_name TEXT NOT NULL DEFAULT '',
           account_label TEXT NOT NULL DEFAULT '',
           platform_origin TEXT NOT NULL DEFAULT '',
           platform_user_id TEXT,
           username TEXT NOT NULL DEFAULT '',
           homepage_url TEXT NOT NULL DEFAULT '',
           account_status TEXT NOT NULL DEFAULT 'unknown',
           follower_count INTEGER,
           feedback_count INTEGER,
           rating REAL,
           wallet_status TEXT NOT NULL DEFAULT 'skipped',
           wallet_available_json TEXT,
           wallet_pending_json TEXT,
           bank_count INTEGER,
           unread_messages INTEGER,
           unread_notifications INTEGER,
           total_conversations INTEGER,
           pending_orders INTEGER,
           summary TEXT NOT NULL DEFAULT '',
           tags_json TEXT NOT NULL DEFAULT '[]',
           extra_json TEXT NOT NULL DEFAULT '{}',
           synced_at TEXT NOT NULL,
           updated_at TEXT NOT NULL,
           PRIMARY KEY(connection_id, platform_id, account_id)
         );
         CREATE INDEX IF NOT EXISTS agent_store_profiles_conn
           ON agent_store_profiles(connection_id, platform_id, updated_at DESC);
         CREATE TABLE IF NOT EXISTS agent_store_listings(
           connection_id TEXT NOT NULL,
           platform_id TEXT NOT NULL,
           account_id TEXT NOT NULL,
           platform_item_id TEXT NOT NULL,
           window_id TEXT NOT NULL,
           title TEXT NOT NULL,
           description TEXT NOT NULL DEFAULT '',
           price_amount TEXT,
           price_currency TEXT,
           total_price_amount TEXT,
           total_price_currency TEXT,
           service_fee_amount TEXT,
           service_fee_currency TEXT,
           status TEXT NOT NULL DEFAULT 'active',
           condition_label TEXT NOT NULL DEFAULT '',
           brand TEXT NOT NULL DEFAULT '',
           size_label TEXT NOT NULL DEFAULT '',
           category_label TEXT NOT NULL DEFAULT '',
           url TEXT NOT NULL DEFAULT '',
           photos_json TEXT NOT NULL DEFAULT '[]',
           views_count INTEGER,
           favorites_count INTEGER,
           flags_json TEXT NOT NULL DEFAULT '{}',
           extra_json TEXT NOT NULL DEFAULT '{}',
           sync_generation INTEGER NOT NULL DEFAULT 0,
           observed_at TEXT NOT NULL,
           updated_at TEXT NOT NULL,
           PRIMARY KEY(connection_id, platform_id, account_id, platform_item_id)
         );
         CREATE INDEX IF NOT EXISTS agent_store_listings_lookup
           ON agent_store_listings(connection_id, platform_id, account_id, status, updated_at DESC);
         CREATE TABLE IF NOT EXISTS agent_store_conversations(
           connection_id TEXT NOT NULL,
           platform_id TEXT NOT NULL,
           account_id TEXT NOT NULL,
           platform_conversation_id TEXT NOT NULL,
           window_id TEXT NOT NULL,
           opposite_user_id TEXT,
           opposite_user_name TEXT NOT NULL DEFAULT '',
           opposite_avatar_url TEXT NOT NULL DEFAULT '',
           item_id TEXT,
           item_title TEXT NOT NULL DEFAULT '',
           item_price_json TEXT,
           item_photo_url TEXT NOT NULL DEFAULT '',
           last_message_preview TEXT NOT NULL DEFAULT '',
           last_message_at TEXT,
           is_unread INTEGER NOT NULL DEFAULT 0,
           unread_count INTEGER NOT NULL DEFAULT 0,
           has_offer INTEGER NOT NULL DEFAULT 0,
           offer_text TEXT NOT NULL DEFAULT '',
           extra_json TEXT NOT NULL DEFAULT '{}',
           sync_generation INTEGER NOT NULL DEFAULT 0,
           observed_at TEXT NOT NULL,
           updated_at TEXT NOT NULL,
           PRIMARY KEY(connection_id, platform_id, account_id, platform_conversation_id)
         );
         CREATE INDEX IF NOT EXISTS agent_store_conversations_lookup
           ON agent_store_conversations(connection_id, platform_id, account_id, is_unread DESC, last_message_at DESC);
         CREATE TABLE IF NOT EXISTS agent_store_messages(
           connection_id TEXT NOT NULL,
           platform_id TEXT NOT NULL,
           account_id TEXT NOT NULL,
           platform_conversation_id TEXT NOT NULL,
           platform_message_id TEXT NOT NULL,
           sender_role TEXT NOT NULL DEFAULT 'buyer',
           body TEXT NOT NULL DEFAULT '',
           attachments_json TEXT NOT NULL DEFAULT '[]',
           offer_json TEXT,
           sent_at TEXT,
           observed_at TEXT NOT NULL,
           PRIMARY KEY(connection_id, platform_id, account_id, platform_conversation_id, platform_message_id)
         );
         CREATE INDEX IF NOT EXISTS agent_store_messages_thread
           ON agent_store_messages(connection_id, platform_id, account_id, platform_conversation_id, sent_at ASC);",
    )
    .map_err(storage_error)?;
    let has_site_col: bool = db
        .prepare("PRAGMA table_info(agent_store_profiles)")
        .and_then(|mut stmt| {
            stmt.query_map([], |row| row.get::<_, String>(1))
                .and_then(|rows| rows.collect::<Result<Vec<_>, _>>())
        })
        .map(|cols| cols.iter().any(|c| c == "site_code"))
        .unwrap_or(false);
    if !has_site_col {
        db.execute(
            "ALTER TABLE agent_store_profiles ADD COLUMN site_code TEXT NOT NULL DEFAULT ''",
            [],
        )
        .map_err(storage_error)?;
    }
    Ok(())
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

fn opt_i64(raw: Option<&Value>) -> Option<i64> {
    raw.and_then(|v| {
        v.as_i64()
            .or_else(|| v.as_u64().and_then(|n| i64::try_from(n).ok()))
    })
}

fn opt_f64(raw: Option<&Value>) -> Option<f64> {
    raw.and_then(Value::as_f64).filter(|n| n.is_finite())
}

fn valid_platform_id(raw: &str) -> AgentResult<String> {
    let normalized = raw.trim().to_ascii_lowercase();
    if normalized.is_empty()
        || normalized.len() > 32
        || !normalized
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'_' | b'-'))
    {
        return Err(invalid("Invalid storefront platform identifier"));
    }
    Ok(normalized)
}

fn require_connection_id(connection_id: &str) -> AgentResult<&str> {
    let trimmed = connection_id.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return Err(invalid("Workspace connectionId is required"));
    }
    Ok(trimmed)
}

fn money_pair(raw: Option<&Value>) -> (Option<String>, Option<String>) {
    let Some(obj) = raw.and_then(Value::as_object) else {
        return (None, None);
    };
    let amount = opt_text(obj.get("amount"), 24);
    let currency = opt_text(obj.get("currency").or_else(|| obj.get("currency_code")), 8);
    match (amount, currency) {
        (Some(a), Some(c)) => (Some(a), Some(c)),
        _ => (None, None),
    }
}

fn serialize_money_opt(raw: Option<&Value>) -> Option<String> {
    let (amount, currency) = money_pair(raw);
    match (amount, currency) {
        (Some(a), Some(c)) => Some(json!({ "amount": a, "currency": c }).to_string()),
        _ => None,
    }
}

fn safe_http_url(raw: Option<&Value>) -> String {
    let text = clean_text(raw, 2048);
    if text.starts_with("https://") || text.starts_with("http://") {
        text
    } else {
        String::new()
    }
}

fn sanitize_photos_json(raw: Option<&Value>) -> String {
    let Some(items) = raw.and_then(Value::as_array) else {
        return "[]".to_owned();
    };
    let mut out = Vec::new();
    for entry in items.iter().take(12) {
        if let Some(obj) = entry.as_object() {
            let id = clean_text(obj.get("id"), 64);
            let url = safe_http_url(obj.get("url"));
            let full_url = safe_http_url(obj.get("fullUrl").or_else(|| obj.get("full_url")));
            if !url.is_empty() || !full_url.is_empty() {
                out.push(json!({
                    "id": id,
                    "url": if url.is_empty() { &full_url } else { &url },
                    "fullUrl": if full_url.is_empty() { &url } else { &full_url },
                }));
            }
        } else if let Some(s) = entry.as_str()
            && (s.starts_with("https://") || s.starts_with("http://"))
        {
            let trimmed = clean_text(Some(entry), 2048);
            out.push(json!({ "id": "", "url": trimmed, "fullUrl": trimmed }));
        }
    }
    Value::Array(out).to_string()
}

fn sanitize_tags_json(raw: Option<&Value>) -> String {
    let Some(items) = raw.and_then(Value::as_array) else {
        return "[]".to_owned();
    };
    let tags: Vec<Value> = items
        .iter()
        .take(12)
        .filter_map(|v| opt_text(Some(v), 40))
        .map(Value::String)
        .collect();
    Value::Array(tags).to_string()
}

fn sanitize_json_obj(raw: Option<&Value>, max_bytes: usize) -> String {
    let Some(v) = raw.filter(|v| v.is_object()) else {
        return "{}".to_owned();
    };
    let encoded = v.to_string();
    if encoded.len() <= max_bytes {
        encoded
    } else {
        "{}".to_owned()
    }
}

fn parse_json_value(raw: &str, fallback: Value) -> Value {
    serde_json::from_str(raw).unwrap_or(fallback)
}

impl AgentStore {
    pub fn storefront_sync(&self, job: &Job, payload: &Value) -> AgentResult<Value> {
        let obj = payload
            .as_object()
            .ok_or_else(|| invalid("Storefront sync payload must be an object"))?;
        let platform_id = valid_platform_id(
            obj.get("platform")
                .and_then(Value::as_str)
                .unwrap_or("vinted"),
        )?;
        let connection_id = require_connection_id(&job.snapshot.connection_id)?;
        let account_id = job.snapshot.account_id()?;
        let window_id = job.snapshot.window_id.as_str();
        let window_name = job.snapshot.window_name.as_str();
        let account_label = job.snapshot.account["account"].as_str().unwrap_or("");
        let platform_origin = job.snapshot.platform_origin.as_str();

        let mut db = self.open()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        let generation = now_ms();
        let now_iso = super::schema::timestamp(&tx, generation)?;
        let observed_at = opt_text(obj.get("observedAt"), 64).unwrap_or_else(|| now_iso.clone());

        if let Some(profile) = obj.get("profile").and_then(Value::as_object) {
            let platform_user_id = opt_text(profile.get("platformUserId"), 64)
                .or_else(|| job.snapshot.platform_user_id().map(ToOwned::to_owned));
            let username = clean_text(profile.get("username"), 128);
            let homepage_url = safe_http_url(profile.get("homepageUrl"));
            let site_code = opt_text(profile.get("siteCode"), 8)
                .map(|s| super::markets::normalize_site_code(&platform_id, &s))
                .or_else(|| {
                    super::markets::infer_site_from_url(&platform_id, &homepage_url)
                        .map(|s| s.code.to_owned())
                })
                .or_else(|| {
                    super::markets::infer_site_from_url(&platform_id, platform_origin)
                        .map(|s| s.code.to_owned())
                })
                .unwrap_or_else(|| super::markets::normalize_site_code(&platform_id, ""));
            let account_status = match profile
                .get("accountStatus")
                .and_then(Value::as_str)
                .unwrap_or("unknown")
            {
                s @ ("active" | "blocked" | "logged_out" | "limited" | "pending" | "unknown") => s,
                _ => "unknown",
            };
            let follower_count = opt_i64(profile.get("followerCount"));
            let feedback_count = opt_i64(profile.get("feedbackCount"));
            let rating = opt_f64(profile.get("rating"));
            let wallet_status = match profile
                .get("walletStatus")
                .and_then(Value::as_str)
                .unwrap_or("skipped")
            {
                s @ ("observed" | "not_activated" | "unavailable" | "skipped") => s,
                _ => "skipped",
            };
            let wallet_available = serialize_money_opt(profile.get("walletAvailable"));
            let wallet_pending = serialize_money_opt(profile.get("walletPending"));
            let bank_count = opt_i64(profile.get("bankCount"));
            let unread_messages = opt_i64(profile.get("unreadMessages"));
            let unread_notifications = opt_i64(profile.get("unreadNotifications"));
            let total_conversations = opt_i64(profile.get("totalConversations"));
            let pending_orders = opt_i64(profile.get("pendingOrders"));
            let summary = clean_text(profile.get("summary"), 320);
            let tags_json = sanitize_tags_json(profile.get("tags"));
            let extra_json = sanitize_json_obj(profile.get("extra"), 8_192);

            let params: &[&dyn ToSql] = &[
                &connection_id,
                &platform_id,
                &account_id,
                &site_code,
                &window_id,
                &window_name,
                &account_label,
                &platform_origin,
                &platform_user_id,
                &username,
                &homepage_url,
                &account_status,
                &follower_count,
                &feedback_count,
                &rating,
                &wallet_status,
                &wallet_available,
                &wallet_pending,
                &bank_count,
                &unread_messages,
                &unread_notifications,
                &total_conversations,
                &pending_orders,
                &summary,
                &tags_json,
                &extra_json,
                &observed_at,
                &now_iso,
            ];
            tx.execute(
                "INSERT INTO agent_store_profiles(
                   connection_id, platform_id, account_id, site_code, window_id, window_name,
                   account_label, platform_origin, platform_user_id, username, homepage_url,
                   account_status, follower_count, feedback_count, rating,
                   wallet_status, wallet_available_json, wallet_pending_json, bank_count,
                   unread_messages, unread_notifications, total_conversations, pending_orders,
                   summary, tags_json, extra_json, synced_at, updated_at
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23,?24,?25,?26,?27,?28)
                 ON CONFLICT(connection_id, platform_id, account_id) DO UPDATE SET
                   site_code=CASE WHEN excluded.site_code != '' THEN excluded.site_code ELSE agent_store_profiles.site_code END,
                   window_id=excluded.window_id,
                   window_name=excluded.window_name,
                   account_label=excluded.account_label,
                   platform_origin=excluded.platform_origin,
                   platform_user_id=COALESCE(excluded.platform_user_id, agent_store_profiles.platform_user_id),
                   username=CASE WHEN excluded.username != '' THEN excluded.username ELSE agent_store_profiles.username END,
                   homepage_url=CASE WHEN excluded.homepage_url != '' THEN excluded.homepage_url ELSE agent_store_profiles.homepage_url END,
                   account_status=excluded.account_status,
                   follower_count=COALESCE(excluded.follower_count, agent_store_profiles.follower_count),
                   feedback_count=COALESCE(excluded.feedback_count, agent_store_profiles.feedback_count),
                   rating=COALESCE(excluded.rating, agent_store_profiles.rating),
                   wallet_status=CASE WHEN excluded.wallet_status != 'skipped' THEN excluded.wallet_status ELSE agent_store_profiles.wallet_status END,
                   wallet_available_json=CASE WHEN excluded.wallet_status = 'observed' THEN excluded.wallet_available_json WHEN excluded.wallet_status = 'not_activated' THEN NULL ELSE agent_store_profiles.wallet_available_json END,
                   wallet_pending_json=CASE WHEN excluded.wallet_status = 'observed' THEN excluded.wallet_pending_json WHEN excluded.wallet_status = 'not_activated' THEN NULL ELSE agent_store_profiles.wallet_pending_json END,
                   bank_count=COALESCE(excluded.bank_count, agent_store_profiles.bank_count),
                   unread_messages=COALESCE(excluded.unread_messages, agent_store_profiles.unread_messages),
                   unread_notifications=COALESCE(excluded.unread_notifications, agent_store_profiles.unread_notifications),
                   total_conversations=COALESCE(excluded.total_conversations, agent_store_profiles.total_conversations),
                   pending_orders=COALESCE(excluded.pending_orders, agent_store_profiles.pending_orders),
                   summary=CASE WHEN excluded.summary != '' THEN excluded.summary ELSE agent_store_profiles.summary END,
                   tags_json=CASE WHEN excluded.tags_json != '[]' THEN excluded.tags_json ELSE agent_store_profiles.tags_json END,
                   extra_json=CASE WHEN excluded.extra_json != '{}' THEN excluded.extra_json ELSE agent_store_profiles.extra_json END,
                   synced_at=excluded.synced_at,
                   updated_at=excluded.updated_at",
                params,
            )
            .map_err(storage_error)?;
        }

        let mut listings_synced: usize = 0;
        if let Some(listings) = obj.get("listings").and_then(Value::as_array) {
            for item in listings.iter().take(MAX_LISTINGS) {
                let Some(entry) = item.as_object() else {
                    continue;
                };
                let Some(item_id) = opt_text(entry.get("id"), 64) else {
                    continue;
                };
                let title = clean_text(entry.get("title"), 300);
                if title.is_empty() {
                    continue;
                }
                let description = clean_text(entry.get("description"), 2000);
                let (price_amount, price_currency) = money_pair(entry.get("price"));
                let (total_amount, total_currency) = money_pair(entry.get("totalItemPrice"));
                let (fee_amount, fee_currency) = money_pair(entry.get("serviceFee"));
                let status = match entry
                    .get("status")
                    .and_then(Value::as_str)
                    .unwrap_or("active")
                {
                    s @ ("active" | "reserved" | "draft" | "hidden" | "closed" | "processing"
                    | "sold" | "absent") => s,
                    _ => "active",
                };
                let condition_label = clean_text(entry.get("condition"), 120);
                let brand = clean_text(entry.get("brand"), 120);
                let size_label = clean_text(entry.get("size"), 80);
                let category_label = clean_text(entry.get("category"), 160);
                let url = safe_http_url(entry.get("url"));
                let photos_json = sanitize_photos_json(entry.get("photos"));
                let views_count = opt_i64(entry.get("viewCount"));
                let favorites_count = opt_i64(entry.get("favouriteCount"));
                let flags_json = sanitize_json_obj(entry.get("flags"), 2_048);
                let extra_json = sanitize_json_obj(entry.get("extra"), 4_096);
                let item_observed =
                    opt_text(entry.get("observedAt"), 64).unwrap_or_else(|| observed_at.clone());

                let params: &[&dyn ToSql] = &[
                    &connection_id,
                    &platform_id,
                    &account_id,
                    &item_id,
                    &window_id,
                    &title,
                    &description,
                    &price_amount,
                    &price_currency,
                    &total_amount,
                    &total_currency,
                    &fee_amount,
                    &fee_currency,
                    &status,
                    &condition_label,
                    &brand,
                    &size_label,
                    &category_label,
                    &url,
                    &photos_json,
                    &views_count,
                    &favorites_count,
                    &flags_json,
                    &extra_json,
                    &generation,
                    &item_observed,
                    &now_iso,
                ];
                tx.execute(
                    "INSERT INTO agent_store_listings(
                       connection_id, platform_id, account_id, platform_item_id, window_id,
                       title, description,
                       price_amount, price_currency,
                       total_price_amount, total_price_currency,
                       service_fee_amount, service_fee_currency,
                       status, condition_label, brand, size_label, category_label,
                       url, photos_json, views_count, favorites_count,
                       flags_json, extra_json, sync_generation, observed_at, updated_at
                     ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23,?24,?25,?26,?27)
                     ON CONFLICT(connection_id, platform_id, account_id, platform_item_id) DO UPDATE SET
                       window_id=excluded.window_id,
                       title=excluded.title,
                       description=CASE WHEN excluded.description != '' THEN excluded.description ELSE agent_store_listings.description END,
                       price_amount=COALESCE(excluded.price_amount, agent_store_listings.price_amount),
                       price_currency=COALESCE(excluded.price_currency, agent_store_listings.price_currency),
                       total_price_amount=COALESCE(excluded.total_price_amount, agent_store_listings.total_price_amount),
                       total_price_currency=COALESCE(excluded.total_price_currency, agent_store_listings.total_price_currency),
                       service_fee_amount=COALESCE(excluded.service_fee_amount, agent_store_listings.service_fee_amount),
                       service_fee_currency=COALESCE(excluded.service_fee_currency, agent_store_listings.service_fee_currency),
                       status=excluded.status,
                       condition_label=CASE WHEN excluded.condition_label != '' THEN excluded.condition_label ELSE agent_store_listings.condition_label END,
                       brand=CASE WHEN excluded.brand != '' THEN excluded.brand ELSE agent_store_listings.brand END,
                       size_label=CASE WHEN excluded.size_label != '' THEN excluded.size_label ELSE agent_store_listings.size_label END,
                       category_label=CASE WHEN excluded.category_label != '' THEN excluded.category_label ELSE agent_store_listings.category_label END,
                       url=CASE WHEN excluded.url != '' THEN excluded.url ELSE agent_store_listings.url END,
                       photos_json=CASE WHEN excluded.photos_json != '[]' THEN excluded.photos_json ELSE agent_store_listings.photos_json END,
                       views_count=COALESCE(excluded.views_count, agent_store_listings.views_count),
                       favorites_count=COALESCE(excluded.favorites_count, agent_store_listings.favorites_count),
                       flags_json=CASE WHEN excluded.flags_json != '{}' THEN excluded.flags_json ELSE agent_store_listings.flags_json END,
                       extra_json=CASE WHEN excluded.extra_json != '{}' THEN excluded.extra_json ELSE agent_store_listings.extra_json END,
                       sync_generation=excluded.sync_generation,
                       observed_at=excluded.observed_at,
                       updated_at=excluded.updated_at",
                    params,
                )
                .map_err(storage_error)?;
                listings_synced += 1;
            }

            if obj.get("listingsComplete").and_then(Value::as_bool) == Some(true) {
                let mark_params: &[&dyn ToSql] = &[
                    &now_iso,
                    &connection_id,
                    &platform_id,
                    &account_id,
                    &generation,
                ];
                tx.execute(
                    "UPDATE agent_store_listings
                     SET status='absent', updated_at=?1
                     WHERE connection_id=?2 AND platform_id=?3 AND account_id=?4
                       AND sync_generation < ?5 AND status != 'absent'",
                    mark_params,
                )
                .map_err(storage_error)?;
            }
        }

        let mut conversations_synced: usize = 0;
        if let Some(conversations) = obj.get("conversations").and_then(Value::as_array) {
            for item in conversations.iter().take(MAX_CONVERSATIONS) {
                let Some(entry) = item.as_object() else {
                    continue;
                };
                let Some(conv_id) = opt_text(entry.get("id"), 64) else {
                    continue;
                };
                let opposite_user_id = opt_text(entry.get("oppositeUserId"), 64);
                let opposite_user_name = clean_text(
                    entry
                        .get("oppositeUserLogin")
                        .or_else(|| entry.get("oppositeUserName")),
                    120,
                );
                let opposite_avatar_url = safe_http_url(entry.get("oppositeAvatarUrl"));
                let item_id = opt_text(entry.get("itemId"), 64);
                let item_title = clean_text(entry.get("itemTitle"), 240);
                let item_price_json = serialize_money_opt(entry.get("itemPrice"));
                let item_photo_url = safe_http_url(entry.get("itemPhotoUrl"));
                let last_message_preview = clean_text(
                    entry
                        .get("lastMessagePreview")
                        .or_else(|| entry.get("description")),
                    500,
                );
                let last_message_at = opt_text(
                    entry
                        .get("lastMessageAt")
                        .or_else(|| entry.get("updatedAt")),
                    64,
                );
                let is_unread: i64 = if entry.get("isUnread").and_then(Value::as_bool) == Some(true)
                {
                    1
                } else {
                    0
                };
                let unread_count = opt_i64(entry.get("unreadCount")).unwrap_or(is_unread);
                let has_offer: i64 = if entry.get("hasOffer").and_then(Value::as_bool) == Some(true)
                {
                    1
                } else {
                    0
                };
                let offer_text = clean_text(entry.get("offerText"), 120);
                let extra_json = sanitize_json_obj(entry.get("extra"), 4_096);

                let params: &[&dyn ToSql] = &[
                    &connection_id,
                    &platform_id,
                    &account_id,
                    &conv_id,
                    &window_id,
                    &opposite_user_id,
                    &opposite_user_name,
                    &opposite_avatar_url,
                    &item_id,
                    &item_title,
                    &item_price_json,
                    &item_photo_url,
                    &last_message_preview,
                    &last_message_at,
                    &is_unread,
                    &unread_count,
                    &has_offer,
                    &offer_text,
                    &extra_json,
                    &generation,
                    &observed_at,
                    &now_iso,
                ];
                tx.execute(
                    "INSERT INTO agent_store_conversations(
                       connection_id, platform_id, account_id, platform_conversation_id, window_id,
                       opposite_user_id, opposite_user_name, opposite_avatar_url,
                       item_id, item_title, item_price_json, item_photo_url,
                       last_message_preview, last_message_at,
                       is_unread, unread_count, has_offer, offer_text,
                       extra_json, sync_generation, observed_at, updated_at
                     ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22)
                     ON CONFLICT(connection_id, platform_id, account_id, platform_conversation_id) DO UPDATE SET
                       window_id=excluded.window_id,
                       opposite_user_id=COALESCE(excluded.opposite_user_id, agent_store_conversations.opposite_user_id),
                       opposite_user_name=CASE WHEN excluded.opposite_user_name != '' THEN excluded.opposite_user_name ELSE agent_store_conversations.opposite_user_name END,
                       opposite_avatar_url=CASE WHEN excluded.opposite_avatar_url != '' THEN excluded.opposite_avatar_url ELSE agent_store_conversations.opposite_avatar_url END,
                       item_id=COALESCE(excluded.item_id, agent_store_conversations.item_id),
                       item_title=CASE WHEN excluded.item_title != '' THEN excluded.item_title ELSE agent_store_conversations.item_title END,
                       item_price_json=COALESCE(excluded.item_price_json, agent_store_conversations.item_price_json),
                       item_photo_url=CASE WHEN excluded.item_photo_url != '' THEN excluded.item_photo_url ELSE agent_store_conversations.item_photo_url END,
                       last_message_preview=CASE WHEN excluded.last_message_preview != '' THEN excluded.last_message_preview ELSE agent_store_conversations.last_message_preview END,
                       last_message_at=COALESCE(excluded.last_message_at, agent_store_conversations.last_message_at),
                       is_unread=excluded.is_unread,
                       unread_count=excluded.unread_count,
                       has_offer=excluded.has_offer,
                       offer_text=CASE WHEN excluded.offer_text != '' THEN excluded.offer_text ELSE agent_store_conversations.offer_text END,
                       extra_json=CASE WHEN excluded.extra_json != '{}' THEN excluded.extra_json ELSE agent_store_conversations.extra_json END,
                       sync_generation=excluded.sync_generation,
                       observed_at=excluded.observed_at,
                       updated_at=excluded.updated_at",
                    params,
                )
                .map_err(storage_error)?;
                conversations_synced += 1;
            }
        }

        let mut messages_synced: usize = 0;
        if let Some(messages) = obj.get("messages").and_then(Value::as_array) {
            for item in messages.iter().take(MAX_MESSAGES) {
                let Some(entry) = item.as_object() else {
                    continue;
                };
                let Some(conv_id) = opt_text(entry.get("conversationId"), 64) else {
                    continue;
                };
                let Some(msg_id) = opt_text(entry.get("id"), 64) else {
                    continue;
                };
                let sender_role = match entry
                    .get("senderRole")
                    .and_then(Value::as_str)
                    .unwrap_or("buyer")
                {
                    s @ ("buyer" | "seller" | "system" | "offer") => s,
                    _ => "buyer",
                };
                let body = clean_text(entry.get("body"), 4000);
                let attachments_json = sanitize_photos_json(entry.get("attachments"));
                let offer_json = entry
                    .get("offer")
                    .filter(|v| v.is_object())
                    .map(|v| sanitize_json_obj(Some(v), 1_024));
                let sent_at = opt_text(entry.get("sentAt"), 64);

                let params: &[&dyn ToSql] = &[
                    &connection_id,
                    &platform_id,
                    &account_id,
                    &conv_id,
                    &msg_id,
                    &sender_role,
                    &body,
                    &attachments_json,
                    &offer_json,
                    &sent_at,
                    &observed_at,
                ];
                tx.execute(
                    "INSERT INTO agent_store_messages(
                       connection_id, platform_id, account_id,
                       platform_conversation_id, platform_message_id,
                       sender_role, body, attachments_json, offer_json, sent_at, observed_at
                     ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)
                     ON CONFLICT(connection_id, platform_id, account_id, platform_conversation_id, platform_message_id) DO UPDATE SET
                       sender_role=excluded.sender_role,
                       body=excluded.body,
                       attachments_json=excluded.attachments_json,
                       offer_json=excluded.offer_json,
                       sent_at=COALESCE(excluded.sent_at, agent_store_messages.sent_at),
                       observed_at=excluded.observed_at",
                    params,
                )
                .map_err(storage_error)?;
                messages_synced += 1;
            }
        }

        tx.commit().map_err(storage_error)?;
        Ok(json!({
            "synced": true,
            "listingsCount": listings_synced,
            "conversationsCount": conversations_synced,
            "messagesCount": messages_synced,
        }))
    }

    pub fn storefront_profiles(
        &self,
        connection_id: &str,
        platform_id: Option<&str>,
    ) -> AgentResult<Value> {
        let conn = require_connection_id(connection_id)?;
        let platform = match platform_id.map(str::trim).filter(|s| !s.is_empty()) {
            Some(p) => Some(valid_platform_id(p)?),
            None => None,
        };
        let db = self.open()?;

        let mut plat_stmt = db
            .prepare(
                "SELECT DISTINCT platform_id FROM agent_store_profiles
                 WHERE connection_id=?1 ORDER BY platform_id ASC",
            )
            .map_err(storage_error)?;
        let platforms: Vec<String> = plat_stmt
            .query_map([conn], |row| row.get::<_, String>(0))
            .map_err(storage_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(storage_error)?;

        let sql = if platform.is_some() {
            "SELECT p.platform_id, p.account_id, p.window_id, p.window_name, p.account_label,
                    p.platform_origin, p.platform_user_id, p.username, p.homepage_url,
                    p.account_status, p.follower_count, p.feedback_count, p.rating,
                    p.wallet_status, p.wallet_available_json, p.wallet_pending_json, p.bank_count,
                    p.unread_messages, p.unread_notifications, p.total_conversations, p.pending_orders,
                    p.summary, p.tags_json, p.synced_at,
                    (SELECT COUNT(*) FROM agent_store_listings l
                      WHERE l.connection_id=p.connection_id AND l.platform_id=p.platform_id
                        AND l.account_id=p.account_id AND l.status='active'),
                    (SELECT COUNT(*) FROM agent_store_listings l
                      WHERE l.connection_id=p.connection_id AND l.platform_id=p.platform_id
                        AND l.account_id=p.account_id AND l.status!='absent'),
                    (SELECT COUNT(*) FROM agent_store_conversations c
                      WHERE c.connection_id=p.connection_id AND c.platform_id=p.platform_id
                        AND c.account_id=p.account_id),
                    (SELECT COUNT(*) FROM agent_store_conversations c
                      WHERE c.connection_id=p.connection_id AND c.platform_id=p.platform_id
                        AND c.account_id=p.account_id AND c.is_unread=1),
                    p.site_code
             FROM agent_store_profiles p
             WHERE p.connection_id=?1 AND p.platform_id=?2
             ORDER BY p.updated_at DESC"
        } else {
            "SELECT p.platform_id, p.account_id, p.window_id, p.window_name, p.account_label,
                    p.platform_origin, p.platform_user_id, p.username, p.homepage_url,
                    p.account_status, p.follower_count, p.feedback_count, p.rating,
                    p.wallet_status, p.wallet_available_json, p.wallet_pending_json, p.bank_count,
                    p.unread_messages, p.unread_notifications, p.total_conversations, p.pending_orders,
                    p.summary, p.tags_json, p.synced_at,
                    (SELECT COUNT(*) FROM agent_store_listings l
                      WHERE l.connection_id=p.connection_id AND l.platform_id=p.platform_id
                        AND l.account_id=p.account_id AND l.status='active'),
                    (SELECT COUNT(*) FROM agent_store_listings l
                      WHERE l.connection_id=p.connection_id AND l.platform_id=p.platform_id
                        AND l.account_id=p.account_id AND l.status!='absent'),
                    (SELECT COUNT(*) FROM agent_store_conversations c
                      WHERE c.connection_id=p.connection_id AND c.platform_id=p.platform_id
                        AND c.account_id=p.account_id),
                    (SELECT COUNT(*) FROM agent_store_conversations c
                      WHERE c.connection_id=p.connection_id AND c.platform_id=p.platform_id
                        AND c.account_id=p.account_id AND c.is_unread=1),
                    p.site_code
             FROM agent_store_profiles p
             WHERE p.connection_id=?1
             ORDER BY p.updated_at DESC"
        };

        let mut stmt = db.prepare(sql).map_err(storage_error)?;
        let map_row = |row: &rusqlite::Row<'_>| -> rusqlite::Result<Value> {
            let wallet_avail: Option<String> = row.get(14)?;
            let wallet_pend: Option<String> = row.get(15)?;
            let tags_raw: String = row.get(22)?;
            let stored_convs: i64 = row.get(26)?;
            let stored_unread: i64 = row.get(27)?;
            let reported_unread: Option<i64> = row.get(17)?;
            let reported_convs: Option<i64> = row.get(19)?;
            let platform_id_val: String = row.get(0)?;
            let origin_val: String = row.get(5)?;
            let raw_site: String = row.get(28)?;
            let site_code = if !raw_site.is_empty() {
                raw_site
            } else {
                super::markets::infer_site_from_url(&platform_id_val, &origin_val)
                    .map(|s| s.code.to_owned())
                    .unwrap_or_else(|| super::markets::normalize_site_code(&platform_id_val, ""))
            };
            Ok(json!({
                "platformId": platform_id_val,
                "siteCode": site_code,
                "accountId": row.get::<_, String>(1)?,
                "windowId": row.get::<_, String>(2)?,
                "windowName": row.get::<_, String>(3)?,
                "accountLabel": row.get::<_, String>(4)?,
                "platformOrigin": row.get::<_, String>(5)?,
                "platformUserId": row.get::<_, Option<String>>(6)?,
                "username": row.get::<_, String>(7)?,
                "homepageUrl": row.get::<_, String>(8)?,
                "accountStatus": row.get::<_, String>(9)?,
                "followerCount": row.get::<_, Option<i64>>(10)?,
                "feedbackCount": row.get::<_, Option<i64>>(11)?,
                "rating": row.get::<_, Option<f64>>(12)?,
                "walletStatus": row.get::<_, String>(13)?,
                "walletAvailable": wallet_avail.as_deref().map(|s| parse_json_value(s, Value::Null)),
                "walletPending": wallet_pend.as_deref().map(|s| parse_json_value(s, Value::Null)),
                "bankCount": row.get::<_, Option<i64>>(16)?,
                "unreadMessages": reported_unread.unwrap_or(stored_unread).max(stored_unread),
                "unreadNotifications": row.get::<_, Option<i64>>(18)?,
                "totalConversations": reported_convs.unwrap_or(stored_convs).max(stored_convs),
                "pendingOrders": row.get::<_, Option<i64>>(20)?,
                "summary": row.get::<_, String>(21)?,
                "tags": parse_json_value(&tags_raw, json!([])),
                "syncedAt": row.get::<_, String>(23)?,
                "activeListings": row.get::<_, i64>(24)?,
                "totalListings": row.get::<_, i64>(25)?,
                "storedConversations": stored_convs,
                "unreadConversations": stored_unread,
            }))
        };
        let items: Vec<Value> = if let Some(ref plat) = platform {
            stmt.query_map([conn, plat.as_str()], map_row)
                .map_err(storage_error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(storage_error)?
        } else {
            stmt.query_map([conn], map_row)
                .map_err(storage_error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(storage_error)?
        };

        Ok(json!({ "items": items, "platforms": platforms }))
    }

    pub fn storefront_listings(
        &self,
        connection_id: &str,
        platform_id: Option<&str>,
        account_id: Option<&str>,
        status: Option<&str>,
        query: Option<&str>,
    ) -> AgentResult<Value> {
        let conn = require_connection_id(connection_id)?;
        let platform = match platform_id.map(str::trim).filter(|s| !s.is_empty()) {
            Some(p) => Some(valid_platform_id(p)?),
            None => None,
        };
        let account = account_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        let status_filter = status
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "all")
            .map(ToOwned::to_owned);
        let needle = query
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_lowercase());

        let db = self.open()?;
        let mut stmt = db
            .prepare(
                "SELECT platform_id, account_id, platform_item_id, window_id,
                        title, description,
                        price_amount, price_currency,
                        total_price_amount, total_price_currency,
                        service_fee_amount, service_fee_currency,
                        status, condition_label, brand, size_label, category_label,
                        url, photos_json, views_count, favorites_count,
                        flags_json, observed_at, updated_at
                 FROM agent_store_listings
                 WHERE connection_id=?1
                 ORDER BY updated_at DESC, platform_item_id DESC
                 LIMIT 500",
            )
            .map_err(storage_error)?;

        let rows = stmt
            .query_map([conn], |row| {
                let price_amount: Option<String> = row.get(6)?;
                let price_currency: Option<String> = row.get(7)?;
                let total_amount: Option<String> = row.get(8)?;
                let total_currency: Option<String> = row.get(9)?;
                let fee_amount: Option<String> = row.get(10)?;
                let fee_currency: Option<String> = row.get(11)?;
                let photos_raw: String = row.get(18)?;
                let flags_raw: String = row.get(21)?;
                Ok(json!({
                    "platformId": row.get::<_, String>(0)?,
                    "accountId": row.get::<_, String>(1)?,
                    "id": row.get::<_, String>(2)?,
                    "windowId": row.get::<_, String>(3)?,
                    "title": row.get::<_, String>(4)?,
                    "description": row.get::<_, String>(5)?,
                    "price": match (price_amount, price_currency) {
                        (Some(a), Some(c)) => json!({ "amount": a, "currency": c }),
                        _ => Value::Null,
                    },
                    "totalItemPrice": match (total_amount, total_currency) {
                        (Some(a), Some(c)) => json!({ "amount": a, "currency": c }),
                        _ => Value::Null,
                    },
                    "serviceFee": match (fee_amount, fee_currency) {
                        (Some(a), Some(c)) => json!({ "amount": a, "currency": c }),
                        _ => Value::Null,
                    },
                    "status": row.get::<_, String>(12)?,
                    "condition": row.get::<_, String>(13)?,
                    "brand": row.get::<_, String>(14)?,
                    "size": row.get::<_, String>(15)?,
                    "category": row.get::<_, String>(16)?,
                    "url": row.get::<_, String>(17)?,
                    "photos": parse_json_value(&photos_raw, json!([])),
                    "viewCount": row.get::<_, Option<i64>>(19)?,
                    "favouriteCount": row.get::<_, Option<i64>>(20)?,
                    "flags": parse_json_value(&flags_raw, json!({})),
                    "observedAt": row.get::<_, String>(22)?,
                    "updatedAt": row.get::<_, String>(23)?,
                }))
            })
            .map_err(storage_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(storage_error)?;

        let items: Vec<Value> = rows
            .into_iter()
            .filter(|item| {
                if let Some(ref p) = platform
                    && item["platformId"].as_str() != Some(p.as_str())
                {
                    return false;
                }
                if let Some(ref a) = account
                    && item["accountId"].as_str() != Some(a.as_str())
                {
                    return false;
                }
                if let Some(ref s) = status_filter {
                    if item["status"].as_str() != Some(s.as_str()) {
                        return false;
                    }
                } else if item["status"].as_str() == Some("absent") {
                    return false;
                }
                if let Some(ref q) = needle {
                    let hay = format!(
                        "{} {} {} {} {}",
                        item["title"].as_str().unwrap_or(""),
                        item["brand"].as_str().unwrap_or(""),
                        item["category"].as_str().unwrap_or(""),
                        item["size"].as_str().unwrap_or(""),
                        item["id"].as_str().unwrap_or(""),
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

    pub fn storefront_conversations(
        &self,
        connection_id: &str,
        platform_id: Option<&str>,
        account_id: Option<&str>,
        filter: Option<&str>,
        query: Option<&str>,
    ) -> AgentResult<Value> {
        let conn = require_connection_id(connection_id)?;
        let platform = match platform_id.map(str::trim).filter(|s| !s.is_empty()) {
            Some(p) => Some(valid_platform_id(p)?),
            None => None,
        };
        let account = account_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        let mode = filter.map(str::trim).unwrap_or("all");
        let needle = query
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_lowercase());

        let db = self.open()?;
        let mut stmt = db
            .prepare(
                "SELECT platform_id, account_id, platform_conversation_id, window_id,
                        opposite_user_id, opposite_user_name, opposite_avatar_url,
                        item_id, item_title, item_price_json, item_photo_url,
                        last_message_preview, last_message_at,
                        is_unread, unread_count, has_offer, offer_text, observed_at, updated_at
                 FROM agent_store_conversations
                 WHERE connection_id=?1
                 ORDER BY is_unread DESC, COALESCE(last_message_at, updated_at) DESC
                 LIMIT 500",
            )
            .map_err(storage_error)?;

        let rows = stmt
            .query_map([conn], |row| {
                let item_price_raw: Option<String> = row.get(9)?;
                let is_unread: i64 = row.get(13)?;
                let has_offer: i64 = row.get(15)?;
                Ok(json!({
                    "platformId": row.get::<_, String>(0)?,
                    "accountId": row.get::<_, String>(1)?,
                    "id": row.get::<_, String>(2)?,
                    "windowId": row.get::<_, String>(3)?,
                    "oppositeUserId": row.get::<_, Option<String>>(4)?,
                    "oppositeUserName": row.get::<_, String>(5)?,
                    "oppositeAvatarUrl": row.get::<_, String>(6)?,
                    "itemId": row.get::<_, Option<String>>(7)?,
                    "itemTitle": row.get::<_, String>(8)?,
                    "itemPrice": item_price_raw.as_deref().map(|s| parse_json_value(s, Value::Null)),
                    "itemPhotoUrl": row.get::<_, String>(10)?,
                    "lastMessagePreview": row.get::<_, String>(11)?,
                    "lastMessageAt": row.get::<_, Option<String>>(12)?,
                    "isUnread": is_unread != 0,
                    "unreadCount": row.get::<_, i64>(14)?,
                    "hasOffer": has_offer != 0,
                    "offerText": row.get::<_, String>(16)?,
                    "observedAt": row.get::<_, String>(17)?,
                    "updatedAt": row.get::<_, String>(18)?,
                }))
            })
            .map_err(storage_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(storage_error)?;

        let items: Vec<Value> = rows
            .into_iter()
            .filter(|item| {
                if let Some(ref p) = platform
                    && item["platformId"].as_str() != Some(p.as_str())
                {
                    return false;
                }
                if let Some(ref a) = account
                    && item["accountId"].as_str() != Some(a.as_str())
                {
                    return false;
                }
                if mode == "unread" && item["isUnread"] != true {
                    return false;
                }
                if mode == "offer" && item["hasOffer"] != true {
                    return false;
                }
                if let Some(ref q) = needle {
                    let hay = format!(
                        "{} {} {}",
                        item["oppositeUserName"].as_str().unwrap_or(""),
                        item["itemTitle"].as_str().unwrap_or(""),
                        item["lastMessagePreview"].as_str().unwrap_or(""),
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

    pub fn storefront_messages(
        &self,
        connection_id: &str,
        platform_id: &str,
        account_id: &str,
        conversation_id: &str,
    ) -> AgentResult<Value> {
        let conn = require_connection_id(connection_id)?;
        let plat = valid_platform_id(platform_id)?;
        let acct = account_id.trim();
        let conv = conversation_id.trim();
        if acct.is_empty() || conv.is_empty() {
            return Err(invalid("Account and conversation identifiers are required"));
        }
        let db = self.open()?;
        let mut stmt = db
            .prepare(
                "SELECT platform_message_id, sender_role, body, attachments_json, offer_json, sent_at, observed_at
                 FROM agent_store_messages
                 WHERE connection_id=?1 AND platform_id=?2 AND account_id=?3 AND platform_conversation_id=?4
                 ORDER BY COALESCE(sent_at, observed_at) ASC
                 LIMIT 200",
            )
            .map_err(storage_error)?;
        let items = stmt
            .query_map([conn, plat.as_str(), acct, conv], |row| {
                let attach_raw: String = row.get(3)?;
                let offer_raw: Option<String> = row.get(4)?;
                Ok(json!({
                    "id": row.get::<_, String>(0)?,
                    "senderRole": row.get::<_, String>(1)?,
                    "body": row.get::<_, String>(2)?,
                    "attachments": parse_json_value(&attach_raw, json!([])),
                    "offer": offer_raw.as_deref().map(|s| parse_json_value(s, Value::Null)),
                    "sentAt": row.get::<_, Option<String>>(5)?,
                    "observedAt": row.get::<_, String>(6)?,
                }))
            })
            .map_err(storage_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(storage_error)?;

        Ok(json!({ "items": items }))
    }
}
