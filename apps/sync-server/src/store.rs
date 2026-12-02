//! SQLite WAL persistence engine for `raccoon-sync-server`.
//!
//! Owns a single `sync.sqlite` database alongside `server.key` (`Vault`):
//! - Universal `(space, namespace, collection, id)` records with optimistic `revision`,
//!   per-space monotonic `seq` changefeed cursors, and tombstones / Team Trash.
//! - Explicit `record_blob_refs` dependency tracking so active or trashed records protect
//!   their attached blobs (`cas` attachments and named streams) from garbage collection.
//! - Generalized exclusive device `leases` across any `(space, namespace, collection, id)`.
//! - Chunked streaming `blobs` (`512 KiB` AES-256-GCM chunks with sequence + end-flag AAD)
//!   supporting both revisioned mutable streams (`session`, `package`, etc.) and deduplicated
//!   content-addressed attachments (`cas` verified by streaming SHA-256).

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::Instant;

use anyhow::{Context, Result, bail};
use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest, Sha256};

use crate::model::{
    ADMIN_ID, BlobMeta, ChangeEntry, ChangeOp, Grant, Lease, ListedRecord, Member, NamespaceStat,
    RecordMeta, RecordSummary, Scope, TrashEntry, admin_grants, core_collections, sort_grants,
};
use crate::vault::Vault;

pub const META_SERVER_NAME: &str = "server_name";
pub const TEAM_SPACE: &str = "team";

/// Size of each encrypted blob chunk in SQLite (`512 KiB`).
pub const CHUNK: usize = 512 * 1024;
/// Number of orphaned chunks deleted per lock acquisition during background GC.
const COLLECT_BATCH: i64 = 16;
/// Grace window (`1 hour`) before an unreferenced CAS blob can be swept, preventing races
/// when a client uploads attachments shortly before committing the referencing record.
const CAS_GRACE_SECS: u64 = 3600;
/// Minimum interval between `last_seen_at` writes per member.
const SEEN_EVERY_SECS: u64 = 60;
/// Warn in logs when the SQLite mutex is held longer than `500 ms`.
const SLOW_HOLD_US: u64 = 500_000;
/// Maximum clock skew accepted for client-supplied `created_at` timestamps (`24 hours`).
const MADE_AHEAD_SECS: i64 = 24 * 3600;

pub fn personal_space(member_id: &str) -> String {
    format!("personal:{member_id}")
}

pub struct Store {
    db: Mutex<Connection>,
    vault: Vault,
    /// Reference counts on `bodies.id` currently being uploaded or streamed out.
    held: Mutex<HashMap<i64, u32>>,
    hold_count: AtomicU64,
    seen: Mutex<HashMap<String, (String, u64)>>,
}

struct Locked<'a> {
    conn: MutexGuard<'a, Connection>,
    since: Instant,
    store: &'a Store,
}

impl std::ops::Deref for Locked<'_> {
    type Target = Connection;
    fn deref(&self) -> &Connection {
        &self.conn
    }
}

impl std::ops::DerefMut for Locked<'_> {
    fn deref_mut(&mut self) -> &mut Connection {
        &mut self.conn
    }
}

impl Drop for Locked<'_> {
    fn drop(&mut self) {
        let us = u64::try_from(self.since.elapsed().as_micros()).unwrap_or(u64::MAX);
        self.store.hold_count.fetch_add(1, Ordering::Relaxed);
        if us > SLOW_HOLD_US {
            tracing::warn!("sync.sqlite lock held for {} ms", us / 1000);
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Writer<'a> {
    pub member_id: &'a str,
    pub device_id: Option<&'a str>,
}

impl Writer<'_> {
    pub fn holds(&self, lease: &Lease) -> bool {
        lease.member_id == self.member_id && self.device_id == Some(lease.device_id.as_str())
    }
}

#[derive(Debug, Clone)]
pub struct RecordWriteFields<'a> {
    pub name: &'a str,
    pub data: &'a [u8],
    pub summary: Option<&'a RecordSummary>,
    pub created_at: Option<i64>,
}

#[derive(Debug, Clone, Default)]
pub struct ListFilter<'a> {
    pub workspace_id: Option<&'a str>,
    pub folder_id: Option<&'a str>,
    pub ids: Option<&'a [String]>,
}

#[derive(Debug, Clone, Default)]
pub struct Standing {
    pub known: bool,
    pub active: bool,
    pub epoch: u64,
    pub grants: Vec<Grant>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Taken {
    pub lease: Lease,
    pub fresh: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReapedLease {
    pub space: String,
    pub namespace: String,
    pub collection: String,
    pub id: String,
    pub lease: Lease,
    pub workspace_id: Option<String>,
    pub folder_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    Leased(Lease),
    Stale { current: u64 },
    BlobStale { current: u64 },
    NoLease,
    HashMismatch,
    Forbidden,
    SwitchedOff,
    Removed,
    Missing,
    InTrash(Box<TrashEntry>),
    AlreadyExists,
}

/// Active streaming upload state writing 512 KiB sealed chunks into `chunks`.
pub struct Upload {
    pub body: i64,
    aad: String,
    next: u64,
    pub size: u64,
    hasher: Sha256,
    sha256_done: Option<String>,
}

impl Upload {
    pub fn sha256_hex(&self) -> Option<&str> {
        self.sha256_done.as_deref()
    }
}

/// Handle to an immutable `bodies` row held open during a streaming HTTP response.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BodyRef {
    pub body: i64,
    pub size: u64,
    aad: String,
}

impl BodyRef {
    pub fn chunks(&self) -> u64 {
        self.size.div_ceil(CHUNK as u64).max(1)
    }
}

// ---- Context-bound AEAD AAD builders ----

fn record_aad(space: &str, namespace: &str, collection: &str, id: &str) -> String {
    format!("record:{space}:{namespace}:{collection}:{id}")
}

fn summary_aad(space: &str, namespace: &str, collection: &str, id: &str) -> String {
    format!("summary:{space}:{namespace}:{collection}:{id}")
}

fn blob_aad(space: &str, namespace: &str, kind: &str, id: &str) -> String {
    if kind == "cas" {
        // CAS blobs bind to their content digest + namespace so moving/deduplicating across spaces
        // or checking integrity stays unambiguous while remaining bound to the namespace.
        format!("cas:{namespace}:{id}")
    } else {
        format!("blob:{space}:{namespace}:{kind}:{id}")
    }
}

fn chunk_aad(base_aad: &str, body: i64, seq: u64, last: bool) -> String {
    format!("{base_aad}#{body}.{seq}{}", if last { ".end" } else { "" })
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Monotonic-anchored lease clock immune to wall-clock jumps.
fn lease_now() -> u64 {
    static START: std::sync::OnceLock<(std::time::Duration, Instant)> = std::sync::OnceLock::new();
    let (wall, at) = START.get_or_init(|| {
        let wall = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default();
        (wall, Instant::now())
    });
    (*wall + at.elapsed()).as_secs()
}

fn made_at(asked: Option<i64>, ts: u64) -> Option<u64> {
    asked
        .filter(|&t| t > 0 && t <= ts as i64 + MADE_AHEAD_SECS)
        .map(|t| t as u64)
}

fn check_base(base: Option<u64>, current: u64) -> std::result::Result<(), Refusal> {
    match base {
        Some(b) if b != current => Err(Refusal::Stale { current }),
        _ => Ok(()),
    }
}

fn check_blob_base(base: Option<u64>, current: u64) -> std::result::Result<(), Refusal> {
    match base {
        Some(b) if b != current => Err(Refusal::BlobStale { current }),
        _ => Ok(()),
    }
}

fn next_seq(db: &Connection, space: &str) -> Result<u64> {
    db.execute(
        "INSERT INTO space_sequences(space, seq) VALUES (?1, 1)
         ON CONFLICT(space) DO UPDATE SET seq = space_sequences.seq + 1",
        params![space],
    )?;
    let seq: i64 = db.query_row(
        "SELECT seq FROM space_sequences WHERE space = ?1",
        params![space],
        |r| r.get(0),
    )?;
    Ok(seq as u64)
}

fn space_seq_in(db: &Connection, space: &str) -> Result<u64> {
    let seq: Option<i64> = db
        .query_row(
            "SELECT seq FROM space_sequences WHERE space = ?1",
            params![space],
            |r| r.get(0),
        )
        .optional()?;
    Ok(seq.unwrap_or(0) as u64)
}

fn primary_blob_kind(namespace: &str, collection: &str) -> Option<&'static str> {
    match (namespace, collection) {
        ("core", core_collections::PROFILES) => Some("session"),
        ("core", core_collections::EXTENSIONS) => Some("package"),
        _ => None,
    }
}

#[cfg(unix)]
fn keep_private(db: &Path) -> Result<()> {
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
    std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .mode(0o600)
        .open(db)
        .with_context(|| format!("create {}", db.display()))?;
    for suffix in ["", "-wal", "-shm"] {
        let mut p = db.as_os_str().to_owned();
        p.push(suffix);
        let p = std::path::PathBuf::from(p);
        match std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o600)) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e).with_context(|| format!("restrict {}", p.display())),
        }
    }
    Ok(())
}

#[cfg(not(unix))]
fn keep_private(_db: &Path) -> Result<()> {
    Ok(())
}

const MEMBER_COLUMNS: &str = "id, name, active, created_at, epoch, last_seen_at";

fn member_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Member> {
    Ok(Member {
        id: r.get(0)?,
        name: r.get(1)?,
        active: r.get::<_, i64>(2)? != 0,
        created_at: r.get::<_, i64>(3)? as u64,
        epoch: r.get::<_, i64>(4)? as u64,
        last_seen_at: r.get::<_, Option<i64>>(5)?.map(|t| t as u64),
    })
}

