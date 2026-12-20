use rusqlite::{Connection, OptionalExtension, params};
use std::fs;
use std::path::Path;

use super::dto::{
    ASSISTANT_DEFAULT_COMPACTION_RATIO, ASSISTANT_DEFAULT_MAX_STEPS, ASSISTANT_DEFAULT_SHORTCUT,
    AssistantError, AssistantResult, now_ms,
};

pub const ASSISTANT_SCHEMA_VERSION: i64 = 1;

fn tighten_db_permissions(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
}

fn ensure_attachment_name_column(db: &Connection) -> AssistantResult<()> {
    let mut stmt = db
        .prepare("PRAGMA table_info(assistant_attachments)")
        .map_err(|_| AssistantError::new("storage_schema", "无法读取附件表结构"))?;
    let cols: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|_| AssistantError::new("storage_schema", "无法解析附件表结构"))?
        .filter_map(Result::ok)
        .collect();
    if !cols.iter().any(|c| c == "name") {
        db.execute("ALTER TABLE assistant_attachments ADD COLUMN name TEXT", [])
            .map_err(|_| AssistantError::new("storage_schema", "无法升级附件表 name 字段"))?;
    }
    Ok(())
}

fn ensure_settings_voice_columns(db: &Connection) -> AssistantResult<()> {
    let mut stmt = db
        .prepare("PRAGMA table_info(assistant_settings)")
        .map_err(|_| AssistantError::new("storage_schema", "无法读取设置表结构"))?;
    let cols: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|_| AssistantError::new("storage_schema", "无法解析设置表结构"))?
        .filter_map(Result::ok)
        .collect();
    for (col, ddl) in [
        (
            "voice_provider_id",
            "ALTER TABLE assistant_settings ADD COLUMN voice_provider_id TEXT",
        ),
        (
            "voice_model_id",
            "ALTER TABLE assistant_settings ADD COLUMN voice_model_id TEXT",
        ),
        (
            "voice_language",
            "ALTER TABLE assistant_settings ADD COLUMN voice_language TEXT",
        ),
        (
            "voice_auto_send",
            "ALTER TABLE assistant_settings ADD COLUMN voice_auto_send INTEGER NOT NULL DEFAULT 0",
        ),
        (
            "web_search_provider",
            "ALTER TABLE assistant_settings ADD COLUMN web_search_provider TEXT NOT NULL DEFAULT 'builtin'",
        ),
        (
            "web_search_api_key",
            "ALTER TABLE assistant_settings ADD COLUMN web_search_api_key TEXT",
        ),
        (
            "web_search_base_url",
            "ALTER TABLE assistant_settings ADD COLUMN web_search_base_url TEXT",
        ),
        (
            "web_search_proxy_url",
            "ALTER TABLE assistant_settings ADD COLUMN web_search_proxy_url TEXT",
        ),
        (
            "web_fetch_enabled",
            "ALTER TABLE assistant_settings ADD COLUMN web_fetch_enabled INTEGER NOT NULL DEFAULT 1",
        ),
    ] {
        if !cols.iter().any(|c| c == col) {
            db.execute(ddl, [])
                .map_err(|_| AssistantError::new("storage_schema", "无法升级设置表字段"))?;
        }
    }
    Ok(())
}

fn ensure_session_plan_column(db: &Connection) -> AssistantResult<()> {
    let mut stmt = db
        .prepare("PRAGMA table_info(assistant_sessions)")
        .map_err(|_| AssistantError::new("storage_schema", "无法读取会话表结构"))?;
    let cols: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|_| AssistantError::new("storage_schema", "无法解析会话表结构"))?
        .filter_map(Result::ok)
        .collect();
    if !cols.iter().any(|c| c == "plan_json") {
        db.execute(
            "ALTER TABLE assistant_sessions ADD COLUMN plan_json TEXT NOT NULL DEFAULT '[]'",
            [],
        )
        .map_err(|_| AssistantError::new("storage_schema", "无法升级会话表 plan_json 字段"))?;
    }
    Ok(())
}

fn ensure_p1_p2_tables(db: &Connection) -> AssistantResult<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS assistant_memories (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            content TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT 'general',
            tags_json TEXT NOT NULL DEFAULT '[]',
            scope_connection_id TEXT,
            pinned INTEGER NOT NULL DEFAULT 0,
            source TEXT NOT NULL DEFAULT 'user',
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_assistant_memories_pinned
            ON assistant_memories(pinned DESC, updated_at DESC);

        CREATE TABLE IF NOT EXISTS assistant_webhooks (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            kind TEXT NOT NULL,
            url TEXT NOT NULL,
            secret TEXT,
            chat_id TEXT,
            enabled INTEGER NOT NULL DEFAULT 1,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS assistant_schedules (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            prompt TEXT NOT NULL,
            connection_id TEXT,
            schedule_kind TEXT NOT NULL,
            interval_minutes INTEGER,
            daily_time TEXT,
            cron_expr TEXT,
            timezone TEXT,
            webhook_id TEXT,
            notify_condition TEXT NOT NULL DEFAULT 'always',
            enabled INTEGER NOT NULL DEFAULT 1,
            last_run_at INTEGER,
            next_run_at INTEGER,
            last_status TEXT NOT NULL DEFAULT 'idle',
            last_summary TEXT,
            last_session_id TEXT,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_assistant_schedules_due
            ON assistant_schedules(enabled, next_run_at);

        CREATE TABLE IF NOT EXISTS assistant_schedule_runs (
            id TEXT PRIMARY KEY,
            schedule_id TEXT NOT NULL REFERENCES assistant_schedules(id) ON DELETE CASCADE,
            session_id TEXT,
            status TEXT NOT NULL,
            summary TEXT,
            error_message TEXT,
            notified INTEGER NOT NULL DEFAULT 0,
            started_at INTEGER NOT NULL,
            finished_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_assistant_schedule_runs_sched
            ON assistant_schedule_runs(schedule_id, started_at DESC);",
    )
    .map_err(|_| AssistantError::new("storage_schema", "无法升级助手记忆/Webhook/定时任务表"))?;
    Ok(())
}

/// Lightweight per-operation connection once `open_assistant_database` has initialized the file.
pub fn connect_assistant_database(path: &Path) -> AssistantResult<Connection> {
    let db = Connection::open(path)
        .map_err(|_| AssistantError::new("storage_open", "无法打开助手本地数据库"))?;
    db.execute_batch(
        "PRAGMA foreign_keys = ON;
         PRAGMA busy_timeout = 5000;",
    )
    .map_err(|_| AssistantError::new("storage_init", "无法配置助手数据库连接参数"))?;
    Ok(db)
}

pub fn open_assistant_database(path: &Path) -> AssistantResult<Connection> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|_| AssistantError::new("storage_io", "无法创建助手数据目录"))?;
    }
    let db = Connection::open(path)
        .map_err(|_| AssistantError::new("storage_open", "无法打开助手本地数据库"))?;
    tighten_db_permissions(path);

    db.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA foreign_keys = ON;
         PRAGMA busy_timeout = 5000;",
    )
    .map_err(|_| AssistantError::new("storage_init", "无法初始化助手数据库 WAL 模式"))?;

    let existing_version: Option<i64> = db
        .query_row(
            "SELECT value FROM assistant_meta WHERE key = 'schema_version'",
            [],
            |row| row.get(0),
        )
        .optional()
        .unwrap_or(None);

    if let Some(version) = existing_version {
        if version != ASSISTANT_SCHEMA_VERSION {
            return Err(AssistantError::new(
                "schema_version_mismatch",
                format!("助手数据库版本不匹配（期望 {ASSISTANT_SCHEMA_VERSION}，实际 {version}）"),
            ));
        }
        ensure_attachment_name_column(&db)?;
        ensure_settings_voice_columns(&db)?;
        ensure_session_plan_column(&db)?;
        ensure_p1_p2_tables(&db)?;
        return Ok(db);
    }

    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS assistant_meta (
            key TEXT PRIMARY KEY,
            value INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS assistant_providers (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            driver TEXT NOT NULL,
            base_url TEXT,
            api_key TEXT,
            custom_headers_json TEXT NOT NULL DEFAULT '[]',
            proxy_url TEXT,
            models_json TEXT NOT NULL DEFAULT '[]',
            enabled INTEGER NOT NULL DEFAULT 1,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS assistant_settings (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            primary_provider_id TEXT,
            primary_model_id TEXT,
            aux_provider_id TEXT,
            aux_model_id TEXT,
            voice_provider_id TEXT,
            voice_model_id TEXT,
            voice_language TEXT,
            voice_auto_send INTEGER NOT NULL DEFAULT 0,
            web_search_provider TEXT NOT NULL DEFAULT 'builtin',
            web_search_api_key TEXT,
            web_search_base_url TEXT,
            web_search_proxy_url TEXT,
            web_fetch_enabled INTEGER NOT NULL DEFAULT 1,
            approval_mode TEXT NOT NULL DEFAULT 'strict',
            show_floating_button INTEGER NOT NULL DEFAULT 1,
            shortcut TEXT NOT NULL DEFAULT 'Mod+J',
            max_steps_per_run INTEGER NOT NULL DEFAULT 25,
            compaction_threshold_ratio REAL NOT NULL DEFAULT 0.75,
            reasoning_effort TEXT NOT NULL DEFAULT 'medium',
            custom_prompts_json TEXT NOT NULL DEFAULT '[]',
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS assistant_sessions (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            scope_connection_id TEXT,
            active_branch_leaf_id TEXT,
            summary_text TEXT,
            summary_upto_message_id TEXT,
            plan_json TEXT NOT NULL DEFAULT '[]',
            pinned INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS assistant_messages (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL REFERENCES assistant_sessions(id) ON DELETE CASCADE,
            parent_id TEXT,
            role TEXT NOT NULL,
            parts_json TEXT NOT NULL DEFAULT '[]',
            model_id TEXT,
            usage_json TEXT,
            status TEXT NOT NULL,
            error_message TEXT,
            created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_assistant_messages_session
            ON assistant_messages(session_id, created_at);

        CREATE TABLE IF NOT EXISTS assistant_attachments (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL REFERENCES assistant_sessions(id) ON DELETE CASCADE,
            message_id TEXT,
            kind TEXT NOT NULL,
            mime_type TEXT NOT NULL,
            rel_path TEXT NOT NULL,
            byte_size INTEGER NOT NULL,
            width INTEGER,
            height INTEGER,
            name TEXT,
            created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_assistant_attachments_session
            ON assistant_attachments(session_id);

        CREATE TABLE IF NOT EXISTS assistant_approvals (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL REFERENCES assistant_sessions(id) ON DELETE CASCADE,
            message_id TEXT NOT NULL,
            run_id TEXT NOT NULL,
            tool_call_id TEXT NOT NULL,
            tool_name TEXT NOT NULL,
            risk_level TEXT NOT NULL,
            operation_id TEXT NOT NULL UNIQUE,
            connection_id TEXT,
            title TEXT NOT NULL,
            description TEXT NOT NULL,
            warning TEXT,
            items_json TEXT NOT NULL DEFAULT '[]',
            args_json TEXT NOT NULL DEFAULT '{}',
            state TEXT NOT NULL,
            decision_note TEXT,
            decided_at INTEGER,
            created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_assistant_approvals_session
            ON assistant_approvals(session_id, state);

        CREATE TABLE IF NOT EXISTS assistant_mcp_servers (
            id TEXT PRIMARY KEY,
            slug TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            transport TEXT NOT NULL,
            command TEXT,
            args_json TEXT NOT NULL DEFAULT '[]',
            cwd TEXT,
            env_json TEXT NOT NULL DEFAULT '[]',
            url TEXT,
            headers_json TEXT NOT NULL DEFAULT '[]',
            enabled INTEGER NOT NULL DEFAULT 0,
            trust_readonly_annotations INTEGER NOT NULL DEFAULT 0,
            tool_overrides_json TEXT NOT NULL DEFAULT '{}',
            timeout_ms INTEGER NOT NULL DEFAULT 30000,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS assistant_audit_logs (
            id TEXT PRIMARY KEY,
            session_id TEXT,
            run_id TEXT,
            tool_name TEXT NOT NULL,
            source TEXT NOT NULL,
            connection_id TEXT,
            operation_id TEXT,
            approval_id TEXT,
            redacted_args_json TEXT NOT NULL DEFAULT '{}',
            outcome TEXT NOT NULL,
            duration_ms INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_assistant_audit_created
            ON assistant_audit_logs(created_at);",
    )
    .map_err(|_| AssistantError::new("storage_schema", "无法创建助手数据库表结构"))?;

    ensure_p1_p2_tables(&db)?;

    let now = now_ms();
    db.execute(
        "INSERT OR IGNORE INTO assistant_meta (key, value) VALUES ('schema_version', ?1)",
        params![ASSISTANT_SCHEMA_VERSION],
    )
    .map_err(|_| AssistantError::new("storage_schema", "无法写入助手数据库版本号"))?;

    db.execute(
        "INSERT OR IGNORE INTO assistant_settings (
            id, approval_mode, show_floating_button, shortcut,
            max_steps_per_run, compaction_threshold_ratio, reasoning_effort,
            custom_prompts_json, updated_at
        ) VALUES (1, 'strict', 1, ?1, ?2, ?3, 'medium', '[]', ?4)",
        params![
            ASSISTANT_DEFAULT_SHORTCUT,
            ASSISTANT_DEFAULT_MAX_STEPS as i64,
            ASSISTANT_DEFAULT_COMPACTION_RATIO,
            now
        ],
    )
    .map_err(|_| AssistantError::new("storage_schema", "无法写入助手默认配置"))?;

    tighten_db_permissions(path);
    Ok(db)
}