fn grants_in(db: &Connection, member_id: &str) -> Result<Vec<Grant>> {
    let mut q = db.prepare("SELECT scope_json, action, allow FROM grants WHERE member_id = ?1")?;
    let rows = q
        .query_map(params![member_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)? != 0,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut out = Vec::with_capacity(rows.len());
    for (scope_json, action_raw, allow) in rows {
        let scope: Scope = serde_json::from_str(&scope_json).context("corrupt grant scope")?;
        let action = serde_json::from_value(serde_json::Value::String(action_raw))
            .context("corrupt grant action")?;
        out.push(Grant {
            scope,
            action,
            allow,
        });
    }
    sort_grants(&mut out);
    Ok(out)
}

fn standing_in(db: &Connection, member_id: &str) -> Result<Standing> {
    if member_id == ADMIN_ID {
        return Ok(Standing {
            known: true,
            active: true,
            epoch: 1,
            grants: admin_grants(),
        });
    }
    let row: Option<(i64, i64)> = db
        .query_row(
            "SELECT active, epoch FROM members WHERE id = ?1",
            params![member_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    match row {
        None => Ok(Standing::default()),
        Some((active, epoch)) => Ok(Standing {
            known: true,
            active: active != 0,
            epoch: epoch as u64,
            grants: grants_in(db, member_id)?,
        }),
    }
}

fn live_lease_in(
    db: &Connection,
    space: &str,
    namespace: &str,
    collection: &str,
    id: &str,
) -> Result<Option<Lease>> {
    Ok(db
        .query_row(
            "SELECT member_id, device_id, device_name, acquired_at, expires_at
             FROM leases
             WHERE space = ?1 AND namespace = ?2 AND collection = ?3 AND id = ?4 AND expires_at > ?5",
            params![space, namespace, collection, id, lease_now() as i64],
            |r| {
                Ok(Lease {
                    member_id: r.get(0)?,
                    device_id: r.get(1)?,
                    device_name: r.get(2)?,
                    acquired_at: r.get::<_, i64>(3)? as u64,
                    expires_at: r.get::<_, i64>(4)? as u64,
                })
            },
        )
        .optional()?)
}

fn acquire_lease_in(
    db: &Connection,
    space: &str,
    namespace: &str,
    collection: &str,
    id: &str,
    member_id: &str,
    device_id: &str,
    device_name: &str,
    ttl_secs: u64,
) -> Result<std::result::Result<Taken, Lease>> {
    if let Some(held) = live_lease_in(db, space, namespace, collection, id)?
        && !(held.member_id == member_id && held.device_id == device_id)
    {
        return Ok(Err(held));
    }
    let t = lease_now();
    let renewing: Option<u64> = db
        .query_row(
            "SELECT acquired_at FROM leases
             WHERE space = ?1 AND namespace = ?2 AND collection = ?3 AND id = ?4
               AND member_id = ?5 AND device_id = ?6 AND expires_at > ?7",
            params![
                space, namespace, collection, id, member_id, device_id, t as i64
            ],
            |r| r.get::<_, i64>(0),
        )
        .optional()?
        .map(|v| v as u64);
    let acquired = renewing.unwrap_or(t);
    let lease = Lease {
        member_id: member_id.into(),
        device_id: device_id.into(),
        device_name: device_name.into(),
        acquired_at: acquired,
        expires_at: t.saturating_add(ttl_secs),
    };
    db.execute(
        "INSERT INTO leases(space, namespace, collection, id, member_id, device_id, device_name, acquired_at, expires_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(space, namespace, collection, id) DO UPDATE SET
            member_id = excluded.member_id,
            device_id = excluded.device_id,
            device_name = excluded.device_name,
            acquired_at = excluded.acquired_at,
            expires_at = excluded.expires_at",
        params![
            space,
            namespace,
            collection,
            id,
            member_id,
            device_id,
            device_name,
            lease.acquired_at as i64,
            lease.expires_at as i64
        ],
    )?;
    Ok(Ok(Taken {
        lease,
        fresh: renewing.is_none(),
    }))
}

fn replace_blob_refs_in(
    db: &Connection,
    space: &str,
    namespace: &str,
    collection: &str,
    record_id: &str,
    summary: &RecordSummary,
) -> Result<()> {
    db.execute(
        "DELETE FROM record_blob_refs
         WHERE space = ?1 AND namespace = ?2 AND collection = ?3 AND record_id = ?4",
        params![space, namespace, collection, record_id],
    )?;
    for blob in &summary.blobs {
        db.execute(
            "INSERT OR IGNORE INTO record_blob_refs(space, namespace, collection, record_id, blob_kind, blob_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![space, namespace, collection, record_id, &blob.kind, &blob.id],
        )?;
    }
    Ok(())
}

fn clear_blob_refs_in(
    db: &Connection,
    space: &str,
    namespace: &str,
    collection: &str,
    record_id: &str,
) -> Result<()> {
    db.execute(
        "DELETE FROM record_blob_refs
         WHERE space = ?1 AND namespace = ?2 AND collection = ?3 AND record_id = ?4",
        params![space, namespace, collection, record_id],
    )?;
    Ok(())
}

fn blob_meta_in(
    db: &Connection,
    space: &str,
    namespace: &str,
    kind: &str,
    id: &str,
) -> Result<Option<(BlobMeta, i64)>> {
    Ok(db
        .query_row(
            "SELECT kind, id, rev, size, sha256, seq, updated_at, updated_by, body
             FROM blobs
             WHERE space = ?1 AND namespace = ?2 AND kind = ?3 AND id = ?4",
            params![space, namespace, kind, id],
            |r| {
                let meta = BlobMeta {
                    kind: r.get(0)?,
                    id: r.get(1)?,
                    rev: r.get::<_, i64>(2)? as u64,
                    size: r.get::<_, i64>(3)? as u64,
                    sha256: r.get(4)?,
                    seq: r.get::<_, i64>(5)? as u64,
                    updated_at: r.get::<_, i64>(6)? as u64,
                    updated_by: r.get(7)?,
                };
                Ok((meta, r.get::<_, i64>(8)?))
            },
        )
        .optional()?)
}

type RawRecordRow = (
    RecordMeta,
    Option<Vec<u8>>,
    Option<i64>,
    Option<String>,
    String,
    String,
);

const RECORD_COLS: &str = "namespace, collection, id, name, revision, seq, created_at, updated_at,
                           updated_by, updated_device, summary_sealed, deleted_at, deleted_by,
                           workspace_id, folder_id";

fn raw_record_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<RawRecordRow> {
    let meta = RecordMeta {
        namespace: r.get(0)?,
        collection: r.get(1)?,
        id: r.get(2)?,
        name: r.get(3)?,
        revision: r.get::<_, i64>(4)? as u64,
        seq: r.get::<_, i64>(5)? as u64,
        created_at: r.get::<_, i64>(6)? as u64,
        updated_at: r.get::<_, i64>(7)? as u64,
        updated_by: r.get(8)?,
        updated_device: r.get(9)?,
    };
    Ok((
        meta,
        r.get(10)?,
        r.get(11)?,
        r.get(12)?,
        r.get(13)?,
        r.get(14)?,
    ))
}

fn load_raw_record(
    db: &Connection,
    space: &str,
    namespace: &str,
    collection: &str,
    id: &str,
) -> Result<Option<RawRecordRow>> {
    let sql = format!(
        "SELECT {RECORD_COLS} FROM records
         WHERE space = ?1 AND namespace = ?2 AND collection = ?3 AND id = ?4"
    );
    Ok(db
        .query_row(
            &sql,
            params![space, namespace, collection, id],
            raw_record_row,
        )
        .optional()?)
}

impl Store {
    pub fn open(path: &Path, vault: Vault) -> Result<Self> {
        keep_private(path)?;
        let db = Connection::open(path).with_context(|| format!("open {}", path.display()))?;
        db.pragma_update(None, "journal_mode", "WAL")?;
        db.pragma_update(None, "journal_size_limit", 64 * 1024 * 1024)?;
        db.pragma_update(None, "foreign_keys", "ON")?;
        let s = Store::with(db, vault);
        s.migrate()?;
        Ok(s)
    }

    #[cfg(test)]
    pub fn open_memory() -> Result<Self> {
        let db = Connection::open_in_memory()?;
        db.pragma_update(None, "foreign_keys", "ON")?;
        let s = Store::with(db, Vault::for_tests());
        s.migrate()?;
        Ok(s)
    }

    fn with(db: Connection, vault: Vault) -> Self {
        Store {
            db: Mutex::new(db),
            vault,
            held: Mutex::default(),
            hold_count: AtomicU64::new(0),
            seen: Mutex::default(),
        }
    }

    fn lock(&self) -> Locked<'_> {
        let conn = self.db.lock().unwrap_or_else(|e| e.into_inner());
        Locked {
            conn,
            since: Instant::now(),
            store: self,
        }
    }

    fn hold_body(&self, body: i64) {
        let mut g = self.held.lock().unwrap_or_else(|e| e.into_inner());
        *g.entry(body).or_insert(0) += 1;
    }

    pub fn let_go(&self, body: i64) {
        let mut g = self.held.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(n) = g.get_mut(&body) {
            if *n <= 1 {
                g.remove(&body);
            } else {
                *n -= 1;
            }
        }
    }

    fn migrate(&self) -> Result<()> {
        let mut db = self.lock();
        let tx = db.transaction()?;
        tx.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS meta (
                key   TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS space_sequences (
                space TEXT PRIMARY KEY,
                seq   INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS members (
                id           TEXT PRIMARY KEY,
                name         TEXT NOT NULL,
                token_hash   TEXT NOT NULL UNIQUE,
                active       INTEGER NOT NULL DEFAULT 1,
                created_at   INTEGER NOT NULL,
                epoch        INTEGER NOT NULL DEFAULT 1,
                last_seen_at INTEGER
            );

            CREATE TABLE IF NOT EXISTS replaced_tokens (
                token_hash  TEXT PRIMARY KEY,
                member_id   TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
                replaced_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS grants (
                member_id  TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
                scope_json TEXT NOT NULL,
                action     TEXT NOT NULL,
                allow      INTEGER NOT NULL,
                PRIMARY KEY (member_id, scope_json, action)
            );

            CREATE TABLE IF NOT EXISTS records (
                space          TEXT NOT NULL,
                namespace      TEXT NOT NULL,
                collection     TEXT NOT NULL,
                id             TEXT NOT NULL,
                name           TEXT NOT NULL DEFAULT '',
                workspace_id   TEXT NOT NULL DEFAULT '',
                folder_id      TEXT NOT NULL DEFAULT '',
                schema_version INTEGER NOT NULL DEFAULT 1,
                content_hash   TEXT NOT NULL DEFAULT '',
                revision       INTEGER NOT NULL DEFAULT 1,
                seq            INTEGER NOT NULL,
                created_at     INTEGER NOT NULL,
                updated_at     INTEGER NOT NULL,
                updated_by     TEXT NOT NULL,
                updated_device TEXT,
                deleted_at     INTEGER,
                deleted_by     TEXT,
                summary_sealed BLOB,
                data_sealed    BLOB,
                PRIMARY KEY (space, namespace, collection, id)
            );
            CREATE INDEX IF NOT EXISTS records_space_seq ON records(space, seq);
            CREATE INDEX IF NOT EXISTS records_space_ns_col ON records(space, namespace, collection, deleted_at);
            CREATE INDEX IF NOT EXISTS records_workspace ON records(space, workspace_id) WHERE workspace_id <> '';
            CREATE INDEX IF NOT EXISTS records_deleted_at ON records(space, deleted_at) WHERE deleted_at IS NOT NULL;

            CREATE TABLE IF NOT EXISTS record_blob_refs (
                space      TEXT NOT NULL,
                namespace  TEXT NOT NULL,
                collection TEXT NOT NULL,
                record_id  TEXT NOT NULL,
                blob_kind  TEXT NOT NULL,
                blob_id    TEXT NOT NULL,
                PRIMARY KEY (space, namespace, collection, record_id, blob_kind, blob_id)
            );
            CREATE INDEX IF NOT EXISTS record_blob_refs_target
                ON record_blob_refs(space, namespace, blob_kind, blob_id);

            CREATE TABLE IF NOT EXISTS leases (
                space       TEXT NOT NULL,
                namespace   TEXT NOT NULL,
                collection  TEXT NOT NULL,
                id          TEXT NOT NULL,
                member_id   TEXT NOT NULL,
                device_id   TEXT NOT NULL,
                device_name TEXT NOT NULL,
                acquired_at INTEGER NOT NULL,
                expires_at  INTEGER NOT NULL,
                PRIMARY KEY (space, namespace, collection, id)
            );
            CREATE INDEX IF NOT EXISTS leases_expires ON leases(expires_at);

            CREATE TABLE IF NOT EXISTS blobs (
                space      TEXT NOT NULL,
                namespace  TEXT NOT NULL,
                kind       TEXT NOT NULL,
                id         TEXT NOT NULL,
                rev        INTEGER NOT NULL,
                size       INTEGER NOT NULL,
                sha256     TEXT NOT NULL,
                seq        INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                updated_by TEXT NOT NULL,
                body       INTEGER NOT NULL,
                PRIMARY KEY (space, namespace, kind, id)
            );
            CREATE INDEX IF NOT EXISTS blobs_body ON blobs(body);
            CREATE INDEX IF NOT EXISTS blobs_space_seq ON blobs(space, seq);

            CREATE TABLE IF NOT EXISTS bodies (
                id         INTEGER PRIMARY KEY AUTOINCREMENT,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS chunks (
                body   INTEGER NOT NULL,
                seq    INTEGER NOT NULL,
                sealed BLOB NOT NULL,
                PRIMARY KEY (body, seq)
            );
            "#,
        )?;
        tx.commit()?;
        Ok(())
    }

    fn open_summary(
        &self,
        space: &str,
        namespace: &str,
        collection: &str,
        id: &str,
        sealed: Option<&[u8]>,
    ) -> Result<RecordSummary> {
        match sealed {
            None => Ok(RecordSummary::default()),
            Some(bytes) => {
                let plain = self
                    .vault
                    .open(&summary_aad(space, namespace, collection, id), bytes)?;
                serde_json::from_slice(&plain).context("corrupt stored RecordSummary")
            }
        }
    }

    // ---- Meta & Sequence ----

    pub fn meta_get(&self, key: &str) -> Result<Option<String>> {
        let db = self.lock();
        Ok(db
            .query_row("SELECT value FROM meta WHERE key = ?1", params![key], |r| {
                r.get(0)
            })
            .optional()?)
    }

    pub fn meta_set_all(&self, rows: &[(&str, &str)]) -> Result<()> {
        let mut db = self.lock();
        let tx = db.transaction()?;
        for (key, value) in rows {
            tx.execute(
                "INSERT INTO meta(key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn space_seq(&self, space: &str) -> Result<u64> {
        space_seq_in(&self.lock(), space)
    }

    // ---- Members & Grants ----

    pub fn add_member(&self, id: &str, name: &str, token_hash: &str) -> Result<Member> {
        if id == ADMIN_ID {
            bail!("{ADMIN_ID} is reserved for the admin principal");
        }
        let db = self.lock();
        let created = now();
        db.execute(
            "INSERT INTO members(id, name, token_hash, active, created_at, epoch)
             VALUES (?1, ?2, ?3, 1, ?4, 1)",
            params![id, name, token_hash, created as i64],
        )?;
        Ok(Member {
            id: id.into(),
            name: name.into(),
            active: true,
            created_at: created,
            epoch: 1,
            last_seen_at: None,
        })
    }

    pub fn member_by_token_hash(&self, token_hash: &str) -> Result<Option<Member>> {
        let db = self.lock();
        let sql = format!("SELECT {MEMBER_COLUMNS} FROM members WHERE token_hash = ?1");
        Ok(db
            .query_row(&sql, params![token_hash], member_row)
            .optional()?)
    }

    pub fn token_hashes(&self) -> Result<Vec<String>> {
        let db = self.lock();
        let mut q = db.prepare(
            "SELECT token_hash FROM members UNION ALL SELECT token_hash FROM replaced_tokens",
        )?;
        let rows = q
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    pub fn token_replaced(&self, token_hash: &str) -> Result<bool> {
        let db = self.lock();
        Ok(db
            .query_row(
                "SELECT 1 FROM replaced_tokens WHERE token_hash = ?1",
                params![token_hash],
                |_| Ok(()),
            )
            .optional()?
            .is_some())
    }

    pub fn reissue_token(&self, id: &str, new_hash: &str) -> Result<Option<Member>> {
        let mut db = self.lock();
        let tx = db.transaction()?;
        let old: Option<String> = tx
            .query_row(
                "SELECT token_hash FROM members WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(old) = old else { return Ok(None) };
        tx.execute(
            "INSERT OR REPLACE INTO replaced_tokens(token_hash, member_id, replaced_at)
             VALUES (?1, ?2, ?3)",
            params![old, id, now() as i64],
        )?;
        tx.execute(
            "UPDATE members SET token_hash = ?2, last_seen_at = NULL WHERE id = ?1",
            params![id, new_hash],
        )?;
        let sql = format!("SELECT {MEMBER_COLUMNS} FROM members WHERE id = ?1");
        let m = tx.query_row(&sql, params![id], member_row).optional()?;
        tx.commit()?;
        self.seen
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(id);
        Ok(m)
    }

    pub fn members_with_grants(&self) -> Result<Vec<(Member, Vec<Grant>)>> {
        let db = self.lock();
        let mut q = db.prepare(&format!(
            "SELECT {MEMBER_COLUMNS} FROM members ORDER BY created_at"
        ))?;
        let members = q
            .query_map([], member_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut out = Vec::with_capacity(members.len());
        for m in members {
            let g = grants_in(&db, &m.id)?;
            out.push((m, g));
        }
        Ok(out)
    }

    pub fn grants_of(&self, member_id: &str) -> Result<Vec<Grant>> {
        grants_in(&self.lock(), member_id)
    }

    pub fn standing(&self, member_id: &str) -> Result<Standing> {
        standing_in(&self.lock(), member_id)
    }

    pub fn set_grants(&self, member_id: &str, grants: &[Grant]) -> Result<Option<u64>> {
        let mut db = self.lock();
        let tx = db.transaction()?;
        let exists: bool = tx
            .query_row(
                "SELECT 1 FROM members WHERE id = ?1",
                params![member_id],
                |_| Ok(true),
            )
            .optional()?
            .unwrap_or(false);
        if !exists {
            return Ok(None);
        }
        tx.execute(
            "DELETE FROM grants WHERE member_id = ?1",
            params![member_id],
        )?;
        for g in grants {
            let scope_json = serde_json::to_string(&g.scope)?;
            let action = match serde_json::to_value(g.action)? {
                serde_json::Value::String(s) => s,
                other => bail!("unexpected action serialization: {other}"),
            };
            tx.execute(
                "INSERT INTO grants(member_id, scope_json, action, allow)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(member_id, scope_json, action)
                 DO UPDATE SET allow = MIN(allow, excluded.allow)",
                params![member_id, scope_json, action, g.allow as i64],
            )?;
        }
        tx.execute(
            "UPDATE members SET epoch = epoch + 1 WHERE id = ?1",
            params![member_id],
        )?;
        let epoch: i64 = tx.query_row(
            "SELECT epoch FROM members WHERE id = ?1",
            params![member_id],
            |r| r.get(0),
        )?;
        tx.commit()?;
        Ok(Some(epoch as u64))
    }

    pub fn set_member_active(
        &self,
        id: &str,
        active: bool,
    ) -> Result<Option<(Member, Vec<ReapedLease>)>> {
        let mut db = self.lock();
        let tx = db.transaction()?;
        let n = tx.execute(
            "UPDATE members SET active = ?2, epoch = epoch + 1 WHERE id = ?1",
            params![id, active as i64],
        )?;
        if n == 0 {
            return Ok(None);
        }
        let freed = if !active {
            free_member_leases(&tx, id)?
        } else {
            Vec::new()
        };
        let sql = format!("SELECT {MEMBER_COLUMNS} FROM members WHERE id = ?1");
        let m = tx.query_row(&sql, params![id], member_row)?;
        tx.commit()?;
        Ok(Some((m, freed)))
    }

    pub fn delete_member(&self, id: &str) -> Result<Option<Vec<ReapedLease>>> {
        let mut db = self.lock();
        let tx = db.transaction()?;
        let freed = free_member_leases(&tx, id)?;
        let gone = tx.execute("DELETE FROM members WHERE id = ?1", params![id])? > 0;
        tx.commit()?;
        self.seen
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(id);
        Ok(gone.then_some(freed))
    }

    pub fn seen(&self, member_id: &str, token_hash: &str) -> Result<()> {
        let at = now();
        {
            let mut seen = self.seen.lock().unwrap_or_else(|e| e.into_inner());
            if seen
                .get(member_id)
                .is_some_and(|(h, last)| h == token_hash && last.abs_diff(at) < SEEN_EVERY_SECS)
            {
                return Ok(());
            }
            seen.insert(member_id.to_owned(), (token_hash.to_owned(), at));
        }
        self.lock().execute(
            "UPDATE members SET last_seen_at = ?2 WHERE id = ?1 AND token_hash = ?3",
            params![member_id, at as i64, token_hash],
        )?;
        Ok(())
    }

    // ---- Universal Records ----

    pub fn record_summary_meta(
        &self,
        space: &str,
        namespace: &str,
        collection: &str,
        id: &str,
    ) -> Result<Option<(RecordMeta, RecordSummary)>> {
        let raw = {
            let db = self.lock();
            load_raw_record(&db, space, namespace, collection, id)?
        };
        let Some((meta, summary_sealed, deleted_at, _, _, _)) = raw else {
            return Ok(None);
        };
        if deleted_at.is_some() {
            return Ok(None);
        }
        let summary =
            self.open_summary(space, namespace, collection, id, summary_sealed.as_deref())?;
        Ok(Some((meta, summary)))
    }

    pub fn list_records(
        &self,
        space: &str,
        namespace: &str,
        collection: &str,
        filter: &ListFilter<'_>,
    ) -> Result<Vec<ListedRecord>> {
        if filter.ids.is_some_and(|ids| ids.is_empty()) {
            return Ok(Vec::new());
        }
        let primary_kind = primary_blob_kind(namespace, collection);
        let (rows, leases, primary_blobs) = {
            let db = self.lock();
            let mut sql = format!(
                "SELECT {RECORD_COLS} FROM records
                 WHERE space = ? AND namespace = ? AND collection = ? AND deleted_at IS NULL"
            );
            let mut args: Vec<String> = vec![
                space.to_owned(),
                namespace.to_owned(),
                collection.to_owned(),
            ];
            if let Some(ws) = filter.workspace_id.filter(|s| !s.is_empty()) {
                sql.push_str(" AND workspace_id = ?");
                args.push(ws.to_owned());
            }
            if let Some(folder) = filter.folder_id {
                sql.push_str(" AND folder_id = ?");
                args.push(folder.to_owned());
            }
            if let Some(ids) = filter.ids {
                sql.push_str(&format!(" AND id IN ({})", vec!["?"; ids.len()].join(", ")));
                args.extend(ids.iter().cloned());
            }
            sql.push_str(" ORDER BY name, id");
            let mut q = db.prepare(&sql)?;
            let rows = q
                .query_map(rusqlite::params_from_iter(args.iter()), raw_record_row)?
                .collect::<rusqlite::Result<Vec<_>>>()?;

            let mut lq = db.prepare(
                "SELECT id, member_id, device_id, device_name, acquired_at, expires_at
                 FROM leases
                 WHERE space = ?1 AND namespace = ?2 AND collection = ?3 AND expires_at > ?4",
            )?;
            let leases: HashMap<String, Lease> = lq
                .query_map(
                    params![space, namespace, collection, lease_now() as i64],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            Lease {
                                member_id: r.get(1)?,
                                device_id: r.get(2)?,
                                device_name: r.get(3)?,
                                acquired_at: r.get::<_, i64>(4)? as u64,
                                expires_at: r.get::<_, i64>(5)? as u64,
                            },
                        ))
                    },
                )?
                .collect::<rusqlite::Result<_>>()?;

            let primary_blobs: HashMap<String, BlobMeta> = if let Some(kind) = primary_kind {
                let mut bq = db.prepare(
                    "SELECT id, rev, size, sha256, seq, updated_at, updated_by
                     FROM blobs WHERE space = ?1 AND namespace = ?2 AND kind = ?3",
                )?;
                bq.query_map(params![space, namespace, kind], |r| {
                    let id: String = r.get(0)?;
                    Ok((
                        id.clone(),
                        BlobMeta {
                            kind: kind.into(),
                            id,
                            rev: r.get::<_, i64>(1)? as u64,
                            size: r.get::<_, i64>(2)? as u64,
                            sha256: r.get(3)?,
                            seq: r.get::<_, i64>(4)? as u64,
                            updated_at: r.get::<_, i64>(5)? as u64,
                            updated_by: r.get(6)?,
                        },
                    ))
                })?
                .collect::<rusqlite::Result<_>>()?
            } else {
                HashMap::new()
            };
            (rows, leases, primary_blobs)
        };

        let mut out = Vec::with_capacity(rows.len());
        for (meta, summary_sealed, _, _, _, _) in rows {
            let summary = self.open_summary(
                space,
                &meta.namespace,
                &meta.collection,
                &meta.id,
                summary_sealed.as_deref(),
            )?;
            let open_on = leases.get(&meta.id).cloned();
            let primary_blob = primary_blobs.get(&meta.id).cloned();
            out.push(ListedRecord {
                meta,
                summary,
                open_on,
                primary_blob,
            });
        }
        Ok(out)
    }

    pub fn get_record(
        &self,
        space: &str,
        namespace: &str,
        collection: &str,
        id: &str,
    ) -> Result<Option<(ListedRecord, Vec<u8>)>> {
        let (raw, lease, primary_blob, data_sealed) = {
            let db = self.lock();
            let Some(raw) = load_raw_record(&db, space, namespace, collection, id)? else {
                return Ok(None);
            };
            if raw.2.is_some() {
                return Ok(None);
            }
            let data_sealed: Option<Vec<u8>> = db
                .query_row(
                    "SELECT data_sealed FROM records
                     WHERE space = ?1 AND namespace = ?2 AND collection = ?3 AND id = ?4",
                    params![space, namespace, collection, id],
                    |r| r.get(0),
                )
                .optional()?
                .flatten();
            let Some(data_sealed) = data_sealed else {
                return Ok(None);
            };
            let lease = live_lease_in(&db, space, namespace, collection, id)?;
            let primary_blob = match primary_blob_kind(namespace, collection) {
                Some(kind) => blob_meta_in(&db, space, namespace, kind, id)?.map(|(m, _)| m),
                None => None,
            };
            (raw, lease, primary_blob, data_sealed)
        };
        let (meta, summary_sealed, _, _, _, _) = raw;
        let summary =
            self.open_summary(space, namespace, collection, id, summary_sealed.as_deref())?;
        let data = self
            .vault
            .open(&record_aad(space, namespace, collection, id), &data_sealed)?;
        Ok(Some((
            ListedRecord {
                meta,
                summary,
                open_on: lease,
                primary_blob,
            },
            data,
        )))
    }

    pub fn batch_get_records(
        &self,
        space: &str,
        namespace: &str,
        collection: &str,
        ids: &[String],
    ) -> Result<Vec<(ListedRecord, Vec<u8>)>> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let listed = self.list_records(
            space,
            namespace,
            collection,
            &ListFilter {
                ids: Some(ids),
                ..ListFilter::default()
            },
        )?;
        let sealed_map: HashMap<String, Vec<u8>> = {
            let db = self.lock();
            let mut sql = String::from(
                "SELECT id, data_sealed FROM records
                 WHERE space = ? AND namespace = ? AND collection = ? AND deleted_at IS NULL",
            );
            sql.push_str(&format!(" AND id IN ({})", vec!["?"; ids.len()].join(", ")));
            let mut args = vec![
                space.to_owned(),
                namespace.to_owned(),
                collection.to_owned(),
            ];
            args.extend(ids.iter().cloned());
            let mut q = db.prepare(&sql)?;
            q.query_map(rusqlite::params_from_iter(args.iter()), |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, Option<Vec<u8>>>(1)?))
            })?
            .filter_map(|row| match row {
                Ok((id, Some(bytes))) => Some(Ok((id, bytes))),
                Ok((_, None)) => None,
                Err(e) => Some(Err(e)),
            })
            .collect::<rusqlite::Result<_>>()?
        };

        let mut out = Vec::with_capacity(listed.len());
        for item in listed {
            if let Some(sealed) = sealed_map.get(&item.meta.id) {
                let data = self.vault.open(
                    &record_aad(space, namespace, collection, &item.meta.id),
                    sealed,
                )?;
                out.push((item, data));
            }
        }
        Ok(out)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn put_record<F>(
        &self,
        space: &str,
        namespace: &str,
        collection: &str,
        id: &str,
        fields: &RecordWriteFields<'_>,
        writer: Writer<'_>,
        base_revision: Option<u64>,
        authorize: F,
    ) -> Result<std::result::Result<(RecordMeta, RecordSummary), Refusal>>
    where
        F: FnOnce(
            &Standing,
            Option<(&RecordMeta, &RecordSummary)>,
            &RecordSummary,
        ) -> std::result::Result<(), Refusal>,
    {
        let data_sealed = self
            .vault
            .seal(&record_aad(space, namespace, collection, id), fields.data)?;

        let mut db = self.lock();
        let tx = db.transaction()?;
        let existing_raw = load_raw_record(&tx, space, namespace, collection, id)?;

        let existing_live = match existing_raw {
            Some((meta, sum_bytes, Some(del_at), del_by, _, _)) => {
                if space == TEAM_SPACE {
                    let sum =
                        self.open_summary(space, namespace, collection, id, sum_bytes.as_deref())?;
                    return Ok(Err(Refusal::InTrash(Box::new(TrashEntry {
                        namespace: meta.namespace,
                        collection: meta.collection,
                        id: meta.id,
                        name: meta.name,
                        revision: meta.revision,
                        updated_at: meta.updated_at,
                        updated_by: meta.updated_by,
                        deleted_at: del_at as u64,
                        deleted_by: del_by.unwrap_or_default(),
                        summary: sum,
                    }))));
                }
                // In personal space, a tombstone behaves like an absent row (revision 0)
                // when recreated, while preserving monotonic space `seq`.
                None
            }
            Some((meta, sum_bytes, None, _, _, _)) => {
                let sum =
                    self.open_summary(space, namespace, collection, id, sum_bytes.as_deref())?;
                Some((meta, sum))
            }
            None => None,
        };

        let effective_summary = match (fields.summary, &existing_live) {
            (Some(s), _) => (*s).clone(),
            (None, Some((_, old_sum))) => old_sum.clone(),
            (None, None) => RecordSummary::default(),
        };
        let summary_sealed = self.vault.seal(
            &summary_aad(space, namespace, collection, id),
            &serde_json::to_vec(&effective_summary)?,
        )?;

        let standing = standing_in(&tx, writer.member_id)?;
        let existing_ref = existing_live.as_ref().map(|(m, s)| (m, s));
        if let Err(r) = authorize(&standing, existing_ref, &effective_summary) {
            return Ok(Err(r));
        }

        let current_rev = existing_live.as_ref().map_or(0, |(m, _)| m.revision);
        if let Err(r) = check_base(base_revision, current_rev) {
            return Ok(Err(r));
        }

        if let Some(held) = live_lease_in(&tx, space, namespace, collection, id)?
            && !writer.holds(&held)
        {
            return Ok(Err(Refusal::Leased(held)));
        }

        let ts = now();
        let created = existing_live
            .as_ref()
            .map(|(m, _)| m.created_at)
            .or_else(|| made_at(fields.created_at, ts))
            .unwrap_or(ts);
        let new_rev = current_rev + 1;
        let seq = next_seq(&tx, space)?;
        let ws_col = effective_summary.normalized_workspace().unwrap_or("");
        let folder_col = effective_summary.normalized_folder().unwrap_or("");

        tx.execute(
            "INSERT INTO records(
                space, namespace, collection, id, name, workspace_id, folder_id,
                schema_version, content_hash, revision, seq, created_at, updated_at,
                updated_by, updated_device, deleted_at, deleted_by, summary_sealed, data_sealed
             )
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, NULL, NULL, ?16, ?17)
             ON CONFLICT(space, namespace, collection, id) DO UPDATE SET
                name = excluded.name,
                workspace_id = excluded.workspace_id,
                folder_id = excluded.folder_id,
                schema_version = excluded.schema_version,
                content_hash = excluded.content_hash,
                revision = excluded.revision,
                seq = excluded.seq,
                created_at = excluded.created_at,
                updated_at = excluded.updated_at,
                updated_by = excluded.updated_by,
                updated_device = excluded.updated_device,
                deleted_at = NULL,
                deleted_by = NULL,
                summary_sealed = excluded.summary_sealed,
                data_sealed = excluded.data_sealed",
            params![
                space,
                namespace,
                collection,
                id,
                fields.name,
                ws_col,
                folder_col,
                effective_summary.schema_version as i64,
                &effective_summary.content_hash,
                new_rev as i64,
                seq as i64,
                created as i64,
                ts as i64,
                writer.member_id,
                writer.device_id,
                &summary_sealed,
                &data_sealed
            ],
        )?;
        replace_blob_refs_in(&tx, space, namespace, collection, id, &effective_summary)?;
        tx.commit()?;

        let meta = RecordMeta {
            namespace: namespace.into(),
            collection: collection.into(),
            id: id.into(),
            name: fields.name.into(),
            revision: new_rev,
            seq,
            created_at: created,
            updated_at: ts,
            updated_by: writer.member_id.into(),
            updated_device: writer.device_id.map(str::to_owned),
        };
        Ok(Ok((meta, effective_summary)))
    }

    pub fn delete_record<F>(
        &self,
        space: &str,
        namespace: &str,
        collection: &str,
        id: &str,
        writer: Writer<'_>,
        base_revision: Option<u64>,
        authorize: F,
    ) -> Result<std::result::Result<(u64, RecordSummary), Refusal>>
    where
        F: FnOnce(&Standing, &RecordMeta, &RecordSummary) -> std::result::Result<(), Refusal>,
    {
        let mut db = self.lock();
        let tx = db.transaction()?;
        let Some((meta, sum_bytes, deleted_at, _, _, _)) =
            load_raw_record(&tx, space, namespace, collection, id)?
        else {
            return Ok(Err(Refusal::Missing));
        };
        if deleted_at.is_some() {
            return Ok(Err(Refusal::Missing));
        }
        let summary = self.open_summary(space, namespace, collection, id, sum_bytes.as_deref())?;
        let standing = standing_in(&tx, writer.member_id)?;
        if let Err(r) = authorize(&standing, &meta, &summary) {
            return Ok(Err(r));
        }
        if let Err(r) = check_base(base_revision, meta.revision) {
            return Ok(Err(r));
        }
        if let Some(held) = live_lease_in(&tx, space, namespace, collection, id)?
            && !writer.holds(&held)
        {
            return Ok(Err(Refusal::Leased(held)));
        }

        tx.execute(
            "DELETE FROM leases WHERE space = ?1 AND namespace = ?2 AND collection = ?3 AND id = ?4",
            params![space, namespace, collection, id],
        )?;
        let ts = now();
        let seq = next_seq(&tx, space)?;
        if space == TEAM_SPACE {
            // Team delete moves the record into Team Trash, keeping sealed payload + blob refs intact.
            tx.execute(
                "UPDATE records SET deleted_at = ?5, deleted_by = ?6, seq = ?7
                 WHERE space = ?1 AND namespace = ?2 AND collection = ?3 AND id = ?4",
                params![
                    space,
                    namespace,
                    collection,
                    id,
                    ts as i64,
                    writer.member_id,
                    seq as i64
                ],
            )?;
        } else {
            // Personal delete drops encrypted bytes + primary stream blobs immediately while
            // leaving a lightweight tombstone so incremental `/me/changes` notifies other devices.
            tx.execute(
                "UPDATE records
                 SET deleted_at = ?5, deleted_by = ?6, seq = ?7,
                     summary_sealed = NULL, data_sealed = NULL, content_hash = ''
                 WHERE space = ?1 AND namespace = ?2 AND collection = ?3 AND id = ?4",
                params![
                    space,
                    namespace,
                    collection,
                    id,
                    ts as i64,
                    writer.member_id,
                    seq as i64
                ],
            )?;
            clear_blob_refs_in(&tx, space, namespace, collection, id)?;
            if let Some(kind) = primary_blob_kind(namespace, collection) {
                tx.execute(
                    "DELETE FROM blobs WHERE space = ?1 AND namespace = ?2 AND kind = ?3 AND id = ?4",
                    params![space, namespace, kind, id],
                )?;
            }
        }
        tx.commit()?;
        Ok(Ok((seq, summary)))
    }

    /// Atomically move a record (and its primary stream + referenced CAS blobs) between spaces
    /// (`/me` -> `team` or `team` -> `/me`), recording a tombstone in `from_space`.
    #[allow(clippy::too_many_arguments)]
    pub fn move_record<F>(
        &self,
        namespace: &str,
        collection: &str,
        id: &str,
        from_space: &str,
        to_space: &str,
        workspace_override: Option<&str>,
        folder_override: Option<&str>,
        writer: Writer<'_>,
        authorize: F,
    ) -> Result<std::result::Result<(RecordMeta, RecordSummary, u64), Refusal>>
    where
        F: FnOnce(&Standing, &RecordMeta, &RecordSummary) -> std::result::Result<(), Refusal>,
    {
        let mut db = self.lock();
        let tx = db.transaction()?;
        let Some((meta, sum_bytes, deleted_at, _, _, _)) =
            load_raw_record(&tx, from_space, namespace, collection, id)?
        else {
            return Ok(Err(Refusal::Missing));
        };
        if deleted_at.is_some() {
            return Ok(Err(Refusal::Missing));
        }

        // Refuse if destination already holds a live or team-trashed record with the same ID.
        if let Some((_, dst_sum, dst_del, dst_del_by, _, _)) =
            load_raw_record(&tx, to_space, namespace, collection, id)?
        {
            if let Some(del_at) = dst_del {
                if to_space == TEAM_SPACE {
                    let sum =
                        self.open_summary(to_space, namespace, collection, id, dst_sum.as_deref())?;
                    return Ok(Err(Refusal::InTrash(Box::new(TrashEntry {
                        namespace: namespace.into(),
                        collection: collection.into(),
                        id: id.into(),
                        name: meta.name,
                        revision: meta.revision,
                        updated_at: meta.updated_at,
                        updated_by: meta.updated_by,
                        deleted_at: del_at as u64,
                        deleted_by: dst_del_by.unwrap_or_default(),
                        summary: sum,
                    }))));
                }
            } else {
                return Ok(Err(Refusal::AlreadyExists));
            }
        }

        let mut summary =
            self.open_summary(from_space, namespace, collection, id, sum_bytes.as_deref())?;
        if let Some(ws) = workspace_override {
            summary.workspace_id = (!ws.trim().is_empty()).then(|| ws.trim().to_owned());
        }
        if let Some(fl) = folder_override {
            summary.folder_id = (!fl.trim().is_empty()).then(|| fl.trim().to_owned());
        }

        let standing = standing_in(&tx, writer.member_id)?;
        if let Err(r) = authorize(&standing, &meta, &summary) {
            return Ok(Err(r));
        }

        if let Some(held) = live_lease_in(&tx, from_space, namespace, collection, id)?
            && !writer.holds(&held)
        {
            return Ok(Err(Refusal::Leased(held)));
        }

        let data_sealed: Vec<u8> = tx.query_row(
            "SELECT data_sealed FROM records
                 WHERE space = ?1 AND namespace = ?2 AND collection = ?3 AND id = ?4",
            params![from_space, namespace, collection, id],
            |r| r.get(0),
        )?;
        let plain_data = self.vault.open(
            &record_aad(from_space, namespace, collection, id),
            &data_sealed,
        )?;
        let resealed_data = self.vault.seal(
            &record_aad(to_space, namespace, collection, id),
            &plain_data,
        )?;
        let resealed_summary = self.vault.seal(
            &summary_aad(to_space, namespace, collection, id),
            &serde_json::to_vec(&summary)?,
        )?;

        let ts = now();
        let from_seq = next_seq(&tx, from_space)?;
        let to_seq = next_seq(&tx, to_space)?;
        let new_rev = meta.revision + 1;

        // Tombstone in source space so other devices in `from_space` observe removal.
        tx.execute(
            "DELETE FROM leases WHERE space = ?1 AND namespace = ?2 AND collection = ?3 AND id = ?4",
            params![from_space, namespace, collection, id],
        )?;
        tx.execute(
            "UPDATE records
             SET deleted_at = ?5, deleted_by = ?6, seq = ?7,
                 summary_sealed = NULL, data_sealed = NULL, content_hash = ''
             WHERE space = ?1 AND namespace = ?2 AND collection = ?3 AND id = ?4",
            params![
                from_space,
                namespace,
                collection,
                id,
                ts as i64,
                writer.member_id,
                from_seq as i64
            ],
        )?;
        clear_blob_refs_in(&tx, from_space, namespace, collection, id)?;

        // Insert/replace into destination space.
        let ws_col = summary.normalized_workspace().unwrap_or("");
        let folder_col = summary.normalized_folder().unwrap_or("");
        tx.execute(
            "INSERT INTO records(
                space, namespace, collection, id, name, workspace_id, folder_id,
                schema_version, content_hash, revision, seq, created_at, updated_at,
                updated_by, updated_device, deleted_at, deleted_by, summary_sealed, data_sealed
             )
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, NULL, NULL, ?16, ?17)
             ON CONFLICT(space, namespace, collection, id) DO UPDATE SET
                name = excluded.name,
                workspace_id = excluded.workspace_id,
                folder_id = excluded.folder_id,
                schema_version = excluded.schema_version,
                content_hash = excluded.content_hash,
                revision = excluded.revision,
                seq = excluded.seq,
                created_at = excluded.created_at,
                updated_at = excluded.updated_at,
                updated_by = excluded.updated_by,
                updated_device = excluded.updated_device,
                deleted_at = NULL,
                deleted_by = NULL,
                summary_sealed = excluded.summary_sealed,
                data_sealed = excluded.data_sealed",
            params![
                to_space,
                namespace,
                collection,
                id,
                &meta.name,
                ws_col,
                folder_col,
                summary.schema_version as i64,
                &summary.content_hash,
                new_rev as i64,
                to_seq as i64,
                meta.created_at as i64,
                ts as i64,
                writer.member_id,
                writer.device_id,
                &resealed_summary,
                &resealed_data
            ],
        )?;
        replace_blob_refs_in(&tx, to_space, namespace, collection, id, &summary)?;

        // Share CAS blobs referenced by summary into `to_space` without copying chunks!
        // Because `blob_aad` for `cas` is `cas:{namespace}:{sha256}` (independent of `space`),
        // both spaces can safely point at the same immutable `body` row!
        for b in summary.blobs.iter().filter(|b| b.kind == "cas") {
            if let Some((cas_meta, body_id)) =
                blob_meta_in(&tx, from_space, namespace, "cas", &b.id)?
            {
                let blob_seq = next_seq(&tx, to_space)?;
                tx.execute(
                    "INSERT OR IGNORE INTO blobs(space, namespace, kind, id, rev, size, sha256, seq, updated_at, updated_by, body)
                     VALUES (?1, ?2, 'cas', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                    params![
                        to_space,
                        namespace,
                        &b.id,
                        cas_meta.rev as i64,
                        cas_meta.size as i64,
                        &cas_meta.sha256,
                        blob_seq as i64,
                        ts as i64,
                        writer.member_id,
                        body_id
                    ],
                )?;
            }
        }

        // Re-seal primary stream blob (`session` / `package`) if present, since stream AAD binds `space`.
        if let Some(pkind) = primary_blob_kind(namespace, collection)
            && let Some((bmeta, old_body)) = blob_meta_in(&tx, from_space, namespace, pkind, id)?
        {
            let new_body = self.reseal_body_in(
                &tx,
                old_body,
                bmeta.size,
                &blob_aad(from_space, namespace, pkind, id),
                &blob_aad(to_space, namespace, pkind, id),
            )?;
            let bseq = next_seq(&tx, to_space)?;
            tx.execute(
                "DELETE FROM blobs WHERE space = ?1 AND namespace = ?2 AND kind = ?3 AND id = ?4",
                params![from_space, namespace, pkind, id],
            )?;
            tx.execute(
                "INSERT INTO blobs(space, namespace, kind, id, rev, size, sha256, seq, updated_at, updated_by, body)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                 ON CONFLICT(space, namespace, kind, id) DO UPDATE SET
                    rev = excluded.rev, size = excluded.size, sha256 = excluded.sha256,
                    seq = excluded.seq, updated_at = excluded.updated_at,
                    updated_by = excluded.updated_by, body = excluded.body",
                params![
                    to_space,
                    namespace,
                    pkind,
                    id,
                    bmeta.rev as i64,
                    bmeta.size as i64,
                    &bmeta.sha256,
                    bseq as i64,
                    ts as i64,
                    writer.member_id,
                    new_body
                ],
            )?;
        }

        tx.commit()?;
        let moved_meta = RecordMeta {
            namespace: namespace.into(),
            collection: collection.into(),
            id: id.into(),
            name: meta.name,
            revision: new_rev,
            seq: to_seq,
            created_at: meta.created_at,
            updated_at: ts,
            updated_by: writer.member_id.into(),
            updated_device: writer.device_id.map(str::to_owned),
        };
        Ok(Ok((moved_meta, summary, from_seq)))
    }

    fn reseal_body_in(
        &self,
        tx: &Connection,
        old_body: i64,
        size: u64,
        old_aad: &str,
        new_aad: &str,
    ) -> Result<i64> {
        tx.execute(
            "INSERT INTO bodies(created_at) VALUES (?1)",
            params![now() as i64],
        )?;
        let new_body = tx.last_insert_rowid();
        let total_chunks = size.div_ceil(CHUNK as u64).max(1);
        for seq in 0..total_chunks {
            let last = seq + 1 == total_chunks;
            let old_sealed: Vec<u8> = tx.query_row(
                "SELECT sealed FROM chunks WHERE body = ?1 AND seq = ?2",
                params![old_body, seq as i64],
                |r| r.get(0),
            )?;
            let plain = self
                .vault
                .open(&chunk_aad(old_aad, old_body, seq, last), &old_sealed)?;
            let resealed = self
                .vault
                .seal(&chunk_aad(new_aad, new_body, seq, last), &plain)?;
            tx.execute(
                "INSERT INTO chunks(body, seq, sealed) VALUES (?1, ?2, ?3)",
                params![new_body, seq as i64, resealed],
            )?;
        }
        Ok(new_body)
    }

    // ---- Incremental Changefeed & Inventory ----

    pub fn changes_since(
        &self,
        space: &str,
        since_seq: u64,
        namespace_filter: Option<&str>,
        limit: usize,
    ) -> Result<(u64, Vec<ChangeEntry>)> {
        let cap = limit.clamp(1, 2000);
        let (head_seq, rec_rows, blob_rows) = {
            let db = self.lock();
            let head = space_seq_in(&db, space)?;
            let mut rec_sql =
                format!("SELECT {RECORD_COLS} FROM records WHERE space = ?1 AND seq > ?2");
            if namespace_filter.is_some() {
                rec_sql.push_str(" AND namespace = ?3");
            }
            rec_sql.push_str(" ORDER BY seq ASC LIMIT ");
            rec_sql.push_str(&cap.to_string());

            let mut rq = db.prepare(&rec_sql)?;
            let rec_rows: Vec<RawRecordRow> = if let Some(ns) = namespace_filter {
                rq.query_map(params![space, since_seq as i64, ns], raw_record_row)?
                    .collect::<rusqlite::Result<_>>()?
            } else {
                rq.query_map(params![space, since_seq as i64], raw_record_row)?
                    .collect::<rusqlite::Result<_>>()?
            };

            let mut blob_sql = String::from(
                "SELECT namespace, kind, id, rev, seq, updated_at, updated_by
                 FROM blobs WHERE space = ?1 AND seq > ?2",
            );
            if namespace_filter.is_some() {
                blob_sql.push_str(" AND namespace = ?3");
            }
            blob_sql.push_str(" ORDER BY seq ASC LIMIT ");
            blob_sql.push_str(&cap.to_string());

            let mut bq = db.prepare(&blob_sql)?;
            type RawBlobChange = (String, String, String, u64, u64, u64, String);
            let mapper = |r: &rusqlite::Row<'_>| -> rusqlite::Result<RawBlobChange> {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get::<_, i64>(3)? as u64,
                    r.get::<_, i64>(4)? as u64,
                    r.get::<_, i64>(5)? as u64,
                    r.get(6)?,
                ))
            };
            let blob_rows: Vec<RawBlobChange> = if let Some(ns) = namespace_filter {
                bq.query_map(params![space, since_seq as i64, ns], mapper)?
                    .collect::<rusqlite::Result<_>>()?
            } else {
                bq.query_map(params![space, since_seq as i64], mapper)?
                    .collect::<rusqlite::Result<_>>()?
            };
            (head, rec_rows, blob_rows)
        };

        let mut merged = Vec::with_capacity(rec_rows.len() + blob_rows.len());
        for (meta, sum_bytes, deleted_at, _, _, _) in rec_rows {
            if let Some(del_ts) = deleted_at {
                let sum = sum_bytes
                    .as_deref()
                    .map(|b| {
                        self.open_summary(
                            space,
                            &meta.namespace,
                            &meta.collection,
                            &meta.id,
                            Some(b),
                        )
                    })
                    .transpose()?;
                merged.push(ChangeEntry {
                    seq: meta.seq,
                    namespace: meta.namespace,
                    collection: meta.collection,
                    id: meta.id,
                    op: ChangeOp::Delete,
                    revision: meta.revision,
                    updated_at: del_ts as u64,
                    updated_by: meta.updated_by,
                    summary: sum,
                });
            } else {
                let sum = self.open_summary(
                    space,
                    &meta.namespace,
                    &meta.collection,
                    &meta.id,
                    sum_bytes.as_deref(),
                )?;
                merged.push(ChangeEntry {
                    seq: meta.seq,
                    namespace: meta.namespace,
                    collection: meta.collection,
                    id: meta.id,
                    op: ChangeOp::Upsert,
                    revision: meta.revision,
                    updated_at: meta.updated_at,
                    updated_by: meta.updated_by,
                    summary: Some(sum),
                });
            }
        }
        for (ns, kind, id, rev, seq, updated_at, updated_by) in blob_rows {
            merged.push(ChangeEntry {
                seq,
                namespace: ns,
                collection: kind,
                id,
                op: ChangeOp::Blob,
                revision: rev,
                updated_at,
                updated_by,
                summary: None,
            });
        }
        merged.sort_by_key(|e| e.seq);
        merged.truncate(cap);
        Ok((head_seq, merged))
    }

    pub fn namespace_stats(&self, space: &str) -> Result<Vec<NamespaceStat>> {
        let db = self.lock();
        let mut q = db.prepare(
            "SELECT namespace, collection,
                    SUM(CASE WHEN deleted_at IS NULL THEN 1 ELSE 0 END) AS live_cnt,
                    MAX(seq) AS max_seq
             FROM records
             WHERE space = ?1
             GROUP BY namespace, collection
             ORDER BY namespace, collection",
        )?;
        let rows = q
            .query_map(params![space], |r| {
                Ok(NamespaceStat {
                    namespace: r.get(0)?,
                    collection: r.get(1)?,
                    live_records: r.get::<_, i64>(2)? as u64,
                    latest_seq: r.get::<_, i64>(3)? as u64,
                })
            })?
            .filter_map(|r| match r {
                Ok(stat) if stat.live_records > 0 => Some(Ok(stat)),
                Ok(_) => None,
                Err(e) => Some(Err(e)),
            })
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// Completely wipe a member's `/me` space when disconnecting with `removeFromServer: true`.
    pub fn reset_personal_space(&self, member_id: &str) -> Result<u64> {
        let space = personal_space(member_id);
        let mut db = self.lock();
        let tx = db.transaction()?;
        tx.execute("DELETE FROM leases WHERE space = ?1", params![&space])?;
        tx.execute(
            "DELETE FROM record_blob_refs WHERE space = ?1",
            params![&space],
        )?;
        tx.execute("DELETE FROM blobs WHERE space = ?1", params![&space])?;
        tx.execute("DELETE FROM records WHERE space = ?1", params![&space])?;
        let seq = next_seq(&tx, &space)?;
        tx.commit()?;
        Ok(seq)
    }

    // ---- Team Trash ----

    pub fn list_trash(&self) -> Result<Vec<TrashEntry>> {
        let rows = {
            let db = self.lock();
            let sql = format!(
                "SELECT {RECORD_COLS} FROM records
                 WHERE space = 'team' AND deleted_at IS NOT NULL
                 ORDER BY deleted_at DESC, namespace, collection, id"
            );
            let mut q = db.prepare(&sql)?;
            q.query_map([], raw_record_row)?
                .collect::<rusqlite::Result<Vec<_>>>()?
        };
        let mut out = Vec::with_capacity(rows.len());
        for (meta, sum_bytes, deleted_at, deleted_by, _, _) in rows {
            let summary = self.open_summary(
                TEAM_SPACE,
                &meta.namespace,
                &meta.collection,
                &meta.id,
                sum_bytes.as_deref(),
            )?;
            out.push(TrashEntry {
                namespace: meta.namespace,
                collection: meta.collection,
                id: meta.id,
                name: meta.name,
                revision: meta.revision,
                updated_at: meta.updated_at,
                updated_by: meta.updated_by,
                deleted_at: deleted_at.unwrap_or(0) as u64,
                deleted_by: deleted_by.unwrap_or_default(),
                summary,
            });
        }
        Ok(out)
    }

    pub fn restore_trash<F>(
        &self,
        namespace: &str,
        collection: &str,
        id: &str,
        writer: Writer<'_>,
        authorize: F,
    ) -> Result<std::result::Result<(RecordMeta, RecordSummary), Refusal>>
    where
        F: FnOnce(&Standing, &TrashEntry) -> std::result::Result<(), Refusal>,
    {
        let mut db = self.lock();
        let tx = db.transaction()?;
        let Some((meta, sum_bytes, deleted_at, deleted_by, _, _)) =
            load_raw_record(&tx, TEAM_SPACE, namespace, collection, id)?
        else {
            return Ok(Err(Refusal::Missing));
        };
        let Some(del_ts) = deleted_at else {
            return Ok(Err(Refusal::Missing));
        };
        let summary =
            self.open_summary(TEAM_SPACE, namespace, collection, id, sum_bytes.as_deref())?;
        let entry = TrashEntry {
            namespace: meta.namespace.clone(),
            collection: meta.collection.clone(),
            id: meta.id.clone(),
            name: meta.name.clone(),
            revision: meta.revision,
            updated_at: meta.updated_at,
            updated_by: meta.updated_by.clone(),
            deleted_at: del_ts as u64,
            deleted_by: deleted_by.unwrap_or_default(),
            summary: summary.clone(),
        };
        let standing = standing_in(&tx, writer.member_id)?;
        if let Err(r) = authorize(&standing, &entry) {
            return Ok(Err(r));
        }

        let ts = now();
        let new_rev = meta.revision + 1;
        let seq = next_seq(&tx, TEAM_SPACE)?;
        tx.execute(
            "UPDATE records
             SET deleted_at = NULL, deleted_by = NULL,
                 revision = ?4, seq = ?5, updated_at = ?6, updated_by = ?7
             WHERE space = 'team' AND namespace = ?1 AND collection = ?2 AND id = ?3",
            params![
                namespace,
                collection,
                id,
                new_rev as i64,
                seq as i64,
                ts as i64,
                writer.member_id
            ],
        )?;
        tx.commit()?;
        Ok(Ok((
            RecordMeta {
                revision: new_rev,
                seq,
                updated_at: ts,
                updated_by: writer.member_id.into(),
                ..meta
            },
            summary,
        )))
    }

    pub fn purge_trash<F>(
        &self,
        namespace: &str,
        collection: &str,
        id: &str,
        writer: Writer<'_>,
        authorize: F,
    ) -> Result<std::result::Result<(u64, RecordSummary), Refusal>>
    where
        F: FnOnce(&Standing, &TrashEntry) -> std::result::Result<(), Refusal>,
    {
        let mut db = self.lock();
        let tx = db.transaction()?;
        let Some((meta, sum_bytes, deleted_at, deleted_by, _, _)) =
            load_raw_record(&tx, TEAM_SPACE, namespace, collection, id)?
        else {
            return Ok(Err(Refusal::Missing));
        };
        let Some(del_ts) = deleted_at else {
            return Ok(Err(Refusal::Missing));
        };
        let summary =
            self.open_summary(TEAM_SPACE, namespace, collection, id, sum_bytes.as_deref())?;
        let entry = TrashEntry {
            namespace: meta.namespace,
            collection: meta.collection,
            id: meta.id,
            name: meta.name,
            revision: meta.revision,
            updated_at: meta.updated_at,
            updated_by: meta.updated_by,
            deleted_at: del_ts as u64,
            deleted_by: deleted_by.unwrap_or_default(),
            summary: summary.clone(),
        };
        let standing = standing_in(&tx, writer.member_id)?;
        if let Err(r) = authorize(&standing, &entry) {
            return Ok(Err(r));
        }
        clear_blob_refs_in(&tx, TEAM_SPACE, namespace, collection, id)?;
        if let Some(pkind) = primary_blob_kind(namespace, collection) {
            tx.execute(
                "DELETE FROM blobs WHERE space = 'team' AND namespace = ?1 AND kind = ?2 AND id = ?3",
                params![namespace, pkind, id],
            )?;
        }
        tx.execute(
            "DELETE FROM records WHERE space = 'team' AND namespace = ?1 AND collection = ?2 AND id = ?3",
            params![namespace, collection, id],
        )?;
        let seq = next_seq(&tx, TEAM_SPACE)?;
        tx.commit()?;
        Ok(Ok((seq, summary)))
    }

    pub fn sweep_expired_trash(&self, ttl_secs: u64) -> Result<Vec<(u64, TrashEntry)>> {
        let cutoff = now().saturating_sub(ttl_secs);
        let mut db = self.lock();
        let tx = db.transaction()?;
        let sql = format!(
            "SELECT {RECORD_COLS} FROM records
             WHERE space = 'team' AND deleted_at IS NOT NULL AND deleted_at <= ?1
             ORDER BY deleted_at ASC"
        );
        let expired: Vec<RawRecordRow> = {
            let mut q = tx.prepare(&sql)?;
            q.query_map(params![cutoff as i64], raw_record_row)?
                .collect::<rusqlite::Result<_>>()?
        };
        if expired.is_empty() {
            return Ok(Vec::new());
        }
        let mut purged = Vec::with_capacity(expired.len());
        for (meta, sum_bytes, deleted_at, deleted_by, _, _) in expired {
            let summary = self
                .open_summary(
                    TEAM_SPACE,
                    &meta.namespace,
                    &meta.collection,
                    &meta.id,
                    sum_bytes.as_deref(),
                )
                .unwrap_or_default();
            clear_blob_refs_in(&tx, TEAM_SPACE, &meta.namespace, &meta.collection, &meta.id)?;
            if let Some(pkind) = primary_blob_kind(&meta.namespace, &meta.collection) {
                tx.execute(
                    "DELETE FROM blobs WHERE space = 'team' AND namespace = ?1 AND kind = ?2 AND id = ?3",
                    params![&meta.namespace, pkind, &meta.id],
                )?;
            }
            tx.execute(
                "DELETE FROM records WHERE space = 'team' AND namespace = ?1 AND collection = ?2 AND id = ?3",
                params![&meta.namespace, &meta.collection, &meta.id],
            )?;
            let seq = next_seq(&tx, TEAM_SPACE)?;
            purged.push((
                seq,
                TrashEntry {
                    namespace: meta.namespace,
                    collection: meta.collection,
                    id: meta.id,
                    name: meta.name,
                    revision: meta.revision,
                    updated_at: meta.updated_at,
                    updated_by: meta.updated_by,
                    deleted_at: deleted_at.unwrap_or(0) as u64,
                    deleted_by: deleted_by.unwrap_or_default(),
                    summary,
                },
            ));
        }
        tx.commit()?;
        Ok(purged)
    }

    // ---- Leases ----

    pub fn lease_live(
        &self,
        space: &str,
        namespace: &str,
        collection: &str,
        id: &str,
    ) -> Result<Option<Lease>> {
        live_lease_in(&self.lock(), space, namespace, collection, id)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn lease_take<F>(
        &self,
        space: &str,
        namespace: &str,
        collection: &str,
        id: &str,
        member_id: &str,
        device_id: &str,
        device_name: &str,
        ttl_secs: u64,
        takeover_own: bool,
        authorize: F,
    ) -> Result<std::result::Result<(Taken, RecordSummary), Refusal>>
    where
        F: FnOnce(&Standing, &RecordMeta, &RecordSummary) -> std::result::Result<(), Refusal>,
    {
        let mut db = self.lock();
        let tx = db.transaction()?;
        let Some((meta, sum_bytes, deleted_at, _, _, _)) =
            load_raw_record(&tx, space, namespace, collection, id)?
        else {
            return Ok(Err(Refusal::Missing));
        };
        if deleted_at.is_some() {
            return Ok(Err(Refusal::Missing));
        }
        let summary = self.open_summary(space, namespace, collection, id, sum_bytes.as_deref())?;
        let standing = standing_in(&tx, member_id)?;
        if let Err(r) = authorize(&standing, &meta, &summary) {
            return Ok(Err(r));
        }
        if takeover_own {
            tx.execute(
                "DELETE FROM leases
                 WHERE space = ?1 AND namespace = ?2 AND collection = ?3 AND id = ?4
                   AND member_id = ?5 AND device_id <> ?6",
                params![space, namespace, collection, id, member_id, device_id],
            )?;
        }
        let r = acquire_lease_in(
            &tx,
            space,
            namespace,
            collection,
            id,
            member_id,
            device_id,
            device_name,
            ttl_secs,
        )?;
        tx.commit()?;
        Ok(r.map(|t| (t, summary)).map_err(Refusal::Leased))
    }

    pub fn lease_extend(
        &self,
        space: &str,
        namespace: &str,
        collection: &str,
        id: &str,
        member_id: &str,
        device_id: &str,
        ttl_secs: u64,
    ) -> Result<bool> {
        let db = self.lock();
        let t = lease_now();
        Ok(db.execute(
            "UPDATE leases SET expires_at = MAX(expires_at, ?8)
             WHERE space = ?1 AND namespace = ?2 AND collection = ?3 AND id = ?4
               AND member_id = ?5 AND device_id = ?6 AND expires_at > ?7",
            params![
                space,
                namespace,
                collection,
                id,
                member_id,
                device_id,
                t as i64,
                t.saturating_add(ttl_secs) as i64
            ],
        )? > 0)
    }

    pub fn lease_release(
        &self,
        space: &str,
        namespace: &str,
        collection: &str,
        id: &str,
        member_id: &str,
        device_id: &str,
    ) -> Result<bool> {
        let db = self.lock();
        Ok(db.execute(
            "DELETE FROM leases
             WHERE space = ?1 AND namespace = ?2 AND collection = ?3 AND id = ?4
               AND member_id = ?5 AND device_id = ?6",
            params![space, namespace, collection, id, member_id, device_id],
        )? > 0)
    }

    pub fn leases_resume(&self, ttl_secs: u64) -> Result<usize> {
        let db = self.lock();
        let until = lease_now().saturating_add(ttl_secs) as i64;
        Ok(db.execute(
            "UPDATE leases SET expires_at = MAX(expires_at, ?1)",
            params![until],
        )?)
    }

    pub fn reap_leases(&self) -> Result<Vec<ReapedLease>> {
        let mut db = self.lock();
        let tx = db.transaction()?;
        let t = lease_now() as i64;
        let gone = {
            let mut q = tx.prepare(
                "SELECT l.space, l.namespace, l.collection, l.id,
                        l.member_id, l.device_id, l.device_name, l.acquired_at, l.expires_at,
                        r.workspace_id, r.folder_id
                 FROM leases l
                 LEFT JOIN records r
                   ON r.space = l.space AND r.namespace = l.namespace
                  AND r.collection = l.collection AND r.id = l.id
                 WHERE l.expires_at <= ?1",
            )?;
            q.query_map(params![t], |r| {
                let ws: Option<String> = r.get(9)?;
                let fl: Option<String> = r.get(10)?;
                Ok(ReapedLease {
                    space: r.get(0)?,
                    namespace: r.get(1)?,
                    collection: r.get(2)?,
                    id: r.get(3)?,
                    lease: Lease {
                        member_id: r.get(4)?,
                        device_id: r.get(5)?,
                        device_name: r.get(6)?,
                        acquired_at: r.get::<_, i64>(7)? as u64,
                        expires_at: r.get::<_, i64>(8)? as u64,
                    },
                    workspace_id: ws.filter(|s| !s.is_empty()),
                    folder_id: fl.filter(|s| !s.is_empty()),
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?
        };
        tx.execute("DELETE FROM leases WHERE expires_at <= ?1", params![t])?;
        tx.commit()?;
        Ok(gone)
    }

    // ---- Streaming Chunked Blobs & Content-Addressed Storage (CAS) ----

    pub fn blob_meta(
        &self,
        space: &str,
        namespace: &str,
        kind: &str,
        id: &str,
    ) -> Result<Option<BlobMeta>> {
        Ok(blob_meta_in(&self.lock(), space, namespace, kind, id)?.map(|(m, _)| m))
    }

    /// Begin a chunked upload, reserving and holding a fresh `bodies` row.
    pub fn blob_upload(
        &self,
        space: &str,
        namespace: &str,
        kind: &str,
        id: &str,
    ) -> Result<Upload> {
        let body = {
            let db = self.lock();
            db.execute(
                "INSERT INTO bodies(created_at) VALUES (?1)",
                params![now() as i64],
            )?;
            db.last_insert_rowid()
        };
        self.hold_body(body);
        Ok(Upload {
            body,
            aad: blob_aad(space, namespace, kind, id),
            next: 0,
            size: 0,
            hasher: Sha256::new(),
            sha256_done: None,
        })
    }

    /// Seal and persist one chunk (up to [`CHUNK`] bytes) into `chunks`.
    pub fn upload_put(&self, up: &mut Upload, piece: &[u8], last: bool) -> Result<()> {
        if up.sha256_done.is_some() {
            bail!("upload already finalized");
        }
        up.hasher.update(piece);
        up.size = up.size.saturating_add(piece.len() as u64);
        let aad = chunk_aad(&up.aad, up.body, up.next, last);
        let sealed = self.vault.seal(&aad, piece)?;
        let seq = up.next;
        up.next += 1;
        if last {
            let digest = up.hasher.clone().finalize();
            up.sha256_done = Some(format!("{digest:x}"));
        }
        let db = self.lock();
        db.execute(
            "INSERT INTO chunks(body, seq, sealed) VALUES (?1, ?2, ?3)",
            params![up.body, seq as i64, sealed],
        )?;
        Ok(())
    }

    /// Open a revisioned blob stream for chunk-by-chunk reading, holding its `body` until dropped.
    #[allow(clippy::too_many_arguments)]
    pub fn blob_open<F>(
        &self,
        space: &str,
        namespace: &str,
        kind: &str,
        id: &str,
        reader: Writer<'_>,
        lease_collection: Option<&str>,
        authorize: F,
    ) -> Result<std::result::Result<(BlobMeta, BodyRef), Refusal>>
    where
        F: FnOnce(
            &Standing,
            Option<(&RecordMeta, &RecordSummary)>,
        ) -> std::result::Result<(), Refusal>,
    {
        let db = self.lock();
        let owner_record = if let Some(col) = lease_collection {
            match load_raw_record(&db, space, namespace, col, id)? {
                Some((m, sum_b, None, _, _, _)) => {
                    let s = self.open_summary(space, namespace, col, id, sum_b.as_deref())?;
                    Some((m, s))
                }
                _ => return Ok(Err(Refusal::Missing)),
            }
        } else {
            None
        };

        let standing = standing_in(&db, reader.member_id)?;
        if let Err(r) = authorize(&standing, owner_record.as_ref().map(|(m, s)| (m, s))) {
            return Ok(Err(r));
        }

        if let Some(col) = lease_collection {
            match live_lease_in(&db, space, namespace, col, id)? {
                Some(held) if reader.holds(&held) => {}
                Some(held) => return Ok(Err(Refusal::Leased(held))),
                None => return Ok(Err(Refusal::NoLease)),
            }
        }

        let Some((meta, body_id)) = blob_meta_in(&db, space, namespace, kind, id)? else {
            return Ok(Err(Refusal::Missing));
        };
        self.hold_body(body_id);
        Ok(Ok((
            meta.clone(),
            BodyRef {
                body: body_id,
                size: meta.size,
                aad: blob_aad(space, namespace, kind, id),
            },
        )))
    }

    /// Commit a finished upload to `blobs` with optimistic `base_rev`, optional lease check,
    /// and optional SHA-256 verification.
    #[allow(clippy::too_many_arguments)]
    pub fn blob_commit<F>(
        &self,
        space: &str,
        namespace: &str,
        kind: &str,
        id: &str,
        writer: Writer<'_>,
        base_rev: Option<u64>,
        lease_collection: Option<&str>,
        expected_sha256: Option<&str>,
        up: &Upload,
        authorize: F,
    ) -> Result<std::result::Result<(BlobMeta, Option<RecordSummary>), Refusal>>
    where
        F: FnOnce(
            &Standing,
            Option<(&RecordMeta, &RecordSummary)>,
            bool,
        ) -> std::result::Result<(), Refusal>,
    {
        let actual_sha256 = up
            .sha256_hex()
            .ok_or_else(|| anyhow::anyhow!("upload was not finalized before commit"))?;
        if let Some(exp) = expected_sha256
            && exp != actual_sha256
        {
            return Ok(Err(Refusal::HashMismatch));
        }

        let mut db = self.lock();
        let tx = db.transaction()?;

        let owner_record = if let Some(col) = lease_collection {
            match load_raw_record(&tx, space, namespace, col, id)? {
                Some((m, sum_b, None, _, _, _)) => {
                    let s = self.open_summary(space, namespace, col, id, sum_b.as_deref())?;
                    Some((m, s))
                }
                _ => return Ok(Err(Refusal::Missing)),
            }
        } else {
            None
        };

        let existing = blob_meta_in(&tx, space, namespace, kind, id)?;
        let standing = standing_in(&tx, writer.member_id)?;
        if let Err(r) = authorize(
            &standing,
            owner_record.as_ref().map(|(m, s)| (m, s)),
            existing.is_some(),
        ) {
            return Ok(Err(r));
        }

        if let Some(col) = lease_collection {
            match live_lease_in(&tx, space, namespace, col, id)? {
                Some(held) if writer.holds(&held) => {}
                Some(held) => return Ok(Err(Refusal::Leased(held))),
                None => return Ok(Err(Refusal::NoLease)),
            }
        }

        let current_rev = existing.as_ref().map_or(0, |(m, _)| m.rev);
        if let Err(r) = check_blob_base(base_rev, current_rev) {
            return Ok(Err(r));
        }

        let ts = now();
        let new_rev = current_rev + 1;
        let seq = next_seq(&tx, space)?;
        tx.execute(
            "INSERT INTO blobs(space, namespace, kind, id, rev, size, sha256, seq, updated_at, updated_by, body)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(space, namespace, kind, id) DO UPDATE SET
                rev = excluded.rev,
                size = excluded.size,
                sha256 = excluded.sha256,
                seq = excluded.seq,
                updated_at = excluded.updated_at,
                updated_by = excluded.updated_by,
                body = excluded.body",
            params![
                space,
                namespace,
                kind,
                id,
                new_rev as i64,
                up.size as i64,
                actual_sha256,
                seq as i64,
                ts as i64,
                writer.member_id,
                up.body
            ],
        )?;
        tx.commit()?;
        Ok(Ok((
            BlobMeta {
                kind: kind.into(),
                id: id.into(),
                rev: new_rev,
                size: up.size,
                sha256: actual_sha256.to_owned(),
                seq,
                updated_at: ts,
                updated_by: writer.member_id.into(),
            },
            owner_record.map(|(_, s)| s),
        )))
    }

    pub fn blob_delete<F>(
        &self,
        space: &str,
        namespace: &str,
        kind: &str,
        id: &str,
        writer: Writer<'_>,
        base_rev: Option<u64>,
        authorize: F,
    ) -> Result<std::result::Result<u64, Refusal>>
    where
        F: FnOnce(&Standing) -> std::result::Result<(), Refusal>,
    {
        let mut db = self.lock();
        let tx = db.transaction()?;
        let Some((meta, _)) = blob_meta_in(&tx, space, namespace, kind, id)? else {
            return Ok(Err(Refusal::Missing));
        };
        let standing = standing_in(&tx, writer.member_id)?;
        if let Err(r) = authorize(&standing) {
            return Ok(Err(r));
        }
        if let Err(r) = check_blob_base(base_rev, meta.rev) {
            return Ok(Err(r));
        }
        tx.execute(
            "DELETE FROM blobs WHERE space = ?1 AND namespace = ?2 AND kind = ?3 AND id = ?4",
            params![space, namespace, kind, id],
        )?;
        let seq = next_seq(&tx, space)?;
        tx.commit()?;
        Ok(Ok(seq))
    }

    /// Return which SHA-256 digests are NOT yet stored in `(space, namespace, "cas")`.
    pub fn cas_missing(
        &self,
        space: &str,
        namespace: &str,
        digests: &[String],
    ) -> Result<Vec<String>> {
        if digests.is_empty() {
            return Ok(Vec::new());
        }
        let db = self.lock();
        let mut sql =
            String::from("SELECT id FROM blobs WHERE space = ? AND namespace = ? AND kind = 'cas'");
        sql.push_str(&format!(
            " AND id IN ({})",
            vec!["?"; digests.len()].join(", ")
        ));
        let mut args = vec![space.to_owned(), namespace.to_owned()];
        args.extend(digests.iter().cloned());
        let mut q = db.prepare(&sql)?;
        let present: HashSet<String> = q
            .query_map(rusqlite::params_from_iter(args.iter()), |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        let mut missing = Vec::new();
        let mut seen_req = HashSet::new();
        for d in digests {
            if seen_req.insert(d.as_str()) && !present.contains(d) {
                missing.push(d.clone());
            }
        }
        Ok(missing)
    }

    /// Commit a content-addressed blob (`kind = "cas"`), verifying its streamed SHA-256 matches `sha256`
    /// and deduplicating idempotently if already present in `(space, namespace)`.
    pub fn cas_commit<F>(
        &self,
        space: &str,
        namespace: &str,
        sha256: &str,
        writer: Writer<'_>,
        up: &Upload,
        authorize: F,
    ) -> Result<std::result::Result<(BlobMeta, bool), Refusal>>
    where
        F: FnOnce(&Standing) -> std::result::Result<(), Refusal>,
    {
        let actual = up
            .sha256_hex()
            .ok_or_else(|| anyhow::anyhow!("CAS upload not finalized"))?;
        if actual != sha256 {
            return Ok(Err(Refusal::HashMismatch));
        }

        let mut db = self.lock();
        let tx = db.transaction()?;
        let standing = standing_in(&tx, writer.member_id)?;
        if let Err(r) = authorize(&standing) {
            return Ok(Err(r));
        }
        if let Some((existing, _)) = blob_meta_in(&tx, space, namespace, "cas", sha256)? {
            // Refresh `updated_at` so a re-uploaded CAS blob resets its GC grace window.
            tx.execute(
                "UPDATE blobs SET updated_at = ?4
                 WHERE space = ?1 AND namespace = ?2 AND kind = 'cas' AND id = ?3",
                params![space, namespace, sha256, now() as i64],
            )?;
            tx.commit()?;
            return Ok(Ok((existing, false)));
        }

        let ts = now();
        let seq = next_seq(&tx, space)?;
        tx.execute(
            "INSERT INTO blobs(space, namespace, kind, id, rev, size, sha256, seq, updated_at, updated_by, body)
             VALUES (?1, ?2, 'cas', ?3, 1, ?4, ?3, ?5, ?6, ?7, ?8)",
            params![
                space,
                namespace,
                sha256,
                up.size as i64,
                seq as i64,
                ts as i64,
                writer.member_id,
                up.body
            ],
        )?;
        tx.commit()?;
        Ok(Ok((
            BlobMeta {
                kind: "cas".into(),
                id: sha256.into(),
                rev: 1,
                size: up.size,
                sha256: sha256.into(),
                seq,
                updated_at: ts,
                updated_by: writer.member_id.into(),
            },
            true,
        )))
    }

    /// Read and decrypt one chunk (`seq`) of an open [`BodyRef`].
    pub fn body_chunk(&self, b: &BodyRef, seq: u64) -> Result<Vec<u8>> {
        let last = seq + 1 == b.chunks();
        let sealed: Vec<u8> = {
            let db = self.lock();
            db.query_row(
                "SELECT sealed FROM chunks WHERE body = ?1 AND seq = ?2",
                params![b.body, seq as i64],
                |r| r.get(0),
            )?
        };
        self.vault
            .open(&chunk_aad(&b.aad, b.body, seq, last), &sealed)
    }

    /// Incrementally garbage-collect unreferenced CAS rows (past grace window) and orphaned `bodies`/`chunks`.
    pub fn collect_bodies(&self) -> Result<usize> {
        let cas_cutoff = now().saturating_sub(CAS_GRACE_SECS) as i64;
        {
            let db = self.lock();
            db.execute(
                "DELETE FROM blobs
                 WHERE kind = 'cas'
                   AND updated_at <= ?1
                   AND NOT EXISTS (
                       SELECT 1 FROM record_blob_refs r
                       WHERE r.space = blobs.space
                         AND r.namespace = blobs.namespace
                         AND r.blob_kind = 'cas'
                         AND r.blob_id = blobs.id
                   )",
                params![cas_cutoff],
            )?;
        }

        let mut freed = 0usize;
        loop {
            let candidate: Option<i64> = {
                let db = self.lock();
                let held = self.held.lock().unwrap_or_else(|e| e.into_inner());
                let mut q = db.prepare(
                    "SELECT id FROM bodies
                     WHERE NOT EXISTS (SELECT 1 FROM blobs WHERE blobs.body = bodies.id)
                     ORDER BY id ASC LIMIT 32",
                )?;
                let ids: Vec<i64> = q
                    .query_map([], |r| r.get(0))?
                    .collect::<rusqlite::Result<_>>()?;
                ids.into_iter().find(|id| !held.contains_key(id))
            };
            let Some(body_id) = candidate else { break };

            let mut db = self.lock();
            let held = self.held.lock().unwrap_or_else(|e| e.into_inner());
            if held.contains_key(&body_id) {
                continue;
            }
            drop(held);

            let tx = db.transaction()?;
            let referenced: bool = tx
                .query_row(
                    "SELECT 1 FROM blobs WHERE body = ?1 LIMIT 1",
                    params![body_id],
                    |_| Ok(true),
                )
                .optional()?
                .unwrap_or(false);
            if referenced {
                continue;
            }
            let deleted_chunks = tx.execute(
                "DELETE FROM chunks WHERE body = ?1 AND seq IN (
                    SELECT seq FROM chunks WHERE body = ?1 LIMIT ?2
                 )",
                params![body_id, COLLECT_BATCH],
            )?;
            if deleted_chunks < COLLECT_BATCH as usize {
                tx.execute("DELETE FROM bodies WHERE id = ?1", params![body_id])?;
                freed += 1;
            }
            tx.commit()?;
        }
        Ok(freed)
    }
}

fn free_member_leases(db: &Connection, member_id: &str) -> Result<Vec<ReapedLease>> {
    let t = lease_now() as i64;
    let freed = {
        let mut q = db.prepare(
            "SELECT l.space, l.namespace, l.collection, l.id,
                    l.member_id, l.device_id, l.device_name, l.acquired_at, l.expires_at,
                    r.workspace_id, r.folder_id
             FROM leases l
             LEFT JOIN records r
               ON r.space = l.space AND r.namespace = l.namespace
              AND r.collection = l.collection AND r.id = l.id
             WHERE l.member_id = ?1 AND l.expires_at > ?2",
        )?;
        q.query_map(params![member_id, t], |r| {
            let ws: Option<String> = r.get(9)?;
            let fl: Option<String> = r.get(10)?;
            Ok(ReapedLease {
                space: r.get(0)?,
                namespace: r.get(1)?,
                collection: r.get(2)?,
                id: r.get(3)?,
                lease: Lease {
                    member_id: r.get(4)?,
                    device_id: r.get(5)?,
                    device_name: r.get(6)?,
                    acquired_at: r.get::<_, i64>(7)? as u64,
                    expires_at: r.get::<_, i64>(8)? as u64,
                },
                workspace_id: ws.filter(|s| !s.is_empty()),
                folder_id: fl.filter(|s| !s.is_empty()),
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?
    };
    db.execute(
        "DELETE FROM leases WHERE member_id = ?1",
        params![member_id],
    )?;
    Ok(freed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{BlobLink, ChangeOp};

    fn writer<'a>(member: &'a str, device: &'a str) -> Writer<'a> {
        Writer {
            member_id: member,
            device_id: Some(device),
        }
    }

    #[test]
    fn universal_records_support_plugins_optimistic_revisions_and_incremental_changes() {
        let store = Store::open_memory().unwrap();
        let sp = personal_space("m1");
        let sum = RecordSummary {
            workspace_id: Some("builtin-shardbrowser".into()),
            content_hash: "h1".into(),
            ..RecordSummary::default()
        };
        let fields = RecordWriteFields {
            name: "Shop Account #1",
            data: b"{\"username\":\"alice\"}",
            summary: Some(&sum),
            created_at: Some(1_700_000_000),
        };
        let (meta1, _) = store
            .put_record(
                &sp,
                "plugin:studio.account-pool",
                "accounts",
                "acc-1",
                &fields,
                writer("m1", "dev-1"),
                Some(0),
                |_, _, _| Ok(()),
            )
            .unwrap()
            .unwrap();
        assert_eq!(meta1.revision, 1);
        assert_eq!(meta1.seq, 1);

        // Stale base_revision 0 must be refused now that revision is 1.
        let stale = store
            .put_record(
                &sp,
                "plugin:studio.account-pool",
                "accounts",
                "acc-1",
                &fields,
                writer("m1", "dev-1"),
                Some(0),
                |_, _, _| Ok(()),
            )
            .unwrap()
            .unwrap_err();
        assert_eq!(stale, Refusal::Stale { current: 1 });

        // Delete creates incremental tombstone in personal space.
        let (del_seq, _) = store
            .delete_record(
                &sp,
                "plugin:studio.account-pool",
                "accounts",
                "acc-1",
                writer("m1", "dev-1"),
                Some(1),
                |_, _, _| Ok(()),
            )
            .unwrap()
            .unwrap();
        assert_eq!(del_seq, 2);

        let (head, changes) = store.changes_since(&sp, 1, None, 100).unwrap();
        assert_eq!(head, 2);
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].op, ChangeOp::Delete);
        assert_eq!(changes[0].id, "acc-1");
    }

    #[test]
    fn cas_verifies_sha256_deduplicates_and_respects_record_blob_refs() {
        let store = Store::open_memory().unwrap();
        let sp = personal_space("m1");
        let payload = b"product-photo-jpeg-bytes";
        let digest = format!("{:x}", Sha256::digest(payload));

        // Upload CAS blob
        let mut up = store
            .blob_upload(&sp, "plugin:studio.products", "cas", &digest)
            .unwrap();
        store.upload_put(&mut up, payload, true).unwrap();

        // Wrong digest must fail with HashMismatch
        let bad_hash = "0".repeat(64);
        assert_eq!(
            store
                .cas_commit(
                    &sp,
                    "plugin:studio.products",
                    &bad_hash,
                    writer("m1", "d1"),
                    &up,
                    |_| Ok(()),
                )
                .unwrap()
                .unwrap_err(),
            Refusal::HashMismatch
        );

        let (meta, created) = store
            .cas_commit(
                &sp,
                "plugin:studio.products",
                &digest,
                writer("m1", "d1"),
                &up,
                |_| Ok(()),
            )
            .unwrap()
            .unwrap();
        assert!(created);
        assert_eq!(meta.sha256, digest);
        store.let_go(up.body);

        // Missing check reports only unknown digests
        let other = "f".repeat(64);
        let missing = store
            .cas_missing(
                &sp,
                "plugin:studio.products",
                &[digest.clone(), other.clone()],
            )
            .unwrap();
        assert_eq!(missing, vec![other]);

        // Reference CAS blob from a product record
        let sum = RecordSummary {
            blobs: vec![BlobLink {
                kind: "cas".into(),
                id: digest.clone(),
                sha256: digest.clone(),
                size: payload.len() as u64,
            }],
            ..RecordSummary::default()
        };
        store
            .put_record(
                &sp,
                "plugin:studio.products",
                "products",
                "prod-1",
                &RecordWriteFields {
                    name: "Vintage Jacket",
                    data: b"{}",
                    summary: Some(&sum),
                    created_at: None,
                },
                writer("m1", "d1"),
                Some(0),
                |_, _, _| Ok(()),
            )
            .unwrap()
            .unwrap();

        assert!(
            store
                .blob_meta(&sp, "plugin:studio.products", "cas", &digest)
                .unwrap()
                .is_some()
        );
    }
}
